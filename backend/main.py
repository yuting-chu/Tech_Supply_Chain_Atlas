"""
FastAPI 主應用程式入口 (Backend Main Entrypoint)
全球科技硬體與半導體供應鏈全景圖譜分析 API (Single Source of Truth + Channel-Aware Comonotonic Ghosh Engine)
"""

from collections import OrderedDict
import hashlib
import json
import logging
import math
import os
import sqlite3
import threading
from pathlib import Path
from typing import Any, Callable, Dict, List, Literal, Optional, Tuple

from fastapi import FastAPI, HTTPException, Path as FastAPIPath, Query, Request, Response
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field, model_validator

from app.core.simulation import (
    analyze_portfolio_xray,
    calculate_systemic_risk_index,
    delete_simulation_history,
    get_portfolio_presets,
    get_simulation_history_detail,
    get_simulation_presets,
    list_simulation_history,
    load_geopolitical_restrictions,
    simulate_demand_shock,
    simulate_multi_shock,
    simulate_supply_shock,
)

logger = logging.getLogger(__name__)

BASE_DIR = Path(__file__).resolve().parent
DB_PATH = BASE_DIR / "atlas.db"

DEFAULT_ALLOWED_ORIGINS: List[str] = [
    "http://localhost:3000",
    "http://127.0.0.1:3000",
    "http://localhost:4173",
    "http://127.0.0.1:4173",
    "http://localhost:5173",
    "http://127.0.0.1:5173",
]


def parse_cors_config(raw_origins: Optional[str] = None) -> Tuple[List[str], bool]:
    """
    解析 CORS 允許來源清單：
    - 預設僅開放本地開發來源 (3000 / 4173 / 5173) 並啟用 allow_credentials=True
    - 若環境變數 ALLOWED_ORIGINS 顯式指定 '*'，依法規強制將 allow_credentials 設為 False，絕不違反 Fetch/CORS 規範
    """
    raw = os.getenv("ALLOWED_ORIGINS", "") if raw_origins is None else raw_origins
    origins = [item.strip() for item in raw.split(",") if item.strip()]
    if not origins:
        return list(DEFAULT_ALLOWED_ORIGINS), True
    if "*" in origins:
        return ["*"], False
    return origins, True


ALLOWED_ORIGINS, ALLOW_CREDENTIALS = parse_cors_config()

app = FastAPI(
    title="Tech Supply Chain Atlas API",
    description="全球科技硬體與半導體 8 大層級供應鏈圖譜、自動化 4Q GAAP TTM 財報單一真相庫與共單調 Ghosh 計量衝擊分析引擎",
    version="2.0.0",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=ALLOWED_ORIGINS,
    allow_credentials=ALLOW_CREDENTIALS,
    allow_methods=["GET", "POST", "DELETE", "OPTIONS"],
    allow_headers=["*"],
    expose_headers=["ETag"],
)

# ==============================================================================
# Thread-Safe Bounded In-Memory Response Cache (Keyed by Catalog Signature + Params)
# ==============================================================================
MAX_CACHE_ENTRIES = 64
_cache_lock = threading.Lock()
_response_cache: "OrderedDict[Tuple[Any, ...], Tuple[bytes, str]]" = OrderedDict()
_last_stat_sig: Optional[Tuple[str, int, int, int, int]] = None
_last_catalog_sig: Optional[Tuple[Any, ...]] = None

# 參與唯讀端點快取指紋之主檔資料表（刻意排除寫入密集之 shock_simulation_logs，
# 避免單次 POST /simulate/shock 稽核寫入不必要地擊穿 /graph 與 /systemic-risk 快取）
_CATALOG_FINGERPRINT_QUERIES: Tuple[Tuple[str, str], ...] = (
    ("layers", "SELECT * FROM layers ORDER BY layer_id ASC"),
    ("subsectors", "SELECT * FROM subsectors ORDER BY subsector_id ASC"),
    ("companies", "SELECT * FROM companies ORDER BY company_id ASC"),
    ("company_financial_history", "SELECT * FROM company_financial_history ORDER BY history_id ASC"),
    ("nodes", "SELECT * FROM nodes ORDER BY node_id ASC"),
    ("edges", "SELECT * FROM edges ORDER BY edge_id ASC"),
    ("geopolitical_restrictions", "SELECT * FROM geopolitical_restrictions ORDER BY restriction_id ASC"),
)


def clear_api_caches() -> None:
    """清空 API 記憶體回應快取與主檔指紋狀態（供測試或維護腳本呼叫）"""
    global _last_stat_sig, _last_catalog_sig
    with _cache_lock:
        _response_cache.clear()
        _last_stat_sig = None
        _last_catalog_sig = None


def _get_db_file_signature() -> Tuple[str, int, int, int, int]:
    """
    計算目前 SQLite 資料庫檔案與 WAL 檔案之快速 stat 簽章（零資料庫查詢）。
    """
    resolved = str(DB_PATH.resolve())
    try:
        st = DB_PATH.stat()
        db_mtime_ns = st.st_mtime_ns
        db_size = st.st_size
    except OSError:
        db_mtime_ns = 0
        db_size = 0

    wal_path = Path(f"{DB_PATH}-wal")
    try:
        wst = wal_path.stat()
        wal_mtime_ns = wst.st_mtime_ns
        wal_size = wst.st_size
    except OSError:
        wal_mtime_ns = 0
        wal_size = 0

    return (resolved, db_mtime_ns, db_size, wal_mtime_ns, wal_size)


def _compute_catalog_fingerprint() -> Optional[str]:
    """
    計算唯讀主檔表（排除 shock_simulation_logs）之內容 SHA-256 指紋。
    僅在 DB/WAL stat 簽章變更時觸發，一般快取命中零查詢成本。
    """
    if not DB_PATH.exists():
        return None
    conn: Optional[sqlite3.Connection] = None
    try:
        conn = get_db()
        cursor = conn.cursor()
        hasher = hashlib.sha256()
        for table_name, sql in _CATALOG_FINGERPRINT_QUERIES:
            hasher.update(table_name.encode("utf-8"))
            hasher.update(b"\x00")
            for row in cursor.execute(sql):
                hasher.update(repr(tuple(row)).encode("utf-8"))
                hasher.update(b"\n")
        return hasher.hexdigest()[:24]
    except Exception:
        logger.debug("Falling back to file stat cache signature", exc_info=True)
        return None
    finally:
        if conn is not None:
            conn.close()


