"""
Tech Supply Chain Atlas - 後端、資料庫、拓撲、FastAPI ASGI HTTP 與計量經濟衝擊引擎單元驗證測試套件 (Phase 2 / P1 強化版)
遵循真實性與可檢驗性 (Reproducibility) 與測試資料庫嚴格隔離核心原則
"""

import json
import shutil
import sqlite3
import tempfile
import unittest
from collections import defaultdict
from pathlib import Path
from unittest.mock import patch

BASE_DIR = Path(__file__).resolve().parent
REPO_ROOT = BASE_DIR.parent
DB_PATH = BASE_DIR / "atlas.db"
TAXONOMY_SEED = REPO_ROOT / "data" / "taxonomy" / "8_layers_definition.json"
NODES_SEED = REPO_ROOT / "data" / "seed" / "sample_nodes.json"
EDGES_SEED = REPO_ROOT / "data" / "seed" / "sample_edges.json"
FINANCIALS_SNAPSHOT = REPO_ROOT / "data" / "seed" / "financials_snapshot.json"

from app.core.simulation import (
    SupplyGraphCache,
    analyze_portfolio_xray,
    build_transmission_context,
    build_transmission_matrix,
    calculate_systemic_risk_index,
    compute_edge_transmission,
    delete_simulation_history,
    get_db_connection,
    get_portfolio_presets,
    get_simulation_history_detail,
    get_simulation_presets,
    list_simulation_history,
    load_geopolitical_restrictions,
    load_supply_graph,
    simulate_demand_shock,
    simulate_multi_shock,
    simulate_supply_shock,
)


class TestDatabaseAndSeeds(unittest.TestCase):
    def setUp(self):
        self.conn = get_db_connection(DB_PATH)
        self.cursor = self.conn.cursor()

    def tearDown(self):
        self.conn.close()

    def test_no_empty_root_atlas_db(self):
        """驗證專案根目錄不存在 0-byte 空殼 atlas.db"""
        root_db = REPO_ROOT / "atlas.db"
        self.assertFalse(root_db.exists(), "專案根目錄不應殘留空殼 atlas.db")

    def test_sqlite_pragmas_and_foreign_key_enforcement(self):
        """驗證連線強制啟用 PRAGMA foreign_keys=ON 與 WAL 模式，且無外鍵違規"""
        self.cursor.execute("PRAGMA foreign_keys;")
        fk_enabled = self.cursor.fetchone()[0]
        self.assertEqual(fk_enabled, 1, "SQLite 必須啟用 PRAGMA foreign_keys = ON")

        self.cursor.execute("PRAGMA journal_mode;")
        journal_mode = str(self.cursor.fetchone()[0]).lower()
        self.assertEqual(journal_mode, "wal", "SQLite 必須啟用 WAL 日誌模式")

        self.cursor.execute("PRAGMA foreign_key_check;")
        violations = self.cursor.fetchall()
        self.assertEqual(len(violations), 0, f"偵測到外鍵違規: {violations}")

        # 驗證寫入無效外鍵確實會被 SQLite 攔截
        with self.assertRaises(sqlite3.IntegrityError):
            self.cursor.execute(
                """
                INSERT INTO nodes (node_id, node_type, name_zh, name_en, layer_id, company_id)
                VALUES ('TEST_ORPHAN_FK', 'COMPANY', '測試', 'Test', 1, 999999)
                """
            )
        self.conn.rollback()

    def test_database_record_counts_and_full_company_linkage(self):
        """驗證 8 大層級、48 MECE 次產業、101 檔節點 (含 Ajinomoto/Hoya) 與 101 筆隔離企業財報 1-to-1 連結"""
        with open(NODES_SEED, "r", encoding="utf-8") as f:
            seed_nodes = json.load(f)
        with open(EDGES_SEED, "r", encoding="utf-8") as f:
            seed_edges = json.load(f)
        with open(TAXONOMY_SEED, "r", encoding="utf-8") as f:
            seed_tax = json.load(f)
        expected_subsectors = sum(len(layer.get("subsectors", [])) for layer in seed_tax)

        self.cursor.execute("SELECT count(*) FROM layers")
        self.assertEqual(self.cursor.fetchone()[0], 8, "應有 8 大層級")

        self.cursor.execute("SELECT count(*) FROM subsectors")
        self.assertEqual(self.cursor.fetchone()[0], expected_subsectors)
        self.assertEqual(expected_subsectors, 48, "拆分複合次產業並加入 ABF 膜/EUV 光罩基板後應為 48 個 MECE 次產業")

        self.cursor.execute("SELECT count(*) FROM nodes")
        self.assertEqual(self.cursor.fetchone()[0], len(seed_nodes), "節點數須與種子檔精確一致")
        self.assertEqual(len(seed_nodes), 101, "加入 Ajinomoto 與 Hoya 後節點數應精確為 101 檔")

        self.cursor.execute("SELECT count(*) FROM companies")
        self.assertEqual(self.cursor.fetchone()[0], 101, "companies 表應精確涵蓋全 101 家企業")

        self.cursor.execute("SELECT count(*) FROM nodes WHERE company_id IS NOT NULL")
        self.assertEqual(self.cursor.fetchone()[0], 101, "全 101 個節點均須連結至 companies")

        self.cursor.execute("SELECT count(DISTINCT company_id) FROM nodes")
        self.assertEqual(self.cursor.fetchone()[0], 101, "每個企業節點須對應獨立 company_id")

        self.cursor.execute("SELECT count(*) FROM nodes WHERE subsector_id IS NOT NULL")
        self.assertEqual(self.cursor.fetchone()[0], 101, "全 101 個節點均須對應有效 subsector_id")

        self.cursor.execute("SELECT count(*) FROM edges")
        self.assertEqual(self.cursor.fetchone()[0], len(seed_edges), "依賴邊數量須精確對齊正規化種子檔")
        self.assertGreaterEqual(len(seed_edges), 350, "補齊關鍵邊後正規化依賴邊數應 >= 350")

        # 驗證種子檔 sample_nodes.json 已移除過時硬編碼 market_cap_bil
        for n in seed_nodes:
            self.assertNotIn(
                "market_cap_bil",
                n.get("metadata", {}),
                f"{n['node_id']} 之 sample_nodes.json 不應殘留過時硬編碼 market_cap_bil",
            )

    def test_mece_subsector_share_conservation_and_dynamic_margins(self):
        """P0-C 強制守恆：每一個次產業之 SUM(global_market_share_pct) <= 100.0%，且 avg_margin_pct 由企業財報動態計算"""
        self.cursor.execute(
            """
            SELECT s.subsector_id, s.code, s.avg_margin_pct,
                   COUNT(n.node_id) AS cnt,
                   COALESCE(SUM(n.global_market_share_pct), 0.0) AS sum_share
            FROM subsectors s
            LEFT JOIN nodes n ON n.subsector_id = s.subsector_id
            GROUP BY s.subsector_id
            """
        )
        sub_rows = self.cursor.fetchall()
        self.assertEqual(len(sub_rows), 48)
        for sr in sub_rows:
            self.assertGreater(sr["cnt"], 0, f"次產業 {sr['code']} 不應為空")
            self.assertLessEqual(
                sr["sum_share"],
                100.0 + 1e-6,
                f"次產業 {sr['code']} 市佔率總和 {sr['sum_share']}% 超過 100%！違反 MECE 守恆",
            )

            # 驗證動態 avg_margin_pct 與 companies 表一致
            self.cursor.execute(
                """
                SELECT ROUND(
                    COALESCE(
                        (
                            SELECT AVG(COALESCE(c.segment_operating_margin_pct, c.operating_margin_pct))
                            FROM nodes n JOIN companies c ON n.company_id = c.company_id
                            WHERE n.subsector_id = ? AND c.entity_scope != 'INTERNAL_DIVISION'
                        ),
                        (
                            SELECT AVG(COALESCE(c.segment_operating_margin_pct, c.operating_margin_pct))
                            FROM nodes n JOIN companies c ON n.company_id = c.company_id
                            WHERE n.subsector_id = ?
                        )
                    ),
                    2
                )
                """,
                (sr["subsector_id"], sr["subsector_id"]),
            )
            expected_avg = float(self.cursor.fetchone()[0])
            self.assertAlmostEqual(
                float(sr["avg_margin_pct"]),
                expected_avg,
                places=2,
                msg=f"次產業 {sr['code']} avg_margin_pct ({sr['avg_margin_pct']}) 與即時企業財報平均 ({expected_avg}) 不符",
            )

    def test_supplier_revenue_exposure_conservation_and_hcc_reconciliation(self):
        """P0-C 強制守恆：每家供應商 SUM(supplier_revenue_share_pct) <= 100.0%，且所有 >=20% 單一客戶曝險與 HCC 一致"""
        self.cursor.execute(
            """
            SELECT source_node_id, target_node_id, flow_channel,
                   supplier_revenue_share_pct, revenue_exposure_pct
            FROM edges
            """
        )
        by_src = defaultdict(list)
        valid_channels = {"CONSUMABLE_OPEX", "COMPONENT_BOM", "CAPEX_EQUIPMENT", "RND_IP_LICENSE", "CAPEX_INFRA"}
        for r in self.cursor.fetchall():
            self.assertIn(r["flow_channel"], valid_channels)
            self.assertIsNotNone(r["supplier_revenue_share_pct"])
            self.assertAlmostEqual(r["supplier_revenue_share_pct"], r["revenue_exposure_pct"], places=2)
            by_src[r["source_node_id"]].append(dict(r))

        self.cursor.execute("SELECT node_id, high_concentration_customer_json FROM companies")
        hcc_by_node = {
            r["node_id"]: json.loads(r["high_concentration_customer_json"])
            if r["high_concentration_customer_json"]
            else None
            for r in self.cursor.fetchall()
        }

        for src, lst in by_src.items():
            total_share = sum(x["supplier_revenue_share_pct"] for x in lst)
            self.assertLessEqual(
                total_share,
                100.0 + 1e-6,
                f"供應商 {src} 總營收曝險加總 {total_share:.1f}% > 100%！違反會計守恆",
            )
            max_edge_share = max(x["supplier_revenue_share_pct"] for x in lst)
            hcc = hcc_by_node.get(src)
            if max_edge_share >= 20.0:
                self.assertIsNotNone(
                    hcc,
                    f"供應商 {src} 單一客戶最大曝險達 {max_edge_share}% (>=20%)，但缺少 high_concentration_customer",
                )
                self.assertAlmostEqual(
                    float(hcc["exposurePct"]),
                    max_edge_share,
                    delta=0.5,
                    msg=f"供應商 {src} HCC exposurePct ({hcc['exposurePct']}%) 與最大邊 ({max_edge_share}%) 矛盾",
                )

        # 明確驗證 TRUMPF 矛盾已根治 (FY2024/25 年報：EUV €724M / (EUV €724M + Electronics €442M) = 62.1%)
        self.assertEqual(hcc_by_node["COMP_TRUMPF"]["exposurePct"], 62.0)

        # 驗證 Hoya 歷史 IFRS full-COGS 校正 (無 86.4% 假毛利) 與 DISCO 完整年度 D&A (非 0.2% 季報殘值)
        self.cursor.execute(
            "SELECT gross_margin_pct, through_the_cycle_gm_pct, da_intensity_pct, segment_revenue_ratio FROM companies WHERE node_id = ?",
            ("COMP_HOYA",),
        )
        hoya_row = self.cursor.fetchone()
        self.assertLess(abs(hoya_row["gross_margin_pct"] - hoya_row["through_the_cycle_gm_pct"]), 5.0)
        self.assertLess(hoya_row["through_the_cycle_gm_pct"], 65.0)

        self.cursor.execute("SELECT da_intensity_pct FROM companies WHERE node_id = ?", ("COMP_DISCO",))
        self.assertGreaterEqual(self.cursor.fetchone()["da_intensity_pct"], 2.0)

        self.cursor.execute("SELECT segment_revenue_ratio FROM companies WHERE node_id = ?", ("COMP_TRUMPF",))
        self.assertAlmostEqual(self.cursor.fetchone()["segment_revenue_ratio"], 0.27, places=2)

        # 驗證 Wolfspeed -> Tesla 為車用碳化矽零組件 COMPONENT_BOM 而非晶圓廠耗材
        self.cursor.execute(
            "SELECT flow_channel FROM edges WHERE source_node_id = 'COMP_WOLFSPEED' AND target_node_id = 'COMP_TESLA'"
        )
        self.assertEqual(self.cursor.fetchone()["flow_channel"], "COMPONENT_BOM")

    def test_all_companies_complete_non_null_financials_and_history_panel(self):
        """驗證全 101 家公司具備 4Q GAAP TTM/策展財報、跨景氣週期利潤率與 3Y-4Y 年度面板"""
        self.cursor.execute(
            """
            SELECT n.node_id, c.company_id, c.ticker, c.annual_revenue_usd_bil, c.gross_margin_pct,
                   c.operating_margin_pct, c.through_the_cycle_gm_pct, c.through_the_cycle_om_pct,
                   c.rd_intensity_pct, c.inventory_days, c.capex_intensity_pct,
                   c.data_source, c.ttm_basis, c.fiscal_period, c.source_note,
                   c.entity_scope, c.segment_revenue_ratio
            FROM nodes n
            JOIN companies c ON n.company_id = c.company_id
            """
        )
        rows = self.cursor.fetchall()
        self.assertEqual(len(rows), 101)

        q4_count = 0
        for r in rows:
            nid = r["node_id"]
            self.assertIsNotNone(r["annual_revenue_usd_bil"], f"{nid} 缺少年營收")
            self.assertGreater(r["annual_revenue_usd_bil"], 0.0, f"{nid} 年營收須 > 0")
            self.assertIsNotNone(r["gross_margin_pct"], f"{nid} 缺少毛利率")
            self.assertIsNotNone(r["operating_margin_pct"], f"{nid} 缺少營業利益率")
            self.assertIsNotNone(r["through_the_cycle_gm_pct"], f"{nid} 缺少跨週期毛利率")
            self.assertIsNotNone(r["through_the_cycle_om_pct"], f"{nid} 缺少跨週期營益率")
            self.assertIsNotNone(r["rd_intensity_pct"], f"{nid} 缺少研發強度")
            self.assertGreaterEqual(r["rd_intensity_pct"], 0.0, f"{nid} 研發強度不可為負")
            self.assertIsNotNone(r["inventory_days"], f"{nid} 缺少存貨週轉天數 DIO")
            self.assertGreaterEqual(r["inventory_days"], 0.0, f"{nid} DIO 不可為負")
            self.assertIsNotNone(r["capex_intensity_pct"], f"{nid} 缺少 CapEx 強度")
            self.assertIn(r["data_source"], ("yfinance_live", "annual_report_curated"), f"{nid} data_source 無效")
            self.assertTrue(bool(r["fiscal_period"]), f"{nid} 缺少 fiscal_period")
            self.assertTrue(bool(r["source_note"]), f"{nid} 缺少 source_note")
            self.assertIn(r["entity_scope"], ("CONSOLIDATED", "BUSINESS_UNIT", "INTERNAL_DIVISION"))
            self.assertGreaterEqual(r["segment_revenue_ratio"], 0.0)
            self.assertLessEqual(r["segment_revenue_ratio"], 1.0)
            if r["ttm_basis"] == "quarterly_4q_gaap":
                q4_count += 1

            # 驗證 3Y-4Y 歷史面板表涵蓋每家企業 (>= 2 年以上年度記錄)
            self.cursor.execute(
                "SELECT count(*) FROM company_financial_history WHERE company_id = ?",
                (r["company_id"],),
            )
            hist_cnt = self.cursor.fetchone()[0]
            self.assertGreaterEqual(hist_cnt, 2, f"{nid} 缺少多年期年度財報歷史面板 (僅 {hist_cnt} 筆)")

        self.assertGreaterEqual(q4_count, 85, f"應有絕大多數上市企業對齊 4Q GAAP TTM，實際僅 {q4_count} 家")

        # 抽查修正後之 IFRS/HKEX/J-GAAP/4Q GAAP 合理性 (SMIC 幣別、DISCO SG&A、Hoya IFRS、SNPS GAAP)
        by_node = {r["node_id"]: dict(r) for r in rows}
        self.assertGreater(by_node["COMP_SMIC"]["annual_revenue_usd_bil"], 6.0, "SMIC USD 營收不應被 HKD/CNY 匯率誤除")
        self.assertLess(by_node["COMP_DISCO"]["operating_margin_pct"], 55.0, "DISCO 營益率須正確扣除 SG&A")
        self.assertLess(by_node["COMP_HOYA"]["gross_margin_pct"], 70.0, "Hoya 合併毛利率須校正 IFRS 性質別費用法")
        self.assertLess(by_node["COMP_SYNOPSYS"]["gross_margin_pct"], 78.0, "Synopsys 應採 4Q GAAP 毛利率 (~72.4%) 而非 tk.info 虛高值")

    def test_scope_isolation_segment_margins_and_curated_fallbacks(self):
        """驗證 Apple/Huawei/Alphawave 內部隔離、L8 範疇標準化、部門利潤率隔離、Qnity 分拆及私有企業策展溯源"""
        self.cursor.execute(
            """
            SELECT node_id, company_id, ticker, name_en, entity_scope, segment_revenue_ratio,
                   gross_margin_pct, operating_margin_pct, segment_gross_margin_pct, segment_operating_margin_pct,
                   data_source, source_note, geopolitical_status
            FROM companies
            """
        )
        by_node = {r["node_id"]: dict(r) for r in self.cursor.fetchall()}

        # 1. DuPont 分拆後 Qnity Electronics (NYSE: Q) 純電子材料合併口徑驗證
        qnity = by_node["COMP_DUPONT"]
        self.assertEqual(qnity["ticker"], "Q", "COMP_DUPONT 分拆後須指向 Qnity Electronics (NYSE: Q)")
        self.assertEqual(qnity["entity_scope"], "CONSOLIDATED")
        self.assertEqual(qnity["segment_revenue_ratio"], 1.0)
        self.assertIn("Qnity", qnity["name_en"])
        self.assertIn("Qnity", qnity["source_note"])

        # 2. Apple Silicon / Huawei HiSilicon / Alphawave 內部隔離 (segment_revenue_ratio == 0.0)
        for internal_id in ("COMP_APPLE_SILICON", "COMP_HUAWEI_HISILICON", "COMP_ALPHAWAVE"):
            self.assertEqual(by_node[internal_id]["entity_scope"], "INTERNAL_DIVISION", f"{internal_id} 應為 INTERNAL_DIVISION")
            self.assertEqual(by_node[internal_id]["segment_revenue_ratio"], 0.0, f"{internal_id} 佔比須為 0.0")

        self.assertNotEqual(by_node["COMP_APPLE_SILICON"]["company_id"], by_node["COMP_APPLE"]["company_id"])
        self.assertNotEqual(by_node["COMP_HUAWEI_HISILICON"]["company_id"], by_node["COMP_HUAWEI_ICT"]["company_id"])
        self.assertNotEqual(by_node["COMP_ALPHAWAVE"]["company_id"], by_node["COMP_QUALCOMM"]["company_id"])

        # 3. L8 與多角化集團 BUSINESS_UNIT 標準化與部門利潤率隔離
        for bu_node in (
            "COMP_MICROSOFT",
            "COMP_APPLE",
            "COMP_BROADCOM",
            "COMP_META",
            "COMP_AMAZON",
            "COMP_GOOGLE",
            "COMP_SIEMENS_EDA",
            "COMP_SAMSUNG_FOUNDRY",
            "COMP_SAMSUNG_MEMORY",
            "COMP_TRUMPF",
            "COMP_AMPHENOL",
            "COMP_SHIN_ETSU",
            "COMP_NIKON",
            "COMP_AJINOMOTO",
            "COMP_HOYA",
        ):
            self.assertEqual(by_node[bu_node]["entity_scope"], "BUSINESS_UNIT", f"{bu_node} 應為 BUSINESS_UNIT")
            self.assertGreater(by_node[bu_node]["segment_revenue_ratio"], 0.0)
            self.assertLess(by_node[bu_node]["segment_revenue_ratio"], 1.0)

        # 部門利潤率隔離驗證 (Samsung Foundry != Memory boom OM; AWS != Retail OM; Ajinomoto ABF != Food OM)
        self.assertLess(by_node["COMP_SAMSUNG_FOUNDRY"]["segment_operating_margin_pct"], 5.0)
        self.assertGreater(by_node["COMP_SAMSUNG_MEMORY"]["segment_operating_margin_pct"], 20.0)
        self.assertGreater(by_node["COMP_AMAZON"]["segment_operating_margin_pct"], 30.0)
        self.assertGreater(by_node["COMP_AJINOMOTO"]["segment_operating_margin_pct"], 45.0)
        self.assertGreater(by_node["COMP_HOYA"]["segment_operating_margin_pct"], 45.0)
        self.assertAlmostEqual(by_node["COMP_APPLE"]["segment_gross_margin_pct"], 36.8, places=1)

        # 三星雙部門合計 <= 0.45
        samsung_ds_sum = by_node["COMP_SAMSUNG_FOUNDRY"]["segment_revenue_ratio"] + by_node["COMP_SAMSUNG_MEMORY"]["segment_revenue_ratio"]
        self.assertLessEqual(samsung_ds_sum, 0.45)

        # 4. 非公開與已下市企業年報策展溯源
        for curated_node in ("COMP_CARL_ZEISS", "COMP_JSR", "COMP_SHINKO", "COMP_ALPHAWAVE", "COMP_TRUMPF", "COMP_HUAWEI_HISILICON", "COMP_HUAWEI_ICT", "COMP_YMTC"):
            self.assertEqual(by_node[curated_node]["data_source"], "annual_report_curated")

        # 5. 地緣政治實體清單標籤驗證
        for el_node in ("COMP_SMIC", "COMP_NAURA", "COMP_HUAWEI_HISILICON", "COMP_HUAWEI_ICT", "COMP_YMTC"):
            self.assertEqual(by_node[el_node]["geopolitical_status"], "ENTITY_LIST", f"{el_node} 應標記為 ENTITY_LIST")

        # 6. 快照檔完整性
        self.assertTrue(FINANCIALS_SNAPSHOT.exists())
        with open(FINANCIALS_SNAPSHOT, "r", encoding="utf-8") as f:
            snap = json.load(f)
        self.assertEqual(snap["metadata"]["total_companies"], 101)
        self.assertTrue(bool(snap["metadata"]["generated_at"]))

    def test_elasticity_calibration_span_and_bilingual_career_data(self):
        """驗證 101 檔節點替代彈性橫跨 [0.01, 0.85] (無過度壓縮) 且具雙語名稱與跨學門職涯資料"""
        self.cursor.execute("SELECT node_id, name_zh, name_en, elasticity_score, metadata FROM nodes")
        rows = self.cursor.fetchall()
        self.assertEqual(len(rows), 101)

        elasts = {r["node_id"]: float(r["elasticity_score"]) for r in rows}
        self.assertLessEqual(min(elasts.values()), 0.05)
        self.assertGreaterEqual(max(elasts.values()), 0.70)

        for mono in ("COMP_ASML", "COMP_CARL_ZEISS", "COMP_TRUMPF", "COMP_LASERTEC", "COMP_TSMC", "COMP_AJINOMOTO", "COMP_HOYA"):
            self.assertLessEqual(elasts[mono], 0.15, f"極度壟斷節點 {mono} 彈性應 <= 0.15")
        for comm in ("COMP_UMC", "COMP_GLOBALFOUNDRIES", "COMP_PEGATRON", "COMP_SUPERMICRO", "COMP_YAGEO"):
            self.assertGreaterEqual(elasts[comm], 0.55, f"高度競爭/多源節點 {comm} 彈性應 >= 0.55")

        expanded_majors_found = set()
        for r in rows:
            nid = r["node_id"]
            self.assertTrue(bool(r["name_zh"] and r["name_zh"].strip()), f"節點 {nid} 缺少中文名")
            self.assertTrue(bool(r["name_en"] and r["name_en"].strip()), f"節點 {nid} 缺少英文名")
            meta = json.loads(r["metadata"]) if r["metadata"] else {}
            self.assertTrue(bool(meta.get("short_en")), f"節點 {nid} 的 short_en 不能為空")
            for m in meta.get("hiring_majors", []):
                expanded_majors_found.add(m)
            self.assertGreaterEqual(len(meta.get("career_paths", [])), 1)

        for major in ("ECONOMICS_FINANCE", "BUSINESS_MGMT", "LIBERAL_ARTS_COMMS", "LAW_TRADE_COMPLIANCE"):
            self.assertIn(major, expanded_majors_found)


