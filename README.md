# 全球科技硬體與半導體供應鏈全景圖譜 (Tech Supply Chain Atlas)

針對初學者、科技求職者與二級市場投資人設計的 **8 大層級、48 個 MECE 次產業、101 家核心企業、373 條正規化物理供給依賴邊、35 筆可溯源真實出口管制法規** 全球半導體與科技硬體全景互動圖譜與計量衝擊分析系統。

---

## 🎯 核心功能與架構亮點

### 1. 正交 MECE 8 大層級與單一真相財報庫 (SSOT)
- **8 大層級 × 48 個 MECE 次產業 × 101 家企業節點**（完整收錄台積電、ASML、蔡司、TRUMPF、豪雅 Hoya、味之素 Ajinomoto、愛德萬測試 Advantest、Qnity Electronics 分拆後純電子材料口徑、三星晶圓代工/記憶體雙部門與中國去美化對照組），所有次產業均嚴格滿足 $\sum s_k \le 100\%$ 市佔守恆與單一供應商營收曝險加總 $\le 100\%$ 會計守恆。
  - **L1**: 上游基礎材料與特種化學品（矽晶圓、EUV 光罩基板、ABF 增層膜、光阻劑、電子特氣與研磨液）
  - **L2**: 製造設備、光學次系統與量測（EUV/DUV、蔡司光學、TRUMPF 雷射、蝕刻沉積、量測與 ATE 測試機）
  - **L3**: 電子設計自動化 (EDA) 與矽智財 (IP)（Synopsys、Cadence、Siemens EDA、ARM、力旺）
  - **L4**: 晶片設計 (IC Design / Fabless)（NVIDIA、AMD、Qualcomm、Broadcom、MediaTek、Apple Silicon）
  - **L5**: 晶圓代工與製造 (Foundry & IDM)（TSMC、Samsung Foundry、Intel、UMC、SMIC、GlobalFoundries）
  - **L6**: 封裝與測試 (OSAT & Advanced Packaging)（日月光、Amkor、京元電、長電、ABF 載板四巨頭）
  - **L7**: 關鍵零組件、記憶體與散熱電源次系統（SK Hynix、Samsung Memory、Micron、台達電、奇鋐、川湖）
  - **L8**: 系統整合、EMS 代工與終端雲端客戶（鴻海、廣達、緯創、Microsoft Azure、AWS、Google、Meta、Apple）
- **自動化 4Q GAAP TTM + 3Y–4Y 年度面板 + 即時公開市場估值與景氣防呆**：93 家上市企業採 `yfinance` 4Q GAAP TTM（其中 91 家季報 4Q 對齊 + 2 家年報 GAAP）並同步擷取真實股價、52 週股價位階 (`price_52w_position_pct`)、`Forward P/E`、`Trailing P/E`、`EV/EBITDA`、`EV/Sales` 與 `Beta`（8 家非公開/已下市主體採年報策展基準，估值倍數嚴格維持 `NULL` 絕不捏造），內建 393 筆 3Y–4Y 年度歷史財報面板 (`company_financial_history`)、跨景氣均值 (`through_the_cycle`) 利潤率，以及 **景氣高點低 P/E 陷阱偵測 (`cyclical_peak_trap`)**。
- **嚴格範疇隔離 (`entity_scope`) 與股權估值口徑 (`valuation_scope`)**：區分 81 家 `CONSOLIDATED`、17 家多角化集團 `BUSINESS_UNIT`（含年報佐證之部門營收佔比與部門利潤率覆寫）與 3 個 `INTERNAL_DIVISION`（Apple Silicon、海思、Alphawave 權重為 0%，杜絕母子公司重複計算）；在公開市場估值層嚴格區分 `STANDALONE_EQUITY`（76 家純獨立上市主體）、`PARENT_EQUITY`（17 家多角化事業部母公司股權估值）與 `PRIVATE_NO_QUOTE`（8 家私有/下市無公開報價主體）。