def _get_db_cache_signature() -> Tuple[Any, ...]:
    """
    兩層式主檔版本簽章：
    1. 快速路徑：若 DB/WAL 檔案 stat 未變動，直接回傳記憶體快取之主檔指紋（0 SQLite 查詢）。
    2. 變更路徑：僅於檔案變動時重算主檔指紋（排除 shock_simulation_logs），使衝擊模擬寫入稽核日誌
       不會擊穿 /layers、/subsectors、/graph 與 /simulate/systemic-risk 快取，但任何實體資料表異動
       仍即時失效。
    """
    global _last_stat_sig, _last_catalog_sig

    stat_sig = _get_db_file_signature()
    with _cache_lock:
        if _last_stat_sig == stat_sig and _last_catalog_sig is not None:
            return _last_catalog_sig

    catalog_digest = _compute_catalog_fingerprint()
    if catalog_digest is None:
        return stat_sig

    catalog_sig: Tuple[Any, ...] = (stat_sig[0], catalog_digest)
    with _cache_lock:
        # 避免查詢期間外部併發修改導致 TOCTOU
        if _get_db_file_signature() == stat_sig:
            _last_stat_sig = stat_sig
            _last_catalog_sig = catalog_sig
    return catalog_sig


def _etag_matches(if_none_match: Optional[str], etag: str) -> bool:
    if not if_none_match:
        return False
    target = etag.strip()
    if target.startswith("W/"):
        target = target[2:].strip()
    for candidate in if_none_match.split(","):
        token = candidate.strip()
        if token == "*":
            return True
        if token.startswith("W/"):
            token = token[2:].strip()
        if token == target:
            return True
    return False


def _cached_json_response(
    request: Request,
    namespace: str,
    params_key: Tuple[Any, ...],
    producer: Callable[[], Dict[str, Any]],
    cache_control: str = "public, max-age=60, must-revalidate",
) -> Response:
    db_sig = _get_db_cache_signature()
    full_key = (namespace, db_sig, params_key)

    cached: Optional[Tuple[bytes, str]] = None
    with _cache_lock:
        if full_key in _response_cache:
            _response_cache.move_to_end(full_key)
            cached = _response_cache[full_key]

    if cached is None:
        payload = producer()
        body_bytes = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        etag = f'"{hashlib.sha256(body_bytes).hexdigest()[:16]}"'
        with _cache_lock:
            _response_cache[full_key] = (body_bytes, etag)
            _response_cache.move_to_end(full_key)
            while len(_response_cache) > MAX_CACHE_ENTRIES:
                _response_cache.popitem(last=False)
        cached = (body_bytes, etag)

    body_bytes, etag = cached
    headers = {
        "ETag": etag,
        "Cache-Control": cache_control,
    }
    if _etag_matches(request.headers.get("if-none-match"), etag):
        return Response(status_code=304, headers=headers)

    return Response(
        content=body_bytes,
        media_type="application/json; charset=utf-8",
        headers=headers,
    )


# 動態計算次產業平均營業利益率 SQL 子查詢 (優先採非內部隔離實體之部門/合併有效營益率)
LIVE_SUBSECTOR_MARGIN_SQL = """
    ROUND(
        COALESCE(
            (
                SELECT AVG(COALESCE(c2.segment_operating_margin_pct, c2.operating_margin_pct))
                FROM nodes n2
                JOIN companies c2 ON n2.company_id = c2.company_id
                WHERE n2.subsector_id = s.subsector_id
                  AND c2.entity_scope != 'INTERNAL_DIVISION'
                  AND COALESCE(c2.segment_operating_margin_pct, c2.operating_margin_pct) IS NOT NULL
            ),
            (
                SELECT AVG(COALESCE(c2.segment_operating_margin_pct, c2.operating_margin_pct))
                FROM nodes n2
                JOIN companies c2 ON n2.company_id = c2.company_id
                WHERE n2.subsector_id = s.subsector_id
                  AND COALESCE(c2.segment_operating_margin_pct, c2.operating_margin_pct) IS NOT NULL
            ),
            s.avg_margin_pct,
            0.0
        ),
        2
    )
"""


def get_db() -> sqlite3.Connection:
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON;")
    conn.execute("PRAGMA journal_mode = WAL;")
    conn.execute("PRAGMA busy_timeout = 5000;")
    return conn


def _parse_json_safe(raw: Any, default: Any = None) -> Any:
    if raw is None:
        return default
    if isinstance(raw, (dict, list)):
        return raw
    if isinstance(raw, str):
        try:
            return json.loads(raw)
        except Exception:
            return default
    return default


def _split_chokepoints(raw: Optional[str]) -> list:
    if not raw:
        return []
    return [item.strip() for item in str(raw).split(";") if item.strip()]


def _classify_hhi(hhi: Optional[float]) -> str:
    val = float(hhi or 0.0)
    if val >= 5000.0:
        return "MONOPOLY_RISK"
    if val >= 2500.0:
        return "HIGHLY_CONCENTRATED"
    if val >= 1500.0:
        return "MODERATELY_CONCENTRATED"
    return "COMPETITIVE"


def _build_node_payload(
    row: sqlite3.Row,
    financial_history: Optional[List[Dict[str, Any]]] = None,
) -> Dict[str, Any]:
    r = dict(row)
    meta = _parse_json_safe(r.get("metadata"), default={}) or {}
    hcc = _parse_json_safe(r.get("high_concentration_customer_json"), default=None)

    subsector: Optional[Dict[str, Any]] = None
    if r.get("subsector_id") is not None and r.get("subsector_code"):
        hhi_val = float(r["subsector_hhi_index"] or 0.0)
        desc = r.get("subsector_description") or ""
        subsector = {
            "subsector_id": r["subsector_id"],
            "layer_id": r["layer_id"],
            "code": r["subsector_code"],
            "name_zh": r["subsector_name_zh"],
            "name_en": r["subsector_name_en"],
            "hhi_index": hhi_val,
            "hhi_tier": _classify_hhi(hhi_val),
            "avg_margin_pct": float(r["subsector_avg_margin_pct"] or 0.0),
            "description": desc,
            "chokepoints": _split_chokepoints(desc),
        }

    financial_profile: Optional[Dict[str, Any]] = None
    if r.get("company_id") is not None:
        seg_gm = r.get("segment_gross_margin_pct")
        seg_om = r.get("segment_operating_margin_pct")
        eff_gm = seg_gm if seg_gm is not None else r["gross_margin_pct"]
        eff_om = seg_om if seg_om is not None else r["operating_margin_pct"]

        financial_profile = {
            "company_id": r["company_id"],
            "ticker": r["ticker"],
            "exchange": r["exchange"],
            "headquarters_country": r["headquarters_country"],
            "market_cap_usd_bil": r["market_cap_usd_bil"],
            "annual_revenue_usd_bil": r["annual_revenue_usd_bil"],
            "gross_margin_pct": r["gross_margin_pct"],
            "operating_margin_pct": r["operating_margin_pct"],
            "segment_gross_margin_pct": seg_gm,
            "segment_operating_margin_pct": seg_om,
            "effective_gross_margin_pct": eff_gm,
            "effective_operating_margin_pct": eff_om,
            "through_the_cycle_gm_pct": r.get("through_the_cycle_gm_pct"),
            "through_the_cycle_om_pct": r.get("through_the_cycle_om_pct"),
            "rd_intensity_pct": r["rd_intensity_pct"],
            "inventory_days": r["inventory_days"],
            "capex_intensity_pct": r["capex_intensity_pct"],
            "da_intensity_pct": r.get("da_intensity_pct"),
            "moat_tier": r["moat_tier"] or "NARROW_MOAT",
            "moat_type": r["moat_type"] or "",
            "geopolitical_status": r["geopolitical_status"] or "CLEAN",
            "geopolitical_note": r["geopolitical_note"],
            "capex_cyclicality": r["capex_cyclicality"] or "MEDIUM",
            "high_concentration_customer": hcc,
            "entity_scope": r["entity_scope"] or "CONSOLIDATED",
            "segment_revenue_ratio": r["segment_revenue_ratio"] if r["segment_revenue_ratio"] is not None else 1.0,
            "is_idm": bool(r["is_idm"]),
            "share_price_local": r.get("share_price_local"),
            "price_currency": r.get("price_currency"),
            "week_52_high": r.get("week_52_high"),
            "week_52_low": r.get("week_52_low"),
            "price_52w_position_pct": r.get("price_52w_position_pct"),
            "trailing_pe": r.get("trailing_pe"),
            "forward_pe": r.get("forward_pe"),
            "ev_to_ebitda": r.get("ev_to_ebitda"),
            "ev_to_sales": r.get("ev_to_sales"),
            "beta": r.get("beta"),
            "valuation_scope": r.get("valuation_scope") or "PRIVATE_NO_QUOTE",
            "cyclical_peak_trap": bool(r.get("cyclical_peak_trap")),
            "data_source": r["data_source"] or "annual_report_curated",
            "ttm_basis": r.get("ttm_basis") or "annual_report_curated",
            "fiscal_period": r["fiscal_period"],
            "fetched_at": r["fetched_at"],
            "source_note": r["source_note"],
        }
        if financial_history is not None:
            financial_profile["history"] = financial_history

    return {
        "node_id": r["node_id"],
        "node_type": r["node_type"],
        "name_zh": r["name_zh"],
        "name_en": r["name_en"],
        "layer_id": r["layer_id"],
        "subsector_id": r["subsector_id"],
        "subsector": subsector,
        "company_id": r["company_id"],
        "elasticity_score": r["elasticity_score"],
        "global_market_share_pct": r["global_market_share_pct"],
        "metadata": meta,
        "financial_profile": financial_profile,
    }


