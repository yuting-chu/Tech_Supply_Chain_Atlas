# 供應鏈圖譜之計量經濟學與網絡傳導數學架構規範
(Econometric & Comonotonic Ghosh Supply-Shock Framework)

> **核心學理準則**：本專案嚴格拒絕無學理依據的黑箱圖譜與過度膨脹之線性乘數。所有依賴邊權重、替代彈性、存貨耗盡動態、多路徑合成與附加價值損失（VAaR / OPaR），均須遵循供給驅動投入產出理論（Ghosh Supply-Driven I-O）、Fréchet-Hoeffding 共單調邊界理論、產業組織學（IO）與會計範疇隔離原則。

---

## 1. 拓撲正規化與 Ghosh 供給驅動傳導矩陣

### 1.1 物理供給有向圖正規化
全圖包含 **101 個企業節點**（橫跨 L1–L8 共 48 個 MECE 次產業）與 **373 條正規化有向邊**（`SUPPLIES_TO`、`LICENSES_TO`、`CO_DEVELOPS`，涵蓋美荷日對中成熟節點/DUV/SME/EDA 真實連結），所有邊方向一律嚴格定義為**上游供給者 $i \to$ 下游需求者 $j$**，且經 Kahn 拓撲排序驗證全圖為嚴格有向無環圖（DAG，譜半徑 $\rho(T) = 0$）。

### 1.2 稀疏傳導矩陣 $T$ 與 Ghosh 乘數診斷
相對於需求驅動（Demand-Driven）的 Leontief 模型 $\Delta X = (I-A)^{-1}\Delta D$，上游斷鏈衝擊屬**供給驅動（Supply-Driven）**問題，適用 **Ghosh (1958)** 架構。建構 $n \times n$ 稀疏傳導矩陣 $T$，其中非零項 $T_{ji} = \tau_{ij} \in [0, 1]$ 代表上游 $i$ 停產對下游 $j$ 的單邊有效傳導強度：

- **矩陣範數診斷**：
  - 欄和範數 $\|T\|_1 = \max_i \sum_j T_{ji}$：衡量單一上游供應商對直接下游之最大總外溢擴散強度。
  - 列和範數 $\|T\|_\infty = \max_j \sum_i T_{ji}$：衡量單一下游買方承受直接上游依賴之總暴露強度。
- **譜半徑與收斂條件**：
  - 若圖為 DAG，則 $\rho(T) = 0 < 1$，線性 Ghosh 逆矩陣 $(I - T)^{-1}$ 必存在，且可於 $O(V + E)$ 逆拓撲動態規劃單次精確求解全體節點之乘數向量 $m = \mathbf{1}^\top (I - T)^{-1}$：
    $$m_i = 1 + \sum_{j} T_{ji}\, m_j$$
  - 若於合成測試圖中存在強回饋迴圈導致 $\rho(T) \ge 0.999$，引擎誠實標記 `is_ghosh_convergent = False` 並回傳 `ghosh_linear_multiplier = None`，同時對欄正規化次隨機矩陣 $T_{\text{norm}}$ 施以 $0.999$ 阻尼求解有限之 `ghosh_normalized_multiplier`。

---

## 2. 五大實體/會計傳導通道與物理超額期間存貨耗盡模型

傳統模型若對所有供應鏈邊套用同一條存貨緩衝公式，會產生三大計量謬誤：(1) 將長交期（如 EUV 540–720 天）當作「免費緩衝」造成交期符號反轉；(2) 對純軟體/雲端買家（如 Meta DIO=0、Microsoft DIO=4.8）誤判為瞬時 100% 停擺；(3) 人為設定切換剛性下限扭曲高競爭大宗商品之可替代性。

本引擎將 373 條邊嚴格區分為 **5 大 `flow_channel`**：

