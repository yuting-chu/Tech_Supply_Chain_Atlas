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
  grossMarginPct: number;      // 毛利率 (%)
  operatingMarginPct: number;  // 營業利益率 (%)
  rdIntensityPct: number;      // 研發費用佔營收比 (%)
  inventoryDays?: number | null; // 存貨週轉天數 DIO
  capexIntensityPct?: number | null; // 資本支出強度 (%)
  moatTier: MoatTier; // 護城河等級
  moatType: string;            // 護城河核心來源 (如: 專利壟斷/高轉換成本/網絡效應/無形資產)
  highConcentrationCustomer?: HighConcentrationCustomer;
  geopoliticalStatus: GeopoliticalStatus;
  geopoliticalNote?: string;
  capexCyclicality: CapexCyclicality; // 資本支出週期敏感度
  entityScope?: EntityScope;
  segmentRevenueRatio?: number;
  dataSource?: string;
  fiscalPeriod?: string | null;
  sourceNote?: string | null;
}

/**
 * 單一真相財務畫像解析器 (Single Source of Truth Resolver)
 * 優先採用後端 SQLite companies 表 API 回傳之真實財報 (node.financial_profile)，
 * 僅在離線降級模式時回退至靜態 INVESTOR_PROFILES。
 */
export function resolveNodeFinancialProfile(node?: AtlasNode | null): CompanyFinancialProfile | null {
  if (!node) return null;

  const fp = node.financial_profile;
  if (fp) {
    return {
      nodeId: node.id,
      ticker: fp.ticker || node.metadata?.ticker || 'PRIVATE',
      exchange: fp.exchange,
      annualRevenueUsdBil: fp.annual_revenue_usd_bil,
      marketCapUsdBil: fp.market_cap_usd_bil,
      grossMarginPct: fp.gross_margin_pct,
      operatingMarginPct: fp.operating_margin_pct,
      rdIntensityPct: fp.rd_intensity_pct,
      inventoryDays: fp.inventory_days,
      capexIntensityPct: fp.capex_intensity_pct,
      moatTier: fp.moat_tier || 'NARROW_MOAT',
      moatType: fp.moat_type || '半導體供應鏈關鍵技術壁壘',
      highConcentrationCustomer: fp.high_concentration_customer || undefined,
      geopoliticalStatus: fp.geopolitical_status || 'CLEAN',
      geopoliticalNote: fp.geopolitical_note || undefined,
      capexCyclicality: fp.capex_cyclicality || 'MEDIUM',
      entityScope: fp.entity_scope || 'CONSOLIDATED',
      segmentRevenueRatio: fp.segment_revenue_ratio ?? 1.0,
      dataSource: fp.data_source,
      fiscalPeriod: fp.fiscal_period,
      sourceNote: fp.source_note,
    };
  }

  return INVESTOR_PROFILES[node.id] || null;
}