@app.get("/api/v1/health")
def health_check():
    """主動探測 SQLite 資料庫可用性與即時節點/依賴邊計數"""
    if not DB_PATH.exists():
        logger.error("Health check failed: database file not found at %s", DB_PATH)
        raise HTTPException(status_code=503, detail="資料庫健康探測失敗")

    conn: Optional[sqlite3.Connection] = None
    try:
        conn = get_db()
        cursor = conn.cursor()
        probe = cursor.execute("SELECT 1").fetchone()
        if not probe or probe[0] != 1:
            raise RuntimeError("SELECT 1 probe returned unexpected result")
        node_count = int(cursor.execute("SELECT count(*) FROM nodes").fetchone()[0])
        edge_count = int(cursor.execute("SELECT count(*) FROM edges").fetchone()[0])
    except Exception:
        logger.exception("Database health probe failed")
        raise HTTPException(status_code=503, detail="資料庫健康探測失敗")
    finally:
        if conn is not None:
            conn.close()

    return {
        "status": "healthy",
        "service": "Tech Supply Chain Atlas API",
        "version": app.version,
        "database": {
            "status": "ok",
            "nodes": node_count,
            "edges": edge_count,
        },
    }


def _query_layers_payload() -> Dict[str, Any]:
    conn = get_db()
    try:
        cursor = conn.cursor()
        cursor.execute("SELECT * FROM layers ORDER BY layer_id ASC")
        layers = [dict(row) for row in cursor.fetchall()]

        cursor.execute(
            """
            SELECT layer_id, COUNT(node_id) AS node_count
            FROM nodes
            WHERE layer_id IS NOT NULL
            GROUP BY layer_id
            """
        )
        layer_node_counts = {int(row["layer_id"]): int(row["node_count"]) for row in cursor.fetchall()}

        cursor.execute(
            f"""
            SELECT
                s.subsector_id, s.layer_id, s.code, s.name_zh, s.name_en,
                s.hhi_index,
                {LIVE_SUBSECTOR_MARGIN_SQL} AS avg_margin_pct,
                s.description,
                COUNT(n.node_id) AS node_count
            FROM subsectors s
            LEFT JOIN nodes n ON n.subsector_id = s.subsector_id
            GROUP BY s.subsector_id
            ORDER BY s.layer_id ASC, s.hhi_index DESC, s.subsector_id ASC
            """
        )
        subs_by_layer: Dict[int, list] = {}
        for row in cursor.fetchall():
            sd = dict(row)
            hhi_val = float(sd["hhi_index"] or 0.0)
            sd["hhi_index"] = hhi_val
            sd["hhi_tier"] = _classify_hhi(hhi_val)
            sd["avg_margin_pct"] = float(sd["avg_margin_pct"] or 0.0)
            sd["chokepoints"] = _split_chokepoints(sd.get("description"))
            subs_by_layer.setdefault(sd["layer_id"], []).append(sd)

        for layer in layers:
            lid = int(layer["layer_id"])
            layer_subs = subs_by_layer.get(lid, [])
            layer["subsectors"] = layer_subs
            # 直接由 nodes.layer_id 計數，確保即使有 subsector_id IS NULL 之節點亦不遺漏
            layer["node_count"] = layer_node_counts.get(lid, 0)
    finally:
        conn.close()
    return {"data": layers}


@app.get("/api/v1/layers")
def get_layers(request: Request):
    """取得 8 大正交層級及其巢狀 MECE 次產業 (含 HHI 集中度、動態同業平均營益率、卡脖子瓶頸與節點數)"""
    return _cached_json_response(
        request=request,
        namespace="layers",
        params_key=(),
        producer=_query_layers_payload,
        cache_control="public, max-age=60, must-revalidate",
    )