| `flow_channel` | 邊數 | 經濟實體意義 | 可用緩衝 $B_{ij}$ 與通道上限 $\bar{\phi}(T_{\text{eff}})$ |
| :--- | :---: | :--- | :--- |
| `COMPONENT_BOM` | 151 | 晶片、載板、記憶體、散熱、次系統零組件 | 單源次系統：$B = \min\big(\frac{0.30}{1+(L/360)^2}\text{DIO}_j, 38\big) + \min(L, 10)$；多源：$B = \min(0.30\text{DIO}_j, 38) + \min(L, 10)$，$\bar{\phi}=1.0$ |
| `CAPEX_EQUIPMENT` | 88 | 微影、蝕刻、沉積、量測、ATE 測試設備 | 既裝機台備品與維運韌性：$B = \min(0.25\text{DIO}_j, 25) + 18$（解耦新機 540–720d 交期），$\bar{\phi} = \min(0.42 + 0.48\frac{T_{\text{eff}}}{365}, 0.90)$ |
| `CONSUMABLE_OPEX` | 55 | 矽晶圓、光阻、光罩基板、特氣、ABF 膜 | 晶圓廠原物料庫存 + 物理運輸：$B = \min(0.30\text{DIO}_j, 35) + \min(L, 7)$，耗盡即停產，$\bar{\phi}=1.0$ |
| `RND_IP_LICENSE` | 40 | EDA 工具與矽智財 (IP) 授權 | 已流片在產光罩緩衝 $B = 40\text{d}$（不誤套軟體企業 DIO=0），$\bar{\phi} = \min(0.45 + 0.45\frac{T_{\text{eff}}}{365}, 0.90)$ |
| `CAPEX_INFRA` | 39 | AI 伺服器、交換器、雲端資料中心基建 | 既有機群緩衝 $B = 35\text{d}$（修正雲端商低 DIO 瞬時滿格），$\bar{\phi} = \min(0.35 + 0.30\frac{T_{\text{eff}}}{365}, 0.65)$ |

### 2.1 單邊有效傳導係數 $\tau_{ij} \in [0, 1]$
令外生斷鏈持續天數為 $T_{\text{shock}} \in [1, 365]$，上游累積傳導時滯為 $\Lambda_i \ge 0$，則下游有效受衝擊視窗為 $T_{\text{eff}} = \max(T_{\text{shock}} - \Lambda_i, 0)$：

1. **切換剛性 $R_{ij}$**（移除 0.40 人為下限，並以交期鎖定校正符號，保證 $\frac{\partial \tau_{ij}}{\partial L_{ij}} \ge 0$）：
   $$R_{ij} = \begin{cases} 1.0, & \text{if } \text{is\_single\_source} = \text{True} \\ \text{clip}\!\left(1 - \frac{e_i}{1 + L_{ij} / 180},\; 0.05,\; 1.0\right), & \text{otherwise} \end{cases}$$
   其中 $e_i \in [0.01, 0.85]$ 為上游節點 `elasticity_score`（0 = 完全剛性壟斷，1 = 高度可替代）。
2. **物理超額期間存貨耗盡係數 $\phi_{ij}$**（含緩衝期預防性減產係數 $\alpha$）：
   $$\phi_{ij} = \bar{\phi}(T_{\text{eff}}) \cdot \left(\alpha\,\frac{\min(T_{\text{eff}}, B_{ij})}{T_{\text{shock}}} + \frac{\max(T_{\text{eff}} - B_{ij}, 0)}{T_{\text{shock}}}\right)$$
3. **單邊有效傳導係數**：
   $$\tau_{ij} = \text{clip}\!\left(a_{ij} \cdot R_{ij} \cdot \phi_{ij},\; 0,\; 1\right)$$

---

## 3. 雙緩衝 Pareto 共單調波前與同次產業 CES 替代合成

在單一外生衝擊源 $u_0$（強度 $s_0 \in [0, 1]$）經由多條菱形路徑（如 `TSMC → NVIDIA → Foxconn` 與 `TSMC → Broadcom → Foxconn`）同時抵達下游節點 $j$ 時，兩條路徑源於**同一個外生事件（完全正相關 / Comonotonic）**。若誤用獨立事件聯集 $1 - \prod (1 - s_i \tau_{ij})$，會造成嚴重重複加總與「Tier-2/3 雲端巨頭受損高於 Tier-1 獨家客戶 NVIDIA」之單調性反轉。