### 2. 共單調 Ghosh、雙邊切邊與反向 Leontief 長鞭計量引擎 (`backend/app/core/simulation.py`)
- **Ghosh 供給驅動矩陣診斷**：預建構 `scipy.sparse` 傳導矩陣 $T$，O(V+E) Kahn 拓撲檢定與逆拓撲 DP 單次求解全網 Ghosh 線性與欄正規化乘數，輸出譜半徑 $\rho(T)$、$\|T\|_1$ 與 $\|T\|_\infty$。
- **5 大物理/會計傳導通道**：將 373 條有向邊分類為 `COMPONENT_BOM` (151)、`CAPEX_EQUIPMENT` (88)、`CONSUMABLE_OPEX` (55)、`RND_IP_LICENSE` (40) 與 `CAPEX_INFRA` (39)，徹底消除長交期符號反轉、零存貨雲端商瞬時停擺膨脹與人為剛性下限。
- **雙緩衝 Pareto 共單調波前 + 同次產業 CES 替代**：嚴格遵守 `max_depth` 階數截斷，跨次產業採 Fréchet-Hoeffding 單源共單調瓶頸 $\max_g$，同 MECE 次產業競爭供應商採份額加權 CES 替代，輸出真實傳導因果邊 `active_propagation_edge_ids` 與主導瓶頸路徑 `path`。
- **地緣反事實 / 多點共震與雙邊切邊 (`POST /api/v1/simulate/multi-shock`)**：支援同 MECE 次產業多供應商加總衝擊（捕捉備援同時喪失）、`common_factor` ($\max_g$) 與 `independent` ($1-\prod_g$) 跨次產業切換、以及雙邊出口管制切邊（切斷 `u → v` 絕不減損供應商對非受限客戶之產能，同步輸出買方斷料 VAaR 與出口商直接損失 `exporter_losses`）；內建台海危機（24 家）、日本 L1 材料與載板禁運（9 家）、美荷日對中 BIS 聯合切邊（18 條邊）與韓系記憶體雙巨頭 4 大預設劇本。
- **反向 Leontief 需求砍單與長鞭並列模擬 (`POST /api/v1/simulate/demand-shock`)**：沿反向邊以守恆營收佔比 $r_{uv}$ ($\sum_v r_{uv} \le 1$) 同步計算**純線性 Leontief 拉動** ($0 \le q_{\text{lin}} \le \max d_0$) 與**長鞭效應**（Lee et al. 1997 去庫存乘數 + 含 25% 既裝維運下限之 Clark CapEx 加速因子），內建四大雲端巨頭 AI CapEx 下修 (-25%) 與蘋果砍單 (-20%) 兩大劇本，並附產能轉單外部性警示。
- **Own vs. Spillover VAaR / OPaR / Revenue at Risk**：拆解衝擊源自身損失與下游外溢損失，支援 **TTM (最新四季)** 與 **Through-the-Cycle (3Y–4Y 跨景氣均值)** 雙口徑即時切換。
- **投資組合間接曝險 X 光掃描 (`POST /api/v1/portfolio/xray` & `GET /api/v1/portfolio/presets`)**：完全複用共單調 Ghosh 引擎與預載稀疏傳導上下文，自動正規化持股權重（計算投組 HHI）並遍歷全網 101 個候選瓶頸與 11 國共同因子衝擊，嚴格區分「未直接持有之隱藏間接瓶頸 (`hidden_chokepoints`)」與「帳面國別權重 (Surface) vs. 計量穿透國別風險 (Look-Through)」，內建美股 AI 核心三巨頭、費城半導體精選與台灣半導體供應鏈核心 3 組範本。
- **持久化模擬歷史稽核與重播 API (`GET / DELETE /api/v1/simulate/history`)**：所有單點、多點、切邊與反向需求模擬自動將結構化 `result_breakdown`（含 `request_params`、總計指標與逐節點明細）寫入 `shock_simulation_logs`，支援最新優先查詢、類型/口徑篩選、一鍵畫布重播與歷史清理。

