import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AtlasNode,
  AtlasEdge,
  CanvasShockOverlay,
  InvestorFilter,
  Layer,
  LayoutOrder,
  Subsector,
  RelationType,
  FlowChannel,
  FinancialHistoryRow,
  GeopoliticalRestriction,
} from '../../types/atlas';
import { LAYER_CAREER_PROFILES, MajorCategory, MAJOR_CATEGORIES } from '../../data/careerData';
import { resolveNodeFinancialProfile } from '../../data/investorData';
import { formatNodeNames, getHHIBadgeStyle } from '../../utils/formatters';
import { buildShareableUrl, copyTextToClipboard } from '../../utils/urlState';
import {
  X,
  AlertTriangle,
  ArrowUpRight,
  ArrowDownRight,
  Zap,
  Briefcase,
  Sparkles,
  DollarSign,
  ShieldAlert,
  Check,
  AlertCircle,
  BarChart3,
  Filter,
  TrendingUp,
  Clock,
  Cpu,
  Scissors,
  ArrowDownLeft,
  Scale,
  Share2,
  Radar,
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
  shockImpact?: CanvasShockOverlay;
  isCareerMode?: boolean;
  selectedMajor?: MajorCategory | 'ALL';
  isInvestorMode?: boolean;
  investorFilter?: InvestorFilter;
  layoutOrder?: LayoutOrder;
}

const FLOW_RELATIONS: readonly RelationType[] = ['SUPPLIES_TO', 'LICENSES_TO', 'CO_DEVELOPS'];

const FLOW_CHANNEL_META: Record<FlowChannel, { label: string; badgeClass: string }> = {
  CONSUMABLE_OPEX: {
    label: '製程耗材',
    badgeClass: 'bg-teal-950/80 text-teal-300 border-teal-700/70',
  },
  COMPONENT_BOM: {
    label: '關鍵零組件',
    badgeClass: 'bg-indigo-950/80 text-indigo-300 border-indigo-700/70',
  },
  CAPEX_EQUIPMENT: {
    label: '資本設備',
    badgeClass: 'bg-amber-950/80 text-amber-300 border-amber-700/70',
  },
  RND_IP_LICENSE: {
    label: 'EDA / IP 授權',
    badgeClass: 'bg-violet-950/80 text-violet-300 border-violet-700/70',
  },
  CAPEX_INFRA: {
    label: '雲端基建',
    badgeClass: 'bg-sky-950/80 text-sky-300 border-sky-700/70',
  },
};

// 節點 3Y-4Y 年度歷史面板記憶體快取 (避免重複點擊同公司重複請求)
const nodeHistoryCache = new Map<string, FinancialHistoryRow[]>();
// 節點地緣政治出口管制法規引用快取
const nodeRestrictionsCache = new Map<string, GeopoliticalRestriction[]>();