本引擎採用**嚴格雙緩衝 (Double-Buffered) Pareto 時滯–受損波前傳導**（精確截斷於 `max_depth`）：

1. **跨 MECE 次產業（完全互補 / Leontief 瓶頸）**：依 Fréchet-Hoeffding 單源共單調上界，取各次產業瓶頸最大值 $\max_g(s_{j,g})$。
2. **同 MECE 次產業多競爭供應商（份額加權 CES 替代）**：針對同一買家 $j$ 於同一 MECE 次產業 $g$ 內之多源非獨家供應商（$|\mathcal{C}_{j,g}| \ge 2$），於每個抵達時滯門檻 $\Lambda$ 以依賴權重總和 $W_{\text{comp}} = \sum_{k \in \mathcal{C}_{j,g}} a_{kj}$ 正規化合成：
   $$s_{j,g}(\Lambda) = \min\!\left(\sum_{k \in \mathcal{C}_{j,g},\,\Lambda_k \le \Lambda} \frac{s_k \tau_{kj}}{\max(W_{\text{comp}}, 1.0)},\; \max_{k} s_k,\; s_0\right)$$
   獨家瓶頸邊 (`is_single_source=True`) 嚴格獨立於競爭群組之外，避免獨家產品權重稀釋同次產業多源競爭者。
3. **Pareto 非支配前緣修剪**：每節點保留 $(\Lambda, s)$ 非支配前緣（$\Lambda_A \le \Lambda_B \land s_A \ge s_B \implies A \succ B$），保證：
   - 零權重邊與極弱捷徑絕不污染主瓶頸之物理時滯；
   - 對任意 $T_1 < T_2$ 嚴格滿足時間單調性 $s_j(T_1) \le s_j(T_2)$；
   - 對任意節點嚴格滿足單源共單調上界 $0 \le s_j \le s_0$；
   - 同步記錄實際傳導有效衝擊 ($\ge 0.5\%$) 之因果邊集合 `active_propagation_edge_ids` 與主導瓶頸樹 `bottleneck_edge_ids`。

---

## 4. 無偏附加價值風險值 (VAaR)、OPaR 與範疇隔離

為杜絕供應鏈加總時常見之**雙重計數謬誤（Double-Counting Trap）**，損失評估不將各層總營收混為一談，而是同時回報三組嚴格定義之指標，並拆解為 **自有損失 (Own)** 與 **下游外溢損失 (Spillover)**：

1. **有效半導體/雲端部門營收**：
   $$R_j^{\text{eff}} = \begin{cases} 0, & \text{if } \text{entity\_scope}_j = \text{INTERNAL\_DIVISION} \\ R_j \cdot \rho_j^{\text{seg}}, & \text{otherwise} \end{cases}$$
   其中 $\rho_j^{\text{seg}} \in [0, 1]$ 為年報佐證之 `segment_revenue_ratio`（例如 Samsung Foundry、AWS、Google Cloud、Ajinomoto 電子材料部門 6%、Hoya IT 部門 38%）。
2. **雙口徑有效利潤率 (`margin_basis`)**：
   - **`ttm`**：採用 `quarterly_4q_gaap` 4Q GAAP TTM 毛利率/營益率；`BUSINESS_UNIT` 節點優先採用年報佐證之部門毛利率/營益率覆寫（例如 Samsung Foundry 部門營益率獨立於集團記憶體高點）。
   - **`through_the_cycle`**：採用 3Y–4Y 年度面板 (`company_financial_history`) 跨景氣週期平均利潤率（部門節點輔以有界週期比溫和調整），防止於記憶體或 AI 景氣峰頂高估長期損失。