def _query_subsectors_payload(layer_id: Optional[int]) -> Dict[str, Any]:
    conn = get_db()
    try:
        cursor = conn.cursor()
        base_sql = f"""
            SELECT
                s.subsector_id, s.layer_id, l.code AS layer_code, l.name_zh AS layer_name_zh,
                s.code, s.name_zh, s.name_en, s.hhi_index,
                {LIVE_SUBSECTOR_MARGIN_SQL} AS avg_margin_pct,
                s.description,
                COUNT(n.node_id) AS node_count
            FROM subsectors s
            JOIN layers l ON l.layer_id = s.layer_id
            LEFT JOIN nodes n ON n.subsector_id = s.subsector_id
        """
        if layer_id is not None:
            cursor.execute(
                base_sql
                + " WHERE s.layer_id = ? GROUP BY s.subsector_id, l.layer_id ORDER BY s.hhi_index DESC, s.subsector_id ASC",
                (layer_id,),
            )
        else:
            cursor.execute(
                base_sql
                + " GROUP BY s.subsector_id, l.layer_id ORDER BY s.layer_id ASC, s.hhi_index DESC, s.subsector_id ASC"
            )
        subsectors = []
        for row in cursor.fetchall():
            sd = dict(row)
            hhi_val = float(sd["hhi_index"] or 0.0)
            sd["hhi_index"] = hhi_val
            sd["hhi_tier"] = _classify_hhi(hhi_val)
            sd["avg_margin_pct"] = float(sd["avg_margin_pct"] or 0.0)
            sd["chokepoints"] = _split_chokepoints(sd.get("description"))
            subsectors.append(sd)
    finally:
        conn.close()

    monopoly_cnt = sum(1 for s in subsectors if s["hhi_index"] >= 5000.0)
    high_conc_cnt = sum(1 for s in subsectors if s["hhi_index"] >= 2500.0)
    return {
        "data": subsectors,
        "summary": {
            "total_subsectors": len(subsectors),
            "monopoly_risk_count": monopoly_cnt,
            "highly_concentrated_count": high_conc_cnt,
        },
    }


@app.get("/api/v1/subsectors")
def get_subsectors(
    request: Request,
    layer_id: Optional[int] = Query(None, ge=1, le=8, description="篩選特定層級 (1~8)"),
):
    """取得全供應鏈 MECE 次產業 HHI 市場集中度、動態同業平均利潤率與核心卡脖子瓶頸清單"""
    return _cached_json_response(
        request=request,
        namespace="subsectors",
        params_key=(layer_id,),
        producer=lambda: _query_subsectors_payload(layer_id),
        cache_control="public, max-age=60, must-revalidate",
    )


def _query_graph_payload() -> Dict[str, Any]:
    conn = get_db()
    try:
        cursor = conn.cursor()

        cursor.execute(
            f"""
            SELECT
                n.node_id, n.node_type, n.name_zh, n.name_en, n.layer_id,
                n.subsector_id, n.company_id, n.elasticity_score, n.global_market_share_pct, n.metadata,
                s.code AS subsector_code, s.name_zh AS subsector_name_zh, s.name_en AS subsector_name_en,
                s.hhi_index AS subsector_hhi_index,
                {LIVE_SUBSECTOR_MARGIN_SQL} AS subsector_avg_margin_pct,
                s.description AS subsector_description,
                c.ticker, c.exchange, c.headquarters_country,
                c.market_cap_usd_bil, c.annual_revenue_usd_bil,
                c.gross_margin_pct, c.operating_margin_pct, c.rd_intensity_pct,
                c.inventory_days, c.capex_intensity_pct, c.da_intensity_pct,
                c.segment_gross_margin_pct, c.segment_operating_margin_pct,
                c.through_the_cycle_gm_pct, c.through_the_cycle_om_pct, c.ttm_basis,
                c.moat_tier, c.moat_type, c.geopolitical_status, c.geopolitical_note,
                c.capex_cyclicality, c.high_concentration_customer_json,
                c.entity_scope, c.segment_revenue_ratio, c.is_idm,
                c.share_price_local, c.price_currency, c.week_52_high, c.week_52_low,
                c.price_52w_position_pct, c.trailing_pe, c.forward_pe,
                c.ev_to_ebitda, c.ev_to_sales, c.beta, c.valuation_scope, c.cyclical_peak_trap,
                c.data_source, c.fiscal_period, c.fetched_at, c.source_note
            FROM nodes n
            LEFT JOIN subsectors s ON n.subsector_id = s.subsector_id
            LEFT JOIN companies c ON n.company_id = c.company_id
            ORDER BY n.layer_id ASC, n.node_id ASC
            """
        )
        raw_nodes = cursor.fetchall()
        nodes = [_build_node_payload(row) for row in raw_nodes]

        cursor.execute("SELECT * FROM edges ORDER BY edge_id ASC")
        edges = [dict(row) for row in cursor.fetchall()]

        cursor.execute("SELECT count(*) FROM subsectors")
        total_subsectors = cursor.fetchone()[0]
    finally:
        conn.close()

    live_cnt = sum(
        1 for n in nodes if (n.get("financial_profile") or {}).get("data_source") == "yfinance_live"
    )
    curated_cnt = sum(
        1 for n in nodes if (n.get("financial_profile") or {}).get("data_source") == "annual_report_curated"
    )
    fetched_timestamps = [
        str((n.get("financial_profile") or {}).get("fetched_at"))
        for n in nodes
        if (n.get("financial_profile") or {}).get("fetched_at")
    ]
    fetched_at_latest = max(fetched_timestamps) if fetched_timestamps else None

    return {
        "nodes": nodes,
        "edges": edges,
        "summary": {
            "total_nodes": len(nodes),
            "total_edges": len(edges),
            "total_subsectors": total_subsectors,
            "financials_coverage_count": live_cnt + curated_cnt,
            "live_financials_count": live_cnt,
            "curated_financials_count": curated_cnt,
            "fetched_at_latest": fetched_at_latest,
        },
    }


@app.get("/api/v1/graph")
def get_full_graph(request: Request):
    """取得圖譜全貌 (全節點含次產業 HHI、動態同業平均營益率與單一真相財務畫像 + 通道分類之正規化依賴邊)"""
    return _cached_json_response(
        request=request,
        namespace="graph",
        params_key=(),
        producer=_query_graph_payload,
        cache_control="public, max-age=60, must-revalidate",
    )


