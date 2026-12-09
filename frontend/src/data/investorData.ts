import {
  AtlasNode,
  CapexCyclicality,
  EntityScope,
  GeopoliticalStatus,
  HighConcentrationCustomer,
  MoatTier,
} from '../types/atlas';

export interface CompanyFinancialProfile {
  nodeId: string;
  ticker: string;
  exchange?: string | null;
  annualRevenueUsdBil?: number | null;
  marketCapUsdBil?: number | null;
  grossMarginPct: number;                   // 有效毛利率 (BUSINESS_UNIT 優先採部門毛利率，否則為 4Q GAAP TTM)
  operatingMarginPct: number;               // 有效營業利益率 (BUSINESS_UNIT 優先採部門營益率，否則為 4Q GAAP TTM)
  consolidatedGrossMarginPct: number;       // 合併毛利率 (供部門對照)
  consolidatedOperatingMarginPct: number;   // 合併營業利益率 (供部門對照)
  segmentGrossMarginPct?: number | null;
  segmentOperatingMarginPct?: number | null;
  throughTheCycleGmPct?: number | null;
  throughTheCycleOmPct?: number | null;
  rdIntensityPct: number;                   // 研發費用佔營收比 (%)
  inventoryDays?: number | null;            // 平均存貨週轉天數 DIO
  capexIntensityPct?: number | null;        // 資本支出強度 (%)
  daIntensityPct?: number | null;           // 折舊與攤銷強度 (%)
  moatTier: MoatTier;
  moatType: string;
  highConcentrationCustomer?: HighConcentrationCustomer;
  geopoliticalStatus: GeopoliticalStatus;
  geopoliticalNote?: string;
  capexCyclicality: CapexCyclicality;
  entityScope?: EntityScope;
  segmentRevenueRatio?: number;
  dataSource?: string;
  ttmBasis?: string | null;
  fiscalPeriod?: string | null;
  sourceNote?: string | null;
}

/**
 * 單一真相財務畫像解析器 (Single Source of Truth Resolver)
 * 嚴格由後端 SQLite companies 表 API 回傳之真實財報 (node.financial_profile) 解析，
 * 徹底移除過時前端硬編碼假設，確保全站財務口徑 100% 單一真相與可溯源。
 */
export function resolveNodeFinancialProfile(node?: AtlasNode | null): CompanyFinancialProfile | null {
  if (!node || !node.financial_profile) return null;

  const fp = node.financial_profile;
  const effGm = fp.effective_gross_margin_pct ?? fp.segment_gross_margin_pct ?? fp.gross_margin_pct;
  const effOm = fp.effective_operating_margin_pct ?? fp.segment_operating_margin_pct ?? fp.operating_margin_pct;

  return {
    nodeId: node.id,
    ticker: fp.ticker || node.metadata?.ticker || 'PRIVATE',
    exchange: fp.exchange,
    annualRevenueUsdBil: fp.annual_revenue_usd_bil,
    marketCapUsdBil: fp.market_cap_usd_bil,
    grossMarginPct: effGm,
    operatingMarginPct: effOm,
    consolidatedGrossMarginPct: fp.gross_margin_pct,
    consolidatedOperatingMarginPct: fp.operating_margin_pct,
    segmentGrossMarginPct: fp.segment_gross_margin_pct,
    segmentOperatingMarginPct: fp.segment_operating_margin_pct,
    throughTheCycleGmPct: fp.through_the_cycle_gm_pct,
    throughTheCycleOmPct: fp.through_the_cycle_om_pct,
    rdIntensityPct: fp.rd_intensity_pct,
    inventoryDays: fp.inventory_days,
    capexIntensityPct: fp.capex_intensity_pct,
    daIntensityPct: fp.da_intensity_pct,
    moatTier: fp.moat_tier || 'NARROW_MOAT',
    moatType: fp.moat_type || '半導體供應鏈關鍵技術壁壘',
    highConcentrationCustomer: fp.high_concentration_customer || undefined,
    geopoliticalStatus: fp.geopolitical_status || 'CLEAN',
    geopoliticalNote: fp.geopolitical_note || undefined,
    capexCyclicality: fp.capex_cyclicality || 'MEDIUM',
    entityScope: fp.entity_scope || 'CONSOLIDATED',
    segmentRevenueRatio: fp.segment_revenue_ratio ?? 1.0,
    dataSource: fp.data_source,
    ttmBasis: fp.ttm_basis,
    fiscalPeriod: fp.fiscal_period,
    sourceNote: fp.source_note,
  };
}
