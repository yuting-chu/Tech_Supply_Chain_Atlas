export type MajorCategory =
  | 'EE_CS'
  | 'MATERIALS_PHYSICS'
  | 'MECHANICAL_THERMAL'
  | 'CHEMISTRY'
  | 'ECONOMICS_FINANCE'
  | 'BUSINESS_MGMT'
  | 'LIBERAL_ARTS_COMMS'
  | 'LAW_TRADE_COMPLIANCE';

export interface MajorInfo {
  code: MajorCategory;
  name_zh: string;
  shortName: string;
  icon: string;
  group: 'STEM' | 'HUMANITIES_BIZ';
  description: string;
  primaryLayers: number[]; // 主要對應層級
}

export const MAJOR_CATEGORIES: Record<MajorCategory, MajorInfo> = {
  EE_CS: {
    code: 'EE_CS',
    name_zh: '電機 / 電子 / 資工',
    shortName: '電機/資工',
    icon: 'Cpu',
    group: 'STEM',
    description: '掌控演算法、數位/類比電路設計、EDA 工具研發與軟韌體生態系統。',
    primaryLayers: [3, 4, 8],
  },
  MATERIALS_PHYSICS: {
    code: 'MATERIALS_PHYSICS',
    name_zh: '材料 / 物理 / 奈米',
    shortName: '材料/物理',
    icon: 'Atom',
    group: 'STEM',
    description: '深入晶格結構、缺陷物理、原子級沉積與微影量子效應，晶圓廠與材料商之核心。',
    primaryLayers: [1, 2, 5, 6],
  },
  MECHANICAL_THERMAL: {
    code: 'MECHANICAL_THERMAL',
    name_zh: '機械 / 機電 / 熱流',
    shortName: '機械/熱流',
    icon: 'Cog',
    group: 'STEM',
    description: '精通伺服器液冷散熱、重載結構導軌、高精密曝光機真空機構與自動化設備。',
    primaryLayers: [2, 7, 8],
  },
  CHEMISTRY: {
    code: 'CHEMISTRY',
    name_zh: '化學 / 化工 / 高分子',
    shortName: '化學/化工',
    icon: 'FlaskConical',
    group: 'STEM',
    description: '專精於 EUV 光阻分子合成、超高純度特氣精餾、CMP 研磨液與先進絕緣膜 (ABF)。',
    primaryLayers: [1, 5, 6],
  },
  ECONOMICS_FINANCE: {
    code: 'ECONOMICS_FINANCE',
    name_zh: '經濟 / 財務金融 / 計量分析',
    shortName: '經濟/財金',
    icon: 'TrendingUp',
    group: 'HUMANITIES_BIZ',
    description: '建立半導體景氣循環模型、矽晶圓與晶片庫存牛鞭效應計量預測、晶圓代工動態定價與產能競標博弈、科技投資人關係 (IR) 與 CapEx 估值。',
    primaryLayers: [4, 5, 8],
  },
  BUSINESS_MGMT: {
    code: 'BUSINESS_MGMT',
    name_zh: '企管 / 國貿 / 運籌供應鏈',
    shortName: '商管/供應鏈',
    icon: 'Briefcase',
    group: 'HUMANITIES_BIZ',
    description: '掌控全球百億美元採購運籌 (GSM)、晶片產能調度、跨國物流、科技硬體產品經理 (PM) 與 B2B 大客戶技術業務。',
    primaryLayers: [1, 2, 5, 7, 8],
  },
  LIBERAL_ARTS_COMMS: {
    code: 'LIBERAL_ARTS_COMMS',
    name_zh: '外語 / 傳播 / 人文社會',
    shortName: '外文/傳播',
    icon: 'Globe',
    group: 'HUMANITIES_BIZ',
    description: '深耕跨國科技公關 (Tech PR)、跨國技術文件撰寫 (Technical Writing)、海外晶圓廠 (美歐日) 跨文化人力資源組織與在地公共關係。',
    primaryLayers: [2, 5, 8],
  },
  LAW_TRADE_COMPLIANCE: {
    code: 'LAW_TRADE_COMPLIANCE',
    name_zh: '法律 / 智財 / 貿易管制',
    shortName: '法律/合規',
    icon: 'Shield',
    group: 'HUMANITIES_BIZ',
    description: '專研美中出口管制法規 (BIS / FDPR)、實體清單合規審查、全球半導體專利池佈局、跨國智財侵權訴訟與外人投資 (CFIUS) 審查。',
    primaryLayers: [2, 3, 4, 5, 8],
  },
};