@app.get("/api/v1/nodes/{node_id}")
def get_node_detail(node_id: str, response: Response):
    """取得單一節點完整財務畫像 (含 3Y-4Y 歷史面板)、次產業 HHI 與上下游關聯"""
    conn = get_db()
    try:
        cursor = conn.cursor()
        cursor.execute(
            f"""
            SELECT
                n.node_id, n.node_type, n.name_zh, n.name_en, n.layer_id,
                n.subsector_id, n.company_id, n.elasticity_score, n.global_market_share_pct, n.metadata,
                s.code AS subsector_code, s.name_zh AS subsector_name_zh, s.name_en AS subsector_name_en,
                s.hhi_index AS subsector_hhi_index,
                {LIVE_SUBSECTOR_MARGIN_SQL} AS subsector_avg_margin_pct,
                s.description AS subsector_description,
                c.ticker, c.exchange, c.headquarters_country,
                c.market_cap_usd_bil, c.annual_revenue_usd_bil,
                c.gross_margin_pct, c.operating_margin_pct, c.rd_intensity_pct,
                c.inventory_days, c.capex_intensity_pct, c.da_intensity_pct,
                c.segment_gross_margin_pct, c.segment_operating_margin_pct,
                c.through_the_cycle_gm_pct, c.through_the_cycle_om_pct, c.ttm_basis,
                c.moat_tier, c.moat_type, c.geopolitical_status, c.geopolitical_note,
                c.capex_cyclicality, c.high_concentration_customer_json,
                c.entity_scope, c.segment_revenue_ratio, c.is_idm,
                c.share_price_local, c.price_currency, c.week_52_high, c.week_52_low,
                c.price_52w_position_pct, c.trailing_pe, c.forward_pe,
                c.ev_to_ebitda, c.ev_to_sales, c.beta, c.valuation_scope, c.cyclical_peak_trap,
                c.data_source, c.fiscal_period, c.fetched_at, c.source_note
            FROM nodes n
            LEFT JOIN subsectors s ON n.subsector_id = s.subsector_id
            LEFT JOIN companies c ON n.company_id = c.company_id
            WHERE n.node_id = ?
            """,
            (node_id,),
        )
        row = cursor.fetchone()
        if not row:
            raise HTTPException(status_code=404, detail=f"節點不存在: {node_id}")

        history: List[Dict[str, Any]] = []
        if row["company_id"] is not None:
            cursor.execute(
                """
                SELECT fiscal_year, fiscal_period_end, annual_revenue_usd_bil,
                       gross_margin_pct, operating_margin_pct, rd_intensity_pct,
                       capex_intensity_pct, da_intensity_pct, inventory_days, data_source
                FROM company_financial_history
                WHERE company_id = ?
                ORDER BY fiscal_year DESC
                """,
                (row["company_id"],),
            )
            history = [dict(h) for h in cursor.fetchall()]
    finally:
        conn.close()

    response.headers["Cache-Control"] = "public, max-age=60, must-revalidate"
    return {"data": _build_node_payload(row, financial_history=history)}


class ShockRequest(BaseModel):
    node_id: str = Field(..., description="外生衝擊源節點 ID, 如 'COMP_TSMC'")
    shock_pct: float = Field(30.0, ge=1.0, le=100.0, description="產能受損百分比 (1.0 ~ 100.0)")
    max_depth: int = Field(5, ge=1, le=10, description="最大傳導階數")
    duration_days: int = Field(90, ge=1, le=365, description="斷鏈持續天數 T_shock (預設 90 天)")
    margin_basis: Literal["ttm", "through_the_cycle"] = Field(
        "ttm",
        description="利潤率口徑：'ttm' (4Q GAAP TTM + 部門覆寫) 或 'through_the_cycle' (3Y-4Y 跨景氣週期平均)",
    )


@app.post("/api/v1/simulate/shock")
def run_shock_simulation(req: ShockRequest):
    """
    執行單點斷鏈衝擊模擬 (Comonotonic Bottleneck + Channel-Aware DIO + Own/Spillover VAaR)
    """
    try:
        result = simulate_supply_shock(
            trigger_node_id=req.node_id,
            shock_magnitude_pct=req.shock_pct,
            max_depth=req.max_depth,
            duration_days=req.duration_days,
            margin_basis=req.margin_basis,
            db_path=DB_PATH,
        )
        return {"status": "success", "data": result}
    except ValueError as e:
        raise HTTPException(status_code=404, detail=str(e))
    except Exception:
        logger.exception("Shock simulation failed for trigger_node=%s", req.node_id)
        raise HTTPException(status_code=500, detail="衝擊模擬運算發生內部錯誤，請稍後再試")


def _query_restrictions_payload(
    node_id: Optional[str],
    regulating_country: Optional[str],
    target_country: Optional[str],
) -> Dict[str, Any]:
    rows = load_geopolitical_restrictions(
        db_path=DB_PATH,
        node_id=node_id,
        regulating_country=regulating_country,
        target_country=target_country,
    )
    reg_countries = sorted({r["regulating_country"] for r in rows if r.get("regulating_country")})
    tgt_countries = sorted({r["target_country"] for r in rows if r.get("target_country")})
    return {
        "data": rows,
        "summary": {
            "total_restrictions": len(rows),
            "regulating_countries": reg_countries,
            "target_countries": tgt_countries,
        },
    }


@app.get("/api/v1/restrictions")
def get_geopolitical_restrictions(
    request: Request,
    node_id: Optional[str] = Query(None, description="依企業節點 ID 篩選 (e.g. COMP_ASML)"),
    regulating_country: Optional[str] = Query(None, description="依管制發起國篩選 (e.g. US, NL, JP)"),
    target_country: Optional[str] = Query(None, description="依受管制目標國篩選 (e.g. CN)"),
):
    """取得可溯源之真實地緣政治出口管制法規清單 (支援快取與 ETag/304)"""
    norm_reg = regulating_country.strip().upper() if regulating_country else None
    norm_tgt = target_country.strip().upper() if target_country else None
    norm_nid = node_id.strip() if node_id else None
    return _cached_json_response(
        request=request,
        namespace="restrictions",
        params_key=(norm_nid, norm_reg, norm_tgt),
        producer=lambda: _query_restrictions_payload(norm_nid, norm_reg, norm_tgt),
        cache_control="public, max-age=60, must-revalidate",
    )


@app.get("/api/v1/simulate/presets")
def get_presets(request: Request):
    """取得 4 大地緣反事實 / 多點切邊與 2 大反向需求砍單預設情境劇本 (動態對應資料庫實體節點與邊)"""
    return _cached_json_response(
        request=request,
        namespace="simulate_presets",
        params_key=(),
        producer=lambda: {"status": "success", "data": get_simulation_presets(db_path=DB_PATH)},
        cache_control="public, max-age=60, must-revalidate",
    )


class MultiShockTriggerItem(BaseModel):
    node_id: str = Field(..., min_length=1, description="外生衝擊源節點 ID")
    shock_magnitude_pct: float = Field(..., ge=1.0, le=100.0, description="產能中斷百分比 (1.0 ~ 100.0)")


class BlockedEdgeItem(BaseModel):
    source_node_id: str = Field(..., min_length=1, description="遭切斷出口邊之供應商節點 ID")
    target_node_id: str = Field(..., min_length=1, description="遭切斷進口邊之受限買方節點 ID")
    block_pct: float = Field(100.0, ge=1.0, le=100.0, description="出口管制切斷比例 (1.0 ~ 100.0)")


class MultiShockRequest(BaseModel):
    triggers: List[MultiShockTriggerItem] = Field(default_factory=list, max_length=101)
    blocked_edges: List[BlockedEdgeItem] = Field(default_factory=list, max_length=400)
    duration_days: int = Field(90, ge=1, le=365, description="衝擊/禁運持續天數 T_shock")
    max_depth: int = Field(5, ge=1, le=10, description="最大傳導階數")
    margin_basis: Literal["ttm", "through_the_cycle"] = Field("ttm", description="利潤率評估口徑")
    correlation_mode: Literal["common_factor", "independent"] = Field(
        "common_factor",
        description="跨次產業關聯模式：'common_factor' (共因子瓶頸 max_g) 或 'independent' (獨立多災聯集 1-prod)",
    )
    scenario_label: Optional[str] = Field(None, max_length=120, description="情境標籤")

    @model_validator(mode="after")
    def check_non_empty_shock_inputs(self) -> "MultiShockRequest":
        if not self.triggers and not self.blocked_edges:
            raise ValueError("triggers 與 blocked_edges 不可同時為空，須至少指定一項衝擊條件")
        return self


