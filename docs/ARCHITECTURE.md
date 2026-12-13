# Tech Supply Chain Atlas 系統架構設計文件

## 1. 系統總覽與設計原則

**Tech Supply Chain Atlas** 是一套以**單一真相財報庫 (Single Source of Truth)** 與 **共單調 Ghosh 計量衝擊引擎**為核心的全球半導體與科技硬體供應鏈互動分析平台，服務三類核心使用者：

- **初學者**：透過 8 站互動式故事導覽 (`BeginnerTour`) 與可切換之物理供給拓撲視角，理解晶片從矽砂、EUV 光罩基板、ABF 膜到 AI 資料中心機櫃的完整鏈路。
- **求職者**：橫跨 4 大理工科系與 4 大經濟/商管/外語/法律學門的招募對照 (`CareerBar`)、層級職缺天梯與企業專屬職務方向。
- **投資人與研究員**：透過 HHI 市場集中度、**估值與景氣雷達 (`ValuationRadarDrawer`)**（預設 Pure-Play 獨立上市主體四象限散佈圖、52 週位階、景氣高點低 P/E 陷阱警示與離群/私有觀察區）、3Y–4Y 年度財報趨勢圖、分離式地緣政治濾鏡（實體清單 / 出口管制 / CHIPS 法案受惠）、373 條邊質化產業註記、35 筆真實出口管制法規引用、四頁籤模擬工作室 (`ShockModal`：單點斷鏈 / 地緣多點切邊 / 反向需求長鞭並列 / 情境 A/B 對照與歷史紀錄重播)、投資組合間接曝險 X 光掃描 (`PortfolioXRayDrawer`)、URL 深層分享連結、CSV/JSON 報表匯出，以及全網系統性風險榜 (`SystemicRiskDrawer`) 進行量化研究。

---

## 2. 系統分層架構

```
+-----------------------------------------------------------------------------+
|            前端互動層 (Frontend - React 18 + TypeScript + Vite 5)           |
|  - React Flow v12 (@xyflow/react) 動態分層拓撲畫布 (AtlasGraph)              |
|    * 雙向 Sugiyama 重心法 (3 趟 L→R / R→L 跨欄掃描, graphLayout.ts)          |
|    * 產業分類序 (L1→L8) ↔ 物理供給拓撲序 (L1→L2→L3→L5→L4→L6→L7→L8) 切換     |
|    * 4 向分流 Handle + 同欄繞弧 AtlasFlowEdge + O(deg) 零重建 HoverStore    |
|  - 可收合 8 層 / 48 MECE 次產業手風琴側邊欄 (LayerNav: w-80 ↔ w-12 窄條)     |
|  - 節點深度洞察抽屜 (DetailPanel: 市場估值/52W 量條 + 3Y-4Y 趨勢圖 + 邊註記)  |
|  - React.lazy 延遲載入：ShockModal + SystemicRiskDrawer + PortfolioXRay +    |
|    ValuationRadarDrawer (Vite manualChunks 拆分 vendor，零 >500kB 警告)      |
|  - 純函式核心：urlState / scenarioDiff / valuationRadar / exportReport       |
|  - 全域 Ctrl+K 鍵盤搜尋列 + 投資人/求職/初學者零衝突模式控制 (App.tsx)       |
+-----------------------------------------------------------------------------+
                                      |
              HTTP REST / JSON + ETag / If-None-Match (304)
                                      v
+-----------------------------------------------------------------------------+
|            後端分析引擎 (Backend - FastAPI + Uvicorn + Python 3.11)          |
|  - main.py: REST API 路由、CORS 白名單 (ALLOWED_ORIGINS)、500 異常遮罩、     |
|             執行緒安全 LRU 回應快取 (兩層主檔指紋，排除稽核日誌) 與 ETag     |
|  - app/core/simulation.py: 稀疏傳導矩陣 (scipy.sparse / numpy)、             |
|             O(V+E) Kahn DAG Ghosh 乘數預計算、活躍波前修剪之雙緩衝 Pareto    |
|             共單調傳導引擎、5 通道 DIO 耗盡與 Own/Spillover VAaR/OPaR        |
|  - scripts/fetch_financials.py: yfinance 4Q GAAP TTM + 3Y-4Y + 公開市場估值  |
|             + --strict-gate 異常閘門與 --summary-markdown PR 差異報告 ETL    |
|  - init_db.py: 離線確定性資料庫重建器 (讀取 PG 相容 schema.sql 轉匯 SQLite)  |
+-----------------------------------------------------------------------------+
                                      |
          Python stdlib sqlite3 (PRAGMA foreign_keys=ON, journal_mode=WAL)
                                      v
+-----------------------------------------------------------------------------+
|          資料持久層 (backend/atlas.db — PostgreSQL 相容 DDL 結構)            |
|  - layers (8) / subsectors (48): 8 大正交層級與 MECE 次產業 HHI / 動態營益率 |
|  - companies (101): 4Q GAAP TTM、12 項估值與景氣防呆欄位、部門覆寫與地緣標籤 |
|  - company_financial_history (393): 3Y-4Y 年度歷史財報面板                   |
|  - nodes (101): 圖譜實體節點 (1-to-1 外鍵連結至 companies 與 subsectors)     |
|  - edges (373): 正規化有向依賴邊 (5 大 flow_channel、曝險守恆、質化註記)     |
|  - geopolitical_restrictions (35) / shock_simulation_logs: 法規與模擬日誌    |
+-----------------------------------------------------------------------------+
```