### 3. React Flow v12 互動全景畫布與多視角分析工具
- **雙向 Sugiyama 重心自動排版 + 拓撲序切換**：執行 3 趟雙向（L→R + R→L）跨欄重心掃描，支援一鍵切換 **產業分類序 (`L1→L8`)** 與 **物理供給拓撲序 (`L1→L2→L3→L5→L4→L6→L7→L8`)**，使台積電→IC 設計商之實體晶圓流向順向右行。
- **四向分流連接點 + O(deg) 零重建懸停高亮**：同欄位邊採用 `AtlasFlowEdge` 右側繞弧，滑鼠懸停採獨立 `GraphHoverStore` + `useSyncExternalStore` 與 CSS 容器屬性控制，不觸發全圖節點/邊陣列重建。
- **四大視角與深度洞察**：
  - **初學者導覽**：8 站互動式故事導覽（涵蓋 Hoya、Ajinomoto、Advantest、Samsung Memory 等關鍵瓶頸），自動播放於終點站自然停止。
  - **求職導航**：跨理工與經濟/商管/外語/法律 8 大學門之企業招募對照與職缺技能樹。
  - **投資人透視**：精準分離 **毛利 ≥ 50%**、**單一客戶 ≥ 20%**、**實體清單 (Entity List)**、**出口管制 (Export Controlled)** 與 **CHIPS 法案受惠**五大獨立濾鏡，顯示最新 `估值基準日` 並一鍵直達 **估值雷達** 與 **投組 X 光**。
  - **估值與景氣雷達 (`ValuationRadarDrawer` + `GET /api/v1/valuation/radar`)**：延遲載入之純 SVG 互動式四象限散佈圖，**預設僅繪製 Pure-Play 獨立上市主體 (`STANDALONE_EQUITY`)**，可顯式勾選納入 `BUSINESS_UNIT (母公司估值)` 對照；支援 X 軸（`Forward P/E` / `EV/EBITDA` / `EV/Sales` / `52 週位階 %`）、Y 軸（`OM%` / `TTC OM%` / `GM%` / `系統性外溢 VAaR` / `R&D%`）、氣泡大小、色彩編碼、層級與 MECE 次產業同業篩選；動態繪製樣本中位數十字線與四象限統計，琥珀雙環高亮 `cyclical_peak_trap` 企業，獨立「未繪製企業觀察區」透明揭露離群倍數、虧損負值與私有主體，並支援一鍵匯出安全 UTF-8 BOM CSV / JSON。
  - **節點深度洞察面板 (`DetailPanel`)**：整合 **市場估值與 52 週股價位階卡片**（含視覺化 52W 區間量條、`Parent Equity` / `私有無報價` 顯式提示與 `景氣高點低 P/E 陷阱` 警告卡）、3Y–4Y 年度財報 SVG 折線柱狀趨勢圖與明細表、次產業 HHI 與同業營益率溢價、`IDM` 徽章、資料新鮮度時間戳、真實出口管制法規引用 (`GET /api/v1/restrictions`)，以及完整解鎖 373 條邊之 `qualitative_notes` 與 `flow_channel` 標籤。
  - **四頁籤計量模擬工作室 (`ShockModal`)、情境 A/B 對照與投組 X 光 (`PortfolioXRayDrawer`)**：整合「單點供給斷鏈」、「地緣反事實 / 多點切邊」（紫虛線切邊與出口商營收受損表）、「反向需求砍單 · Leontief 長鞭」（冷靛紫逆向波與線性 vs 長鞭並列對照表），以及第 4 頁籤「**情境 A/B 對照與紀錄**」（一鍵釘選任意兩組模擬計算 $\Delta \text{VAaR} / \Delta \text{OPaR}$ 與逐企業聯集差異表，並載入或重播歷史模擬紀錄）；另提供延遲載入之 **投組 X 光抽屜**、**URL 深層分享連結**（如 `?mode=shock&node=COMP_TSMC&shock=50&days=90&basis=ttc` 與 `?mode=preset&preset=us_nl_jp_china_bis_cutoff`）及 **Excel 繁體中文安全 UTF-8 BOM CSV（含公式注入防護）/ JSON 報表匯出**。

