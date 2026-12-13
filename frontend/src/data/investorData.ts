import {
  AtlasNode,
  CapexCyclicality,
  EntityScope,
  FinancialHistoryRow,
  GeopoliticalStatus,
  HighConcentrationCustomer,
  InvestorFilter,
  MoatTier,
  ValuationScope,
} from '../types/atlas';

export interface CompanyFinancialProfile {
  nodeId: string;
  ticker: string;
  exchange?: string | null;
  headquartersCountry?: string | null;
  isIdm: boolean;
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
  sharePriceLocal?: number | null;
  priceCurrency?: string | null;
  week52High?: number | null;
  week52Low?: number | null;
  price52wPositionPct?: number | null;
  trailingPe?: number | null;
  forwardPe?: number | null;
  evToEbitda?: number | null;
  evToSales?: number | null;
  beta?: number | null;
  valuationScope?: ValuationScope;
  cyclicalPeakTrap?: boolean;
  dataSource?: string;
  ttmBasis?: string | null;
  fiscalPeriod?: string | null;
  fetchedAt?: string | null;
  sourceNote?: string | null;
  history?: FinancialHistoryRow[];
}

/**
 * 單一真相財務畫像解析器 (Single Source of Truth Resolver)
 * 嚴格由後端 SQLite companies 表 API 回傳之真實財報 (node.financial_profile) 解析，
 * 完整保留 headquarters_country / is_idm / fetched_at / through_the_cycle_* / da_intensity_pct 等所有 SSOT 欄位。
 */
export function resolveNodeFinancialProfile(node?: AtlasNode | null): CompanyFinancialProfile | null {
  if (!node || !node.financial_profile) return null;

  const fp = node.financial_profile;
  const effGm = fp.effective_gross_margin_pct ?? fp.segment_gross_margin_pct ?? fp.gross_margin_pct;
  const effOm = fp.effective_operating_margin_pct ?? fp.segment_operating_margin_pct ?? fp.operating_margin_pct;

  return {
    nodeId: node.id,
    ticker: fp.ticker || node.metadata?.ticker || 'PRIVATE',
    exchange: fp.exchange ?? null,
    headquartersCountry: fp.headquarters_country ?? node.metadata?.country ?? null,
    isIdm: Boolean(fp.is_idm),
    annualRevenueUsdBil: fp.annual_revenue_usd_bil ?? null,
    marketCapUsdBil: fp.market_cap_usd_bil ?? null,
    grossMarginPct: effGm,
    operatingMarginPct: effOm,
    consolidatedGrossMarginPct: fp.gross_margin_pct,
    consolidatedOperatingMarginPct: fp.operating_margin_pct,
    segmentGrossMarginPct: fp.segment_gross_margin_pct ?? null,
    segmentOperatingMarginPct: fp.segment_operating_margin_pct ?? null,
    throughTheCycleGmPct: fp.through_the_cycle_gm_pct ?? null,
    throughTheCycleOmPct: fp.through_the_cycle_om_pct ?? null,
    rdIntensityPct: fp.rd_intensity_pct,
    inventoryDays: fp.inventory_days ?? null,
    capexIntensityPct: fp.capex_intensity_pct ?? null,
    daIntensityPct: fp.da_intensity_pct ?? null,
    moatTier: fp.moat_tier || 'NARROW_MOAT',
    moatType: fp.moat_type || '半導體供應鏈關鍵技術壁壘',
    highConcentrationCustomer: fp.high_concentration_customer || undefined,
    geopoliticalStatus: fp.geopolitical_status || 'CLEAN',
    geopoliticalNote: fp.geopolitical_note || undefined,
    capexCyclicality: fp.capex_cyclicality || 'MEDIUM',
    entityScope: fp.entity_scope || 'CONSOLIDATED',
    segmentRevenueRatio: fp.segment_revenue_ratio ?? 1.0,
    sharePriceLocal: fp.share_price_local ?? null,
    priceCurrency: fp.price_currency ?? null,
    week52High: fp.week_52_high ?? null,
    week52Low: fp.week_52_low ?? null,
    price52wPositionPct: fp.price_52w_position_pct ?? null,
    trailingPe: fp.trailing_pe ?? null,
    forwardPe: fp.forward_pe ?? null,
    evToEbitda: fp.ev_to_ebitda ?? null,
    evToSales: fp.ev_to_sales ?? null,
    beta: fp.beta ?? null,
    valuationScope:
      fp.valuation_scope ??
      (fp.data_source === 'annual_report_curated'
        ? 'PRIVATE_NO_QUOTE'
        : fp.entity_scope === 'CONSOLIDATED'
        ? 'STANDALONE_EQUITY'
        : 'PARENT_EQUITY'),
    cyclicalPeakTrap: Boolean(fp.cyclical_peak_trap),
    dataSource: fp.data_source,
    ttmBasis: fp.ttm_basis ?? null,
    fiscalPeriod: fp.fiscal_period ?? null,
    fetchedAt: fp.fetched_at ?? null,
    sourceNote: fp.source_note ?? null,
    history: fp.history,
  };
}

/**
 * 投資人篩選單一判斷邏輯：
 * 嚴格分離 ENTITY_LIST (實體清單制裁)、EXPORT_CONTROLLED (出口管制) 與 CHIPS_ACT_BENEFICIARY (美國晶片法案受惠)，
 * 絕不將補貼受惠企業混同為地緣制裁風險。
 */
export function matchesInvestorFilter(node: AtlasNode, filter: InvestorFilter): boolean {
  if (filter === 'ALL') return true;
  const inv = resolveNodeFinancialProfile(node);
  if (!inv) return false;

  switch (filter) {
    case 'HIGH_MARGIN':
      return inv.grossMarginPct >= 50;
    case 'CUSTOMER_CONCENTRATION':
      return Boolean(inv.highConcentrationCustomer);
    case 'ENTITY_LIST':
      return inv.geopoliticalStatus === 'ENTITY_LIST';
    case 'EXPORT_CONTROLLED':
      return inv.geopoliticalStatus === 'EXPORT_CONTROLLED';
    case 'CHIPS_ACT_BENEFICIARY':
      return inv.geopoliticalStatus === 'CHIPS_ACT_BENEFICIARY';
    default:
      return true;
  }
}
