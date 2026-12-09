import React, { useState, useMemo, useEffect, useCallback, memo } from 'react';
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
  AffectedNode,
  InvestorFilter,
  Layer,
  Subsector,
} from '../../types/atlas';
import { resolveNodeFinancialProfile } from '../../data/investorData';
import { MajorCategory, getMajorRoleLabel } from '../../data/careerData';
import { formatNodeNames } from '../../utils/formatters';
import {
  Maximize2,
  AlertTriangle,
  ShieldAlert,
  Sparkles,
  Zap,
  Filter,
  X,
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
  shockMap?: Record<string, AffectedNode>;
  activePropagationEdgeIds?: number[];
  isCareerMode?: boolean;
  selectedMajor?: MajorCategory | 'ALL';
  isInvestorMode?: boolean;
  investorFilter?: InvestorFilter;
  isBeginnerTour?: boolean;
  tourFeaturedNodeIds?: string[];
  focusRequest?: FocusRequest | null;
}

type EdgeDensityMode = 'SMART' | 'SINGLE_SOURCE' | 'ALL';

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
  shockInfo?: AffectedNode;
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

type CompanyRFNode = Node<CompanyNodeData, 'companyNode'>;
type LayerHeaderRFNode = Node<LayerHeaderData, 'layerHeader'>;
type AtlasRFNode = CompanyRFNode | LayerHeaderRFNode;