3. **三項無偏風險值**（對負利潤率企業以 $\max(\cdot, 0)$ 防護，絕不產出負損失）：
   - **營收風險值 (Revenue at Risk)**：$\text{RevRisk}_j = R_j^{\text{eff}} \cdot \frac{T_{\text{shock}}}{365} \cdot s_j$
   - **附加價值風險值 (VAaR)**：$\text{VAaR}_j = R_j^{\text{eff}} \cdot \frac{\max(\text{GM}_j^{\text{eff}}, 0)}{100} \cdot \frac{T_{\text{shock}}}{365} \cdot s_j$
   - **營業利益風險值 (OPaR)**：$\text{OPaR}_j = R_j^{\text{eff}} \cdot \frac{\max(\text{OM}_j^{\text{eff}}, 0)}{100} \cdot \frac{T_{\text{shock}}}{365} \cdot s_j$
4. **系統性風險排行 (`calculate_systemic_risk_index`)**：
   遍歷全網 101 個節點計算斷鏈外溢效應，預設依 **Spillover VAaR**（總 VAaR 扣除衝擊源自身 Own VAaR）降冪排序，使下游出度為 0 的 L8 終端匯點外溢嚴格為 `$0.00B`，忠實反映台積電、Hoya、ASML、Stella Chemifa、KLA、Carl Zeiss、TRUMPF、Ajinomoto 等真正全球系統性瓶頸。

---

## 5. 市場集中度 (HHI) 與守恆約束

各 MECE 次產業之市場集中度採美國司法部/FTC 併購指引分類：
$$\text{HHI}_g = \sum_{k \in g} s_k^2 \quad \text{s.t.} \quad \sum_{k \in g} s_k \le 100\%$$
- $\text{HHI} \ge 5,000$：`MONOPOLY_RISK`（極度壟斷瓶頸）
- $2,500 \le \text{HHI} < 5,000$：`HIGHLY_CONCENTRATED`（高度集中寡占）
- $1,500 \le \text{HHI} < 2,500$：`MODERATELY_CONCENTRATED`（中度集中）
- $\text{HHI} < 1,500$：`COMPETITIVE`（分散競爭）

所有次產業平均營益率 (`avg_margin_pct`) 均由 `companies` 表真實有效部門/合併營益率動態聚合計算（排除 `INTERNAL_DIVISION`），確保財務單一真相。

---

## 6. 多點共震、雙邊出口管制切邊與反向 Leontief 長鞭模型 (Phase 3A)

### 6.1 多點衝擊與雙邊出口管制切邊 (`simulate_multi_shock`)
1. **同 MECE 次產業加總衝擊**：當同一 MECE 次產業內多家競爭供應商同時受衝擊或遭切邊（如 `Samsung Memory + SK Hynix`，或 `AMAT + Lam Research`），其正規化競爭份額貢獻採線性加總 $\min\!\big(1,\;\sum_i \text{contrib}_i\big)$，捕捉可替代備援同步喪失之跳升效應。
2. **跨次產業關聯模式 (`correlation_mode`)**：
   - `common_factor`（預設）：跨次產業瓶頸 $\max_g s_{g,j}$，防止單一區域危機或聯合政策之偽獨立膨脹；
   - `independent`（多獨立災變）：跨次產業 O-Ring 聯集 $1 - \prod_g (1 - s_{g,j})$，嚴格滿足 $s_{\text{common}} \le s_{\text{indep}} \le 100\%$。
3. **雙邊切邊出口管制反事實 (`blocked_edges`)**：
   - 切斷邊 $e=(u \to v)$ 幅度 $b_{uv} \in (0, 1]$ 僅從買方 $v$ 向下游傳導，**絕不減損供應商 $u$ 對非受限客戶之產能**（例如切斷 `ASML → SMIC` 時，`ASML → TSMC` 嚴格維持 `0%` 受損）。
   - 同步量化出口商直接營收/附加價值/營業利益損失（遵循 `entity_scope` 與負利潤率 $\ge 0$ 下限）：
     $$\text{RevForegone}_u = R_u^{\text{eff}} \cdot \min\!\left(1,\;\sum_{v \in \mathcal{B}(u)} \frac{\text{share}_{uv}}{100} \cdot b_{uv}\right) \cdot \frac{T_{\text{shock}}}{365}$$