class TestSupplyChainTopology(unittest.TestCase):
    def setUp(self):
        self.conn = get_db_connection(DB_PATH)
        self.cursor = self.conn.cursor()

    def tearDown(self):
        self.conn.close()

    def test_zero_isolated_nodes_and_only_l8_terminal_sinks(self):
        """驗證 0 孤立節點，且所有 L1-L7 非終端節點均至少有 1 條向下游輸出之邊"""
        self.cursor.execute("SELECT node_id, layer_id FROM nodes")
        nodes = {r["node_id"]: r["layer_id"] for r in self.cursor.fetchall()}
        indeg = {nid: 0 for nid in nodes}
        outdeg = {nid: 0 for nid in nodes}

        self.cursor.execute("SELECT source_node_id, target_node_id, relation_type FROM edges")
        edges = self.cursor.fetchall()

        for e in edges:
            self.assertNotEqual(
                e["relation_type"],
                "DEPENDS_ON",
                f"存在未正規化之逆向 DEPENDS_ON 邊: {e['source_node_id']} -> {e['target_node_id']}",
            )
            outdeg[e["source_node_id"]] += 1
            indeg[e["target_node_id"]] += 1

        isolated = [nid for nid in nodes if indeg[nid] == 0 and outdeg[nid] == 0]
        self.assertEqual(isolated, [], f"不應存在任何孤立節點，但發現: {isolated}")

        non_l8_sinks = [nid for nid, lid in nodes.items() if lid < 8 and outdeg[nid] == 0]
        self.assertEqual(non_l8_sinks, [], f"非 L8 層級不應存在終端匯點，但發現: {non_l8_sinks}")

    def test_normalized_tsmc_ajinomoto_hoya_and_backfilled_critical_edges(self):
        """驗證 TSMC、Ajinomoto、Hoya、NVIDIA、Quanta、Ibiden、AMAT 與 Alphawave 關鍵物理供給邊完整存在"""
        self.cursor.execute("SELECT source_node_id, target_node_id, relation_type FROM edges")
        edge_set = {(r["source_node_id"], r["target_node_id"], r["relation_type"]) for r in self.cursor.fetchall()}

        required_edges = [
            # TSMC -> Fabless & Apple Silicon -> Apple
            ("COMP_TSMC", "COMP_NVIDIA", "SUPPLIES_TO"),
            ("COMP_TSMC", "COMP_APPLE_SILICON", "SUPPLIES_TO"),
            ("COMP_TSMC", "COMP_AMD", "SUPPLIES_TO"),
            ("COMP_TSMC", "COMP_QUALCOMM", "SUPPLIES_TO"),
            ("COMP_TSMC", "COMP_MEDIATEK", "SUPPLIES_TO"),
            ("COMP_TSMC", "COMP_BROADCOM", "SUPPLIES_TO"),
            ("COMP_APPLE_SILICON", "COMP_APPLE", "SUPPLIES_TO"),
            # Ajinomoto -> ABF Substrate makers
            ("COMP_AJINOMOTO", "COMP_IBIDEN", "SUPPLIES_TO"),
            ("COMP_AJINOMOTO", "COMP_SHINKO", "SUPPLIES_TO"),
            ("COMP_AJINOMOTO", "COMP_UNIMICRON", "SUPPLIES_TO"),
            ("COMP_AJINOMOTO", "COMP_NAN_YA_PCB", "SUPPLIES_TO"),
            # Hoya -> EUV Fabs & Lasertec
            ("COMP_HOYA", "COMP_TSMC", "SUPPLIES_TO"),
            ("COMP_HOYA", "COMP_SAMSUNG_FOUNDRY", "SUPPLIES_TO"),
            ("COMP_HOYA", "COMP_INTEL", "SUPPLIES_TO"),
            ("COMP_HOYA", "COMP_LASERTEC", "CO_DEVELOPS"),
            # NVIDIA -> ODMs & 4 Hyperscalers
            ("COMP_NVIDIA", "COMP_FOXCONN", "SUPPLIES_TO"),
            ("COMP_NVIDIA", "COMP_QUANTA", "SUPPLIES_TO"),
            ("COMP_NVIDIA", "COMP_MICROSOFT", "SUPPLIES_TO"),
            ("COMP_NVIDIA", "COMP_AMAZON", "SUPPLIES_TO"),
            ("COMP_NVIDIA", "COMP_GOOGLE", "SUPPLIES_TO"),
            ("COMP_NVIDIA", "COMP_META", "SUPPLIES_TO"),
            # Quanta / Ibiden / AMAT / Alphawave
            ("COMP_QUANTA", "COMP_MICROSOFT", "SUPPLIES_TO"),
            ("COMP_QUANTA", "COMP_AMAZON", "SUPPLIES_TO"),
            ("COMP_IBIDEN", "COMP_INTEL", "SUPPLIES_TO"),
            ("COMP_APPLIED_MATERIALS", "COMP_SAMSUNG_FOUNDRY", "SUPPLIES_TO"),
            ("COMP_APPLIED_MATERIALS", "COMP_INTEL", "SUPPLIES_TO"),
            ("COMP_APPLIED_MATERIALS", "COMP_SK_HYNIX", "SUPPLIES_TO"),
            ("COMP_APPLIED_MATERIALS", "COMP_MICRON", "SUPPLIES_TO"),
            ("COMP_ALPHAWAVE", "COMP_QUALCOMM", "SUPPLIES_TO"),
        ]
        for pair in required_edges:
            self.assertIn(pair, edge_set, f"缺少關鍵驗證供應鏈依賴邊: {pair}")


