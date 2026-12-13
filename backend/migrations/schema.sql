-- ==============================================================================
-- 全球科技硬體與半導體供應鏈全景圖譜 (Tech Supply Chain Atlas)
-- 資料庫結構定義 (DDL: PostgreSQL / SQLite 相容設計)
-- 具備圖論網絡分析、Ghosh 投入產出衝擊傳導與單一真相財報庫 (Single Source of Truth)
-- ==============================================================================

-- 1. 八大層級主檔 (Layer Taxonomy)
CREATE TABLE IF NOT EXISTS layers (
    layer_id INTEGER PRIMARY KEY,
    code VARCHAR(10) NOT NULL UNIQUE,       -- e.g. 'L1', 'L2' ... 'L8'
    name_zh VARCHAR(100) NOT NULL,          -- 中文名稱
    name_en VARCHAR(100) NOT NULL,          -- 英文名稱
    description TEXT,                       -- 層級範疇定義
    bottleneck_risk_level INTEGER CHECK(bottleneck_risk_level BETWEEN 1 AND 5), -- 卡脖子風險指數 (1-5)
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- 2. 次產業/細分環節檔 (Subsectors)
CREATE TABLE IF NOT EXISTS subsectors (
    subsector_id SERIAL PRIMARY KEY,
    layer_id INTEGER NOT NULL REFERENCES layers(layer_id) ON DELETE CASCADE,
    code VARCHAR(50) NOT NULL UNIQUE,       -- e.g. 'L2_METROLOGY', 'L5_ADVANCED_FOUNDRY'
    name_zh VARCHAR(100) NOT NULL,
    name_en VARCHAR(100) NOT NULL,
    hhi_index NUMERIC(6, 2),                -- 赫芬達爾-赫希曼指數 (Herfindahl-Hirschman Index, 評估市場集中度)
    avg_margin_pct NUMERIC(5, 2),           -- 產業平均營業利益率 (%)
    description TEXT
);

-- 3. 企業/主體基本檔與單一真相財報表 (Companies - Single Source of Truth)
CREATE TABLE IF NOT EXISTS companies (
    company_id SERIAL PRIMARY KEY,
    node_id VARCHAR(50) UNIQUE,             -- 唯一節點識別碼 (杜絕 AAPL 等共用母公司 ticker 覆蓋衝突)
    ticker VARCHAR(20),                     -- 股票代號 (e.g. '2330.TW', 'NVDA', 'ASML.AS', '6488.TWO')
    exchange VARCHAR(30),                   -- 交易所 (e.g. 'TWSE', 'TPEx', 'NASDAQ', 'Euronext AMS')
    name_zh VARCHAR(100) NOT NULL,
    name_en VARCHAR(100) NOT NULL,
    headquarters_country VARCHAR(10) NOT NULL, -- 總部國別 ISO 代碼 (e.g. 'TW', 'US', 'NL', 'JP')
    market_cap_usd_bil NUMERIC(12, 2),      -- 市值 (十億美元)
    annual_revenue_usd_bil NUMERIC(12, 2),  -- 年營收 / TTM 營收 (十億美元)
    gross_margin_pct NUMERIC(6, 2),         -- 毛利率 (%)
    operating_margin_pct NUMERIC(6, 2),     -- 營業利益率 (%)
    rd_intensity_pct NUMERIC(6, 2),         -- 研發費用佔營收比 (R&D / Revenue %)
    inventory_days NUMERIC(6, 2),           -- 存貨週轉天數 DIO (Days Inventory Outstanding)
    capex_intensity_pct NUMERIC(6, 2),      -- 資本支出佔營收比 (CapEx / Revenue %)
    da_intensity_pct NUMERIC(6, 2),         -- 折舊與攤銷佔營收比 (D&A / Revenue %)
    segment_gross_margin_pct NUMERIC(6, 2), -- 部門毛利率 (BUSINESS_UNIT 隔離口徑，NULL 時回退至合併毛利率)
    segment_operating_margin_pct NUMERIC(6, 2), -- 部門營業利益率 (BUSINESS_UNIT 隔離口徑，NULL 時回退至合併營益率)
    through_the_cycle_gm_pct NUMERIC(6, 2), -- 跨景氣週期 (3Y-4Y) 平均毛利率 (%)
    through_the_cycle_om_pct NUMERIC(6, 2), -- 跨景氣週期 (3Y-4Y) 平均營業利益率 (%)
    ttm_basis VARCHAR(40) DEFAULT 'annual_report_curated', -- 'quarterly_4q_gaap' | 'annual_gaap' | 'annual_report_curated'
    moat_tier VARCHAR(20) DEFAULT 'NARROW_MOAT' CHECK(moat_tier IN ('WIDE_MOAT', 'NARROW_MOAT', 'NO_MOAT')),
    moat_type TEXT,                         -- 護城河核心來源
    geopolitical_status VARCHAR(50) DEFAULT 'CLEAN' CHECK(
        geopolitical_status IN ('CLEAN', 'EXPORT_CONTROLLED', 'ENTITY_LIST', 'CHIPS_ACT_BENEFICIARY')
    ),
    geopolitical_note TEXT,                 -- 地緣政治出口管制/晶片法案說明
    capex_cyclicality VARCHAR(20) DEFAULT 'MEDIUM' CHECK(capex_cyclicality IN ('HIGH', 'MEDIUM', 'LOW')),
    high_concentration_customer_json JSONB, -- 單一客戶高集中度明細 JSON
    entity_scope VARCHAR(30) NOT NULL DEFAULT 'CONSOLIDATED' CHECK(
        entity_scope IN ('CONSOLIDATED', 'BUSINESS_UNIT', 'INTERNAL_DIVISION')
    ),
    segment_revenue_ratio NUMERIC(4, 3) NOT NULL DEFAULT 1.000 CHECK(segment_revenue_ratio BETWEEN 0 AND 1),
    share_price_local NUMERIC(12, 4),       -- 最新本地幣別股價 (私有/下市主體嚴格為 NULL)
    price_currency VARCHAR(10),             -- 股價報價幣別 (GBp 已正規化為 GBP)
    week_52_high NUMERIC(12, 4),            -- 52 週最高股價 (本地幣別)
    week_52_low NUMERIC(12, 4),             -- 52 週最低股價 (本地幣別)
    price_52w_position_pct NUMERIC(6, 2),   -- 52 週股價相對位階 (0.00 ~ 100.00%)
    trailing_pe NUMERIC(10, 2),             -- 過去 12 個月本益比 (Trailing P/E)
    forward_pe NUMERIC(10, 2),              -- 市場預估本益比 (Forward P/E)
    ev_to_ebitda NUMERIC(10, 2),            -- 企業價值倍數 (EV/EBITDA)
    ev_to_sales NUMERIC(10, 2),             -- 企業價值營收比 (EV/Sales)
    beta NUMERIC(6, 3),                     -- 市場系統性 Beta 係數
    valuation_scope VARCHAR(30) NOT NULL DEFAULT 'PRIVATE_NO_QUOTE' CHECK(
        valuation_scope IN ('STANDALONE_EQUITY', 'PARENT_EQUITY', 'PRIVATE_NO_QUOTE')
    ),                                      -- 股權估值口徑 (獨立上市 / 母公司整體 / 私有下市無報價)
    cyclical_peak_trap BOOLEAN DEFAULT FALSE, -- 景氣高點低 P/E 陷阱警示旗標
    data_source VARCHAR(50) NOT NULL DEFAULT 'annual_report_curated', -- 'yfinance_live' | 'annual_report_curated'
    fiscal_period VARCHAR(30),              -- 財報期間 (e.g. 'FY2025 / TTM')
    fetched_at TIMESTAMP,                   -- ETL 資料擷取時間 (UTC ISO8601)
    source_note TEXT,                       -- 資料溯源與口徑備註
    primary_subsector_id INTEGER REFERENCES subsectors(subsector_id),
    is_idm BOOLEAN DEFAULT FALSE,           -- 是否為整合元件製造廠 (IDM)
    sanction_status VARCHAR(50) DEFAULT 'NONE', -- 制裁或實體清單狀態 (e.g. 'ENTITY_LIST', 'NONE')
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- 3b. 企業多年期年度財報面板 (3Y-4Y Annual Financial Panel for Through-the-Cycle Margin Analysis)
CREATE TABLE IF NOT EXISTS company_financial_history (
    history_id SERIAL PRIMARY KEY,
    company_id INTEGER NOT NULL REFERENCES companies(company_id) ON DELETE CASCADE,
    node_id VARCHAR(50) NOT NULL,
    fiscal_year INTEGER NOT NULL,
    fiscal_period_end VARCHAR(20),
    annual_revenue_usd_bil NUMERIC(12, 2),
    gross_margin_pct NUMERIC(6, 2),
    operating_margin_pct NUMERIC(6, 2),
    rd_intensity_pct NUMERIC(6, 2),
    capex_intensity_pct NUMERIC(6, 2),
    da_intensity_pct NUMERIC(6, 2),
    inventory_days NUMERIC(6, 2),
    data_source VARCHAR(50) NOT NULL DEFAULT 'yfinance_annual',
    CONSTRAINT unique_company_fy UNIQUE (company_id, fiscal_year)
);

-- 4. 圖譜節點表 (Nodes)
-- 節點可以是「實體企業」、「核心產品/零組件」、「關鍵原料」或「專利技術」
CREATE TABLE IF NOT EXISTS nodes (
    node_id VARCHAR(50) PRIMARY KEY,        -- 唯一節點識別碼 (e.g. 'COMP_TSMC', 'PROD_EUV_SCANNER')
    node_type VARCHAR(20) NOT NULL CHECK(node_type IN ('COMPANY', 'PRODUCT', 'MATERIAL', 'EQUIPMENT', 'IP')),
    name_zh VARCHAR(100) NOT NULL,
    name_en VARCHAR(100) NOT NULL,
    layer_id INTEGER REFERENCES layers(layer_id),
    subsector_id INTEGER REFERENCES subsectors(subsector_id),
    company_id INTEGER REFERENCES companies(company_id) ON DELETE SET NULL,
    elasticity_score NUMERIC(3, 2),         -- 替代彈性指標 (0=完全無法替代/極度剛性, 1=可輕易替換)
    global_market_share_pct NUMERIC(5, 2),  -- 全球市佔率 (%)
    metadata JSONB DEFAULT '{}'             -- 擴充彈性欄位
);

-- 5. 圖譜有向加權邊表 (Edges - 物理供給與技術授權有向邊: 上游供給者 -> 下游需求者)
CREATE TABLE IF NOT EXISTS edges (
    edge_id SERIAL PRIMARY KEY,
    source_node_id VARCHAR(50) NOT NULL REFERENCES nodes(node_id) ON DELETE CASCADE,
    target_node_id VARCHAR(50) NOT NULL REFERENCES nodes(node_id) ON DELETE CASCADE,
    relation_type VARCHAR(30) NOT NULL CHECK(
        relation_type IN ('SUPPLIES_TO', 'DEPENDS_ON', 'LICENSES_TO', 'CO_DEVELOPS', 'SUBSTITUTES')
    ),
    dependency_weight NUMERIC(4, 3) CHECK(dependency_weight BETWEEN 0 AND 1), -- 依賴度係數 a_ij (0.000 ~ 1.000)
    lead_time_days INTEGER,                 -- 交期/前置時間 (衡量切換剛性與交期壁壘)
    flow_channel VARCHAR(30) NOT NULL DEFAULT 'COMPONENT_BOM' CHECK(
        flow_channel IN ('CONSUMABLE_OPEX', 'COMPONENT_BOM', 'CAPEX_EQUIPMENT', 'RND_IP_LICENSE', 'CAPEX_INFRA')
    ),                                      -- 實體與會計傳導通道分類 (區分耗材/零組件/設備/IP授權/資料中心基建 CapEx)
    supplier_revenue_share_pct NUMERIC(5, 2) CHECK(supplier_revenue_share_pct BETWEEN 0 AND 100), -- 上游供應商對該客戶之營收佔比 (單一供應商加總 <= 100%)
    revenue_exposure_pct NUMERIC(5, 2),     -- 營收曝險程度 (向下相容欄位，對齊 supplier_revenue_share_pct)
    is_single_source BOOLEAN DEFAULT FALSE, -- 是否為單一供應商獨家供貨 (Single Source)
    qualitative_notes TEXT,                 -- 產業脈絡註記
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT unique_edge_pair UNIQUE (source_node_id, target_node_id, relation_type)
);

-- 6. 地緣政治與出口管制限制表 (Geopolitical Restrictions)
CREATE TABLE IF NOT EXISTS geopolitical_restrictions (
    restriction_id SERIAL PRIMARY KEY,
    regulating_country VARCHAR(10) NOT NULL, -- 管制發起國 (e.g. 'US')
    target_country VARCHAR(10) NOT NULL,     -- 受限制國家 (e.g. 'CN')
    node_id VARCHAR(50) REFERENCES nodes(node_id),
    rule_name VARCHAR(100) NOT NULL,         -- e.g. 'FDPR', 'BIS Export Restriction'
    threshold_description TEXT,              -- 管制門檻 (例如: 14nm以下邏輯晶片或算力門檻)
    effective_date DATE NOT NULL
);

-- 7. 網絡衝擊傳導模擬日誌 (Network Shock Simulation Logs)
CREATE TABLE IF NOT EXISTS shock_simulation_logs (
    simulation_id SERIAL PRIMARY KEY,
    scenario_type VARCHAR(30) DEFAULT 'SINGLE_SUPPLY', -- 'SINGLE_SUPPLY' | 'MULTI_SUPPLY' | 'EDGE_BLOCK' | 'DEMAND_PULL'
    margin_basis VARCHAR(30) DEFAULT 'ttm',  -- 'ttm' | 'through_the_cycle'
    scenario_label VARCHAR(120),             -- 預設劇本或自訂情境標籤
    shock_trigger_node VARCHAR(50) REFERENCES nodes(node_id),
    shock_magnitude_pct NUMERIC(5, 2),       -- 衝擊幅度 (e.g. 產能中斷 50%)
    duration_days INTEGER DEFAULT 90,        -- 斷鏈持續天數 T_shock (e.g. 30 / 90 / 180)
    propagation_depth INTEGER,               -- 傳導階數 (波及至 Tier-N)
    total_estimated_impact_usd_bil NUMERIC(12, 2), -- 預估全供應鏈無偏附加價值損失 (VAaR, USD Bil)
    total_operating_profit_loss_usd_bil NUMERIC(12, 2), -- 預估營業利益風險值 (OPaR, USD Bil)
    result_breakdown JSONB,                  -- 受衝擊節點的損失明細
    executed_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- 索引優化：圖論邊、出口管制與企業財報查詢加速
CREATE INDEX IF NOT EXISTS idx_edges_source ON edges(source_node_id);
CREATE INDEX IF NOT EXISTS idx_edges_target ON edges(target_node_id);
CREATE INDEX IF NOT EXISTS idx_nodes_layer ON nodes(layer_id);
CREATE INDEX IF NOT EXISTS idx_nodes_company ON nodes(company_id);
CREATE INDEX IF NOT EXISTS idx_companies_node ON companies(node_id);
CREATE INDEX IF NOT EXISTS idx_companies_country ON companies(headquarters_country);
CREATE INDEX IF NOT EXISTS idx_companies_geopolitics ON companies(geopolitical_status);
CREATE INDEX IF NOT EXISTS idx_companies_valuation_scope ON companies(valuation_scope);
CREATE INDEX IF NOT EXISTS idx_fin_history_company ON company_financial_history(company_id);
CREATE INDEX IF NOT EXISTS idx_fin_history_node ON company_financial_history(node_id);
CREATE INDEX IF NOT EXISTS idx_geo_restrictions_node ON geopolitical_restrictions(node_id);
CREATE INDEX IF NOT EXISTS idx_geo_restrictions_countries ON geopolitical_restrictions(regulating_country, target_country);
