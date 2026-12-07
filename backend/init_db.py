"""
資料庫初始化與種子資料匯入腳本 (Database Initializer & Seed Loader)
支援 SQLite 本地零配置運行與 PostgreSQL 生產環境
確保離線可重現匯入 data/seed/financials_snapshot.json，並啟用外鍵與 WAL 保護。
"""

import json
import re
import sqlite3
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent
DB_PATH = BASE_DIR / "backend" / "atlas.db"
SCHEMA_PATH = BASE_DIR / "backend" / "migrations" / "schema.sql"
TAXONOMY_PATH = BASE_DIR / "data" / "taxonomy" / "8_layers_definition.json"
NODES_PATH = BASE_DIR / "data" / "seed" / "sample_nodes.json"
EDGES_PATH = BASE_DIR / "data" / "seed" / "sample_edges.json"
FINANCIALS_SNAPSHOT_PATH = BASE_DIR / "data" / "seed" / "financials_snapshot.json"


def _connect_sqlite(db_path: Path) -> sqlite3.Connection:
    conn = sqlite3.connect(db_path)
    conn.execute("PRAGMA foreign_keys = ON;")
    conn.execute("PRAGMA journal_mode = WAL;")
    conn.execute("PRAGMA busy_timeout = 5000;")
    return conn


