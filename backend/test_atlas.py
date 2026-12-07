"""
Tech Supply Chain Atlas - 後端、資料庫、拓撲與計量經濟衝擊引擎單元驗證測試套件
遵循真實性與可檢驗性 (Reproducibility) 核心原則
"""

import json
import sqlite3
import unittest
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent
REPO_ROOT = BASE_DIR.parent
DB_PATH = BASE_DIR / "atlas.db"
NODES_SEED = REPO_ROOT / "data" / "seed" / "sample_nodes.json"
EDGES_SEED = REPO_ROOT / "data" / "seed" / "sample_edges.json"
FINANCIALS_SNAPSHOT = REPO_ROOT / "data" / "seed" / "financials_snapshot.json"

from app.core.simulation import (
    SupplyGraphCache,
    build_transmission_matrix,
    calculate_systemic_risk_index,
    compute_edge_transmission,
    get_db_connection,
    load_supply_graph,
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
        """驗證 8 大層級、32 次產業、99 檔節點與 99 筆隔離之企業財報記錄完全 1-to-1 連結"""
        with open(NODES_SEED, "r", encoding="utf-8") as f:
            seed_nodes = json.load(f)
        with open(EDGES_SEED, "r", encoding="utf-8") as f:
            seed_edges = json.load(f)

        self.cursor.execute("SELECT count(*) FROM layers")
        self.assertEqual(self.cursor.fetchone()[0], 8, "應有 8 大層級")

        self.cursor.execute("SELECT count(*) FROM subsectors")
        self.assertEqual(self.cursor.fetchone()[0], 32, "應有 32 個 MECE 次產業分類")

        self.cursor.execute("SELECT count(*) FROM nodes")
        self.assertEqual(self.cursor.fetchone()[0], len(seed_nodes), "節點數須與種子檔精確一致")
        self.assertEqual(len(seed_nodes), 99, "擴充後節點數應精確為 99 檔")

        self.cursor.execute("SELECT count(*) FROM companies")
        self.assertEqual(self.cursor.fetchone()[0], 99, "companies 表應精確涵蓋全 99 家企業（無共用 ticker 覆蓋衝突）")

        self.cursor.execute("SELECT count(*) FROM nodes WHERE company_id IS NOT NULL")
        self.assertEqual(self.cursor.fetchone()[0], 99, "全 99 個節點均須連結至 companies")

        self.cursor.execute("SELECT count(DISTINCT company_id) FROM nodes")
        self.assertEqual(self.cursor.fetchone()[0], 99, "每個企業節點須對應獨立 company_id")

        self.cursor.execute("SELECT count(*) FROM nodes WHERE subsector_id IS NOT NULL")
        self.assertEqual(self.cursor.fetchone()[0], 99, "全 99 個節點均須對應有效 subsector_id")

        self.cursor.execute("SELECT count(*) FROM edges")
        self.assertEqual(self.cursor.fetchone()[0], len(seed_edges), "依賴邊數量須精確對齊正規化種子檔")
        self.assertGreaterEqual(len(seed_edges), 280, "擴充 99 家企業後正規化依賴邊數應顯著擴充")

    def test_all_companies_complete_non_null_financials(self):
        """驗證全 99 家公司具備非空營收、毛利率、營業利益率、研發強度、存貨天數與資料來源溯源"""
        self.cursor.execute(
            """
            SELECT n.node_id, c.ticker, c.annual_revenue_usd_bil, c.gross_margin_pct,
                   c.operating_margin_pct, c.rd_intensity_pct, c.inventory_days,
                   c.capex_intensity_pct, c.data_source, c.fiscal_period, c.source_note,
                   c.entity_scope, c.segment_revenue_ratio, c.moat_tier, c.geopolitical_status
            FROM nodes n
            JOIN companies c ON n.company_id = c.company_id
            """
        )
        rows = self.cursor.fetchall()
        self.assertEqual(len(rows), 99)

        for r in rows:
            nid = r["node_id"]
            self.assertIsNotNone(r["annual_revenue_usd_bil"], f"{nid} 缺少年營收")
            self.assertGreater(r["annual_revenue_usd_bil"], 0.0, f"{nid} 年營收須 > 0")
            self.assertIsNotNone(r["gross_margin_pct"], f"{nid} 缺少毛利率")
            self.assertIsNotNone(r["operating_margin_pct"], f"{nid} 缺少營業利益率")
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

    def test_scope_isolation_dupont_spinoff_and_curated_fallbacks(self):
        """驗證 Apple/Huawei 內部隔離、Samsung 雙部門拆分、DuPont/Qnity 分拆後口徑及私有企業年報策展溯源"""
        self.cursor.execute(
            "SELECT node_id, company_id, ticker, name_en, entity_scope, segment_revenue_ratio, data_source, source_note, geopolitical_status FROM companies"
        )
        by_node = {r["node_id"]: dict(r) for r in self.cursor.fetchall()}

        # 1. DuPont 分拆後 Qnity Electronics (NYSE: Q) 純電子材料合併口徑驗證
        qnity = by_node["COMP_DUPONT"]
        self.assertEqual(qnity["ticker"], "Q", "COMP_DUPONT 分拆後須指向 Qnity Electronics (NYSE: Q)")
        self.assertEqual(qnity["entity_scope"], "CONSOLIDATED")
        self.assertEqual(qnity["segment_revenue_ratio"], 1.0)
        self.assertIn("Qnity", qnity["name_en"])
        self.assertIn("Qnity", qnity["source_note"])

        # 2. Apple Silicon vs Apple 與 Huawei HiSilicon vs Huawei ICT 內部隔離 (杜絕重複計算)
        self.assertNotEqual(by_node["COMP_APPLE_SILICON"]["company_id"], by_node["COMP_APPLE"]["company_id"])
        self.assertEqual(by_node["COMP_APPLE_SILICON"]["entity_scope"], "INTERNAL_DIVISION")
        self.assertEqual(by_node["COMP_APPLE_SILICON"]["segment_revenue_ratio"], 0.0)
        self.assertEqual(by_node["COMP_APPLE"]["entity_scope"], "CONSOLIDATED")
        self.assertEqual(by_node["COMP_APPLE"]["segment_revenue_ratio"], 1.0)

        self.assertNotEqual(by_node["COMP_HUAWEI_HISILICON"]["company_id"], by_node["COMP_HUAWEI_ICT"]["company_id"])
        self.assertEqual(by_node["COMP_HUAWEI_HISILICON"]["entity_scope"], "INTERNAL_DIVISION")
        self.assertEqual(by_node["COMP_HUAWEI_HISILICON"]["segment_revenue_ratio"], 0.0)
        self.assertEqual(by_node["COMP_HUAWEI_ICT"]["entity_scope"], "CONSOLIDATED")
        self.assertEqual(by_node["COMP_HUAWEI_ICT"]["segment_revenue_ratio"], 1.0)

        # 3. Samsung Foundry (0.10) vs Samsung Memory (0.30) 隔離驗證
        self.assertNotEqual(by_node["COMP_SAMSUNG_FOUNDRY"]["company_id"], by_node["COMP_SAMSUNG_MEMORY"]["company_id"])
        self.assertEqual(by_node["COMP_SAMSUNG_FOUNDRY"]["ticker"], "005930.KS")
        self.assertEqual(by_node["COMP_SAMSUNG_MEMORY"]["ticker"], "005930.KS")
        self.assertEqual(by_node["COMP_SAMSUNG_FOUNDRY"]["entity_scope"], "BUSINESS_UNIT")
        self.assertEqual(by_node["COMP_SAMSUNG_MEMORY"]["entity_scope"], "BUSINESS_UNIT")
        samsung_ds_sum = by_node["COMP_SAMSUNG_FOUNDRY"]["segment_revenue_ratio"] + by_node["COMP_SAMSUNG_MEMORY"]["segment_revenue_ratio"]
        self.assertLessEqual(samsung_ds_sum, 0.45, "三星代工與記憶體部門佔比合計不得超過集團半導體事業群實際比重")

        # 4. 多角化集團部門佔比
        for bu_node in ("COMP_SIEMENS_EDA", "COMP_SAMSUNG_FOUNDRY", "COMP_SAMSUNG_MEMORY", "COMP_AMAZON", "COMP_GOOGLE", "COMP_TRUMPF", "COMP_AMPHENOL"):
            self.assertEqual(by_node[bu_node]["entity_scope"], "BUSINESS_UNIT", f"{bu_node} 應為 BUSINESS_UNIT")
            self.assertGreater(by_node[bu_node]["segment_revenue_ratio"], 0.0)
            self.assertLess(by_node[bu_node]["segment_revenue_ratio"], 1.0)

        # 5. 非公開與已下市企業年報策展溯源
        for curated_node in ("COMP_CARL_ZEISS", "COMP_JSR", "COMP_SHINKO", "COMP_ALPHAWAVE", "COMP_TRUMPF", "COMP_HUAWEI_HISILICON", "COMP_HUAWEI_ICT", "COMP_YMTC"):
            self.assertEqual(by_node[curated_node]["data_source"], "annual_report_curated")

        # 6. 地緣政治中國替代對照組標籤驗證
        for el_node in ("COMP_SMIC", "COMP_NAURA", "COMP_HUAWEI_HISILICON", "COMP_HUAWEI_ICT", "COMP_YMTC"):
            self.assertEqual(by_node[el_node]["geopolitical_status"], "ENTITY_LIST", f"{el_node} 應標記為 ENTITY_LIST")

        # 7. 驗證快照檔存在且含時間戳
        self.assertTrue(FINANCIALS_SNAPSHOT.exists())
        with open(FINANCIALS_SNAPSHOT, "r", encoding="utf-8") as f:
            snap = json.load(f)
        self.assertEqual(snap["metadata"]["total_companies"], 99)
        self.assertTrue(bool(snap["metadata"]["generated_at"]))

    def test_all_nodes_have_bilingual_names(self):
        """驗證所有節點均具備繁體中文與英文雙語名稱"""
        self.cursor.execute("SELECT node_id, name_zh, name_en, metadata FROM nodes")
        rows = self.cursor.fetchall()
        for r in rows:
            nid = r["node_id"]
            self.assertTrue(bool(r["name_zh"] and r["name_zh"].strip()), f"節點 {nid} 缺少中文名")
            self.assertTrue(bool(r["name_en"] and r["name_en"].strip()), f"節點 {nid} 缺少英文名")
            meta = json.loads(r["metadata"]) if r["metadata"] else {}
            self.assertIn("short_en", meta, f"節點 {nid} 缺少 metadata.short_en")
            self.assertTrue(bool(meta["short_en"]), f"節點 {nid} 的 short_en 不能為空")

    def test_career_disciplines_in_seeds(self):
        """驗證種子資料具備商管、經濟、人文外語與法律之聘僱科系與職缺"""
        with open(NODES_SEED, "r", encoding="utf-8") as f:
            nodes = json.load(f)

        expanded_majors_found = set()
        for n in nodes:
            meta = n.get("metadata", {})
            for m in meta.get("hiring_majors", []):
                expanded_majors_found.add(m)
            self.assertIn("career_paths", meta)
            self.assertGreaterEqual(len(meta["career_paths"]), 1)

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

    def test_normalized_tsmc_and_apple_silicon_forward_edges(self):
        """驗證台積電至六大 IC 設計巨頭與 Apple Silicon 至 Apple 均為正向 SUPPLIES_TO 邊"""
        self.cursor.execute("SELECT source_node_id, target_node_id, relation_type FROM edges")
        edge_set = {(r["source_node_id"], r["target_node_id"], r["relation_type"]) for r in self.cursor.fetchall()}

        for fabless in (
            "COMP_NVIDIA",
            "COMP_APPLE_SILICON",
            "COMP_AMD",
            "COMP_QUALCOMM",
            "COMP_MEDIATEK",
            "COMP_BROADCOM",
        ):
            self.assertIn(("COMP_TSMC", fabless, "SUPPLIES_TO"), edge_set)

        self.assertIn(("COMP_APPLE_SILICON", "COMP_APPLE", "SUPPLIES_TO"), edge_set)


class TestSimulationEngine(unittest.TestCase):
    def test_single_edge_transmission_strictly_bounded(self):
        """驗證單邊傳導係數 tau_ij 與存貨緩衝係數 phi 在極端邊界值下均嚴格有界"""
        extreme_cases = [
            (1.0, 0.0, True, 365, 0.0, 0),
            (1.0, 0.0, False, 180, 0.0, 1),
            (0.99, 0.05, True, 90, 68.0, 180),
            (0.0, 0.5, False, 30, 120.0, 90),
            (0.8, 1.0, False, 1, 300.0, 360),
        ]
        for dep, elas, single, dur, dio, lt in extreme_cases:
            tau, phi = compute_edge_transmission(dep, elas, single, dur, dio, lt)
            self.assertGreaterEqual(phi, 0.15)
            self.assertLessEqual(phi, 1.0)
            self.assertGreaterEqual(tau, 0.0)
            self.assertLessEqual(tau, 1.0)

        # 驗證全圖矩陣中每一條非零邊均 <= 1.0
        graph = load_supply_graph(DB_PATH)
        for dur in (30, 90, 180, 365):
            t_mat, _, rho = build_transmission_matrix(graph, duration_days=dur)
            self.assertGreaterEqual(rho, 0.0)
            if t_mat.nnz > 0:
                self.assertLessEqual(float(t_mat.data.max()), 1.0)
                self.assertGreater(float(t_mat.data.min()), 0.0)

    def test_tsmc_shock_impacts_fabless_apple_and_isolates_apple_silicon(self):
        """驗證台積電 50% 衝擊確實波及 NVIDIA/AMD/Apple Silicon/Apple，且 Apple Silicon 附加價值損失為 0"""
        res = simulate_supply_shock("COMP_TSMC", 50.0, max_depth=5, duration_days=90, log_to_db=False)
        self.assertGreater(res["affected_count"], 10)
        self.assertEqual(res["duration_days"], 90)
        self.assertGreater(res["total_value_added_loss_bil"], 0.0)
        self.assertGreater(res["total_operating_profit_loss_bil"], 0.0)

        trigger = res["trigger_node"]
        self.assertTrue(bool(trigger["name_zh"]))
        self.assertTrue(bool(trigger["name_en"]))

        by_id = {x["node_id"]: x for x in res["affected_nodes"]}
        for must_hit in ("COMP_NVIDIA", "COMP_AMD", "COMP_APPLE_SILICON", "COMP_APPLE"):
            self.assertIn(must_hit, by_id, f"台積電 50% 衝擊必須波及 {must_hit}")
            self.assertGreater(by_id[must_hit]["severity_pct"], 0.0)
            self.assertLessEqual(by_id[must_hit]["severity_pct"], 100.0)

        # 範疇隔離核心檢驗：Apple Silicon 不得重複貢獻 Apple 附加價值與營業利益損失
        self.assertEqual(by_id["COMP_APPLE_SILICON"]["entity_scope"], "INTERNAL_DIVISION")
        self.assertEqual(by_id["COMP_APPLE_SILICON"]["value_added_loss_bil"], 0.0)
        self.assertEqual(by_id["COMP_APPLE_SILICON"]["operating_profit_loss_bil"], 0.0)
        self.assertGreater(by_id["COMP_APPLE"]["value_added_loss_bil"], 0.0)

        for aff in res["affected_nodes"]:
            self.assertTrue(bool(aff["name_zh"]))
            self.assertTrue(bool(aff.get("name_en")))
            self.assertTrue(bool(aff.get("short_en")))
            self.assertGreaterEqual(aff["severity_pct"], 0.0)
            self.assertLessEqual(aff["severity_pct"], 100.0)

    def test_duration_monotonicity(self):
        """驗證較長斷鏈期間 (180d > 90d > 30d) 單調產生 >= 受損幅度與嚴格 > 附加價值損失"""
        res30 = simulate_supply_shock("COMP_TSMC", 50.0, max_depth=5, duration_days=30, log_to_db=False)
        res90 = simulate_supply_shock("COMP_TSMC", 50.0, max_depth=5, duration_days=90, log_to_db=False)
        res180 = simulate_supply_shock("COMP_TSMC", 50.0, max_depth=5, duration_days=180, log_to_db=False)

        self.assertLess(res30["total_value_added_loss_bil"], res90["total_value_added_loss_bil"])
        self.assertLess(res90["total_value_added_loss_bil"], res180["total_value_added_loss_bil"])
        self.assertLess(res30["total_operating_profit_loss_bil"], res90["total_operating_profit_loss_bil"])
        self.assertLess(res90["total_operating_profit_loss_bil"], res180["total_operating_profit_loss_bil"])

        map30 = {x["node_id"]: x["severity_pct"] for x in res30["affected_nodes"]}
        map90 = {x["node_id"]: x["severity_pct"] for x in res90["affected_nodes"]}
        map180 = {x["node_id"]: x["severity_pct"] for x in res180["affected_nodes"]}

        for nid, s30 in map30.items():
            self.assertIn(nid, map90)
            self.assertIn(nid, map180)
            self.assertGreaterEqual(map90[nid], s30, f"{nid} 在 90 天衝擊不可小於 30 天")
            self.assertGreaterEqual(map180[nid], map90[nid], f"{nid} 在 180 天衝擊不可小於 90 天")

    def test_systemic_risk_index_tsmc_top_3_and_bilingual(self):
        """驗證系統性風險排行涵蓋全 99 節點、純 DAG (rho=0)、具雙語欄位，且台積電位居前 3 名"""
        graph = load_supply_graph(DB_PATH)
        _, _, rho = build_transmission_matrix(graph, duration_days=90)
        self.assertEqual(rho, 0.0, f"全供應鏈拓撲應為嚴格有向無環圖 (DAG, rho=0)，但測得 rho={rho}")

        rankings = calculate_systemic_risk_index(shock_magnitude_pct=50.0, duration_days=90, max_depth=5)
        self.assertEqual(len(rankings), 99)

        top3_ids = [r["node_id"] for r in rankings[:3]]
        self.assertIn("COMP_TSMC", top3_ids, f"台積電必須進入系統性風險前三名，實際前五名: {[r['node_id'] for r in rankings[:5]]}")

        # 驗證降冪排序與雙語完整性
        for i in range(len(rankings) - 1):
            self.assertGreaterEqual(
                rankings[i]["systemic_value_added_loss_bil"],
                rankings[i + 1]["systemic_value_added_loss_bil"],
            )
        for r in rankings[:10]:
            self.assertTrue(bool(r["name_zh"]))
            self.assertTrue(bool(r["name_en"]))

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
        """邊界測試：建構含強回饋迴圈之有環圖，驗證 O-Ring 不動點收斂與嚴重度嚴格落在 [0, 100]"""
        synthetic_nodes = {
            "A": {
                "node_id": "A", "name_zh": "甲", "name_en": "A", "layer_id": 1,
                "elasticity_score": 0.05, "inventory_days": 10.0, "annual_revenue_usd_bil": 50.0,
                "gross_margin_pct": 50.0, "operating_margin_pct": 30.0, "entity_scope": "CONSOLIDATED",
                "segment_revenue_ratio": 1.0, "market_cap_usd_bil": 100.0, "metadata": {"short_en": "A"},
            },
            "B": {
                "node_id": "B", "name_zh": "乙", "name_en": "B", "layer_id": 2,
                "elasticity_score": 0.05, "inventory_days": 10.0, "annual_revenue_usd_bil": 60.0,
                "gross_margin_pct": 40.0, "operating_margin_pct": 20.0, "entity_scope": "CONSOLIDATED",
                "segment_revenue_ratio": 1.0, "market_cap_usd_bil": 120.0, "metadata": {"short_en": "B"},
            },
            "C": {
                "node_id": "C", "name_zh": "丙", "name_en": "C", "layer_id": 3,
                "elasticity_score": 0.05, "inventory_days": 10.0, "annual_revenue_usd_bil": 70.0,
                "gross_margin_pct": 35.0, "operating_margin_pct": 15.0, "entity_scope": "CONSOLIDATED",
                "segment_revenue_ratio": 1.0, "market_cap_usd_bil": 140.0, "metadata": {"short_en": "C"},
            },
        }
        synthetic_edges = [
            {"source_node_id": "A", "target_node_id": "B", "relation_type": "SUPPLIES_TO", "dependency_weight": 0.95, "lead_time_days": 20, "is_single_source": 1},
            {"source_node_id": "B", "target_node_id": "C", "relation_type": "SUPPLIES_TO", "dependency_weight": 0.95, "lead_time_days": 20, "is_single_source": 1},
            {"source_node_id": "C", "target_node_id": "A", "relation_type": "SUPPLIES_TO", "dependency_weight": 0.95, "lead_time_days": 20, "is_single_source": 1},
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
            self.assertLessEqual(aff["severity_pct"], 100.0)
            if not aff["is_trigger"]:
                # 單一路徑傳導不應高於觸發節點之 60%
                self.assertLessEqual(aff["severity_pct"], 60.0)

    def test_invalid_node_and_simulation_audit_logging(self):
        """驗證無效節點拋出 ValueError，且正常模擬寫入 shock_simulation_logs"""
        with self.assertRaises(ValueError):
            simulate_supply_shock("COMP_NON_EXISTENT", 50.0, log_to_db=False)

        conn = get_db_connection(DB_PATH)
        before_cnt = conn.execute("SELECT count(*) FROM shock_simulation_logs").fetchone()[0]
        conn.close()

        simulate_supply_shock("COMP_TSMC", 35.0, max_depth=3, duration_days=90, log_to_db=True)

        conn = get_db_connection(DB_PATH)
        after_cnt = conn.execute("SELECT count(*) FROM shock_simulation_logs").fetchone()[0]
        latest = conn.execute(
            "SELECT simulation_id, shock_trigger_node, duration_days, total_estimated_impact_usd_bil "
            "FROM shock_simulation_logs ORDER BY simulation_id DESC LIMIT 1"
        ).fetchone()
        self.assertEqual(after_cnt, before_cnt + 1)
        self.assertEqual(latest["shock_trigger_node"], "COMP_TSMC")
        self.assertEqual(latest["duration_days"], 90)
        self.assertGreater(latest["total_estimated_impact_usd_bil"], 0.0)
        # 清理測試日誌以保持資料庫潔淨
        conn.execute("DELETE FROM shock_simulation_logs WHERE simulation_id = ?", (latest["simulation_id"],))
        conn.commit()
        conn.close()

    def test_max_depth_exact_hop_truncation(self):
        """回歸測試：驗證 max_depth 精確截斷路徑長度，杜絕 k+1 階路徑滲漏至 depth<=k 節點"""
        synth_nodes = {
            k: {
                "node_id": k, "name_zh": k, "name_en": k, "layer_id": 1,
                "elasticity_score": 0.0, "inventory_days": 10.0, "annual_revenue_usd_bil": 10.0,
                "gross_margin_pct": 50.0, "operating_margin_pct": 20.0, "entity_scope": "CONSOLIDATED",
                "segment_revenue_ratio": 1.0, "market_cap_usd_bil": 20.0, "metadata": {"short_en": k},
            }
            for k in ("A", "B", "C")
        }
        synth_edges = [
            {"source_node_id": "A", "target_node_id": "B", "relation_type": "SUPPLIES_TO", "dependency_weight": 0.8, "lead_time_days": 10, "is_single_source": 1},
            {"source_node_id": "B", "target_node_id": "C", "relation_type": "SUPPLIES_TO", "dependency_weight": 0.8, "lead_time_days": 10, "is_single_source": 1},
            {"source_node_id": "A", "target_node_id": "C", "relation_type": "SUPPLIES_TO", "dependency_weight": 0.5, "lead_time_days": 10, "is_single_source": 1},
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
        self.assertAlmostEqual(sev2["C"], 49.0, places=2, msg="max_depth=2 應納入 A->C 與 A->B->C 並受 s0 上界約束")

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

    def test_eda_systemic_risk_hierarchy(self):
        """回歸測試：驗證 L3 EDA 三巨頭系統性風險排序符合市佔結構 (Synopsys >= Cadence >= Siemens EDA)"""
        rankings = calculate_systemic_risk_index(shock_magnitude_pct=50.0, duration_days=90, max_depth=5)
        va_by_id = {r["node_id"]: r["systemic_value_added_loss_bil"] for r in rankings}
        self.assertGreaterEqual(va_by_id["COMP_SYNOPSYS"], va_by_id["COMP_CADENCE"])
        self.assertGreaterEqual(va_by_id["COMP_CADENCE"], va_by_id["COMP_SIEMENS_EDA"])

    def test_divergent_cycle_ghosh_convergence_flag(self):
        """回歸測試：當有環圖譜半徑 rho(T) >= 1 時，誠實標記 is_ghosh_convergent=False 並回傳 None"""
        synth_nodes = {
            k: {
                "node_id": k, "name_zh": k, "name_en": k, "layer_id": 1,
                "elasticity_score": 0.0, "inventory_days": 5.0, "annual_revenue_usd_bil": 20.0,
                "gross_margin_pct": 40.0, "operating_margin_pct": 20.0, "entity_scope": "CONSOLIDATED",
                "segment_revenue_ratio": 1.0, "market_cap_usd_bil": 40.0, "metadata": {"short_en": k},
            }
            for k in ("X", "Y")
        }
        synth_edges = [
            {"source_node_id": "X", "target_node_id": "Y", "relation_type": "SUPPLIES_TO", "dependency_weight": 1.0, "lead_time_days": 10, "is_single_source": 1},
            {"source_node_id": "Y", "target_node_id": "X", "relation_type": "SUPPLIES_TO", "dependency_weight": 1.0, "lead_time_days": 10, "is_single_source": 1},
        ]
        g = SupplyGraphCache(["X", "Y"], {"X": 0, "Y": 1}, synth_nodes, synth_edges)
        res = simulate_supply_shock("X", 50.0, max_depth=5, duration_days=180, graph=g, log_to_db=False)
        self.assertGreaterEqual(res["spectral_radius"], 1.0)
        self.assertFalse(res["is_ghosh_convergent"])
        self.assertIsNone(res["ghosh_linear_multiplier"])
        for aff in res["affected_nodes"]:
            self.assertLessEqual(aff["severity_pct"], 50.0)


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
            fetched_at_iso="2026-12-01T17:00:00Z",
            previous_record=snap_companies["COMP_TSMC"],
        )
        self.assertEqual(retained["annual_revenue_usd_bil"], snap_companies["COMP_TSMC"]["annual_revenue_usd_bil"])
        self.assertIn("Retained verified snapshot", retained["source_note"])

        # 未知節點缺少 R&D 且無年報策展或先前快照時必須拋出 ValueError，禁止捏造 5.0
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
            build_company_record(unknown_node, mock_raw, FALLBACK_FX_PER_USD, "2026-12-01T17:00:00Z")

    def test_init_db_reinitializes_cleanly_while_connection_open(self):
        """回歸測試：驗證當 atlas.db 遭其他讀取連線佔用無法 unlink 時，init_db.py 仍可安全重置重建而不拋出 FK 錯誤"""
        from init_db import init_database

        holder = get_db_connection(DB_PATH)
        try:
            self.assertEqual(holder.execute("SELECT count(*) FROM nodes").fetchone()[0], 99)
            init_database()
            self.assertEqual(holder.execute("SELECT count(*) FROM nodes").fetchone()[0], 99)
            self.assertEqual(holder.execute("SELECT count(*) FROM companies").fetchone()[0], 99)
            self.assertEqual(holder.execute("PRAGMA foreign_key_check;").fetchall(), [])
        finally:
            holder.close()


try:
    import fastapi  # noqa: F401
    HAS_FASTAPI = True
except ImportError:
    HAS_FASTAPI = False


@unittest.skipIf(not HAS_FASTAPI, "fastapi 未安裝於當前環境，略過 API 端點測試")
class TestFastAPIEndpoints(unittest.TestCase):
    def test_api_health_and_db_pragmas(self):
        from main import get_db, health_check

        res = health_check()
        self.assertEqual(res["status"], "healthy")

        conn = get_db()
        self.assertEqual(conn.execute("PRAGMA foreign_keys;").fetchone()[0], 1)
        self.assertEqual(str(conn.execute("PRAGMA journal_mode;").fetchone()[0]).lower(), "wal")
        conn.close()

    def test_api_layers_and_subsectors(self):
        from main import get_layers, get_subsectors

        res = get_layers()
        layers = res["data"]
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
        self.assertEqual(total_sub_nested, 32)
        self.assertEqual(total_node_nested, 99)

        sub_res = get_subsectors(layer_id=None)
        self.assertEqual(sub_res["summary"]["total_subsectors"], 32)
        self.assertEqual(len(sub_res["data"]), 32)
        self.assertGreater(sub_res["summary"]["highly_concentrated_count"], 15)

        l2_subs = get_subsectors(layer_id=2)["data"]
        self.assertEqual(len(l2_subs), 6)
        self.assertTrue(all(s["layer_id"] == 2 for s in l2_subs))

    def test_api_graph_single_source_of_truth_financials(self):
        from main import get_full_graph

        res = get_full_graph()
        nodes = res["nodes"]
        edges = res["edges"]
        summary = res["summary"]

        self.assertEqual(len(nodes), 99)
        self.assertEqual(summary["financials_coverage_count"], 99)
        self.assertEqual(summary["total_subsectors"], 32)
        self.assertGreaterEqual(len(edges), 280)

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
            self.assertIsNotNone(fp["rd_intensity_pct"])
            self.assertIsNotNone(fp["inventory_days"])
            self.assertIn(fp["data_source"], ("yfinance_live", "annual_report_curated"))

    def test_api_node_detail_and_404(self):
        from fastapi import HTTPException
        from main import get_node_detail

        res = get_node_detail("COMP_TSMC")["data"]
        self.assertEqual(res["node_id"], "COMP_TSMC")
        self.assertIsNotNone(res["financial_profile"])
        self.assertIsNotNone(res["subsector"])

        qnity = get_node_detail("COMP_DUPONT")["data"]
        self.assertEqual(qnity["financial_profile"]["ticker"], "Q")
        self.assertEqual(qnity["financial_profile"]["entity_scope"], "CONSOLIDATED")
        self.assertEqual(qnity["financial_profile"]["segment_revenue_ratio"], 1.0)

        with self.assertRaises(HTTPException) as ctx:
            get_node_detail("COMP_DOES_NOT_EXIST")
        self.assertEqual(ctx.exception.status_code, 404)

    def test_api_simulate_shock_with_duration_and_systemic_risk(self):
        from main import ShockRequest, get_systemic_risk_rankings, run_shock_simulation

        req_short = ShockRequest(node_id="COMP_TSMC", shock_pct=40.0, max_depth=5, duration_days=30)
        req_long = ShockRequest(node_id="COMP_TSMC", shock_pct=40.0, max_depth=5, duration_days=180)
        res_short = run_shock_simulation(req_short)["data"]
        res_long = run_shock_simulation(req_long)["data"]

        self.assertEqual(res_short["duration_days"], 30)
        self.assertEqual(res_long["duration_days"], 180)
        self.assertGreater(res_long["total_value_added_loss_bil"], res_short["total_value_added_loss_bil"])

        # 清理 API 測試產生的 2 筆模擬日誌
        conn = get_db_connection(DB_PATH)
        conn.execute("DELETE FROM shock_simulation_logs WHERE shock_trigger_node = 'COMP_TSMC' AND shock_magnitude_pct = 40.0")
        conn.commit()
        conn.close()

        rankings = get_systemic_risk_rankings(shock_pct=50.0, duration_days=90, max_depth=5)["data"]
        self.assertEqual(len(rankings), 99)
        self.assertIn("COMP_TSMC", [r["node_id"] for r in rankings[:3]])

    def test_api_version_consistency_and_negative_margin_loss_floor(self):
        """回歸測試：驗證 FastAPI OpenAPI 版本與健康檢查一致，且負毛利企業 (Wolfspeed) 衝擊損失不為負值"""
        from main import app, health_check

        self.assertEqual(app.version, health_check()["version"])
        self.assertEqual(app.version, "2.0.0")

        res = simulate_supply_shock("COMP_WOLFSPEED", 50.0, max_depth=5, duration_days=90, log_to_db=False)
        self.assertGreaterEqual(res["total_value_added_loss_bil"], 0.0)
        self.assertGreaterEqual(res["total_operating_profit_loss_bil"], 0.0)
        for item in res["affected_nodes"]:
            self.assertGreaterEqual(item["value_added_loss_bil"], 0.0)
            self.assertGreaterEqual(item["operating_profit_loss_bil"], 0.0)


if __name__ == "__main__":
    unittest.main()