### 6.2 反向 Leontief 需求砍單與長鞭效應並列模型 (`simulate_demand_shock`)
沿反向邊 ($v \to u$) 以守恆係數 $r_{uv} = \text{supplier\_revenue\_share\_pct}(u \to v)/100$（對所有供應商均驗證 $\sum_v r_{uv} \le 1.0$）單次同步輸出兩套對照解：
1. **純線性 Leontief 需求拉動 (`linear_*`)**：
   $$q_{\text{lin}}^{(k)}(u) = \max\!\left(d_0(u),\;\sum_v r_{uv}\, q_{\text{lin}}^{(k-1)}(v)\right) \in \big[0,\; \max_w d_0(w)\big]$$
   因反向矩陣 $R$ 為行次隨機矩陣 ($\|R\|_\infty \le 1$)，嚴格保證零人為放大。
2. **長鞭去庫存與 CapEx 加速 (`bullwhip_*`)**：
   - `CONSUMABLE_OPEX` / `COMPONENT_BOM`：Lee et al. (1997) 有界去庫存乘數 $m_{uv} = \text{clip}\!\left(1 + \lambda \min(\text{DIO}_v / T,\; 1),\; 1.0,\; 1.5\right)$，$\lambda \in [0.0, 0.5]$。
   - `CAPEX_EQUIPMENT`：Clark 資本財加速因子 $\gamma \in [1.0, 1.8]$ 僅作用於 75% 新機台出貨，保留 **25% 既裝機台維運/備品剛性下限**（線性 1.0×）：
     $$q_{\text{eff}}(v) = 0.75\min(1,\; \gamma\, q_{\text{bw}}(v)) + 0.25\, q_{\text{bw}}(v)$$
   - `RND_IP_LICENSE` / `CAPEX_INFRA`：不放大 ($1.0\times$)。
   - 對全網每一節點嚴格保證 $0 \le q_{\text{lin}}(u) \le q_{\text{bw}}(u) \le 100\%$，並附「單一買方產能轉單 vs 同步全行業收縮」之外部性警示。

---

## 7. 投資組合間接曝險 X 光與穿透國別脆弱度 (Phase 3B Module 3)

針對機構與二級市場投資人常見之「**表面國別分散假象**」（例如 100% 持有美股 NVIDIA、Apple、Microsoft，帳面美國權重 100%，實際高度共同依賴台灣晶圓代工、日本特化材料與荷蘭 EUV 微影設備），`analyze_portfolio_xray` 嚴格複用既有 Ghosh 共單調波前與 `simulate_multi_shock` 引擎，零任意啟發權重：

1. **權重自動正規化與持股集中度 (HHI)**：
   對任意正權重持股集合 $H = \{(h, W_h)\}_{h=1}^m$（禁止重複與未知節點），正規化為 $w_h = W_h / \sum_{j \in H} W_j$（滿足 $\sum_{h \in H} w_h = 1$），並計算投資組合集中度：
   $$\text{HHI}_P = \sum_{h \in H} (100\, w_h)^2 \in (0,\; 10000]$$
2. **全網 101 候選瓶頸掃描與間接外溢分離**：
   共享單次預建構之 `TransmissionContext`，對全網每一個上游候選衝擊源 $k \in V$ 執行基準幅度 $s_0 \in (0, 100]$、持續期間 $T_{\text{shock}}$ 之單點供給衝擊模擬，得各持股受損率 $s_{k \to h} \in [0, s_0]$：
   - **總投組加權受損率**：$\bar{s}_k = \sum_{h \in H} w_h\, s_{k \to h} \in [0,\; s_0]$
   - **純間接外溢受損率**：$\bar{s}_k^{\text{ind}} = \sum_{h \in H,\; h \neq k} w_h\, s_{k \to h} \in [0,\; \bar{s}_k]$
   - **隱藏間接瓶頸 (`hidden_chokepoints`)**：嚴格篩選 $k \notin H \land \bar{s}_k^{\text{ind}} > 0$，依 $\bar{s}_k^{\text{ind}}$ 降冪排序，並將出發邊 $(p_0 \to p_1)$ 屬資料庫真實 `is_single_source = True` 邊之瓶頸標記為 `is_single_source_chokepoint = True`。
   - 同步依 `margin_basis` (`ttm` | `through_the_cycle`) 計算加權附加價值與營業利益損失：$\sum_{h \in H} w_h\, \text{VAaR}_{k \to h}$、$\sum_{h \in H} w_h\, \text{OPaR}_{k \to h}$。