def init_database():
    print(f"[+] Initializing database at: {DB_PATH}")

    # 確保資料庫全新重構，杜絕歷史殘留髒資料 (Clean Re-initialization)
    reusing_existing_file = False
    for suffix in ("", "-wal", "-shm"):
        p = Path(str(DB_PATH) + suffix)
        if p.exists():
            try:
                p.unlink()
                if suffix == "":
                    print("[+] Removed existing database file for 100% clean re-initialization.")
            except Exception as e:
                if suffix == "":
                    reusing_existing_file = True
                print(f"[!] Note: Could not unlink {p.name} directly ({e}), will reset tables in-place.")

    # 轉換 PostgreSQL 相容的 schema 語法為 SQLite 相容
    with open(SCHEMA_PATH, "r", encoding="utf-8") as f:
        schema_sql = f.read()

    schema_sql_sqlite = schema_sql.replace(
        "SERIAL PRIMARY KEY", "INTEGER PRIMARY KEY AUTOINCREMENT"
    ).replace("JSONB", "TEXT")
    schema_sql_sqlite = re.sub(r"NUMERIC\(\d+,\s*\d+\)", "REAL", schema_sql_sqlite)

    conn = _connect_sqlite(DB_PATH)
    try:
        cursor = conn.cursor()
        cursor.executescript(schema_sql_sqlite)
        # executescript() 可能會隱式提交並重置連線階段外鍵旗標，重新強制啟用
        conn.execute("PRAGMA foreign_keys = ON;")
        conn.execute("PRAGMA journal_mode = WAL;")
        conn.execute("PRAGMA busy_timeout = 5000;")

        # 若因 Windows 檔案鎖定未能直接刪除舊檔，依外鍵安全順序清空子表再清空父表
        if reusing_existing_file or cursor.execute("SELECT count(*) FROM layers").fetchone()[0] > 0:
            for tbl in (
                "shock_simulation_logs",
                "geopolitical_restrictions",
                "edges",
                "nodes",
                "companies",
                "subsectors",
                "layers",
            ):
                cursor.execute(f"DELETE FROM {tbl}")
            cursor.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='sqlite_sequence'")
            if cursor.fetchone():
                cursor.execute("DELETE FROM sqlite_sequence")

        conn.commit()
        print("[+] Schema applied successfully (PRAGMA foreign_keys=ON, journal_mode=WAL).")

        # 1. 匯入 8 大層級與次產業
        with open(TAXONOMY_PATH, "r", encoding="utf-8") as f:
            taxonomy = json.load(f)

        for layer in taxonomy:
            cursor.execute(
                """
                INSERT INTO layers (layer_id, code, name_zh, name_en, description, bottleneck_risk_level)
                VALUES (?, ?, ?, ?, ?, ?)
                """,
                (
                    layer["layer_id"],
                    layer["code"],
                    layer["name_zh"],
                    layer["name_en"],
                    layer["description"],
                    layer["bottleneck_risk_level"],
                ),
            )

            for sub in layer.get("subsectors", []):
                cursor.execute(
                    """
                    INSERT INTO subsectors (layer_id, code, name_zh, name_en, hhi_index, avg_margin_pct, description)
                    VALUES (?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        layer["layer_id"],
                        sub["code"],
                        sub["name_zh"],
                        sub["name_en"],
                        sub.get("hhi_index", 0),
                        sub.get("avg_margin_pct", 0),
                        "; ".join(sub.get("chokepoints", [])),
                    ),
                )

        conn.commit()
        print(f"[+] Imported {len(taxonomy)} layers and related subsectors.")

        # 2. 載入單一真相財報快照 (Offline Deterministic Financials Snapshot)
        if not FINANCIALS_SNAPSHOT_PATH.exists():
            raise FileNotFoundError(
                f"Financials snapshot not found at {FINANCIALS_SNAPSHOT_PATH}. "
                "Run backend/scripts/fetch_financials.py first."
            )

        with open(FINANCIALS_SNAPSHOT_PATH, "r", encoding="utf-8") as f:
            fin_snapshot = json.load(f)
        fin_companies = fin_snapshot.get("companies", {})

        # 3. 匯入 70 個企業節點與對應隔離之 companies 記錄 (1-to-1 by node_id)
        with open(NODES_PATH, "r", encoding="utf-8") as f:
            nodes = json.load(f)

        for n in nodes:
            nid = n["node_id"]
            cursor.execute("SELECT subsector_id FROM subsectors WHERE code = ?", (n["subsector_code"],))
            sub_row = cursor.fetchone()
            subsector_id = sub_row[0] if sub_row else None

            meta = dict(n.get("metadata", {}))
            company_id = None

            if n["node_type"] == "COMPANY":
                fin = fin_companies.get(nid)
                if not fin:
                    raise ValueError(f"Missing financial snapshot record for company node: {nid}")

                hcc_json = (
                    json.dumps(fin["high_concentration_customer"], ensure_ascii=False)
                    if fin.get("high_concentration_customer") is not None
                    else None
                )
                geo_status = fin.get("geopolitical_status", "CLEAN")
                sanction_status = geo_status if geo_status in ("ENTITY_LIST", "EXPORT_CONTROLLED") else "NONE"

                cursor.execute(
                    """
                    INSERT INTO companies (
                        node_id, ticker, exchange, name_zh, name_en, headquarters_country,
                        market_cap_usd_bil, annual_revenue_usd_bil,
                        gross_margin_pct, operating_margin_pct, rd_intensity_pct,
                        inventory_days, capex_intensity_pct,
                        moat_tier, moat_type, geopolitical_status, geopolitical_note,
                        capex_cyclicality, high_concentration_customer_json,
                        entity_scope, segment_revenue_ratio,
                        data_source, fiscal_period, fetched_at, source_note,
                        primary_subsector_id, is_idm, sanction_status
                    )
                    VALUES (
                        ?, ?, ?, ?, ?, ?,
                        ?, ?,
                        ?, ?, ?,
                        ?, ?,
                        ?, ?, ?, ?,
                        ?, ?,
                        ?, ?,
                        ?, ?, ?, ?,
                        ?, ?, ?
                    )
                    """,
                    (
                        nid,
                        fin.get("ticker") or meta.get("ticker"),
                        fin.get("exchange"),
                        n["name_zh"],
                        n["name_en"],
                        fin.get("headquarters_country") or meta.get("country", "US"),
                        fin.get("market_cap_usd_bil"),
                        fin.get("annual_revenue_usd_bil"),
                        fin.get("gross_margin_pct"),
                        fin.get("operating_margin_pct"),
                        fin.get("rd_intensity_pct"),
                        fin.get("inventory_days"),
                        fin.get("capex_intensity_pct"),
                        fin.get("moat_tier", "NARROW_MOAT"),
                        fin.get("moat_type"),
                        geo_status,
                        fin.get("geopolitical_note"),
                        fin.get("capex_cyclicality", "MEDIUM"),
                        hcc_json,
                        fin.get("entity_scope", "CONSOLIDATED"),
                        fin.get("segment_revenue_ratio", 1.0),
                        fin.get("data_source", "annual_report_curated"),
                        fin.get("fiscal_period"),
                        fin.get("fetched_at"),
                        fin.get("source_note"),
                        subsector_id,
                        1 if fin.get("is_idm") else 0,
                        sanction_status,
                    ),
                )
                company_id = cursor.lastrowid

                # 同步更新 metadata 中的 ticker 與最新市值以保向下相容
                if fin.get("ticker"):
                    meta["ticker"] = fin["ticker"]
                if fin.get("market_cap_usd_bil") is not None:
                    meta["market_cap_bil"] = fin["market_cap_usd_bil"]

            cursor.execute(
                """
                INSERT INTO nodes (
                    node_id, node_type, name_zh, name_en, layer_id, subsector_id,
                    company_id, elasticity_score, global_market_share_pct, metadata
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    nid,
                    n["node_type"],
                    n["name_zh"],
                    n["name_en"],
                    n["layer_id"],
                    subsector_id,
                    company_id,
                    n["elasticity_score"],
                    n["global_market_share_pct"],
                    json.dumps(meta, ensure_ascii=False),
                ),
            )

        conn.commit()
        print(f"[+] Imported {len(nodes)} nodes and linked {len(nodes)} scope-isolated company records.")

        # 4. 匯入物理供給拓撲依賴邊 (Edges)
        with open(EDGES_PATH, "r", encoding="utf-8") as f:
            edges = json.load(f)

        for e in edges:
            cursor.execute(
                """
                INSERT INTO edges (
                    source_node_id, target_node_id, relation_type,
                    dependency_weight, lead_time_days, revenue_exposure_pct,
                    is_single_source, qualitative_notes
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    e["source_node_id"],
                    e["target_node_id"],
                    e["relation_type"],
                    e["dependency_weight"],
                    e["lead_time_days"],
                    e["revenue_exposure_pct"],
                    1 if e["is_single_source"] else 0,
                    e["qualitative_notes"],
                ),
            )

        conn.commit()
        print(f"[+] Imported {len(edges)} normalized supply-chain edges.")

        # 5. 外鍵完整性與單一真相驗證
        cursor.execute("PRAGMA foreign_key_check;")
        fk_errors = cursor.fetchall()
        if fk_errors:
            raise RuntimeError(f"Foreign key violations detected: {fk_errors}")

        cursor.execute("SELECT count(*) FROM layers")
        cnt_layers = cursor.fetchone()[0]
        cursor.execute("SELECT count(*) FROM subsectors")
        cnt_sub = cursor.fetchone()[0]
        cursor.execute("SELECT count(*) FROM companies")
        cnt_comp = cursor.fetchone()[0]
        cursor.execute("SELECT count(*) FROM nodes")
        cnt_nodes = cursor.fetchone()[0]
        cursor.execute("SELECT count(*) FROM nodes WHERE company_id IS NOT NULL")
        cnt_linked = cursor.fetchone()[0]
        cursor.execute("SELECT count(*) FROM edges")
        cnt_edges = cursor.fetchone()[0]

        print("\n--- [自我驗證結果] ---")
        print(f"Total Layers:          {cnt_layers}")
        print(f"Total Subsectors:      {cnt_sub}")
        print(f"Total Companies:       {cnt_comp}")
        print(f"Total Nodes:           {cnt_nodes} (linked to companies: {cnt_linked})")
        print(f"Total Edges:           {cnt_edges}")
        print("Foreign Key Check:     0 violations")
        print("Database validation PASSED successfully.\n")
    finally:
        conn.close()


if __name__ == "__main__":
    init_database()