export const MAJOR_LAYER_ROLES: Record<MajorCategory, Record<number, string>> = {
  ECONOMICS_FINANCE: {
    1: '原物料避險/計量定價',
    2: '機台CapEx/折舊模型',
    3: 'IP權利金/授權賽局',
    4: 'IC成本拆解/產能配額',
    5: '景氣計量/CapEx估值',
    6: '先進封裝BOM成本分析',
    7: '零組件合約/階梯定價',
    8: 'IR/總經戰略財務',
  },
  BUSINESS_MGMT: {
    1: '原物料全球採購 (GSM)',
    2: '高階設備供應商開發',
    3: 'EDA商務授權與銷售',
    4: '晶片產品經理 (PM)',
    5: '晶圓產能全球採購運籌',
    6: '封測產能調配與外包',
    7: '關鍵零組件大宗採購',
    8: '雲端資料中心GSM採購',
  },
  LIBERAL_ARTS_COMMS: {
    1: '原物料跨國合約翻譯',
    2: '歐美日技術手冊本地化',
    3: '國際智財跨文化溝通',
    4: '科技英文行銷/傳播',
    5: '海外廠跨文化管理/PR',
    6: '跨國技術文件管理',
    7: '國際大客戶商務溝通',
    8: '全球科技公關 (Tech PR)',
  },
  LAW_TRADE_COMPLIANCE: {
    1: '跨國化學品管制合規',
    2: '美荷日設備出口管制',
    3: 'IP專利池與交叉授權',
    4: 'IC架構智財侵權防禦',
    5: 'BIS/FDPR實體清單審查',
    6: '先進封裝專利交叉合規',
    7: '伺服器零組件專利訴訟',
    8: '跨國反壟斷/CFIUS審查',
  },
  EE_CS: {
    1: '自動化控制工程師',
    2: '微影/量測控制演算法',
    3: 'EDA圖論演算法/IP驗證',
    4: '數位IC架構/CUDA核心',
    5: '製程電性WAT/良率分析',
    6: '先進封裝測試演算法',
    7: '伺服器大功率數位電源',
    8: 'AI伺服器系統硬體架構',
  },
  MATERIALS_PHYSICS: {
    1: '單晶矽提拉/缺陷物理',
    2: '微影光學塗層/薄膜',
    3: '電晶體元件物理模型',
    4: '先進奈米微觀物理',
    5: '微影黃光/原子級沉積',
    6: '異質整合晶粒界面物理',
    7: '高頻磁性與散熱材料',
    8: '整機電磁屏蔽/高頻材料',
  },
  MECHANICAL_THERMAL: {
    1: '長晶熱場流體力學',
    2: '極紫外微影真空機構',
    3: '封裝熱應力數值分析',
    4: '晶片散熱架構設計',
    5: '晶圓傳送機械手臂自動化',
    6: 'ABF載板翹曲應力控制',
    7: '伺服器液冷板/重載滑軌',
    8: '整櫃式液冷機電整合',
  },
  CHEMISTRY: {
    1: 'EUV光阻高分子合成',
    2: '電漿化學氣相沉積 (CVD)',
    3: '化學計量模擬工具',
    4: '低介電材料化學特性',
    5: '薄膜蝕刻/CMP研磨化學',
    6: '載板微孔微盲孔電鍍',
    7: '液冷冷卻液化學穩定性',
    8: '無鉛綠色製程化學',
  },
};

export function getMajorRoleLabel(major: MajorCategory, layerId: number): string {
  return MAJOR_LAYER_ROLES[major]?.[layerId] || '半導體專業職位';
}

export interface CareerRole {
  title: string;
  discipline: '理工核心' | '商管/經濟' | '商管/供應鏈' | '文院/外語' | '法政/合規';
  description: string;
  requiredSkills: string[];
}