class TestSimulationEngine(unittest.TestCase):
    def test_single_edge_transmission_bounded_channels_and_lead_time_sign(self):
        """驗證五通道物理耗盡傳導係數嚴格有界、無交期符號反轉、無 0.40 人為下限，且時滯逾窗為 0"""
        extreme_cases = [
            (1.0, 0.0, True, 365, 0.0, 0, "COMPONENT_BOM", 0.0),
            (1.0, 0.0, False, 180, 0.0, 1, "CONSUMABLE_OPEX", 0.0),
            (0.99, 0.05, True, 90, 68.0, 180, "COMPONENT_BOM", 0.0),
            (0.98, 0.01, True, 90, 73.0, 540, "CAPEX_EQUIPMENT", 0.0),
            (0.80, 0.12, False, 90, 0.0, 30, "RND_IP_LICENSE", 0.0),
            (0.82, 0.10, False, 90, 0.0, 90, "CAPEX_INFRA", 15.0),
            (0.0, 0.5, False, 30, 120.0, 90, "COMPONENT_BOM", 0.0),
            (0.8, 1.0, False, 1, 300.0, 360, "COMPONENT_BOM", 0.0),
        ]
        for dep, elas, single, dur, dio, lt, ch, lag in extreme_cases:
            tau, phi = compute_edge_transmission(dep, elas, single, dur, dio, lt, flow_channel=ch, upstream_lag_days=lag)
            self.assertGreaterEqual(phi, 0.0)
            self.assertLessEqual(phi, 1.0)
            self.assertGreaterEqual(tau, 0.0)
            self.assertLessEqual(tau, 1.0)

        # 驗證長交期不再造成符號反轉 (非獨家設備長交期提高切換剛性 -> tau(540d) >= tau(30d))
        tau_short_lt, _ = compute_edge_transmission(0.80, 0.30, False, 90, 70.0, 30, flow_channel="CAPEX_EQUIPMENT")
        tau_long_lt, _ = compute_edge_transmission(0.80, 0.30, False, 90, 70.0, 540, flow_channel="CAPEX_EQUIPMENT")
        self.assertGreater(tau_long_lt, tau_short_lt, "長交期設備不應被當成免費緩衝而產生較低傳導係數")

        # 驗證已移除人為 0.40 剛性下限 (高度可替代商品在短交期下剛性應 < 0.40)
        tau_comm, phi_comm = compute_edge_transmission(1.0, 0.80, False, 365, 0.0, 10, flow_channel="COMPONENT_BOM")
        self.assertLess(tau_comm / max(phi_comm, 1e-9), 0.40, "高彈性商品剛性不應被卡在 0.40 人為下限")

        # 驗證累積上游時滯超過衝擊期間時，傳導為 0 (防止深鏈同步爆發)
        tau_lagged, phi_lagged = compute_edge_transmission(1.0, 0.0, True, 30, 10.0, 30, flow_channel="COMPONENT_BOM", upstream_lag_days=35.0)
        self.assertEqual(tau_lagged, 0.0)
        self.assertEqual(phi_lagged, 0.0)

        # 驗證 CAPEX_INFRA 使零存貨雲端商 (DIO=0) 不會獲得瞬時 phi=1.0
        _, phi_meta = compute_edge_transmission(0.85, 0.10, False, 90, 0.0, 90, flow_channel="CAPEX_INFRA")
        self.assertLess(phi_meta, 0.40, "CAPEX_INFRA 雲端基建買家 (DIO=0) 於 90d 不應發生瞬時 100% 停擺")

        # 驗證全圖矩陣每條非零邊嚴格 <= 1.0
        graph = load_supply_graph(DB_PATH)
        for dur in (30, 90, 180, 365):
            t_mat, _, rho = build_transmission_matrix(graph, duration_days=dur)
            self.assertEqual(rho, 0.0)
            if t_mat.nnz > 0:
                self.assertLessEqual(float(t_mat.data.max()), 1.0)
                self.assertGreater(float(t_mat.data.min()), 0.0)

    def test_tsmc_shock_monotonicity_no_cloud_inversion_and_internal_isolation(self):
        """驗證台積電 50%/90d 衝擊：波及核心客戶、雲端 L8 不得高於一階獨家 NVIDIA、內部部門 VAaR=0 且輸出因果邊"""
        res = simulate_supply_shock("COMP_TSMC", 50.0, max_depth=5, duration_days=90, log_to_db=False)
        self.assertGreater(res["affected_count"], 15)
        self.assertEqual(res["duration_days"], 90)
        self.assertGreater(res["total_value_added_loss_bil"], 0.0)
        self.assertGreater(res["spillover_value_added_loss_bil"], 0.0)
        self.assertGreater(res["own_value_added_loss_bil"], 0.0)
        self.assertGreater(res["total_revenue_at_risk_bil"], res["total_value_added_loss_bil"])
        self.assertGreater(res["total_operating_profit_loss_bil"], 0.0)
        self.assertGreater(len(res["active_propagation_edge_ids"]), 10)
        self.assertGreater(res["matrix_l1_norm"], 0.0)
        self.assertGreater(res["matrix_linf_norm"], 0.0)

        by_id = {x["node_id"]: x for x in res["affected_nodes"]}
        for must_hit in ("COMP_NVIDIA", "COMP_AMD", "COMP_APPLE_SILICON", "COMP_APPLE", "COMP_FOXCONN"):
            self.assertIn(must_hit, by_id, f"台積電 50% 衝擊必須波及 {must_hit}")
            self.assertGreater(by_id[must_hit]["severity_pct"], 0.0)
            self.assertLessEqual(by_id[must_hit]["severity_pct"], 50.0)

        # 核心單調性檢驗：Tier-2/3 雲端軟體/廣告巨頭不得反超 Tier-1 獨家依賴台積電之 NVIDIA
        nvda_sev = by_id["COMP_NVIDIA"]["severity_pct"]
        for csp in ("COMP_MICROSOFT", "COMP_META", "COMP_AMAZON", "COMP_GOOGLE"):
            if csp in by_id:
                self.assertLess(
                    by_id[csp]["severity_pct"],
                    nvda_sev,
                    f"L8 雲端節點 {csp} 受損 ({by_id[csp]['severity_pct']}%) 不得高於一階獨家 NVIDIA ({nvda_sev}%)",
                )

        # 決定性最高衝擊路徑驗證：Foxconn/Wistron/Microsoft 須循最高衝擊主幹而非隨機 BFS
        self.assertEqual(by_id["COMP_FOXCONN"]["path"], ["COMP_TSMC", "COMP_NVIDIA", "COMP_FOXCONN"])
        self.assertEqual(by_id["COMP_WISTRON"]["path"], ["COMP_TSMC", "COMP_NVIDIA", "COMP_WISTRON"])

        # 範疇隔離核心檢驗：Apple Silicon 不得重複貢獻 Apple 附加價值、營業利益與營收風險
        self.assertEqual(by_node_scope := by_id["COMP_APPLE_SILICON"]["entity_scope"], "INTERNAL_DIVISION")
        self.assertEqual(by_id["COMP_APPLE_SILICON"]["value_added_loss_bil"], 0.0)
        self.assertEqual(by_id["COMP_APPLE_SILICON"]["operating_profit_loss_bil"], 0.0)
        self.assertEqual(by_id["COMP_APPLE_SILICON"]["revenue_at_risk_bil"], 0.0)
        self.assertGreater(by_id["COMP_APPLE"]["value_added_loss_bil"], 0.0)

    def test_duration_monotonicity(self):
        """驗證較長斷鏈期間 (180d > 90d > 30d) 嚴格單調產生 >= 受損幅度與 > 附加價值損失"""
        res30 = simulate_supply_shock("COMP_TSMC", 50.0, max_depth=5, duration_days=30, log_to_db=False)
        res90 = simulate_supply_shock("COMP_TSMC", 50.0, max_depth=5, duration_days=90, log_to_db=False)
        res180 = simulate_supply_shock("COMP_TSMC", 50.0, max_depth=5, duration_days=180, log_to_db=False)

        self.assertLess(res30["total_value_added_loss_bil"], res90["total_value_added_loss_bil"])
        self.assertLess(res90["total_value_added_loss_bil"], res180["total_value_added_loss_bil"])
        self.assertLess(res30["spillover_value_added_loss_bil"], res90["spillover_value_added_loss_bil"])
        self.assertLess(res90["spillover_value_added_loss_bil"], res180["spillover_value_added_loss_bil"])

        map30 = {x["node_id"]: x["severity_pct"] for x in res30["affected_nodes"]}
        map90 = {x["node_id"]: x["severity_pct"] for x in res90["affected_nodes"]}
        map180 = {x["node_id"]: x["severity_pct"] for x in res180["affected_nodes"]}

        for nid, s30 in map30.items():
            self.assertIn(nid, map90)
            self.assertIn(nid, map180)
            self.assertGreaterEqual(map90[nid], s30, f"{nid} 在 90 天衝擊不可小於 30 天")
            self.assertGreaterEqual(map180[nid], map90[nid], f"{nid} 在 180 天衝擊不可小於 90 天")

    def test_systemic_risk_chokepoint_sanity_and_spillover_decomposition(self):
        """P0 核心回歸：驗證 101 檔外溢 VAaR 排行經濟合理性、自有/外溢拆解守恆與終端匯點 $0 外溢"""
        graph = load_supply_graph(DB_PATH)
        ctx = build_transmission_context(graph, duration_days=90)
        self.assertEqual(ctx.spectral_radius, 0.0, "全供應鏈拓撲應為嚴格 DAG (rho=0)")
        self.assertTrue(ctx.is_dag)

        rankings = calculate_systemic_risk_index(shock_magnitude_pct=50.0, duration_days=90, max_depth=5)
        self.assertEqual(len(rankings), 101)

        # 1. 台積電位居全球外溢 VAaR 第 1 名
        self.assertEqual(rankings[0]["node_id"], "COMP_TSMC", f"台積電須居外溢 VAaR 第一名，實際前五: {[r['node_id'] for r in rankings[:5]]}")

        rank_pos = {r["node_id"]: i for i, r in enumerate(rankings, 1)}
        by_id = {r["node_id"]: r for r in rankings}

        # 2. 核心卡脖子巨頭排行合理性 (無 Zeiss #44 / TRUMPF #42 / Lam > ASML / eMemory > Zeiss 反轉)
        self.assertLessEqual(rank_pos["COMP_ASML"], 5, f"ASML 應位居前 5，實際 #{rank_pos['COMP_ASML']}")
        self.assertGreater(
            by_id["COMP_ASML"]["spillover_value_added_loss_bil"],
            by_id["COMP_LAM_RESEARCH"]["spillover_value_added_loss_bil"],
            "ASML 外溢風險必須高於 Lam Research",
        )
        self.assertLessEqual(rank_pos["COMP_HOYA"], 10, f"Hoya 應位居前 10，實際 #{rank_pos['COMP_HOYA']}")
        self.assertLessEqual(rank_pos["COMP_CARL_ZEISS"], 15, f"Carl Zeiss 應位居前 15，實際 #{rank_pos['COMP_CARL_ZEISS']}")
        self.assertLessEqual(rank_pos["COMP_TRUMPF"], 15, f"TRUMPF 應位居前 15，實際 #{rank_pos['COMP_TRUMPF']}")
        self.assertLessEqual(rank_pos["COMP_AJINOMOTO"], 15, f"Ajinomoto 應位居前 15，實際 #{rank_pos['COMP_AJINOMOTO']}")
        self.assertGreater(
            by_id["COMP_CARL_ZEISS"]["spillover_value_added_loss_bil"],
            by_id["COMP_EMEMORY"]["spillover_value_added_loss_bil"] * 5.0,
            "Carl Zeiss 外溢損失應遠高於 eMemory",
        )

        # 3. NVIDIA 總 VAaR 居前 3 名且具顯著下游外溢
        tot_sorted = sorted(rankings, key=lambda x: x["systemic_value_added_loss_bil"], reverse=True)
        self.assertIn("COMP_NVIDIA", [r["node_id"] for r in tot_sorted[:3]])
        self.assertGreater(by_id["COMP_NVIDIA"]["spillover_value_added_loss_bil"], 10.0)

        # 4. EDA 三巨頭層級排序 (Synopsys >= Cadence >= Siemens EDA)
        self.assertGreaterEqual(
            by_id["COMP_SYNOPSYS"]["spillover_value_added_loss_bil"],
            by_id["COMP_CADENCE"]["spillover_value_added_loss_bil"],
        )
        self.assertGreaterEqual(
            by_id["COMP_CADENCE"]["spillover_value_added_loss_bil"],
            by_id["COMP_SIEMENS_EDA"]["spillover_value_added_loss_bil"],
        )

        # 5. L8 終端匯點外溢損失嚴格為 $0.0
        for sink in ("COMP_MICROSOFT", "COMP_APPLE", "COMP_META", "COMP_AMAZON", "COMP_GOOGLE", "COMP_TESLA", "COMP_HUAWEI_ICT"):
            self.assertEqual(by_id[sink]["spillover_value_added_loss_bil"], 0.0, f"終端匯點 {sink} 外溢 VAaR 必須為 0")
            self.assertEqual(by_id[sink]["downstream_affected_count"], 0)

        # 6. INTERNAL_DIVISION 自身 VAaR 嚴格為 $0.0
        for internal in ("COMP_APPLE_SILICON", "COMP_HUAWEI_HISILICON", "COMP_ALPHAWAVE"):
            self.assertEqual(by_id[internal]["own_value_added_loss_bil"], 0.0)

        # 7. 驗證降冪排序、Own + Spillover == Total 守恆與 Revenue at Risk >= VAaR
        for i in range(len(rankings) - 1):
            self.assertGreaterEqual(
                rankings[i]["spillover_value_added_loss_bil"],
                rankings[i + 1]["spillover_value_added_loss_bil"],
            )
        for r in rankings:
            self.assertAlmostEqual(
                r["own_value_added_loss_bil"] + r["spillover_value_added_loss_bil"],
                r["systemic_value_added_loss_bil"],
                delta=0.03,
            )
            self.assertGreaterEqual(r["systemic_revenue_at_risk_bil"] + 0.02, r["systemic_value_added_loss_bil"])

    def test_margin_basis_ttm_vs_through_the_cycle(self):
        """驗證 margin_basis='through_the_cycle' 正常運作且於景氣高點 (如記憶體/AI) 產出更保守之中週期估值"""
        res_ttm = simulate_supply_shock("COMP_SK_HYNIX", 50.0, max_depth=5, duration_days=90, margin_basis="ttm", log_to_db=False)
        res_ttc = simulate_supply_shock("COMP_SK_HYNIX", 50.0, max_depth=5, duration_days=90, margin_basis="through_the_cycle", log_to_db=False)
        self.assertEqual(res_ttm["margin_basis"], "ttm")
        self.assertEqual(res_ttc["margin_basis"], "through_the_cycle")
        self.assertGreater(res_ttm["total_value_added_loss_bil"], res_ttc["total_value_added_loss_bil"])
        self.assertGreater(res_ttm["total_operating_profit_loss_bil"], res_ttc["total_operating_profit_loss_bil"])

        with self.assertRaises(ValueError):
            simulate_supply_shock("COMP_TSMC", 50.0, margin_basis="invalid_basis", log_to_db=False)

    def test_china_counterfactual_shock_isolation(self):
        """回歸測試：驗證中國去美化對照組 (NAURA -> SMIC/YMTC/CXMT -> JCET -> HiSilicon -> Huawei) 連通且海思 VAaR 為 0"""
        res = simulate_supply_shock("COMP_NAURA", 50.0, max_depth=5, duration_days=90, log_to_db=False)
        by_id = {x["node_id"]: x for x in res["affected_nodes"]}
        for expected in ("COMP_SMIC", "COMP_YMTC", "COMP_CXMT", "COMP_JCET", "COMP_HUAWEI_HISILICON", "COMP_HUAWEI_ICT"):
            self.assertIn(expected, by_id, f"北方華創斷供必須傳導至 {expected}")
        self.assertEqual(by_id["COMP_HUAWEI_HISILICON"]["entity_scope"], "INTERNAL_DIVISION")
        self.assertEqual(by_id["COMP_HUAWEI_HISILICON"]["value_added_loss_bil"], 0.0)
        self.assertGreater(by_id["COMP_HUAWEI_ICT"]["value_added_loss_bil"], 0.0)

    def test_cyclic_graph_convergence_and_bounded_severity(self):
        """邊界測試：建構含強回饋迴圈之有環圖，驗證共單調波前收斂且嚴重度嚴格落在 [0, s0]"""
        synthetic_nodes = {
            "A": {
                "node_id": "A", "name_zh": "甲", "name_en": "A", "layer_id": 1, "subsector_id": 1,
                "elasticity_score": 0.05, "inventory_days": 10.0, "annual_revenue_usd_bil": 50.0,
                "gross_margin_pct": 50.0, "operating_margin_pct": 30.0, "entity_scope": "CONSOLIDATED",
                "segment_revenue_ratio": 1.0, "market_cap_usd_bil": 100.0, "metadata": {"short_en": "A"},
            },
            "B": {
                "node_id": "B", "name_zh": "乙", "name_en": "B", "layer_id": 2, "subsector_id": 2,
                "elasticity_score": 0.05, "inventory_days": 10.0, "annual_revenue_usd_bil": 60.0,
                "gross_margin_pct": 40.0, "operating_margin_pct": 20.0, "entity_scope": "CONSOLIDATED",
                "segment_revenue_ratio": 1.0, "market_cap_usd_bil": 120.0, "metadata": {"short_en": "B"},
            },
            "C": {
                "node_id": "C", "name_zh": "丙", "name_en": "C", "layer_id": 3, "subsector_id": 3,
                "elasticity_score": 0.05, "inventory_days": 10.0, "annual_revenue_usd_bil": 70.0,
                "gross_margin_pct": 35.0, "operating_margin_pct": 15.0, "entity_scope": "CONSOLIDATED",
                "segment_revenue_ratio": 1.0, "market_cap_usd_bil": 140.0, "metadata": {"short_en": "C"},
            },
        }
        synthetic_edges = [
            {"edge_id": 1, "source_node_id": "A", "target_node_id": "B", "relation_type": "SUPPLIES_TO", "flow_channel": "COMPONENT_BOM", "dependency_weight": 0.95, "lead_time_days": 20, "is_single_source": 1},
            {"edge_id": 2, "source_node_id": "B", "target_node_id": "C", "relation_type": "SUPPLIES_TO", "flow_channel": "COMPONENT_BOM", "dependency_weight": 0.95, "lead_time_days": 20, "is_single_source": 1},
            {"edge_id": 3, "source_node_id": "C", "target_node_id": "A", "relation_type": "SUPPLIES_TO", "flow_channel": "COMPONENT_BOM", "dependency_weight": 0.95, "lead_time_days": 20, "is_single_source": 1},
        ]
        synth_graph = SupplyGraphCache(
            node_ids=["A", "B", "C"],
            id_to_idx={"A": 0, "B": 1, "C": 2},
            nodes_data=synthetic_nodes,
            edges=synthetic_edges,
        )
        res = simulate_supply_shock("A", 60.0, max_depth=5, duration_days=180, graph=synth_graph, log_to_db=False)
        self.assertGreater(res["spectral_radius"], 0.0, "有環圖譜半徑應 > 0")
        for aff in res["affected_nodes"]:
            self.assertGreaterEqual(aff["severity_pct"], 0.0)
            self.assertLessEqual(aff["severity_pct"], 60.0)

    def test_invalid_node_and_simulation_audit_logging(self):
        """驗證無效節點拋出 ValueError，且正常模擬寫入隔離暫存庫 shock_simulation_logs (絕不污染線上 atlas.db)"""
        with self.assertRaises(ValueError):
            simulate_supply_shock("COMP_NON_EXISTENT", 50.0, log_to_db=False)

        with tempfile.TemporaryDirectory() as tmpdir:
            temp_db = Path(tmpdir) / "atlas_audit_test.db"
            shutil.copy2(DB_PATH, temp_db)

            conn = get_db_connection(temp_db)
            before_cnt = conn.execute("SELECT count(*) FROM shock_simulation_logs").fetchone()[0]
            conn.close()

            simulate_supply_shock(
                "COMP_TSMC", 35.0, max_depth=3, duration_days=90, log_to_db=True, db_path=temp_db
            )

            conn = get_db_connection(temp_db)
            after_cnt = conn.execute("SELECT count(*) FROM shock_simulation_logs").fetchone()[0]
            latest = conn.execute(
                "SELECT simulation_id, shock_trigger_node, duration_days, total_estimated_impact_usd_bil "
                "FROM shock_simulation_logs ORDER BY simulation_id DESC LIMIT 1"
            ).fetchone()
            conn.close()

            self.assertEqual(after_cnt, before_cnt + 1)
            self.assertEqual(latest["shock_trigger_node"], "COMP_TSMC")
            self.assertEqual(latest["duration_days"], 90)
            self.assertGreater(latest["total_estimated_impact_usd_bil"], 0.0)

    def test_max_depth_exact_hop_truncation_and_no_diamond_inflation(self):
        """回歸測試：驗證 max_depth 精確截斷路徑長度，且菱形路徑嚴格遵守共單調 max (消除 1 - prod 重複膨脹)"""
        synth_nodes = {
            k: {
                "node_id": k, "name_zh": k, "name_en": k, "layer_id": 1, "subsector_id": idx + 1,
                "elasticity_score": 0.0, "inventory_days": 0.0, "annual_revenue_usd_bil": 10.0,
                "gross_margin_pct": 50.0, "operating_margin_pct": 20.0, "entity_scope": "CONSOLIDATED",
                "segment_revenue_ratio": 1.0, "market_cap_usd_bil": 20.0, "metadata": {"short_en": k},
            }
            for idx, k in enumerate(("A", "B", "C"))
        }
        synth_edges = [
            {"edge_id": 1, "source_node_id": "A", "target_node_id": "B", "relation_type": "SUPPLIES_TO", "flow_channel": "COMPONENT_BOM", "dependency_weight": 0.8, "lead_time_days": 0, "is_single_source": 1},
            {"edge_id": 2, "source_node_id": "B", "target_node_id": "C", "relation_type": "SUPPLIES_TO", "flow_channel": "COMPONENT_BOM", "dependency_weight": 0.8, "lead_time_days": 0, "is_single_source": 1},
            {"edge_id": 3, "source_node_id": "A", "target_node_id": "C", "relation_type": "SUPPLIES_TO", "flow_channel": "COMPONENT_BOM", "dependency_weight": 0.5, "lead_time_days": 0, "is_single_source": 1},
        ]
        g = SupplyGraphCache(["A", "B", "C"], {"A": 0, "B": 1, "C": 2}, synth_nodes, synth_edges)

        res0 = simulate_supply_shock("A", 50.0, max_depth=0, duration_days=90, graph=g, log_to_db=False)
        self.assertEqual(res0["affected_count"], 1)

        res1 = simulate_supply_shock("A", 50.0, max_depth=1, duration_days=90, graph=g, log_to_db=False)
        sev1 = {x["node_id"]: x["severity_pct"] for x in res1["affected_nodes"]}
        self.assertAlmostEqual(sev1["B"], 40.0, places=2)
        self.assertAlmostEqual(sev1["C"], 25.0, places=2, msg="max_depth=1 不得計入 2-hop 路徑 A->B->C")

        res2 = simulate_supply_shock("A", 50.0, max_depth=2, duration_days=90, graph=g, log_to_db=False)
        sev2 = {x["node_id"]: x["severity_pct"] for x in res2["affected_nodes"]}
        path2 = {x["node_id"]: x["path"] for x in res2["affected_nodes"]}
        # 嚴格共單調瓶頸：max(A->C 25%, A->B->C 32%) = 32.0% (絕非舊獨立聯集膨脹之 49.0%)
        self.assertAlmostEqual(sev2["C"], 32.0, places=2, msg="max_depth=2 應採嚴格共單調瓶頸 max(25%, 32%)=32.0%")
        self.assertEqual(path2["C"], ["A", "B", "C"], "最高衝擊瓶頸路徑應精確指向 A->B->C")

    def test_within_subsector_share_weighted_ces_substitution(self):
        """驗證同 MECE 次產業多競爭供應商採份額加權 CES 替代，不產生重複加總膨脹"""
        synth_nodes = {
            k: {
                "node_id": k, "name_zh": k, "name_en": k, "layer_id": 1,
                "subsector_id": 10 if k in ("S1", "S2") else (1 if k == "ROOT" else 20),
                "elasticity_score": 0.0, "inventory_days": 0.0, "annual_revenue_usd_bil": 10.0,
                "gross_margin_pct": 50.0, "operating_margin_pct": 20.0, "entity_scope": "CONSOLIDATED",
                "segment_revenue_ratio": 1.0, "market_cap_usd_bil": 20.0, "metadata": {"short_en": k},
            }
            for k in ("ROOT", "S1", "S2", "BUYER")
        }
        # S1 與 S2 同屬 subsector 10，均供應 BUYER (各 dep=0.6 -> W_g=1.2 > 1.0，正規化各佔 50%)
        synth_edges = [
            {"edge_id": 1, "source_node_id": "ROOT", "target_node_id": "S1", "relation_type": "SUPPLIES_TO", "flow_channel": "COMPONENT_BOM", "dependency_weight": 0.8, "lead_time_days": 0, "is_single_source": 1},
            {"edge_id": 2, "source_node_id": "ROOT", "target_node_id": "S2", "relation_type": "SUPPLIES_TO", "flow_channel": "COMPONENT_BOM", "dependency_weight": 0.4, "lead_time_days": 0, "is_single_source": 1},
            {"edge_id": 3, "source_node_id": "S1", "target_node_id": "BUYER", "relation_type": "SUPPLIES_TO", "flow_channel": "COMPONENT_BOM", "dependency_weight": 0.6, "lead_time_days": 0, "is_single_source": 0},
            {"edge_id": 4, "source_node_id": "S2", "target_node_id": "BUYER", "relation_type": "SUPPLIES_TO", "flow_channel": "COMPONENT_BOM", "dependency_weight": 0.6, "lead_time_days": 0, "is_single_source": 0},
        ]
        g = SupplyGraphCache(["ROOT", "S1", "S2", "BUYER"], {"ROOT": 0, "S1": 1, "S2": 2, "BUYER": 3}, synth_nodes, synth_edges)
        res = simulate_supply_shock("ROOT", 50.0, max_depth=3, duration_days=90, graph=g, log_to_db=False)
        sev = {x["node_id"]: x["severity_pct"] for x in res["affected_nodes"]}
        # S1=40%, S2=20%, 份額加權平均 = 0.5*40% + 0.5*20% = 30.0%
        self.assertAlmostEqual(sev["S1"], 40.0, places=2)
        self.assertAlmostEqual(sev["S2"], 20.0, places=2)
        self.assertAlmostEqual(sev["BUYER"], 30.0, places=2)

    def test_single_origin_comonotonic_upper_bound(self):
        """回歸測試：驗證單點外生衝擊 s0 在任何天數與菱形路徑下皆滿足 0 <= severity_pct <= s0"""
        for dur in (30, 90, 180):
            res = simulate_supply_shock("COMP_TSMC", 50.0, max_depth=5, duration_days=dur, log_to_db=False)
            for aff in res["affected_nodes"]:
                self.assertLessEqual(
                    aff["severity_pct"],
                    50.0,
                    f"T={dur}d 時 {aff['node_id']} 受損幅度 {aff['severity_pct']}% 超過外生衝擊 50%",
                )

    def test_divergent_cycle_ghosh_convergence_flag(self):
        """回歸測試：當零緩衝有環圖譜半徑 rho(T) >= 1 時，誠實標記 is_ghosh_convergent=False 並回傳 None"""
        synth_nodes = {
            k: {
                "node_id": k, "name_zh": k, "name_en": k, "layer_id": 1, "subsector_id": idx + 1,
                "elasticity_score": 0.0, "inventory_days": 0.0, "annual_revenue_usd_bil": 20.0,
                "gross_margin_pct": 40.0, "operating_margin_pct": 20.0, "entity_scope": "CONSOLIDATED",
                "segment_revenue_ratio": 1.0, "market_cap_usd_bil": 40.0, "metadata": {"short_en": k},
            }
            for idx, k in enumerate(("X", "Y"))
        }
        synth_edges = [
            {"edge_id": 1, "source_node_id": "X", "target_node_id": "Y", "relation_type": "SUPPLIES_TO", "flow_channel": "COMPONENT_BOM", "dependency_weight": 1.0, "lead_time_days": 0, "is_single_source": 1},
            {"edge_id": 2, "source_node_id": "Y", "target_node_id": "X", "relation_type": "SUPPLIES_TO", "flow_channel": "COMPONENT_BOM", "dependency_weight": 1.0, "lead_time_days": 0, "is_single_source": 1},
        ]
        g = SupplyGraphCache(["X", "Y"], {"X": 0, "Y": 1}, synth_nodes, synth_edges)
        res = simulate_supply_shock("X", 50.0, max_depth=5, duration_days=180, graph=g, log_to_db=False)
        self.assertGreaterEqual(res["spectral_radius"], 1.0)
        self.assertFalse(res["is_ghosh_convergent"])
        self.assertIsNone(res["ghosh_linear_multiplier"])
        # 有環圖之阻尼欄正規化 Ghosh 乘數 (0.999 * T_norm) 須有限收斂且 > 1.0
        self.assertIsNotNone(res["ghosh_normalized_multiplier"])
        self.assertGreater(res["ghosh_normalized_multiplier"], 1.0)
        for aff in res["affected_nodes"]:
            self.assertLessEqual(aff["severity_pct"], 50.0)

    def test_lead_time_non_inversion_all_channels_and_no_360d_cliff(self):
        """回歸測試：驗證所有五通道 (含單源與多源、各彈性水準) 在實體交期 L>=10d 下均無交期符號反轉且 360d 無斷層跳變"""
        lts = [10, 14, 30, 60, 90, 120, 180, 300, 359, 360, 540, 720]
        for ch in ("CONSUMABLE_OPEX", "COMPONENT_BOM", "CAPEX_EQUIPMENT", "RND_IP_LICENSE", "CAPEX_INFRA"):
            for single in (True, False):
                for elas in (0.05, 0.30, 0.60):
                    taus = [compute_edge_transmission(0.8, elas, single, 90, 80.0, lt, ch)[0] for lt in lts]
                    for i in range(len(lts) - 1):
                        self.assertGreaterEqual(
                            taus[i + 1],
                            taus[i] - 1e-9,
                            f"通道 {ch} (single={single}, elas={elas}) 於交期 {lts[i]}->{lts[i+1]} 發生符號反轉: {taus[i]}->{taus[i+1]}",
                        )
        # 單源 COMPONENT_BOM 在 359d -> 360d 應平滑遞增，無階躍斷層 (差距 < 0.01)
        t359, _ = compute_edge_transmission(1.0, 0.01, True, 90, 140.0, 359, "COMPONENT_BOM")
        t360, _ = compute_edge_transmission(1.0, 0.01, True, 90, 140.0, 360, "COMPONENT_BOM")
        self.assertLess(abs(t360 - t359), 0.01, "359d -> 360d 不得存在人為階躍斷層")

    def test_double_buffered_max_depth_invariance_and_active_edges(self):
        """回歸測試：驗證雙緩衝波前嚴格守住 depth <= max_depth (杜絕同階原地覆寫溢位) 並完整記錄有效因果邊"""
        nodes = {
            nid: {
                "node_id": nid, "name_zh": nid, "name_en": nid, "layer_id": 1, "subsector_id": i + 1,
                "elasticity_score": 0.05, "inventory_days": 0.0, "annual_revenue_usd_bil": 10.0,
                "gross_margin_pct": 50.0, "operating_margin_pct": 20.0, "entity_scope": "CONSOLIDATED",
                "segment_revenue_ratio": 1.0, "market_cap_usd_bil": 20.0, "metadata": {"short_en": nid},
            }
            for i, nid in enumerate(("T", "X", "A", "B", "Y", "Z"))
        }
        base_edges = [
            {"edge_id": 101, "source_node_id": "T", "target_node_id": "X", "relation_type": "SUPPLIES_TO", "flow_channel": "CONSUMABLE_OPEX", "dependency_weight": 0.3, "lead_time_days": 5, "is_single_source": 1},
            {"edge_id": 102, "source_node_id": "X", "target_node_id": "Y", "relation_type": "SUPPLIES_TO", "flow_channel": "CONSUMABLE_OPEX", "dependency_weight": 0.3, "lead_time_days": 5, "is_single_source": 1},
            {"edge_id": 103, "source_node_id": "T", "target_node_id": "A", "relation_type": "SUPPLIES_TO", "flow_channel": "CONSUMABLE_OPEX", "dependency_weight": 1.0, "lead_time_days": 5, "is_single_source": 1},
            {"edge_id": 104, "source_node_id": "A", "target_node_id": "B", "relation_type": "SUPPLIES_TO", "flow_channel": "CONSUMABLE_OPEX", "dependency_weight": 1.0, "lead_time_days": 5, "is_single_source": 1},
            {"edge_id": 105, "source_node_id": "B", "target_node_id": "Y", "relation_type": "SUPPLIES_TO", "flow_channel": "CONSUMABLE_OPEX", "dependency_weight": 1.0, "lead_time_days": 5, "is_single_source": 1},
            {"edge_id": 106, "source_node_id": "Y", "target_node_id": "Z", "relation_type": "SUPPLIES_TO", "flow_channel": "CONSUMABLE_OPEX", "dependency_weight": 0.8, "lead_time_days": 5, "is_single_source": 1},
        ]
        g = SupplyGraphCache(list(nodes.keys()), {k: i for i, k in enumerate(nodes.keys())}, nodes, base_edges)
        res = simulate_supply_shock("T", 100.0, max_depth=3, duration_days=90, graph=g, log_to_db=False)
        by_id = {x["node_id"]: x for x in res["affected_nodes"]}
        self.assertLessEqual(res["max_propagation_depth"], 3)
        self.assertEqual(by_id["Y"]["depth"], 3)
        self.assertEqual(by_id["Y"]["path"], ["T", "A", "B", "Y"])
        self.assertEqual(by_id["Z"]["depth"], 3, "Z 必須沿 3-hop 路徑 T->X->Y->Z 抵達，絕不可溢位至 depth=4")
        self.assertEqual(by_id["Z"]["path"], ["T", "X", "Y", "Z"])

        # 加上更強直連邊 T->Z (107) 時，於 step=3 實際傳導之邊 Y->Z (106) 仍須列於 active_propagation_edge_ids
        edges_with_direct = base_edges + [
            {"edge_id": 107, "source_node_id": "T", "target_node_id": "Z", "relation_type": "SUPPLIES_TO", "flow_channel": "CONSUMABLE_OPEX", "dependency_weight": 0.5, "lead_time_days": 5, "is_single_source": 1},
        ]
        g2 = SupplyGraphCache(list(nodes.keys()), {k: i for i, k in enumerate(nodes.keys())}, nodes, edges_with_direct)
        res2 = simulate_supply_shock("T", 100.0, max_depth=3, duration_days=90, graph=g2, log_to_db=False)
        self.assertIn(106, res2["active_propagation_edge_ids"])

    def test_competitive_ces_sub_threshold_edge_excluded_from_active_edges(self):
        """回歸測試：驗證同次產業競爭 CES 邊若正規化後貢獻 < 0.5% (即使 raw_imp >= 0.5%)，不得誤列於 active_propagation_edge_ids"""
        synth_nodes = {
            k: {
                "node_id": k, "name_zh": k, "name_en": k, "layer_id": 1,
                "subsector_id": 10 if k in ("S1", "S2") else (1 if k == "ROOT" else 2),
                "elasticity_score": 0.0, "inventory_days": 0.0, "annual_revenue_usd_bil": 10.0,
                "gross_margin_pct": 50.0, "operating_margin_pct": 20.0, "entity_scope": "CONSOLIDATED",
                "segment_revenue_ratio": 1.0, "market_cap_usd_bil": 20.0, "metadata": {"short_en": k},
            }
            for k in ("ROOT", "S1", "S2", "BUYER")
        }
        # S1 -> BUYER: raw_imp = 0.008 * 0.9 = 0.0072 (>= 0.005), 但 W_comp = 1.8 => contrib = 0.004 (< 0.005)
        synth_edges = [
            {"edge_id": 1, "source_node_id": "ROOT", "target_node_id": "S1", "relation_type": "SUPPLIES_TO", "flow_channel": "COMPONENT_BOM", "dependency_weight": 0.01, "lead_time_days": 0, "is_single_source": 1},
            {"edge_id": 2, "source_node_id": "ROOT", "target_node_id": "S2", "relation_type": "SUPPLIES_TO", "flow_channel": "COMPONENT_BOM", "dependency_weight": 1.0, "lead_time_days": 0, "is_single_source": 1},
            {"edge_id": 3, "source_node_id": "S1", "target_node_id": "BUYER", "relation_type": "SUPPLIES_TO", "flow_channel": "COMPONENT_BOM", "dependency_weight": 0.9, "lead_time_days": 0, "is_single_source": 0},
            {"edge_id": 4, "source_node_id": "S2", "target_node_id": "BUYER", "relation_type": "SUPPLIES_TO", "flow_channel": "COMPONENT_BOM", "dependency_weight": 0.9, "lead_time_days": 0, "is_single_source": 0},
        ]
        g = SupplyGraphCache(["ROOT", "S1", "S2", "BUYER"], {"ROOT": 0, "S1": 1, "S2": 2, "BUYER": 3}, synth_nodes, synth_edges)
        res = simulate_supply_shock("ROOT", 80.0, max_depth=3, duration_days=90, graph=g, log_to_db=False)
        self.assertIn(4, res["active_propagation_edge_ids"])
        self.assertNotIn(
            3,
            res["active_propagation_edge_ids"],
            "同次產業競爭 CES 邊正規化貢獻 < 0.5% 時不得誤標為活躍因果邊",
        )

    def test_zero_weight_shortcut_does_not_contaminate_lag_and_mixed_single_source_continuity(self):
        """回歸測試：驗證零依賴邊不污染主路徑累積時滯，且同次產業混合獨家/多源邊具連續性不被獨家權重稀釋"""
        def make_lag_g(with_zero_shortcut: bool):
            nodes = {
                nid: {
                    "node_id": nid, "name_zh": nid, "name_en": nid, "layer_id": 1, "subsector_id": i + 1,
                    "elasticity_score": 0.01, "inventory_days": 0.0, "annual_revenue_usd_bil": 10.0,
                    "gross_margin_pct": 50.0, "operating_margin_pct": 20.0, "entity_scope": "CONSOLIDATED",
                    "segment_revenue_ratio": 1.0, "market_cap_usd_bil": 20.0, "metadata": {"short_en": nid},
                }
                for i, nid in enumerate(("T", "Y", "U", "V", "X"))
            }
            edges = [
                {"edge_id": 1, "source_node_id": "T", "target_node_id": "Y", "relation_type": "SUPPLIES_TO", "flow_channel": "CAPEX_INFRA", "dependency_weight": 1.0, "lead_time_days": 60, "is_single_source": 1},
                {"edge_id": 2, "source_node_id": "Y", "target_node_id": "U", "relation_type": "SUPPLIES_TO", "flow_channel": "CAPEX_INFRA", "dependency_weight": 1.0, "lead_time_days": 60, "is_single_source": 1},
                {"edge_id": 3, "source_node_id": "U", "target_node_id": "V", "relation_type": "SUPPLIES_TO", "flow_channel": "CONSUMABLE_OPEX", "dependency_weight": 1.0, "lead_time_days": 10, "is_single_source": 1},
            ]
            if with_zero_shortcut:
                edges.extend([
                    {"edge_id": 4, "source_node_id": "T", "target_node_id": "X", "relation_type": "SUPPLIES_TO", "flow_channel": "CONSUMABLE_OPEX", "dependency_weight": 0.0, "lead_time_days": 0, "is_single_source": 0},
                    {"edge_id": 5, "source_node_id": "X", "target_node_id": "U", "relation_type": "SUPPLIES_TO", "flow_channel": "CONSUMABLE_OPEX", "dependency_weight": 0.0, "lead_time_days": 0, "is_single_source": 0},
                ])
            return SupplyGraphCache(list(nodes.keys()), {k: i for i, k in enumerate(nodes.keys())}, nodes, edges)

        r_base = simulate_supply_shock("T", 100.0, max_depth=4, duration_days=60, graph=make_lag_g(False), log_to_db=False)
        r_zero = simulate_supply_shock("T", 100.0, max_depth=4, duration_days=60, graph=make_lag_g(True), log_to_db=False)
        self.assertEqual(
            [(x["node_id"], x["severity_pct"]) for x in r_base["affected_nodes"]],
            [(x["node_id"], x["severity_pct"]) for x in r_zero["affected_nodes"]],
            "加入 dependency_weight=0.0 之捷徑邊絕不得改變任何下游節點受損幅度",
        )

        # 驗證同次產業混合獨家 (S_SINGLE dep=0.95) 與多源 (S_MULTI dep=0.40) 之連續性：微小衝擊於 S_SINGLE 不得引起 S_MULTI 跳變
        m_nodes = {
            nid: {
                "node_id": nid, "name_zh": nid, "name_en": nid, "layer_id": 1,
                "subsector_id": 99 if nid in ("S_SINGLE", "S_MULTI") else (1 if nid == "SRC" else 2),
                "elasticity_score": 0.0, "inventory_days": 0.0, "annual_revenue_usd_bil": 10.0,
                "gross_margin_pct": 50.0, "operating_margin_pct": 20.0, "entity_scope": "CONSOLIDATED",
                "segment_revenue_ratio": 1.0, "market_cap_usd_bil": 20.0, "metadata": {"short_en": nid},
            }
            for nid in ("SRC", "S_SINGLE", "S_MULTI", "BUYER")
        }
        def make_mix(eps_single: float):
            edges = [
                {"edge_id": 1, "source_node_id": "SRC", "target_node_id": "S_MULTI", "relation_type": "SUPPLIES_TO", "flow_channel": "COMPONENT_BOM", "dependency_weight": 1.0, "lead_time_days": 0, "is_single_source": 1},
                {"edge_id": 2, "source_node_id": "SRC", "target_node_id": "S_SINGLE", "relation_type": "SUPPLIES_TO", "flow_channel": "COMPONENT_BOM", "dependency_weight": eps_single, "lead_time_days": 0, "is_single_source": 1},
                {"edge_id": 3, "source_node_id": "S_SINGLE", "target_node_id": "BUYER", "relation_type": "SUPPLIES_TO", "flow_channel": "COMPONENT_BOM", "dependency_weight": 0.95, "lead_time_days": 0, "is_single_source": 1},
                {"edge_id": 4, "source_node_id": "S_MULTI", "target_node_id": "BUYER", "relation_type": "SUPPLIES_TO", "flow_channel": "COMPONENT_BOM", "dependency_weight": 0.40, "lead_time_days": 0, "is_single_source": 0},
            ]
            return SupplyGraphCache(list(m_nodes.keys()), {k: i for i, k in enumerate(m_nodes.keys())}, m_nodes, edges)

        b0 = {x["node_id"]: x["severity_pct"] for x in simulate_supply_shock("SRC", 50.0, max_depth=3, duration_days=90, graph=make_mix(0.0), log_to_db=False)["affected_nodes"]}["BUYER"]
        be = {x["node_id"]: x["severity_pct"] for x in simulate_supply_shock("SRC", 50.0, max_depth=3, duration_days=90, graph=make_mix(1e-6), log_to_db=False)["affected_nodes"]}["BUYER"]
        self.assertAlmostEqual(b0, 20.0, places=2)
        self.assertAlmostEqual(be, 20.0, places=2, msg="對同次產業獨家邊施加微小衝擊絕不得引發不連續跳變")

    def test_hoya_through_the_cycle_non_inflation_and_180d_tsmc_top_chokepoint(self):
        """回歸測試：驗證 Hoya 跨週期估值不因 IFRS 性質別毛利虛增，且 180d 下台積電仍穩居全球第一大外溢瓶頸"""
        res_ttm = simulate_supply_shock("COMP_HOYA", 50.0, duration_days=90, margin_basis="ttm", log_to_db=False)
        res_ttc = simulate_supply_shock("COMP_HOYA", 50.0, duration_days=90, margin_basis="through_the_cycle", log_to_db=False)
        h_ttm = next(x for x in res_ttm["affected_nodes"] if x["node_id"] == "COMP_HOYA")
        h_ttc = next(x for x in res_ttc["affected_nodes"] if x["node_id"] == "COMP_HOYA")
        self.assertLessEqual(h_ttc["gross_margin_pct"], h_ttm["gross_margin_pct"] + 0.5)
        self.assertLessEqual(res_ttc["own_value_added_loss_bil"], res_ttm["own_value_added_loss_bil"])

        ranks_180 = calculate_systemic_risk_index(50.0, duration_days=180, max_depth=5, margin_basis="ttm")
        self.assertEqual(ranks_180[0]["node_id"], "COMP_TSMC", "180 天長期斷鏈下 TSMC 仍須穩居全球 #1 外溢瓶頸")
        top5_180 = [r["node_id"] for r in ranks_180[:5]]
        self.assertIn("COMP_ASML", top5_180)
        self.assertIn("COMP_HOYA", top5_180)
        self.assertIn("COMP_CARL_ZEISS", top5_180)


