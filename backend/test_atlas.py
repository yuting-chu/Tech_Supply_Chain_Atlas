"""
Tech Supply Chain Atlas - 後端與資料庫單元驗證測試套件 (Database & API Unit Tests)
遵循真實性與可檢驗性 (Reproducibility) 核心原則
"""

import json
import sqlite3
import unittest
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent
DB_PATH = BASE_DIR / "atlas.db"
NODES_SEED = BASE_DIR.parent / "data" / "seed" / "sample_nodes.json"
EDGES_SEED = BASE_DIR.parent / "data" / "seed" / "sample_edges.json"

from app.core.simulation import simulate_supply_shock, calculate_systemic_risk_index


class TestDatabaseAndSeeds(unittest.TestCase):
    def setUp(self):
        self.conn = sqlite3.connect(DB_PATH)
        self.conn.row_factory = sqlite3.Row
        self.cursor = self.conn.cursor()

    def tearDown(self):
        self.conn.close()

    def test_database_record_counts(self):
        """驗證資料庫節點、邊與公司記錄數"""
        self.cursor.execute("SELECT count(*) FROM layers")
        layers_count = self.cursor.fetchone()[0]
        self.assertEqual(layers_count, 8, "應有 8 大層級")

        self.cursor.execute("SELECT count(*) FROM nodes")
        nodes_count = self.cursor.fetchone()[0]
        self.assertGreaterEqual(nodes_count, 70, "節點數應至少 70 檔")

        self.cursor.execute("SELECT count(*) FROM companies")
        companies_count = self.cursor.fetchone()[0]
        self.assertGreaterEqual(companies_count, 60, "公司記錄數應至少 60 家")

        self.cursor.execute("SELECT count(*) FROM edges")
        edges_count = self.cursor.fetchone()[0]
        self.assertEqual(edges_count, 64, "依賴邊數量應精確對齊種子 64 條")

    def test_all_nodes_have_bilingual_names(self):
        """驗證所有節點均具備繁體中文與英文雙語名稱"""
        self.cursor.execute("SELECT node_id, name_zh, name_en, metadata FROM nodes")
        rows = self.cursor.fetchall()
        for r in rows:
            nid = r["node_id"]
            zh = r["name_zh"]
            en = r["name_en"]
            self.assertTrue(bool(zh and zh.strip()), f"節點 {nid} 缺少中文名 name_zh")
            self.assertTrue(bool(en and en.strip()), f"節點 {nid} 缺少英文名 name_en")

            # 驗證 metadata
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
            hiring = meta.get("hiring_majors", [])
            for m in hiring:
                expanded_majors_found.add(m)
            self.assertIn("career_paths", meta, f"節點 {n['node_id']} 缺少 career_paths")
            self.assertGreaterEqual(len(meta["career_paths"]), 1, f"節點 {n['node_id']} career_paths 不能為空")

        # 確保商管/經濟/外文/法律均出現在企業聘僱中
        self.assertIn("ECONOMICS_FINANCE", expanded_majors_found, "應包含經濟財金科系")
        self.assertIn("BUSINESS_MGMT", expanded_majors_found, "應包含企管運籌科系")
        self.assertIn("LIBERAL_ARTS_COMMS", expanded_majors_found, "應包含人文外語科系")
        self.assertIn("LAW_TRADE_COMPLIANCE", expanded_majors_found, "應包含法律智財科系")


class TestSimulationEngine(unittest.TestCase):
    def test_tsmc_shock_simulation_bilingual(self):
        """驗證衝擊模擬回傳資料均包含中英文名稱"""
        res = simulate_supply_shock("COMP_TSMC", 40.0, max_depth=4)
        self.assertGreater(res["affected_count"], 1)
        self.assertIn("trigger_node", res)

        trigger = res["trigger_node"]
        self.assertTrue(bool(trigger["name_zh"]), "衝擊源應有 name_zh")
        self.assertTrue(bool(trigger["name_en"]), "衝擊源應有 name_en")

        for aff in res["affected_nodes"]:
            self.assertTrue(bool(aff["name_zh"]), f"受衝擊節點 {aff['node_id']} 缺少 name_zh")
            self.assertTrue(bool(aff.get("name_en")), f"受衝擊節點 {aff['node_id']} 缺少 name_en")
            self.assertTrue(bool(aff.get("short_en")), f"受衝擊節點 {aff['node_id']} 缺少 short_en")

    def test_systemic_risk_index_bilingual(self):
        """驗證系統性風險指數包含雙語名稱"""
        rankings = calculate_systemic_risk_index()
        self.assertGreaterEqual(len(rankings), 10)
        first = rankings[0]
        self.assertIn("name_zh", first)
        self.assertIn("name_en", first)
        self.assertTrue(bool(first["name_zh"]))
        self.assertTrue(bool(first["name_en"]))


try:
    import fastapi
    HAS_FASTAPI = True
except ImportError:
    HAS_FASTAPI = False


@unittest.skipIf(not HAS_FASTAPI, "fastapi 未安裝於當前環境，略過 API 端點測試")
class TestFastAPIEndpoints(unittest.TestCase):
    def test_api_health(self):
        from main import health_check
        res = health_check()
        self.assertEqual(res["status"], "healthy")

    def test_api_layers(self):
        from main import get_layers
        res = get_layers()
        layers = res["data"]
        self.assertEqual(len(layers), 8)
        for layer in layers:
            self.assertTrue(bool(layer["name_zh"]))
            self.assertTrue(bool(layer["name_en"]))

    def test_api_graph_bilingual_and_complete(self):
        from main import get_full_graph
        res = get_full_graph()
        nodes = res["nodes"]
        edges = res["edges"]
        self.assertEqual(len(nodes), 70)
        self.assertEqual(len(edges), 64)

        for n in nodes:
            self.assertTrue(bool(n["name_zh"]))
            self.assertTrue(bool(n["name_en"]))
            meta = n.get("metadata", {})
            self.assertIn("short_en", meta)
            self.assertIn("hiring_majors", meta)
            self.assertIn("career_paths", meta)

    def test_api_simulate_shock(self):
        from main import run_shock_simulation, ShockRequest
        req = ShockRequest(node_id="COMP_TSMC", shock_pct=35.0, max_depth=3)
        res = run_shock_simulation(req)["data"]
        self.assertGreater(res["affected_count"], 1)
        self.assertTrue(bool(res["trigger_node"]["name_zh"]))
        self.assertTrue(bool(res["trigger_node"]["name_en"]))


if __name__ == "__main__":
    unittest.main()