---

## 3. 實際程式碼目錄結構

```text
Tech_Supply_Chain_Atlas/
├── .github/workflows/
│   ├── ci.yml                         # GitHub Actions CI (Python 3.11 後端 + Node 20 前端)
│   └── refresh-financials.yml         # 每週一 PR 模式自動更新財報與估值快照 (嚴格閘門+測試)
├── run_dev.bat / run_dev.ps1          # Windows 一鍵本地雙服務啟動腳本 (backend/.venv + Vite)
├── update_financials.bat              # Windows 一鍵本地更新即時財報/估值並重建 atlas.db
├── data/
│   ├── taxonomy/
│   │   └── 8_layers_definition.json   # 8 大層級與 48 個 MECE 次產業定義與卡脖子瓶頸
│   └── seed/
│       ├── sample_nodes.json          # 101 家企業節點 (雙語名稱、替代彈性、市佔、招募科系)
│       ├── sample_edges.json          # 373 條正規化有向邊 (flow_channel、權重、交期、質化註記)
│       ├── geopolitical_restrictions.json # 35 筆美荷日真實出口管制法規引用 (US BIS / NL / JP METI)
│       └── financials_snapshot.json   # 101 家 4Q GAAP TTM + 393 筆多年期歷史面板確定性快照
├── backend/
│   ├── main.py                        # FastAPI 應用程式入口、快取/ETag、CORS 與 REST 端點
│   ├── init_db.py                     # 離線確定性 SQLite 建庫與外鍵/守恆自我驗證腳本
│   ├── test_atlas.py                  # 後端單元、計量回歸與 ASGI TestClient 暫存庫隔離測試
│   ├── requirements.txt               # 精簡後端依賴清單 (fastapi, scipy, numpy, yfinance, httpx 等)
│   ├── migrations/schema.sql          # PostgreSQL / SQLite 相容 DDL 結構定義
│   ├── app/core/simulation.py         # 共單調 Ghosh 衝擊模擬與系統性風險排行引擎
│   └── scripts/fetch_financials.py    # 自動化 yfinance 4Q GAAP TTM 與 3Y-4Y 面板擷取 ETL
├── frontend/
│   ├── package.json / vite.config.ts  # Vite 5 + React 18 + Tailwind + Vitest 2 設定
│   └── src/
│       ├── App.tsx                    # 全域狀態、Ctrl+K 搜尋、模式防衝突與 React.lazy 掛載
│       ├── types/atlas.ts             # TypeScript API/領域強型別契約
│       ├── utils/
│       │   ├── formatters.ts          # 雙語名稱解析與 DOJ/FTC HHI 視覺分級
│       │   ├── graphLayout.ts         # 雙向 Sugiyama 重心法與分類序/拓撲序排版引擎
│       │   ├── simulationOverlay.ts   # 畫布熱圖覆蓋層與頂部狀態條建構器
│       │   ├── scenarioDiff.ts        # 情境 A vs. B 差異分解與歷史快照正規化器
│       │   ├── urlState.ts            # URL 深層連結序列化/解析與剪貼簿安全複製
│       │   ├── valuationRadar.ts      # 估值雷達 Pure-Play 篩選、離群分流與樣本中位數四象限
│       │   └── exportReport.ts        # UTF-8 BOM + 公式注入防護 CSV 與 JSON 匯出器
│       ├── data/
│       │   ├── investorData.ts        # SSOT 財務解析器與分離式投資人濾鏡邏輯
│       │   ├── careerData.ts          # 8 跨領域學門與 8 層級求職天梯資料
│       │   └── beginnerSteps.ts       # 8 站初學者導覽劇本與代表瓶頸節點
│       ├── components/
│       │   ├── GraphView/AtlasGraph.tsx
│       │   ├── LayerNav/LayerNav.tsx
│       │   ├── DetailPanel/DetailPanel.tsx
│       │   ├── ShockModal/ShockModal.tsx
│       │   ├── PortfolioXRayDrawer/PortfolioXRayDrawer.tsx
│       │   ├── ValuationRadarDrawer/ValuationRadarDrawer.tsx
│       │   ├── SystemicRiskDrawer/SystemicRiskDrawer.tsx
│       │   ├── InvestorNav/InvestorBar.tsx
│       │   ├── CareerNav/CareerBar.tsx
│       │   └── BeginnerTour/BeginnerTour.tsx
│       └── __tests__/                 # Vitest 前端純函式、種子節點一致性與排版單元測試
└── docs/
    ├── ARCHITECTURE.md
    └── ECONOMETRIC_FRAMEWORK.md
```

