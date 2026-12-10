# 全球科技硬體與半導體供應鏈全景圖譜 (Tech Supply Chain Atlas)

針對初學者、科技求職者與二級市場投資人設計的 **8 大層級、48 個 MECE 次產業、101 家核心企業、359 條正規化物理供給依賴邊** 全球半導體與科技硬體全景互動圖譜與計量衝擊分析系統。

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
- **自動化 4Q GAAP TTM + 3Y–4Y 年度面板**：93 家上市企業採 `yfinance` 4Q GAAP TTM（其中 91 家季報 4Q 對齊 + 2 家年報 GAAP）+ 8 家非公開/已下市主體採年報策展基準，並內建 393 筆 3Y–4Y 年度歷史財報面板 (`company_financial_history`) 與跨景氣均值 (`through_the_cycle`) 利潤率。
- **嚴格範疇隔離 (`entity_scope`)**：區分 81 家 `CONSOLIDATED`、17 家多角化集團 `BUSINESS_UNIT`（含年報佐證之部門營收佔比與部門利潤率覆寫）與 3 個 `INTERNAL_DIVISION`（Apple Silicon、海思、Alphawave 權重為 0%，杜絕母子公司重複計算）。

### 2. 共單調 Ghosh 計量斷鏈衝擊引擎 (`backend/app/core/simulation.py`)
- **Ghosh 供給驅動矩陣診斷**：預建構 `scipy.sparse` 傳導矩陣 $T$，O(V+E) Kahn 拓撲檢定與逆拓撲 DP 單次求解全網 Ghosh 線性與欄正規化乘數，輸出譜半徑 $\rho(T)$、$\|T\|_1$ 與 $\|T\|_\infty$。
- **5 大物理/會計傳導通道**：將 359 條有向邊分類為 `COMPONENT_BOM` (151)、`CAPEX_EQUIPMENT` (76)、`CONSUMABLE_OPEX` (55)、`CAPEX_INFRA` (39) 與 `RND_IP_LICENSE` (38)，徹底消除長交期符號反轉、零存貨雲端商瞬時停擺膨脹與人為剛性下限。
- **雙緩衝 Pareto 共單調波前 + 同次產業 CES 替代**：嚴格遵守 `max_depth` 階數截斷，跨次產業採 Fréchet-Hoeffding 單源共單調瓶頸 $\max_g$，同 MECE 次產業競爭供應商採份額加權 CES 替代，輸出真實傳導因果邊 `active_propagation_edge_ids` 與主導瓶頸路徑 `path`。
- **Own vs. Spillover VAaR / OPaR / Revenue at Risk**：拆解衝擊源自身損失與下游外溢損失，支援 **TTM (最新四季)** 與 **Through-the-Cycle (3Y–4Y 跨景氣均值)** 雙口徑即時切換。

### 3. React Flow v12 互動全景畫布與多視角分析工具
- **雙向 Sugiyama 重心自動排版 + 拓撲序切換**：執行 3 趟雙向（L→R + R→L）跨欄重心掃描，支援一鍵切換 **產業分類序 (`L1→L8`)** 與 **物理供給拓撲序 (`L1→L2→L3→L5→L4→L6→L7→L8`)**，使台積電→IC 設計商之實體晶圓流向順向右行。
- **四向分流連接點 + O(deg) 零重建懸停高亮**：同欄位邊採用 `AtlasFlowEdge` 右側繞弧，滑鼠懸停採獨立 `GraphHoverStore` + `useSyncExternalStore` 與 CSS 容器屬性控制，不觸發全圖節點/邊陣列重建。
- **四大視角與深度洞察**：
  - **初學者導覽**：8 站互動式故事導覽（涵蓋 Hoya、Ajinomoto、Advantest、Samsung Memory 等關鍵瓶頸），自動播放於終點站自然停止。
  - **求職導航**：跨理工與經濟/商管/外語/法律 8 大學門之企業招募對照與職缺技能樹。
  - **投資人透視**：精準分離 **毛利 ≥ 50%**、**單一客戶 ≥ 20%**、**實體清單 (Entity List)**、**出口管制 (Export Controlled)** 與 **CHIPS 法案受惠**五大獨立濾鏡。
  - **節點深度洞察面板 (`DetailPanel`)**：整合 3Y–4Y 年度財報 SVG 折線柱狀趨勢圖與明細表、次產業 HHI 與同業營益率溢價、`IDM` 徽章、資料新鮮度時間戳，以及完整解鎖 359 條邊之 `qualitative_notes` 與 `flow_channel` 標籤。
  - **高效能操控**：可收合左側 `LayerNav`（320px ↔ 48px 窄條）、全視窗寬度 `Ctrl+K` 鍵盤搜尋導航、以及 `React.lazy` 延遲載入之斷鏈模擬器 (`ShockModal`) 與系統性風險榜 (`SystemicRiskDrawer`)。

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
> **環境變數**：可設定 `ALLOWED_ORIGINS`（逗號分隔清單）覆寫預設本地 CORS 白名單（預設允許 `localhost` / `127.0.0.1` 之 `3000`, `4173`, `5173` 埠）。若需重新向 Yahoo Finance 擷取最新季報/年報快照，可執行 `python backend/scripts/fetch_financials.py`。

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

本專案亦配置 [`.github/workflows/ci.yml`](.github/workflows/ci.yml)，於每次 Push 與 Pull Request 自動執行 Python 3.11 後端資料庫初始化與全套測試，以及 Node 20 前端 Vitest 測試與 `tsc && vite build`。

---

## 📚 專案文件目錄
- [系統架構與實作設計 (`docs/ARCHITECTURE.md`)](docs/ARCHITECTURE.md)
- [計量經濟與共單調 Ghosh 衝擊傳導模型規範 (`docs/ECONOMETRIC_FRAMEWORK.md`)](docs/ECONOMETRIC_FRAMEWORK.md)
- [8 大層級與 48 MECE 次產業定義規範 (`data/taxonomy/8_layers_definition.json`)](data/taxonomy/8_layers_definition.json)
- [資料庫 DDL 結構定義 (`backend/migrations/schema.sql`)](backend/migrations/schema.sql)