@app.post("/api/v1/simulate/multi-shock")
def run_multi_shock_simulation(req: MultiShockRequest):
    """
    執行多點同時衝擊與雙邊出口管制切邊反事實模擬 (Within-Subsector Additive + Bilateral Edge-Blocking + Exporter Foregone Sales)
    """
    try:
        result = simulate_multi_shock(
            triggers=[t.model_dump() for t in req.triggers],
            blocked_edges=[b.model_dump() for b in req.blocked_edges],
            duration_days=req.duration_days,
            max_depth=req.max_depth,
            margin_basis=req.margin_basis,
            correlation_mode=req.correlation_mode,
            scenario_label=req.scenario_label,
            db_path=DB_PATH,
        )
        return {"status": "success", "data": result}
    except ValueError as e:
        raise HTTPException(status_code=404, detail=str(e))
    except Exception:
        logger.exception("Multi-shock simulation failed (scenario_label=%s)", req.scenario_label)
        raise HTTPException(status_code=500, detail="多點與切邊衝擊模擬發生內部錯誤，請稍後再試")


class DemandTriggerItem(BaseModel):
    node_id: str = Field(..., min_length=1, description="需求砍單發起買方節點 ID")
    contraction_pct: float = Field(..., ge=1.0, le=100.0, description="終端需求或 CapEx 下修幅度 (1.0 ~ 100.0)")


class DemandShockRequest(BaseModel):
    demand_triggers: List[DemandTriggerItem] = Field(..., min_length=1, max_length=101)
    duration_days: int = Field(90, ge=1, le=365, description="砍單持續天數")
    max_depth: int = Field(5, ge=1, le=10, description="最大逆向傳導階數")
    margin_basis: Literal["ttm", "through_the_cycle"] = Field("ttm", description="利潤率評估口徑")
    bullwhip_lambda: float = Field(0.35, ge=0.0, le=0.5, description="Lee et al. (1997) 去庫存放大係數 (0.0 ~ 0.5)")
    capex_accelerator: float = Field(1.5, ge=1.0, le=1.8, description="Clark 資本設備加速因子 (1.0 ~ 1.8，含 25% 維運下限)")
    scenario_label: Optional[str] = Field(None, max_length=120, description="情境標籤")


@app.post("/api/v1/simulate/demand-shock")
def run_demand_shock_simulation(req: DemandShockRequest):
    """
    執行反向 Leontief 需求砍單與長鞭效應雙軌並列模擬 (Side-by-Side Linear Pull vs. Bullwhip Pull)
    """
    try:
        result = simulate_demand_shock(
            demand_triggers=[t.model_dump() for t in req.demand_triggers],
            duration_days=req.duration_days,
            max_depth=req.max_depth,
            margin_basis=req.margin_basis,
            bullwhip_lambda=req.bullwhip_lambda,
            capex_accelerator=req.capex_accelerator,
            scenario_label=req.scenario_label,
            db_path=DB_PATH,
        )
        return {"status": "success", "data": result}
    except ValueError as e:
        raise HTTPException(status_code=404, detail=str(e))
    except Exception:
        logger.exception("Demand-shock simulation failed (scenario_label=%s)", req.scenario_label)
        raise HTTPException(status_code=500, detail="反向需求砍單模擬發生內部錯誤，請稍後再試")


@app.get("/api/v1/simulate/systemic-risk")
def get_systemic_risk_rankings(
    request: Request,
    shock_pct: float = Query(50.0, ge=1.0, le=100.0, description="基準斷鏈衝擊幅度 (%)"),
    duration_days: int = Query(90, ge=1, le=365, description="斷鏈持續天數 T_shock"),
    max_depth: int = Query(5, ge=1, le=10, description="最大傳導階數"),
    margin_basis: Literal["ttm", "through_the_cycle"] = Query(
        "ttm", description="利潤率口徑 ('ttm' | 'through_the_cycle')"
    ),
):
    """
    取得全供應鏈節點之系統性風險脆弱度排行 (預設依外溢附加價值損失 Spillover VAaR 排序)
    """
    try:
        return _cached_json_response(
            request=request,
            namespace="systemic_risk",
            params_key=(round(float(shock_pct), 4), int(duration_days), int(max_depth), margin_basis),
            producer=lambda: {
                "status": "success",
                "data": calculate_systemic_risk_index(
                    shock_magnitude_pct=shock_pct,
                    duration_days=duration_days,
                    max_depth=max_depth,
                    margin_basis=margin_basis,
                    db_path=DB_PATH,
                ),
            },
            cache_control="public, max-age=30, must-revalidate",
        )
    except Exception:
        logger.exception(
            "Systemic risk ranking failed (shock_pct=%s, duration_days=%s, max_depth=%s, margin_basis=%s)",
            shock_pct,
            duration_days,
            max_depth,
            margin_basis,
        )
        raise HTTPException(status_code=500, detail="系統性風險評估發生內部錯誤，請稍後再試")


# ==============================================================================
# Phase 3B Module 3: Portfolio Indirect Single-Source Exposure X-Ray Endpoints
# ==============================================================================


@app.get("/api/v1/portfolio/presets")
def get_portfolio_preset_templates(request: Request):
    """取得 3 組內建代表性投資組合預設範本 (支援快取與 ETag/304)"""
    return _cached_json_response(
        request=request,
        namespace="portfolio_presets",
        params_key=(),
        producer=lambda: {"status": "success", "data": get_portfolio_presets(db_path=DB_PATH)},
        cache_control="public, max-age=60, must-revalidate",
    )


class PortfolioHoldingItem(BaseModel):
    node_id: str = Field(..., min_length=1, description="持股企業節點 ID (e.g. 'COMP_NVIDIA')")
    weight_pct: float = Field(..., gt=0.0, le=1e12, description="持股權重 (> 0，自動正規化)")

    @model_validator(mode="after")
    def validate_holding_item(self) -> "PortfolioHoldingItem":
        self.node_id = self.node_id.strip()
        if not self.node_id:
            raise ValueError("node_id 不可為空白")
        if not math.isfinite(self.weight_pct):
            raise ValueError("weight_pct 必須為有限正數")
        return self