---

## 4. 核心 REST API 端點規格

| Method & Path | 快取 / ETag | 說明 |
| :--- | :---: | :--- |
| `GET /api/v1/health` | 無 | 主動探測 SQLite (`SELECT 1` + 即時節點/邊計數)，資料庫異常回傳 `503` |
| `GET /api/v1/layers` | 記憶體快取 + `ETag` (`304`) | 8 大層級與巢狀 48 次產業（安全處理 `subsector_id IS NULL`） |
| `GET /api/v1/subsectors?layer_id=1..8` | 記憶體快取 + `ETag` (`304`) | MECE 次產業 HHI、動態同業平均營益率與瓶頸清單（PG 相容 `GROUP BY s.subsector_id, l.layer_id`） |
| `GET /api/v1/graph` | 記憶體快取 + `ETag` (`304`) | 全圖 101 節點（含 SSOT 財務畫像）+ 373 依賴邊（含 `flow_channel` 與 `qualitative_notes`） |
| `GET /api/v1/nodes/{node_id}` | `Cache-Control` | 單一節點完整資料 + `company_financial_history` 3Y–4Y 歷史面板（不存在回傳 `404`） |
| `GET /api/v1/restrictions` | 記憶體快取 + `ETag` (`304`) | 可溯源真實出口管制法規清單（支援 `node_id` / `regulating_country` / `target_country` 篩選） |
| `GET /api/v1/simulate/presets` | 記憶體快取 + `ETag` (`304`) | 4 大地緣反事實 / 多點切邊 + 2 大反向需求砍單內建劇本（動態綁定資料庫實體節點與邊） |
| `POST /api/v1/simulate/shock` | 無（寫入稽核日誌） | 單點斷鏈衝擊模擬（支援 `shock_pct`, `duration_days`, `max_depth`, `margin_basis`） |
| `POST /api/v1/simulate/multi-shock` | 無（寫入稽核日誌） | 多點同時斷鏈與雙邊出口管制切邊模擬（回傳買方 VAaR、`exporter_losses` 與 `applied_restrictions`） |
| `POST /api/v1/simulate/demand-shock` | 無（寫入稽核日誌） | 反向 Leontief 需求砍單與長鞭並列模擬（同步輸出 `linear_*` 與 `bullwhip_*` 指標與外部性警示） |
| `GET /api/v1/simulate/systemic-risk` | 記憶體快取 + `ETag` (`304`) | 101 家企業全網系統性外溢 VAaR 排行榜（支援 `shock_pct`, `duration_days`, `max_depth`, `margin_basis`） |
| `GET /api/v1/portfolio/presets` | 記憶體快取 + `ETag` (`304`) | 3 組內建代表性科技投資組合範本（`us_ai_big3` / `phlx_semi_proxy` / `taiwan_semi_core`） |
| `POST /api/v1/portfolio/xray` | 無 | 投資組合間接單一瓶頸曝險 X 光掃描（權重自動正規化、HHI、隱藏間接瓶頸與 11 國帳面/穿透對比） |
| `GET /api/v1/simulate/history` | 無 | 查詢持久化模擬歷史紀錄清單（最新優先，支援 `limit` `[1, 100]`、`scenario_type` 與 `margin_basis` 篩選） |
| `GET /api/v1/simulate/history/{simulation_id}` | 無 | 取得單筆完整結構化模擬快照（供畫布重播與情境 A/B 對照，不存在回傳 `404`） |
| `DELETE /api/v1/simulate/history/{simulation_id}` | 無 | 刪除指定模擬歷史紀錄（成功回傳 `200`，不存在回傳 `404`） |
| `GET /api/v1/valuation/radar` | 記憶體快取 + `ETag` (`304`) | 全 101 家企業估值倍數、52 週位階、景氣高點警示與 90d TTM 外溢 VAaR（支援 `pure_play_only`、`layer_id`、`subsector_code` 篩選） |

