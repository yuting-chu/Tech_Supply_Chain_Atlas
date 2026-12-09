import React from 'react';
import { AtlasNode, AtlasEdge, Layer, Subsector, AffectedNode, RelationType } from '../../types/atlas';
import { LAYER_CAREER_PROFILES, MajorCategory, MAJOR_CATEGORIES } from '../../data/careerData';
import { resolveNodeFinancialProfile } from '../../data/investorData';
import { formatNodeNames, getHHIBadgeStyle } from '../../utils/formatters';
import {
  X,
  ExternalLink,
  AlertTriangle,
  ArrowUpRight,
  ArrowDownRight,
  TrendingUp,
  Cpu,
  Zap,
  Briefcase,
  GraduationCap,
  Sparkles,
  DollarSign,
  ShieldAlert,
  ShieldCheck,
  Check,
  AlertCircle,
  BarChart3,
  Filter,
} from 'lucide-react';

interface DetailPanelProps {
  node: AtlasNode | null;
  layer: Layer | undefined;
  subsector?: Subsector | null;
  edges: AtlasEdge[];
  allNodes: AtlasNode[];
  onClose: () => void;
  onSelectNode: (node: AtlasNode) => void;
  onFilterSubsector?: (subsector: Subsector) => void;
  onTriggerShock?: (nodeId: string) => void;
  shockImpact?: AffectedNode;
  isCareerMode?: boolean;
  selectedMajor?: MajorCategory | 'ALL';
  isInvestorMode?: boolean;
}