class PortfolioXRayRequest(BaseModel):
    holdings: List[PortfolioHoldingItem] = Field(..., min_length=1, max_length=101)
    shock_magnitude_pct: float = Field(50.0, gt=0.0, le=100.0, description="基準斷鏈衝擊幅度 (0, 100]")
    duration_days: int = Field(90, ge=1, le=365, description="斷鏈持續天數 T_shock")
    max_depth: int = Field(5, ge=1, le=10, description="最大傳導階數")
    margin_basis: Literal["ttm", "through_the_cycle"] = Field("ttm", description="利潤率口徑")

    @model_validator(mode="after")
    def validate_unique_holdings(self) -> "PortfolioXRayRequest":
        if not math.isfinite(self.shock_magnitude_pct):
            raise ValueError("shock_magnitude_pct 必須為有限數值")
        seen = set()
        duplicates = []
        for item in self.holdings:
            if item.node_id in seen:
                duplicates.append(item.node_id)
            seen.add(item.node_id)
        if duplicates:
            raise ValueError(f"持股清單包含重複節點: {', '.join(sorted(set(duplicates)))}")
        return self


@app.post("/api/v1/portfolio/xray")
def run_portfolio_xray(req: PortfolioXRayRequest):
    """
    執行投資組合間接單一瓶頸曝險 X 光掃描：
    複用共單調 Ghosh 引擎掃描全網 101 個候選瓶頸與 11 國穿透風險，輸出隱藏間接瓶頸與帳面/穿透國別對比。
    """
    try:
        result = analyze_portfolio_xray(
            holdings=[h.model_dump() for h in req.holdings],
            shock_magnitude_pct=req.shock_magnitude_pct,
            duration_days=req.duration_days,
            max_depth=req.max_depth,
            margin_basis=req.margin_basis,
            db_path=DB_PATH,
        )
        return {"status": "success", "data": result}
    except ValueError as e:
        msg = str(e)
        status_code = 404 if "不存在" in msg else 422
        raise HTTPException(status_code=status_code, detail=msg)
    except Exception:
        logger.exception("Portfolio X-Ray analysis failed (holdings_count=%d)", len(req.holdings))
        raise HTTPException(status_code=500, detail="投資組合 X 光掃描發生內部錯誤，請稍後再試")


# ==============================================================================
# Phase 3B Module 4: Simulation History API (shock_simulation_logs)
# ==============================================================================


@app.get("/api/v1/simulate/history")
def get_simulation_history_list(
    limit: int = Query(25, ge=1, le=100, description="回傳最近筆數 (1~100)"),
    scenario_type: Optional[
        Literal["SINGLE_SUPPLY", "MULTI_SUPPLY", "EDGE_BLOCK", "DEMAND_PULL"]
    ] = Query(None, description="依模擬情境類型篩選"),
    margin_basis: Optional[Literal["ttm", "through_the_cycle"]] = Query(
        None, description="依利潤率口徑篩選"
    ),
):
    """取得最近持久化之斷鏈/地緣/需求模擬歷史紀錄清單（最新優先）"""
    try:
        payload = list_simulation_history(
            limit=limit,
            scenario_type=scenario_type,
            margin_basis=margin_basis,
            db_path=DB_PATH,
        )
        return {"status": "success", **payload}
    except Exception:
        logger.exception("Failed to list simulation history")
        raise HTTPException(status_code=500, detail="讀取模擬歷史紀錄失敗，請稍後再試")


@app.get("/api/v1/simulate/history/{simulation_id}")
def get_simulation_history_item(
    simulation_id: int = FastAPIPath(..., ge=1, description="模擬紀錄 ID"),
):
    """取得單筆持久化模擬紀錄之完整結構化明細（支援畫布重播與情境 A/B 對照）"""
    try:
        detail = get_simulation_history_detail(simulation_id=simulation_id, db_path=DB_PATH)
    except Exception:
        logger.exception("Failed to fetch simulation history detail (id=%s)", simulation_id)
        raise HTTPException(status_code=500, detail="讀取模擬紀錄明細失敗，請稍後再試")
    if detail is None:
        raise HTTPException(status_code=404, detail=f"模擬歷史紀錄不存在: {simulation_id}")
    return {"status": "success", "data": detail}


@app.delete("/api/v1/simulate/history/{simulation_id}")
def delete_simulation_history_item(
    simulation_id: int = FastAPIPath(..., ge=1, description="欲刪除之模擬紀錄 ID"),
):
    """刪除指定 simulation_id 之模擬歷史紀錄"""
    try:
        deleted = delete_simulation_history(simulation_id=simulation_id, db_path=DB_PATH)
    except Exception:
        logger.exception("Failed to delete simulation history item (id=%s)", simulation_id)
        raise HTTPException(status_code=500, detail="刪除模擬歷史紀錄失敗，請稍後再試")
    if not deleted:
        raise HTTPException(status_code=404, detail=f"模擬歷史紀錄不存在: {simulation_id}")
    return {"status": "success", "deleted_simulation_id": simulation_id}


# ==============================================================================
# Phase 4: Market Valuation & Cycle Radar API
# ==============================================================================


