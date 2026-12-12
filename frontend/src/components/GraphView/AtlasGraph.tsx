import React, {
  useState,
  useMemo,
  useEffect,
  useCallback,
  useRef,
  useContext,
  useSyncExternalStore,
  createContext,
  memo,
} from 'react';
import {
  ReactFlow,
  ReactFlowProvider,
  Background,
  BackgroundVariant,
  Controls,
  MiniMap,
  Handle,
  Position,
  MarkerType,
  BaseEdge,
  getBezierPath,
  useReactFlow,
  type Node,
  type Edge,
  type NodeProps,
  type EdgeProps,
  type NodeTypes,
  type EdgeTypes,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import {
  AtlasNode,
  AtlasEdge,
  CanvasShockOverlay,
  InvestorFilter,
  Layer,
  LayoutOrder,
  SimulationMode,
  Subsector,
} from '../../types/atlas';
import {
  resolveNodeFinancialProfile,
  matchesInvestorFilter as checkInvestorMatch,
} from '../../data/investorData';
import { MajorCategory, getMajorRoleLabel } from '../../data/careerData';
import { formatNodeNames } from '../../utils/formatters';
import { computeAtlasLayout } from '../../utils/graphLayout';
import {
  Maximize2,
  AlertTriangle,
  ShieldAlert,
  Sparkles,
  Zap,
  Filter,
  X,
  ArrowRightLeft,
  Scissors,
  ArrowDownLeft,
} from 'lucide-react';

export interface FocusRequest {
  nodeIds: string[];
  nonce: number;
}

interface AtlasGraphProps {
  nodes: AtlasNode[];
  edges: AtlasEdge[];
  layers: Layer[];
  selectedLayers: number[];
  selectedSubsector?: Subsector | null;
  onClearSubsector?: () => void;
  selectedNode: AtlasNode | null;
  onSelectNode: (node: AtlasNode | null) => void;
  shockMap?: Record<string, CanvasShockOverlay>;
  simulationMode?: SimulationMode | null;
  activePropagationEdgeIds?: number[];
  blockedEdgeIds?: number[];
  isCareerMode?: boolean;
  selectedMajor?: MajorCategory | 'ALL';
  isInvestorMode?: boolean;
  investorFilter?: InvestorFilter;
  isBeginnerTour?: boolean;
  tourFeaturedNodeIds?: string[];
  focusRequest?: FocusRequest | null;
  onRestoreAllLayers?: () => void;
  layoutOrder?: LayoutOrder;
  onLayoutOrderChange?: (order: LayoutOrder) => void;
}

type EdgeDensityMode = 'SMART' | 'SINGLE_SOURCE' | 'ALL';
type NodeHoverRole = 'self' | 'neighbor' | 'none';
type EdgeHoverRole = 'incoming' | 'outgoing' | 'none';

const LAYER_COLORS: Record<number, string> = {
  1: '#3B82F6',
  2: '#06B6D4',
  3: '#10B981',
  4: '#F59E0B',
  5: '#EF4444',
  6: '#8B5CF6',
  7: '#EC4899',
  8: '#6366F1',
};

const CARD_WIDTH = 220;
const CARD_HEIGHT = 82;
const COL_SPACING = 340;
const ROW_GAP = 14;
const SUBSECTOR_GAP = 26;
const HEADER_OFFSET_Y = 104;

// ============================================================================
// Decoupled O(deg) Transient Hover Store (Eliminates rfNodes/rfEdges rebuild)
// ============================================================================

class GraphHoverStore {
  private hoveredId: string | null = null;
  private neighborsByNode = new Map<string, Set<string>>();
  private listeners = new Set<() => void>();
  private onActiveChange: ((active: boolean) => void) | null = null;

  setActiveCallback(cb: ((active: boolean) => void) | null): void {
    this.onActiveChange = cb;
  }

  setNeighbors(map: Map<string, Set<string>>): void {
    this.neighborsByNode = map;
  }

  setHovered(id: string | null): void {
    if (this.hoveredId === id) return;
    this.hoveredId = id;
    this.onActiveChange?.(id !== null);
    this.listeners.forEach((fn) => fn());
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getNodeRole(nodeId: string): NodeHoverRole {
    if (!this.hoveredId) return 'none';
    if (this.hoveredId === nodeId) return 'self';
    return this.neighborsByNode.get(this.hoveredId)?.has(nodeId) ? 'neighbor' : 'none';
  }

  getEdgeRole(sourceId: string, targetId: string): EdgeHoverRole {
    if (!this.hoveredId) return 'none';
    if (targetId === this.hoveredId) return 'incoming';
    if (sourceId === this.hoveredId) return 'outgoing';
    return 'none';
  }
}

const HoverStoreContext = createContext<GraphHoverStore | null>(null);
const NOOP_SUBSCRIBE = () => () => {};

// ============================================================================
// Custom Node Types
// ============================================================================

interface CompanyNodeData extends Record<string, unknown> {
  atlasNode: AtlasNode;
  layerColor: string;
  isSelected: boolean;
  isDimmed: boolean;
  isSubsectorMatch: boolean;
  isSubsectorFilterActive: boolean;
  isTourFeatured: boolean;
  shockInfo?: CanvasShockOverlay;
  isCareerMode: boolean;
  selectedMajor: MajorCategory | 'ALL';
  matchesCareerMajor: boolean;
  isInvestorMode: boolean;
  matchesInvestorFilter: boolean;
}

interface LayerHeaderData extends Record<string, unknown> {
  layerId: number;
  code: string;
  nameZh: string;
  nameEn: string;
  color: string;
  nodeCount: number;
  riskLevel: number;
  laneHeight: number;
}

interface AtlasEdgeData extends Record<string, unknown> {
  isSameColumn: boolean;
  isSingleSource: boolean;
  isShockEdge: boolean;
  isBlockedEdge?: boolean;
  isDemandEdge?: boolean;
  dependencyWeight: number;
}

type CompanyRFNode = Node<CompanyNodeData, 'companyNode'>;
type LayerHeaderRFNode = Node<LayerHeaderData, 'layerHeader'>;
type AtlasRFNode = CompanyRFNode | LayerHeaderRFNode;
type AtlasRFEdge = Edge<AtlasEdgeData, 'atlasEdge'>;

const LayerHeaderNode = memo(({ data }: NodeProps<LayerHeaderRFNode>) => {
  return (
    <div
      data-testid={`layer-header-${data.code}`}
      className="pointer-events-none select-none relative"
      style={{ width: CARD_WIDTH }}
    >
      {/* 柔和垂直背景欄帶 (保持 8 層視覺對齊) */}
      <div
        className="absolute left-[-12px] top-[76px] rounded-xl border border-dashed"
        style={{
          width: CARD_WIDTH + 24,
          height: data.laneHeight,
          borderColor: `${data.color}28`,
          background: `linear-gradient(180deg, ${data.color}0B 0%, rgba(15,23,42,0.18) 100%)`,
        }}
      />

      {/* 層級標頭卡片 */}
      <div
        className="rounded-xl px-3 py-2 bg-slate-900/95 border shadow-lg backdrop-blur-sm"
        style={{ borderColor: `${data.color}66` }}
      >
        <div className="flex items-center justify-between gap-1.5">
          <div className="flex items-center gap-1.5 min-w-0">
            <span
              className="text-[11px] font-black font-mono px-1.5 py-0.5 rounded"
              style={{ backgroundColor: `${data.color}28`, color: data.color }}
            >
              {data.code}
            </span>
            <span className="text-xs font-bold text-slate-100 truncate">
              {data.nameZh}
            </span>
          </div>
          <span className="text-[10px] font-mono text-slate-400 shrink-0">
            {data.nodeCount}家
          </span>
        </div>
        <div className="flex items-center justify-between mt-1">
          <span className="text-[9px] text-slate-400 font-mono truncate pr-2">
            {data.nameEn}
          </span>
          <span className="text-[9px] font-mono text-rose-400 shrink-0">
            Lv.{data.riskLevel}
          </span>
        </div>
      </div>
    </div>
  );
});
LayerHeaderNode.displayName = 'LayerHeaderNode';

const CompanyNode = memo(({ data }: NodeProps<CompanyRFNode>) => {
  const {
    atlasNode: node,
    layerColor,
    isSelected,
    isDimmed,
    isSubsectorMatch,
    isSubsectorFilterActive,
    isTourFeatured,
    shockInfo,
    isCareerMode,
    selectedMajor,
    matchesCareerMajor,
    isInvestorMode,
    matchesInvestorFilter,
  } = data;

  const hoverStore = useContext(HoverStoreContext);
  const hoverRole: NodeHoverRole = useSyncExternalStore(
    hoverStore ? hoverStore.subscribe : NOOP_SUBSCRIBE,
    () => (hoverStore ? hoverStore.getNodeRole(node.id) : 'none')
  );

  const names = formatNodeNames(node);
  const invProfile = resolveNodeFinancialProfile(node);
  const isShocked = Boolean(shockInfo);
  const isDemandShock = shockInfo?.mode === 'DEMAND_PULL';
  const isExporterOnly = Boolean(
    shockInfo && !isDemandShock && shockInfo.is_exporter_affected && shockInfo.severity_pct <= 0
  );
  const nodeHiringMajors = node.metadata?.hiring_majors as string[] | undefined;

  // 動態邊框與強調色 (紅橘=正向供給斷鏈、紫琥珀=切邊出口商、冷靛紫=反向需求長鞭)
  let accentColor = layerColor;
  let cardBg = 'bg-slate-900/95';
  let ringClass = '';

  if (isShocked) {
    if (isDemandShock) {
      accentColor = shockInfo!.is_trigger ? '#6366F1' : '#8B5CF6';
      cardBg = shockInfo!.is_trigger ? 'bg-indigo-950/95' : 'bg-violet-950/90';
      ringClass = shockInfo!.is_trigger
        ? 'ring-2 ring-indigo-400/90 shadow-lg shadow-indigo-950/80'
        : 'ring-1 ring-violet-400/75 shadow-md shadow-violet-950/60';
    } else if (isExporterOnly) {
      accentColor = '#C084FC';
      cardBg = 'bg-purple-950/90';
      ringClass = 'ring-1 ring-purple-400/80 shadow-md shadow-purple-950/60';
    } else {
      accentColor = shockInfo!.is_trigger ? '#EF4444' : '#F97316';
      cardBg = shockInfo!.is_trigger ? 'bg-rose-950/95' : 'bg-orange-950/90';
      ringClass = shockInfo!.is_trigger
        ? 'ring-2 ring-rose-500/80 shadow-lg shadow-rose-950/70'
        : 'ring-1 ring-orange-500/70 shadow-md shadow-orange-950/50';
    }
  } else if (isSelected) {
    ringClass = 'ring-2 ring-sky-400 shadow-lg shadow-sky-950/70';
  } else if (hoverRole === 'self') {
    ringClass = 'ring-2 ring-sky-400/90 shadow-lg shadow-sky-950/60';
  } else if (isTourFeatured) {
    accentColor = '#818CF8';
    ringClass = 'ring-2 ring-indigo-400/90 shadow-lg shadow-indigo-950/60';
  } else if (isSubsectorFilterActive && isSubsectorMatch) {
    accentColor = '#22D3EE';
    ringClass = 'ring-2 ring-cyan-400/80 shadow-md shadow-cyan-950/60';
  } else if (isInvestorMode && matchesInvestorFilter) {
    accentColor = '#F59E0B';
    ringClass = 'ring-1 ring-amber-500/75 shadow-md shadow-amber-950/40';
  } else if (isCareerMode && selectedMajor !== 'ALL' && matchesCareerMajor) {
    accentColor = '#10B981';
    ringClass = 'ring-1 ring-emerald-500/80 shadow-md shadow-emerald-950/40';
  }

  // 求職模式角色標籤
  let careerTag = '';
  if (isCareerMode) {
    if (selectedMajor === 'ALL') {
      const cnt = nodeHiringMajors?.length || 0;
      careerTag = cnt > 0 ? `招募 ${cnt} 領域` : '專業招募中';
    } else if (matchesCareerMajor) {
      careerTag = getMajorRoleLabel(selectedMajor, node.layer_id);
    } else {
      careerTag = '非本科主力';
    }
  }

  // 地緣政治簡短標籤
  const geoShort =
    invProfile?.geopoliticalStatus === 'ENTITY_LIST'
      ? { text: '實體清單', cls: 'bg-rose-950 text-rose-300 border-rose-700' }
      : invProfile?.geopoliticalStatus === 'EXPORT_CONTROLLED'
      ? { text: '出口管制', cls: 'bg-purple-950 text-purple-300 border-purple-700' }
      : invProfile?.geopoliticalStatus === 'CHIPS_ACT_BENEFICIARY'
      ? { text: 'CHIPS受惠', cls: 'bg-sky-950 text-sky-300 border-sky-700' }
      : null;

  const subsectorShort = node.subsector?.name_zh
    ? node.subsector.name_zh.replace(/\s*\(.*?\)\s*/g, '').slice(0, 12)
    : '';

  return (
    <div
      data-testid={`company-node-${node.id}`}
      data-hover-role={hoverRole}
      data-selected={isSelected ? 'true' : 'false'}
      style={{
        width: CARD_WIDTH,
        minHeight: CARD_HEIGHT,
        borderColor: isSelected || hoverRole === 'self' ? '#38BDF8' : `${accentColor}99`,
        opacity: isDimmed ? 0.2 : 1,
      }}
      className={`atlas-node-card relative rounded-xl border ${cardBg} ${ringClass} px-2.5 py-2 transition-all duration-150 cursor-pointer hover:brightness-110 select-none overflow-visible`}
    >
      {/* 左側層級/狀態強調條 */}
      <div
        className="absolute left-0 top-1.5 bottom-1.5 w-1 rounded-r-full"
        style={{ backgroundColor: accentColor }}
      />

      {/* React Flow 四向分流連接點：正向左入右出 (42%)、同欄右出右入弧線 / 逆欄左出右入 (66%) */}
      <Handle
        id="in-left"
        type="target"
        position={Position.Left}
        style={{ top: '42%' }}
        className="!w-2 !h-2 !bg-slate-600 !border-slate-400 !opacity-70"
      />
      <Handle
        id="out-left"
        type="source"
        position={Position.Left}
        style={{ top: '66%' }}
        className="!w-1.5 !h-1.5 !bg-slate-700 !border-slate-500 !opacity-45"
      />
      <Handle
        id="out-right"
        type="source"
        position={Position.Right}
        style={{ top: '42%' }}
        className="!w-2 !h-2 !bg-slate-600 !border-slate-400 !opacity-70"
      />
      <Handle
        id="in-right"
        type="target"
        position={Position.Right}
        style={{ top: '66%' }}
        className="!w-1.5 !h-1.5 !bg-slate-700 !border-slate-500 !opacity-45"
      />

      {/* 右上角衝擊受損徽章 或 導覽聚光燈徽章 */}
      {isShocked && isDemandShock && (
        <div
          data-testid={`demand-badge-${node.id}`}
          className={`absolute -top-2.5 right-2 px-1.5 py-0.5 rounded-md text-[10px] font-mono font-black text-white shadow flex items-center gap-0.5 ${
            shockInfo!.is_trigger ? 'bg-indigo-600' : 'bg-violet-600'
          }`}
        >
          <ArrowDownLeft className="w-2.5 h-2.5" />
          {shockInfo!.is_trigger
            ? `-${shockInfo!.linear_order_drop_pct ?? shockInfo!.severity_pct}%`
            : `-${(shockInfo!.bullwhip_order_drop_pct ?? shockInfo!.severity_pct).toFixed(1)}%`}
        </div>
      )}

      {isShocked && !isDemandShock && isExporterOnly && (
        <div
          data-testid={`exporter-badge-${node.id}`}
          className="absolute -top-2.5 right-2 px-1.5 py-0.5 rounded-md text-[10px] font-mono font-black text-white shadow flex items-center gap-0.5 bg-purple-600"
        >
          <Scissors className="w-2.5 h-2.5" />
          -${(shockInfo!.exporter_revenue_foregone_bil ?? 0).toFixed(2)}B
        </div>
      )}

      {isShocked && !isDemandShock && !isExporterOnly && (
        <div
          className={`absolute -top-2.5 right-2 px-1.5 py-0.5 rounded-md text-[10px] font-mono font-black text-white shadow flex items-center gap-0.5 ${
            shockInfo!.is_trigger ? 'bg-rose-600' : 'bg-orange-600'
          }`}
        >
          <Zap className="w-2.5 h-2.5" />
          -{shockInfo!.severity_pct}%
          {shockInfo!.is_exporter_affected && (
            <Scissors className="w-2.5 h-2.5 text-purple-200 ml-0.5" aria-label="同時受雙邊切邊影響" />
          )}
        </div>
      )}

      {!isShocked && isTourFeatured && (
        <div className="absolute -top-2.5 right-2 px-1.5 py-0.5 rounded-md text-[9px] font-bold bg-indigo-600 text-white shadow flex items-center gap-0.5">
          <Sparkles className="w-2.5 h-2.5" />
          導覽焦點
        </div>
      )}

      {/* 第一行：中文名 + 英文簡稱 + 剛性瓶頸燈號 */}
      <div className="pl-1.5 flex items-center justify-between gap-1">
        <div className="min-w-0 flex items-baseline gap-1">
          <span className="text-[12px] font-bold text-slate-100 truncate leading-tight">
            {names.zhName}
          </span>
          {names.enShort && (
            <span className="text-[10px] font-mono text-sky-400 truncate">
              {names.enShort}
            </span>
          )}
        </div>
        {!isShocked && (
          <span
            title={`替代彈性 CES=${node.elasticity_score} (${
              node.elasticity_score < 0.2 ? '極度剛性單點瓶頸' : '具替代彈性'
            })`}
            className={`w-2 h-2 rounded-full shrink-0 ${
              node.elasticity_score < 0.2 ? 'bg-rose-500' : 'bg-emerald-500/80'
            }`}
          />
        )}
      </div>

      {/* 第二行：次產業標籤 + 國別/代號 */}
      <div className="pl-1.5 mt-1 flex items-center justify-between gap-1 text-[9px]">
        <span className="text-slate-400 truncate">
          {subsectorShort || node.name_en}
        </span>
        <span className="font-mono text-slate-400 bg-slate-950/80 px-1 py-0.2 rounded border border-slate-800 shrink-0">
          {invProfile?.headquartersCountry || node.metadata?.country || ''} {invProfile?.ticker || node.metadata?.ticker || ''}
        </span>
      </div>

      {/* 第三行：動態視角關鍵指標 */}
      <div className="pl-1.5 mt-1.5 pt-1 border-t border-slate-800/80 flex items-center justify-between gap-1 text-[10px] font-mono">
        {isShocked ? (
          isDemandShock ? (
            <>
              <span className="text-sky-300 font-bold truncate">
                {shockInfo!.is_trigger
                  ? '終端砍單源'
                  : `線 -${(shockInfo!.linear_order_drop_pct ?? 0).toFixed(1)}%`}
              </span>
              <span className="text-violet-300 font-bold shrink-0">
                {shockInfo!.is_trigger
                  ? '需求起點'
                  : shockInfo!.entity_scope === 'INTERNAL_DIVISION'
                  ? '內部隔離 $0'
                  : `鞭 $${(shockInfo!.bullwhip_va_loss_bil ?? 0).toFixed(2)}B`}
              </span>
            </>
          ) : isExporterOnly ? (
            <>
              <span className="text-purple-300 font-bold truncate">
                出口切邊 ({shockInfo!.exporter_blocked_share_pct?.toFixed(0) ?? 0}%)
              </span>
              <span className="text-amber-300 font-bold shrink-0">
                VA -${(shockInfo!.exporter_va_foregone_bil ?? 0).toFixed(2)}B
              </span>
            </>
          ) : (
            <>
              <span className="text-rose-300 font-bold truncate">
                {shockInfo!.is_trigger
                  ? '外生衝擊源'
                  : shockInfo!.is_blocked_buyer
                  ? '遭切邊斷料'
                  : `Tier ${shockInfo!.depth} 連鎖`}
              </span>
              <span className="text-amber-300 font-bold shrink-0">
                {shockInfo!.entity_scope === 'INTERNAL_DIVISION'
                  ? '內部隔離 $0'
                  : `VA $${(shockInfo!.value_added_loss_bil ?? 0).toFixed(2)}B`}
              </span>
            </>
          )
        ) : isCareerMode ? (
          <>
            <span
              className={`truncate font-sans font-semibold ${
                matchesCareerMajor ? 'text-emerald-300' : 'text-slate-500'
              }`}
            >
              {careerTag}
            </span>
            <span className="text-[9px] text-slate-400 shrink-0">
              L{node.layer_id}
            </span>
          </>
        ) : isInvestorMode ? (
          <>
            <div className="flex items-center gap-1 min-w-0">
              <span className="text-amber-300 font-bold shrink-0">
                GM {invProfile ? `${invProfile.grossMarginPct.toFixed(0)}%` : 'N/A'}
              </span>
              {invProfile?.moatTier === 'WIDE_MOAT' && (
                <span className="text-[8px] px-1 rounded bg-amber-950 text-amber-300 border border-amber-800 shrink-0">
                  寬護城河
                </span>
              )}
            </div>
            <div className="flex items-center gap-1 shrink-0">
              {invProfile?.highConcentrationCustomer && (
                <AlertTriangle
                  className="w-3 h-3 text-rose-400"
                  aria-label="高客戶集中度"
                />
              )}
              {geoShort && (
                <span className={`text-[8px] px-1 rounded border ${geoShort.cls}`}>
                  {geoShort.text}
                </span>
              )}
            </div>
          </>
        ) : isSubsectorFilterActive && isSubsectorMatch && node.subsector ? (
          <>
            <span className="text-cyan-300 font-bold">
              HHI {Math.round(node.subsector.hhi_index).toLocaleString()}
            </span>
            <span className="text-slate-300">
              市佔 {node.global_market_share_pct}%
            </span>
          </>
        ) : (
          <>
            <span className="text-slate-300">
              市佔 <strong className="text-indigo-300">{node.global_market_share_pct}%</strong>
            </span>
            <span className="text-slate-400">
              {invProfile
                ? `GM ${invProfile.grossMarginPct.toFixed(0)}%`
                : `彈性 ${node.elasticity_score}`}
            </span>
          </>
        )}
      </div>
    </div>
  );
});
CompanyNode.displayName = 'CompanyNode';

// ============================================================================
// Unified Custom Edge: Handles Lateral Arc + Normal Bezier + O(deg) Hover Glow
// ============================================================================

const AtlasFlowEdge = memo((props: EdgeProps<AtlasRFEdge>) => {
  const {
    id,
    source,
    target,
    sourceX,
    sourceY,
    targetX,
    targetY,
    sourcePosition,
    targetPosition,
    style,
    markerEnd,
    data,
  } = props;

  const hoverStore = useContext(HoverStoreContext);
  const hoverEdgeRole: EdgeHoverRole = useSyncExternalStore(
    hoverStore ? hoverStore.subscribe : NOOP_SUBSCRIBE,
    () => (hoverStore ? hoverStore.getEdgeRole(source, target) : 'none')
  );

  const dx = targetX - sourceX;
  const dy = targetY - sourceY;

  let edgePath: string;
  if (data?.isSameColumn || Math.abs(dx) < 24) {
    // 同欄位連線 (out-right -> in-right)：完全在右側通道繞出弧線，絕不穿透任何卡片
    const arcBulge = Math.min(Math.max(Math.abs(dy) * 0.18, 36), 96);
    const cpX = Math.max(sourceX, targetX) + arcBulge;
    edgePath = `M ${sourceX} ${sourceY} C ${cpX} ${sourceY}, ${cpX} ${targetY}, ${targetX} ${targetY}`;
  } else {
    [edgePath] = getBezierPath({
      sourceX,
      sourceY,
      sourcePosition,
      targetX,
      targetY,
      targetPosition,
      curvature: 0.32,
    });
  }

  const isHoverRelated = hoverEdgeRole !== 'none';
  const isShockEdge = Boolean(data?.isShockEdge);
  const isBlockedEdge = Boolean(data?.isBlockedEdge);
  const isDemandEdge = Boolean(data?.isDemandEdge);

  let effectiveStyle = style;
  let effectiveMarkerEnd = markerEnd;
  let extraClass = '';

  if (isHoverRelated && !isShockEdge && !isBlockedEdge && !isDemandEdge) {
    const hoverStroke = data?.isSingleSource
      ? '#F43F5E'
      : hoverEdgeRole === 'incoming'
      ? '#34D399'
      : '#38BDF8';
    const hoverMarkerId = data?.isSingleSource
      ? 'url(#atlas-hover-arrow-rose)'
      : hoverEdgeRole === 'incoming'
      ? 'url(#atlas-hover-arrow-emerald)'
      : 'url(#atlas-hover-arrow-sky)';

    effectiveStyle = {
      ...style,
      stroke: hoverStroke,
      opacity: 0.96,
      strokeWidth: Math.max((data?.dependencyWeight ?? 0.5) * 3.0, 2.1),
      strokeDasharray: undefined,
    };
    effectiveMarkerEnd = hoverMarkerId;
    if (data?.isSingleSource || hoverEdgeRole === 'outgoing') {
      extraClass = 'atlas-edge-hover-animated';
    }
  }

  return (
    <g
      className="atlas-edge-group"
      data-hover-edge={isHoverRelated ? 'related' : 'none'}
      data-shock-edge={isShockEdge ? 'true' : 'false'}
      data-blocked-edge={isBlockedEdge ? 'true' : 'false'}
      data-demand-edge={isDemandEdge ? 'true' : 'false'}
    >
      <BaseEdge
        id={id}
        path={edgePath}
        style={effectiveStyle}
        markerEnd={effectiveMarkerEnd}
        className={extraClass}
      />
    </g>
  );
});
AtlasFlowEdge.displayName = 'AtlasFlowEdge';

const NODE_TYPES: NodeTypes = {
  companyNode: CompanyNode,
  layerHeader: LayerHeaderNode,
};

const EDGE_TYPES: EdgeTypes = {
  atlasEdge: AtlasFlowEdge,
};

// ============================================================================
// Inner Canvas (has access to useReactFlow)
// ============================================================================

const AtlasGraphInner: React.FC<AtlasGraphProps> = ({
  nodes,
  edges,
  layers,
  selectedLayers,
  selectedSubsector = null,
  onClearSubsector,
  selectedNode,
  onSelectNode,
  shockMap = {},
  simulationMode = null,
  activePropagationEdgeIds,
  blockedEdgeIds,
  isCareerMode = false,
  selectedMajor = 'ALL',
  isInvestorMode = false,
  investorFilter = 'ALL',
  isBeginnerTour = false,
  tourFeaturedNodeIds = [],
  focusRequest = null,
  onRestoreAllLayers,
  layoutOrder: controlledLayoutOrder,
  onLayoutOrderChange,
}) => {
  const { fitView } = useReactFlow();
  const [edgeDensity, setEdgeDensity] = useState<EdgeDensityMode>('SMART');
  const [internalLayoutOrder, setInternalLayoutOrder] = useState<LayoutOrder>('INDUSTRY');
  const layoutOrder: LayoutOrder = controlledLayoutOrder ?? internalLayoutOrder;
  const setLayoutOrder = useCallback(
    (next: LayoutOrder) => {
      if (onLayoutOrderChange) {
        onLayoutOrderChange(next);
      } else {
        setInternalLayoutOrder(next);
      }
    },
    [onLayoutOrderChange]
  );
  const [hasInitialFit, setHasInitialFit] = useState(false);

  const canvasWrapRef = useRef<HTMLDivElement | null>(null);
  const hoverStoreRef = useRef<GraphHoverStore | null>(null);
  if (!hoverStoreRef.current) {
    hoverStoreRef.current = new GraphHoverStore();
  }
  const hoverStore = hoverStoreRef.current;

  useEffect(() => {
    hoverStore.setActiveCallback((active) => {
      if (canvasWrapRef.current) {
        canvasWrapRef.current.dataset.hoverActive = active ? 'true' : 'false';
      }
    });
    return () => hoverStore.setActiveCallback(null);
  }, [hoverStore]);

  const visibleNodes = useMemo(
    () => nodes.filter((n) => selectedLayers.includes(n.layer_id)),
    [nodes, selectedLayers]
  );

  const visibleNodeMap = useMemo(
    () => new Map(visibleNodes.map((n) => [n.id, n])),
    [visibleNodes]
  );

  const visibleEdges = useMemo(
    () => edges.filter((e) => visibleNodeMap.has(e.source) && visibleNodeMap.has(e.target)),
    [edges, visibleNodeMap]
  );

  // 若已選取節點所屬層級已被隱藏，不以該不可見節點淡化全圖
  const selectedFocusId =
    selectedNode && visibleNodeMap.has(selectedNode.id) ? selectedNode.id : null;
  const hasShock = Object.keys(shockMap).length > 0;
  const isSubsectorFilterActive = selectedSubsector !== null;

  const connectedToSelectedFocus = useMemo(() => {
    if (!selectedFocusId) return null;
    const ids = new Set<string>([selectedFocusId]);
    for (const e of visibleEdges) {
      if (e.source === selectedFocusId) ids.add(e.target);
      if (e.target === selectedFocusId) ids.add(e.source);
    }
    return ids;
  }, [selectedFocusId, visibleEdges]);

  const tourFeaturedSet = useMemo(
    () => new Set(isBeginnerTour ? tourFeaturedNodeIds : []),
    [isBeginnerTour, tourFeaturedNodeIds]
  );

  // 是否允許懸停時淡化無關卡片 (當已有更高優先序模式或選中鎖定時不干擾)
  const shouldHoverDimNodes =
    !hasShock &&
    !(isBeginnerTour && tourFeaturedSet.size > 0) &&
    !isSubsectorFilterActive &&
    !(isInvestorMode && investorFilter !== 'ALL') &&
    !(isCareerMode && selectedMajor !== 'ALL') &&
    selectedFocusId === null;

  // ==========================================================================
  // Bidirectional Sugiyama Barycenter + Industry / Topology Order Auto-Layout
  // ==========================================================================
  const layoutResult = useMemo(() => {
    const computed = computeAtlasLayout(
      visibleNodes,
      visibleEdges,
      selectedLayers,
      layoutOrder,
      {
        cardHeight: CARD_HEIGHT,
        colSpacing: COL_SPACING,
        rowGap: ROW_GAP,
        subsectorGap: SUBSECTOR_GAP,
        headerOffsetY: HEADER_OFFSET_Y,
        sweeps: 3,
      }
    );

    const layerMetaMap = new Map(layers.map((l) => [l.layer_id, l]));
    const countByLayer = new Map<number, number>();
    for (const n of visibleNodes) {
      countByLayer.set(n.layer_id, (countByLayer.get(n.layer_id) || 0) + 1);
    }

    const layerHeaderEntries: LayerHeaderRFNode[] = computed.orderedLayerIds.map((lid, colIdx) => {
      const lMeta = layerMetaMap.get(lid);
      return {
        id: `__layer_header_${lid}`,
        type: 'layerHeader',
        position: { x: colIdx * COL_SPACING, y: 0 },
        initialWidth: CARD_WIDTH,
        initialHeight: 58,
        draggable: false,
        selectable: false,
        focusable: false,
        zIndex: -10,
        data: {
          layerId: lid,
          code: lMeta?.code || `L${lid}`,
          nameZh: lMeta?.name_zh || `Layer ${lid}`,
          nameEn: lMeta?.name_en || '',
          color: LAYER_COLORS[lid] || '#94A3B8',
          nodeCount: countByLayer.get(lid) || 0,
          riskLevel: lMeta?.bottleneck_risk_level ?? 3,
          laneHeight: computed.laneHeights.get(lid) ?? 240,
        },
      };
    });

    return {
      nodePositions: computed.nodePositions,
      layerColumnMap: computed.layerColumnMap,
      layerHeaderEntries,
    };
  }, [visibleNodes, visibleEdges, selectedLayers, layoutOrder, layers]);

  // 組裝 React Flow 節點陣列 (嚴格與暫態 hover 解耦，滑鼠懸停零重建)
  const rfNodes: AtlasRFNode[] = useMemo(() => {
    const companyRFNodes: CompanyRFNode[] = visibleNodes.map((node) => {
      const pos = layoutResult.nodePositions.get(node.id) || { x: 0, y: HEADER_OFFSET_Y };
      const isSelected = selectedNode?.id === node.id;
      const shockInfo = shockMap[node.id];
      const isShocked = Boolean(shockInfo);
      const isSubsectorMatch =
        selectedSubsector !== null && node.subsector_id === selectedSubsector.subsector_id;
      const isTourFeatured = tourFeaturedSet.has(node.id);

      const matchesInvestorFilter =
        !isInvestorMode || checkInvestorMatch(node, investorFilter);

      const nodeHiringMajors = node.metadata?.hiring_majors as string[] | undefined;
      const matchesCareerMajor =
        !isCareerMode ||
        selectedMajor === 'ALL' ||
        Boolean(nodeHiringMajors?.includes(selectedMajor));

      const isConnected = connectedToSelectedFocus?.has(node.id) ?? true;

      // 明確優先序防衝突淡化：已選中 > 衝擊熱圖 > 導覽聚光 > 次產業聚焦 > 投資人篩選 > 求職科系 > 點擊連線聚焦
      let isDimmed = false;
      if (isSelected) {
        isDimmed = false;
      } else if (hasShock) {
        isDimmed = !isShocked;
      } else if (isBeginnerTour && tourFeaturedSet.size > 0) {
        isDimmed = !isTourFeatured;
      } else if (isSubsectorFilterActive) {
        isDimmed = !isSubsectorMatch;
      } else if (isInvestorMode && investorFilter !== 'ALL') {
        isDimmed = !matchesInvestorFilter;
      } else if (isCareerMode && selectedMajor !== 'ALL') {
        isDimmed = !matchesCareerMajor;
      } else if (selectedFocusId !== null) {
        isDimmed = !isConnected;
      }

      return {
        id: node.id,
        type: 'companyNode',
        position: pos,
        initialWidth: CARD_WIDTH,
        initialHeight: CARD_HEIGHT,
        draggable: false,
        selected: isSelected,
        zIndex: isSelected || isShocked ? 30 : isSubsectorMatch || isTourFeatured ? 20 : 10,
        data: {
          atlasNode: node,
          layerColor: LAYER_COLORS[node.layer_id] || '#94A3B8',
          isSelected,
          isDimmed,
          isSubsectorMatch,
          isSubsectorFilterActive,
          isTourFeatured,
          shockInfo,
          isCareerMode,
          selectedMajor,
          matchesCareerMajor,
          isInvestorMode,
          matchesInvestorFilter,
        },
      };
    });

    return [...layoutResult.layerHeaderEntries, ...companyRFNodes];
  }, [
    visibleNodes,
    layoutResult,
    selectedNode,
    shockMap,
    selectedSubsector,
    tourFeaturedSet,
    isInvestorMode,
    investorFilter,
    isCareerMode,
    selectedMajor,
    connectedToSelectedFocus,
    selectedFocusId,
    hasShock,
    isSubsectorFilterActive,
    isBeginnerTour,
  ]);

  const activePropagationEdgeSet = useMemo(() => {
    if (!activePropagationEdgeIds) return null;
    return new Set(activePropagationEdgeIds.map((id) => String(id)));
  }, [activePropagationEdgeIds]);

  const blockedEdgeSet = useMemo(() => {
    if (!blockedEdgeIds || blockedEdgeIds.length === 0) return null;
    return new Set(blockedEdgeIds.map((id) => String(id)));
  }, [blockedEdgeIds]);

  const isDemandPullMode = simulationMode === 'DEMAND_PULL';

  // 組裝 React Flow 邊陣列 (嚴格依 active_propagation_edge_ids / blocked_edge_ids / active_demand_edge_ids 區分視覺模式)
  const rfEdges: AtlasRFEdge[] = useMemo(() => {
    const out: AtlasRFEdge[] = [];
    for (const edge of visibleEdges) {
      const edgeKey = String(edge.id);
      const isBlockedEdge = Boolean(hasShock && blockedEdgeSet && blockedEdgeSet.has(edgeKey));
      const isActiveSimEdge =
        hasShock && activePropagationEdgeSet !== null
          ? activePropagationEdgeSet.has(edgeKey)
          : false;
      const isDemandEdge = Boolean(isDemandPullMode && isActiveSimEdge);
      const isShockEdge = Boolean(!isDemandPullMode && isActiveSimEdge && !isBlockedEdge);

      const isOutgoingFromFocus = selectedFocusId !== null && edge.source === selectedFocusId;
      const isIncomingToFocus = selectedFocusId !== null && edge.target === selectedFocusId;
      const isRelatedToFocus = isOutgoingFromFocus || isIncomingToFocus;

      const srcNode = visibleNodeMap.get(edge.source);
      const tgtNode = visibleNodeMap.get(edge.target);
      const isRelatedToSubsector =
        isSubsectorFilterActive &&
        (srcNode?.subsector_id === selectedSubsector?.subsector_id ||
          tgtNode?.subsector_id === selectedSubsector?.subsector_id);

      // 「僅獨家瓶頸」模式濾除無關非獨家邊，確保畫布極度乾淨（絕不濾除活躍衝擊/切邊/需求波邊）
      if (
        edgeDensity === 'SINGLE_SOURCE' &&
        !edge.is_single_source &&
        !isRelatedToFocus &&
        !isShockEdge &&
        !isBlockedEdge &&
        !isDemandEdge &&
        !isRelatedToSubsector
      ) {
        continue;
      }

      const srcCol = srcNode ? layoutResult.layerColumnMap.get(srcNode.layer_id) : undefined;
      const tgtCol = tgtNode ? layoutResult.layerColumnMap.get(tgtNode.layer_id) : undefined;
      const isSameColumn = srcCol !== undefined && tgtCol !== undefined && srcCol === tgtCol;
      const isBackwardColumn = srcCol !== undefined && tgtCol !== undefined && srcCol > tgtCol;

      // 依視覺欄位序 (而非僵硬 layer_id 數字) 分流連接點，確保拓撲序下 L5(TSMC)→L4(NVIDIA) 順向右行
      const sourceHandle = isBackwardColumn ? 'out-left' : 'out-right';
      const targetHandle = isSameColumn || isBackwardColumn ? 'in-right' : 'in-left';

      let stroke = '#475569';
      let opacity = edgeDensity === 'ALL' ? 0.34 : 0.13;
      let strokeWidth = Math.max(edge.dependency_weight * 2.4, 1.0);
      let animated = false;
      let strokeDasharray: string | undefined = edge.is_single_source ? '5 3' : undefined;
      let zIndex = 1;

      if (isBlockedEdge) {
        // 雙邊出口管制切斷邊：醒目紫琥珀虛線切斷指示
        stroke = '#C084FC';
        opacity = 0.96;
        strokeWidth = Math.max(edge.dependency_weight * 3.4, 2.8);
        animated = false;
        strokeDasharray = '8 4';
        zIndex = 28;
      } else if (isDemandEdge) {
        // 反向 Leontief 需求砍單 / 長鞭波：冷調靛紫動態連線
        stroke = '#818CF8';
        opacity = 0.94;
        strokeWidth = Math.max(edge.dependency_weight * 3.0, 2.1);
        animated = true;
        strokeDasharray = undefined;
        zIndex = 25;
      } else if (isShockEdge) {
        stroke = '#F43F5E';
        opacity = 0.96;
        strokeWidth = Math.max(edge.dependency_weight * 3.2, 2.2);
        animated = true;
        strokeDasharray = undefined;
        zIndex = 25;
      } else if (isRelatedToFocus) {
        stroke = edge.is_single_source
          ? '#F43F5E'
          : isIncomingToFocus
          ? '#34D399'
          : '#38BDF8';
        opacity = 0.95;
        strokeWidth = Math.max(edge.dependency_weight * 3.0, 2.0);
        animated = edge.is_single_source || isOutgoingFromFocus;
        zIndex = 20;
      } else if (isRelatedToSubsector) {
        stroke = edge.is_single_source ? '#F43F5E' : '#22D3EE';
        opacity = 0.72;
        strokeWidth = Math.max(edge.dependency_weight * 2.5, 1.5);
        zIndex = 15;
      } else if (selectedFocusId !== null || hasShock || isSubsectorFilterActive) {
        opacity = 0.035;
      } else if (edge.is_single_source) {
        stroke = '#EF4444';
        opacity = edgeDensity === 'ALL' ? 0.55 : 0.32;
        strokeWidth = Math.max(edge.dependency_weight * 2.4, 1.4);
        zIndex = 5;
      }

      out.push({
        id: edge.id || `${edge.source}-${edge.target}-${edge.relation_type}`,
        source: edge.source,
        target: edge.target,
        sourceHandle,
        targetHandle,
        type: 'atlasEdge',
        animated,
        zIndex,
        data: {
          isSameColumn,
          isSingleSource: edge.is_single_source,
          isShockEdge,
          isBlockedEdge,
          isDemandEdge,
          dependencyWeight: edge.dependency_weight,
        },
        style: {
          stroke,
          strokeWidth,
          opacity,
          strokeDasharray,
        },
        markerEnd:
          opacity >= 0.28
            ? {
                type: MarkerType.ArrowClosed,
                width: 14,
                height: 14,
                color: stroke,
              }
            : undefined,
      });
    }
    return out;
  }, [
    visibleEdges,
    visibleNodeMap,
    layoutResult.layerColumnMap,
    activePropagationEdgeSet,
    blockedEdgeSet,
    isDemandPullMode,
    selectedFocusId,
    isSubsectorFilterActive,
    selectedSubsector,
    edgeDensity,
    hasShock,
  ]);

  // 同步實際渲染邊鄰接字典至 HoverStore（確保僅獨家瓶頸模式不亮起無連線之孤立鄰居，且懸停零重建）
  useEffect(() => {
    const nbrMap = new Map<string, Set<string>>();
    for (const e of rfEdges) {
      let sSet = nbrMap.get(e.source);
      if (!sSet) {
        sSet = new Set<string>();
        nbrMap.set(e.source, sSet);
      }
      sSet.add(e.target);

      let tSet = nbrMap.get(e.target);
      if (!tSet) {
        tSet = new Set<string>();
        nbrMap.set(e.target, tSet);
      }
      tSet.add(e.source);
    }
    hoverStore.setNeighbors(nbrMap);
    hoverStore.setHovered(null);
  }, [rfEdges, layoutOrder, hoverStore]);

  // 初次資料載入自動適配全圖
  useEffect(() => {
    if (!hasInitialFit && visibleNodes.length > 0) {
      const timer = setTimeout(() => {
        fitView({ padding: 0.06, duration: 400 });
        setHasInitialFit(true);
      }, 60);
      return () => clearTimeout(timer);
    }
  }, [hasInitialFit, visibleNodes.length, fitView]);

  // 切換排版序 (產業分類序 ↔ 物理供給拓撲序) 時平滑重配鏡頭
  const isFirstLayoutOrderRef = useRef(true);
  useEffect(() => {
    if (isFirstLayoutOrderRef.current) {
      isFirstLayoutOrderRef.current = false;
      return;
    }
    const timer = setTimeout(() => {
      fitView({ padding: 0.06, duration: 400 });
    }, 60);
    return () => clearTimeout(timer);
  }, [layoutOrder, fitView]);

  // 外部平滑聚焦鏡頭請求 (每個 nonce 僅觸發一次，避免後續切換層級時舊請求劫持鏡頭)
  const lastHandledFocusNonceRef = useRef<number | null>(null);
  useEffect(() => {
    if (!focusRequest || focusRequest.nodeIds.length === 0) return;
    if (lastHandledFocusNonceRef.current === focusRequest.nonce) return;
    const validTargets = focusRequest.nodeIds
      .filter((id) => visibleNodeMap.has(id))
      .map((id) => ({ id }));
    if (validTargets.length === 0) return;

    const timer = setTimeout(() => {
      lastHandledFocusNonceRef.current = focusRequest.nonce;
      fitView({
        nodes: validTargets,
        padding: validTargets.length === 1 ? 0.9 : 0.22,
        duration: 500,
        maxZoom: validTargets.length === 1 ? 1.15 : 0.95,
      });
    }, 80);
    return () => clearTimeout(timer);
  }, [focusRequest, visibleNodeMap, fitView]);

  const handleNodeClick = useCallback(
    (_: React.MouseEvent, rfNode: AtlasRFNode) => {
      if (rfNode.type !== 'companyNode') return;
      const target = visibleNodeMap.get(rfNode.id);
      if (!target) return;
      onSelectNode(selectedNode?.id === target.id ? null : target);
    },
    [visibleNodeMap, onSelectNode, selectedNode]
  );

  const handleNodeMouseEnter = useCallback(
    (_: React.MouseEvent, rfNode: AtlasRFNode) => {
      if (rfNode.type === 'companyNode') {
        hoverStore.setHovered(rfNode.id);
      }
    },
    [hoverStore]
  );

  const handleNodeMouseLeave = useCallback(() => {
    hoverStore.setHovered(null);
  }, [hoverStore]);

  const miniMapNodeColor = useCallback((rfNode: Node) => {
    if (rfNode.type === 'layerHeader') return 'transparent';
    const d = rfNode.data as unknown as CompanyNodeData;
    if (d?.shockInfo) {
      if (d.shockInfo.mode === 'DEMAND_PULL') {
        return d.shockInfo.is_trigger ? '#6366F1' : '#8B5CF6';
      }
      if (d.shockInfo.is_exporter_affected && d.shockInfo.severity_pct <= 0) {
        return '#C084FC';
      }
      return d.shockInfo.is_trigger ? '#EF4444' : '#F97316';
    }
    if (d?.isDimmed) return '#334155';
    if (d?.isSubsectorFilterActive && d?.isSubsectorMatch) return '#22D3EE';
    return d?.layerColor || '#64748B';
  }, []);

  const miniMapStrokeColor = useCallback((rfNode: Node) => {
    if (rfNode.type === 'layerHeader') return 'transparent';
    return '#0f172a';
  }, []);

  return (
    <div className="relative flex-1 flex flex-col min-h-0 min-w-0 bg-slate-950 overflow-hidden">
      {/* 畫布頂部專屬工具列 (獨立排版列，含排版序切換器與反毛線球密度控制) */}
      <div
        data-testid="canvas-toolbar"
        className="shrink-0 flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 bg-slate-900/85 border-b border-slate-800/90 z-10 select-none"
      >
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => fitView({ padding: 0.06, duration: 450 })}
            className="flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-[11px] font-medium transition-colors"
            title="自動縮放至全景視角"
          >
            <Maximize2 className="w-3 h-3 text-indigo-400" />
            全景適配 ({visibleNodes.length} 家)
          </button>

          {/* 排版序切換：產業分類序 (L1→L8) vs 物理供給拓撲序 (L1→L2→L3→L5→L4→L6→L7→L8) */}
          <div
            data-testid="layout-order-toggle"
            className="flex items-center gap-0.5 bg-slate-950/90 border border-slate-700/80 p-0.5 rounded-md text-[11px]"
          >
            <ArrowRightLeft className="w-3 h-3 text-slate-400 mx-1 shrink-0" />
            <button
              type="button"
              data-testid="layout-order-industry"
              onClick={() => setLayoutOrder('INDUSTRY')}
              title="依 MECE 產業分類序排列：L1 → L2 → L3 → L4 → L5 → L6 → L7 → L8"
              className={`px-2 py-0.5 rounded font-medium transition-colors ${
                layoutOrder === 'INDUSTRY'
                  ? 'bg-indigo-600 text-white shadow-sm'
                  : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800'
              }`}
            >
              產業分類序 (L1→L8)
            </button>
            <button
              type="button"
              data-testid="layout-order-topology"
              onClick={() => setLayoutOrder('TOPOLOGY')}
              title="依物理供給拓撲序排列：L1 → L2 → L3 → L5(晶圓代工) → L4(IC設計) → L6 → L7 → L8，使台積電→Fabless 實體晶圓供給順向右行"
              className={`px-2 py-0.5 rounded font-medium transition-colors ${
                layoutOrder === 'TOPOLOGY'
                  ? 'bg-emerald-600 text-white shadow-sm'
                  : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800'
              }`}
            >
              物理供給拓撲序 (L5→L4)
            </button>
          </div>

          {selectedSubsector && (
            <div className="flex items-center gap-1.5 px-2 py-1 rounded-md bg-cyan-950/90 border border-cyan-500/80 text-cyan-200 text-[11px]">
              <Filter className="w-3 h-3 text-cyan-400 shrink-0" />
              <span className="font-semibold truncate max-w-[180px]">{selectedSubsector.name_zh}</span>
              <span className="font-mono text-[10px] px-1 py-0.2 rounded bg-cyan-900/80 text-cyan-100">
                HHI {Math.round(selectedSubsector.hhi_index).toLocaleString()}
              </span>
              {onClearSubsector && (
                <button
                  type="button"
                  onClick={onClearSubsector}
                  className="hover:text-white ml-0.5"
                  title="清除次產業聚焦"
                >
                  <X className="w-3 h-3" />
                </button>
              )}
            </div>
          )}

          {hasShock && (simulationMode === 'EDGE_BLOCK' || (blockedEdgeIds && blockedEdgeIds.length > 0)) && (
            <div
              data-testid="canvas-mode-legend-edge-block"
              className="flex items-center gap-1.5 px-2 py-0.5 rounded-md bg-purple-950/85 border border-purple-600/80 text-purple-200 text-[10px] font-semibold"
            >
              <Scissors className="w-3 h-3 text-purple-300" />
              <span>紫虛線: 切斷出口邊</span>
              <span className="text-orange-300">· 橘: 受限斷料買方</span>
            </div>
          )}

          {hasShock && simulationMode === 'DEMAND_PULL' && (
            <div
              data-testid="canvas-mode-legend-demand"
              className="flex items-center gap-1.5 px-2 py-0.5 rounded-md bg-indigo-950/85 border border-indigo-500/80 text-indigo-200 text-[10px] font-semibold"
            >
              <ArrowDownLeft className="w-3 h-3 text-indigo-300" />
              <span>冷靛紫波: 反向需求砍單 (線性 vs 長鞭)</span>
            </div>
          )}

          <div className="hidden 2xl:flex items-center gap-2.5 text-[10px] text-slate-400 pl-1">
            <span className="flex items-center gap-1">
              <span className="w-2 h-2 rounded-full bg-rose-500" />
              獨家瓶頸
            </span>
            <span className="flex items-center gap-1">
              <span className="w-2.5 h-0.5 bg-emerald-400" />
              上游供應
            </span>
            <span className="flex items-center gap-1">
              <span className="w-2.5 h-0.5 bg-sky-400" />
              下游流向
            </span>
            <span className="flex items-center gap-1">
              <ShieldAlert className="w-3 h-3 text-slate-500" />
              懸停/點擊聚焦
            </span>
          </div>
        </div>

        {/* 反毛線球連線密度切換器 */}
        <div className="flex items-center gap-1 bg-slate-950/90 border border-slate-700/80 p-0.5 rounded-md text-[11px]">
          <span className="text-slate-400 px-1.5 font-medium">連線:</span>
          {(
            [
              { id: 'SMART', label: '焦點精簡' },
              { id: 'SINGLE_SOURCE', label: '僅獨家瓶頸' },
              { id: 'ALL', label: `全部 (${visibleEdges.length})` },
            ] as const
          ).map((opt) => (
            <button
              key={opt.id}
              type="button"
              onClick={() => setEdgeDensity(opt.id)}
              className={`px-2 py-0.5 rounded font-medium transition-colors ${
                edgeDensity === opt.id
                  ? 'bg-indigo-600 text-white shadow-sm'
                  : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800'
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      {/* React Flow 主畫布 (由 HoverStoreContext 提供 O(deg) 零重建懸停高亮) */}
      <HoverStoreContext.Provider value={hoverStore}>
        <div
          ref={canvasWrapRef}
          data-hover-active="false"
          data-hover-dim-nodes={shouldHoverDimNodes ? 'true' : 'false'}
          className="relative flex-1 min-h-0"
        >
          {/* 懸停邊專用 SVG 箭頭定義 (零重建即可顯示對應色箭頭) */}
          <svg
            aria-hidden="true"
            style={{ position: 'absolute', width: 0, height: 0, overflow: 'hidden', pointerEvents: 'none' }}
          >
            <defs>
              <marker
                id="atlas-hover-arrow-emerald"
                viewBox="-10 -10 20 20"
                refX="0"
                refY="0"
                markerWidth="14"
                markerHeight="14"
                orient="auto-start-reverse"
                markerUnits="userSpaceOnUse"
              >
                <polyline
                  points="-5,-4 0,0 -5,4 -5,-4"
                  fill="#34D399"
                  stroke="#34D399"
                  strokeWidth="1"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </marker>
              <marker
                id="atlas-hover-arrow-sky"
                viewBox="-10 -10 20 20"
                refX="0"
                refY="0"
                markerWidth="14"
                markerHeight="14"
                orient="auto-start-reverse"
                markerUnits="userSpaceOnUse"
              >
                <polyline
                  points="-5,-4 0,0 -5,4 -5,-4"
                  fill="#38BDF8"
                  stroke="#38BDF8"
                  strokeWidth="1"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </marker>
              <marker
                id="atlas-hover-arrow-rose"
                viewBox="-10 -10 20 20"
                refX="0"
                refY="0"
                markerWidth="14"
                markerHeight="14"
                orient="auto-start-reverse"
                markerUnits="userSpaceOnUse"
              >
                <polyline
                  points="-5,-4 0,0 -5,4 -5,-4"
                  fill="#F43F5E"
                  stroke="#F43F5E"
                  strokeWidth="1"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </marker>
            </defs>
          </svg>

          <ReactFlow
            nodes={rfNodes}
            edges={rfEdges}
            nodeTypes={NODE_TYPES}
            edgeTypes={EDGE_TYPES}
            onNodeClick={handleNodeClick}
            onNodeMouseEnter={handleNodeMouseEnter}
            onNodeMouseLeave={handleNodeMouseLeave}
            onPaneClick={() => onSelectNode(null)}
            nodesConnectable={false}
            minZoom={0.18}
            maxZoom={2.0}
            defaultViewport={{ x: 24, y: 24, zoom: 0.55 }}
            proOptions={{ hideAttribution: true }}
            className="bg-slate-950"
          >
            <Background
              variant={BackgroundVariant.Dots}
              gap={24}
              size={1.2}
              color="#1E293B"
            />

            <Controls
              position="bottom-left"
              showInteractive={false}
              className="!bg-slate-900/95 !border !border-slate-700 !rounded-lg !shadow-xl"
            />

            <MiniMap
              position="bottom-right"
              nodeColor={miniMapNodeColor}
              nodeStrokeColor={miniMapStrokeColor}
              nodeStrokeWidth={2}
              maskColor="rgba(2, 6, 23, 0.72)"
              pannable
              zoomable
              className="!bg-slate-900/95 !border !border-slate-700 !rounded-xl !shadow-xl"
            />
          </ReactFlow>

          {/* 當使用者清空所有層級時提供一鍵恢復導引，避免純黑空畫面 */}
          {visibleNodes.length === 0 && nodes.length > 0 && (
            <div className="absolute inset-0 z-20 flex items-center justify-center pointer-events-none">
              <div className="pointer-events-auto rounded-xl bg-slate-900/95 border border-slate-700 px-5 py-4 text-center space-y-2.5 shadow-2xl">
                <p className="text-xs text-slate-300 font-medium">
                  目前未選取任何供應鏈層級
                </p>
                {onRestoreAllLayers && (
                  <button
                    type="button"
                    onClick={onRestoreAllLayers}
                    className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold transition-colors"
                  >
                    恢復顯示全 8 層 ({nodes.length} 家)
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      </HoverStoreContext.Provider>
    </div>
  );
};

export const AtlasGraph: React.FC<AtlasGraphProps> = (props) => {
  return (
    <ReactFlowProvider>
      <AtlasGraphInner {...props} />
    </ReactFlowProvider>
  );
};