function formatFetchedAt(raw?: string | null): string | null {
  if (!raw) return null;
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) {
    return raw.slice(0, 16);
  }
  const yyyy = parsed.getUTCFullYear();
  const mm = String(parsed.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(parsed.getUTCDate()).padStart(2, '0');
  const hh = String(parsed.getUTCHours()).padStart(2, '0');
  const min = String(parsed.getUTCMinutes()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd} ${hh}:${min} UTC`;
}

function relationBadge(rel: RelationType): string {
  if (rel === 'LICENSES_TO') return '技術/IP授權';
  if (rel === 'CO_DEVELOPS') return '共同研發';
  return '物理供貨';
}

interface HistorySparklineProps {
  rows: FinancialHistoryRow[];
}

const FinancialHistorySparkline: React.FC<HistorySparklineProps> = ({ rows }) => {
  // 依年度升冪排序供由左至右時序繪圖
  const asc = useMemo(
    () => [...rows].sort((a, b) => a.fiscal_year - b.fiscal_year),
    [rows]
  );

  if (asc.length === 0) return null;

  const W = 316;
  const H = 96;
  const padL = 38;
  const padR = 14;
  const padT = 12;
  const padB = 22;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const revs = asc.map((r) => Math.max(Number(r.annual_revenue_usd_bil ?? 0), 0));
  const maxRev = Math.max(...revs, 1);

  const marginVals: number[] = [];
  asc.forEach((r) => {
    if (r.gross_margin_pct != null && Number.isFinite(r.gross_margin_pct)) {
      marginVals.push(r.gross_margin_pct);
    }
    if (r.operating_margin_pct != null && Number.isFinite(r.operating_margin_pct)) {
      marginVals.push(r.operating_margin_pct);
    }
  });

  const rawMinM = marginVals.length > 0 ? Math.min(...marginVals, 0) : 0;
  const rawMaxM = marginVals.length > 0 ? Math.max(...marginVals, 10) : 100;
  const spanM = Math.max(rawMaxM - rawMinM, 10);
  const minM = rawMinM - spanM * 0.08;
  const maxM = rawMaxM + spanM * 0.08;

  const barW = Math.min(26, Math.max(12, plotW / Math.max(asc.length * 2.2, 1)));
  const barInset = barW / 2 + 4;
  const innerSpan = Math.max(plotW - barInset * 2, 0);

  const xFor = (idx: number) => {
    if (asc.length === 1) return padL + plotW / 2;
    return padL + barInset + (idx / (asc.length - 1)) * innerSpan;
  };
  const yForMargin = (val: number) => {
    const t = (val - minM) / Math.max(maxM - minM, 1e-6);
    return padT + plotH * (1 - t);
  };
  const zeroY = yForMargin(0);

  const gmPoints = asc
    .map((r, i) =>
      r.gross_margin_pct != null && Number.isFinite(r.gross_margin_pct)
        ? { x: xFor(i), y: yForMargin(r.gross_margin_pct), val: r.gross_margin_pct, fy: r.fiscal_year }
        : null
    )
    .filter((p): p is { x: number; y: number; val: number; fy: number } => p !== null);

  const omPoints = asc
    .map((r, i) =>
      r.operating_margin_pct != null && Number.isFinite(r.operating_margin_pct)
        ? { x: xFor(i), y: yForMargin(r.operating_margin_pct), val: r.operating_margin_pct, fy: r.fiscal_year }
        : null
    )
    .filter((p): p is { x: number; y: number; val: number; fy: number } => p !== null);

  const gmPath = gmPoints.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' ');
  const omPath = omPoints.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' ');

  return (
    <div className="bg-slate-900/80 border border-slate-800 rounded-lg p-2 space-y-1">
      <div className="flex items-center justify-between text-[9px] text-slate-400">
        <span className="font-mono">歷史趨勢圖 (營收柱 + GM% / OM%)</span>
        <div className="flex items-center gap-2">
          <span className="flex items-center gap-1">
            <span className="w-2 h-2 rounded-sm bg-sky-500/40 border border-sky-400/50" />
            營收
          </span>
          <span className="flex items-center gap-1 text-emerald-400">
            <span className="w-2.5 h-0.5 bg-emerald-400" />
            GM%
          </span>
          <span className="flex items-center gap-1 text-indigo-400">
            <span className="w-2.5 h-0.5 bg-indigo-400" />
            OM%
          </span>
        </div>
      </div>

      <svg
        data-testid="history-sparkline"
        viewBox={`0 0 ${W} ${H}`}
        className="w-full h-24 overflow-visible"
        role="img"
        aria-label="企業多年期年度營收與利潤率趨勢圖"
      >
        {/* 基準網格線與 0% 線 */}
        <line
          x1={padL}
          y1={padT}
          x2={W - padR}
          y2={padT}
          stroke="#1E293B"
          strokeDasharray="2 2"
        />
        {minM <= 0 && maxM >= 0 && (
          <line
            x1={padL}
            y1={zeroY}
            x2={W - padR}
            y2={zeroY}
            stroke="#475569"
            strokeDasharray="3 2"
          />
        )}
        <text x={padL - 4} y={padT + 4} textAnchor="end" fill="#64748B" fontSize="8" fontFamily="monospace">
          {Math.round(rawMaxM)}%
        </text>
        <text x={padL - 4} y={padT + plotH} textAnchor="end" fill="#64748B" fontSize="8" fontFamily="monospace">
          {Math.round(rawMinM)}%
        </text>

        {/* 年度營收長條圖 */}
        {asc.map((r, i) => {
          const rev = Math.max(Number(r.annual_revenue_usd_bil ?? 0), 0);
          const h = (rev / maxRev) * (plotH * 0.72);
          const x = xFor(i) - barW / 2;
          const y = padT + plotH - h;
          return (
            <g key={r.fiscal_year}>
              <rect
                x={x}
                y={y}
                width={barW}
                height={Math.max(h, 2)}
                rx={2}
                fill="rgba(56, 189, 248, 0.22)"
                stroke="rgba(56, 189, 248, 0.45)"
                strokeWidth={0.8}
              >
                <title>{`FY${r.fiscal_year} 營收: $${rev.toFixed(2)}B`}</title>
              </rect>
              <text
                x={xFor(i)}
                y={H - 5}
                textAnchor="middle"
                fill="#94A3B8"
                fontSize="8.5"
                fontFamily="monospace"
              >
                FY{String(r.fiscal_year).slice(-2)}
              </text>
            </g>
          );
        })}

        {/* 毛利率折線 (Emerald) */}
        {gmPoints.length >= 2 && (
          <path d={gmPath} fill="none" stroke="#34D399" strokeWidth={1.8} />
        )}
        {gmPoints.map((p) => (
          <circle key={`gm-${p.fy}`} cx={p.x} cy={p.y} r={2.8} fill="#34D399" stroke="#0F172A" strokeWidth={1}>
            <title>{`FY${p.fy} 毛利率: ${p.val.toFixed(1)}%`}</title>
          </circle>
        ))}

        {/* 營益率折線 (Indigo) */}
        {omPoints.length >= 2 && (
          <path d={omPath} fill="none" stroke="#818CF8" strokeWidth={1.8} />
        )}
        {omPoints.map((p) => (
          <circle key={`om-${p.fy}`} cx={p.x} cy={p.y} r={2.8} fill="#818CF8" stroke="#0F172A" strokeWidth={1}>
            <title>{`FY${p.fy} 營益率: ${p.val.toFixed(1)}%`}</title>
          </circle>
        ))}
      </svg>
    </div>
  );
};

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
  investorFilter = 'ALL',
  layoutOrder = 'INDUSTRY',
}) => {
  const [copiedLink, setCopiedLink] = useState<'idle' | 'copied' | 'failed'>('idle');
  const copyTimerRef = useRef<number | null>(null);
  const [historyRows, setHistoryRows] = useState<FinancialHistoryRow[]>([]);
  const [historyLoading, setHistoryLoading] = useState<boolean>(false);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [historyRetry, setHistoryRetry] = useState<{ nodeId: string; count: number }>({
    nodeId: '',
    count: 0,
  });
  const [restrictions, setRestrictions] = useState<GeopoliticalRestriction[]>([]);
  const [restrictionsLoading, setRestrictionsLoading] = useState<boolean>(false);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);

  // 切換企業節點時重置側邊面板捲軸與複製狀態
  useEffect(() => {
    scrollContainerRef.current?.scrollTo({ top: 0 });
    setCopiedLink('idle');
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
    };
  }, [node?.id]);

  // Memoize 節點查詢字典與上下游直接關聯，避免父層重繪時反覆遍歷 359 條邊
  const nodeMap = useMemo(
    () => new Map(allNodes.map((n) => [n.id, n])),
    [allNodes]
  );

  const directSuppliers = useMemo(() => {
    if (!node) return [];
    return edges
      .filter((e) => e.target === node.id && FLOW_RELATIONS.includes(e.relation_type))
      .map((e) => ({
        supplier: nodeMap.get(e.source),
        edge: e,
      }))
      .filter((item): item is { supplier: AtlasNode; edge: AtlasEdge } => item.supplier !== undefined);
  }, [edges, node, nodeMap]);

  const directCustomers = useMemo(() => {
    if (!node) return [];
    return edges
      .filter((e) => e.source === node.id && FLOW_RELATIONS.includes(e.relation_type))
      .map((e) => ({
        customer: nodeMap.get(e.target),
        edge: e,
      }))
      .filter((item): item is { customer: AtlasNode; edge: AtlasEdge } => item.customer !== undefined);
  }, [edges, node, nodeMap]);

  // 取得 3Y-4Y 年度財報歷史面板 (含前端記憶體快取、錯誤防毒化與 AbortController 競爭防護)
  useEffect(() => {
    if (!node) {
      setHistoryRows([]);
      setHistoryLoading(false);
      setHistoryError(null);
      return;
    }

    const isManualRetry = historyRetry.nodeId === node.id && historyRetry.count > 0;
    const cached = nodeHistoryCache.get(node.id);
    if (cached && !isManualRetry) {
      setHistoryRows(cached);
      setHistoryLoading(false);
      setHistoryError(null);
      return;
    }

    if (node.financial_profile?.history && node.financial_profile.history.length > 0 && !isManualRetry) {
      nodeHistoryCache.set(node.id, node.financial_profile.history);
      setHistoryRows(node.financial_profile.history);
      setHistoryLoading(false);
      setHistoryError(null);
      return;
    }

    const controller = new AbortController();
    setHistoryLoading(true);
    setHistoryError(null);
    setHistoryRows([]);

    fetch(`/api/v1/nodes/${encodeURIComponent(node.id)}`, {
      signal: controller.signal,
      cache: isManualRetry ? 'no-cache' : 'default',
    })
      .then((res) => {
        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }
        return res.json();
      })
      .then((json) => {
        if (controller.signal.aborted) return;
        const rawHistory = json?.data?.financial_profile?.history;
        if (!Array.isArray(rawHistory)) {
          throw new Error('歷史財報回傳格式異常');
        }
        nodeHistoryCache.set(node.id, rawHistory);
        setHistoryRows(rawHistory);
        if (isManualRetry) {
          setHistoryRetry({ nodeId: '', count: 0 });
        }
      })
      .catch((err) => {
        if (err?.name === 'AbortError') return;
        setHistoryRows([]);
        setHistoryError(`無法載入歷史面板 (${err?.message || '網路異常'})`);
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setHistoryLoading(false);
        }
      });

    return () => controller.abort();
  }, [node, historyRetry]);

  // 取得該企業適用之真實出口管制法規引用 (GET /api/v1/restrictions?node_id=...)
  useEffect(() => {
    if (!node) {
      setRestrictions([]);
      setRestrictionsLoading(false);
      return;
    }
    const cached = nodeRestrictionsCache.get(node.id);
    if (cached) {
      setRestrictions(cached);
      setRestrictionsLoading(false);
      return;
    }

    const controller = new AbortController();
    setRestrictionsLoading(true);
    setRestrictions([]);

    fetch(`/api/v1/restrictions?node_id=${encodeURIComponent(node.id)}`, {
      signal: controller.signal,
    })
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error(`HTTP ${res.status}`))))
      .then((json) => {
        if (controller.signal.aborted) return;
        const rows: GeopoliticalRestriction[] = Array.isArray(json?.data) ? json.data : [];
        nodeRestrictionsCache.set(node.id, rows);
        setRestrictions(rows);
      })
      .catch((err) => {
        if (err?.name === 'AbortError') return;
        setRestrictions([]);
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setRestrictionsLoading(false);
        }
      });

    return () => controller.abort();
  }, [node]);

  if (!node) return null;

  const invProfile = resolveNodeFinancialProfile(node);
  const resolvedSubsector = subsector || node.subsector || null;
  const meta = node.metadata || {};
  const nodeNames = formatNodeNames(node);
  const hqCountry = invProfile?.headquartersCountry || meta.country;
  const formattedFetchedAt = formatFetchedAt(invProfile?.fetchedAt);

  return (
    <aside
      data-testid="detail-panel"
      className="w-96 bg-slate-900 border-l border-slate-800 flex flex-col h-full shadow-2xl z-20 shrink-0"
    >
      {/* 頂部 Header */}
      <div className="p-4 border-b border-slate-800 flex items-start justify-between bg-slate-950/60">
        <div>
          <div className="flex items-center gap-1.5 mb-1 flex-wrap">
            <span className="text-xs font-bold px-2 py-0.5 rounded bg-indigo-900/60 text-indigo-300 border border-indigo-700/50">
              L{node.layer_id} · {layer?.name_zh}
            </span>
            {(invProfile?.ticker || meta.ticker) && (
              <span className="text-xs font-mono px-1.5 py-0.5 bg-slate-800 text-slate-300 rounded">
                {invProfile?.ticker || meta.ticker}
              </span>
            )}
            {invProfile?.isIdm && (
              <span
                data-testid="idm-badge"
                title="整合元件製造廠 (Integrated Device Manufacturer)：同時自有晶片設計與晶圓製造產能"
                className="inline-flex items-center gap-0.5 text-[10px] font-mono font-bold px-1.5 py-0.5 rounded bg-fuchsia-950/80 text-fuchsia-300 border border-fuchsia-700/80"
              >
                <Cpu className="w-2.5 h-2.5" />
                IDM
              </span>
            )}
          </div>
          <h2 className="text-lg font-bold text-slate-100 flex items-center gap-2 flex-wrap">
            <span>{nodeNames.zhName}</span>
            {nodeNames.enShort && (
              <span className="text-xs font-semibold text-sky-400 font-mono bg-sky-950/60 px-1.5 py-0.5 rounded border border-sky-800/60">
                {nodeNames.enShort}
              </span>
            )}
          </h2>
          <p className="text-xs text-slate-400 font-medium mt-0.5">{node.name_en}</p>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="關閉節點詳細面板"
          className="p-1 hover:bg-slate-800 rounded-md text-slate-400 hover:text-slate-200"
        >
          <X className="w-5 h-5" />
        </button>
      </div>

      <div ref={scrollContainerRef} className="flex-1 overflow-y-auto p-4 space-y-4">
        {/* 當前衝擊 / 反向需求 / 切邊出口受損資訊 */}
        {shockImpact && shockImpact.mode === 'DEMAND_PULL' && (
          <div
            data-testid="detail-demand-impact"
            className="p-3 rounded-lg bg-indigo-950/45 border border-indigo-700/80 text-xs space-y-2"
          >
            <div className="flex items-center justify-between text-indigo-200 font-bold">
              <span className="flex items-center gap-1.5">
                <ArrowDownLeft className="w-4 h-4 text-indigo-400" />
                {shockImpact.is_trigger
                  ? '終端需求砍單起點'
                  : `逆向需求承壓 (${shockImpact.depth} 階上游)`}
              </span>
              {shockImpact.amplification_ratio !== undefined && !shockImpact.is_trigger && (
                <span className="font-mono text-[11px] px-1.5 py-0.5 rounded bg-violet-950 text-violet-200 border border-violet-600">
                  長鞭 {shockImpact.amplification_ratio.toFixed(2)}×
                </span>
              )}
            </div>
            <div className="grid grid-cols-2 gap-2 font-mono text-[11px]">
              <div className="p-2 rounded bg-slate-950/75 border border-sky-800/70">
                <span className="text-[9px] text-sky-300 font-sans block">純線性 Leontief</span>
                <div className="text-sky-200 font-bold">
                  -{(shockImpact.linear_order_drop_pct ?? 0).toFixed(2)}%
                </div>
                {!shockImpact.is_trigger && (
                  <div className="text-[10px] text-slate-400">
                    VA ${(shockImpact.linear_va_loss_bil ?? 0).toFixed(2)}B
                  </div>
                )}
              </div>
              <div className="p-2 rounded bg-slate-950/75 border border-violet-700/70">
                <span className="text-[9px] text-violet-300 font-sans block">長鞭效應放大</span>
                <div className="text-violet-200 font-bold">
                  -{(shockImpact.bullwhip_order_drop_pct ?? 0).toFixed(2)}%
                </div>
                {!shockImpact.is_trigger && (
                  <div className="text-[10px] text-amber-300">
                    VA ${(shockImpact.bullwhip_va_loss_bil ?? 0).toFixed(2)}B
                  </div>
                )}
              </div>
            </div>
            {shockImpact.reallocation_note && (
              <div className="text-[10px] text-slate-300 leading-relaxed flex items-start gap-1.5">
                <Scale className="w-3.5 h-3.5 text-amber-400 shrink-0 mt-0.5" />
                <span>{shockImpact.reallocation_note}</span>
              </div>
            )}
          </div>
        )}

        {shockImpact && shockImpact.mode !== 'DEMAND_PULL' && shockImpact.is_exporter_affected && (
          <div
            data-testid="detail-exporter-impact"
            className="p-3 rounded-lg bg-purple-950/45 border border-purple-700/80 text-xs space-y-1"
          >
            <div className="flex items-center justify-between text-purple-200 font-bold">
              <span className="flex items-center gap-1.5">
                <Scissors className="w-4 h-4 text-purple-400" />
                出口管制切邊營收損失
              </span>
              <span className="font-mono text-sm text-purple-300">
                -${(shockImpact.exporter_revenue_foregone_bil ?? 0).toFixed(2)}B
              </span>
            </div>
            <div className="text-[11px] text-slate-300 font-mono flex flex-wrap gap-x-3">
              <span>受限佔比: {(shockImpact.exporter_blocked_share_pct ?? 0).toFixed(1)}%</span>
              <span className="text-amber-300">
                VAaR: -${(shockImpact.exporter_va_foregone_bil ?? 0).toFixed(2)}B
              </span>
              <span className="text-rose-300">
                OPaR: -${(shockImpact.exporter_op_foregone_bil ?? 0).toFixed(2)}B
              </span>
            </div>
            <div className="text-[10px] text-slate-400">
              {shockImpact.severity_pct > 0 || shockImpact.is_trigger
                ? '混合情境：該出口商同時受雙邊切邊與外生供給衝擊影響（詳見下方供給受損明細）。'
                : '對非受管制客戶之供給產能嚴格維持 0% 受損。'}
            </div>
          </div>
        )}

        {shockImpact && shockImpact.mode !== 'DEMAND_PULL' && (shockImpact.severity_pct > 0 || shockImpact.is_trigger) && (
          <div className="p-3 rounded-lg bg-rose-950/40 border border-rose-800/80 text-xs space-y-1">
            <div className="flex items-center justify-between text-rose-300 font-bold">
              <span className="flex items-center gap-1.5">
                <Zap className="w-4 h-4 text-rose-400 animate-pulse" />
                {shockImpact.is_trigger
                  ? '外生斷鏈衝擊源'
                  : shockImpact.is_blocked_buyer
                  ? '遭切斷進口邊斷料買方'
                  : `連鎖受損 (${shockImpact.depth} 階下游)`}
              </span>
              <span className="font-mono text-sm text-rose-400">
                -{shockImpact.severity_pct}% 產能
              </span>
            </div>
            {shockImpact.cumulative_lead_time_days !== undefined && (
              <div className="text-[11px] text-slate-400">
                累積前置時間延遲: <strong className="text-slate-200">{shockImpact.cumulative_lead_time_days} 天</strong>
                {shockImpact.cumulative_lag_days !== undefined && (
                  <> · 有效傳導時滯: <strong className="text-slate-200">{shockImpact.cumulative_lag_days} 天</strong></>
                )}
              </div>
            )}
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

        {/* 觸發衝擊與分享連結按鈕 */}
        <div className="flex items-center gap-2">
          {onTriggerShock && (
            <button
              type="button"
              onClick={() => onTriggerShock(node.id)}
              className="flex-1 flex items-center justify-center gap-1.5 py-2 px-3 bg-rose-950/40 hover:bg-rose-900/60 border border-rose-800/60 rounded-lg text-rose-300 font-semibold text-xs transition-all shadow-sm"
            >
              <Zap className="w-3.5 h-3.5" />
              模擬斷鏈衝擊
            </button>
          )}
          <button
            type="button"
            data-testid="detail-copy-link-btn"
            onClick={async () => {
              const base =
                typeof window !== 'undefined'
                  ? `${window.location.origin}${window.location.pathname}`
                  : '/';
              const url = buildShareableUrl(base, {
                mode: isInvestorMode ? 'investor' : isCareerMode ? 'career' : undefined,
                node: node.id,
                filter: isInvestorMode && investorFilter !== 'ALL' ? investorFilter : undefined,
                major: isCareerMode && selectedMajor !== 'ALL' ? selectedMajor : undefined,
                layout: layoutOrder === 'TOPOLOGY' ? 'TOPOLOGY' : undefined,
              });
              const ok = await copyTextToClipboard(url);
              setCopiedLink(ok ? 'copied' : 'failed');
              if (copyTimerRef.current !== null) {
                window.clearTimeout(copyTimerRef.current);
              }
              copyTimerRef.current = window.setTimeout(() => {
                setCopiedLink('idle');
                copyTimerRef.current = null;
              }, 2200);
            }}
            className="flex items-center justify-center gap-1.5 py-2 px-2.5 bg-slate-800/80 hover:bg-slate-700 border border-slate-700 rounded-lg text-slate-200 font-semibold text-xs transition-all shrink-0"
            title="複製此企業節點之深層分享連結"
          >
            {copiedLink === 'copied' ? (
              <>
                <Check className="w-3.5 h-3.5 text-emerald-400" />
                <span className="text-emerald-300">已複製</span>
              </>
            ) : copiedLink === 'failed' ? (
              <>
                <AlertCircle className="w-3.5 h-3.5 text-amber-400" />
                <span className="text-amber-300">複製失敗</span>
              </>
            ) : (
              <>
                <Share2 className="w-3.5 h-3.5 text-sky-400" />
                複製分享連結
              </>
            )}
          </button>
        </div>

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
                  node.elasticity_score < 0.2 ? 'text-rose-400' : 'text-emerald-400'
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
          {hqCountry && (
            <div className="bg-slate-950/60 border border-slate-800 p-3 rounded-lg">
              <span className="text-[11px] text-slate-400 block mb-1">總部管轄國</span>
              <span className="text-sm font-bold text-slate-200 font-mono">
                {hqCountry}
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
        {invProfile && (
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
                <span className="text-[10px] text-slate-400 block">
                  {invProfile.segmentGrossMarginPct != null ? '毛利率 (部門)' : '毛利率 (TTM)'}
                </span>
                <span className={`text-sm font-bold font-mono ${invProfile.grossMarginPct < 0 ? 'text-rose-400' : 'text-emerald-400'}`}>
                  {invProfile.grossMarginPct.toFixed(1)}%
                </span>
              </div>
              <div className="bg-slate-900/90 border border-slate-800 p-2 rounded-lg">
                <span className="text-[10px] text-slate-400 block">
                  {invProfile.segmentOperatingMarginPct != null ? '營益率 (部門)' : '營業利益率'}
                </span>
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

            {/* 營收、DIO 存貨緩衝、CapEx 與 D&A 強度 */}
            <div className="grid grid-cols-4 gap-1.5 text-center">
              <div className="bg-slate-900/70 border border-slate-800/80 p-2 rounded-lg">
                <span className="text-[9px] text-slate-400 block">年營收</span>
                <span className="text-[11px] font-bold font-mono text-slate-200">
                  {invProfile.annualRevenueUsdBil != null
                    ? `$${invProfile.annualRevenueUsdBil.toFixed(1)}B`
                    : 'N/A'}
                </span>
              </div>
              <div className="bg-slate-900/70 border border-slate-800/80 p-2 rounded-lg">
                <span className="text-[9px] text-slate-400 block">存貨 DIO</span>
                <span className="text-[11px] font-bold font-mono text-sky-300">
                  {invProfile.inventoryDays != null
                    ? `${invProfile.inventoryDays.toFixed(0)}天`
                    : 'N/A'}
                </span>
              </div>
              <div className="bg-slate-900/70 border border-slate-800/80 p-2 rounded-lg">
                <span className="text-[9px] text-slate-400 block">CapEx</span>
                <span className="text-[11px] font-bold font-mono text-purple-300">
                  {invProfile.capexIntensityPct != null
                    ? `${invProfile.capexIntensityPct.toFixed(1)}%`
                    : 'N/A'}
                </span>
              </div>
              <div className="bg-slate-900/70 border border-slate-800/80 p-2 rounded-lg">
                <span className="text-[9px] text-slate-400 block">D&A 強度</span>
                <span className="text-[11px] font-bold font-mono text-cyan-300">
                  {invProfile.daIntensityPct != null
                    ? `${invProfile.daIntensityPct.toFixed(1)}%`
                    : 'N/A'}
                </span>
              </div>
            </div>

            {/* 跨景氣週期均值 (Through-the-Cycle) 對照條 */}
            {(invProfile.throughTheCycleGmPct != null || invProfile.throughTheCycleOmPct != null) && (
              <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-slate-900/70 border border-slate-800 text-[10px] font-mono">
                <span className="text-slate-400 font-sans">
                  {invProfile.segmentGrossMarginPct != null || invProfile.segmentOperatingMarginPct != null
                    ? '跨景氣均值 (集團合併 TTC):'
                    : '跨景氣均值 (3Y-4Y TTC):'}
                </span>
                <div className="flex items-center gap-2.5">
                  {invProfile.throughTheCycleGmPct != null && (
                    <span className="text-emerald-300">
                      GM {invProfile.throughTheCycleGmPct.toFixed(1)}%
                    </span>
                  )}
                  {invProfile.throughTheCycleOmPct != null && (
                    <span className="text-indigo-300">
                      OM {invProfile.throughTheCycleOmPct.toFixed(1)}%
                    </span>
                  )}
                </div>
              </div>
            )}

            {/* 市場估值與 52 週股價位階卡片 (Phase 4) */}
            {(() => {
              const vScope = invProfile.valuationScope || 'PRIVATE_NO_QUOTE';
              const isPrivateQuote = vScope === 'PRIVATE_NO_QUOTE';
              const isParentEquity = vScope === 'PARENT_EQUITY';
              const isTrap = Boolean(invProfile.cyclicalPeakTrap);
              const posPct = invProfile.price52wPositionPct;
              const omSpread =
                invProfile.throughTheCycleOmPct != null
                  ? invProfile.consolidatedOperatingMarginPct - invProfile.throughTheCycleOmPct
                  : null;

              const fmtPrice = (val?: number | null) => {
                if (val == null || !Number.isFinite(val)) return 'N/A';
                return val >= 1000
                  ? val.toLocaleString('en-US', { maximumFractionDigits: 1 })
                  : val.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
              };
              const fmtMult = (val?: number | null) => {
                if (val == null || !Number.isFinite(val)) return 'N/A';
                return `${val.toFixed(1)}x`;
              };
              const multColor = (val?: number | null, positiveClass = 'text-slate-100') => {
                if (val == null || !Number.isFinite(val)) return 'text-slate-500';
                if (val <= 0) return 'text-rose-400';
                return positiveClass;
              };

              return (
                <div
                  data-testid="detail-valuation-card"
                  className="p-2.5 rounded-lg bg-slate-900/80 border border-emerald-900/60 space-y-2"
                >
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <span className="flex items-center gap-1.5 text-[11px] font-bold text-emerald-300">
                      <Radar className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                      市場估值與 52 週股價位階
                    </span>
                    <span
                      data-testid="detail-valuation-scope-badge"
                      className={`text-[9px] font-mono px-1.5 py-0.5 rounded border font-semibold ${
                        isPrivateQuote
                          ? 'bg-slate-800 text-slate-300 border-slate-600'
                          : isParentEquity
                          ? 'bg-sky-950/80 text-sky-300 border-sky-700/80'
                          : 'bg-emerald-950/80 text-emerald-300 border-emerald-700/80'
                      }`}
                    >
                      {isPrivateQuote
                        ? '私有/下市無公開報價'
                        : isParentEquity
                        ? '母公司股權估值 (Parent Equity)'
                        : '獨立上市股權'}
                    </span>
                  </div>

                  {isPrivateQuote ? (
                    <div
                      data-testid="detail-private-no-quote-notice"
                      className="text-[10px] text-slate-400 bg-slate-950/70 border border-slate-800 rounded-md px-2.5 py-2 leading-relaxed"
                    >
                      此主體為私有企業或已私有化下市，無公開股票報價與市場交易倍數；系統嚴格保留空白（N/A），絕不捏造估值指標。
                    </div>
                  ) : (
                    <>
                      {isParentEquity && (
                        <div
                          data-testid="detail-parent-equity-notice"
                          className="text-[10px] px-2 py-1.5 rounded bg-sky-950/45 border border-sky-800/70 text-sky-200 leading-relaxed"
                        >
                          <strong>母公司股權估值 (Parent Equity)：</strong>
                          以下股價與倍數對應上市母公司（{invProfile.ticker}）整體合併股權定價，非單一半導體／雲端事業部之獨立估值。
                        </div>
                      )}

                      {isTrap && (
                        <div
                          data-testid="detail-cyclical-trap-warning"
                          className="p-2 rounded-lg bg-amber-950/70 border border-amber-600/85 text-[10px] text-amber-200 flex items-start gap-1.5 leading-relaxed"
                        >
                          <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0 mt-0.5" />
                          <div>
                            <strong className="text-amber-300">
                              景氣高點低 P/E 陷阱警示 (Cyclical Peak Trap)：
                            </strong>{' '}
                            當前合併營益率較 3Y–4Y 跨景氣均值高出{' '}
                            <strong className="font-mono text-amber-200">
                              {omSpread !== null ? `+${omSpread.toFixed(1)} pp` : '≥12 pp'}
                            </strong>{' '}
                            且有效本益比低於 15x，表象低估值可能源自盈餘景氣頂峰而非真實折價。
                          </div>
                        </div>
                      )}

                      {/* 股價與 52 週相對位階視覺化量條 */}
                      <div className="bg-slate-950/75 border border-slate-800 rounded-lg p-2 space-y-1.5">
                        <div className="flex items-baseline justify-between gap-2">
                          <div className="flex items-baseline gap-1.5">
                            <span
                              data-testid="detail-share-price"
                              className="text-sm font-bold font-mono text-slate-100"
                            >
                              {fmtPrice(invProfile.sharePriceLocal)}
                            </span>
                            {invProfile.priceCurrency && (
                              <span className="text-[10px] font-mono text-slate-400">
                                {invProfile.priceCurrency}
                              </span>
                            )}
                          </div>
                          <span className="text-[10px] font-mono text-emerald-300">
                            52W 位階:{' '}
                            <strong>
                              {posPct != null && Number.isFinite(posPct)
                                ? `${posPct.toFixed(1)}%`
                                : 'N/A'}
                            </strong>
                          </span>
                        </div>

                        <div data-testid="detail-52w-range-bar" className="space-y-1">
                          <div className="relative w-full h-2 rounded-full bg-slate-800 overflow-visible">
                            <div
                              className="h-full rounded-full bg-gradient-to-r from-sky-600 via-emerald-500 to-amber-400 opacity-75"
                              style={{
                                width: `${
                                  posPct != null && Number.isFinite(posPct)
                                    ? Math.min(Math.max(posPct, 2), 100)
                                    : 0
                                }%`,
                              }}
                            />
                            {posPct != null && Number.isFinite(posPct) && (
                              <span
                                title={`52 週股價位階 ${posPct.toFixed(1)}%`}
                                style={{ left: `${Math.min(Math.max(posPct, 0), 100)}%` }}
                                className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-2.5 h-2.5 rounded-full bg-white border-2 border-emerald-400 shadow"
                              />
                            )}
                          </div>
                          <div className="flex items-center justify-between text-[9px] font-mono text-slate-400">
                            <span>52W 低: {fmtPrice(invProfile.week52Low)}</span>
                            <span>52W 高: {fmtPrice(invProfile.week52High)}</span>
                          </div>
                        </div>
                      </div>

                      {/* 五項核心市場估值倍數網格 */}
                      <div className="grid grid-cols-5 gap-1 text-center">
                        <div className="bg-slate-950/75 border border-slate-800/80 p-1.5 rounded">
                          <span className="text-[8.5px] text-slate-400 block">Fwd P/E</span>
                          <span
                            className={`text-[10.5px] font-bold font-mono ${multColor(
                              invProfile.forwardPe,
                              'text-amber-300'
                            )}`}
                          >
                            {fmtMult(invProfile.forwardPe)}
                          </span>
                        </div>
                        <div className="bg-slate-950/75 border border-slate-800/80 p-1.5 rounded">
                          <span className="text-[8.5px] text-slate-400 block">Trail P/E</span>
                          <span
                            className={`text-[10.5px] font-bold font-mono ${multColor(
                              invProfile.trailingPe,
                              'text-slate-200'
                            )}`}
                          >
                            {fmtMult(invProfile.trailingPe)}
                          </span>
                        </div>
                        <div className="bg-slate-950/75 border border-slate-800/80 p-1.5 rounded">
                          <span className="text-[8.5px] text-slate-400 block">EV/EBITDA</span>
                          <span
                            className={`text-[10.5px] font-bold font-mono ${multColor(
                              invProfile.evToEbitda,
                              'text-sky-300'
                            )}`}
                          >
                            {fmtMult(invProfile.evToEbitda)}
                          </span>
                        </div>
                        <div className="bg-slate-950/75 border border-slate-800/80 p-1.5 rounded">
                          <span className="text-[8.5px] text-slate-400 block">EV/Sales</span>
                          <span
                            className={`text-[10.5px] font-bold font-mono ${multColor(
                              invProfile.evToSales,
                              'text-indigo-300'
                            )}`}
                          >
                            {fmtMult(invProfile.evToSales)}
                          </span>
                        </div>
                        <div className="bg-slate-950/75 border border-slate-800/80 p-1.5 rounded">
                          <span className="text-[8.5px] text-slate-400 block">Beta</span>
                          <span className="text-[10.5px] font-bold font-mono text-purple-300">
                            {invProfile.beta != null && Number.isFinite(invProfile.beta)
                              ? invProfile.beta.toFixed(2)
                              : 'N/A'}
                          </span>
                        </div>
                      </div>
                    </>
                  )}
                </div>
              );
            })()}

            {/* 3Y–4Y 年度財報趨勢面板 (Sparkline + Mini Table) */}
            <div data-testid="financial-history-panel" className="space-y-2 pt-1">
              <div className="flex items-center justify-between text-[11px] font-bold text-sky-300">
                <span className="flex items-center gap-1.5">
                  <TrendingUp className="w-3.5 h-3.5 text-sky-400" />
                  3Y–4Y 年度財報趨勢
                </span>
                {historyRows.length > 0 && (
                  <span className="text-[9px] font-mono text-slate-400">
                    {historyRows.length} 個會計年度
                  </span>
                )}
              </div>

              {historyLoading ? (
                <div className="text-[10px] text-slate-500 font-mono py-3 text-center bg-slate-900/50 rounded-lg border border-slate-800/70">
                  載入多年期歷史財報面板中...
                </div>
              ) : historyError ? (
                <div className="text-[10px] text-rose-300 py-2 px-2.5 flex items-center justify-between gap-2 bg-rose-950/30 rounded-lg border border-rose-800/60">
                  <span>{historyError}</span>
                  <button
                    type="button"
                    onClick={() =>
                      setHistoryRetry((prev) => ({
                        nodeId: node.id,
                        count: prev.nodeId === node.id ? prev.count + 1 : 1,
                      }))
                    }
                    className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 shrink-0"
                  >
                    重試
                  </button>
                </div>
              ) : historyRows.length === 0 ? (
                <div className="text-[10px] text-slate-500 italic py-2 text-center bg-slate-900/40 rounded-lg border border-slate-800/60">
                  暫無多年期年度歷史面板資料
                </div>
              ) : (
                <>
                  <FinancialHistorySparkline rows={historyRows} />

                  <div className="overflow-hidden rounded-lg border border-slate-800 bg-slate-900/60">
                    <table className="w-full text-[10px] font-mono">
                      <thead>
                        <tr className="bg-slate-950/80 text-slate-400 border-b border-slate-800">
                          <th className="py-1 px-2 text-left font-semibold">年度</th>
                          <th className="py-1 px-1.5 text-right font-semibold">營收($B)</th>
                          <th className="py-1 px-1.5 text-right font-semibold">GM%</th>
                          <th className="py-1 px-2 text-right font-semibold">OM%</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800/60">
                        {historyRows.map((h) => (
                          <tr key={h.fiscal_year} className="hover:bg-slate-800/40">
                            <td className="py-1 px-2 text-slate-200 font-semibold">FY{h.fiscal_year}</td>
                            <td className="py-1 px-1.5 text-right text-slate-200">
                              {h.annual_revenue_usd_bil != null ? `$${h.annual_revenue_usd_bil.toFixed(2)}` : '—'}
                            </td>
                            <td
                              className={`py-1 px-1.5 text-right ${
                                (h.gross_margin_pct ?? 0) < 0 ? 'text-rose-400' : 'text-emerald-400'
                              }`}
                            >
                              {h.gross_margin_pct != null ? `${h.gross_margin_pct.toFixed(1)}%` : '—'}
                            </td>
                            <td
                              className={`py-1 px-2 text-right ${
                                (h.operating_margin_pct ?? 0) < 0 ? 'text-rose-400' : 'text-indigo-300'
                              }`}
                            >
                              {h.operating_margin_pct != null ? `${h.operating_margin_pct.toFixed(1)}%` : '—'}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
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

            {/* 地緣政治標籤 (依狀態區分語意色彩) */}
            {invProfile.geopoliticalStatus !== 'CLEAN' && (
              <div
                className={`p-2 rounded-lg border text-[11px] flex items-start gap-1.5 ${
                  invProfile.geopoliticalStatus === 'ENTITY_LIST'
                    ? 'bg-rose-950/40 border-rose-800/80 text-rose-300'
                    : invProfile.geopoliticalStatus === 'CHIPS_ACT_BENEFICIARY'
                    ? 'bg-sky-950/40 border-sky-800/80 text-sky-300'
                    : 'bg-purple-950/40 border-purple-800/80 text-purple-300'
                }`}
              >
                <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
                <div>
                  <strong>
                    {invProfile.geopoliticalStatus === 'ENTITY_LIST'
                      ? '實體清單制裁：'
                      : invProfile.geopoliticalStatus === 'CHIPS_ACT_BENEFICIARY'
                      ? '美國 CHIPS 法案受惠：'
                      : '先進出口管制：'}
                  </strong>{' '}
                  <span className="font-mono uppercase font-bold">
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

            {/* 適用之真實出口管制法規引用 (geopolitical_restrictions) */}
            {(restrictions.length > 0 || (restrictionsLoading && invProfile.geopoliticalStatus !== 'CLEAN')) && (
              <div
                data-testid="detail-restrictions-section"
                className="p-2.5 rounded-lg bg-purple-950/25 border border-purple-800/70 space-y-2"
              >
                <div className="flex items-center justify-between text-[11px] font-bold text-purple-300">
                  <span className="flex items-center gap-1.5">
                    <ShieldAlert className="w-3.5 h-3.5 text-purple-400" />
                    出口管制法規引用 ({restrictions.length} 筆)
                  </span>
                  {restrictionsLoading && (
                    <span className="text-[9px] font-mono text-slate-400">載入中...</span>
                  )}
                </div>
                <div className="space-y-1.5">
                  {restrictions.map((r) => (
                    <div
                      key={r.restriction_id}
                      data-testid={`restriction-row-${r.restriction_id}`}
                      className="p-2 rounded bg-slate-950/80 border border-slate-800 text-[10px] space-y-1"
                    >
                      <div className="flex items-center justify-between gap-1.5 flex-wrap">
                        <span className="px-1.5 py-0.2 rounded bg-purple-950 text-purple-200 border border-purple-700 font-mono font-bold">
                          {r.regulating_country} → {r.target_country}
                        </span>
                        <span className="font-mono text-slate-400">生效 {r.effective_date}</span>
                      </div>
                      <div className="font-semibold text-slate-200 leading-snug">
                        {r.rule_name}
                      </div>
                      {r.threshold_description && (
                        <p className="text-slate-400 leading-relaxed">
                          {r.threshold_description}
                        </p>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* 資料溯源與新鮮度時間戳標記 */}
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
                {formattedFetchedAt && (
                  <div
                    data-testid="data-freshness-timestamp"
                    className="flex items-center gap-1 text-[9px] text-slate-400"
                  >
                    <Clock className="w-2.5 h-2.5 text-slate-500" />
                    <span>資料更新: {formattedFetchedAt}</span>
                  </div>
                )}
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
              Ghosh 供給驅動矩陣與共單調瓶頸網路向各階下游連鎖傳導。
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
                const chMeta = edge.flow_channel ? FLOW_CHANNEL_META[edge.flow_channel] : null;
                const sharePct = edge.supplier_revenue_share_pct ?? edge.revenue_exposure_pct;
                return (
                  <div
                    key={edge.id || `${edge.source}-${edge.target}-${edge.relation_type}`}
                    onClick={() => onSelectNode(supplier)}
                    className="p-2.5 bg-slate-950/60 border border-slate-800 hover:border-slate-700 rounded-lg cursor-pointer transition-all space-y-1.5 group"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-xs font-medium text-slate-200 group-hover:text-indigo-300 flex items-center gap-1.5 flex-wrap">
                          <span>{sNames.zhName}</span>
                          {sNames.enShort && (
                            <span className="text-[11px] text-sky-400 font-mono">({sNames.enShort})</span>
                          )}
                        </div>
                        <div className="flex items-center gap-1.5 flex-wrap mt-1">
                          {chMeta && (
                            <span
                              data-testid="edge-flow-channel"
                              className={`text-[9px] font-mono px-1.5 py-0.2 rounded border ${chMeta.badgeClass}`}
                            >
                              {chMeta.label}
                            </span>
                          )}
                          <span className="text-[10px] text-slate-500">
                            {relationBadge(edge.relation_type)} · 交期 {edge.lead_time_days} 天 · 依賴 {Math.round(edge.dependency_weight * 100)}% · 曝險 {sharePct}%
                          </span>
                        </div>
                      </div>
                      {edge.is_single_source && (
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-rose-950 text-rose-400 border border-rose-800 shrink-0">
                          獨家供貨
                        </span>
                      )}
                    </div>
                    {edge.qualitative_notes && (
                      <p
                        data-testid="edge-qualitative-note"
                        className="text-[10px] text-slate-400 leading-relaxed pl-2 border-l-2 border-emerald-800/70"
                      >
                        {edge.qualitative_notes}
                      </p>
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
                const chMeta = edge.flow_channel ? FLOW_CHANNEL_META[edge.flow_channel] : null;
                const sharePct = edge.supplier_revenue_share_pct ?? edge.revenue_exposure_pct;
                return (
                  <div
                    key={edge.id || `${edge.source}-${edge.target}-${edge.relation_type}`}
                    onClick={() => onSelectNode(customer)}
                    className="p-2.5 bg-slate-950/60 border border-slate-800 hover:border-slate-700 rounded-lg cursor-pointer transition-all space-y-1.5 group"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-xs font-medium text-slate-200 group-hover:text-indigo-300 flex items-center gap-1.5 flex-wrap">
                          <span>{cNames.zhName}</span>
                          {cNames.enShort && (
                            <span className="text-[11px] text-sky-400 font-mono">({cNames.enShort})</span>
                          )}
                        </div>
                        <div className="flex items-center gap-1.5 flex-wrap mt-1">
                          {chMeta && (
                            <span
                              data-testid="edge-flow-channel"
                              className={`text-[9px] font-mono px-1.5 py-0.2 rounded border ${chMeta.badgeClass}`}
                            >
                              {chMeta.label}
                            </span>
                          )}
                          <span className="text-[10px] text-slate-500">
                            {relationBadge(edge.relation_type)} · 客戶依賴 {Math.round(edge.dependency_weight * 100)}% · 營收佔比 {sharePct}%
                          </span>
                        </div>
                      </div>
                      {edge.is_single_source && (
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-rose-950 text-rose-400 border border-rose-800 shrink-0">
                          獨家瓶頸
                        </span>
                      )}
                    </div>
                    {edge.qualitative_notes && (
                      <p
                        data-testid="edge-qualitative-note"
                        className="text-[10px] text-slate-400 leading-relaxed pl-2 border-l-2 border-indigo-800/70"
                      >
                        {edge.qualitative_notes}
                      </p>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* 💼 求職者導航：本層級關鍵職缺與技能樹 */}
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
                    企業專屬招募職務方向 ({nodeNames.zhName} / {nodeNames.enShort})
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
      </div>
    </aside>
  );
};