def _query_valuation_radar_payload(
    pure_play_only: bool,
    layer_id: Optional[int],
    subsector_code: Optional[str],
) -> Dict[str, Any]:
    # 計算 90d TTM 系統性外溢 VAaR 對照表 (重用既有共單調 Ghosh 引擎)
    sys_rankings = calculate_systemic_risk_index(
        shock_magnitude_pct=50.0,
        duration_days=90,
        max_depth=5,
        margin_basis="ttm",
        db_path=DB_PATH,
    )
    spillover_map: Dict[str, float] = {
        str(entry["node_id"]): round(float(entry.get("spillover_value_added_loss_bil") or 0.0), 2)
        for entry in sys_rankings
    }

    conn = get_db()
    try:
        cursor = conn.cursor()
        latest_row = cursor.execute(
            "SELECT MAX(fetched_at) AS latest_fetched_at FROM companies WHERE fetched_at IS NOT NULL"
        ).fetchone()
        fetched_at_latest = str(latest_row["latest_fetched_at"]) if (latest_row and latest_row["latest_fetched_at"]) else None

        clauses: List[str] = ["n.company_id IS NOT NULL"]
        params: List[Any] = []
        if pure_play_only:
            clauses.append("c.valuation_scope = 'STANDALONE_EQUITY'")
        if layer_id is not None:
            clauses.append("n.layer_id = ?")
            params.append(int(layer_id))
        if subsector_code is not None:
            clauses.append("s.code = ?")
            params.append(subsector_code)

        where_sql = " AND ".join(clauses)
        cursor.execute(
            f"""
            SELECT
                n.node_id, n.name_zh, n.name_en, n.layer_id, n.subsector_id, n.metadata,
                l.code AS layer_code, l.name_zh AS layer_name_zh, l.name_en AS layer_name_en,
                s.code AS subsector_code, s.name_zh AS subsector_name_zh, s.name_en AS subsector_name_en,
                c.ticker, c.exchange, c.headquarters_country,
                c.market_cap_usd_bil, c.annual_revenue_usd_bil,
                c.gross_margin_pct, c.operating_margin_pct,
                c.segment_gross_margin_pct, c.segment_operating_margin_pct,
                c.through_the_cycle_gm_pct, c.through_the_cycle_om_pct,
                c.rd_intensity_pct,
                c.moat_tier, c.geopolitical_status, c.entity_scope, c.segment_revenue_ratio,
                c.share_price_local, c.price_currency, c.week_52_high, c.week_52_low,
                c.price_52w_position_pct, c.trailing_pe, c.forward_pe,
                c.ev_to_ebitda, c.ev_to_sales, c.beta,
                c.valuation_scope, c.cyclical_peak_trap,
                c.data_source, c.fiscal_period, c.fetched_at
            FROM nodes n
            JOIN companies c ON n.company_id = c.company_id
            LEFT JOIN layers l ON n.layer_id = l.layer_id
            LEFT JOIN subsectors s ON n.subsector_id = s.subsector_id
            WHERE {where_sql}
            ORDER BY n.layer_id ASC, COALESCE(c.market_cap_usd_bil, 0) DESC, n.node_id ASC
            """,
            tuple(params),
        )
        rows = cursor.fetchall()
    finally:
        conn.close()

    items: List[Dict[str, Any]] = []
    listed_count = 0
    pure_play_count = 0
    parent_equity_count = 0
    private_no_quote_count = 0
    cyclical_trap_count = 0

    for row in rows:
        r = dict(row)
        meta = _parse_json_safe(r.get("metadata"), default={}) or {}
        vscope = r.get("valuation_scope") or "PRIVATE_NO_QUOTE"
        is_trap = bool(r.get("cyclical_peak_trap"))

        if vscope == "STANDALONE_EQUITY":
            listed_count += 1
            pure_play_count += 1
        elif vscope == "PARENT_EQUITY":
            listed_count += 1
            parent_equity_count += 1
        else:
            private_no_quote_count += 1
        if is_trap:
            cyclical_trap_count += 1

        seg_gm = r.get("segment_gross_margin_pct")
        seg_om = r.get("segment_operating_margin_pct")
        eff_gm = seg_gm if seg_gm is not None else r.get("gross_margin_pct")
        eff_om = seg_om if seg_om is not None else r.get("operating_margin_pct")

        nid = str(r["node_id"])
        items.append(
            {
                "node_id": nid,
                "name_zh": r["name_zh"],
                "name_en": r["name_en"],
                "short_en": meta.get("short_en") or r["name_en"],
                "ticker": r["ticker"],
                "exchange": r["exchange"],
                "headquarters_country": r["headquarters_country"],
                "layer_id": r["layer_id"],
                "layer_code": r["layer_code"],
                "layer_name_zh": r["layer_name_zh"],
                "layer_name_en": r["layer_name_en"],
                "subsector_id": r["subsector_id"],
                "subsector_code": r["subsector_code"],
                "subsector_name_zh": r["subsector_name_zh"],
                "subsector_name_en": r["subsector_name_en"],
                "market_cap_usd_bil": r["market_cap_usd_bil"],
                "annual_revenue_usd_bil": r["annual_revenue_usd_bil"],
                "gross_margin_pct": r["gross_margin_pct"],
                "operating_margin_pct": r["operating_margin_pct"],
                "segment_gross_margin_pct": seg_gm,
                "segment_operating_margin_pct": seg_om,
                "effective_gross_margin_pct": eff_gm,
                "effective_operating_margin_pct": eff_om,
                "through_the_cycle_gm_pct": r["through_the_cycle_gm_pct"],
                "through_the_cycle_om_pct": r["through_the_cycle_om_pct"],
                "rd_intensity_pct": r["rd_intensity_pct"],
                "moat_tier": r["moat_tier"] or "NARROW_MOAT",
                "geopolitical_status": r["geopolitical_status"] or "CLEAN",
                "entity_scope": r["entity_scope"] or "CONSOLIDATED",
                "segment_revenue_ratio": r["segment_revenue_ratio"] if r["segment_revenue_ratio"] is not None else 1.0,
                "valuation_scope": vscope,
                "cyclical_peak_trap": is_trap,
                "share_price_local": r["share_price_local"],
                "price_currency": r["price_currency"],
                "week_52_high": r["week_52_high"],
                "week_52_low": r["week_52_low"],
                "price_52w_position_pct": r["price_52w_position_pct"],
                "trailing_pe": r["trailing_pe"],
                "forward_pe": r["forward_pe"],
                "ev_to_ebitda": r["ev_to_ebitda"],
                "ev_to_sales": r["ev_to_sales"],
                "beta": r["beta"],
                "spillover_value_added_loss_bil": spillover_map.get(nid, 0.0),
                "data_source": r["data_source"] or "annual_report_curated",
                "fiscal_period": r["fiscal_period"],
                "fetched_at": r["fetched_at"],
            }
        )

    return {
        "status": "success",
        "data": items,
        "summary": {
            "total_count": len(items),
            "listed_count": listed_count,
            "pure_play_count": pure_play_count,
            "parent_equity_count": parent_equity_count,
            "private_no_quote_count": private_no_quote_count,
            "cyclical_trap_count": cyclical_trap_count,
            "fetched_at_latest": fetched_at_latest,
            "as_of_date": fetched_at_latest[:10] if fetched_at_latest else None,
            "filters": {
                "pure_play_only": pure_play_only,
                "layer_id": layer_id,
                "subsector_code": subsector_code,
            },
        },
    }


@app.get("/api/v1/valuation/radar")
def get_valuation_radar(
    request: Request,
    pure_play_only: bool = Query(False, description="僅回傳獨立上市主體 (STANDALONE_EQUITY)"),
    layer_id: Optional[int] = Query(None, ge=1, le=8, description="篩選特定層級 (1~8)"),
    subsector_code: Optional[str] = Query(
        None,
        min_length=1,
        max_length=64,
        pattern=r"^[A-Za-z0-9_]+$",
        description="篩選特定 MECE 次產業代碼 (e.g. L5_ADVANCED_FOUNDRY)",
    ),
):
    """
    取得估值與景氣雷達資料面板 (全 101 家企業估值倍數、52 週股價位階、利潤率、景氣高點警示與 90d TTM 外溢 VAaR；支援主檔指紋快取與 ETag/304)
    """
    norm_sub = subsector_code.strip().upper() if subsector_code else None
    try:
        return _cached_json_response(
            request=request,
            namespace="valuation_radar",
            params_key=(bool(pure_play_only), layer_id, norm_sub),
            producer=lambda: _query_valuation_radar_payload(
                pure_play_only=bool(pure_play_only),
                layer_id=layer_id,
                subsector_code=norm_sub,
            ),
            cache_control="public, max-age=60, must-revalidate",
        )
    except Exception:
        logger.exception(
            "Valuation radar query failed (pure_play_only=%s, layer_id=%s, subsector_code=%s)",
            pure_play_only,
            layer_id,
            norm_sub,
        )
        raise HTTPException(status_code=500, detail="估值雷達資料查詢發生內部錯誤，請稍後再試")


if __name__ == "__main__":
    import uvicorn

    uvicorn.run("main:app", host="127.0.0.1", port=8000, reload=True)