3. **帳面國別權重 (Surface) vs. 計量穿透國別曝險 (Look-Through)**：
   - **帳面曝險 (`surface_country_exposure`)**：$\text{Surface}(C) = \sum_{h \in H,\; \text{HQ}(h) = C} 100\, w_h$（精確加總 100%）。
   - **穿透曝險 (`lookthrough_country_exposure`)**：對資料庫全體 11 個總部國別 $C \in \{\text{US}, \text{TW}, \text{JP}, \text{KR}, \text{NL}, \text{CN}, \text{DE}, \text{UK}, \text{FR}, \text{CH}, \text{CA}\}$，以該國全體企業節點執行 `simulate_multi_shock(..., correlation_mode='common_factor')`（避免同國多節點偽獨立膨脹），得各國總穿透受損 $\bar{s}_C$、純間接穿透受損 $\bar{s}_C^{\text{ind}} = \sum_{h \in H,\; \text{HQ}(h) \neq C} w_h\, s_{C \to h}$，以及歸一化相對風險份額：
     $$\text{RelativeRiskShare}(C) = \frac{\bar{s}_C}{\sum_{C'} \bar{s}_{C'}} \times 100\%$$

---

## 8. 情境 A vs. B 差異分解與可稽核歷史重播 (Phase 3B Module 4)

- **跨情境統一差異矩陣 (`scenarioDiff.ts`)**：支援將任意兩組模擬（如 `TTM vs. TTC`、`台海危機 vs. 日本材料禁運`、`純線性 Leontief vs. 長鞭效應` 或歷史紀錄快照）釘選為情境 $A$ 與情境 $B$，於節點聯集 $V_A \cup V_B$ 上精確計算總體與逐企業增量 $\Delta X = X_B - X_A$（涵蓋 $\Delta \text{VAaR}$、$\Delta \text{OPaR}$、$\Delta \text{RevRisk}$、$\Delta \text{Severity (pp)}$ 與節點出現集合 `BOTH / ONLY_A / ONLY_B`），並依 $|\Delta \text{VAaR}|$ 降冪排序。
- **結構化稽核持久層 (`shock_simulation_logs`)**：每次模擬寫入 `schema_version = 2` 之結構化 `result_breakdown` JSON（包含 `scenario_type`、`margin_basis`、`scenario_label`、`request_params`、`totals`、`nodes` 與完整 `simulation_result`），確保歷史查詢、情境載入與畫布重播 100% 無損再現。

---

## 9. 市場估值口徑隔離、52 週股價位階與景氣高點低 P/E 陷阱防呆 (Phase 4)

將二級市場股價倍數導入供應鏈計量工作站時，常見三大實務謬誤：(1) 對未上市/私有化主體捏造同業平均倍數；(2) 將多角化集團之母公司股權倍數誤與單一高毛利事業部（如 Ajinomoto ABF 膜或 Hoya IT 部門）混同比較；(3) 在半導體記憶體或 AI 資本開支景氣峰頂，將低本益比誤判為「價值低估」（Cyclical Peak Low-P/E Trap）。