export const INVESTOR_PROFILES: Record<string, CompanyFinancialProfile> = {
  // --- L1 材料 ---
  COMP_SHIN_ETSU: {
    nodeId: 'COMP_SHIN_ETSU',
    ticker: '4063.T',
    grossMarginPct: 38.5,
    operatingMarginPct: 29.2,
    rdIntensityPct: 4.8,
    moatTier: 'WIDE_MOAT',
    moatType: '高純度單晶長晶技術與極低缺陷率製程專利',
    geopoliticalStatus: 'CLEAN',
    capexCyclicality: 'HIGH',
  },
  COMP_JSR: {
    nodeId: 'COMP_JSR',
    ticker: '4185.T',
    grossMarginPct: 35.0,
    operatingMarginPct: 18.5,
    rdIntensityPct: 8.2,
    moatTier: 'WIDE_MOAT',
    moatType: 'EUV 光阻劑化學配方獨占 (日本官民基金 JIC 國有化收購)',
    geopoliticalStatus: 'EXPORT_CONTROLLED',
    geopoliticalNote: '日本對高階半導體材料維持出口審查限制',
    capexCyclicality: 'MEDIUM',
  },
  COMP_STELLA_CHEMIFA: {
    nodeId: 'COMP_STELLA_CHEMIFA',
    ticker: '4109.T',
    grossMarginPct: 32.0,
    operatingMarginPct: 15.0,
    rdIntensityPct: 5.5,
    moatTier: 'WIDE_MOAT',
    moatType: '12N (99.9999999999%) 超純氟化氫全球壟斷',
    geopoliticalStatus: 'EXPORT_CONTROLLED',
    capexCyclicality: 'MEDIUM',
  },

  // --- L2 設備 ---
  COMP_ASML: {
    nodeId: 'COMP_ASML',
    ticker: 'ASML.AS',
    grossMarginPct: 51.3,
    operatingMarginPct: 31.8,
    rdIntensityPct: 15.2,
    moatTier: 'WIDE_MOAT',
    moatType: 'EUV 微影技術全球 100% 獨占、數十年供應鏈生態鎖定',
    geopoliticalStatus: 'EXPORT_CONTROLLED',
    geopoliticalNote: '受荷蘭及美國 FDPR 管制，全面禁止向特定國家出口 EUV 及先進 DUV 機台',
    capexCyclicality: 'HIGH',
  },
  COMP_CARL_ZEISS: {
    nodeId: 'COMP_CARL_ZEISS',
    ticker: 'PRIVATE',
    grossMarginPct: 58.0,
    operatingMarginPct: 34.0,
    rdIntensityPct: 16.5,
    moatTier: 'WIDE_MOAT',
    moatType: '極紫外反射光學鏡頭原子級拋光絕對壁壘 (ASML 獨家夥伴)',
    geopoliticalStatus: 'EXPORT_CONTROLLED',
    capexCyclicality: 'HIGH',
  },
  COMP_LASERTEC: {
    nodeId: 'COMP_LASERTEC',
    ticker: '6920.T',
    grossMarginPct: 56.5,
    operatingMarginPct: 40.2,
    rdIntensityPct: 11.0,
    moatTier: 'WIDE_MOAT',
    moatType: 'EUV 空白光罩內部缺陷檢測機 (ACTIS) 全球 100% 獨家',
    geopoliticalStatus: 'EXPORT_CONTROLLED',
    capexCyclicality: 'HIGH',
  },
  COMP_APPLIED_MATERIALS: {
    nodeId: 'COMP_APPLIED_MATERIALS',
    ticker: 'AMAT',
    grossMarginPct: 47.5,
    operatingMarginPct: 29.5,
    rdIntensityPct: 11.2,
    moatTier: 'WIDE_MOAT',
    moatType: '最廣泛的半導體材料工程專利組合 (ALD/PVD/CMP)',
    geopoliticalStatus: 'EXPORT_CONTROLLED',
    geopoliticalNote: '受到美國 BIS 實體清單嚴格出貨管制',
    capexCyclicality: 'HIGH',
  },
  COMP_KLA: {
    nodeId: 'COMP_KLA',
    ticker: 'KLAC',
    grossMarginPct: 61.5,
    operatingMarginPct: 39.8,
    rdIntensityPct: 14.5,
    moatTier: 'WIDE_MOAT',
    moatType: '晶圓光學缺陷量測與製程控制全球 55% 市佔',
    geopoliticalStatus: 'EXPORT_CONTROLLED',
    capexCyclicality: 'HIGH',
  },

  // --- L3 EDA / IP ---
  COMP_ARM: {
    nodeId: 'COMP_ARM',
    ticker: 'ARM',
    grossMarginPct: 95.5,
    operatingMarginPct: 28.5,
    rdIntensityPct: 42.0,
    moatTier: 'WIDE_MOAT',
    moatType: '智慧型手機 >99% 架構壟斷，巨額授權金與權利金雙向飛輪',
    geopoliticalStatus: 'EXPORT_CONTROLLED',
    capexCyclicality: 'LOW',
  },
  COMP_SYNOPSYS: {
    nodeId: 'COMP_SYNOPSYS',
    ticker: 'SNPS',
    grossMarginPct: 80.5,
    operatingMarginPct: 35.2,
    rdIntensityPct: 32.5,
    moatTier: 'WIDE_MOAT',
    moatType: '先進製程邏輯合成與物理驗證標準簽核工具壁壘',
    geopoliticalStatus: 'EXPORT_CONTROLLED',
    geopoliticalNote: '3nm/2nm 先進 EDA 軟體列入出口管制限制清單',
    capexCyclicality: 'LOW',
  },
  COMP_CADENCE: {
    nodeId: 'COMP_CADENCE',
    ticker: 'CDNS',
    grossMarginPct: 89.2,
    operatingMarginPct: 42.0,
    rdIntensityPct: 30.8,
    moatTier: 'WIDE_MOAT',
    moatType: '類比晶片設計與硬體模擬器 (Palladium) 軟體護城河',
    geopoliticalStatus: 'EXPORT_CONTROLLED',
    capexCyclicality: 'LOW',
  },

  // --- L4 IC 設計 ---
  COMP_NVIDIA: {
    nodeId: 'COMP_NVIDIA',
    ticker: 'NVDA',
    grossMarginPct: 75.1,
    operatingMarginPct: 62.5,
    rdIntensityPct: 11.5,
    moatTier: 'WIDE_MOAT',
    moatType: 'CUDA 軟體開發者生態與 NVLink 超高互連帶寬硬體護城河',
    geopoliticalStatus: 'EXPORT_CONTROLLED',
    geopoliticalNote: '高算力 AI 晶片 (A100/H100/B200) 受美國商務部 TPP 算力上限全面管制',
    capexCyclicality: 'MEDIUM',
  },
  COMP_BROADCOM: {
    nodeId: 'COMP_BROADCOM',
    ticker: 'AVGO',
    grossMarginPct: 74.2,
    operatingMarginPct: 58.0,
    rdIntensityPct: 14.2,
    moatTier: 'WIDE_MOAT',
    moatType: '資料中心 51.2T 高速交換晶片專利與雲端 ASIC 客製化領導地位',
    geopoliticalStatus: 'CLEAN',
    capexCyclicality: 'LOW',
  },
  COMP_QUALCOMM: {
    nodeId: 'COMP_QUALCOMM',
    ticker: 'QCOM',
    grossMarginPct: 56.2,
    operatingMarginPct: 30.5,
    rdIntensityPct: 22.0,
    moatTier: 'WIDE_MOAT',
    moatType: '3G/4G/5G 通訊標準必要專利 (SEP) 授權抽成模式',
    geopoliticalStatus: 'CLEAN',
    capexCyclicality: 'MEDIUM',
  },

  // --- L5 晶圓代工 ---
  COMP_TSMC: {
    nodeId: 'COMP_TSMC',
    ticker: '2330.TW',
    grossMarginPct: 55.3,
    operatingMarginPct: 43.5,
    rdIntensityPct: 8.5,
    moatTier: 'WIDE_MOAT',
    moatType: '先進製程良率學習曲線、開放創新平台 (OIP) 與 CoWoS 先進封裝生態',
    highConcentrationCustomer: {
      customerName: '蘋果 (Apple)',
      exposurePct: 23.0,
      riskNote: '第一大客戶貢獻逾兩成營收，但因技術獨占轉嫁能力極強',
    },
    geopoliticalStatus: 'CHIPS_ACT_BENEFICIARY',
    geopoliticalNote: '美國晶片法案與台積電亞利桑那廠補貼，身處地緣政治地表最關鍵中樞',
    capexCyclicality: 'HIGH',
  },
  COMP_SMIC: {
    nodeId: 'COMP_SMIC',
    ticker: '0981.HK',
    grossMarginPct: 20.5,
    operatingMarginPct: 8.2,
    rdIntensityPct: 10.5,
    moatTier: 'NARROW_MOAT',
    moatType: '中國境內晶片自給率政策支持與成熟製程產能',
    geopoliticalStatus: 'ENTITY_LIST',
    geopoliticalNote: '名列美國商務部實體清單 (Entity List)，禁止取得美國技術設備',
    capexCyclicality: 'HIGH',
  },

  // --- L6 先進封裝與載板 ---
  COMP_ASE_GROUP: {
    nodeId: 'COMP_ASE_GROUP',
    ticker: '3711.TW',
    grossMarginPct: 16.5,
    operatingMarginPct: 7.2,
    rdIntensityPct: 4.2,
    moatTier: 'NARROW_MOAT',
    moatType: '全球最大 OSAT 產能規模經濟與 VIPack 先進封裝平台',
    geopoliticalStatus: 'CLEAN',
    capexCyclicality: 'MEDIUM',
  },
  COMP_UNIMICRON: {
    nodeId: 'COMP_UNIMICRON',
    ticker: '3037.TW',
    grossMarginPct: 24.5,
    operatingMarginPct: 12.8,
    rdIntensityPct: 5.5,
    moatTier: 'NARROW_MOAT',
    moatType: '大尺寸高層數 ABF 載板技術與台積電/NVIDIA 認證產能',
    geopoliticalStatus: 'CLEAN',
    capexCyclicality: 'HIGH',
  },

  // --- L7 關鍵零組件與散熱 ---
  COMP_SK_HYNIX: {
    nodeId: 'COMP_SK_HYNIX',
    ticker: '000660.KS',
    grossMarginPct: 39.5,
    operatingMarginPct: 24.0,
    rdIntensityPct: 9.8,
    moatTier: 'WIDE_MOAT',
    moatType: 'HBM3e 先進 MR-MUF 封裝技術優勢與 NVIDIA 獨家主供合約',
    highConcentrationCustomer: {
      customerName: '輝達 (NVIDIA)',
      exposurePct: 45.0,
      riskNote: 'AI 伺服器 HBM 記憶體高度仰賴 NVIDIA 單一需求訂單',
    },
    geopoliticalStatus: 'CLEAN',
    capexCyclicality: 'HIGH',
  },
  COMP_DELTA_ELEC: {
    nodeId: 'COMP_DELTA_ELEC',
    ticker: '2308.TW',
    grossMarginPct: 30.2,
    operatingMarginPct: 11.5,
    rdIntensityPct: 8.8,
    moatTier: 'WIDE_MOAT',
    moatType: 'AI 伺服器鈦金級大功率電源轉換效率 (>97.5%) 專利群',
    geopoliticalStatus: 'CLEAN',
    capexCyclicality: 'LOW',
  },
  COMP_KING_SLIDE: {
    nodeId: 'COMP_KING_SLIDE',
    ticker: '2059.TW',
    grossMarginPct: 58.5,
    operatingMarginPct: 48.0,
    rdIntensityPct: 6.2,
    moatTier: 'WIDE_MOAT',
    moatType: 'AI 高負載伺服器機櫃專利導軌全球 >80% 絕對壟斷',
    geopoliticalStatus: 'CLEAN',
    capexCyclicality: 'MEDIUM',
  },
  COMP_LARGAN: {
    nodeId: 'COMP_LARGAN',
    ticker: '3008.TW',
    grossMarginPct: 52.8,
    operatingMarginPct: 41.2,
    rdIntensityPct: 8.5,
    moatTier: 'WIDE_MOAT',
    moatType: '智慧型手機旗艦潛望鏡頭塑膠射出鏡片專利壁壘',
    highConcentrationCustomer: {
      customerName: '蘋果 (Apple)',
      exposurePct: 40.0,
      riskNote: 'iPhone 長焦鏡頭訂單份額波動直接連動季度營收',
    },
    geopoliticalStatus: 'CLEAN',
    capexCyclicality: 'MEDIUM',
  },

  // --- L8 系統整合、EMS 與雲端 ---
  COMP_FOXCONN: {
    nodeId: 'COMP_FOXCONN',
    ticker: '2317.TW',
    grossMarginPct: 6.4,
    operatingMarginPct: 2.9,
    rdIntensityPct: 1.8,
    moatTier: 'NARROW_MOAT',
    moatType: '全球無可比擬的垂直整合製造規模與百萬員工排產動員力',
    highConcentrationCustomer: {
      customerName: '蘋果 (Apple)',
      exposurePct: 50.0,
      riskNote: 'iPhone 組裝業務佔營收半壁江山，高度受終端消費景氣影響',
    },
    geopoliticalStatus: 'CLEAN',
    capexCyclicality: 'LOW',
  },
  COMP_WIWYNN: {
    nodeId: 'COMP_WIWYNN',
    ticker: '6669.TW',
    grossMarginPct: 10.8,
    operatingMarginPct: 8.5,
    rdIntensityPct: 2.2,
    moatTier: 'NARROW_MOAT',
    moatType: '純白牌雲端伺服器 (Direct ODM) 直供商業模式',
    highConcentrationCustomer: {
      customerName: 'Meta',
      exposurePct: 52.0,
      riskNote: '單一客戶 Meta 資本支出波動將對營收產生長鞭放大震盪',
    },
    geopoliticalStatus: 'CLEAN',
    capexCyclicality: 'HIGH',
  },
  COMP_MICROSOFT: {
    nodeId: 'COMP_MICROSOFT',
    ticker: 'MSFT',
    grossMarginPct: 69.8,
    operatingMarginPct: 44.5,
    rdIntensityPct: 12.0,
    moatTier: 'WIDE_MOAT',
    moatType: '企業級 Windows/Office 生態系與 Azure 雲端 AI 平台網絡效應',
    geopoliticalStatus: 'CLEAN',
    capexCyclicality: 'LOW',
  },
  COMP_APPLE: {
    nodeId: 'COMP_APPLE',
    ticker: 'AAPL',
    grossMarginPct: 46.2,
    operatingMarginPct: 31.5,
    rdIntensityPct: 7.8,
    moatTier: 'WIDE_MOAT',
    moatType: 'iOS 封閉軟硬體整合生態、極高用戶轉換成本與品牌定價權',
    geopoliticalStatus: 'CLEAN',
    capexCyclicality: 'LOW',
  },
};