class TestETLAndDatabaseRobustness(unittest.TestCase):
    def test_etl_offline_fallback_and_zero_fabrication(self):
        """回歸測試：驗證 ETL 在單一 ticker 抓取失敗時可優雅降級至已驗證快照，且缺漏次要欄位不捏造預設值"""
        import sys
        scripts_dir = str(BASE_DIR / "scripts")
        if scripts_dir not in sys.path:
            sys.path.insert(0, scripts_dir)
        from fetch_financials import FALLBACK_FX_PER_USD, build_company_record

        with open(FINANCIALS_SNAPSHOT, "r", encoding="utf-8") as f:
            snap_companies = json.load(f)["companies"]

        tsmc_node = {
            "node_id": "COMP_TSMC",
            "name_zh": "台灣積體電路 (TSMC)",
            "name_en": "Taiwan Semiconductor Manufacturing Co., Ltd.",
            "metadata": {"ticker": "2330.TW", "country": "TW"},
        }
        retained = build_company_record(
            node=tsmc_node,
            raw={"ok": False, "error": "simulated network outage"},
            fx_per_usd=FALLBACK_FX_PER_USD,
            fetched_at_iso="2026-12-09T14:30:00Z",
            previous_record=snap_companies["COMP_TSMC"],
        )
        self.assertEqual(retained["annual_revenue_usd_bil"], snap_companies["COMP_TSMC"]["annual_revenue_usd_bil"])
        self.assertIn("Retained verified snapshot", retained["source_note"])

        # 未知節點缺少 R&D 且無年報策展或先前快照時必須拋出 ValueError，禁止捏造預設值
        unknown_node = {
            "node_id": "COMP_SYNTH_UNKNOWN",
            "name_zh": "測試企業",
            "name_en": "Synthetic Corp",
            "metadata": {"ticker": "SYNTH", "country": "US"},
        }
        mock_raw = {
            "ok": True,
            "yf_ticker": "SYNTH",
            "info": {
                "currency": "USD",
                "financialCurrency": "USD",
                "marketCap": 10e9,
                "totalRevenue": 5e9,
                "grossMargins": 0.40,
                "operatingMargins": 0.20,
            },
            "financials": None,
            "balance_sheet": None,
            "cashflow": None,
        }
        with self.assertRaises(ValueError):
            build_company_record(unknown_node, mock_raw, FALLBACK_FX_PER_USD, "2026-12-09T14:30:00Z")

    def test_init_db_reinitializes_cleanly_while_connection_open(self):
        """回歸測試：驗證當暫存資料庫遭其他讀取連線佔用無法 unlink 時，init_db.py 仍可安全重置重建而不污染線上 atlas.db"""
        from init_db import init_database

        with tempfile.TemporaryDirectory() as tmpdir:
            temp_db = Path(tmpdir) / "atlas_reinit_test.db"
            init_database(db_path=temp_db)

            holder = get_db_connection(temp_db)
            try:
                self.assertEqual(holder.execute("SELECT count(*) FROM nodes").fetchone()[0], 101)
                init_database(db_path=temp_db)
                self.assertEqual(holder.execute("SELECT count(*) FROM nodes").fetchone()[0], 101)
                self.assertEqual(holder.execute("SELECT count(*) FROM companies").fetchone()[0], 101)
                self.assertEqual(holder.execute("PRAGMA foreign_key_check;").fetchall(), [])
            finally:
                holder.close()


try:
    import fastapi  # noqa: F401
    from fastapi.testclient import TestClient  # noqa: F401
    HAS_FASTAPI_TESTCLIENT = True
except ImportError:
    HAS_FASTAPI_TESTCLIENT = False