---

## 5. 效能、安全與測試隔離設計

1. **後端計算與快取最佳化**：`build_transmission_context` 單次預計算稀疏矩陣 $T$、Ghosh 乘數向量與同次產業競爭群組；`simulate_supply_shock` 採活躍波前修剪；所有讀取密集型端點透過兩層主檔指紋（快路徑零查詢 `DB+WAL stat`，異動時重算不含 `shock_simulation_logs` 之主檔雜湊，避免單次斷鏈模擬擊穿快取）執行執行緒安全 LRU 快取並支援 HTTP `If-None-Match` → `304 Not Modified`。
2. **前端零重建懸停、延遲載入與分塊最佳化**：滑鼠懸停採 `GraphHoverStore` + `useSyncExternalStore` 與 CSS 容器屬性控制，僅更新懸停節點與直接鄰居/關聯邊；`ShockModal`、`SystemicRiskDrawer`、`PortfolioXRayDrawer` 與 `ValuationRadarDrawer` 採 `React.lazy` 獨立分塊載入，並於 `vite.config.ts` 以 `manualChunks` 拆分 `@xyflow`、`lucide-react` 與 `react` 第三方相依，確保所有正式建置分塊低於 500 kB。
3. **安全防護**：CORS 遵循 `ALLOWED_ORIGINS` 白名單（允許 `GET, POST, DELETE, OPTIONS`，絕不對 `*` 開啟 `allow_credentials=True`）；所有 HTTP 500 異常均於伺服器端以 `logger.exception` 記錄並對外遮罩內部堆疊；CSV 報表匯出強制前置 UTF-8 BOM 並實作 OWASP 公式注入中和（防護文字欄位前導 `=`, `+`, `-`, `@`, `\t`, `\r` 同時保留純負數數值欄位）。
4. **測試資料庫嚴格隔離**：`backend/test_atlas.py` 透過 `fastapi.testclient.TestClient` 與 `tempfile` 暫存庫副本執行全套 ASGI HTTP 與重建測試，絕不改寫或污染線上 `backend/atlas.db`。