### 9.1 股權估值口徑嚴格三分類 (`valuation_scope`)
1. **`STANDALONE_EQUITY`（76 家，估值雷達預設 Pure-Play 母體）**：公開上市且 `entity_scope = 'CONSOLIDATED'` 之純獨立主體，股票倍數與合併利潤率 1-to-1 嚴格對齊。
2. **`PARENT_EQUITY`（17 家，可顯式勾選納入對照）**：公開上市之 `BUSINESS_UNIT` 或 `INTERNAL_DIVISION`（如 Broadcom、Microsoft、Samsung Foundry/Memory、Ajinomoto、Hoya、Apple Silicon），於介面顯式標註「母公司股權估值」，散佈圖縱軸採用母公司合併利潤率以維持與母公司股權倍數口徑一致，懸停卡片同步揭露部門利潤率供對照。
3. **`PRIVATE_NO_QUOTE`（8 家：Carl Zeiss SMT、TRUMPF、JSR、Shinko、Alphawave、YMTC、Huawei ICT / HiSilicon）**：所有 10 項市場價格與倍數欄位在快照與 SQLite 均嚴格為 `NULL`、`cyclical_peak_trap = FALSE`，零捏造報價，並歸納於估值雷達下方之獨立觀察區。

### 9.2 52 週股價位階、`GBp` 幣別正規化與近期拆股口徑防呆
針對 `yfinance` 即時報價，若報價幣別為倫敦證交所便士 (`GBp` / `GBX`)，將股價、52 週高低點與匯率換算同步除以 `100` 正規化為 `GBP`（並偵測校正 Yahoo 常見之 100× P/E 單位誤差）。針對近一年內發生大額拆股（$\ge 2:1$）卻於 Yahoo `tk.info` 殘留拆股前 `forwardEps` 導致虛低本益比者（例如東京威力科創 `8035.T` 5:1 拆股後誤報 `6.01x`），ETL 自動將受汙染之 `forward_pe` 誠實置空（`NULL`）並註記於 `source_note`，絕不繪製失真倍數或捏造估計值。當 $P, L_{52}, H_{52} > 0$ 且 $H_{52} > L_{52}$ 時，計算有界 52 週股價位階：
$$\text{Pos}_{52\text{w}} = \text{round}\!\left(\text{clip}\!\left(\frac{P - L_{52}}{H_{52} - L_{52}} \times 100,\; 0,\; 100\right),\; 2\right)$$

### 9.3 景氣高點低 P/E 陷阱偵測 (`cyclical_peak_trap`)
僅針對公開上市主體（`valuation_scope != 'PRIVATE_NO_QUOTE'`），**強制以合併營益率對照合併跨景氣 3Y–4Y 均值**（因二級市場本益比定價的是合併股權之整體盈餘）：
$$\text{CyclicalPeakTrap}_i = \mathbb{I}\!\left[\big(\text{OM}_i^{\text{TTM}} - \text{OM}_i^{\text{TTC}}\big) \ge 12.0\text{ pp}\;\land\; 0 < \text{PE}_i^{\text{eff}} < 15.0\right]$$
其中有效本益比 $\text{PE}_i^{\text{eff}}$ 優先採用正值 `forward_pe`，若缺漏或非正則回退至正值 `trailing_pe`。命中企業於散佈圖以琥珀色雙環高亮，並於 `DetailPanel` 顯示明確景氣頂峰警示。

### 9.4 散佈圖離群防壓縮規則與嚴格異常閘門 (`--strict-gate`)
- **離群與虧損分流 (`valuationRadar.ts`)**：為防止極端高估值（如 P/E > 150×）或虧損負值倍數壓縮其餘企業之四象限座標，凡 `forward_pe`/`trailing_pe` $\notin (0, 150]$、`ev_to_ebitda` $\notin (0, 100]$、`ev_to_sales` $\notin (0, 60]$、缺漏指標或 `PRIVATE_NO_QUOTE` 均透明移入「未繪製企業觀察區」並附中文原因標籤，不靜默丟棄；四象限基準線一律採有效繪圖點之精確樣本中位數。
- **自動化刷新嚴格閘門 (`fetch_financials.py --strict-gate`)**：於每週 GitHub Actions PR 刷新流程中，強制驗證即時上市成功筆數 $\ge 85/93$、私有企業全數 `NULL`、52 週位階落在 $[0, 100]$、公式一致且無跨快照系統性市值跳變異常；任一失敗即回傳非零退出碼並中止覆寫快照。