---

## 🚀 快速開始

### Windows 一鍵啟動 (推薦)
直接雙擊專案根目錄的 **[`run_dev.bat`](run_dev.bat)**，或在 PowerShell 執行：
```powershell
.\run_dev.ps1
```
腳本會自動使用 `backend\.venv\Scripts\python.exe` 啟動 FastAPI 後端 (`http://127.0.0.1:8000`) 並同步啟動 Vite 前端 (`http://localhost:3000`)。

### 手動啟動後端 (FastAPI + SQLite WAL)
```bash
cd backend
python -m venv .venv
# Windows PowerShell:
.\.venv\Scripts\Activate.ps1
# macOS / Linux:
# source .venv/bin/activate

pip install -r requirements.txt

# 離線確定性匯入 SQLite 資料庫 (讀取 data/seed/financials_snapshot.json)
python init_db.py

# 啟動 API 伺服器 (Swagger 文件位於 http://127.0.0.1:8000/docs)
python main.py
```
> **環境變數與即時資料更新**：可設定 `ALLOWED_ORIGINS`（逗號分隔清單）覆寫預設本地 CORS 白名單（預設允許 `localhost` / `127.0.0.1` 之 `3000`, `4173`, `5173` 埠）。Windows 使用者可直接雙擊根目錄 **[`update_financials.bat`](update_financials.bat)** 一鍵抓取最新季報/市場估值並重建 `backend/atlas.db`，或於命令列執行 `python backend/scripts/fetch_financials.py --strict-gate --summary-markdown refresh_summary.md`。

### 手動啟動前端 (React 18 + Vite 5 + React Flow v12)
```bash
cd frontend
npm install
npm run dev
```
前端開發伺服器運行於 `http://localhost:3000`，並透過 Vite Proxy 將 `/api/*` 轉發至 `http://127.0.0.1:8000`。

---

## 🧪 驗證測試與 CI

### 後端單元、計量與 ASGI HTTP 測試（全暫存庫隔離，不污染 `backend/atlas.db`）
```bash
cd backend
python -m unittest test_atlas.py -v
```

### 前端單元測試 (Vitest) 與生產建置
```bash
cd frontend
npm run test
npm run build
```

本專案配置兩組 GitHub Actions 自動化工作流：
- **[`.github/workflows/ci.yml`](.github/workflows/ci.yml)**：於每次 Push 與 Pull Request 自動執行 Python 3.11 後端資料庫初始化與全套測試，以及 Node 20 前端 Vitest 測試與 `tsc && vite build`（透過 Vite `manualChunks` 拆分 `@xyflow`、`lucide-react` 與 `react` 達成零 `>500 kB` 分塊警告）。
- **[`.github/workflows/refresh-financials.yml`](.github/workflows/refresh-financials.yml)**（**PR 模式每週自動更新**）：每週一 01:00 UTC（台北時間 09:00）或手動 `workflow_dispatch` 觸發，執行 `fetch_financials.py --strict-gate --summary-markdown`（強制即時上市抓取成功率 ≥ 85/93 與全套異常閘門驗證）→ `init_db.py` → 全套 `test_atlas.py` 通過後，僅於快照變動時推送至 `chore/weekly-financials-refresh` 分支並自動建立/更新附帶 Markdown 差異摘要的 Pull Request（絕不直接 push 至 `main`）。

---

## 📚 專案文件目錄
- [系統架構與實作設計 (`docs/ARCHITECTURE.md`)](docs/ARCHITECTURE.md)
- [計量經濟與共單調 Ghosh 衝擊傳導模型規範 (`docs/ECONOMETRIC_FRAMEWORK.md`)](docs/ECONOMETRIC_FRAMEWORK.md)
- [8 大層級與 48 MECE 次產業定義規範 (`data/taxonomy/8_layers_definition.json`)](data/taxonomy/8_layers_definition.json)
- [資料庫 DDL 結構定義 (`backend/migrations/schema.sql`)](backend/migrations/schema.sql)