@unittest.skipIf(not HAS_FASTAPI_TESTCLIENT, "fastapi/httpx 未安裝於當前環境，略過 ASGI HTTP API 端點測試")
class TestFastAPIEndpoints(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        import main
        from fastapi.testclient import TestClient

        cls.main = main
        cls._tmpdir = tempfile.TemporaryDirectory()
        cls.temp_db = Path(cls._tmpdir.name) / "atlas_api_test.db"
        shutil.copy2(DB_PATH, cls.temp_db)

        cls._orig_db_path = main.DB_PATH
        main.DB_PATH = cls.temp_db
        main.clear_api_caches()
        cls.client = TestClient(main.app)

    @classmethod
    def tearDownClass(cls):
        cls.client.close()
        cls.main.DB_PATH = cls._orig_db_path
        cls.main.clear_api_caches()
        cls._tmpdir.cleanup()

    def setUp(self):
        self.main.clear_api_caches()

    def test_api_health_live_probe_and_db_pragmas(self):
        """驗證 /api/v1/health 主動探測 SQLite 並回傳即時節點/邊數，且資料庫遺失時回傳 503"""
        resp = self.client.get("/api/v1/health")
        self.assertEqual(resp.status_code, 200)
        body = resp.json()
        self.assertEqual(body["status"], "healthy")
        self.assertEqual(body["version"], self.main.app.version)
        self.assertEqual(body["version"], "2.0.0")
        self.assertEqual(body["database"]["status"], "ok")
        self.assertEqual(body["database"]["nodes"], 101)
        self.assertGreaterEqual(body["database"]["edges"], 350)

        conn = self.main.get_db()
        self.assertEqual(conn.execute("PRAGMA foreign_keys;").fetchone()[0], 1)
        self.assertEqual(str(conn.execute("PRAGMA journal_mode;").fetchone()[0]).lower(), "wal")
        conn.close()

        # 資料庫遺失時主動探測須回傳 HTTP 503 (且不得靜默新建空殼檔案)
        missing_path = Path(self._tmpdir.name) / "does_not_exist.db"
        with patch.object(self.main, "DB_PATH", missing_path), self.assertLogs("main", level="ERROR"):
            bad_resp = self.client.get("/api/v1/health")
            self.assertEqual(bad_resp.status_code, 503)
            self.assertFalse(missing_path.exists(), "健康檢查不應在遺失路徑自動建立空白 .db 檔")

    def test_api_layers_subsectors_etag_validation_and_null_subsector_safety(self):
        """驗證 /layers 與 /subsectors 經 ASGI HTTP 路由、ETag 304 快取、422 邊界驗證與 subsector_id IS NULL 安全性"""
        resp = self.client.get("/api/v1/layers")
        self.assertEqual(resp.status_code, 200)
        etag = resp.headers.get("etag")
        self.assertTrue(bool(etag), "/api/v1/layers 應回傳 ETag 標頭")
        self.assertIn("max-age=", resp.headers.get("cache-control", ""))

        # If-None-Match 命中應回傳 304 Not Modified
        resp_304 = self.client.get("/api/v1/layers", headers={"If-None-Match": etag})
        self.assertEqual(resp_304.status_code, 304)

        layers = resp.json()["data"]
        self.assertEqual(len(layers), 8)
        total_sub_nested = 0
        total_node_nested = 0
        for layer in layers:
            self.assertTrue(bool(layer["name_zh"]))
            self.assertTrue(bool(layer["name_en"]))
            self.assertIn("subsectors", layer)
            self.assertGreater(len(layer["subsectors"]), 0)
            total_sub_nested += len(layer["subsectors"])
            total_node_nested += int(layer["node_count"])
            for sub in layer["subsectors"]:
                self.assertIn("hhi_index", sub)
                self.assertIn("hhi_tier", sub)
                self.assertIn("avg_margin_pct", sub)
                self.assertIn("chokepoints", sub)
                self.assertGreater(sub["node_count"], 0, f"次產業 {sub['code']} 不應為空")
        self.assertEqual(total_sub_nested, 48)
        self.assertEqual(total_node_nested, 101)

        # 驗證 /subsectors 全量與單層篩選及 422 邊界拒絕
        sub_resp = self.client.get("/api/v1/subsectors")
        self.assertEqual(sub_resp.status_code, 200)
        self.assertTrue(bool(sub_resp.headers.get("etag")))
        sub_res = sub_resp.json()
        self.assertEqual(sub_res["summary"]["total_subsectors"], 48)
        self.assertEqual(len(sub_res["data"]), 48)
        self.assertGreater(sub_res["summary"]["highly_concentrated_count"], 20)

        l1_resp = self.client.get("/api/v1/subsectors", params={"layer_id": 1})
        self.assertEqual(l1_resp.status_code, 200)
        l1_subs = l1_resp.json()["data"]
        self.assertEqual(len(l1_subs), 6)
        self.assertTrue(all(s["layer_id"] == 1 for s in l1_subs))

        # 超過 1~8 範圍之 layer_id 須由 FastAPI 攔截回傳 422
        self.assertEqual(self.client.get("/api/v1/subsectors", params={"layer_id": 0}).status_code, 422)
        self.assertEqual(self.client.get("/api/v1/subsectors", params={"layer_id": 9}).status_code, 422)

        # 驗證 subsector_id IS NULL 之節點仍會被 /api/v1/layers 正確計入該層級 node_count
        null_sub_db = Path(self._tmpdir.name) / "atlas_null_sub.db"
        shutil.copy2(DB_PATH, null_sub_db)
        conn = get_db_connection(null_sub_db)
        conn.execute(
            """
            INSERT INTO nodes (node_id, node_type, name_zh, name_en, layer_id, subsector_id, elasticity_score, global_market_share_pct)
            VALUES ('TEST_NULL_SUB', 'COMPANY', '測試無次產業節點', 'Null Subsector Node', 1, NULL, 0.5, 0.0)
            """
        )
        conn.commit()
        conn.close()

        with patch.object(self.main, "DB_PATH", null_sub_db):
            self.main.clear_api_caches()
            l_null = self.client.get("/api/v1/layers").json()["data"]
            l1_orig = next(l["node_count"] for l in layers if l["layer_id"] == 1)
            l1_new = next(l["node_count"] for l in l_null if l["layer_id"] == 1)
            self.assertEqual(l1_new, l1_orig + 1, "subsector_id IS NULL 節點必須正確計入層級 node_count")

    def test_api_graph_single_source_of_truth_financials_and_caching(self):
        """驗證 /api/v1/graph 完整財務畫像、ETag/304 與記憶體快取命中"""
        with patch.object(self.main, "_query_graph_payload", wraps=self.main._query_graph_payload) as spy:
            resp1 = self.client.get("/api/v1/graph")
            self.assertEqual(resp1.status_code, 200)
            etag = resp1.headers.get("etag")
            self.assertTrue(bool(etag))

            # 第二次請求命中記憶體快取，不得重複查詢 SQLite
            resp2 = self.client.get("/api/v1/graph")
            self.assertEqual(resp2.status_code, 200)
            self.assertEqual(resp2.headers.get("etag"), etag)

            # 帶 If-None-Match 應回傳 304 且仍不重查 SQLite
            resp3 = self.client.get("/api/v1/graph", headers={"If-None-Match": etag})
            self.assertEqual(resp3.status_code, 304)
            self.assertEqual(spy.call_count, 1, "/api/v1/graph 快取命中時應僅執行 1 次資料庫查詢")

        res = resp1.json()
        nodes = res["nodes"]
        edges = res["edges"]
        summary = res["summary"]

        self.assertEqual(len(nodes), 101)
        self.assertEqual(summary["financials_coverage_count"], 101)
        self.assertEqual(summary["total_subsectors"], 48)
        self.assertGreaterEqual(len(edges), 350)

        for e in edges:
            self.assertIn("flow_channel", e)
            self.assertIn("supplier_revenue_share_pct", e)
            self.assertIn("qualitative_notes", e)

        for n in nodes:
            self.assertTrue(bool(n["name_zh"]))
            self.assertTrue(bool(n["name_en"]))
            meta = n.get("metadata", {})
            self.assertIn("short_en", meta)
            self.assertIn("hiring_majors", meta)
            self.assertIn("career_paths", meta)

            sub = n.get("subsector")
            self.assertIsNotNone(sub, f"API /graph 節點 {n['node_id']} 缺少 subsector")
            self.assertIn("hhi_index", sub)
            self.assertIn("chokepoints", sub)

            fp = n.get("financial_profile")
            self.assertIsNotNone(fp, f"API /graph 節點 {n['node_id']} 缺少 financial_profile")
            self.assertIsNotNone(fp["annual_revenue_usd_bil"])
            self.assertIsNotNone(fp["gross_margin_pct"])
            self.assertIsNotNone(fp["operating_margin_pct"])
            self.assertIsNotNone(fp["through_the_cycle_gm_pct"])
            self.assertIsNotNone(fp["through_the_cycle_om_pct"])
            self.assertIsNotNone(fp["rd_intensity_pct"])
            self.assertIsNotNone(fp["inventory_days"])
            self.assertIn("headquarters_country", fp)
            self.assertIn("is_idm", fp)
            self.assertIn("fetched_at", fp)
            self.assertIn("da_intensity_pct", fp)
            self.assertIn(fp["data_source"], ("yfinance_live", "annual_report_curated"))

    def test_api_node_detail_history_and_404(self):
        """驗證 /api/v1/nodes/{node_id} 多年期歷史面板與不存在節點回傳 404"""
        res = self.client.get("/api/v1/nodes/COMP_TSMC")
        self.assertEqual(res.status_code, 200)
        tsmc = res.json()["data"]
        self.assertEqual(tsmc["node_id"], "COMP_TSMC")
        self.assertIsNotNone(tsmc["financial_profile"])
        self.assertIsNotNone(tsmc["subsector"])
        self.assertGreaterEqual(len(tsmc["financial_profile"].get("history", [])), 3)

        ajino = self.client.get("/api/v1/nodes/COMP_AJINOMOTO").json()["data"]
        self.assertEqual(ajino["financial_profile"]["entity_scope"], "BUSINESS_UNIT")
        self.assertEqual(ajino["financial_profile"]["segment_revenue_ratio"], 0.06)
        self.assertAlmostEqual(ajino["financial_profile"]["segment_operating_margin_pct"], 53.9, places=1)

        hoya = self.client.get("/api/v1/nodes/COMP_HOYA").json()["data"]
        self.assertEqual(hoya["financial_profile"]["entity_scope"], "BUSINESS_UNIT")
        self.assertEqual(hoya["financial_profile"]["segment_revenue_ratio"], 0.38)
        self.assertAlmostEqual(hoya["financial_profile"]["segment_operating_margin_pct"], 54.2, places=1)

        qnity = self.client.get("/api/v1/nodes/COMP_DUPONT").json()["data"]
        self.assertEqual(qnity["financial_profile"]["ticker"], "Q")
        self.assertEqual(qnity["financial_profile"]["entity_scope"], "CONSOLIDATED")
        self.assertEqual(qnity["financial_profile"]["segment_revenue_ratio"], 1.0)

        missing = self.client.get("/api/v1/nodes/COMP_DOES_NOT_EXIST")
        self.assertEqual(missing.status_code, 404)

    def test_api_simulate_shock_margin_basis_clean_schema_and_422_validation(self):
        """驗證 POST /api/v1/simulate/shock 參數驗證 (422/404)、margin_basis、精簡 layer_summary 與正規化 trigger_node"""
        r_short = self.client.post(
            "/api/v1/simulate/shock",
            json={"node_id": "COMP_TSMC", "shock_pct": 40.0, "max_depth": 5, "duration_days": 30, "margin_basis": "ttm"},
        )
        r_long = self.client.post(
            "/api/v1/simulate/shock",
            json={"node_id": "COMP_TSMC", "shock_pct": 40.0, "max_depth": 5, "duration_days": 180, "margin_basis": "ttm"},
        )
        r_ttc = self.client.post(
            "/api/v1/simulate/shock",
            json={"node_id": "COMP_SK_HYNIX", "shock_pct": 50.0, "max_depth": 5, "duration_days": 90, "margin_basis": "through_the_cycle"},
        )
        r_ttm_hynix = self.client.post(
            "/api/v1/simulate/shock",
            json={"node_id": "COMP_SK_HYNIX", "shock_pct": 50.0, "max_depth": 5, "duration_days": 90, "margin_basis": "ttm"},
        )
        self.assertEqual(r_short.status_code, 200)
        self.assertEqual(r_long.status_code, 200)
        self.assertEqual(r_ttc.status_code, 200)
        self.assertEqual(r_ttm_hynix.status_code, 200)

        res_short = r_short.json()["data"]
        res_long = r_long.json()["data"]
        res_ttc = r_ttc.json()["data"]
        res_ttm_hynix = r_ttm_hynix.json()["data"]

        self.assertEqual(res_short["duration_days"], 30)
        self.assertEqual(res_long["duration_days"], 180)
        self.assertEqual(res_ttc["margin_basis"], "through_the_cycle")
        self.assertGreater(res_long["total_value_added_loss_bil"], res_short["total_value_added_loss_bil"])
        self.assertGreater(res_ttm_hynix["total_value_added_loss_bil"], res_ttc["total_value_added_loss_bil"])
        self.assertIn("active_propagation_edge_ids", res_long)
        self.assertIn("spillover_value_added_loss_bil", res_long)
        self.assertIn("total_revenue_at_risk_bil", res_long)
        self.assertIsNotNone(res_long["ghosh_linear_multiplier"])

        # 驗證 layer_summary 已移除內部累加鍵 total_severity
        self.assertGreater(len(res_long["layer_summary"]), 0)
        for ls in res_long["layer_summary"]:
            self.assertNotIn("total_severity", ls, "layer_summary 不應洩漏內部累加欄位 total_severity")
            self.assertEqual(
                set(ls.keys()),
                {"layer_id", "count", "avg_severity_pct", "revenue_at_risk_bil", "value_added_loss_bil"},
            )

        # 驗證 trigger_node 已正規化且不含內部 *_json 原始欄位
        trig = res_long["trigger_node"]
        self.assertEqual(trig["node_id"], "COMP_TSMC")
        self.assertIn("short_en", trig)
        self.assertIn("entity_scope", trig)
        self.assertNotIn("high_concentration_customer_json", trig)

        # 不存在節點應回傳 404
        r_404 = self.client.post("/api/v1/simulate/shock", json={"node_id": "COMP_NO_SUCH_NODE", "shock_pct": 50.0})
        self.assertEqual(r_404.status_code, 404)

        # 非法參數範圍與無效 margin_basis 應由 Pydantic 回傳 422
        invalid_payloads = [
            {"node_id": "COMP_TSMC", "shock_pct": 0.0},
            {"node_id": "COMP_TSMC", "shock_pct": 120.0},
            {"node_id": "COMP_TSMC", "duration_days": 0},
            {"node_id": "COMP_TSMC", "duration_days": 400},
            {"node_id": "COMP_TSMC", "max_depth": 0},
            {"node_id": "COMP_TSMC", "max_depth": 11},
            {"node_id": "COMP_TSMC", "margin_basis": "invalid_mode"},
        ]
        for payload in invalid_payloads:
            bad = self.client.post("/api/v1/simulate/shock", json=payload)
            self.assertEqual(bad.status_code, 422, f"非法請求 {payload} 應回傳 422")

    def test_api_systemic_risk_caching_margin_basis_and_422_validation(self):
        """驗證 /api/v1/simulate/systemic-risk 快取命中、ETag/304、TTM vs TTC 切換與查詢邊界 422"""
        with patch.object(
            self.main, "calculate_systemic_risk_index", wraps=self.main.calculate_systemic_risk_index
        ) as spy:
            r1 = self.client.get(
                "/api/v1/simulate/systemic-risk",
                params={"shock_pct": 50.0, "duration_days": 90, "max_depth": 5, "margin_basis": "ttm"},
            )
            self.assertEqual(r1.status_code, 200)
            etag = r1.headers.get("etag")
            self.assertTrue(bool(etag))

            # 同參數第二次請求命中快取 (spy 不再呼叫)
            r2 = self.client.get(
                "/api/v1/simulate/systemic-risk",
                params={"shock_pct": 50.0, "duration_days": 90, "max_depth": 5, "margin_basis": "ttm"},
            )
            self.assertEqual(r2.status_code, 200)
            self.assertEqual(r2.headers.get("etag"), etag)

            # 304 驗證
            r3 = self.client.get(
                "/api/v1/simulate/systemic-risk",
                params={"shock_pct": 50.0, "duration_days": 90, "max_depth": 5, "margin_basis": "ttm"},
                headers={"If-None-Match": etag},
            )
            self.assertEqual(r3.status_code, 304)
            self.assertEqual(spy.call_count, 1)

            # 切換至 through_the_cycle 觸發新快取鍵
            r_ttc = self.client.get(
                "/api/v1/simulate/systemic-risk",
                params={"shock_pct": 50.0, "duration_days": 90, "max_depth": 5, "margin_basis": "through_the_cycle"},
            )
            self.assertEqual(r_ttc.status_code, 200)
            self.assertEqual(spy.call_count, 2)

        ttm_rankings = r1.json()["data"]
        ttc_rankings = r_ttc.json()["data"]
        self.assertEqual(len(ttm_rankings), 101)
        self.assertEqual(len(ttc_rankings), 101)
        self.assertEqual(ttm_rankings[0]["node_id"], "COMP_TSMC")
        self.assertEqual(ttc_rankings[0]["margin_basis"], "through_the_cycle")

        # 查詢參數邊界 422 檢查
        self.assertEqual(self.client.get("/api/v1/simulate/systemic-risk", params={"shock_pct": 150}).status_code, 422)
        self.assertEqual(self.client.get("/api/v1/simulate/systemic-risk", params={"duration_days": 500}).status_code, 422)
        self.assertEqual(self.client.get("/api/v1/simulate/systemic-risk", params={"margin_basis": "bad"}).status_code, 422)

    def test_api_500_internal_error_masking_and_cors_policy(self):
        """驗證 HTTP 500 不洩漏內部異常堆疊與字串，且 CORS 遵循白名單與憑證規範"""
        secret_msg = "INTERNAL_SECRET_SQLITE_PATH_12345"

        with patch.object(self.main, "simulate_supply_shock", side_effect=RuntimeError(secret_msg)):
            with self.assertLogs("main", level="ERROR") as log_ctx:
                r500_shock = self.client.post(
                    "/api/v1/simulate/shock",
                    json={"node_id": "COMP_TSMC", "shock_pct": 50.0},
                )
            self.assertEqual(r500_shock.status_code, 500)
            self.assertNotIn(secret_msg, r500_shock.text, "HTTP 500 回應絕不得洩漏內部異常訊息")
            self.assertTrue(any(secret_msg in line for line in log_ctx.output))

        with patch.object(self.main, "calculate_systemic_risk_index", side_effect=RuntimeError(secret_msg)):
            with self.assertLogs("main", level="ERROR") as log_ctx2:
                r500_sys = self.client.get(
                    "/api/v1/simulate/systemic-risk",
                    params={"shock_pct": 55.0, "duration_days": 90},
                )
            self.assertEqual(r500_sys.status_code, 500)
            self.assertNotIn(secret_msg, r500_sys.text, "HTTP 500 回應絕不得洩漏內部異常訊息")
            self.assertTrue(any(secret_msg in line for line in log_ctx2.output))

        # 驗證 CORS 解析規範 (萬用字元 '*' 時強制關閉 allow_credentials)
        origins_default, creds_default = self.main.parse_cors_config("")
        self.assertIn("http://localhost:3000", origins_default)
        self.assertNotIn("*", origins_default)
        self.assertTrue(creds_default)

        origins_wild, creds_wild = self.main.parse_cors_config("*")
        self.assertEqual(origins_wild, ["*"])
        self.assertFalse(creds_wild, "allow_origins=['*'] 時依法規必須將 allow_credentials 設為 False")

        origins_custom, creds_custom = self.main.parse_cors_config("https://atlas.example.com, http://localhost:3000")
        self.assertEqual(origins_custom, ["https://atlas.example.com", "http://localhost:3000"])
        self.assertTrue(creds_custom)

        # 驗證實際 HTTP CORS 標頭行為
        allowed = self.client.get("/api/v1/health", headers={"Origin": "http://localhost:3000"})
        self.assertEqual(allowed.headers.get("access-control-allow-origin"), "http://localhost:3000")
        self.assertEqual(allowed.headers.get("access-control-allow-credentials"), "true")

        blocked = self.client.get("/api/v1/health", headers={"Origin": "https://evil.example.com"})
        self.assertIsNone(blocked.headers.get("access-control-allow-origin"))

    def test_api_version_consistency_and_negative_margin_loss_floor(self):
        """回歸測試：驗證 FastAPI OpenAPI 版本與健康檢查一致，且負毛利企業 (Wolfspeed) 衝擊損失不為負值"""
        health = self.client.get("/api/v1/health").json()
        self.assertEqual(self.main.app.version, health["version"])
        self.assertEqual(self.main.app.version, "2.0.0")

        res = simulate_supply_shock("COMP_WOLFSPEED", 50.0, max_depth=5, duration_days=90, log_to_db=False, db_path=self.temp_db)
        self.assertGreaterEqual(res["total_value_added_loss_bil"], 0.0)
        self.assertGreaterEqual(res["total_operating_profit_loss_bil"], 0.0)
        for item in res["affected_nodes"]:
            self.assertGreaterEqual(item["value_added_loss_bil"], 0.0)
            self.assertGreaterEqual(item["operating_profit_loss_bil"], 0.0)

    def test_api_shock_logging_preserves_read_cache_and_catalog_mutation_invalidates(self):
        """回歸測試：驗證 POST /simulate/shock 寫入稽核日誌不擊穿唯讀快取，但實體主檔變更會即時失效快取"""
        cache_db = Path(self._tmpdir.name) / "atlas_cache_invalidation.db"
        shutil.copy2(DB_PATH, cache_db)

        with patch.object(self.main, "DB_PATH", cache_db):
            self.main.clear_api_caches()
            with (
                patch.object(self.main, "_query_graph_payload", wraps=self.main._query_graph_payload) as graph_spy,
                patch.object(
                    self.main, "calculate_systemic_risk_index", wraps=self.main.calculate_systemic_risk_index
                ) as sys_spy,
            ):
                g1 = self.client.get("/api/v1/graph")
                s1 = self.client.get("/api/v1/simulate/systemic-risk", params={"shock_pct": 50.0, "duration_days": 90})
                self.assertEqual(g1.status_code, 200)
                self.assertEqual(s1.status_code, 200)
                self.assertEqual(graph_spy.call_count, 1)
                self.assertEqual(sys_spy.call_count, 1)

                # 執行衝擊模擬 (寫入 shock_simulation_logs)
                shock_resp = self.client.post(
                    "/api/v1/simulate/shock",
                    json={"node_id": "COMP_TSMC", "shock_pct": 40.0, "duration_days": 90, "max_depth": 5},
                )
                self.assertEqual(shock_resp.status_code, 200)

                # 稽核日誌寫入不應擊穿 /graph 與 /simulate/systemic-risk 快取
                g2 = self.client.get("/api/v1/graph")
                s2 = self.client.get("/api/v1/simulate/systemic-risk", params={"shock_pct": 50.0, "duration_days": 90})
                self.assertEqual(g2.status_code, 200)
                self.assertEqual(s2.status_code, 200)
                self.assertEqual(graph_spy.call_count, 1, "POST /simulate/shock 寫入日誌不應擊穿 /graph 快取")
                self.assertEqual(sys_spy.call_count, 1, "POST /simulate/shock 寫入日誌不應擊穿 /systemic-risk 快取")

                # 直接修改主檔資料表 (companies) 必須即時失效快取並反映新值
                conn = get_db_connection(cache_db)
                conn.execute("UPDATE companies SET gross_margin_pct = 91.25 WHERE node_id = 'COMP_TSMC'")
                conn.commit()
                conn.close()

                g3 = self.client.get("/api/v1/graph")
                self.assertEqual(g3.status_code, 200)
                self.assertEqual(graph_spy.call_count, 2, "實體主檔 companies 異動必須即時失效 /graph 快取")
                tsmc_node = next(n for n in g3.json()["nodes"] if n["node_id"] == "COMP_TSMC")
                self.assertAlmostEqual(tsmc_node["financial_profile"]["gross_margin_pct"], 91.25, places=2)


class TestPhase3AEconometricEngines(unittest.TestCase):
    """Phase 3A Module 1 (地緣反事實 / 多點切邊) 與 Module 2 (反向 Leontief 長鞭並列) 深度計量驗證"""

    def test_geopolitical_restrictions_seed_integrity_and_citations(self):
        """驗證 geopolitical_restrictions 涵蓋美荷日五組真實出口管制法規且外鍵零違規"""
        rows = load_geopolitical_restrictions(db_path=DB_PATH)
        self.assertGreaterEqual(len(rows), 30, "應收錄 >= 30 筆可溯源真實出口管制法規")

        reg_countries = {r["regulating_country"] for r in rows}
        self.assertEqual(reg_countries, {"US", "NL", "JP"})
        self.assertTrue(all(r["target_country"] == "CN" for r in rows))

        dates = {r["effective_date"] for r in rows}
        for required_date in (
            "2022-10-07",
            "2023-07-23",
            "2023-09-01",
            "2023-10-17",
            "2024-09-06",
            "2024-12-02",
        ):
            self.assertIn(required_date, dates, f"缺少真實出口管制生效日期: {required_date}")

        by_reg_nodes = defaultdict(set)
        for r in rows:
            by_reg_nodes[r["regulating_country"]].add(r["node_id"])
            self.assertTrue(bool(r["rule_name"]))
            self.assertTrue(bool(r["threshold_description"]))

        for nl_node in ("COMP_ASML", "COMP_ASMI"):
            self.assertIn(nl_node, by_reg_nodes["NL"])
        nl_rule_names = " ".join(r["rule_name"] for r in rows if r["regulating_country"] == "NL")
        self.assertIn("Stcrt. 2023, 18212", nl_rule_names, "荷蘭 2023 出口管制令須引用真實官方編號 Stcrt. 2023, 18212")
        self.assertIn("Stcrt. 2024, 29008", nl_rule_names, "荷蘭 2024 擴充 DUV 管制令須引用真實官方編號 Stcrt. 2024, 29008")
        self.assertNotIn("18057", nl_rule_names, "不得出現錯誤之荷蘭公報編號 18057")
        for jp_node in (
            "COMP_TOKYO_ELECTRON",
            "COMP_SCREEN",
            "COMP_NIKON",
            "COMP_LASERTEC",
            "COMP_DISCO",
            "COMP_ADVANTEST",
        ):
            self.assertIn(jp_node, by_reg_nodes["JP"])
        for us_node in (
            "COMP_APPLIED_MATERIALS",
            "COMP_LAM_RESEARCH",
            "COMP_KLA",
            "COMP_NVIDIA",
            "COMP_SK_HYNIX",
            "COMP_SAMSUNG_MEMORY",
            "COMP_NAURA",
        ):
            self.assertIn(us_node, by_reg_nodes["US"])

    def test_korea_memory_within_subsector_additive_coshock(self):
        """驗證同 MECE 次產業 (L7_DRAM_HBM_MEMORY) 雙巨頭同時衝擊：Samsung + SK Hynix 嚴格大於任一單點衝擊"""
        r_sam = simulate_supply_shock("COMP_SAMSUNG_MEMORY", 60.0, duration_days=90, log_to_db=False, db_path=DB_PATH)
        r_skh = simulate_supply_shock("COMP_SK_HYNIX", 60.0, duration_days=90, log_to_db=False, db_path=DB_PATH)
        r_both = simulate_multi_shock(
            triggers=[
                {"node_id": "COMP_SAMSUNG_MEMORY", "shock_magnitude_pct": 60.0},
                {"node_id": "COMP_SK_HYNIX", "shock_magnitude_pct": 60.0},
            ],
            duration_days=90,
            correlation_mode="common_factor",
            log_to_db=False,
            db_path=DB_PATH,
        )

        sam_map = {x["node_id"]: x["severity_pct"] for x in r_sam["affected_nodes"]}
        skh_map = {x["node_id"]: x["severity_pct"] for x in r_skh["affected_nodes"]}
        both_map = {x["node_id"]: x["severity_pct"] for x in r_both["affected_nodes"]}

        for shared_buyer in ("COMP_NVIDIA", "COMP_AMD", "COMP_APPLE"):
            self.assertIn(shared_buyer, both_map)
            single_max = max(sam_map.get(shared_buyer, 0.0), skh_map.get(shared_buyer, 0.0))
            self.assertGreater(
                both_map[shared_buyer],
                single_max,
                f"韓系雙記憶體共震下 {shared_buyer} ({both_map[shared_buyer]}%) 應嚴格大於單點最大 ({single_max}%)",
            )
            self.assertLessEqual(both_map[shared_buyer], 100.0)

        self.assertGreater(
            r_both["total_value_added_loss_bil"],
            max(r_sam["total_value_added_loss_bil"], r_skh["total_value_added_loss_bil"]),
        )

    def test_cross_subsector_common_factor_vs_independent_ordering(self):
        """驗證跨次產業關聯模式嚴格遵守 common_factor <= independent <= 100%"""
        # 1. 合成雙次產業圖驗證精確公式 max_g vs 1 - prod_g(1 - s_g)
        synth_nodes = {
            k: {
                "node_id": k, "name_zh": k, "name_en": k, "layer_id": 1,
                "subsector_id": idx + 1, "elasticity_score": 0.0, "inventory_days": 0.0,
                "annual_revenue_usd_bil": 20.0, "gross_margin_pct": 50.0, "operating_margin_pct": 25.0,
                "entity_scope": "CONSOLIDATED", "segment_revenue_ratio": 1.0,
                "market_cap_usd_bil": 40.0, "metadata": {"short_en": k},
            }
            for idx, k in enumerate(("U1", "U2", "BUYER"))
        }
        synth_edges = [
            {"edge_id": 1, "source_node_id": "U1", "target_node_id": "BUYER", "relation_type": "SUPPLIES_TO", "flow_channel": "COMPONENT_BOM", "dependency_weight": 0.5, "lead_time_days": 0, "is_single_source": 1, "supplier_revenue_share_pct": 30.0},
            {"edge_id": 2, "source_node_id": "U2", "target_node_id": "BUYER", "relation_type": "SUPPLIES_TO", "flow_channel": "COMPONENT_BOM", "dependency_weight": 0.4, "lead_time_days": 0, "is_single_source": 1, "supplier_revenue_share_pct": 30.0},
        ]
        g = SupplyGraphCache(["U1", "U2", "BUYER"], {"U1": 0, "U2": 1, "BUYER": 2}, synth_nodes, synth_edges)
        triggers = [{"node_id": "U1", "shock_magnitude_pct": 80.0}, {"node_id": "U2", "shock_magnitude_pct": 50.0}]

        r_cf = simulate_multi_shock(triggers=triggers, duration_days=90, correlation_mode="common_factor", graph=g, log_to_db=False)
        r_ind = simulate_multi_shock(triggers=triggers, duration_days=90, correlation_mode="independent", graph=g, log_to_db=False)
        b_cf = next(x["severity_pct"] for x in r_cf["affected_nodes"] if x["node_id"] == "BUYER")
        b_ind = next(x["severity_pct"] for x in r_ind["affected_nodes"] if x["node_id"] == "BUYER")
        # U1->BUYER=40%, U2->BUYER=20%: common_factor=max(40,20)=40%, independent=1-(1-0.4)*(1-0.2)=52%
        self.assertAlmostEqual(b_cf, 40.0, places=2)
        self.assertAlmostEqual(b_ind, 52.0, places=2)

        # 2. 真實全圖多點觸發 (TSMC + SK Hynix) 驗證逐節點 common_factor <= independent <= 100%
        real_triggers = [
            {"node_id": "COMP_TSMC", "shock_magnitude_pct": 50.0},
            {"node_id": "COMP_SK_HYNIX", "shock_magnitude_pct": 50.0},
        ]
        real_cf = simulate_multi_shock(triggers=real_triggers, duration_days=90, correlation_mode="common_factor", log_to_db=False, db_path=DB_PATH)
        real_ind = simulate_multi_shock(triggers=real_triggers, duration_days=90, correlation_mode="independent", log_to_db=False, db_path=DB_PATH)
        self.assertGreaterEqual(real_ind["total_value_added_loss_bil"], real_cf["total_value_added_loss_bil"])
        cf_map = {x["node_id"]: x["severity_pct"] for x in real_cf["affected_nodes"]}
        ind_map = {x["node_id"]: x["severity_pct"] for x in real_ind["affected_nodes"]}
        for nid, scf in cf_map.items():
            self.assertIn(nid, ind_map)
            self.assertGreaterEqual(ind_map[nid], scf - 1e-6)
            self.assertLessEqual(ind_map[nid], 100.0)

    def test_bis_edge_blocking_non_impairment_and_exporter_losses(self):
        """驗證雙邊切邊反事實：切斷 ASML->SMIC 絕不波及 ASML->TSMC (0%)，同時精確量化中方 VAaR 與出口商損失"""
        # 1. 單獨切斷 ASML -> SMIC (100%)
        single_cut = simulate_multi_shock(
            triggers=[],
            blocked_edges=[{"source_node_id": "COMP_ASML", "target_node_id": "COMP_SMIC", "block_pct": 100.0}],
            duration_days=90,
            log_to_db=False,
            db_path=DB_PATH,
        )
        self.assertEqual(single_cut["scenario_type"], "EDGE_BLOCK")
        self.assertEqual(len(single_cut["blocked_edge_ids"]), 1)
        affected_map = {x["node_id"]: x["severity_pct"] for x in single_cut["affected_nodes"]}
        self.assertNotIn("COMP_TSMC", affected_map, "切斷 ASML->SMIC 絕不得影響 ASML->TSMC")
        self.assertNotIn("COMP_ASML", affected_map, "切邊不得使出口商 ASML 本身產能受損")
        self.assertGreater(affected_map.get("COMP_SMIC", 0.0), 0.0)
        self.assertGreater(single_cut["total_value_added_loss_bil"], 0.0)
        self.assertGreater(single_cut["total_exporter_revenue_foregone_bil"], 0.0)
        self.assertGreater(single_cut["total_exporter_va_foregone_bil"], 0.0)
        self.assertGreater(single_cut["total_exporter_op_foregone_bil"], 0.0)
        self.assertGreater(len(single_cut["applied_restrictions"]), 0)

        # 精確驗算 ASML 出口營收損失公式: seg_rev * (share/100) * (block/100) * (90/365)
        graph = load_supply_graph(DB_PATH)
        asml = graph.nodes_data["COMP_ASML"]
        asml_exp = next(x for x in single_cut["exporter_losses"] if x["node_id"] == "COMP_ASML")
        expected_rev = float(asml["annual_revenue_usd_bil"]) * float(asml["segment_revenue_ratio"]) * 0.05 * 1.0 * (90.0 / 365.0)
        self.assertAlmostEqual(asml_exp["revenue_foregone_bil"], round(expected_rev, 3), places=2)

        # 2. 完整美荷日 BIS 聯合出口管制預設劇本驗證
        presets = get_simulation_presets(db_path=DB_PATH)
        bis_preset = next(p for p in presets["geopolitical"] if p["preset_id"] == "us_nl_jp_china_bis_cutoff")
        bis_res = simulate_multi_shock(
            triggers=bis_preset["triggers"],
            blocked_edges=bis_preset["blocked_edges"],
            duration_days=90,
            log_to_db=False,
            db_path=DB_PATH,
        )
        bis_aff = {x["node_id"]: x for x in bis_res["affected_nodes"]}
        self.assertNotIn("COMP_TSMC", bis_aff, "美荷日對中 BIS 切邊下台積電必須為 0% 受損")
        self.assertNotIn("COMP_NVIDIA", bis_aff, "美荷日對中 BIS 切邊下輝達必須為 0% 受損")
        self.assertGreater(bis_aff["COMP_SMIC"]["severity_pct"], 0.0)
        self.assertGreater(bis_aff["COMP_CXMT"]["severity_pct"], 0.0)
        self.assertGreater(bis_aff["COMP_HUAWEI_ICT"]["value_added_loss_bil"], 0.0)
        self.assertEqual(bis_aff["COMP_HUAWEI_HISILICON"]["value_added_loss_bil"], 0.0)
        exp_countries = {x["headquarters_country"] for x in bis_res["exporter_losses"]}
        self.assertEqual(exp_countries, {"US", "NL", "JP"}, "出口商受損清單須完整涵蓋 US、NL、JP 三國")
        self.assertGreater(bis_res["total_exporter_revenue_foregone_bil"], 2.0)

        # 3. 合成檢驗：INTERNAL_DIVISION 出口商損失為 0、負毛利/負營益率出口商損失 >= 0
        synth_nodes = {
            "INT_EXP": {
                "node_id": "INT_EXP", "name_zh": "內部", "name_en": "Internal", "layer_id": 4, "subsector_id": 1,
                "elasticity_score": 0.1, "inventory_days": 30.0, "annual_revenue_usd_bil": 100.0,
                "gross_margin_pct": 50.0, "operating_margin_pct": 30.0, "entity_scope": "INTERNAL_DIVISION",
                "segment_revenue_ratio": 0.0, "market_cap_usd_bil": 0.0, "metadata": {"short_en": "INT"},
            },
            "NEG_EXP": {
                "node_id": "NEG_EXP", "name_zh": "虧損", "name_en": "NegMargin", "layer_id": 1, "subsector_id": 2,
                "elasticity_score": 0.1, "inventory_days": 30.0, "annual_revenue_usd_bil": 10.0,
                "gross_margin_pct": -15.0, "operating_margin_pct": -40.0, "entity_scope": "CONSOLIDATED",
                "segment_revenue_ratio": 1.0, "market_cap_usd_bil": 5.0, "metadata": {"short_en": "NEG"},
            },
            "TGT": {
                "node_id": "TGT", "name_zh": "買方", "name_en": "Target", "layer_id": 5, "subsector_id": 3,
                "elasticity_score": 0.2, "inventory_days": 30.0, "annual_revenue_usd_bil": 50.0,
                "gross_margin_pct": 40.0, "operating_margin_pct": 20.0, "entity_scope": "CONSOLIDATED",
                "segment_revenue_ratio": 1.0, "market_cap_usd_bil": 80.0, "metadata": {"short_en": "TGT"},
            },
        }
        synth_edges = [
            {"edge_id": 1, "source_node_id": "INT_EXP", "target_node_id": "TGT", "relation_type": "SUPPLIES_TO", "flow_channel": "COMPONENT_BOM", "dependency_weight": 0.5, "lead_time_days": 30, "is_single_source": 0, "supplier_revenue_share_pct": 50.0},
            {"edge_id": 2, "source_node_id": "NEG_EXP", "target_node_id": "TGT", "relation_type": "SUPPLIES_TO", "flow_channel": "COMPONENT_BOM", "dependency_weight": 0.5, "lead_time_days": 30, "is_single_source": 0, "supplier_revenue_share_pct": 50.0},
        ]
        sg = SupplyGraphCache(["INT_EXP", "NEG_EXP", "TGT"], {"INT_EXP": 0, "NEG_EXP": 1, "TGT": 2}, synth_nodes, synth_edges)
        sres = simulate_multi_shock(
            triggers=[],
            blocked_edges=[
                {"source_node_id": "INT_EXP", "target_node_id": "TGT", "block_pct": 100.0},
                {"source_node_id": "NEG_EXP", "target_node_id": "TGT", "block_pct": 100.0},
            ],
            duration_days=90,
            graph=sg,
            log_to_db=False,
        )
        ex_by_id = {x["node_id"]: x for x in sres["exporter_losses"]}
        self.assertEqual(ex_by_id["INT_EXP"]["revenue_foregone_bil"], 0.0)
        self.assertEqual(ex_by_id["INT_EXP"]["value_added_foregone_bil"], 0.0)
        self.assertGreater(ex_by_id["NEG_EXP"]["revenue_foregone_bil"], 0.0)
        self.assertEqual(ex_by_id["NEG_EXP"]["value_added_foregone_bil"], 0.0)
        self.assertEqual(ex_by_id["NEG_EXP"]["operating_profit_foregone_bil"], 0.0)

    def test_backward_leontief_conservation_and_bullwhip_bounds(self):
        """驗證反向 Leontief 守恆 (0 <= linear <= max_trigger)、長鞭有界性 (linear <= bullwhip <= 100%)、零放大還原與 25% 維運下限"""
        presets = get_simulation_presets(db_path=DB_PATH)
        for dp in presets["demand"]:
            res = simulate_demand_shock(
                demand_triggers=dp["demand_triggers"],
                duration_days=dp["duration_days"],
                max_depth=dp["max_depth"],
                margin_basis=dp["margin_basis"],
                bullwhip_lambda=dp["bullwhip_lambda"],
                capex_accelerator=dp["capex_accelerator"],
                scenario_label=dp["preset_id"],
                log_to_db=False,
                db_path=DB_PATH,
            )
            max_trig = res["max_trigger_contraction_pct"]
            self.assertGreater(res["upstream_affected_count"], 20)
            self.assertGreater(len(res["active_demand_edge_ids"]), 20)
            self.assertGreater(res["total_linear_va_loss_bil"], 0.0)
            self.assertGreaterEqual(res["total_bullwhip_va_loss_bil"], res["total_linear_va_loss_bil"])
            self.assertGreaterEqual(res["total_bullwhip_revenue_loss_bil"], res["total_linear_revenue_loss_bil"])
            self.assertGreaterEqual(res["total_bullwhip_op_loss_bil"], res["total_linear_op_loss_bil"])
            self.assertGreaterEqual(res["avg_bullwhip_amplification"], 1.0)
            self.assertTrue(bool(res["externality_disclaimer"]))

            for item in res["affected_nodes"]:
                self.assertGreaterEqual(item["linear_order_drop_pct"], 0.0)
                self.assertLessEqual(
                    item["linear_order_drop_pct"],
                    max_trig + 1e-6,
                    f"{item['node_id']} 線性跌幅 {item['linear_order_drop_pct']}% 超過最大觸發幅度 {max_trig}%",
                )
                self.assertGreaterEqual(
                    item["bullwhip_order_drop_pct"],
                    item["linear_order_drop_pct"] - 1e-6,
                    f"{item['node_id']} 長鞭跌幅不可低於線性跌幅",
                )
                self.assertLessEqual(item["bullwhip_order_drop_pct"], 100.0)
                if item["entity_scope"] == "INTERNAL_DIVISION":
                    self.assertEqual(item["linear_va_loss_bil"], 0.0)
                    self.assertEqual(item["bullwhip_va_loss_bil"], 0.0)

        # 零放大收斂驗證：bullwhip_lambda=0.0 且 capex_accelerator=1.0 時，linear 與 bullwhip 須完全相等
        zero_amp = simulate_demand_shock(
            demand_triggers=[{"node_id": "COMP_APPLE", "contraction_pct": 20.0}],
            duration_days=90,
            bullwhip_lambda=0.0,
            capex_accelerator=1.0,
            log_to_db=False,
            db_path=DB_PATH,
        )
        self.assertAlmostEqual(zero_amp["total_linear_va_loss_bil"], zero_amp["total_bullwhip_va_loss_bil"], places=2)
        self.assertAlmostEqual(zero_amp["avg_bullwhip_amplification"], 1.0, places=3)
        for item in zero_amp["affected_nodes"]:
            self.assertAlmostEqual(item["linear_order_drop_pct"], item["bullwhip_order_drop_pct"], places=2)

        # 25% CAPEX_EQUIPMENT 既裝機台維運剛性下限與 RND_IP_LICENSE/CAPEX_INFRA 1.0x 精確驗證
        synth_nodes = {
            k: {
                "node_id": k, "name_zh": k, "name_en": k, "layer_id": 2, "subsector_id": idx + 1,
                "elasticity_score": 0.1, "inventory_days": 90.0, "annual_revenue_usd_bil": 10.0,
                "gross_margin_pct": 50.0, "operating_margin_pct": 30.0, "entity_scope": "CONSOLIDATED",
                "segment_revenue_ratio": 1.0, "market_cap_usd_bil": 20.0, "metadata": {"short_en": k},
            }
            for idx, k in enumerate(("EQUIP", "EDA", "INFRA_SUP", "FAB"))
        }
        synth_edges = [
            {"edge_id": 1, "source_node_id": "EQUIP", "target_node_id": "FAB", "relation_type": "SUPPLIES_TO", "flow_channel": "CAPEX_EQUIPMENT", "dependency_weight": 0.8, "lead_time_days": 180, "is_single_source": 1, "supplier_revenue_share_pct": 100.0},
            {"edge_id": 2, "source_node_id": "EDA", "target_node_id": "FAB", "relation_type": "LICENSES_TO", "flow_channel": "RND_IP_LICENSE", "dependency_weight": 0.8, "lead_time_days": 30, "is_single_source": 0, "supplier_revenue_share_pct": 100.0},
            {"edge_id": 3, "source_node_id": "INFRA_SUP", "target_node_id": "FAB", "relation_type": "SUPPLIES_TO", "flow_channel": "CAPEX_INFRA", "dependency_weight": 0.8, "lead_time_days": 30, "is_single_source": 0, "supplier_revenue_share_pct": 100.0},
        ]
        cg = SupplyGraphCache(["EQUIP", "EDA", "INFRA_SUP", "FAB"], {"EQUIP": 0, "EDA": 1, "INFRA_SUP": 2, "FAB": 3}, synth_nodes, synth_edges)
        # FAB 砍單 80%, capex_accelerator=1.8:
        #   若無 25% 維運下限，min(1.0, 1.8*0.8)=100%; 有 25% 維運下限則 0.75*1.0 + 0.25*0.8 = 95.0% (<100% 且 >80%)
        cres = simulate_demand_shock(
            demand_triggers=[{"node_id": "FAB", "contraction_pct": 80.0}],
            duration_days=90,
            bullwhip_lambda=0.5,
            capex_accelerator=1.8,
            graph=cg,
            log_to_db=False,
        )
        by_id = {x["node_id"]: x for x in cres["affected_nodes"]}
        self.assertAlmostEqual(by_id["EQUIP"]["linear_order_drop_pct"], 80.0, places=2)
        self.assertAlmostEqual(by_id["EQUIP"]["bullwhip_order_drop_pct"], 95.0, places=2, msg="CAPEX_EQUIPMENT 須遵守 25% 既裝維運剛性下限")
        self.assertAlmostEqual(by_id["EDA"]["bullwhip_order_drop_pct"], 80.0, places=2, msg="RND_IP_LICENSE 須維持 1.0x 不放大")
        self.assertAlmostEqual(by_id["INFRA_SUP"]["bullwhip_order_drop_pct"], 80.0, places=2, msg="CAPEX_INFRA 須維持 1.0x 不放大")

    def test_demand_linear_invariance_no_orphan_edges_and_single_multi_equivalence(self):
        """回歸測試：驗證純線性 Leontief 總額對長鞭參數嚴格不變、零孤立受波及節點、單點與多點等價性及混合切邊比例縮放"""
        graph = load_supply_graph(DB_PATH)
        edge_by_id = {e["edge_id"]: e for e in graph.edges}
        presets = get_simulation_presets(db_path=DB_PATH)

        # 1. 純線性 Leontief 總額對 bullwhip_lambda / capex_accelerator 嚴格不變，隨 duration_days 嚴格線性，且 0 孤立受影響節點
        for dp in presets["demand"]:
            r_zero = simulate_demand_shock(
                dp["demand_triggers"], duration_days=90, bullwhip_lambda=0.0, capex_accelerator=1.0, graph=graph, log_to_db=False
            )
            r_def = simulate_demand_shock(
                dp["demand_triggers"], duration_days=90, bullwhip_lambda=0.35, capex_accelerator=1.5, graph=graph, log_to_db=False
            )
            r_max = simulate_demand_shock(
                dp["demand_triggers"], duration_days=90, bullwhip_lambda=0.5, capex_accelerator=1.8, graph=graph, log_to_db=False
            )
            r_180 = simulate_demand_shock(
                dp["demand_triggers"], duration_days=180, bullwhip_lambda=0.35, capex_accelerator=1.5, graph=graph, log_to_db=False
            )
            self.assertEqual(r_zero["total_linear_va_loss_bil"], r_def["total_linear_va_loss_bil"])
            self.assertEqual(r_def["total_linear_va_loss_bil"], r_max["total_linear_va_loss_bil"])
            self.assertEqual(r_zero["total_linear_revenue_loss_bil"], r_max["total_linear_revenue_loss_bil"])
            self.assertEqual(r_zero["total_linear_op_loss_bil"], r_max["total_linear_op_loss_bil"])
            self.assertAlmostEqual(r_180["total_linear_va_loss_bil"], 2.0 * r_def["total_linear_va_loss_bil"], delta=0.02)

            connected = set()
            for eid in r_def["active_demand_edge_ids"]:
                connected.add(edge_by_id[eid]["source_node_id"])
                connected.add(edge_by_id[eid]["target_node_id"])
            orphans = {n["node_id"] for n in r_def["affected_nodes"]} - connected
            self.assertEqual(orphans, set(), f"{dp['preset_id']} 不得存在缺乏活躍反向邊之孤立受波及節點: {orphans}")

        # 2. 單點 vs 多點 (單一觸發源 + common_factor) 嚴格數學等價
        for nid in ("COMP_TSMC", "COMP_ASML", "COMP_SK_HYNIX", "COMP_HOYA", "COMP_AJINOMOTO"):
            r_single = simulate_supply_shock(nid, 50.0, duration_days=90, max_depth=5, graph=graph, log_to_db=False)
            r_multi = simulate_multi_shock(
                triggers=[{"node_id": nid, "shock_magnitude_pct": 50.0}],
                duration_days=90,
                max_depth=5,
                correlation_mode="common_factor",
                graph=graph,
                log_to_db=False,
            )
            s_map = {x["node_id"]: x["severity_pct"] for x in r_single["affected_nodes"]}
            m_map = {x["node_id"]: x["severity_pct"] for x in r_multi["affected_nodes"]}
            self.assertEqual(s_map, m_map, f"單點與多點等價性失效: {nid}")
            self.assertEqual(r_single["total_value_added_loss_bil"], r_multi["total_value_added_loss_bil"])
            self.assertEqual(r_single["active_propagation_edge_ids"], r_multi["active_propagation_edge_ids"])

        # 3. 混合多點 + 部分比例切邊 (block_pct=50% vs 100%) 與 TTC 利潤率口徑驗證
        r_cut100 = simulate_multi_shock(
            triggers=[{"node_id": "COMP_TSMC", "shock_magnitude_pct": 40.0}],
            blocked_edges=[{"source_node_id": "COMP_ASML", "target_node_id": "COMP_SMIC", "block_pct": 100.0}],
            duration_days=90,
            margin_basis="ttm",
            graph=graph,
            log_to_db=False,
        )
        r_cut50 = simulate_multi_shock(
            triggers=[{"node_id": "COMP_TSMC", "shock_magnitude_pct": 40.0}],
            blocked_edges=[{"source_node_id": "COMP_ASML", "target_node_id": "COMP_SMIC", "block_pct": 50.0}],
            duration_days=90,
            margin_basis="ttm",
            graph=graph,
            log_to_db=False,
        )
        r_cut_ttc = simulate_multi_shock(
            triggers=[{"node_id": "COMP_TSMC", "shock_magnitude_pct": 40.0}],
            blocked_edges=[{"source_node_id": "COMP_ASML", "target_node_id": "COMP_SMIC", "block_pct": 100.0}],
            duration_days=90,
            margin_basis="through_the_cycle",
            graph=graph,
            log_to_db=False,
        )
        self.assertAlmostEqual(
            r_cut50["exporter_losses"][0]["revenue_foregone_bil"],
            r_cut100["exporter_losses"][0]["revenue_foregone_bil"] * 0.5,
            delta=0.002,
        )
        self.assertAlmostEqual(
            r_cut100["own_value_added_loss_bil"] + r_cut100["spillover_value_added_loss_bil"],
            r_cut100["total_value_added_loss_bil"],
            delta=0.02,
        )
        self.assertEqual(r_cut_ttc["margin_basis"], "through_the_cycle")
        self.assertNotEqual(r_cut_ttc["total_value_added_loss_bil"], r_cut100["total_value_added_loss_bil"])


@unittest.skipIf(not HAS_FASTAPI_TESTCLIENT, "fastapi/httpx 未安裝於當前環境，略過 Phase 3A ASGI HTTP API 測試")
class TestPhase3AFastAPIEndpoints(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        import main
        from fastapi.testclient import TestClient

        cls.main = main
        cls._tmpdir = tempfile.TemporaryDirectory()
        cls.temp_db = Path(cls._tmpdir.name) / "atlas_p3a_api_test.db"
        shutil.copy2(DB_PATH, cls.temp_db)

        cls._orig_db_path = main.DB_PATH
        main.DB_PATH = cls.temp_db
        main.clear_api_caches()
        cls.client = TestClient(main.app)

    @classmethod
    def tearDownClass(cls):
        cls.client.close()
        cls.main.DB_PATH = cls._orig_db_path
        cls.main.clear_api_caches()
        cls._tmpdir.cleanup()

    def setUp(self):
        self.main.clear_api_caches()

    def test_api_restrictions_filters_and_etag_304(self):
        """驗證 GET /api/v1/restrictions 篩選、ETag/304 與記憶體快取"""
        r_all = self.client.get("/api/v1/restrictions")
        self.assertEqual(r_all.status_code, 200)
        etag = r_all.headers.get("etag")
        self.assertTrue(bool(etag))
        self.assertEqual(self.client.get("/api/v1/restrictions", headers={"If-None-Match": etag}).status_code, 304)
        self.assertGreaterEqual(r_all.json()["summary"]["total_restrictions"], 30)

        r_asml = self.client.get("/api/v1/restrictions", params={"node_id": "COMP_ASML"})
        self.assertEqual(r_asml.status_code, 200)
        asml_rows = r_asml.json()["data"]
        self.assertGreaterEqual(len(asml_rows), 3)
        self.assertTrue(all(x["node_id"] == "COMP_ASML" for x in asml_rows))

        r_jp = self.client.get("/api/v1/restrictions", params={"regulating_country": "JP", "target_country": "CN"})
        self.assertEqual(r_jp.status_code, 200)
        jp_rows = r_jp.json()["data"]
        self.assertGreaterEqual(len(jp_rows), 6)
        self.assertTrue(all(x["regulating_country"] == "JP" and x["target_country"] == "CN" for x in jp_rows))

    def test_api_presets_and_execute_all_six_presets_plus_audit_log(self):
        """驗證 GET /api/v1/simulate/presets (ETag/304) 並逐一透過 POST 執行全部 6 大內建劇本與稽核寫入"""
        r_pre = self.client.get("/api/v1/simulate/presets")
        self.assertEqual(r_pre.status_code, 200)
        etag = r_pre.headers.get("etag")
        self.assertTrue(bool(etag))
        self.assertEqual(self.client.get("/api/v1/simulate/presets", headers={"If-None-Match": etag}).status_code, 304)

        data = r_pre.json()["data"]
        self.assertEqual(
            {p["preset_id"] for p in data["geopolitical"]},
            {"taiwan_strait_crisis", "japan_l1_materials_embargo", "us_nl_jp_china_bis_cutoff", "korea_memory_shock"},
        )
        self.assertEqual(
            {p["preset_id"] for p in data["demand"]},
            {"hyperscaler_capex_cut", "apple_consumer_order_cut"},
        )

        # 執行全部 4 大地緣預設
        for p in data["geopolitical"]:
            resp = self.client.post(
                "/api/v1/simulate/multi-shock",
                json={
                    "triggers": p["triggers"],
                    "blocked_edges": p["blocked_edges"],
                    "duration_days": p["duration_days"],
                    "max_depth": p["max_depth"],
                    "margin_basis": p["margin_basis"],
                    "correlation_mode": p["correlation_mode"],
                    "scenario_label": p["preset_id"],
                },
            )
            self.assertEqual(resp.status_code, 200, f"地緣預設 {p['preset_id']} 執行失敗: {resp.text}")
            body = resp.json()["data"]
            self.assertGreater(body["affected_count"], 0)
            self.assertGreater(body["total_value_added_loss_bil"], 0.0)

        # 執行全部 2 大反向需求預設
        for p in data["demand"]:
            resp = self.client.post(
                "/api/v1/simulate/demand-shock",
                json={
                    "demand_triggers": p["demand_triggers"],
                    "duration_days": p["duration_days"],
                    "max_depth": p["max_depth"],
                    "margin_basis": p["margin_basis"],
                    "bullwhip_lambda": p["bullwhip_lambda"],
                    "capex_accelerator": p["capex_accelerator"],
                    "scenario_label": p["preset_id"],
                },
            )
            self.assertEqual(resp.status_code, 200, f"需求預設 {p['preset_id']} 執行失敗: {resp.text}")
            body = resp.json()["data"]
            self.assertGreater(body["total_bullwhip_va_loss_bil"], body["total_linear_va_loss_bil"])

        # 驗證 shock_simulation_logs 正確記錄 scenario_type, margin_basis 與 scenario_label
        conn = get_db_connection(self.temp_db)
        logged_types = {
            r[0] for r in conn.execute("SELECT DISTINCT scenario_type FROM shock_simulation_logs").fetchall()
        }
        logged_labels = {
            r[0] for r in conn.execute("SELECT DISTINCT scenario_label FROM shock_simulation_logs WHERE scenario_label IS NOT NULL").fetchall()
        }
        conn.close()
        self.assertTrue({"MULTI_SUPPLY", "EDGE_BLOCK", "DEMAND_PULL"}.issubset(logged_types))
        self.assertIn("us_nl_jp_china_bis_cutoff", logged_labels)
        self.assertIn("hyperscaler_capex_cut", logged_labels)

    def test_api_multi_shock_and_demand_shock_422_404_and_500_masking(self):
        """驗證 multi-shock 與 demand-shock 之 422 參數邊界驗證、404 未知節點/邊與 500 異常遮罩"""
        # Multi-shock 422 邊界
        bad_multi_payloads = [
            {"triggers": [], "blocked_edges": []},
            {"triggers": [{"node_id": "COMP_TSMC", "shock_magnitude_pct": 0.0}]},
            {"triggers": [{"node_id": "COMP_TSMC", "shock_magnitude_pct": 105.0}]},
            {"blocked_edges": [{"source_node_id": "COMP_ASML", "target_node_id": "COMP_SMIC", "block_pct": 0.0}]},
            {"triggers": [{"node_id": "COMP_TSMC", "shock_magnitude_pct": 50.0}], "correlation_mode": "bogus"},
            {"triggers": [{"node_id": "COMP_TSMC", "shock_magnitude_pct": 50.0}], "duration_days": 500},
        ]
        for payload in bad_multi_payloads:
            self.assertEqual(
                self.client.post("/api/v1/simulate/multi-shock", json=payload).status_code,
                422,
                f"非法 multi-shock 請求應回傳 422: {payload}",
            )

        # Multi-shock 404 (未知節點或不存在之依賴邊)
        self.assertEqual(
            self.client.post(
                "/api/v1/simulate/multi-shock",
                json={"triggers": [{"node_id": "COMP_NON_EXISTENT", "shock_magnitude_pct": 50.0}]},
            ).status_code,
            404,
        )
        self.assertEqual(
            self.client.post(
                "/api/v1/simulate/multi-shock",
                json={"blocked_edges": [{"source_node_id": "COMP_APPLE", "target_node_id": "COMP_ASML", "block_pct": 100.0}]},
            ).status_code,
            404,
        )

        # Demand-shock 422 邊界
        bad_demand_payloads = [
            {"demand_triggers": []},
            {"demand_triggers": [{"node_id": "COMP_APPLE", "contraction_pct": 0.0}]},
            {"demand_triggers": [{"node_id": "COMP_APPLE", "contraction_pct": 120.0}]},
            {"demand_triggers": [{"node_id": "COMP_APPLE", "contraction_pct": 20.0}], "bullwhip_lambda": -0.1},
            {"demand_triggers": [{"node_id": "COMP_APPLE", "contraction_pct": 20.0}], "bullwhip_lambda": 0.6},
            {"demand_triggers": [{"node_id": "COMP_APPLE", "contraction_pct": 20.0}], "capex_accelerator": 0.9},
            {"demand_triggers": [{"node_id": "COMP_APPLE", "contraction_pct": 20.0}], "capex_accelerator": 2.0},
            {"demand_triggers": [{"node_id": "COMP_APPLE", "contraction_pct": 20.0}], "margin_basis": "bad"},
        ]
        for payload in bad_demand_payloads:
            self.assertEqual(
                self.client.post("/api/v1/simulate/demand-shock", json=payload).status_code,
                422,
                f"非法 demand-shock 請求應回傳 422: {payload}",
            )

        # Demand-shock 404
        self.assertEqual(
            self.client.post(
                "/api/v1/simulate/demand-shock",
                json={"demand_triggers": [{"node_id": "COMP_NO_SUCH", "contraction_pct": 20.0}]},
            ).status_code,
            404,
        )

        # HTTP 500 異常遮罩驗證
        secret = "SECRET_P3A_INTERNAL_TRACE_98765"
        with patch.object(self.main, "simulate_multi_shock", side_effect=RuntimeError(secret)):
            with self.assertLogs("main", level="ERROR"):
                r500m = self.client.post(
                    "/api/v1/simulate/multi-shock",
                    json={"triggers": [{"node_id": "COMP_TSMC", "shock_magnitude_pct": 50.0}]},
                )
            self.assertEqual(r500m.status_code, 500)
            self.assertNotIn(secret, r500m.text)

        with patch.object(self.main, "simulate_demand_shock", side_effect=RuntimeError(secret)):
            with self.assertLogs("main", level="ERROR"):
                r500d = self.client.post(
                    "/api/v1/simulate/demand-shock",
                    json={"demand_triggers": [{"node_id": "COMP_APPLE", "contraction_pct": 20.0}]},
                )
            self.assertEqual(r500d.status_code, 500)
            self.assertNotIn(secret, r500d.text)


class TestPhase3BPortfolioXRayAndHistoryEngine(unittest.TestCase):
    """Phase 3B Module 3 (投組間接曝險 X 光) 與 Module 4 (模擬歷史紀錄持久化) 深度計量驗證"""

    def test_portfolio_presets_validity_and_coverage(self):
        """驗證 get_portfolio_presets 回傳 3 組內建有效投資組合範本"""
        presets = get_portfolio_presets(db_path=DB_PATH)
        self.assertEqual(
            [p["preset_id"] for p in presets],
            ["us_ai_big3", "phlx_semi_proxy", "taiwan_semi_core"],
        )
        graph = load_supply_graph(DB_PATH)
        for p in presets:
            self.assertTrue(bool(p["title_zh"]))
            self.assertTrue(bool(p["title_en"]))
            self.assertGreaterEqual(len(p["holdings"]), 3)
            total_w = sum(h["weight_pct"] for h in p["holdings"])
            self.assertAlmostEqual(total_w, 100.0, places=2)
            for h in p["holdings"]:
                self.assertIn(h["node_id"], graph.id_to_idx)
                self.assertTrue(bool(h["name_zh"]))
                self.assertTrue(bool(h["headquarters_country"]))

    def test_us_ai_big3_surface_vs_lookthrough_and_hidden_chokepoints(self):
        """驗證美股 AI 三巨頭：帳面 US=100% vs 穿透 TW/JP/NL/KR 顯著曝險，TSMC 居隱藏瓶頸首位且嚴格遵守數值邊界"""
        holdings = [
            {"node_id": "COMP_NVIDIA", "weight_pct": 40.0},
            {"node_id": "COMP_APPLE", "weight_pct": 30.0},
            {"node_id": "COMP_MICROSOFT", "weight_pct": 30.0},
        ]
        res = analyze_portfolio_xray(
            holdings=holdings,
            shock_magnitude_pct=50.0,
            duration_days=90,
            max_depth=5,
            margin_basis="ttm",
            db_path=DB_PATH,
        )

        # 1. HHI 精確公式: 40^2 + 30^2 + 30^2 = 3400.0
        self.assertAlmostEqual(res["portfolio_hhi"], 3400.0, places=2)
        self.assertEqual(res["portfolio_hhi_tier"], "HIGHLY_CONCENTRATED")

        # 2. 帳面國別權重：100% US
        self.assertEqual(len(res["surface_country_exposure"]), 1)
        self.assertEqual(res["surface_country_exposure"][0]["country"], "US")
        self.assertAlmostEqual(res["surface_country_exposure"][0]["weight_pct"], 100.0, places=2)

        # 3. 計量穿透國別曝險：US 以外之 TW / JP / NL / KR 均具顯著純間接曝險，且相對份額加總 ~= 100%
        lt_by_c = {c["country"]: c for c in res["lookthrough_country_exposure"]}
        self.assertEqual(len(lt_by_c), 11, "應完整掃描全網 11 個總部國別")
        self.assertAlmostEqual(lt_by_c["US"]["surface_weight_pct"], 100.0, places=2)
        self.assertAlmostEqual(lt_by_c["US"]["indirect_weighted_severity_pct"], 0.0, places=3)
        for hidden_country in ("TW", "JP", "NL", "KR"):
            self.assertEqual(lt_by_c[hidden_country]["surface_weight_pct"], 0.0)
            self.assertGreater(
                lt_by_c[hidden_country]["indirect_weighted_severity_pct"],
                5.0,
                f"美股 AI 三巨頭對 {hidden_country} 應具顯著間接穿透曝險",
            )
            self.assertEqual(
                lt_by_c[hidden_country]["portfolio_weighted_severity_pct"],
                lt_by_c[hidden_country]["indirect_weighted_severity_pct"],
            )
        share_sum = sum(c["relative_risk_share_pct"] for c in res["lookthrough_country_exposure"])
        self.assertAlmostEqual(share_sum, 100.0, delta=0.2)

        # 4. 隱藏瓶頸清單：嚴格排除直接持股，TSMC 位居首位且標記為單一獨家瓶頸
        direct_ids = {"COMP_NVIDIA", "COMP_APPLE", "COMP_MICROSOFT"}
        hidden = res["hidden_chokepoints"]
        self.assertGreater(len(hidden), 15)
        self.assertEqual(hidden[0]["node_id"], "COMP_TSMC")
        self.assertTrue(hidden[0]["is_single_source_chokepoint"])
        self.assertEqual(hidden[0]["affected_holdings_count"], 3)
        self.assertFalse(hidden[0]["is_direct_holding"])

        for cp in hidden:
            self.assertNotIn(cp["node_id"], direct_ids, "hidden_chokepoints 不可包含直接持股")
            self.assertGreater(cp["indirect_weighted_severity_pct"], 0.0)
            self.assertLessEqual(cp["indirect_weighted_severity_pct"], 50.0)
            self.assertLessEqual(cp["portfolio_weighted_severity_pct"], 50.0)

        # 5. top_all_risks 包含直接持股且嚴格有界 [0, shock_magnitude_pct]
        all_ids = {r["node_id"] for r in res["top_all_risks"]}
        self.assertTrue(direct_ids.issubset(all_ids))
        for r in res["top_all_risks"]:
            self.assertGreaterEqual(r["portfolio_weighted_severity_pct"], 0.0)
            self.assertLessEqual(r["portfolio_weighted_severity_pct"], 50.0)
            self.assertGreaterEqual(
                r["portfolio_weighted_severity_pct"] + 1e-6,
                r["indirect_weighted_severity_pct"],
            )

    def test_portfolio_xray_weight_normalization_invariance_and_margin_basis(self):
        """驗證非 100% 權重自動正規化縮放不變性、單一持股邊界與 TTM vs TTC 切換"""
        h_base = [
            {"node_id": "COMP_NVIDIA", "weight_pct": 40.0},
            {"node_id": "COMP_APPLE", "weight_pct": 30.0},
            {"node_id": "COMP_MICROSOFT", "weight_pct": 30.0},
        ]
        h_scaled = [
            {"node_id": "COMP_NVIDIA", "weight_pct": 8.0},
            {"node_id": "COMP_APPLE", "weight_pct": 6.0},
            {"node_id": "COMP_MICROSOFT", "weight_pct": 6.0},
        ]
        r_base = analyze_portfolio_xray(h_base, shock_magnitude_pct=40.0, duration_days=90, margin_basis="ttm", db_path=DB_PATH)
        r_scaled = analyze_portfolio_xray(h_scaled, shock_magnitude_pct=40.0, duration_days=90, margin_basis="ttm", db_path=DB_PATH)
        r_ttc = analyze_portfolio_xray(h_base, shock_magnitude_pct=40.0, duration_days=90, margin_basis="through_the_cycle", db_path=DB_PATH)

        self.assertTrue(r_scaled["parameters"]["was_weight_normalized"])
        self.assertAlmostEqual(r_scaled["portfolio_hhi"], r_base["portfolio_hhi"], places=2)
        self.assertEqual(
            [h["normalized_weight_pct"] for h in r_scaled["holdings"]],
            [h["normalized_weight_pct"] for h in r_base["holdings"]],
        )
        self.assertEqual(
            r_scaled["hidden_chokepoints"][0]["indirect_weighted_severity_pct"],
            r_base["hidden_chokepoints"][0]["indirect_weighted_severity_pct"],
        )

        # TTM vs TTC: 物理受損比例一致，加權附加價值損失因利潤率口徑不同而變化
        self.assertEqual(
            r_ttc["hidden_chokepoints"][0]["indirect_weighted_severity_pct"],
            r_base["hidden_chokepoints"][0]["indirect_weighted_severity_pct"],
        )
        self.assertNotEqual(
            r_ttc["hidden_chokepoints"][0]["portfolio_weighted_va_loss_bil"],
            r_base["hidden_chokepoints"][0]["portfolio_weighted_va_loss_bil"],
        )

        # 單一持股 (100% TSMC) -> HHI = 10000，ASML 必列於隱藏瓶頸
        r_single = analyze_portfolio_xray([{"node_id": "COMP_TSMC", "weight_pct": 25.0}], db_path=DB_PATH)
        self.assertAlmostEqual(r_single["portfolio_hhi"], 10000.0, places=2)
        hidden_ids = {c["node_id"] for c in r_single["hidden_chokepoints"]}
        self.assertIn("COMP_ASML", hidden_ids)
        self.assertNotIn("COMP_TSMC", hidden_ids)

        # 非法輸入應拋出 ValueError (含 None / bool / 非數值字串不得拋出 TypeError)
        for bad in (
            [],
            [{"node_id": "COMP_TSMC", "weight_pct": 0.0}],
            [{"node_id": "COMP_TSMC", "weight_pct": None}],
            [{"node_id": "COMP_TSMC", "weight_pct": True}],
            [{"node_id": "COMP_TSMC", "weight_pct": "abc"}],
            [{"node_id": "COMP_TSMC", "weight_pct": 50.0}, {"node_id": "COMP_TSMC", "weight_pct": 50.0}],
            [{"node_id": "COMP_UNKNOWN_XYZ", "weight_pct": 100.0}],
        ):
            with self.assertRaises(ValueError):
                analyze_portfolio_xray(bad, db_path=DB_PATH)

    def test_simulation_history_persistence_and_crud_in_temp_db(self):
        """驗證三種模擬寫入結構化 result_breakdown、最新優先排序、篩選與刪除 (全暫存庫隔離)"""
        with tempfile.TemporaryDirectory() as tmpdir:
            temp_db = Path(tmpdir) / "atlas_p3b_hist.db"
            shutil.copy2(DB_PATH, temp_db)

            s1 = simulate_supply_shock("COMP_TSMC", 50.0, duration_days=90, margin_basis="ttm", log_to_db=True, db_path=temp_db)
            s2 = simulate_supply_shock("COMP_TSMC", 50.0, duration_days=90, margin_basis="through_the_cycle", log_to_db=True, db_path=temp_db)
            m1 = simulate_multi_shock(
                triggers=[],
                blocked_edges=[{"source_node_id": "COMP_ASML", "target_node_id": "COMP_SMIC", "block_pct": 100.0}],
                duration_days=90,
                scenario_label="test_asml_cut",
                log_to_db=True,
                db_path=temp_db,
            )
            d1 = simulate_demand_shock(
                demand_triggers=[{"node_id": "COMP_APPLE", "contraction_pct": 20.0}],
                duration_days=90,
                scenario_label="test_apple_cut",
                log_to_db=True,
                db_path=temp_db,
            )

            ids = [s1["simulation_id"], s2["simulation_id"], m1["simulation_id"], d1["simulation_id"]]
            self.assertTrue(all(isinstance(i, int) and i > 0 for i in ids))

            listing = list_simulation_history(limit=10, db_path=temp_db)
            returned_ids = [x["simulation_id"] for x in listing["data"]]
            self.assertEqual(returned_ids[:4], list(reversed(ids)), "歷史清單須嚴格依最新優先 (DESC) 排序")

            only_ttc = list_simulation_history(margin_basis="through_the_cycle", db_path=temp_db)
            self.assertEqual(len(only_ttc["data"]), 1)
            self.assertEqual(only_ttc["data"][0]["simulation_id"], s2["simulation_id"])

            only_demand = list_simulation_history(scenario_type="DEMAND_PULL", db_path=temp_db)
            self.assertEqual(len(only_demand["data"]), 1)
            self.assertEqual(only_demand["data"][0]["scenario_label"], "test_apple_cut")

            detail = get_simulation_history_detail(d1["simulation_id"], db_path=temp_db)
            self.assertIsNotNone(detail)
            bd = detail["result_breakdown"]
            self.assertEqual(bd["scenario_type"], "DEMAND_PULL")
            self.assertIn("request_params", bd)
            self.assertIn("totals", bd)
            self.assertIn("nodes", bd)
            self.assertIn("simulation_result", bd)
            self.assertGreater(len(bd["nodes"]), 10)

            self.assertTrue(delete_simulation_history(d1["simulation_id"], db_path=temp_db))
            self.assertFalse(delete_simulation_history(d1["simulation_id"], db_path=temp_db))
            self.assertIsNone(get_simulation_history_detail(d1["simulation_id"], db_path=temp_db))

            # 回歸測試：舊版 schema_version=1 (純陣列 result_breakdown) 與壞損 JSON 均不崩潰且正確補算 revenue_at_risk
            conn = get_db_connection(temp_db)
            conn.execute(
                """
                INSERT INTO shock_simulation_logs (
                    scenario_type, margin_basis, scenario_label, shock_trigger_node,
                    shock_magnitude_pct, duration_days, propagation_depth,
                    total_estimated_impact_usd_bil, total_operating_profit_loss_usd_bil, result_breakdown
                ) VALUES ('SINGLE_SUPPLY', 'ttm', NULL, 'COMP_TSMC', 50.0, 90, 1, 19.5, 16.0, ?)
                """,
                (
                    json.dumps(
                        [
                            {"node_id": "COMP_TSMC", "severity_pct": 50.0, "depth": 0, "revenue_at_risk_bil": 11.0, "value_added_loss_bil": 6.5, "operating_profit_loss_bil": 5.0},
                            {"node_id": "COMP_NVIDIA", "severity_pct": 36.2, "depth": 1, "revenue_at_risk_bil": 18.0, "value_added_loss_bil": 13.0, "operating_profit_loss_bil": 11.0},
                        ]
                    ),
                ),
            )
            legacy_id = int(conn.execute("SELECT last_insert_rowid()").fetchone()[0])
            conn.execute(
                """
                INSERT INTO shock_simulation_logs (
                    scenario_type, margin_basis, scenario_label, shock_trigger_node,
                    shock_magnitude_pct, duration_days, propagation_depth,
                    total_estimated_impact_usd_bil, total_operating_profit_loss_usd_bil, result_breakdown
                ) VALUES ('EDGE_BLOCK', 'ttm', NULL, NULL, 100.0, 90, 1, 1.0, 0.5, '{corrupted')
                """
            )
            conn.commit()
            conn.close()

            legacy_list = list_simulation_history(limit=20, db_path=temp_db)["data"]
            legacy_entry = next(x for x in legacy_list if x["simulation_id"] == legacy_id)
            self.assertFalse(legacy_entry["has_replay_payload"])
            self.assertEqual(legacy_entry["affected_count"], 2)
            self.assertAlmostEqual(legacy_entry["total_revenue_at_risk_bil"], 29.0, places=2)
            legacy_detail = get_simulation_history_detail(legacy_id, db_path=temp_db)
            self.assertEqual(legacy_detail["result_breakdown"]["schema_version"], 1)
            self.assertEqual(len(legacy_detail["result_breakdown"]["nodes"]), 2)


@unittest.skipIf(not HAS_FASTAPI_TESTCLIENT, "fastapi/httpx 未安裝於當前環境，略過 Phase 3B ASGI HTTP API 測試")
class TestPhase3BFastAPIEndpoints(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        import main
        from fastapi.testclient import TestClient

        cls.main = main
        cls._tmpdir = tempfile.TemporaryDirectory()
        cls.temp_db = Path(cls._tmpdir.name) / "atlas_p3b_api_test.db"
        shutil.copy2(DB_PATH, cls.temp_db)

        cls._orig_db_path = main.DB_PATH
        main.DB_PATH = cls.temp_db
        main.clear_api_caches()
        cls.client = TestClient(main.app)

    @classmethod
    def tearDownClass(cls):
        cls.client.close()
        cls.main.DB_PATH = cls._orig_db_path
        cls.main.clear_api_caches()
        cls._tmpdir.cleanup()

    def setUp(self):
        self.main.clear_api_caches()

    def test_api_portfolio_presets_etag_304_and_xray_endpoint(self):
        """驗證 GET /api/v1/portfolio/presets (ETag/304) 與 POST /api/v1/portfolio/xray (200/422/404/500)"""
        r_pre = self.client.get("/api/v1/portfolio/presets")
        self.assertEqual(r_pre.status_code, 200)
        etag = r_pre.headers.get("etag")
        self.assertTrue(bool(etag))
        self.assertEqual(self.client.get("/api/v1/portfolio/presets", headers={"If-None-Match": etag}).status_code, 304)

        presets = r_pre.json()["data"]
        self.assertEqual(len(presets), 3)
        self.assertEqual(
            {p["preset_id"] for p in presets},
            {"us_ai_big3", "phlx_semi_proxy", "taiwan_semi_core"},
        )

        # 執行 us_ai_big3 並驗證表面 100% US 與隱藏 TSMC 瓶頸
        us_ai = next(p for p in presets if p["preset_id"] == "us_ai_big3")
        r_xray = self.client.post(
            "/api/v1/portfolio/xray",
            json={
                "holdings": [{"node_id": h["node_id"], "weight_pct": h["weight_pct"]} for h in us_ai["holdings"]],
                "shock_magnitude_pct": 50.0,
                "duration_days": 90,
                "max_depth": 5,
                "margin_basis": "ttm",
            },
        )
        self.assertEqual(r_xray.status_code, 200, r_xray.text)
        data = r_xray.json()["data"]
        self.assertEqual(data["surface_country_exposure"], [{"country": "US", "weight_pct": 100.0, "holding_count": 3}])
        self.assertEqual(data["hidden_chokepoints"][0]["node_id"], "COMP_TSMC")
        lt_map = {c["country"]: c for c in data["lookthrough_country_exposure"]}
        self.assertGreater(lt_map["TW"]["indirect_weighted_severity_pct"], 0.0)
        self.assertGreater(lt_map["JP"]["indirect_weighted_severity_pct"], 0.0)

        # 回歸測試：大額正權重 (如美金部位 999999 / 750000 / 750000) 應正常自動正規化回傳 200
        r_large = self.client.post(
            "/api/v1/portfolio/xray",
            json={
                "holdings": [
                    {"node_id": "COMP_NVIDIA", "weight_pct": 1000000.0},
                    {"node_id": "COMP_APPLE", "weight_pct": 750000.0},
                    {"node_id": "COMP_MICROSOFT", "weight_pct": 750000.0},
                ],
                "shock_magnitude_pct": 50.0,
                "duration_days": 90,
            },
        )
        self.assertEqual(r_large.status_code, 200, r_large.text)
        self.assertAlmostEqual(r_large.json()["data"]["portfolio_hhi"], 3400.0, places=2)
        self.assertEqual(r_large.json()["data"]["hidden_chokepoints"][0]["node_id"], "COMP_TSMC")

        # 422 邊界驗證 (空持股、負權重、重複節點含空白填充、越界參數)
        bad_payloads = [
            {"holdings": []},
            {"holdings": [{"node_id": "COMP_NVIDIA", "weight_pct": 0.0}]},
            {"holdings": [{"node_id": "COMP_NVIDIA", "weight_pct": -10.0}]},
            {"holdings": [{"node_id": "COMP_NVIDIA", "weight_pct": 50.0}, {"node_id": "COMP_NVIDIA", "weight_pct": 50.0}]},
            {"holdings": [{"node_id": "COMP_NVIDIA", "weight_pct": 50.0}, {"node_id": " COMP_NVIDIA ", "weight_pct": 50.0}]},
            {"holdings": [{"node_id": "COMP_NVIDIA", "weight_pct": 100.0}], "shock_magnitude_pct": 0.0},
            {"holdings": [{"node_id": "COMP_NVIDIA", "weight_pct": 100.0}], "shock_magnitude_pct": 101.0},
            {"holdings": [{"node_id": "COMP_NVIDIA", "weight_pct": 100.0}], "duration_days": 0},
            {"holdings": [{"node_id": "COMP_NVIDIA", "weight_pct": 100.0}], "duration_days": 400},
            {"holdings": [{"node_id": "COMP_NVIDIA", "weight_pct": 100.0}], "max_depth": 0},
            {"holdings": [{"node_id": "COMP_NVIDIA", "weight_pct": 100.0}], "margin_basis": "bad"},
        ]
        for payload in bad_payloads:
            self.assertEqual(
                self.client.post("/api/v1/portfolio/xray", json=payload).status_code,
                422,
                f"非法 portfolio/xray 請求應回傳 422: {payload}",
            )

        # 404 未知節點
        self.assertEqual(
            self.client.post(
                "/api/v1/portfolio/xray",
                json={"holdings": [{"node_id": "COMP_DOES_NOT_EXIST", "weight_pct": 100.0}]},
            ).status_code,
            404,
        )

        # 500 異常遮罩
        secret = "SECRET_XRAY_TRACE_112233"
        with patch.object(self.main, "analyze_portfolio_xray", side_effect=RuntimeError(secret)):
            with self.assertLogs("main", level="ERROR"):
                r500 = self.client.post(
                    "/api/v1/portfolio/xray",
                    json={"holdings": [{"node_id": "COMP_NVIDIA", "weight_pct": 100.0}]},
                )
            self.assertEqual(r500.status_code, 500)
            self.assertNotIn(secret, r500.text)

    def test_api_simulation_history_list_detail_delete_and_filters(self):
        """驗證 GET/DELETE /api/v1/simulate/history 完整生命週期、篩選、404/422 與 CORS DELETE 授權"""
        r_s1 = self.client.post(
            "/api/v1/simulate/shock",
            json={"node_id": "COMP_TSMC", "shock_pct": 50.0, "duration_days": 90, "max_depth": 5, "margin_basis": "ttm"},
        )
        r_s2 = self.client.post(
            "/api/v1/simulate/shock",
            json={"node_id": "COMP_TSMC", "shock_pct": 50.0, "duration_days": 90, "max_depth": 5, "margin_basis": "through_the_cycle"},
        )
        r_m = self.client.post(
            "/api/v1/simulate/multi-shock",
            json={
                "triggers": [{"node_id": "COMP_SAMSUNG_MEMORY", "shock_magnitude_pct": 60.0}, {"node_id": "COMP_SK_HYNIX", "shock_magnitude_pct": 60.0}],
                "blocked_edges": [],
                "duration_days": 90,
                "scenario_label": "korea_memory_shock",
            },
        )
        r_d = self.client.post(
            "/api/v1/simulate/demand-shock",
            json={
                "demand_triggers": [{"node_id": "COMP_APPLE", "contraction_pct": 20.0}],
                "duration_days": 90,
                "scenario_label": "apple_consumer_order_cut",
            },
        )
        for resp in (r_s1, r_s2, r_m, r_d):
            self.assertEqual(resp.status_code, 200)
            self.assertIsInstance(resp.json()["data"].get("simulation_id"), int)

        id_s1 = r_s1.json()["data"]["simulation_id"]
        id_s2 = r_s2.json()["data"]["simulation_id"]
        id_m = r_m.json()["data"]["simulation_id"]
        id_d = r_d.json()["data"]["simulation_id"]

        # 清單最新優先
        h_all = self.client.get("/api/v1/simulate/history", params={"limit": 10})
        self.assertEqual(h_all.status_code, 200)
        items = h_all.json()["data"]
        self.assertEqual([x["simulation_id"] for x in items[:4]], [id_d, id_m, id_s2, id_s1])
        self.assertTrue(all(x["has_replay_payload"] for x in items[:4]))
        tsmc_item = next(x for x in items if x["simulation_id"] == id_s1)
        self.assertIn("台", tsmc_item["trigger_name_zh"])
        self.assertTrue(bool(tsmc_item["trigger_name_en"]))

        # 篩選 scenario_type 與 margin_basis
        h_ttc = self.client.get("/api/v1/simulate/history", params={"margin_basis": "through_the_cycle"})
        self.assertEqual(h_ttc.status_code, 200)
        self.assertTrue(all(x["margin_basis"] == "through_the_cycle" for x in h_ttc.json()["data"]))
        self.assertIn(id_s2, [x["simulation_id"] for x in h_ttc.json()["data"]])

        h_multi = self.client.get("/api/v1/simulate/history", params={"scenario_type": "MULTI_SUPPLY"})
        self.assertEqual(h_multi.status_code, 200)
        self.assertTrue(all(x["scenario_type"] == "MULTI_SUPPLY" for x in h_multi.json()["data"]))
        self.assertEqual(h_multi.json()["data"][0].get("correlation_mode"), "common_factor")

        # 查詢單筆完整結構化明細
        h_det = self.client.get(f"/api/v1/simulate/history/{id_s2}")
        self.assertEqual(h_det.status_code, 200)
        det = h_det.json()["data"]
        self.assertEqual(det["simulation_id"], id_s2)
        self.assertEqual(det["result_breakdown"]["margin_basis"], "through_the_cycle")
        self.assertEqual(det["result_breakdown"]["request_params"]["node_id"], "COMP_TSMC")
        self.assertIsInstance(det["result_breakdown"]["simulation_result"]["affected_nodes"], list)

        # 422 / 404 防護
        self.assertEqual(self.client.get("/api/v1/simulate/history", params={"limit": 0}).status_code, 422)
        self.assertEqual(self.client.get("/api/v1/simulate/history", params={"limit": 101}).status_code, 422)
        self.assertEqual(self.client.get("/api/v1/simulate/history", params={"scenario_type": "INVALID"}).status_code, 422)
        self.assertEqual(self.client.get("/api/v1/simulate/history/0").status_code, 422)
        self.assertEqual(self.client.get("/api/v1/simulate/history/999999").status_code, 404)
        self.assertEqual(self.client.delete("/api/v1/simulate/history/999999").status_code, 404)

        # DELETE 刪除成功後再查回傳 404
        r_del = self.client.delete(f"/api/v1/simulate/history/{id_d}")
        self.assertEqual(r_del.status_code, 200)
        self.assertEqual(r_del.json()["deleted_simulation_id"], id_d)
        self.assertEqual(self.client.get(f"/api/v1/simulate/history/{id_d}").status_code, 404)
        self.assertEqual(self.client.delete(f"/api/v1/simulate/history/{id_d}").status_code, 404)

        # CORS preflight 驗證允許 DELETE 方法
        r_opt = self.client.options(
            f"/api/v1/simulate/history/{id_s1}",
            headers={
                "Origin": "http://localhost:3000",
                "Access-Control-Request-Method": "DELETE",
            },
        )
        self.assertEqual(r_opt.status_code, 200)
        self.assertIn("DELETE", r_opt.headers.get("access-control-allow-methods", ""))


class TestPhase4ValuationAndETL(unittest.TestCase):
    """Phase 4A: 估值 Schema、景氣高點低 P/E 防呆、零捏造私募規則、--strict-gate 與 Markdown 摘要單元驗證"""

    @classmethod
    def setUpClass(cls):
        import importlib.util

        spec = importlib.util.spec_from_file_location(
            "fetch_financials_mod",
            REPO_ROOT / "backend" / "scripts" / "fetch_financials.py",
        )
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        cls.etl = mod

    def test_all_101_companies_valuation_scope_and_zero_fabrication(self):
        """驗證資料庫與快照全 101 家企業估值口徑、私有/下市嚴格零捏造與景氣高點公式一致性"""
        with open(FINANCIALS_SNAPSHOT, "r", encoding="utf-8") as f:
            snap = json.load(f)
        companies_snap = snap["companies"]
        self.assertEqual(len(companies_snap), 101)

        expected_private_nodes = {
            "COMP_JSR",
            "COMP_SHINKO",
            "COMP_ALPHAWAVE",
            "COMP_YMTC",
            "COMP_HUAWEI_ICT",
            "COMP_HUAWEI_HISILICON",
            "COMP_CARL_ZEISS",
            "COMP_TRUMPF",
        }
        nullable_cols = (
            "share_price_local",
            "price_currency",
            "week_52_high",
            "week_52_low",
            "price_52w_position_pct",
            "trailing_pe",
            "forward_pe",
            "ev_to_ebitda",
            "ev_to_sales",
            "beta",
        )

        conn = get_db_connection(DB_PATH)
        try:
            rows = [dict(r) for r in conn.execute("SELECT * FROM companies ORDER BY node_id ASC").fetchall()]
        finally:
            conn.close()

        self.assertEqual(len(rows), 101)
        scope_counts = defaultdict(int)
        listed_with_price = 0
        listed_with_52w = 0
        listed_with_ev_ebitda = 0
        trap_count = 0

        for r in rows:
            nid = r["node_id"]
            vscope = r["valuation_scope"]
            scope_counts[vscope] += 1

            if nid in expected_private_nodes:
                self.assertEqual(vscope, "PRIVATE_NO_QUOTE", f"{nid} 必須為 PRIVATE_NO_QUOTE")
                for col in nullable_cols:
                    self.assertIsNone(r[col], f"私有/下市主體 {nid} 不可捏造 {col} (got {r[col]!r})")
                self.assertFalse(bool(r["cyclical_peak_trap"]), f"私有主體 {nid} 不可觸發 cyclical_peak_trap")
            else:
                expected_scope = "STANDALONE_EQUITY" if r["entity_scope"] == "CONSOLIDATED" else "PARENT_EQUITY"
                self.assertEqual(vscope, expected_scope, f"{nid} valuation_scope 與 entity_scope 不一致")
                if r["share_price_local"] is not None:
                    self.assertGreater(r["share_price_local"], 0.0)
                    self.assertTrue(bool(r["price_currency"]))
                    listed_with_price += 1
                if r["price_52w_position_pct"] is not None:
                    self.assertGreaterEqual(r["price_52w_position_pct"], 0.0)
                    self.assertLessEqual(r["price_52w_position_pct"], 100.0)
                    listed_with_52w += 1
                if r["ev_to_ebitda"] is not None:
                    listed_with_ev_ebitda += 1

                expected_trap = self.etl.compute_cyclical_peak_trap(
                    valuation_scope=vscope,
                    operating_margin_pct=r["operating_margin_pct"],
                    through_the_cycle_om_pct=r["through_the_cycle_om_pct"],
                    forward_pe=r["forward_pe"],
                    trailing_pe=r["trailing_pe"],
                )
                self.assertEqual(
                    bool(r["cyclical_peak_trap"]),
                    expected_trap,
                    f"{nid} cyclical_peak_trap 與公式不一致",
                )
                if expected_trap:
                    trap_count += 1

        self.assertEqual(scope_counts["PRIVATE_NO_QUOTE"], 8)
        self.assertEqual(scope_counts["STANDALONE_EQUITY"], 76)
        self.assertEqual(scope_counts["PARENT_EQUITY"], 17)
        self.assertGreaterEqual(listed_with_price, 90)
        self.assertGreaterEqual(listed_with_52w, 90)
        self.assertGreaterEqual(listed_with_ev_ebitda, 88)
        self.assertGreaterEqual(trap_count, 1, "應偵測出至少一家景氣高點低 P/E 陷阱企業 (如記憶體循環)")

    def test_valuation_guardrail_helpers_gbp_52w_and_cyclical_trap(self):
        """單元驗證 GBp 便士換算、52 週位階截斷、valuation_scope 與 cyclical_peak_trap 邊界條件"""
        # 1. valuation_scope 邊界規則
        self.assertEqual(self.etl.resolve_valuation_scope("annual_report_curated", "4185.T", "CONSOLIDATED", "COMP_JSR"), "PRIVATE_NO_QUOTE")
        self.assertEqual(self.etl.resolve_valuation_scope("yfinance_live", "PRIVATE", "CONSOLIDATED"), "PRIVATE_NO_QUOTE")
        self.assertEqual(self.etl.resolve_valuation_scope("yfinance_live", "2330.TW", "CONSOLIDATED"), "STANDALONE_EQUITY")
        self.assertEqual(self.etl.resolve_valuation_scope("yfinance_live", "AVGO", "BUSINESS_UNIT"), "PARENT_EQUITY")
        self.assertEqual(self.etl.resolve_valuation_scope("yfinance_live", "AAPL", "INTERNAL_DIVISION"), "PARENT_EQUITY")

        # 2. 52 週股價位階計算與邊界截斷
        self.assertAlmostEqual(self.etl.compute_price_52w_position_pct(150.0, 100.0, 200.0), 50.0, places=2)
        self.assertAlmostEqual(self.etl.compute_price_52w_position_pct(250.0, 100.0, 200.0), 100.0, places=2)
        self.assertAlmostEqual(self.etl.compute_price_52w_position_pct(80.0, 100.0, 200.0), 0.0, places=2)
        self.assertIsNone(self.etl.compute_price_52w_position_pct(100.0, 100.0, 100.0))
        self.assertIsNone(self.etl.compute_price_52w_position_pct(0.0, 100.0, 200.0))
        self.assertIsNone(self.etl.compute_price_52w_position_pct(float("nan"), 100.0, 200.0))

        # 3. cyclical_peak_trap 邊界條件 (OM - TTC_OM >= 12.0 且有效正 P/E < 15.0)
        self.assertTrue(self.etl.compute_cyclical_peak_trap("STANDALONE_EQUITY", 32.0, 20.0, 14.99, 25.0))
        self.assertFalse(self.etl.compute_cyclical_peak_trap("STANDALONE_EQUITY", 31.99, 20.0, 10.0, 10.0))
        self.assertFalse(self.etl.compute_cyclical_peak_trap("STANDALONE_EQUITY", 40.0, 20.0, 15.0, 10.0))
        # forward_pe 為負或缺失時回退至正值 trailing_pe
        self.assertTrue(self.etl.compute_cyclical_peak_trap("PARENT_EQUITY", 45.0, 15.0, None, 12.5))
        self.assertTrue(self.etl.compute_cyclical_peak_trap("STANDALONE_EQUITY", 45.0, 15.0, -5.0, 11.0))
        self.assertFalse(self.etl.compute_cyclical_peak_trap("STANDALONE_EQUITY", 45.0, 15.0, -5.0, -10.0))
        self.assertFalse(self.etl.compute_cyclical_peak_trap("PRIVATE_NO_QUOTE", 60.0, 10.0, 5.0, 5.0))

        # 4. GBp 便士報價正規化為 GBP 與 100x P/E 誤差校正
        gbp_val = self.etl.extract_live_valuation_fields(
            {
                "currency": "GBp",
                "currentPrice": 250.0,
                "fiftyTwoWeekLow": 200.0,
                "fiftyTwoWeekHigh": 300.0,
                "trailingPE": 1250.0,
                "trailingEps": 0.20,
                "forwardPE": 1000.0,
                "forwardEps": 0.25,
                "enterpriseToEbitda": 9.85,
                "enterpriseToRevenue": 2.41,
                "beta": 1.125,
            }
        )
        self.assertEqual(gbp_val["price_currency"], "GBP")
        self.assertAlmostEqual(gbp_val["share_price_local"], 2.5, places=4)
        self.assertAlmostEqual(gbp_val["week_52_low"], 2.0, places=4)
        self.assertAlmostEqual(gbp_val["week_52_high"], 3.0, places=4)
        self.assertAlmostEqual(gbp_val["price_52w_position_pct"], 50.0, places=2)
        self.assertAlmostEqual(gbp_val["trailing_pe"], 12.5, places=2)
        self.assertAlmostEqual(gbp_val["forward_pe"], 10.0, places=2)
        self.assertAlmostEqual(gbp_val["beta"], 1.125, places=3)

        # NaN / Inf 輸入應乾淨回傳 None
        nan_val = self.etl.extract_live_valuation_fields(
            {
                "currency": "USD",
                "currentPrice": float("nan"),
                "regularMarketPrice": 50.0,
                "fiftyTwoWeekLow": 40.0,
                "fiftyTwoWeekHigh": 60.0,
                "trailingPE": float("inf"),
                "forwardPE": -8.4,
                "enterpriseToEbitda": -4.2,
                "enterpriseToRevenue": 1.5,
                "beta": "not-a-number",
            }
        )
        self.assertAlmostEqual(nan_val["share_price_local"], 50.0, places=4)
        self.assertIsNone(nan_val["trailing_pe"])
        self.assertAlmostEqual(nan_val["forward_pe"], -8.4, places=2)
        self.assertAlmostEqual(nan_val["ev_to_ebitda"], -4.2, places=2)
        self.assertIsNone(nan_val["beta"])

        # 5. to_usd 同時支援 GBp 與 GBX 便士正規化
        fx_map = {"USD": 1.0, "GBP": 0.8}
        self.assertAlmostEqual(self.etl.to_usd(1000.0, "GBp", fx_map), 12.5, places=4)
        self.assertAlmostEqual(self.etl.to_usd(1000.0, "GBX", fx_map), 12.5, places=4)

        # 6. 近期拆股未同步調整 forwardEps 偵測 (如 8035.T 5:1 拆股後誤報 6.01x -> 誠實置空 None)
        ref_ts = 1797167459.0  # 2026-12-13 UTC
        split_corrupt = self.etl.extract_live_valuation_fields(
            {
                "currency": "JPY",
                "currentPrice": 7692.0,
                "fiftyTwoWeekLow": 6012.0,
                "fiftyTwoWeekHigh": 16252.0,
                "trailingPE": 43.17,
                "forwardPE": 6.01,
                "enterpriseToEbitda": 18.29,
                "enterpriseToRevenue": 5.74,
                "marketCap": 17361117642752.0,
                "netIncomeToCommon": 709756977152.0,
                "lastSplitFactor": "5:1",
                "lastSplitDate": 1790640000,  # 2026-09-29 UTC
            },
            reference_ts=ref_ts,
        )
        self.assertIsNone(split_corrupt["forward_pe"])
        self.assertAlmostEqual(split_corrupt["trailing_pe"], 43.17, places=2)
        self.assertAlmostEqual(split_corrupt["ev_to_ebitda"], 18.29, places=2)

        # 拆股已正確調整或超過一年前拆股不可誤殺
        split_clean = self.etl.extract_live_valuation_fields(
            {
                "currency": "JPY",
                "currentPrice": 7692.0,
                "fiftyTwoWeekLow": 6012.0,
                "fiftyTwoWeekHigh": 16252.0,
                "trailingPE": 24.46,
                "forwardPE": 18.5,
                "enterpriseToEbitda": 18.29,
                "marketCap": 17361117642752.0,
                "netIncomeToCommon": 709756977152.0,
                "lastSplitFactor": "5:1",
                "lastSplitDate": 1790640000,
            },
            reference_ts=ref_ts,
        )
        self.assertAlmostEqual(split_clean["forward_pe"], 18.5, places=2)

    def test_strict_gate_thresholds_and_markdown_summary_generation(self):
        """離線確定性測試 --strict-gate 門檻攔截與 --summary-markdown 差異報告輸出 (不發送網路請求)"""
        with open(FINANCIALS_SNAPSHOT, "r", encoding="utf-8") as f:
            snap = json.load(f)
        records = snap["companies"]
        meta = snap["metadata"]

        # 1. 基準快照通過嚴格閘門
        ok, errs = self.etl.evaluate_strict_gate(records, records, fresh_live_count=93, expected_total=101, min_live_count=85)
        self.assertTrue(ok, f"合法快照應通過 strict gate: {errs}")

        # 2. 即時成功數 < 85 必須觸發失敗
        ok_low, errs_low = self.etl.evaluate_strict_gate(records, records, fresh_live_count=84, expected_total=101, min_live_count=85)
        self.assertFalse(ok_low)
        self.assertTrue(any("84" in e and "85" in e for e in errs_low))

        # 3. 私有企業遭捏造估值欄位必須觸發失敗
        bad_priv = json.loads(json.dumps(records))
        bad_priv["COMP_CARL_ZEISS"]["forward_pe"] = 25.0
        ok_priv, errs_priv = self.etl.evaluate_strict_gate(bad_priv, records, fresh_live_count=93, expected_total=101, min_live_count=85)
        self.assertFalse(ok_priv)
        self.assertTrue(any("COMP_CARL_ZEISS" in e and "forward_pe" in e for e in errs_priv))

        # 4. 52 週位階越界必須觸發失敗
        bad_pos = json.loads(json.dumps(records))
        bad_pos["COMP_TSMC"]["price_52w_position_pct"] = 112.5
        ok_pos, errs_pos = self.etl.evaluate_strict_gate(bad_pos, records, fresh_live_count=93, expected_total=101, min_live_count=85)
        self.assertFalse(ok_pos)
        self.assertTrue(any("price_52w_position_pct" in e for e in errs_pos))

        # 4b. 偽造私有企業 valuation_scope / 倒掛 52 週區間 / 非正股價皆必須遭攔截
        bad_scope = json.loads(json.dumps(records))
        bad_scope["COMP_CARL_ZEISS"]["valuation_scope"] = "STANDALONE_EQUITY"
        ok_sc, errs_sc = self.etl.evaluate_strict_gate(bad_scope, records, fresh_live_count=93, expected_total=101, min_live_count=85)
        self.assertFalse(ok_sc)
        self.assertTrue(any("COMP_CARL_ZEISS" in e and "valuation_scope" in e for e in errs_sc))

        bad_52w = json.loads(json.dumps(records))
        bad_52w["COMP_TSMC"]["week_52_low"] = 3000.0
        bad_52w["COMP_TSMC"]["week_52_high"] = 2000.0
        bad_52w["COMP_NVIDIA"]["share_price_local"] = -10.0
        ok_52w, errs_52w = self.etl.evaluate_strict_gate(bad_52w, records, fresh_live_count=93, expected_total=101, min_live_count=85)
        self.assertFalse(ok_52w)
        self.assertTrue(any("inverted 52-week range" in e for e in errs_52w))
        self.assertTrue(any("non-positive share_price_local" in e for e in errs_52w))

        # 4c. 歷史面板遭 Yahoo 空白年報清空 (< 2 筆) 必須由 strict gate 攔截
        bad_hist = json.loads(json.dumps(records))
        bad_hist["COMP_BESI"]["history"] = []
        ok_hist, errs_hist = self.etl.evaluate_strict_gate(bad_hist, records, fresh_live_count=93, expected_total=101, min_live_count=85)
        self.assertFalse(ok_hist)
        self.assertTrue(any("COMP_BESI" in e and "history panel" in e for e in errs_hist))

        # 5. Markdown 差異報告生成驗證 (相同快照不輸出 +0.00% 雜訊列；注入 prior 變動輸出 Top 10)
        md_unchanged = self.etl.build_refresh_summary_markdown(
            records=records,
            previous_records=records,
            metadata=meta,
            gate_passed=True,
            gate_errors=[],
            retained_nodes=[],
        )
        self.assertIn("No material valuation changes detected", md_unchanged)
        self.assertIn("No operating margin changes detected", md_unchanged)

        prior_mock = json.loads(json.dumps(records))
        prior_mock["COMP_TSMC"]["forward_pe"] = 10.0
        prior_mock["COMP_TSMC"]["operating_margin_pct"] = 40.0
        md = self.etl.build_refresh_summary_markdown(
            records=records,
            previous_records=prior_mock,
            metadata=meta,
            gate_passed=True,
            gate_errors=[],
            retained_nodes=[("COMP_EXAMPLE", "mock timeout")],
        )
        self.assertIn("Weekly Financials & Valuation Refresh Summary", md)
        self.assertIn("Top 10 Valuation Movers", md)
        self.assertIn("Top 10 Operating Margin Movers", md)
        self.assertIn("Cyclical Peak Trap Watchlist", md)
        self.assertIn("COMP_TSMC", md)
        self.assertIn("Retained Prior Snapshot Fallbacks (1)", md)

        # 6. CLI 執行 --strict-gate 失敗時回傳非零退出碼且不覆寫既有快照 (mock 網路全部失敗)
        with tempfile.TemporaryDirectory() as td:
            td_path = Path(td)
            fake_snap = td_path / "financials_snapshot.json"
            shutil.copy2(FINANCIALS_SNAPSHOT, fake_snap)
            orig_bytes = fake_snap.read_bytes()
            summary_out = td_path / "summary.md"

            with (
                patch.object(self.etl, "SNAPSHOT_OUT_PATH", fake_snap),
                patch.object(self.etl, "fetch_fx_rates_per_usd", return_value=dict(self.etl.FALLBACK_FX_PER_USD)),
                patch.object(self.etl, "fetch_ticker_raw", return_value={"yf_ticker": "ERR", "ok": False, "error": "mock_offline"}),
                patch.object(self.etl.time, "sleep", return_value=None),
            ):
                with self.assertRaises(SystemExit) as cm:
                    self.etl.main(["--strict-gate", "--summary-markdown", str(summary_out)])
                self.assertEqual(cm.exception.code, 1)
            # 嚴格閘門失敗不得覆寫原始快照，但須產出診斷 Markdown 報告
            self.assertEqual(fake_snap.read_bytes(), orig_bytes)
            self.assertTrue(summary_out.exists())
            self.assertIn("**FAIL**", summary_out.read_text(encoding="utf-8"))

    def test_partial_yahoo_statement_outage_preserves_verified_history_and_gaap_fundamentals(self):
        """回歸測試 (GitHub Actions #49322023617)：Yahoo 雲端端點偶發回傳空白年報/季報時，不得清空歷史面板或以失真 tk.info 覆蓋 GAAP 利潤率"""
        with open(FINANCIALS_SNAPSHOT, "r", encoding="utf-8") as f:
            snap = json.load(f)
        records = snap["companies"]

        # 情境 A: COMP_BESI 即時 tk.info 正常但年報 fin 為空 -> 應保留先前 4 年歷史並更新最新股價/本益比
        prev_besi = records["COMP_BESI"]
        besi_node = {
            "node_id": "COMP_BESI",
            "name_zh": prev_besi["name_zh"],
            "name_en": prev_besi["name_en"],
            "metadata": {"ticker": "BESI.AS", "country": "NL"},
        }
        raw_besi_partial = {
            "ok": True,
            "yf_ticker": "BESI.AS",
            "info": {
                "currency": "EUR",
                "financialCurrency": "EUR",
                "currentPrice": 145.5,
                "fiftyTwoWeekLow": 95.0,
                "fiftyTwoWeekHigh": 185.0,
                "marketCap": 11.6e9,
                "trailingPE": 30.2,
                "forwardPE": 22.8,
                "enterpriseToEbitda": 24.5,
                "enterpriseToRevenue": 11.4,
                "beta": 1.45,
                "totalRevenue": 0.96e9,
                "grossMargins": 0.65,
                "operatingMargins": 0.405,
            },
            "financials": None,
            "balance_sheet": None,
            "cashflow": None,
            "quarterly_financials": None,
            "quarterly_balance_sheet": None,
            "quarterly_cashflow": None,
        }
        rec_besi = self.etl.build_company_record(
            node=besi_node,
            raw=raw_besi_partial,
            fx_per_usd=self.etl.FALLBACK_FX_PER_USD,
            fetched_at_iso="2026-12-14T15:30:00Z",
            previous_record=prev_besi,
        )
        self.assertGreaterEqual(len(rec_besi["history"]), 2, "空白年報絕不可清空 COMP_BESI 既有歷史面板")
        self.assertEqual(len(rec_besi["history"]), len(prev_besi["history"]))
        self.assertAlmostEqual(rec_besi["share_price_local"], 145.5, places=2)
        self.assertAlmostEqual(rec_besi["forward_pe"], 22.8, places=2)
        self.assertIn("history(prior_snapshot)", rec_besi["source_note"])

        # 情境 B: COMP_CXMT 季報與年報皆暫缺但 tk.info 給出虛高 79.5% 營益率 -> 須保留已驗證 4Q GAAP (67.73%) 與 [TRAP]，同時更新股價
        prev_cxmt = records["COMP_CXMT"]
        cxmt_node = {
            "node_id": "COMP_CXMT",
            "name_zh": prev_cxmt["name_zh"],
            "name_en": prev_cxmt["name_en"],
            "metadata": {"ticker": "688825.SS", "country": "CN"},
        }
        raw_cxmt_partial = {
            "ok": True,
            "yf_ticker": "688825.SS",
            "info": {
                "currency": "CNY",
                "financialCurrency": "CNY",
                "currentPrice": 41.2,
                "fiftyTwoWeekLow": 28.0,
                "fiftyTwoWeekHigh": 75.0,
                "marketCap": 285e9,
                "trailingPE": 17.5,
                "forwardPE": 8.8,
                "enterpriseToEbitda": 10.1,
                "enterpriseToRevenue": 7.0,
                "beta": 1.1,
                "totalRevenue": 319.6e9,
                "grossMargins": 0.8391,
                "operatingMargins": 0.7945,
            },
            "financials": None,
            "balance_sheet": None,
            "cashflow": None,
            "quarterly_financials": None,
            "quarterly_balance_sheet": None,
            "quarterly_cashflow": None,
        }
        rec_cxmt = self.etl.build_company_record(
            node=cxmt_node,
            raw=raw_cxmt_partial,
            fx_per_usd=self.etl.FALLBACK_FX_PER_USD,
            fetched_at_iso="2026-12-14T15:30:00Z",
            previous_record=prev_cxmt,
        )
        self.assertEqual(rec_cxmt["ttm_basis"], prev_cxmt["ttm_basis"])
        self.assertAlmostEqual(rec_cxmt["operating_margin_pct"], prev_cxmt["operating_margin_pct"], places=2)
        self.assertLess(rec_cxmt["operating_margin_pct"], 72.0, "不得被失真 tk.info 79.45% 覆寫")
        self.assertGreaterEqual(len(rec_cxmt["history"]), 2)
        self.assertTrue(rec_cxmt["cyclical_peak_trap"], "保留真實歷史後 CXMT 仍須正確觸發 cyclical_peak_trap")
        self.assertAlmostEqual(rec_cxmt["share_price_local"], 41.2, places=2)
        self.assertAlmostEqual(rec_cxmt["forward_pe"], 8.8, places=2)
        self.assertIn("statements_gaap(prior_snapshot)", rec_cxmt["source_note"])


@unittest.skipIf(not HAS_FASTAPI_TESTCLIENT, "fastapi/httpx 未安裝於當前環境，略過 Phase 4 ASGI HTTP API 測試")
class TestPhase4ValuationRadarAPI(unittest.TestCase):
    """Phase 4A/B: /api/v1/graph、/api/v1/nodes/{id} 估值欄位與 /api/v1/valuation/radar ASGI HTTP 測試"""

    @classmethod
    def setUpClass(cls):
        from fastapi.testclient import TestClient
        import main

        cls.main = main
        cls._tmpdir = tempfile.TemporaryDirectory()
        cls.temp_db = Path(cls._tmpdir.name) / "atlas_p4_api_test.db"
        shutil.copy2(DB_PATH, cls.temp_db)

        cls._orig_db_path = main.DB_PATH
        main.DB_PATH = cls.temp_db
        main.clear_api_caches()
        cls.client = TestClient(main.app)

    @classmethod
    def tearDownClass(cls):
        cls.client.close()
        cls.main.DB_PATH = cls._orig_db_path
        cls.main.clear_api_caches()
        cls._tmpdir.cleanup()

    def setUp(self):
        self.main.clear_api_caches()

    def test_api_graph_and_node_detail_expose_all_12_valuation_fields(self):
        """驗證 /api/v1/graph 與 /api/v1/nodes/{id} 完整回傳 12 項估值與景氣防呆欄位"""
        val_fields = (
            "share_price_local",
            "price_currency",
            "week_52_high",
            "week_52_low",
            "price_52w_position_pct",
            "trailing_pe",
            "forward_pe",
            "ev_to_ebitda",
            "ev_to_sales",
            "beta",
            "valuation_scope",
            "cyclical_peak_trap",
        )

        g_resp = self.client.get("/api/v1/graph")
        self.assertEqual(g_resp.status_code, 200)
        g_body = g_resp.json()
        self.assertTrue(bool(g_body["summary"].get("fetched_at_latest")))
        for n in g_body["nodes"]:
            fp = n["financial_profile"]
            for fld in val_fields:
                self.assertIn(fld, fp, f"/graph 節點 {n['node_id']} 缺少 {fld}")

        # 獨立上市 (TSMC)
        tsmc_fp = self.client.get("/api/v1/nodes/COMP_TSMC").json()["data"]["financial_profile"]
        self.assertEqual(tsmc_fp["valuation_scope"], "STANDALONE_EQUITY")
        self.assertGreater(tsmc_fp["share_price_local"], 0)
        self.assertEqual(tsmc_fp["price_currency"], "TWD")
        self.assertGreaterEqual(tsmc_fp["price_52w_position_pct"], 0.0)
        self.assertLessEqual(tsmc_fp["price_52w_position_pct"], 100.0)

        # 母公司股權 (Broadcom)
        avgo_fp = self.client.get("/api/v1/nodes/COMP_BROADCOM").json()["data"]["financial_profile"]
        self.assertEqual(avgo_fp["valuation_scope"], "PARENT_EQUITY")
        self.assertGreater(avgo_fp["share_price_local"], 0)

        # 私有無報價 (Carl Zeiss SMT)
        zeiss_fp = self.client.get("/api/v1/nodes/COMP_CARL_ZEISS").json()["data"]["financial_profile"]
        self.assertEqual(zeiss_fp["valuation_scope"], "PRIVATE_NO_QUOTE")
        self.assertIsNone(zeiss_fp["share_price_local"])
        self.assertIsNone(zeiss_fp["forward_pe"])
        self.assertFalse(zeiss_fp["cyclical_peak_trap"])

    def test_api_valuation_radar_caching_etag_filters_and_422(self):
        """驗證 GET /api/v1/valuation/radar 完整資料、快取/ETag/304、Pure-Play/層級/次產業篩選與 422 邊界"""
        with patch.object(
            self.main,
            "_query_valuation_radar_payload",
            wraps=self.main._query_valuation_radar_payload,
        ) as spy:
            r1 = self.client.get("/api/v1/valuation/radar")
            self.assertEqual(r1.status_code, 200)
            etag = r1.headers.get("etag")
            self.assertTrue(bool(etag))

            # 快取命中不重查 DB / Ghosh 引擎
            r2 = self.client.get("/api/v1/valuation/radar")
            self.assertEqual(r2.status_code, 200)
            self.assertEqual(r2.headers.get("etag"), etag)

            # If-None-Match 命中回傳 304
            r3 = self.client.get("/api/v1/valuation/radar", headers={"If-None-Match": etag})
            self.assertEqual(r3.status_code, 304)
            self.assertEqual(spy.call_count, 1)

        body = r1.json()
        self.assertEqual(body["status"], "success")
        items = body["data"]
        summary = body["summary"]
        self.assertEqual(len(items), 101)
        self.assertEqual(summary["total_count"], 101)
        self.assertEqual(summary["listed_count"], 93)
        self.assertEqual(summary["pure_play_count"], 76)
        self.assertEqual(summary["parent_equity_count"], 17)
        self.assertEqual(summary["private_no_quote_count"], 8)
        self.assertGreaterEqual(summary["cyclical_trap_count"], 1)
        self.assertTrue(bool(summary["fetched_at_latest"]))
        self.assertEqual(len(summary["as_of_date"]), 10)

        # 驗證已 join 90d TTM 外溢 VAaR (台積電為最高外溢關鍵節點)
        tsmc_item = next(x for x in items if x["node_id"] == "COMP_TSMC")
        self.assertGreater(tsmc_item["spillover_value_added_loss_bil"], 20.0)
        self.assertEqual(tsmc_item["layer_code"], "L5")
        self.assertTrue(bool(tsmc_item["subsector_name_zh"]))

        # pure_play_only=true 僅回傳 STANDALONE_EQUITY (76 家)
        r_pp = self.client.get("/api/v1/valuation/radar", params={"pure_play_only": "true"})
        self.assertEqual(r_pp.status_code, 200)
        pp_body = r_pp.json()
        self.assertEqual(len(pp_body["data"]), 76)
        self.assertTrue(all(x["valuation_scope"] == "STANDALONE_EQUITY" for x in pp_body["data"]))
        self.assertEqual(pp_body["summary"]["parent_equity_count"], 0)
        self.assertEqual(pp_body["summary"]["private_no_quote_count"], 0)

        # layer_id 與 subsector_code 篩選
        r_l5 = self.client.get("/api/v1/valuation/radar", params={"layer_id": 5})
        self.assertEqual(r_l5.status_code, 200)
        self.assertGreater(len(r_l5.json()["data"]), 0)
        self.assertTrue(all(x["layer_id"] == 5 for x in r_l5.json()["data"]))

        r_sub = self.client.get(
            "/api/v1/valuation/radar",
            params={"subsector_code": "L5_ADVANCED_FOUNDRY"},
        )
        self.assertEqual(r_sub.status_code, 200)
        sub_ids = {x["node_id"] for x in r_sub.json()["data"]}
        self.assertIn("COMP_TSMC", sub_ids)
        self.assertTrue(all(x["subsector_code"] == "L5_ADVANCED_FOUNDRY" for x in r_sub.json()["data"]))

        # 422 參數邊界驗證
        self.assertEqual(self.client.get("/api/v1/valuation/radar", params={"layer_id": 0}).status_code, 422)
        self.assertEqual(self.client.get("/api/v1/valuation/radar", params={"layer_id": 9}).status_code, 422)
        self.assertEqual(self.client.get("/api/v1/valuation/radar", params={"subsector_code": ""}).status_code, 422)
        self.assertEqual(
            self.client.get("/api/v1/valuation/radar", params={"subsector_code": "L5;DROP TABLE"}).status_code,
            422,
        )

        # 500 異常遮罩
        secret = "SECRET_RADAR_DB_ERR_98765"
        with patch.object(self.main, "_query_valuation_radar_payload", side_effect=RuntimeError(secret)):
            self.main.clear_api_caches()
            with self.assertLogs("main", level="ERROR"):
                r500 = self.client.get("/api/v1/valuation/radar", params={"layer_id": 4})
            self.assertEqual(r500.status_code, 500)
            self.assertNotIn(secret, r500.text)


if __name__ == "__main__":
    unittest.main()