const LayerHeaderNode = memo(({ data }: NodeProps<LayerHeaderRFNode>) => {
  return (
    <div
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

  const names = formatNodeNames(node);
  const invProfile = resolveNodeFinancialProfile(node);
  const isShocked = Boolean(shockInfo);
  const nodeHiringMajors = node.metadata?.hiring_majors as string[] | undefined;

  // 動態邊框與強調色
  let accentColor = layerColor;
  let cardBg = 'bg-slate-900/95';
  let ringClass = '';

  if (isShocked) {
    accentColor = shockInfo!.is_trigger ? '#EF4444' : '#F97316';
    cardBg = shockInfo!.is_trigger ? 'bg-rose-950/95' : 'bg-orange-950/90';
    ringClass = shockInfo!.is_trigger
      ? 'ring-2 ring-rose-500/80 shadow-lg shadow-rose-950/70'
      : 'ring-1 ring-orange-500/70 shadow-md shadow-orange-950/50';
  } else if (isSelected) {
    ringClass = 'ring-2 ring-sky-400 shadow-lg shadow-sky-950/70';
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
      ? { text: '晶片法案', cls: 'bg-sky-950 text-sky-300 border-sky-700' }
      : null;

  const subsectorShort = node.subsector?.name_zh
    ? node.subsector.name_zh.replace(/\s*\(.*?\)\s*/g, '').slice(0, 12)
    : '';

  return (
    <div
      style={{
        width: CARD_WIDTH,
        minHeight: CARD_HEIGHT,
        borderColor: isSelected ? '#38BDF8' : `${accentColor}99`,
        opacity: isDimmed ? 0.2 : 1,
      }}
      className={`relative rounded-xl border ${cardBg} ${ringClass} px-2.5 py-2 transition-all duration-150 cursor-pointer hover:brightness-110 select-none overflow-visible`}
    >
      {/* 左側層級/狀態強調條 */}
      <div
        className="absolute left-0 top-1.5 bottom-1.5 w-1 rounded-r-full"
        style={{ backgroundColor: accentColor }}
      />

      {/* React Flow 四向分流連接點：正向左入右出 (42%)、同層右出右入弧線 / 逆向左出右入 (66%) */}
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
      {isShocked && (
        <div
          className={`absolute -top-2.5 right-2 px-1.5 py-0.5 rounded-md text-[10px] font-mono font-black text-white shadow flex items-center gap-0.5 ${
            shockInfo!.is_trigger ? 'bg-rose-600' : 'bg-orange-600'
          }`}
        >
          <Zap className="w-2.5 h-2.5" />
          -{shockInfo!.severity_pct}%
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
          {node.metadata?.country || ''} {invProfile?.ticker || node.metadata?.ticker || ''}
        </span>
      </div>

      {/* 第三行：動態視角關鍵指標 */}
      <div className="pl-1.5 mt-1.5 pt-1 border-t border-slate-800/80 flex items-center justify-between gap-1 text-[10px] font-mono">
        {isShocked ? (
          <>
            <span className="text-rose-300 font-bold truncate">
              {shockInfo!.is_trigger ? '外生衝擊源' : `Tier ${shockInfo!.depth} 連鎖`}
            </span>
            <span className="text-amber-300 font-bold shrink-0">
              {shockInfo!.entity_scope === 'INTERNAL_DIVISION'
                ? '內部隔離 $0'
                : `VA $${(shockInfo!.value_added_loss_bil ?? 0).toFixed(2)}B`}
            </span>
          </>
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
// Custom Edge Type: Lateral Arc for same-layer connections (prevents card overlap)
// ============================================================================

const LateralArcEdge = memo((props: EdgeProps) => {
  const {
    id,
    sourceX,
    sourceY,
    targetX,
    targetY,
    sourcePosition,
    targetPosition,
    style,
    markerEnd,
  } = props;

  const dx = targetX - sourceX;
  const dy = targetY - sourceY;

  let edgePath: string;
  if (Math.abs(dx) < 24) {
    // 同層級節點連線 (out-right -> in-right)：完全在右側 120px 通道內繞出弧線，絕不穿透任何卡片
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

  return <BaseEdge id={id} path={edgePath} style={style} markerEnd={markerEnd} />;
});
LateralArcEdge.displayName = 'LateralArcEdge';

const NODE_TYPES: NodeTypes = {
  companyNode: CompanyNode,
  layerHeader: LayerHeaderNode,
};

const EDGE_TYPES: EdgeTypes = {
  lateralArc: LateralArcEdge,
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
  activePropagationEdgeIds,
  isCareerMode = false,
  selectedMajor = 'ALL',
  isInvestorMode = false,
  investorFilter = 'ALL',
  isBeginnerTour = false,
  tourFeaturedNodeIds = [],
  focusRequest = null,
}) => {
  const { fitView } = useReactFlow();
  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);
  const [edgeDensity, setEdgeDensity] = useState<EdgeDensityMode>('SMART');
  const [hasInitialFit, setHasInitialFit] = useState(false);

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

  // 聚焦節點：滑鼠懸停優先用於邊高亮預覽，點擊選中為持續鎖定焦點
  const activeFocusId = hoveredNodeId || selectedNode?.id || null;
  const hasShock = Object.keys(shockMap).length > 0;
  const isSubsectorFilterActive = selectedSubsector !== null;

  const connectedToActiveFocus = useMemo(() => {
    if (!activeFocusId) return null;
    const ids = new Set<string>([activeFocusId]);
    visibleEdges.forEach((e) => {
      if (e.source === activeFocusId) ids.add(e.target);
      if (e.target === activeFocusId) ids.add(e.source);
    });
    return ids;
  }, [activeFocusId, visibleEdges]);

  const tourFeaturedSet = useMemo(
    () => new Set(isBeginnerTour ? tourFeaturedNodeIds : []),
    [isBeginnerTour, tourFeaturedNodeIds]
  );

  // ==========================================================================
  // Layered Sugiyama Barycenter + Subsector-Grouped 8-Column Auto-Layout
  // ==========================================================================
  const layoutResult = useMemo(() => {
    const sortedLayerIds = [...selectedLayers].sort((a, b) => a - b);
    const layerMetaMap = new Map(layers.map((l) => [l.layer_id, l]));

    // 建立跨層鄰接表供重心法減少交叉
    const inNeighbors = new Map<string, string[]>();
    visibleEdges.forEach((e) => {
      const list = inNeighbors.get(e.target) || [];
      list.push(e.source);
      inNeighbors.set(e.target, list);
    });

    const nodePositions = new Map<string, { x: number; y: number }>();
    const layerHeaderEntries: LayerHeaderRFNode[] = [];

    sortedLayerIds.forEach((lid, colIdx) => {
      const colX = colIdx * COL_SPACING;
      const layerNodes = visibleNodes.filter((n) => n.layer_id === lid);

      // 依 subsector 分群 (最高 HHI 瓶頸次產業排於上方)
      const subGroups = new Map<number, AtlasNode[]>();
      layerNodes.forEach((n) => {
        const sid = n.subsector_id ?? -1;
        const arr = subGroups.get(sid) || [];
        arr.push(n);
        subGroups.set(sid, arr);
      });

      const orderedSubGroupIds = Array.from(subGroups.keys()).sort((a, b) => {
        const hhiA = subGroups.get(a)?.[0]?.subsector?.hhi_index ?? 0;
        const hhiB = subGroups.get(b)?.[0]?.subsector?.hhi_index ?? 0;
        if (hhiB !== hhiA) return hhiB - hhiA;
        return a - b;
      });

      let cursorY = HEADER_OFFSET_Y;
      orderedSubGroupIds.forEach((sid, groupIdx) => {
        const groupNodes = [...(subGroups.get(sid) || [])];

        // 群內以 Sugiyama 上游重心 Y 座標排序，若無已佈局上游則以全球市佔降冪排列
        groupNodes.sort((a, b) => {
          const calcBary = (nid: string): number | null => {
            const ups = (inNeighbors.get(nid) || [])
              .map((u) => nodePositions.get(u)?.y)
              .filter((y): y is number => y !== undefined);
            if (ups.length === 0) return null;
            return ups.reduce((s, v) => s + v, 0) / ups.length;
          };
          const baryA = calcBary(a.id);
          const baryB = calcBary(b.id);
          if (baryA !== null && baryB !== null && Math.abs(baryA - baryB) > 1) {
            return baryA - baryB;
          }
          if (baryA !== null && baryB === null) return -1;
          if (baryA === null && baryB !== null) return 1;
          return (b.global_market_share_pct || 0) - (a.global_market_share_pct || 0);
        });

        if (groupIdx > 0) {
          cursorY += SUBSECTOR_GAP;
        }

        groupNodes.forEach((n) => {
          nodePositions.set(n.id, { x: colX, y: cursorY });
          cursorY += CARD_HEIGHT + ROW_GAP;
        });
      });

      const laneHeight = Math.max(cursorY - HEADER_OFFSET_Y + 32, 240);
      const lMeta = layerMetaMap.get(lid);
      layerHeaderEntries.push({
        id: `__layer_header_${lid}`,
        type: 'layerHeader',
        position: { x: colX, y: 0 },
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
          nodeCount: layerNodes.length,
          riskLevel: lMeta?.bottleneck_risk_level ?? 3,
          laneHeight,
        },
      });
    });

    return { nodePositions, layerHeaderEntries };
  }, [visibleNodes, visibleEdges, selectedLayers, layers]);

  // 組裝 React Flow 節點陣列
  const rfNodes: AtlasRFNode[] = useMemo(() => {
    const companyRFNodes: CompanyRFNode[] = visibleNodes.map((node) => {
      const pos = layoutResult.nodePositions.get(node.id) || { x: 0, y: HEADER_OFFSET_Y };
      const isSelected = selectedNode?.id === node.id;
      const shockInfo = shockMap[node.id];
      const isShocked = Boolean(shockInfo);
      const isSubsectorMatch =
        selectedSubsector !== null && node.subsector_id === selectedSubsector.subsector_id;
      const isTourFeatured = tourFeaturedSet.has(node.id);

      const invProfile = resolveNodeFinancialProfile(node);
      const matchesInvestorFilter =
        !isInvestorMode ||
        investorFilter === 'ALL' ||
        (investorFilter === 'HIGH_MARGIN' && (invProfile?.grossMarginPct ?? -Infinity) >= 50) ||
        (investorFilter === 'CUSTOMER_CONCENTRATION' && Boolean(invProfile?.highConcentrationCustomer)) ||
        (investorFilter === 'GEOPOLITICAL_RISK' &&
          Boolean(invProfile?.geopoliticalStatus && invProfile.geopoliticalStatus !== 'CLEAN'));

      const nodeHiringMajors = node.metadata?.hiring_majors as string[] | undefined;
      const matchesCareerMajor =
        !isCareerMode ||
        selectedMajor === 'ALL' ||
        Boolean(nodeHiringMajors?.includes(selectedMajor));

      const isConnected = connectedToActiveFocus?.has(node.id) ?? true;

      // 明確優先序防衝突淡化：已選中 > 衝擊熱圖 > 導覽聚光 > 次產業聚焦 > 投資人篩選 > 求職科系 > 單點連線聚焦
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
      } else if (activeFocusId !== null) {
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
    connectedToActiveFocus,
    activeFocusId,
    hasShock,
    isSubsectorFilterActive,
    isBeginnerTour,
  ]);

  const activePropagationEdgeSet = useMemo(() => {
    if (!activePropagationEdgeIds) return null;
    return new Set(activePropagationEdgeIds.map((id) => String(id)));
  }, [activePropagationEdgeIds]);

  // 組裝 React Flow 邊陣列 (智慧反毛線球透明度控制 + 依方向分流連接點 + 因果衝擊動畫)
  const rfEdges: Edge[] = useMemo(() => {
    const out: Edge[] = [];
    for (const edge of visibleEdges) {
      const isShockEdge =
        activePropagationEdgeSet !== null
          ? activePropagationEdgeSet.has(String(edge.id))
          : Boolean(shockMap[edge.source] && shockMap[edge.target]);
      const isOutgoingFromFocus = activeFocusId !== null && edge.source === activeFocusId;
      const isIncomingToFocus = activeFocusId !== null && edge.target === activeFocusId;
      const isRelatedToFocus = isOutgoingFromFocus || isIncomingToFocus;

      const srcNode = visibleNodeMap.get(edge.source);
      const tgtNode = visibleNodeMap.get(edge.target);
      const isRelatedToSubsector =
        isSubsectorFilterActive &&
        (srcNode?.subsector_id === selectedSubsector?.subsector_id ||
          tgtNode?.subsector_id === selectedSubsector?.subsector_id);

      // 「僅獨家瓶頸」模式濾除無關非獨家邊，確保畫布極度乾淨
      if (
        edgeDensity === 'SINGLE_SOURCE' &&
        !edge.is_single_source &&
        !isRelatedToFocus &&
        !isShockEdge &&
        !isRelatedToSubsector
      ) {
        continue;
      }

      const isSameLayer = Boolean(srcNode && tgtNode && srcNode.layer_id === tgtNode.layer_id);
      const isBackwardLayer = Boolean(srcNode && tgtNode && srcNode.layer_id > tgtNode.layer_id);

      // 依方向選擇連接點，杜絕同層邊穿透目標卡片與逆向跨層邊迴轉打結
      const sourceHandle = isBackwardLayer ? 'out-left' : 'out-right';
      const targetHandle = isSameLayer || isBackwardLayer ? 'in-right' : 'in-left';

      let stroke = '#475569';
      let opacity = edgeDensity === 'ALL' ? 0.34 : 0.13;
      let strokeWidth = Math.max(edge.dependency_weight * 2.4, 1.0);
      let animated = false;
      let strokeDasharray: string | undefined = edge.is_single_source ? '5 3' : undefined;
      let zIndex = 1;

      if (isShockEdge) {
        stroke = '#F43F5E';
        opacity = 0.96;
        strokeWidth = Math.max(edge.dependency_weight * 3.2, 2.2);
        animated = true;
        strokeDasharray = undefined;
        zIndex = 25;
      } else if (isRelatedToFocus) {
        // 上游輸入用翠綠色、下游輸出用天藍色，獨家瓶頸用玫瑰紅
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
      } else if (activeFocusId !== null || hasShock || isSubsectorFilterActive) {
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
        type: isSameLayer ? 'lateralArc' : 'default',
        animated,
        zIndex,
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
    shockMap,
    activePropagationEdgeSet,
    activeFocusId,
    isSubsectorFilterActive,
    selectedSubsector,
    edgeDensity,
    hasShock,
  ]);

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

  // 外部平滑聚焦鏡頭請求 (搜尋跳轉 / 風險排行榜聚焦 / 次產業篩選 / 初學者導覽)
  useEffect(() => {
    if (!focusRequest || focusRequest.nodeIds.length === 0) return;
    const validTargets = focusRequest.nodeIds
      .filter((id) => visibleNodeMap.has(id))
      .map((id) => ({ id }));
    if (validTargets.length === 0) return;

    const timer = setTimeout(() => {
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
        setHoveredNodeId(rfNode.id);
      }
    },
    []
  );

  const handleNodeMouseLeave = useCallback(() => {
    setHoveredNodeId(null);
  }, []);

  const miniMapNodeColor = useCallback((rfNode: Node) => {
    if (rfNode.type === 'layerHeader') return 'transparent';
    const d = rfNode.data as unknown as CompanyNodeData;
    if (d?.shockInfo) {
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
      {/* 畫布頂部專屬工具列 (獨立排版列，徹底杜絕覆蓋層級標頭與模式工具列) */}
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

          <div className="hidden xl:flex items-center gap-2.5 text-[10px] text-slate-400 pl-1">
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

      {/* React Flow 主畫布 */}
      <div className="relative flex-1 min-h-0">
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
      </div>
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