export const DetailPanel: React.FC<DetailPanelProps> = ({
  node,
  layer,
  subsector,
  edges,
  allNodes,
  onClose,
  onSelectNode,
  onFilterSubsector,
  onTriggerShock,
  shockImpact,
  isCareerMode = false,
  selectedMajor = 'ALL',
  isInvestorMode = false,
}) => {
  if (!node) return null;

  const nodeMap = new Map(allNodes.map((n) => [n.id, n]));
  const invProfile = resolveNodeFinancialProfile(node);
  const resolvedSubsector = subsector || node.subsector || null;

  // 涵蓋物理供貨、技術/IP授權、共同研發三類標準有向關係 (上游供給者 -> 下游需求者)
  const FLOW_RELATIONS: RelationType[] = ['SUPPLIES_TO', 'LICENSES_TO', 'CO_DEVELOPS'];

  const relationBadge = (rel: RelationType) => {
    if (rel === 'LICENSES_TO') return '技術/IP授權';
    if (rel === 'CO_DEVELOPS') return '共同研發';
    return '物理供貨';
  };

  // 直接上游供給者 / 技術授權方 (誰供應或授權給當前節點)
  const directSuppliers = edges
    .filter(
      (e) =>
        e.target === node.id &&
        FLOW_RELATIONS.includes(e.relation_type)
    )
    .map((e) => {
      const srcId = e.source;
      return {
        supplier: nodeMap.get(srcId),
        edge: e,
      };
    })
    .filter((item) => item.supplier !== undefined);

  // 直接下游客戶 / 被授權方 / 共同開發客戶 (當前節點供應、授權或共研對象)
  const directCustomers = edges
    .filter(
      (e) =>
        e.source === node.id &&
        FLOW_RELATIONS.includes(e.relation_type)
    )
    .map((e) => {
      const tgtId = e.target;
      return {
        customer: nodeMap.get(tgtId),
        edge: e,
      };
    })
    .filter((item) => item.customer !== undefined);

  const meta = node.metadata || {};

  return (
    <aside className="w-96 bg-slate-900 border-l border-slate-800 flex flex-col h-full shadow-2xl z-20">
      {/* 頂部 Header */}
      <div className="p-4 border-b border-slate-800 flex items-start justify-between bg-slate-950/60">
        <div>
          <div className="flex items-center gap-2 mb-1">
            <span className="text-xs font-bold px-2 py-0.5 rounded bg-indigo-900/60 text-indigo-300 border border-indigo-700/50">
              L{node.layer_id} · {layer?.name_zh}
            </span>
            {(invProfile?.ticker || meta.ticker) && (
              <span className="text-xs font-mono px-1.5 py-0.5 bg-slate-800 text-slate-300 rounded">
                {invProfile?.ticker || meta.ticker}
              </span>
            )}
          </div>
          {(() => {
            const nodeNames = formatNodeNames(node);
            return (
              <>
                <h2 className="text-lg font-bold text-slate-100 flex items-center gap-2 flex-wrap">
                  <span>{nodeNames.zhName}</span>
                  {nodeNames.enShort && (
                    <span className="text-xs font-semibold text-sky-400 font-mono bg-sky-950/60 px-1.5 py-0.5 rounded border border-sky-800/60">
                      {nodeNames.enShort}
                    </span>
                  )}
                </h2>
                <p className="text-xs text-slate-400 font-medium mt-0.5">{node.name_en}</p>
              </>
            );
          })()}
        </div>
        <button
          onClick={onClose}
          className="p-1 hover:bg-slate-800 rounded-md text-slate-400 hover:text-slate-200"
        >
          <X className="w-5 h-5" />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto p-4 space-y-4">
        {/* 當前衝擊受損資訊 (若有模擬) */}
        {shockImpact && (
          <div className="p-3 rounded-lg bg-rose-950/40 border border-rose-800/80 text-xs space-y-1">
            <div className="flex items-center justify-between text-rose-300 font-bold">
              <span className="flex items-center gap-1.5">
                <Zap className="w-4 h-4 text-rose-400 animate-pulse" />
                {shockImpact.is_trigger ? '外生斷鏈衝擊源' : `連鎖受損 (${shockImpact.depth} 階下游)`}
              </span>
              <span className="font-mono text-sm text-rose-400">
                -{shockImpact.severity_pct}% 產能
              </span>
            </div>
            <div className="text-[11px] text-slate-400">
              累積前置時間延遲: <strong className="text-slate-200">{shockImpact.cumulative_lead_time_days} 天</strong>
            </div>
            {shockImpact.entity_scope === 'INTERNAL_DIVISION' ? (
              <div className="text-[11px] text-sky-300">
                內部晶片部門 (INTERNAL_DIVISION)：VAaR 設為 $0B 以避免與母公司重複計算
              </div>
            ) : (
              <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-[11px]">
                {shockImpact.value_added_loss_bil !== undefined && (
                  <span className="text-amber-400">
                    附加價值損失 (VAaR): <strong className="font-mono">${shockImpact.value_added_loss_bil.toFixed(2)} B</strong>
                  </span>
                )}
                {shockImpact.operating_profit_loss_bil !== undefined && (
                  <span className="text-rose-300">
                    營業利益風險 (OPaR): <strong className="font-mono">${shockImpact.operating_profit_loss_bil.toFixed(2)} B</strong>
                  </span>
                )}
                {shockImpact.revenue_at_risk_bil !== undefined && (
                  <span className="text-sky-300">
                    營收風險 (RevRisk): <strong className="font-mono">${shockImpact.revenue_at_risk_bil.toFixed(2)} B</strong>
                  </span>
                )}
              </div>
            )}
          </div>
        )}

        {/* 觸發衝擊按鈕 */}
        {onTriggerShock && (
          <button
            onClick={() => onTriggerShock(node.id)}
            className="w-full flex items-center justify-center gap-2 py-2 px-3 bg-rose-950/40 hover:bg-rose-900/60 border border-rose-800/60 rounded-lg text-rose-300 font-semibold text-xs transition-all shadow-sm"
          >
            <Zap className="w-3.5 h-3.5" />
            以此節點模擬斷鏈衝擊 (Simulate Shock)
          </button>
        )}

        {/* 計量與財務關鍵指標卡片 */}
        <div className="grid grid-cols-2 gap-2">
          <div className="bg-slate-950/60 border border-slate-800 p-3 rounded-lg">
            <span className="text-[11px] text-slate-400 block mb-1">全球市佔率</span>
            <div className="flex items-baseline gap-1">
              <span className="text-xl font-bold text-indigo-400 font-mono">
                {node.global_market_share_pct}%
              </span>
            </div>
          </div>
          <div className="bg-slate-950/60 border border-slate-800 p-3 rounded-lg">
            <span className="text-[11px] text-slate-400 block mb-1">替代彈性指標 (CES)</span>
            <div className="flex items-baseline gap-1">
              <span
                className={`text-xl font-bold font-mono ${
                  node.elasticity_score < 0.2
                    ? 'text-rose-400'
                    : 'text-emerald-400'
                }`}
              >
                {node.elasticity_score}
              </span>
              <span className="text-[10px] text-slate-500">
                {node.elasticity_score < 0.2 ? '(極度剛性)' : '(可替換)'}
              </span>
            </div>
          </div>
          {(invProfile?.marketCapUsdBil ?? meta.market_cap_bil) != null && (
            <div className="bg-slate-950/60 border border-slate-800 p-3 rounded-lg">
              <span className="text-[11px] text-slate-400 block mb-1">市值 (Market Cap)</span>
              <span className="text-sm font-bold text-slate-200 font-mono">
                ${Number(invProfile?.marketCapUsdBil ?? meta.market_cap_bil).toFixed(1)} B
              </span>
            </div>
          )}
          {meta.country && (
            <div className="bg-slate-950/60 border border-slate-800 p-3 rounded-lg">
              <span className="text-[11px] text-slate-400 block mb-1">總部管轄國</span>
              <span className="text-sm font-bold text-slate-200 font-mono">
                {meta.country}
              </span>
            </div>
          )}
        </div>

        {/* 次產業結構、HHI 市場集中度與卡脖子瓶頸卡片 */}
        {resolvedSubsector && (() => {
          const hhiStyle = getHHIBadgeStyle(resolvedSubsector.hhi_index);
          const hhiPct = Math.min(Math.max((resolvedSubsector.hhi_index / 10000) * 100, 4), 100);
          const companyOm = invProfile?.operatingMarginPct;
          const marginSpread =
            companyOm !== undefined && companyOm !== null
              ? companyOm - resolvedSubsector.avg_margin_pct
              : null;
          const chokepoints =
            resolvedSubsector.chokepoints && resolvedSubsector.chokepoints.length > 0
              ? resolvedSubsector.chokepoints
              : resolvedSubsector.description
              ? resolvedSubsector.description.split(';').map((s) => s.trim()).filter(Boolean)
              : [];

          return (
            <div className="p-3.5 rounded-xl bg-slate-950/75 border border-cyan-900/70 space-y-2.5">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 text-[11px] font-bold text-cyan-400">
                    <BarChart3 className="w-3.5 h-3.5 shrink-0" />
                    <span>次產業結構與 HHI 集中度</span>
                  </div>
                  <div className="text-xs font-bold text-slate-100 mt-0.5">
                    {resolvedSubsector.name_zh}
                  </div>
                  <div className="text-[10px] text-slate-400 font-mono truncate">
                    {resolvedSubsector.name_en} ({resolvedSubsector.code})
                  </div>
                </div>
                {onFilterSubsector && (
                  <button
                    type="button"
                    onClick={() => onFilterSubsector(resolvedSubsector)}
                    className="shrink-0 flex items-center gap-1 px-2 py-1 rounded-md bg-cyan-950/80 hover:bg-cyan-900/80 border border-cyan-700/70 text-[10px] font-semibold text-cyan-300 transition-colors"
                    title="在圖譜上聚焦此細分次產業之所有企業"
                  >
                    <Filter className="w-3 h-3" />
                    聚焦同業
                  </button>
                )}
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2 text-[11px] font-mono">
                  <span className="text-slate-400">HHI 赫芬達爾指數</span>
                  <div className="flex items-center gap-1.5">
                    <strong className="text-slate-100">
                      {Math.round(resolvedSubsector.hhi_index).toLocaleString()}
                    </strong>
                    <span className={`text-[9px] px-1.5 py-0.5 rounded border font-bold ${hhiStyle.badgeClass}`}>
                      {hhiStyle.shortLabel}
                    </span>
                  </div>
                </div>
                <div className="w-full h-1.5 rounded-full bg-slate-800 overflow-hidden">
                  <div
                    className={`h-full rounded-full ${hhiStyle.barClass}`}
                    style={{ width: `${hhiPct}%` }}
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2 text-[10px]">
                <div className="bg-slate-900/80 border border-slate-800 p-2 rounded-lg">
                  <span className="text-slate-400 block">次產業平均營益率</span>
                  <span className="text-xs font-bold font-mono text-emerald-400">
                    {resolvedSubsector.avg_margin_pct.toFixed(1)}%
                  </span>
                </div>
                <div className="bg-slate-900/80 border border-slate-800 p-2 rounded-lg">
                  <span className="text-slate-400 block">相對同業營益率溢價</span>
                  <span
                    className={`text-xs font-bold font-mono ${
                      marginSpread === null
                        ? 'text-slate-400'
                        : marginSpread >= 0
                        ? 'text-sky-300'
                        : 'text-rose-400'
                    }`}
                  >
                    {marginSpread === null
                      ? 'N/A'
                      : `${marginSpread >= 0 ? '+' : ''}${marginSpread.toFixed(1)} pp`}
                  </span>
                </div>
              </div>

              {chokepoints.length > 0 && (
                <div className="bg-slate-900/60 border border-slate-800/80 rounded-lg p-2 space-y-1">
                  <span className="text-[10px] font-semibold text-amber-300 block">
                    核心卡脖子技術瓶頸 (Chokepoints)
                  </span>
                  {chokepoints.map((cp, idx) => (
                    <div key={idx} className="text-[10px] text-slate-300 flex items-start gap-1.5 leading-relaxed">
                      <AlertTriangle className="w-3 h-3 text-amber-400 shrink-0 mt-0.5" />
                      <span>{cp}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          );
        })()}

        {/* 📈 投資人護城河、單一真相財務與曝險透視 */}
        {node && invProfile && (
          <div className={`p-3.5 rounded-xl border space-y-3 ${
            isInvestorMode
              ? 'bg-amber-950/30 border-amber-500/80 shadow-lg shadow-amber-950/50'
              : 'bg-slate-950/70 border-slate-800'
          }`}>
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <span className="flex items-center gap-1.5 text-xs font-bold text-amber-400">
                <DollarSign className="w-4 h-4" />
                財務與護城河評估
              </span>
              <span className={`text-[10px] font-mono px-2 py-0.5 rounded font-bold border ${
                invProfile.moatTier === 'WIDE_MOAT'
                  ? 'bg-amber-950 text-amber-300 border-amber-700'
                  : invProfile.moatTier === 'NARROW_MOAT'
                  ? 'bg-slate-800 text-slate-300 border-slate-700'
                  : 'bg-slate-900 text-slate-400 border-slate-700'
              }`}>
                {invProfile.moatTier === 'WIDE_MOAT'
                  ? '寬護城河 (Wide Moat)'
                  : invProfile.moatTier === 'NARROW_MOAT'
                  ? '窄護城河 (Narrow)'
                  : '競爭型 (No Moat)'}
              </span>
            </div>

            {/* 範疇隔離提示 (針對多角化集團與內部部門) */}
            {invProfile.entityScope && invProfile.entityScope !== 'CONSOLIDATED' && (
              <div className="text-[10px] px-2.5 py-1.5 rounded-lg bg-sky-950/40 border border-sky-800/70 text-sky-300 leading-relaxed">
                {invProfile.entityScope === 'INTERNAL_DIVISION' ? (
                  <>
                    <strong>範疇隔離 [INTERNAL_DIVISION]：</strong>
                    引用母公司合併財務比率供參考；衝擊附加價值權重設為 <strong className="font-mono">0%</strong>，杜絕與母公司重複計算。
                  </>
                ) : (
                  <>
                    <strong>業務部門口徑 [BUSINESS_UNIT]：</strong>
                    計量衝擊僅針對半導體/雲端部門營收佔比{' '}
                    <strong className="font-mono">{Math.round((invProfile.segmentRevenueRatio ?? 1) * 100)}%</strong>{' '}
                    {invProfile.segmentOperatingMarginPct != null ? (
                      <>
                        並採用年報部門利潤率 (部門 OM{' '}
                        <strong className="font-mono">{invProfile.segmentOperatingMarginPct.toFixed(1)}%</strong>；集團合併{' '}
                        <span className="font-mono">{invProfile.consolidatedOperatingMarginPct.toFixed(1)}%</span>)。
                      </>
                    ) : (
                      <>計算無偏附加價值損失。</>
                    )}
                  </>
                )}
              </div>
            )}

            {/* 財務三率網格 */}
            <div className="grid grid-cols-3 gap-2 text-center">
              <div className="bg-slate-900/90 border border-slate-800 p-2 rounded-lg">
                <span className="text-[10px] text-slate-400 block">毛利率</span>
                <span className={`text-sm font-bold font-mono ${invProfile.grossMarginPct < 0 ? 'text-rose-400' : 'text-emerald-400'}`}>
                  {invProfile.grossMarginPct.toFixed(1)}%
                </span>
              </div>
              <div className="bg-slate-900/90 border border-slate-800 p-2 rounded-lg">
                <span className="text-[10px] text-slate-400 block">營業利益率</span>
                <span className={`text-sm font-bold font-mono ${invProfile.operatingMarginPct < 0 ? 'text-rose-400' : 'text-indigo-400'}`}>
                  {invProfile.operatingMarginPct.toFixed(1)}%
                </span>
              </div>
              <div className="bg-slate-900/90 border border-slate-800 p-2 rounded-lg">
                <span className="text-[10px] text-slate-400 block">研發強度 (R&D)</span>
                <span className="text-sm font-bold font-mono text-amber-400">
                  {invProfile.rdIntensityPct.toFixed(1)}%
                </span>
              </div>
            </div>

            {/* 營收、DIO 存貨緩衝與資本支出強度 */}
            <div className="grid grid-cols-3 gap-2 text-center">
              <div className="bg-slate-900/70 border border-slate-800/80 p-2 rounded-lg">
                <span className="text-[10px] text-slate-400 block">年營收 (TTM)</span>
                <span className="text-xs font-bold font-mono text-slate-200">
                  {invProfile.annualRevenueUsdBil !== null && invProfile.annualRevenueUsdBil !== undefined
                    ? `$${invProfile.annualRevenueUsdBil.toFixed(2)}B`
                    : 'N/A'}
                </span>
              </div>
              <div className="bg-slate-900/70 border border-slate-800/80 p-2 rounded-lg">
                <span className="text-[10px] text-slate-400 block">存貨天數 (DIO)</span>
                <span className="text-xs font-bold font-mono text-sky-300">
                  {invProfile.inventoryDays !== null && invProfile.inventoryDays !== undefined
                    ? `${invProfile.inventoryDays.toFixed(0)} 天`
                    : 'N/A'}
                </span>
              </div>
              <div className="bg-slate-900/70 border border-slate-800/80 p-2 rounded-lg">
                <span className="text-[10px] text-slate-400 block">CapEx 強度</span>
                <span className="text-xs font-bold font-mono text-purple-300">
                  {invProfile.capexIntensityPct !== null && invProfile.capexIntensityPct !== undefined
                    ? `${invProfile.capexIntensityPct.toFixed(1)}%`
                    : 'N/A'}
                </span>
              </div>
            </div>

            {/* 護城河來源解讀 */}
            <div className="text-[11px] text-slate-300 bg-slate-900/60 p-2 rounded-lg border border-slate-800/80">
              <span className="text-amber-300 font-semibold">🏰 護城河壁壘：</span>{' '}
              {invProfile.moatType}
            </div>

            {/* 單一客戶高集中度警告 */}
            {invProfile.highConcentrationCustomer && (
              <div className="p-2 rounded-lg bg-rose-950/40 border border-rose-800/80 text-[11px] text-rose-300 flex items-start gap-1.5">
                <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                <div>
                  <strong>高集中度警示：</strong> 客戶【{invProfile.highConcentrationCustomer.customerName}】貢獻營收{' '}
                  <span className="font-mono font-bold text-rose-400">
                    {invProfile.highConcentrationCustomer.exposurePct}%
                  </span>
                  <div className="text-[10px] text-slate-400 mt-0.5">
                    {invProfile.highConcentrationCustomer.riskNote}
                  </div>
                </div>
              </div>
            )}

            {/* 地緣政治出口管制標籤 */}
            {invProfile.geopoliticalStatus !== 'CLEAN' && (
              <div className="p-2 rounded-lg bg-purple-950/40 border border-purple-800/80 text-[11px] text-purple-300 flex items-start gap-1.5">
                <ShieldAlert className="w-4 h-4 text-purple-400 shrink-0 mt-0.5" />
                <div>
                  <strong>地緣政治敏感標籤：</strong>{' '}
                  <span className="font-mono uppercase font-bold text-purple-300">
                    {invProfile.geopoliticalStatus}
                  </span>
                  {invProfile.geopoliticalNote && (
                    <div className="text-[10px] text-slate-400 mt-0.5">
                      {invProfile.geopoliticalNote}
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* 資料溯源標記 */}
            {invProfile.dataSource && (
              <div
                className="pt-1.5 border-t border-slate-800/70 space-y-1 text-[10px] text-slate-500 font-mono"
                title={invProfile.sourceNote || undefined}
              >
                <div className="flex items-center justify-between gap-2">
                  <span>
                    來源:{' '}
                    <strong className={invProfile.dataSource === 'yfinance_live' ? 'text-emerald-400' : 'text-amber-400'}>
                      {invProfile.dataSource === 'yfinance_live' ? 'Yahoo Finance 公開財報' : '年報策展基準'}
                    </strong>
                  </span>
                  {invProfile.fiscalPeriod && <span>{invProfile.fiscalPeriod}</span>}
                </div>
                {invProfile.sourceNote && (
                  <p className="text-[9px] text-slate-500 font-sans leading-snug line-clamp-2">
                    {invProfile.sourceNote}
                  </p>
                )}
              </div>
            )}
          </div>
        )}

        {/* 瓶頸預警 Alert */}
        {node.elasticity_score < 0.2 && (
          <div className="bg-rose-950/30 border border-rose-800/60 rounded-lg p-3 flex items-start gap-2 text-rose-300 text-xs leading-relaxed">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-rose-400" />
            <span>
              <strong>系統性單點瓶頸：</strong> 該節點替代彈性極低（
              {node.elasticity_score}），一旦受到地緣政治制裁或天災，其衝擊將藉由
              Ghosh 供給驅動矩陣與 O-Ring 瓶頸網路向各階下游連鎖傳導。
            </span>
          </div>
        )}

        {/* 直接上游依賴供應商 (Upstream Suppliers) */}
        <div className="space-y-2">
          <div className="flex items-center justify-between text-xs font-semibold text-slate-300">
            <span className="flex items-center gap-1.5">
              <ArrowDownRight className="w-4 h-4 text-emerald-400" />
              直接關鍵供應商 ({directSuppliers.length})
            </span>
          </div>

          {directSuppliers.length === 0 ? (
            <div className="text-xs text-slate-500 italic p-2 bg-slate-950/30 rounded">
              暫無已收錄直接一階供應商
            </div>
          ) : (
            <div className="space-y-1.5">
              {directSuppliers.map(({ supplier, edge }) => {
                const sNames = formatNodeNames(supplier);
                return (
                  <div
                    key={edge.id || `${edge.source}-${edge.target}-${edge.relation_type}`}
                    onClick={() => onSelectNode(supplier!)}
                    className="p-2.5 bg-slate-950/60 border border-slate-800 hover:border-slate-700 rounded-lg cursor-pointer transition-all flex items-center justify-between group"
                  >
                    <div className="min-w-0 pr-2">
                      <div className="text-xs font-medium text-slate-200 group-hover:text-indigo-300 flex items-center gap-1.5 flex-wrap">
                        <span>{sNames.zhName}</span>
                        {sNames.enShort && (
                          <span className="text-[11px] text-sky-400 font-mono">({sNames.enShort})</span>
                        )}
                      </div>
                      {supplier?.name_en && (
                        <div className="text-[10px] text-slate-400 font-mono truncate">
                          {supplier.name_en}
                        </div>
                      )}
                      <div className="text-[10px] text-slate-500 mt-0.5">
                        {relationBadge(edge.relation_type)} · 交期 {edge.lead_time_days} 天 · 營收曝險 {edge.revenue_exposure_pct}%
                      </div>
                    </div>
                    {edge.is_single_source && (
                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-rose-950 text-rose-400 border border-rose-800 shrink-0">
                        獨家供貨
                      </span>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* 直接下游客戶 (Downstream Customers) */}
        <div className="space-y-2">
          <div className="flex items-center justify-between text-xs font-semibold text-slate-300">
            <span className="flex items-center gap-1.5">
              <ArrowUpRight className="w-4 h-4 text-indigo-400" />
              直接下游客戶 ({directCustomers.length})
            </span>
          </div>

          {directCustomers.length === 0 ? (
            <div className="text-xs text-slate-500 italic p-2 bg-slate-950/30 rounded">
              暫無已收錄直接客戶
            </div>
          ) : (
            <div className="space-y-1.5">
              {directCustomers.map(({ customer, edge }) => {
                const cNames = formatNodeNames(customer);
                return (
                  <div
                    key={edge.id || `${edge.source}-${edge.target}-${edge.relation_type}`}
                    onClick={() => onSelectNode(customer!)}
                    className="p-2.5 bg-slate-950/60 border border-slate-800 hover:border-slate-700 rounded-lg cursor-pointer transition-all flex items-center justify-between group"
                  >
                    <div className="min-w-0 pr-2">
                      <div className="text-xs font-medium text-slate-200 group-hover:text-indigo-300 flex items-center gap-1.5 flex-wrap">
                        <span>{cNames.zhName}</span>
                        {cNames.enShort && (
                          <span className="text-[11px] text-sky-400 font-mono">({cNames.enShort})</span>
                        )}
                      </div>
                      {customer?.name_en && (
                        <div className="text-[10px] text-slate-400 font-mono truncate">
                          {customer.name_en}
                        </div>
                      )}
                      <div className="text-[10px] text-slate-500 mt-0.5">
                        {relationBadge(edge.relation_type)} · 依賴度 {Math.round(edge.dependency_weight * 100)}%
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* 💼 求職者導航：本層級關鍵職缺與技能樹 */}
        {node && (
          <div className={`mt-4 p-3.5 rounded-xl border ${
            isCareerMode 
              ? 'bg-emerald-950/30 border-emerald-600/80 shadow-lg shadow-emerald-950/50' 
              : 'bg-slate-950/70 border-slate-800'
          }`}>
            <div className="flex items-center justify-between mb-2">
              <span className="flex items-center gap-1.5 text-xs font-bold text-emerald-400">
                <Briefcase className="w-4 h-4" />
                L{node.layer_id} 核心求職天梯與技能樹
              </span>
              {LAYER_CAREER_PROFILES[node.layer_id] && (
                <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-emerald-950 text-emerald-300 border border-emerald-800">
                  {LAYER_CAREER_PROFILES[node.layer_id].salaryTier.split(' ')[0]}
                </span>
              )}
            </div>

            {LAYER_CAREER_PROFILES[node.layer_id] && (
              <div className="space-y-3">
                <div className="text-[11px] text-slate-300 bg-slate-900/80 p-2 rounded-lg border border-slate-800">
                  <div className="text-slate-400 mb-1">
                    工時節奏: <strong className="text-slate-200">{LAYER_CAREER_PROFILES[node.layer_id].workLifeBalance}</strong>
                  </div>
                  <div className="text-emerald-300 text-[10px] leading-relaxed">
                    🛡️ <strong>職業護城河:</strong> {LAYER_CAREER_PROFILES[node.layer_id].growthMoat}
                  </div>
                </div>

                {/* 企業招募科系標籤 */}
                {Array.isArray(node.metadata?.hiring_majors) && node.metadata.hiring_majors.length > 0 && (
                  <div className="space-y-1.5">
                    <span className="text-[11px] font-semibold text-slate-300 block">
                      🎓 目標招募科系專長領域：
                    </span>
                    <div className="flex flex-wrap gap-1.5">
                      {node.metadata.hiring_majors.map((mCode: string) => {
                        const mInfo = MAJOR_CATEGORIES[mCode as MajorCategory];
                        const isMatchCurrent = selectedMajor !== 'ALL' && selectedMajor === mCode;
                        return (
                          <span
                            key={mCode}
                            className={`px-2 py-0.5 rounded text-[10px] font-medium border flex items-center gap-1 ${
                              isMatchCurrent
                                ? 'bg-emerald-600 text-white border-emerald-400 font-bold shadow-sm shadow-emerald-900'
                                : mInfo?.group === 'HUMANITIES_BIZ'
                                ? 'bg-emerald-950/60 text-emerald-300 border-emerald-800'
                                : 'bg-slate-800 text-slate-300 border-slate-700'
                            }`}
                          >
                            {isMatchCurrent && <Check className="w-3 h-3 text-white" />}
                            {mInfo?.name_zh || mCode}
                          </span>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* 當前科系匹配提示 */}
                {selectedMajor !== 'ALL' && (
                  <div className={`p-2.5 rounded-lg border text-xs flex items-center gap-2 ${
                    node.metadata?.hiring_majors?.includes(selectedMajor)
                      ? 'bg-emerald-950/60 border-emerald-600/80 text-emerald-200'
                      : 'bg-slate-900 border-slate-800 text-slate-400'
                  }`}>
                    {node.metadata?.hiring_majors?.includes(selectedMajor) ? (
                      <>
                        <Check className="w-4 h-4 text-emerald-400 shrink-0" />
                        <span>
                          <strong>符合專長目標：</strong>該企業開立【<strong>{MAJOR_CATEGORIES[selectedMajor]?.name_zh}</strong>】相關職缺與職涯路徑。
                        </span>
                      </>
                    ) : (
                      <>
                        <AlertCircle className="w-4 h-4 text-amber-400 shrink-0" />
                        <span>
                          <strong>跨領域提醒：</strong>該企業主力招募其他領域，非【<strong>{MAJOR_CATEGORIES[selectedMajor]?.shortName}</strong>】主力招募節點。
                        </span>
                      </>
                    )}
                  </div>
                )}

                {/* 企業專屬招募職缺與科系方向 */}
                {node.metadata?.career_paths && (
                  <div className="p-3 rounded-xl bg-emerald-950/40 border border-emerald-800/80 text-xs space-y-2">
                    <span className="text-[11px] font-bold text-emerald-300 flex items-center gap-1.5">
                      <Sparkles className="w-3.5 h-3.5 text-emerald-400" />
                      企業專屬招募職務方向 ({formatNodeNames(node).zhName} / {formatNodeNames(node).enShort})
                    </span>
                    <ul className="space-y-1.5">
                      {node.metadata.career_paths.map((cPath: string, pIdx: number) => (
                        <li key={pIdx} className="text-[11px] text-slate-200 flex items-start gap-1.5 leading-relaxed">
                          <span className="text-emerald-400 font-bold mt-0.5">•</span>
                          <span>{cPath}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {/* 代表性核心職缺 */}
                <div className="space-y-2">
                  <span className="text-[11px] font-semibold text-slate-300 block">
                    🎯 本層級代表性職缺與跨領域戰場:
                  </span>
                  {LAYER_CAREER_PROFILES[node.layer_id].representativeRoles.map((role, idx) => {
                    const isRoleMatchingMajor =
                      selectedMajor !== 'ALL' &&
                      ((selectedMajor === 'ECONOMICS_FINANCE' && role.discipline === '商管/經濟') ||
                        (selectedMajor === 'BUSINESS_MGMT' && role.discipline === '商管/供應鏈') ||
                        (selectedMajor === 'LIBERAL_ARTS_COMMS' && role.discipline === '文院/外語') ||
                        (selectedMajor === 'LAW_TRADE_COMPLIANCE' && role.discipline === '法政/合規') ||
                        (['EE_CS', 'MATERIALS_PHYSICS', 'MECHANICAL_THERMAL', 'CHEMISTRY'].includes(selectedMajor) &&
                          role.discipline === '理工核心'));

                    return (
                      <div
                        key={idx}
                        className={`p-2.5 rounded-lg border text-xs transition-all ${
                          isRoleMatchingMajor
                            ? 'bg-emerald-950/40 border-emerald-500/80 shadow-sm shadow-emerald-950'
                            : 'bg-slate-900/60 border-slate-800/80'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-1 mb-1 flex-wrap">
                          <div className="flex items-center gap-1.5">
                            <span className="font-semibold text-slate-200 text-xs">
                              {role.title}
                            </span>
                            {isRoleMatchingMajor && (
                              <span className="text-[9px] px-1 py-0.2 rounded bg-emerald-600 text-white font-bold">
                                專長對口
                              </span>
                            )}
                          </div>
                          {role.discipline && (
                            <span className={`text-[9px] px-1.5 py-0.2 rounded border font-mono ${
                              role.discipline === '理工核心'
                                ? 'bg-blue-950/80 text-blue-300 border-blue-800'
                                : role.discipline === '商管/經濟' || role.discipline === '商管/供應鏈'
                                ? 'bg-amber-950/80 text-amber-300 border-amber-800'
                                : role.discipline === '文院/外語'
                                ? 'bg-purple-950/80 text-purple-300 border-purple-800'
                                : 'bg-rose-950/80 text-rose-300 border-rose-800'
                            }`}>
                              {role.discipline}
                            </span>
                          )}
                        </div>
                        <p className="text-[11px] text-slate-400 mb-2 leading-relaxed">
                          {role.description}
                        </p>
                        <div className="flex flex-wrap gap-1">
                          {role.requiredSkills.map((skill, sIdx) => (
                            <span
                              key={sIdx}
                              className="px-1.5 py-0.5 bg-slate-800 text-emerald-300 text-[10px] rounded border border-slate-700"
                            >
                              {skill}
                            </span>
                          ))}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </aside>
  );
};