export interface LayerCareerProfile {
  layerId: number;
  layerName: string;
  salaryTier: string;
  workLifeBalance: string;
  targetMajors: MajorCategory[];
  representativeRoles: CareerRole[];
  growthMoat: string; // 職業技能護城河
}

export const LAYER_CAREER_PROFILES: Record<number, LayerCareerProfile> = {
  1: {
    layerId: 1,
    layerName: '上游基礎材料與特種化學品',
    salaryTier: 'Tier 2 (優渥分紅/高年薪)',
    workLifeBalance: '責任制/彈性外商',
    targetMajors: ['CHEMISTRY', 'MATERIALS_PHYSICS', 'BUSINESS_MGMT', 'ECONOMICS_FINANCE'],
    representativeRoles: [
      {
        title: '高分子光阻合成研發工程師 (R&D Chemist)',
        discipline: '理工核心',
        description: '開發 EUV/ArF 極紫外光感光聚合物，控制光酸產生劑 (PAG) 分子純度。',
        requiredSkills: ['高分子化學', '有機合成', 'NMR/GPC 分析儀器', '無塵室操作'],
      },
      {
        title: '晶體生長與缺陷物理工程師 (Crystal Growth Engineer)',
        discipline: '理工核心',
        description: '控制 12 吋單晶矽錠提拉過程中的熱場與氧含量，抑制微小晶格缺陷。',
        requiredSkills: ['固態物理', '熱傳導模擬', '長晶爐操作', 'X射線繞射 (XRD)'],
      },
      {
        title: '特用化學品原物料全球採購經理 (Raw Materials SCM Manager)',
        discipline: '商管/供應鏈',
        description: '掌控矽礦石、特化前驅體、螢石等稀缺原物料的跨國採購與長期供貨合約。',
        requiredSkills: ['戰略採購 (GSM)', '供應商評鑑', '大宗商品進出口合約', '物料清單成本分析'],
      },
      {
        title: '大宗化學品與能源期貨避險計量分析師 (Commodities Hedging Analyst)',
        discipline: '商管/經濟',
        description: '建立大宗化工原料與電價波動計量模型，執行金融衍生性商品避險與合約成本定價。',
        requiredSkills: ['計量經濟學', '期貨避險模型', '時間序列分析', '成本效益敏感度分析'],
      },
    ],
    growthMoat: '材料配方屬高壁壘「隱形知識」，且大宗化學特氣面臨地緣壟斷與價格震盪，計量避險合約與原物料供應鏈談判至關重要。',
  },
  2: {
    layerId: 2,
    layerName: '製造設備、次系統與關鍵零組件',
    salaryTier: 'Tier 1 (頂級薪資/外商福利)',
    workLifeBalance: '責任制/彈性外商',
    targetMajors: ['MECHANICAL_THERMAL', 'MATERIALS_PHYSICS', 'EE_CS', 'LAW_TRADE_COMPLIANCE', 'LIBERAL_ARTS_COMMS', 'BUSINESS_MGMT'],
    representativeRoles: [
      {
        title: '微影/蝕刻客戶支援應用工程師 (Customer Support / FAE)',
        discipline: '理工核心',
        description: '常駐晶圓廠（如台積電），負責 ASML EUV 或 AMAT 設備安裝、調校與故障排除。',
        requiredSkills: ['真空系統', '光學校正', '電漿物理', '英文溝通表達', '客訴問題定位'],
      },
      {
        title: '極紫外光學設計工程師 (Optical Systems Engineer)',
        discipline: '理工核心',
        description: '設計 EUV 反射鏡片塗層與超精密表面形貌測量系統。',
        requiredSkills: ['波動光學', 'Zemax', '光學薄膜鍍膜', '精密機械控制'],
      },
      {
        title: '半導體設備出口管制與貿易合規主管 (Trade Compliance & Export Control Counsel)',
        discipline: '法政/合規',
        description: '解讀美荷日最新出口管制政策 (瓦聖納協定、美國 BIS 外國直接產品規則)，確保機台移機與服務合規。',
        requiredSkills: ['美中出口管制法規', '雙重用途技術審查', '國際經濟法', '合規架構審計'],
      },
      {
        title: '跨國設備技術手冊與培訓本地化專案經理 (Technical Localization & Training Lead)',
        discipline: '文院/外語',
        description: '負責歐美原廠高精密設備繁中/日語工程手冊在地化編纂，統籌跨國培訓與原廠工程團隊跨文化對接。',
        requiredSkills: ['科技跨國溝通', 'Technical Writing', '多語系專利/技術翻譯', '跨文化組織協調'],
      },
      {
        title: '全球供應商策略開發經理 (Strategic Sourcing Manager)',
        discipline: '商管/供應鏈',
        description: '管理曝光機與蝕刻機數千個高精密零組件的全球二階供應商 (Tier-2)，嚴控交期與良率。',
        requiredSkills: ['供應商評鑑 (Audit)', '商務條款談判', '前置時間 (Lead Time) 最佳化', '斷鏈風險評估'],
      },
    ],
    growthMoat: '全球先進設備由荷德美日巨頭寡占，跨國出口管制法規 (瓦聖納協定/BIS) 與多語系跨文化技術移轉具備極高不可替代性。',
  },
  3: {
    layerId: 3,
    layerName: '電子設計自動化 (EDA) 與矽智財 (IP)',
    salaryTier: 'Tier 1 (頂級薪資/外商福利)',
    workLifeBalance: '責任制/彈性外商',
    targetMajors: ['EE_CS', 'LAW_TRADE_COMPLIANCE', 'ECONOMICS_FINANCE', 'BUSINESS_MGMT'],
    representativeRoles: [
      {
        title: 'EDA 核心演算法工程師 (EDA Software R&D)',
        discipline: '理工核心',
        description: '研發數十億電晶體的自動佈局佈線 (Place & Route) 與靜態時序分析 (STA) 引擎。',
        requiredSkills: ['C++17/20', '圖論與最佳化演算法', '計算幾何', '平行運算 (OpenMP)'],
      },
      {
        title: '高速介面 IP 設計驗證工程師 (Digital IP Verification)',
        discipline: '理工核心',
        description: '開發符合 PCIe 6.0/7.0 或 UCIe Chiplet 標準的數位實體層驗證模型。',
        requiredSkills: ['SystemVerilog', 'UVM 驗證方法論', 'Python腳本', '協定解碼'],
      },
      {
        title: '矽智財專利池佈局與交叉授權法務律師 (IP Patent & Licensing Counsel)',
        discipline: '法政/合規',
        description: '主導 ARM 架構或高速介面 IP 的全球專利池佈局，談判跨國交叉授權 (Cross-Licensing) 與防禦性專利聯盟。',
        requiredSkills: ['半導體專利法', '軟體智財侵權訴訟', '版稅合約起草', '美國專利局 (USPTO) 審查流程'],
      },
      {
        title: '矽智財授權權利金定價與估值模型師 (IP Royalty Valuation & Pricing Modeler)',
        discipline: '商管/經濟',
        description: '設計按晶片顆數抽成 (Royalty per Chip) 與前期授權金 (Upfront License) 的計量賽局定價模型。',
        requiredSkills: ['計量經濟學', '產業組織理論 (IO)', '估值模型 (DCF)', '賽局理論談判'],
      },
    ],
    growthMoat: '既懂晶片底層物理又通高階圖論演算法，且 IP 商業模式的核心是專利保護與合約版稅定價，智財壁壘不可撼動。',
  },
  4: {
    layerId: 4,
    layerName: '晶片設計 (IC Design / Fabless)',
    salaryTier: 'Tier 1 (頂級薪資/外商福利)',
    workLifeBalance: '專案時程導向',
    targetMajors: ['EE_CS', 'ECONOMICS_FINANCE', 'BUSINESS_MGMT', 'LAW_TRADE_COMPLIANCE'],
    representativeRoles: [
      {
        title: '數位 IC 設計架構師 (Digital RTL Architect)',
        discipline: '理工核心',
        description: '將 AI 演算法或通訊演算法轉化為高效能硬體電路描述語言 (Verilog)。',
        requiredSkills: ['Verilog/SystemVerilog', '電腦架構學', '時序收斂 (Timing Closure)', '低功耗設計'],
      },
      {
        title: 'AI 算力編譯器與 CUDA 核心工程師 (Deep Learning Kernel Engineer)',
        discipline: '理工核心',
        description: '針對 Blackwell/Hopper GPU 撰寫底層 Tensor Core 組合語言與算子最佳化。',
        requiredSkills: ['CUDA C++', 'PyTorch 算子開發', '分散式通訊 (NCCL)', 'GPU 記憶體拓撲'],
      },
      {
        title: '晶圓投片產能配額規劃與動態定價師 (Wafer Capacity & Pricing Strategist)',
        discipline: '商管/經濟',
        description: '評估晶圓代工廠 (如台積電) 報價，結合終端伺服器與消費晶片需求彈性，進行動態毛利率試算與投片排程。',
        requiredSkills: ['計量需求預測', '彈性分析 (Elasticity)', '損益平衡模型', '台積電投片商務流程'],
      },
      {
        title: 'IC 設計外包晶圓代工成本與毛利率分析師 (Fabless Pricing & Financial Analyst)',
        discipline: '商管/經濟',
        description: '追蹤先進製程每顆裸晶 (Die) 成本、CoWoS 封裝良率損失對毛利率的衝擊，提供定價與投資決策。',
        requiredSkills: ['財務管理', '晶圓每片成本模型 (Cost per Good Die)', '毛利率敏感度分析', '財報分析'],
      },
      {
        title: '晶片產品經理 (Silicon Product Manager / PM)',
        discipline: '商管/供應鏈',
        description: '統籌晶片從客戶市場規格定義、研發時程 (Tape-out)、量產 (NPI) 到客戶端導入的全生命週期協調。',
        requiredSkills: ['跨功能團隊領導', '市場研究 (TAM/SAM)', '客戶需求轉換', '專案管理 (PMP)'],
      },
    ],
    growthMoat: '掌控全球科技軟硬體規格制定權，透過計量賽局模型平衡產能投片成本與毛利率，具備最高價值創造力。',
  },
  5: {
    layerId: 5,
    layerName: '晶圓代工與製造 (Foundry & IDM)',
    salaryTier: 'Tier 2 (優渥分紅/高年薪)',
    workLifeBalance: '高壓輪班/外商責任制',
    targetMajors: ['MATERIALS_PHYSICS', 'CHEMISTRY', 'EE_CS', 'MECHANICAL_THERMAL', 'ECONOMICS_FINANCE', 'BUSINESS_MGMT', 'LIBERAL_ARTS_COMMS', 'LAW_TRADE_COMPLIANCE'],
    representativeRoles: [
      {
        title: '製程整合工程師 (Process Integration Engineer / PIE)',
        discipline: '理工核心',
        description: '晶圓廠各模組火車頭，貫穿數千道工序，統籌電性參數與整體良率學習曲線。',
        requiredSkills: ['半導體元件物理', 'WAT 電性分析', '橫向跨部門協調', '失效分析 (FA)'],
      },
      {
        title: '微影黃光 / 薄膜蝕刻製程工程師 (Process Engineer / PE)',
        discipline: '理工核心',
        description: '負責特定生產線機台製程參數調校、配方 (Recipe) 開發與異常即時改善。',
        requiredSkills: ['DOE 實驗設計法', '統計製程管制 (SPC)', '機台故障診斷', '抗壓能力'],
      },
      {
        title: '半導體景氣循環與晶圓產能資本支出計量分析師 (Semiconductor Econometrician)',
        discipline: '商管/經濟',
        description: '運用總體計量模型預測全球半導體景氣循環、矽晶圓庫存去化週期與數百億美元 CapEx 投資回收期。',
        requiredSkills: ['計量經濟學 (VAR/ARIMA)', '資本預算模型 (CapEx/DCF)', '半導體景氣指標', '產業投入產出分析'],
      },
      {
        title: '全球供應鏈採購運籌經理 (Foundry Global Procurement Manager / GSM)',
        discipline: '商管/供應鏈',
        description: '主管先進製程化學品、特氣、晶圓矽片與設備備品全球供應鏈，鎖定獨家供貨 (Single Source) 備援策略。',
        requiredSkills: ['全球戰略採購', '供應鏈韌性建模', '單一來源備援策略', '跨國商業談判'],
      },
      {
        title: '海外廠區 (美歐日) 跨文化人力資源與公共關係專門 (Global Site People Partner & PR)',
        discipline: '文院/外語',
        description: '統籌台積電等大廠赴美國亞利桑那、日本熊本、德國德勒斯登設廠的跨文化管理、外派員工福利與在地政府公關。',
        requiredSkills: ['外語溝通 (英/日/德)', '跨文化組織心理學', '海外勞動法規', '企業公關傳播'],
      },
      {
        title: '地緣政治出口管制與外國直接產品規則法務 (FDPR & Trade Sanctions Counsel)',
        discipline: '法政/合規',
        description: '嚴格控管晶圓代工客戶投片清單，確保不違反美中各項晶片管制紅線與實體清單禁令。',
        requiredSkills: ['美國商務部 BIS 管制條款', '外國直接產品規則 (FDPR)', '客戶身份審查 (KYC)', '跨國法律合規'],
      },
    ],
    growthMoat: '晶圓代工是極限物理製造與數百億美元資本開支的終極結合；良率學習曲線、景氣循環預測與全球地緣政治溝通是三大核心護城河。',
  },
  6: {
    layerId: 6,
    layerName: '封裝與測試 (OSAT & Advanced Packaging)',
    salaryTier: 'Tier 2 (優渥分紅/高年薪)',
    workLifeBalance: '專案時程導向',
    targetMajors: ['MATERIALS_PHYSICS', 'MECHANICAL_THERMAL', 'CHEMISTRY', 'BUSINESS_MGMT', 'ECONOMICS_FINANCE'],
    representativeRoles: [
      {
        title: '2.5D/3D 先進封裝架構工程師 (Advanced Packaging R&D)',
        discipline: '理工核心',
        description: '研發 CoWoS 中介層 (Interposer)、晶片堆疊 (TSV) 與微凸塊 (Micro-bump) 製程。',
        requiredSkills: ['熱應力結構分析', 'ANSYS Mechanical', '異質整合介面', '可靠度測試'],
      },
      {
        title: '高階 IC 載板製程工程師 (ABF Substrate Engineer)',
        discipline: '理工核心',
        description: '開發大尺寸高層數載板之極細線寬線距 (L/S) 與層間盲孔雷射成孔。',
        requiredSkills: ['電鍍化學', '雷射微加工', '載板翹曲 (Warpage) 控制', '阻抗匹配'],
      },
      {
        title: '異質整合封測產能調度與外包專案經理 (OSAT Program & Subcontract Manager)',
        discipline: '商管/供應鏈',
        description: '調配封裝大廠與 IC 設計客戶的投片交期，協調晶圓廠凸塊 (Bumping) 與載板廠排程。',
        requiredSkills: ['外包專案管理', '供應鏈交期管制', '產能瓶頸排除', 'B2B 客戶關係'],
      },
      {
        title: '先進封裝物料成本分析師 (Packaging BOM Cost Engineer)',
        discipline: '商管/經濟',
        description: '分析 CoWoS 中介層、ABF 載板、散熱膠膜等昂貴物料佔封裝總成本之比重與良率敏感度。',
        requiredSkills: ['BOM 成本拆解', '成本會計', '良率損失財務模型', '採購價格談判支援'],
      },
    ],
    growthMoat: '後摩爾時代晶片效能躍升關鍵；需緊密串接晶圓廠、載板廠與下游系統代工的高維度排程能力。',
  },
  7: {
    layerId: 7,
    layerName: '關鍵零組件、被動元件與散熱次系統',
    salaryTier: 'Tier 2 (優渥分紅/高年薪)',
    workLifeBalance: '專案時程導向',
    targetMajors: ['MECHANICAL_THERMAL', 'EE_CS', 'BUSINESS_MGMT', 'ECONOMICS_FINANCE'],
    representativeRoles: [
      {
        title: 'AI 伺服器水冷散熱工程師 (Thermal/Liquid Cooling Engineer)',
        discipline: '理工核心',
        description: '設計 100kW+ 機櫃水冷板、分歧管 (Manifold) 流道與散熱液流阻壓降計算。',
        requiredSkills: ['計算流體力學 (CFD)', 'Flotherm / 6SigmaET', '熱管/均溫板 (VC)', '漏液防護設計'],
      },
      {
        title: '伺服器大功率電源研發工程師 (Power Electronics Engineer)',
        discipline: '理工核心',
        description: '研發 5.5kW / 10kW 鈦金級高密度電源轉換拓撲與碳化矽 (SiC) 驅動電路。',
        requiredSkills: ['LLC 諧振轉換', '磁性元件設計', '數位電源控制 (DSP)', 'EMI/EMC 防制'],
      },
      {
        title: '水冷快接頭與關鍵零組件大宗採購開發經理 (Component Sourcing Manager)',
        discipline: '商管/供應鏈',
        description: '開拓全球冷卻液分配器 (CDU)、快接頭 (UQD) 策略供應商，降低單一零組件斷料風險。',
        requiredSkills: ['全球關鍵件尋源', '交期談判', '供應商技術評估', '跨國合約法規'],
      },
      {
        title: '零組件長期供貨合約定價策略分析師 (Component Pricing Strategist)',
        discipline: '商管/經濟',
        description: '建立伺服器零組件市場價格走勢指標，評估大宗採購折扣幅度與階梯式降價合約條款。',
        requiredSkills: ['價格回歸分析', '成本拆解分析 (Should-Cost)', '大宗物料合約談判', '市場調研'],
      },
    ],
    growthMoat: 'AI 算力受制於散熱與電力物理瓶頸；零組件供應鏈的產能鎖定、規格客製與價格敏感度分析是高毛利泉源。',
  },
  8: {
    layerId: 8,
    layerName: '系統整合、EMS代工與終端雲端客戶',
    salaryTier: 'Tier 3 (系統代工) ~ Tier 1 (雲端外商)',
    workLifeBalance: '專案時程導向',
    targetMajors: ['EE_CS', 'MECHANICAL_THERMAL', 'BUSINESS_MGMT', 'ECONOMICS_FINANCE', 'LIBERAL_ARTS_COMMS', 'LAW_TRADE_COMPLIANCE'],
    representativeRoles: [
      {
        title: 'AI 伺服器系統架構師 (System Hardware Architect)',
        discipline: '理工核心',
        description: '負責 NVL72 整櫃式運算主機板、高速背板互聯與電源散熱整體機電整合。',
        requiredSkills: ['PCIe 6.0 / InfiniBand 高速匯流排', '訊號完整性 (SI/PI)', '伺服器架構', '系統整合驗證'],
      },
      {
        title: '雲端資料中心採購總監 (Cloud Infrastructure Global Supply Director)',
        discipline: '商管/供應鏈',
        description: '掌管北美四大雲端巨頭 (AWS/Microsoft/Google/Meta) 數百億美元伺服器與晶片採購配額。',
        requiredSkills: ['百億美元級採購運籌', '跨國供應商治理', '大宗物料清單談判', '全球交期調度'],
      },
      {
        title: '科技巨頭投資人關係與財務戰略分析師 (Investor Relations & Strategic Finance)',
        discipline: '商管/經濟',
        description: '撰寫法說會簡報、拆解 AI 資本支出 (CapEx) 投資回報率 (ROIC)，向外資法人溝通企業價值。',
        requiredSkills: ['公司理財', '財務模型建立 (DCF/LBO)', '投資人溝通 (IR)', '總體經濟敏感度分析'],
      },
      {
        title: '跨國反壟斷監管與歐盟 AI 法案合規總監 (Global Antitrust & AI Policy Counsel)',
        discipline: '法政/合規',
        description: '應對全球科技併購審查、雲端反壟斷指控與歐盟人工智慧法案 (EU AI Act) 合規要求。',
        requiredSkills: ['跨國反壟斷法', '外人直接投資 (CFIUS) 審查', '資料隱私與 AI 監管政策', '跨國訴訟協調'],
      },
      {
        title: '全球科技企業傳播與危機公關主管 (Global Tech PR & Corporate Affairs)',
        discipline: '文院/外語',
        description: '主導跨國科技巨頭對全球媒體的發言政策、ESG 永續發展報告編撰與地緣政治斷鏈危機溝通。',
        requiredSkills: ['國際科技公關 (Tech PR)', '危機傳播策略', '高階主管英文演說撰稿', '跨文化公共事務'],
      },
    ],
    growthMoat: '統籌全球數百億美元採購配額、跨國關稅法令應對、多國生產基地的龐大運籌與資本市場論述能力。',
  },
};
