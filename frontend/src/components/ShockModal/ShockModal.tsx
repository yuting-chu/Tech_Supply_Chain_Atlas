import React, { useState, useEffect, useMemo } from 'react';
import {
  AtlasEdge,
  AtlasNode,
  BlockedEdgeInput,
  CorrelationMode,
  DemandPreset,
  DemandShockSimulationResponse,
  DemandTriggerInput,
  GeopoliticalPreset,
  Layer,
  LayoutOrder,
  MarginBasis,
  MultiShockSimulationResponse,
  ShockSimulationResponse,
  ShockTriggerInput,
  SimulationHistoryDetail,
  SimulationHistorySummary,
  SimulationMode,
  SimulationPresetsPayload,
} from '../../types/atlas';
import { formatNodeNames } from '../../utils/formatters';
import {
  PinnedScenario,
  computeScenarioDiff,
  formatHistoryTitle,
  pinFromDemandSimulation,
  pinFromHistoryDetail,
  pinFromMultiSimulation,
  pinFromSingleSimulation,
} from '../../utils/scenarioDiff';
import {
  buildDemandShockCsv,
  buildMultiShockCsv,
  buildReportJson,
  buildScenarioDiffCsv,
  buildSingleShockCsv,
  triggerFileDownload,
} from '../../utils/exportReport';
import { buildShareableUrl, copyTextToClipboard } from '../../utils/urlState';
import {
  Zap,
  X,
  TrendingDown,
  RotateCcw,
  Clock,
  Layers,
  Crosshair,
  AlertTriangle,
  Search,
  Activity,
  ShieldAlert,
  Scissors,
  Plus,
  ArrowDownLeft,
  Sliders,
  Globe,
  Scale,
  GitCompare,
  History,
  Download,
  FileJson,
  Share2,
  Check,
  ArrowLeftRight,
  Trash2,
  Play,
  RefreshCw,
} from 'lucide-react';

export type StudioTab = 'single' | 'geopolitical' | 'demand' | 'compare';

export interface MultiShockParams {
  triggers: ShockTriggerInput[];
  blocked_edges: BlockedEdgeInput[];
  duration_days: number;
  max_depth: number;
  margin_basis: MarginBasis;
  correlation_mode: CorrelationMode;
  scenario_label?: string | null;
}

export interface DemandShockParams {
  demand_triggers: DemandTriggerInput[];
  duration_days: number;
  max_depth: number;
  margin_basis: MarginBasis;
  bullwhip_lambda: number;
  capex_accelerator: number;
  scenario_label?: string | null;
}

interface ShockModalProps {
  isOpen: boolean;
  onClose: () => void;
  nodes: AtlasNode[];
  edges?: AtlasEdge[];
  layers?: Layer[];
  initialNodeId?: string;
  initialTab?: StudioTab;
  onRunSimulation: (
    nodeId: string,
    shockPct: number,
    durationDays: number,
    maxDepth: number,
    marginBasis: MarginBasis
  ) => Promise<ShockSimulationResponse | null>;
  onRunMultiShock?: (params: MultiShockParams) => Promise<MultiShockSimulationResponse | null>;
  onRunDemandShock?: (params: DemandShockParams) => Promise<DemandShockSimulationResponse | null>;
  activeSimulation: ShockSimulationResponse | null;
  activeMultiSimulation?: MultiShockSimulationResponse | null;
  activeDemandSimulation?: DemandShockSimulationResponse | null;
  activeMaxDepth?: number;
  onResetSimulation: () => void;
  onFocusNode?: (nodeId: string) => void;
  scenarioA?: PinnedScenario | null;
  scenarioB?: PinnedScenario | null;
  onPinScenarioA?: (scenario: PinnedScenario) => void;
  onPinScenarioB?: (scenario: PinnedScenario) => void;
  onSwapScenarios?: () => void;
  onClearScenarios?: () => void;
  onReplayHistory?: (detail: SimulationHistoryDetail) => void;
  layoutOrder?: LayoutOrder;
}

const DURATION_PRESETS = [
  { days: 30, label: '30 天', hint: '短期庫存緩衝' },
  { days: 90, label: '90 天', hint: '單季基準衝擊' },
  { days: 180, label: '180 天', hint: '長期庫存耗盡' },
];

const DEPTH_OPTIONS = [1, 2, 3, 4, 5];

const BUILT_IN_GEO_PRESET_IDS = new Set<string>([
  'taiwan_strait_crisis',
  'japan_l1_materials_embargo',
  'us_nl_jp_china_bis_cutoff',
  'korea_memory_shock',
]);

const BUILT_IN_DEMAND_PRESET_IDS = new Set<string>([
  'hyperscaler_capex_cut',
  'apple_consumer_order_cut',
]);

const LAYER_SHORT_NAMES: Record<number, string> = {
  1: 'L1 材料',
  2: 'L2 設備',
  3: 'L3 EDA/IP',
  4: 'L4 IC設計',
  5: 'L5 晶圓代工',
  6: 'L6 封裝測試',
  7: 'L7 記憶體/零組件',
  8: 'L8 系統/雲端',
};

function deduplicateBlockedEdgesFromActive(
  sim: MultiShockSimulationResponse | null
): BlockedEdgeInput[] {
  if (!sim || !sim.blocked_edges.length) return [];
  const byPair = new Map<string, BlockedEdgeInput>();
  for (const b of sim.blocked_edges) {
    const key = `${b.source_node_id}__${b.target_node_id}`;
    const existing = byPair.get(key);
    if (!existing || b.block_pct > existing.block_pct) {
      byPair.set(key, {
        source_node_id: b.source_node_id,
        target_node_id: b.target_node_id,
        block_pct: b.block_pct,
      });
    }
  }
  return Array.from(byPair.values());
}

function serializeTriggers(items: ShockTriggerInput[]): string {
  return [...items]
    .sort((a, b) => a.node_id.localeCompare(b.node_id))
    .map((t) => `${t.node_id}:${Number(t.shock_magnitude_pct).toFixed(2)}`)
    .join('|');
}

function serializeBlocked(items: BlockedEdgeInput[]): string {
  return [...items]
    .sort((a, b) =>
      `${a.source_node_id}__${a.target_node_id}`.localeCompare(
        `${b.source_node_id}__${b.target_node_id}`
      )
    )
    .map((b) => `${b.source_node_id}->${b.target_node_id}:${Number(b.block_pct).toFixed(2)}`)
    .join('|');
}

function serializeDemandTriggers(items: DemandTriggerInput[]): string {
  return [...items]
    .sort((a, b) => a.node_id.localeCompare(b.node_id))
    .map((t) => `${t.node_id}:${Number(t.contraction_pct).toFixed(2)}`)
    .join('|');
}

// 前端預設劇本快取 (免除每次重開彈窗重複抓取)
let cachedPresets: SimulationPresetsPayload | null = null;

export const ShockModal: React.FC<ShockModalProps> = ({
  isOpen,
  onClose,
  nodes,
  edges = [],
  layers = [],
  initialNodeId,
  initialTab,
  onRunSimulation,
  onRunMultiShock,
  onRunDemandShock,
  activeSimulation,
  activeMultiSimulation = null,
  activeDemandSimulation = null,
  activeMaxDepth,
  onResetSimulation,
  onFocusNode,
  scenarioA = null,
  scenarioB = null,
  onPinScenarioA,
  onPinScenarioB,
  onSwapScenarios,
  onClearScenarios,
  onReplayHistory,
  layoutOrder = 'INDUSTRY',
}) => {
  const initialTargetId = initialNodeId || 'COMP_TSMC';
  const matchesInitialActive =
    activeSimulation !== null && activeSimulation.trigger_node.node_id === initialTargetId;

  // 3-Tab Studio State
  const [activeTab, setActiveTab] = useState<StudioTab>(initialTab || 'single');

  // Tab 1: Single Supply Shock State
  const [selectedNodeId, setSelectedNodeId] = useState<string>(initialTargetId);
  const [nodeFilter, setNodeFilter] = useState<string>('');
  const [shockPct, setShockPct] = useState<number>(
    matchesInitialActive ? activeSimulation!.shock_magnitude_pct : 40
  );
  const [durationDays, setDurationDays] = useState<number>(
    matchesInitialActive ? activeSimulation!.duration_days : 90
  );
  const [maxDepth, setMaxDepth] = useState<number>(
    matchesInitialActive && activeMaxDepth !== undefined ? activeMaxDepth : 5
  );
  const [marginBasis, setMarginBasis] = useState<MarginBasis>(
    matchesInitialActive ? activeSimulation!.margin_basis || 'ttm' : 'ttm'
  );

  // Presets State (Shared across Tab 2 & Tab 3)
  const [presets, setPresets] = useState<SimulationPresetsPayload | null>(cachedPresets);
  const [presetsLoading, setPresetsLoading] = useState<boolean>(false);

  // Tab 2: Geopolitical / Multi-Origin / Edge-Blocking State (hydrate from activeMultiSimulation when reopening)
  const [multiTriggers, setMultiTriggers] = useState<ShockTriggerInput[]>(() =>
    activeMultiSimulation
      ? activeMultiSimulation.triggers.map((t) => ({
          node_id: t.node_id,
          shock_magnitude_pct: t.shock_magnitude_pct,
        }))
      : [
          { node_id: 'COMP_SAMSUNG_MEMORY', shock_magnitude_pct: 60 },
          { node_id: 'COMP_SK_HYNIX', shock_magnitude_pct: 60 },
        ]
  );
  const [multiBlockedEdges, setMultiBlockedEdges] = useState<BlockedEdgeInput[]>(() =>
    activeMultiSimulation ? deduplicateBlockedEdgesFromActive(activeMultiSimulation) : []
  );
  const [multiPickerNodeId, setMultiPickerNodeId] = useState<string>('COMP_TSMC');
  const [multiPickerPct, setMultiPickerPct] = useState<number>(60);
  const [multiEdgePickerKey, setMultiEdgePickerKey] = useState<string>('');
  const [multiEdgeBlockPct, setMultiEdgeBlockPct] = useState<number>(100);
  const [multiCorrMode, setMultiCorrMode] = useState<CorrelationMode>(
    activeMultiSimulation?.correlation_mode || 'common_factor'
  );
  const [multiDuration, setMultiDuration] = useState<number>(
    activeMultiSimulation?.duration_days || 90
  );
  const [multiMaxDepth, setMultiMaxDepth] = useState<number>(
    activeMultiSimulation?.max_depth || 5
  );
  const [multiMarginBasis, setMultiMarginBasis] = useState<MarginBasis>(
    activeMultiSimulation?.margin_basis || 'ttm'
  );
  const [multiScenarioLabel, setMultiScenarioLabel] = useState<string | null>(
    activeMultiSimulation?.scenario_label ?? null
  );

  // Tab 3: Backward Leontief Demand Contraction & Bullwhip State (hydrate from activeDemandSimulation when reopening)
  const [demandTriggers, setDemandTriggers] = useState<DemandTriggerInput[]>(() =>
    activeDemandSimulation
      ? activeDemandSimulation.demand_triggers.map((t) => ({
          node_id: t.node_id,
          contraction_pct: t.contraction_pct,
        }))
      : [
          { node_id: 'COMP_MICROSOFT', contraction_pct: 25 },
          { node_id: 'COMP_AMAZON', contraction_pct: 25 },
          { node_id: 'COMP_GOOGLE', contraction_pct: 25 },
          { node_id: 'COMP_META', contraction_pct: 25 },
        ]
  );
  const [demandPickerNodeId, setDemandPickerNodeId] = useState<string>('COMP_APPLE');
  const [demandGlobalPct, setDemandGlobalPct] = useState<number>(
    activeDemandSimulation?.demand_triggers[0]?.contraction_pct ?? 25
  );
  const [demandDuration, setDemandDuration] = useState<number>(
    activeDemandSimulation?.duration_days || 90
  );
  const [demandMaxDepth, setDemandMaxDepth] = useState<number>(
    activeDemandSimulation?.max_depth || 5
  );
  const [demandMarginBasis, setDemandMarginBasis] = useState<MarginBasis>(
    activeDemandSimulation?.margin_basis || 'ttm'
  );
  const [bullwhipLambda, setBullwhipLambda] = useState<number>(
    activeDemandSimulation?.bullwhip_lambda ?? 0.35
  );
  const [capexAccelerator, setCapexAccelerator] = useState<number>(
    activeDemandSimulation?.capex_accelerator ?? 1.5
  );
  const [demandScenarioLabel, setDemandScenarioLabel] = useState<string | null>(
    activeDemandSimulation?.scenario_label ?? null
  );

  const [loading, setLoading] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Module 4: Share link copied badge & Persisted Simulation History state
  const [copiedShareKey, setCopiedShareKey] = useState<string | null>(null);
  const [historyItems, setHistoryItems] = useState<SimulationHistorySummary[]>([]);
  const [historyLoading, setHistoryLoading] = useState<boolean>(false);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [historyTypeFilter, setHistoryTypeFilter] = useState<SimulationMode | 'ALL'>('ALL');
  const [historyRefreshNonce, setHistoryRefreshNonce] = useState<number>(0);
  const [historyBusyId, setHistoryBusyId] = useState<number | null>(null);

  // Load persisted simulation history when Tab 4 is active
  useEffect(() => {
    if (!isOpen || activeTab !== 'compare') return;
    const controller = new AbortController();
    setHistoryLoading(true);
    setHistoryError(null);
    const params = new URLSearchParams({ limit: '25' });
    if (historyTypeFilter !== 'ALL') {
      params.set('scenario_type', historyTypeFilter);
    }
    fetch(`/api/v1/simulate/history?${params.toString()}`, {
      signal: controller.signal,
      cache: 'no-store',
    })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then((json) => {
        if (controller.signal.aborted) return;
        setHistoryItems(Array.isArray(json?.data) ? (json.data as SimulationHistorySummary[]) : []);
      })
      .catch((err) => {
        if (err?.name === 'AbortError') return;
        setHistoryError(`無法載入模擬紀錄 (${err?.message || '網路異常'})`);
      })
      .finally(() => {
        if (!controller.signal.aborted) setHistoryLoading(false);
      });
    return () => controller.abort();
  }, [isOpen, activeTab, historyTypeFilter, historyRefreshNonce]);

  const diffResult = useMemo(
    () => (scenarioA && scenarioB ? computeScenarioDiff(scenarioA, scenarioB) : null),
    [scenarioA, scenarioB]
  );

  // 載入內建 6 大預設劇本
  useEffect(() => {
    if (!isOpen || cachedPresets) return;
    const controller = new AbortController();
    setPresetsLoading(true);
    fetch('/api/v1/simulate/presets', { signal: controller.signal })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then((json) => {
        if (controller.signal.aborted) return;
        if (json?.data) {
          cachedPresets = json.data as SimulationPresetsPayload;
          setPresets(cachedPresets);
        }
      })
      .catch(() => {
        // 保留手動自訂模式可用，不阻斷 UI
      })
      .finally(() => {
        if (!controller.signal.aborted) setPresetsLoading(false);
      });
    return () => controller.abort();
  }, [isOpen]);

  // 同步外部傳入之初始節點或頁籤
  useEffect(() => {
    if (!isOpen) return;
    setErrorMsg(null);
    if (initialTab) {
      setActiveTab(initialTab);
    } else if (activeDemandSimulation) {
      setActiveTab('demand');
    } else if (activeMultiSimulation) {
      setActiveTab('geopolitical');
    } else {
      setActiveTab('single');
    }
    const targetId = initialNodeId || 'COMP_TSMC';
    setSelectedNodeId(targetId);
    if (activeSimulation && activeSimulation.trigger_node.node_id === targetId) {
      setShockPct(activeSimulation.shock_magnitude_pct);
      setDurationDays(activeSimulation.duration_days);
      setMarginBasis(activeSimulation.margin_basis || 'ttm');
      if (activeMaxDepth !== undefined) {
        setMaxDepth(activeMaxDepth);
      }
    }
    if (activeMultiSimulation) {
      setMultiTriggers(
        activeMultiSimulation.triggers.map((t) => ({
          node_id: t.node_id,
          shock_magnitude_pct: t.shock_magnitude_pct,
        }))
      );
      setMultiBlockedEdges(deduplicateBlockedEdgesFromActive(activeMultiSimulation));
      setMultiCorrMode(activeMultiSimulation.correlation_mode);
      setMultiDuration(activeMultiSimulation.duration_days);
      setMultiMaxDepth(activeMultiSimulation.max_depth);
      setMultiMarginBasis(activeMultiSimulation.margin_basis);
      setMultiScenarioLabel(activeMultiSimulation.scenario_label ?? null);
    }
    if (activeDemandSimulation) {
      setDemandTriggers(
        activeDemandSimulation.demand_triggers.map((t) => ({
          node_id: t.node_id,
          contraction_pct: t.contraction_pct,
        }))
      );
      setDemandGlobalPct(activeDemandSimulation.demand_triggers[0]?.contraction_pct ?? 25);
      setDemandDuration(activeDemandSimulation.duration_days);
      setDemandMaxDepth(activeDemandSimulation.max_depth);
      setDemandMarginBasis(activeDemandSimulation.margin_basis);
      setBullwhipLambda(activeDemandSimulation.bullwhip_lambda);
      setCapexAccelerator(activeDemandSimulation.capex_accelerator);
      setDemandScenarioLabel(activeDemandSimulation.scenario_label ?? null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, initialNodeId, initialTab]);

  // Escape 鍵關閉彈窗
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  const nodeMap = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes]);

  const layerNameMap = useMemo(
    () => new Map(layers.map((l) => [l.layer_id, `${l.code} · ${l.name_zh}`])),
    [layers]
  );

  // 依層級分組 101 家企業供 Tab 1/2/3 下拉選單使用
  const allGroupedNodes = useMemo(() => {
    const byLayer = new Map<number, AtlasNode[]>();
    for (const n of nodes) {
      const list = byLayer.get(n.layer_id) || [];
      list.push(n);
      byLayer.set(n.layer_id, list);
    }
    return Array.from(byLayer.entries())
      .sort(([a], [b]) => a - b)
      .map(([layerId, list]) => ({
        layerId,
        label: layerNameMap.get(layerId) || LAYER_SHORT_NAMES[layerId] || `L${layerId}`,
        nodes: [...list].sort(
          (a, b) => (b.global_market_share_pct || 0) - (a.global_market_share_pct || 0)
        ),
      }));
  }, [nodes, layerNameMap]);

  // 依層級倒序 (L8 → L1) 方便反向需求砍單快速挑選終端巨頭
  const demandGroupedNodes = useMemo(
    () => [...allGroupedNodes].sort((a, b) => b.layerId - a.layerId),
    [allGroupedNodes]
  );

  // Tab 1 搜尋過濾群組
  const { groupedNodes, matchedNodes } = useMemo(() => {
    const q = nodeFilter.trim().toLowerCase();
    const filtered = q
      ? nodes.filter((n) => {
          const names = formatNodeNames(n);
          return (
            names.zhName.toLowerCase().includes(q) ||
            names.enShort.toLowerCase().includes(q) ||
            n.name_en.toLowerCase().includes(q) ||
            n.id.toLowerCase().includes(q) ||
            (n.financial_profile?.ticker || '').toLowerCase().includes(q)
          );
        })
      : nodes;

    const withSelected =
      q && !filtered.some((n) => n.id === selectedNodeId) && nodeMap.has(selectedNodeId)
        ? [nodeMap.get(selectedNodeId)!, ...filtered]
        : filtered;

    const byLayer = new Map<number, AtlasNode[]>();
    for (const n of withSelected) {
      const list = byLayer.get(n.layer_id) || [];
      list.push(n);
      byLayer.set(n.layer_id, list);
    }

    const groups = Array.from(byLayer.entries())
      .sort(([a], [b]) => a - b)
      .map(([layerId, list]) => ({
        layerId,
        label: layerNameMap.get(layerId) || LAYER_SHORT_NAMES[layerId] || `L${layerId}`,
        nodes: [...list].sort(
          (a, b) => (b.global_market_share_pct || 0) - (a.global_market_share_pct || 0)
        ),
      }));

    return { groupedNodes: groups, matchedNodes: filtered };
  }, [nodes, nodeFilter, selectedNodeId, nodeMap, layerNameMap]);

  // 可供自訂雙邊切邊之代表邊 (依 (source, target) 去重避免重複 React key，優先顯示跨境對中邊)
  const selectableEdges = useMemo(() => {
    const byPair = new Map<
      string,
      { key: string; source: string; target: string; sharePct: number; label: string; isCrossToCn: boolean }
    >();
    for (const e of edges) {
      if (!['SUPPLIES_TO', 'LICENSES_TO', 'CO_DEVELOPS'].includes(e.relation_type)) continue;
      const key = `${e.source}__${e.target}`;
      const sharePct = Number(e.supplier_revenue_share_pct ?? e.revenue_exposure_pct ?? 0);
      const existing = byPair.get(key);
      if (existing) {
        existing.sharePct = Math.min(100, existing.sharePct + sharePct);
        const s = nodeMap.get(e.source);
        const t = nodeMap.get(e.target);
        const sName = s ? formatNodeNames(s) : { zhName: e.source, enShort: '' };
        const tName = t ? formatNodeNames(t) : { zhName: e.target, enShort: '' };
        const sc = s?.financial_profile?.headquarters_country || s?.metadata?.country || '';
        const tc = t?.financial_profile?.headquarters_country || t?.metadata?.country || '';
        existing.label = `${sName.enShort || sName.zhName} (${sc}) → ${tName.enShort || tName.zhName} (${tc}) · 營收佔比 ${existing.sharePct.toFixed(1)}%`;
        continue;
      }
      const s = nodeMap.get(e.source);
      const t = nodeMap.get(e.target);
      const sName = s ? formatNodeNames(s) : { zhName: e.source, enShort: '' };
      const tName = t ? formatNodeNames(t) : { zhName: e.target, enShort: '' };
      const sc = s?.financial_profile?.headquarters_country || s?.metadata?.country || '';
      const tc = t?.financial_profile?.headquarters_country || t?.metadata?.country || '';
      byPair.set(key, {
        key,
        source: e.source,
        target: e.target,
        sharePct,
        label: `${sName.enShort || sName.zhName} (${sc}) → ${tName.enShort || tName.zhName} (${tc}) · 營收佔比 ${sharePct}%`,
        isCrossToCn: tc === 'CN' && sc !== 'CN',
      });
    }
    return Array.from(byPair.values()).sort(
      (a, b) => Number(b.isCrossToCn) - Number(a.isCrossToCn) || a.label.localeCompare(b.label)
    );
  }, [edges, nodeMap]);

  if (!isOpen) return null;

  const formatPathChain = (pathIds: string[]): string =>
    pathIds
      .map((pid) => {
        const ref = nodeMap.get(pid);
        if (!ref) return pid.replace(/^COMP_/, '');
        const names = formatNodeNames(ref);
        return names.enShort || names.zhName;
      })
      .join(' → ');

  const shortLabelFor = (nid: string): string => {
    const ref = nodeMap.get(nid);
    if (!ref) return nid.replace(/^COMP_/, '');
    const names = formatNodeNames(ref);
    return names.enShort ? `${names.zhName} (${names.enShort})` : names.zhName;
  };

  // === Module 4: Share Link, Export & History Actions ===
  const handleCopyShareUrl = async (shareKey: string, urlState: Parameters<typeof buildShareableUrl>[1]) => {
    const originPath =
      typeof window !== 'undefined' ? `${window.location.origin}${window.location.pathname}` : '/';
    const url = buildShareableUrl(originPath, {
      ...urlState,
      layout: layoutOrder === 'TOPOLOGY' ? 'TOPOLOGY' : undefined,
    });
    const ok = await copyTextToClipboard(url);
    if (ok) {
      setCopiedShareKey(shareKey);
      setTimeout(() => {
        setCopiedShareKey((prev) => (prev === shareKey ? null : prev));
      }, 2200);
    } else {
      setErrorMsg(`無法自動寫入剪貼簿，請手動複製連結：${url}`);
    }
  };

  const fetchHistoryDetailAndRun = async (
    simulationId: number,
    action: 'loadA' | 'loadB' | 'replay'
  ) => {
    setHistoryBusyId(simulationId);
    setHistoryError(null);
    try {
      const resp = await fetch(`/api/v1/simulate/history/${simulationId}`, { cache: 'no-store' });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const json = await resp.json();
      const detail = json?.data as SimulationHistoryDetail | undefined;
      if (!detail) throw new Error('紀錄內容異常');
      if (action === 'replay') {
        onReplayHistory?.(detail);
        onClose();
      } else {
        const pinned = pinFromHistoryDetail(detail, 'bullwhip', nodeMap);
        if (!pinned) throw new Error('無法解析此筆歷史紀錄');
        if (action === 'loadA') onPinScenarioA?.(pinned);
        else onPinScenarioB?.(pinned);
      }
    } catch (err: any) {
      setHistoryError(`載入模擬紀錄 #${simulationId} 失敗 (${err?.message || '網路異常'})`);
    } finally {
      setHistoryBusyId(null);
    }
  };

  const handleDeleteHistory = async (simulationId: number) => {
    setHistoryBusyId(simulationId);
    setHistoryError(null);
    try {
      const resp = await fetch(`/api/v1/simulate/history/${simulationId}`, { method: 'DELETE' });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      setHistoryItems((prev) => prev.filter((item) => item.simulation_id !== simulationId));
    } catch (err: any) {
      setHistoryError(`刪除模擬紀錄 #${simulationId} 失敗 (${err?.message || '網路異常'})`);
    } finally {
      setHistoryBusyId(null);
    }
  };

  const formatSignedDelta = (val: number, suffix: string = '', digits: number = 2): string => {
    const sign = val > 0 ? '+' : '';
    return `${sign}${val.toFixed(digits)}${suffix}`;
  };

  const scenarioTypeBadge = (mode: SimulationMode): { label: string; cls: string } => {
    switch (mode) {
      case 'EDGE_BLOCK':
        return { label: '雙邊切邊', cls: 'bg-purple-950 text-purple-300 border-purple-700' };
      case 'MULTI_SUPPLY':
        return { label: '多點共震', cls: 'bg-rose-950 text-rose-300 border-rose-700' };
      case 'DEMAND_PULL':
        return { label: '反向需求', cls: 'bg-indigo-950 text-indigo-300 border-indigo-700' };
      default:
        return { label: '單點斷鏈', cls: 'bg-amber-950 text-amber-300 border-amber-700' };
    }
  };

  // === Tab 1 Handlers ===
  const executeSingleSimulation = async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await onRunSimulation(
        selectedNodeId,
        shockPct,
        durationDays,
        maxDepth,
        marginBasis
      );
      if (!res) {
        setErrorMsg('衝擊模擬請求失敗，請確認後端 API 服務已啟動且參數在有效範圍內。');
      }
    } catch {
      setErrorMsg('衝擊模擬運算發生連線錯誤，請稍後再試。');
    } finally {
      setLoading(false);
    }
  };

  // === Tab 2 Handlers ===
  const executeMultiShock = async (override?: Partial<MultiShockParams>) => {
    if (!onRunMultiShock) return;
    const payload: MultiShockParams = {
      triggers: override?.triggers ?? multiTriggers,
      blocked_edges: override?.blocked_edges ?? multiBlockedEdges,
      duration_days: override?.duration_days ?? multiDuration,
      max_depth: override?.max_depth ?? multiMaxDepth,
      margin_basis: override?.margin_basis ?? multiMarginBasis,
      correlation_mode: override?.correlation_mode ?? multiCorrMode,
      scenario_label:
        override && 'scenario_label' in override ? override.scenario_label : multiScenarioLabel,
    };
    if (payload.triggers.length === 0 && payload.blocked_edges.length === 0) {
      setErrorMsg('請先新增至少一個衝擊源節點，或選擇一個地緣預設劇本 / 切斷邊。');
      return;
    }
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await onRunMultiShock(payload);
      if (!res) {
        setErrorMsg('多點 / 切邊反事實模擬失敗，請確認後端 API 狀態與節點/邊參數。');
      }
    } catch {
      setErrorMsg('多點 / 切邊模擬發生連線錯誤，請稍後再試。');
    } finally {
      setLoading(false);
    }
  };

  const handleApplyGeoPreset = async (preset: GeopoliticalPreset) => {
    setMultiTriggers(preset.triggers);
    setMultiBlockedEdges(preset.blocked_edges);
    setMultiCorrMode(preset.correlation_mode);
    setMultiDuration(preset.duration_days);
    setMultiMaxDepth(preset.max_depth);
    setMultiMarginBasis(preset.margin_basis);
    setMultiScenarioLabel(preset.preset_id);
    await executeMultiShock({
      triggers: preset.triggers,
      blocked_edges: preset.blocked_edges,
      correlation_mode: preset.correlation_mode,
      duration_days: preset.duration_days,
      max_depth: preset.max_depth,
      margin_basis: preset.margin_basis,
      scenario_label: preset.preset_id,
    });
  };

  const handleAddMultiTrigger = () => {
    if (!multiPickerNodeId) return;
    setMultiScenarioLabel(null);
    setMultiTriggers((prev) => {
      const exists = prev.find((t) => t.node_id === multiPickerNodeId);
      if (exists) {
        return prev.map((t) =>
          t.node_id === multiPickerNodeId ? { ...t, shock_magnitude_pct: multiPickerPct } : t
        );
      }
      return [...prev, { node_id: multiPickerNodeId, shock_magnitude_pct: multiPickerPct }];
    });
  };

  const handleAddBlockedEdge = () => {
    if (!multiEdgePickerKey) return;
    const [src, tgt] = multiEdgePickerKey.split('__');
    if (!src || !tgt) return;
    const clampedPct = Math.max(1, Math.min(100, Number(multiEdgeBlockPct) || 100));
    setMultiScenarioLabel(null);
    setMultiBlockedEdges((prev) => {
      if (prev.some((b) => b.source_node_id === src && b.target_node_id === tgt)) {
        return prev.map((b) =>
          b.source_node_id === src && b.target_node_id === tgt
            ? { ...b, block_pct: clampedPct }
            : b
        );
      }
      return [...prev, { source_node_id: src, target_node_id: tgt, block_pct: clampedPct }];
    });
    setMultiEdgePickerKey('');
  };

  // === Tab 3 Handlers ===
  const executeDemandShock = async (override?: Partial<DemandShockParams>) => {
    if (!onRunDemandShock) return;
    const payload: DemandShockParams = {
      demand_triggers: override?.demand_triggers ?? demandTriggers,
      duration_days: override?.duration_days ?? demandDuration,
      max_depth: override?.max_depth ?? demandMaxDepth,
      margin_basis: override?.margin_basis ?? demandMarginBasis,
      bullwhip_lambda: override?.bullwhip_lambda ?? bullwhipLambda,
      capex_accelerator: override?.capex_accelerator ?? capexAccelerator,
      scenario_label:
        override && 'scenario_label' in override ? override.scenario_label : demandScenarioLabel,
    };
    if (payload.demand_triggers.length === 0) {
      setErrorMsg('請至少選擇一個終端買方節點作為需求砍單起點。');
      return;
    }
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await onRunDemandShock(payload);
      if (!res) {
        setErrorMsg('反向需求砍單模擬失敗，請確認後端 API 服務與參數區間。');
      }
    } catch {
      setErrorMsg('反向需求模擬發生連線錯誤，請稍後再試。');
    } finally {
      setLoading(false);
    }
  };

  const handleApplyDemandPreset = async (preset: DemandPreset) => {
    setDemandTriggers(preset.demand_triggers);
    setDemandGlobalPct(preset.demand_triggers[0]?.contraction_pct ?? 25);
    setDemandDuration(preset.duration_days);
    setDemandMaxDepth(preset.max_depth);
    setDemandMarginBasis(preset.margin_basis);
    setBullwhipLambda(preset.bullwhip_lambda);
    setCapexAccelerator(preset.capex_accelerator);
    setDemandScenarioLabel(preset.preset_id);
    await executeDemandShock({
      demand_triggers: preset.demand_triggers,
      duration_days: preset.duration_days,
      max_depth: preset.max_depth,
      margin_basis: preset.margin_basis,
      bullwhip_lambda: preset.bullwhip_lambda,
      capex_accelerator: preset.capex_accelerator,
      scenario_label: preset.preset_id,
    });
  };

  const handleAddDemandBuyer = () => {
    if (!demandPickerNodeId) return;
    setDemandScenarioLabel(null);
    setDemandTriggers((prev) => {
      if (prev.some((t) => t.node_id === demandPickerNodeId)) {
        return prev.map((t) =>
          t.node_id === demandPickerNodeId ? { ...t, contraction_pct: demandGlobalPct } : t
        );
      }
      return [...prev, { node_id: demandPickerNodeId, contraction_pct: demandGlobalPct }];
    });
  };

  const handleGlobalContractionChange = (val: number) => {
    setDemandGlobalPct(val);
    setDemandScenarioLabel(null);
    setDemandTriggers((prev) => prev.map((t) => ({ ...t, contraction_pct: val })));
  };

  const hasAnyActiveSim = Boolean(
    activeSimulation || activeMultiSimulation || activeDemandSimulation
  );

  // Tab 1 stale detection
  const isStaleNode = Boolean(
    activeSimulation && activeSimulation.trigger_node.node_id !== selectedNodeId
  );
  const isStaleParams = Boolean(
    activeSimulation &&
      !isStaleNode &&
      (activeSimulation.shock_magnitude_pct !== shockPct ||
        activeSimulation.duration_days !== durationDays ||
        (activeSimulation.margin_basis || 'ttm') !== marginBasis ||
        (activeMaxDepth !== undefined && activeMaxDepth !== maxDepth))
  );
  const isStaleSimulation = isStaleNode || isStaleParams;

  // Tab 2 stale detection
  const isStaleMultiSimulation = Boolean(
    activeMultiSimulation &&
      (serializeTriggers(multiTriggers) !==
        serializeTriggers(
          activeMultiSimulation.triggers.map((t) => ({
            node_id: t.node_id,
            shock_magnitude_pct: t.shock_magnitude_pct,
          }))
        ) ||
        serializeBlocked(multiBlockedEdges) !==
          serializeBlocked(deduplicateBlockedEdgesFromActive(activeMultiSimulation)) ||
        activeMultiSimulation.correlation_mode !== multiCorrMode ||
        activeMultiSimulation.duration_days !== multiDuration ||
        activeMultiSimulation.max_depth !== multiMaxDepth ||
        activeMultiSimulation.margin_basis !== multiMarginBasis)
  );

  // Tab 3 stale detection
  const isStaleDemandSimulation = Boolean(
    activeDemandSimulation &&
      (serializeDemandTriggers(demandTriggers) !==
        serializeDemandTriggers(
          activeDemandSimulation.demand_triggers.map((t) => ({
            node_id: t.node_id,
            contraction_pct: t.contraction_pct,
          }))
        ) ||
        activeDemandSimulation.duration_days !== demandDuration ||
        activeDemandSimulation.max_depth !== demandMaxDepth ||
        activeDemandSimulation.margin_basis !== demandMarginBasis ||
        Math.abs(activeDemandSimulation.bullwhip_lambda - bullwhipLambda) > 1e-6 ||
        Math.abs(activeDemandSimulation.capex_accelerator - capexAccelerator) > 1e-6)
  );
  const selectedNodeObj = nodeMap.get(selectedNodeId);
  const selectedNodeLabel = selectedNodeObj
    ? formatNodeNames(selectedNodeObj).combined
    : selectedNodeId;
  const activeTriggerLabel = activeSimulation
    ? formatNodeNames(activeSimulation.trigger_node).combined
    : '';

  return (
    <div
      data-testid="shock-modal-backdrop"
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-3 sm:p-4"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="shock-modal-title"
        data-testid="shock-modal"
        onClick={(e) => e.stopPropagation()}
        className="bg-slate-900 border border-slate-700 w-full max-w-4xl rounded-xl shadow-2xl overflow-hidden flex flex-col max-h-[92vh]"
      >
        {/* Header */}
        <div className="px-4 py-3 border-b border-slate-800 bg-slate-950/85 flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div
              className={`p-1.5 rounded-lg border shrink-0 ${
                activeTab === 'compare'
                  ? 'bg-emerald-950/80 border-emerald-700/80 text-emerald-300'
                  : activeTab === 'demand'
                  ? 'bg-indigo-950/80 border-indigo-700/80 text-indigo-400'
                  : activeTab === 'geopolitical'
                  ? 'bg-purple-950/80 border-purple-700/80 text-purple-300'
                  : 'bg-rose-950/80 border-rose-800/80 text-rose-400'
              }`}
            >
              {activeTab === 'compare' ? (
                <GitCompare className="w-5 h-5" />
              ) : activeTab === 'demand' ? (
                <ArrowDownLeft className="w-5 h-5" />
              ) : activeTab === 'geopolitical' ? (
                <Globe className="w-5 h-5" />
              ) : (
                <Zap className="w-5 h-5 animate-pulse" />
              )}
            </div>
            <div className="min-w-0">
              <h2
                id="shock-modal-title"
                className="text-sm sm:text-base font-bold text-slate-100 flex items-center gap-2 flex-wrap"
              >
                供應鏈計量衝擊模擬工作室 (Simulation Studio)
                <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-800 text-sky-300 font-mono border border-slate-700">
                  Ghosh · Bilateral Cut · Leontief · Diff
                </span>
              </h2>
              <p className="text-[11px] text-slate-400 truncate">
                單點斷鏈、地緣多點切邊、反向需求長鞭並列、情境 A/B 對照與持久化歷史紀錄重播
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {hasAnyActiveSim && (
              <button
                type="button"
                data-testid="studio-reset-btn"
                onClick={onResetSimulation}
                className="flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-700 hover:bg-slate-800 text-[11px] text-slate-300"
              >
                <RotateCcw className="w-3 h-3" />
                清除畫布模擬
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="關閉衝擊模擬器"
              className="p-1 hover:bg-slate-800 rounded-lg text-slate-400 hover:text-slate-200"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* 4-Tab Navigation Bar */}
        <div
          role="tablist"
          aria-label="計量模擬模式"
          className="grid grid-cols-2 sm:grid-cols-4 border-b border-slate-800 bg-slate-950/60 px-3 pt-2 gap-1.5 shrink-0"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'single'}
            data-testid="sim-tab-single"
            onClick={() => {
              setActiveTab('single');
              setErrorMsg(null);
            }}
            className={`flex items-center justify-center gap-1.5 py-2 px-2 rounded-t-lg text-xs font-bold border-t border-x transition-all ${
              activeTab === 'single'
                ? 'bg-slate-900 border-rose-600/80 text-rose-300'
                : 'bg-slate-950/40 border-transparent text-slate-400 hover:text-slate-200 hover:bg-slate-900/50'
            }`}
          >
            <Zap className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">單點供給斷鏈</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'geopolitical'}
            data-testid="sim-tab-geopolitical"
            onClick={() => {
              setActiveTab('geopolitical');
              setErrorMsg(null);
            }}
            className={`flex items-center justify-center gap-1.5 py-2 px-2 rounded-t-lg text-xs font-bold border-t border-x transition-all ${
              activeTab === 'geopolitical'
                ? 'bg-slate-900 border-purple-500/80 text-purple-300'
                : 'bg-slate-950/40 border-transparent text-slate-400 hover:text-slate-200 hover:bg-slate-900/50'
            }`}
          >
            <Scissors className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">地緣反事實 / 切邊</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'demand'}
            data-testid="sim-tab-demand"
            onClick={() => {
              setActiveTab('demand');
              setErrorMsg(null);
            }}
            className={`flex items-center justify-center gap-1.5 py-2 px-2 rounded-t-lg text-xs font-bold border-t border-x transition-all ${
              activeTab === 'demand'
                ? 'bg-slate-900 border-indigo-500/80 text-indigo-300'
                : 'bg-slate-950/40 border-transparent text-slate-400 hover:text-slate-200 hover:bg-slate-900/50'
            }`}
          >
            <ArrowDownLeft className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">反向需求 · 長鞭</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'compare'}
            data-testid="sim-tab-compare"
            onClick={() => {
              setActiveTab('compare');
              setErrorMsg(null);
              setHistoryRefreshNonce((n) => n + 1);
            }}
            className={`flex items-center justify-center gap-1.5 py-2 px-2 rounded-t-lg text-xs font-bold border-t border-x transition-all ${
              activeTab === 'compare'
                ? 'bg-slate-900 border-emerald-500/80 text-emerald-300'
                : 'bg-slate-950/40 border-transparent text-slate-400 hover:text-slate-200 hover:bg-slate-900/50'
            }`}
          >
            <GitCompare className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">情境 A/B 對照與紀錄</span>
            {(scenarioA || scenarioB) && (
              <span className="text-[9px] font-mono px-1 rounded bg-emerald-950 text-emerald-300 border border-emerald-700 shrink-0">
                {scenarioA && scenarioB ? 'A·B' : scenarioA ? 'A' : 'B'}
              </span>
            )}
          </button>
        </div>

        {/* Scrollable Studio Body */}
        <div className="flex-1 overflow-y-auto">
          {errorMsg && (
            <div className="mx-4 mt-3 p-3 rounded-lg bg-rose-950/60 border border-rose-700/80 text-xs text-rose-300">
              {errorMsg}
            </div>
          )}

          {/* ================================================================ */}
          {/* TAB 1: SINGLE SUPPLY SHOCK (Preserves 100% existing behavior)    */}
          {/* ================================================================ */}
          {activeTab === 'single' && (
            <div>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void executeSingleSimulation();
                }}
                className="p-4 border-b border-slate-800 space-y-3.5 bg-slate-900/60"
              >
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  {/* 1. 選擇衝擊源 */}
                  <div className="space-y-1.5">
                    <label
                      htmlFor="shock-trigger-select"
                      className="block text-xs font-semibold text-slate-300"
                    >
                      1. 選擇外生衝擊源 (Trigger Node · {nodes.length} 家)
                    </label>
                    <div className="relative">
                      <Search className="w-3 h-3 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        type="text"
                        data-testid="shock-node-filter"
                        value={nodeFilter}
                        onChange={(e) => setNodeFilter(e.target.value)}
                        placeholder="快速篩選企業 / 代號..."
                        className="w-full bg-slate-950/90 border border-slate-800 rounded-md pl-7 pr-6 py-1 text-[11px] text-slate-200 placeholder-slate-500 focus:outline-none focus:border-rose-500"
                      />
                      {nodeFilter && (
                        <button
                          type="button"
                          aria-label="清除企業篩選"
                          onClick={() => setNodeFilter('')}
                          className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-500 hover:text-slate-200"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      )}
                    </div>
                    {nodeFilter.trim() && (
                      <div data-testid="shock-filter-feedback" className="text-[10px] space-y-1">
                        {matchedNodes.length === 0 ? (
                          <div className="text-amber-400">
                            查無符合「{nodeFilter.trim()}」之企業
                          </div>
                        ) : matchedNodes.length <= 5 ? (
                          <div className="flex items-center gap-1 flex-wrap">
                            <span className="text-slate-400">匹配 {matchedNodes.length} 家:</span>
                            {matchedNodes.map((m) => {
                              const mn = formatNodeNames(m);
                              const isPicked = m.id === selectedNodeId;
                              return (
                                <button
                                  key={m.id}
                                  type="button"
                                  onClick={() => {
                                    setSelectedNodeId(m.id);
                                    setNodeFilter('');
                                  }}
                                  className={`px-1.5 py-0.5 rounded border font-medium transition-colors ${
                                    isPicked
                                      ? 'bg-rose-950/80 border-rose-500 text-rose-200'
                                      : 'bg-slate-800 hover:bg-slate-700 border-slate-700 text-slate-200'
                                  }`}
                                >
                                  {mn.zhName}
                                  {mn.enShort ? ` (${mn.enShort})` : ''}
                                </button>
                              );
                            })}
                          </div>
                        ) : (
                          <div className="text-slate-400">
                            匹配 {matchedNodes.length} 家，請由下方選單點選
                          </div>
                        )}
                      </div>
                    )}
                    <select
                      id="shock-trigger-select"
                      value={selectedNodeId}
                      onChange={(e) => setSelectedNodeId(e.target.value)}
                      className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-2 text-xs text-slate-100 focus:outline-none focus:border-rose-500"
                    >
                      {groupedNodes.map((group) => (
                        <optgroup
                          key={group.layerId}
                          label={`${group.label} (${group.nodes.length}家)`}
                        >
                          {group.nodes.map((n) => {
                            const names = formatNodeNames(n);
                            return (
                              <option key={n.id} value={n.id}>
                                {names.zhName} {names.enShort ? `(${names.enShort})` : ''} —{' '}
                                {n.name_en}
                              </option>
                            );
                          })}
                        </optgroup>
                      ))}
                    </select>
                  </div>

                  {/* 2. 衝擊幅度與傳導深度 */}
                  <div className="space-y-3">
                    <div>
                      <div className="flex items-center justify-between mb-1">
                        <label
                          htmlFor="shock-pct-range"
                          className="text-xs font-semibold text-slate-300"
                        >
                          2. 產能中斷幅度 (Shock Magnitude)
                        </label>
                        <span className="text-xs font-mono font-bold text-rose-400 bg-rose-950/60 px-2 py-0.5 rounded border border-rose-800/60">
                          -{shockPct}%
                        </span>
                      </div>
                      <input
                        id="shock-pct-range"
                        type="range"
                        min="5"
                        max="100"
                        step="5"
                        value={shockPct}
                        onChange={(e) => setShockPct(Number(e.target.value))}
                        className="w-full h-1.5 bg-slate-700 rounded-lg appearance-none cursor-pointer accent-rose-500"
                      />
                      <div className="flex justify-between text-[10px] text-slate-500 mt-0.5">
                        <span>輕微中斷 (-5%)</span>
                        <span>全面停擺 (-100%)</span>
                      </div>
                    </div>

                    <div>
                      <div className="flex items-center justify-between mb-1">
                        <span className="text-xs font-semibold text-slate-300 flex items-center gap-1">
                          <Layers className="w-3.5 h-3.5 text-indigo-400" />
                          最大傳導深度 (max_depth)
                        </span>
                        <span className="text-[11px] font-mono text-indigo-300 font-bold">
                          Tier {maxDepth}
                        </span>
                      </div>
                      <div className="grid grid-cols-5 gap-1">
                        {DEPTH_OPTIONS.map((d) => (
                          <button
                            key={d}
                            type="button"
                            data-testid={`shock-depth-${d}`}
                            onClick={() => setMaxDepth(d)}
                            className={`py-1 rounded-md border text-[11px] font-mono font-bold transition-all ${
                              maxDepth === d
                                ? 'bg-indigo-600 border-indigo-400 text-white shadow-sm'
                                : 'bg-slate-950/70 border-slate-800 text-slate-400 hover:border-slate-700 hover:text-slate-200'
                            }`}
                          >
                            {d} 階
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                </div>

                {/* 3. 持續天數 + 4. 利潤率口徑 */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <span className="text-xs font-semibold text-slate-300 flex items-center gap-1">
                        <Clock className="w-3.5 h-3.5 text-sky-400" />
                        3. 斷鏈持續天數 (T_shock)
                      </span>
                      <span className="text-xs font-mono font-bold text-sky-300">
                        {durationDays} 天
                      </span>
                    </div>
                    <div className="grid grid-cols-3 gap-1.5">
                      {DURATION_PRESETS.map((preset) => (
                        <button
                          key={preset.days}
                          type="button"
                          onClick={() => setDurationDays(preset.days)}
                          className={`px-2 py-1.5 rounded-lg border text-left transition-all ${
                            durationDays === preset.days
                              ? 'bg-sky-950/70 border-sky-500 text-sky-200 shadow-sm'
                              : 'bg-slate-950/60 border-slate-800 text-slate-400 hover:border-slate-700 hover:text-slate-200'
                          }`}
                        >
                          <div className="text-xs font-bold font-mono">{preset.label}</div>
                          <div className="text-[9px] opacity-80">{preset.hint}</div>
                        </button>
                      ))}
                    </div>
                  </div>

                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <span className="text-xs font-semibold text-slate-300 flex items-center gap-1">
                        <Activity className="w-3.5 h-3.5 text-emerald-400" />
                        4. 利潤率評估口徑 (margin_basis)
                      </span>
                      <span className="text-[10px] font-mono text-emerald-300">
                        {marginBasis === 'ttm' ? '4Q GAAP TTM' : '3Y–4Y 跨週期均值'}
                      </span>
                    </div>
                    <div className="grid grid-cols-2 gap-1.5">
                      <button
                        type="button"
                        data-testid="shock-margin-ttm"
                        onClick={() => setMarginBasis('ttm')}
                        className={`px-2.5 py-1.5 rounded-lg border text-left transition-all ${
                          marginBasis === 'ttm'
                            ? 'bg-emerald-950/70 border-emerald-500 text-emerald-200 shadow-sm'
                            : 'bg-slate-950/60 border-slate-800 text-slate-400 hover:border-slate-700 hover:text-slate-200'
                        }`}
                      >
                        <div className="text-xs font-bold">TTM (最新四季)</div>
                        <div className="text-[9px] opacity-80">最新景氣與部門口徑</div>
                      </button>
                      <button
                        type="button"
                        data-testid="shock-margin-ttc"
                        onClick={() => setMarginBasis('through_the_cycle')}
                        className={`px-2.5 py-1.5 rounded-lg border text-left transition-all ${
                          marginBasis === 'through_the_cycle'
                            ? 'bg-amber-950/70 border-amber-500 text-amber-200 shadow-sm'
                            : 'bg-slate-950/60 border-slate-800 text-slate-400 hover:border-slate-700 hover:text-slate-200'
                        }`}
                      >
                        <div className="text-xs font-bold">Through-the-Cycle</div>
                        <div className="text-[9px] opacity-80">跨景氣均值 (平滑高點)</div>
                      </button>
                    </div>
                  </div>
                </div>

                <div className="flex items-center justify-end gap-3 pt-0.5">
                  <button
                    type="submit"
                    data-testid="shock-run-btn"
                    disabled={loading}
                    className="flex items-center gap-2 px-4 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white font-semibold text-xs transition-all shadow-md shadow-rose-900/30 disabled:opacity-50"
                  >
                    <Zap className="w-4 h-4" />
                    {loading ? '模擬計算中...' : '啟動連鎖衝擊傳導'}
                  </button>
                </div>
              </form>

              {/* Tab 1 Results */}
              <div className="p-4 space-y-4">
                {isStaleSimulation && (
                  <div
                    data-testid="shock-stale-banner"
                    className="p-3 rounded-lg bg-amber-950/60 border border-amber-600/80 text-xs text-amber-200 flex items-center justify-between gap-3 flex-wrap"
                  >
                    <div className="flex items-start gap-2 min-w-0">
                      <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                      <span>
                        {isStaleNode ? (
                          <>
                            下方為前次 <strong>{activeTriggerLabel}</strong> 之模擬結果，尚未針對目前選取之{' '}
                            <strong>{selectedNodeLabel}</strong> 重新計算。
                          </>
                        ) : (
                          <>
                            參數已調整（-{shockPct}% · {durationDays}d · Tier {maxDepth} ·{' '}
                            {marginBasis === 'through_the_cycle' ? 'TTC' : 'TTM'}
                            ），下方仍顯示前次條件結果，請重新計算以更新。
                          </>
                        )}
                      </span>
                    </div>
                    <button
                      type="button"
                      disabled={loading}
                      onClick={executeSingleSimulation}
                      className="px-2.5 py-1 rounded-md bg-amber-600 hover:bg-amber-500 text-white font-semibold text-[11px] shrink-0 transition-colors disabled:opacity-50"
                    >
                      立即重算{' '}
                      {selectedNodeObj
                        ? formatNodeNames(selectedNodeObj).enShort ||
                          formatNodeNames(selectedNodeObj).zhName
                        : ''}
                    </button>
                  </div>
                )}

                {activeSimulation ? (
                  <div
                    className={
                      isStaleSimulation ? 'opacity-55 transition-opacity space-y-4' : 'space-y-4'
                    }
                  >
                    {/* Action Toolbar: Pin A / Pin B / Copy Link / CSV & JSON Export */}
                    <div className="flex items-center justify-between gap-2 flex-wrap p-2 rounded-lg bg-slate-950/75 border border-slate-800">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <button
                          type="button"
                          data-testid="pin-scenario-a-btn"
                          onClick={() =>
                            onPinScenarioA?.(
                              pinFromSingleSimulation(activeSimulation, activeMaxDepth ?? maxDepth)
                            )
                          }
                          className={`flex items-center gap-1 px-2 py-1 rounded text-[11px] font-semibold border transition-colors ${
                            scenarioA?.rawSingle === activeSimulation
                              ? 'bg-sky-900/80 border-sky-400 text-sky-100'
                              : 'bg-slate-900 hover:bg-sky-950/70 border-slate-700 text-sky-300'
                          }`}
                        >
                          {scenarioA?.rawSingle === activeSimulation ? (
                            <Check className="w-3 h-3" />
                          ) : (
                            <GitCompare className="w-3 h-3" />
                          )}
                          設為情境 A
                        </button>
                        <button
                          type="button"
                          data-testid="pin-scenario-b-btn"
                          onClick={() =>
                            onPinScenarioB?.(
                              pinFromSingleSimulation(activeSimulation, activeMaxDepth ?? maxDepth)
                            )
                          }
                          className={`flex items-center gap-1 px-2 py-1 rounded text-[11px] font-semibold border transition-colors ${
                            scenarioB?.rawSingle === activeSimulation
                              ? 'bg-violet-900/80 border-violet-400 text-violet-100'
                              : 'bg-slate-900 hover:bg-violet-950/70 border-slate-700 text-violet-300'
                          }`}
                        >
                          {scenarioB?.rawSingle === activeSimulation ? (
                            <Check className="w-3 h-3" />
                          ) : (
                            <GitCompare className="w-3 h-3" />
                          )}
                          設為情境 B
                        </button>
                        {scenarioA && scenarioB && (
                          <button
                            type="button"
                            onClick={() => setActiveTab('compare')}
                            className="px-2 py-1 rounded text-[11px] font-semibold bg-emerald-950/80 hover:bg-emerald-900 border border-emerald-700 text-emerald-200"
                          >
                            檢視 A/B 差異 →
                          </button>
                        )}
                      </div>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          data-testid="copy-share-link-btn"
                          onClick={() =>
                            void handleCopyShareUrl('single', {
                              mode: 'shock',
                              node: activeSimulation.trigger_node.node_id,
                              shock: activeSimulation.shock_magnitude_pct,
                              days: activeSimulation.duration_days,
                              depth: activeMaxDepth ?? maxDepth,
                              basis: activeSimulation.margin_basis || 'ttm',
                            })
                          }
                          className="flex items-center gap-1 px-2 py-1 rounded bg-slate-900 hover:bg-slate-800 border border-slate-700 text-[11px] text-slate-200"
                        >
                          {copiedShareKey === 'single' ? (
                            <>
                              <Check className="w-3 h-3 text-emerald-400" />
                              <span className="text-emerald-300">已複製</span>
                            </>
                          ) : (
                            <>
                              <Share2 className="w-3 h-3 text-sky-400" />
                              複製分享連結
                            </>
                          )}
                        </button>
                        <button
                          type="button"
                          data-testid="export-csv-btn"
                          onClick={() =>
                            triggerFileDownload(
                              `shock-${activeSimulation.trigger_node.node_id}-${activeSimulation.duration_days}d.csv`,
                              buildSingleShockCsv(activeSimulation),
                              'text/csv;charset=utf-8'
                            )
                          }
                          className="flex items-center gap-1 px-2 py-1 rounded bg-slate-900 hover:bg-slate-800 border border-slate-700 text-[11px] text-slate-200"
                        >
                          <Download className="w-3 h-3 text-emerald-400" />
                          CSV
                        </button>
                        <button
                          type="button"
                          data-testid="export-json-btn"
                          onClick={() =>
                            triggerFileDownload(
                              `shock-${activeSimulation.trigger_node.node_id}-${activeSimulation.duration_days}d.json`,
                              buildReportJson(
                                'SINGLE_SUPPLY_SHOCK',
                                {
                                  node_id: activeSimulation.trigger_node.node_id,
                                  shock_pct: activeSimulation.shock_magnitude_pct,
                                  duration_days: activeSimulation.duration_days,
                                  max_depth: activeMaxDepth ?? maxDepth,
                                  margin_basis: activeSimulation.margin_basis || 'ttm',
                                },
                                activeSimulation
                              ),
                              'application/json;charset=utf-8'
                            )
                          }
                          className="flex items-center gap-1 px-2 py-1 rounded bg-slate-900 hover:bg-slate-800 border border-slate-700 text-[11px] text-slate-200"
                        >
                          <FileJson className="w-3 h-3 text-sky-400" />
                          JSON
                        </button>
                      </div>
                    </div>

                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                      <div className="bg-slate-950/80 border border-slate-800 p-3 rounded-lg text-center">
                        <span className="text-[10px] text-slate-400 block mb-0.5">波及下游實體</span>
                        <span className="text-lg font-bold font-mono text-rose-400">
                          {activeSimulation.affected_count - 1} 家
                        </span>
                      </div>
                      <div className="bg-slate-950/80 border border-slate-800 p-3 rounded-lg text-center">
                        <span className="text-[10px] text-slate-400 block mb-0.5">
                          無偏附加價值損失 (VAaR)
                        </span>
                        <span
                          data-testid="shock-total-vaar"
                          className="text-lg font-bold font-mono text-amber-400"
                        >
                          ${activeSimulation.total_value_added_loss_bil.toFixed(2)} B
                        </span>
                        {activeSimulation.spillover_value_added_loss_bil !== undefined && (
                          <span className="text-[9px] font-mono text-slate-400 block">
                            外溢 ${activeSimulation.spillover_value_added_loss_bil.toFixed(2)}B · 自有 $
                            {(activeSimulation.own_value_added_loss_bil ?? 0).toFixed(2)}B
                          </span>
                        )}
                      </div>
                      <div className="bg-slate-950/80 border border-slate-800 p-3 rounded-lg text-center">
                        <span className="text-[10px] text-slate-400 block mb-0.5">
                          營業利益 / 營收風險
                        </span>
                        <span className="text-lg font-bold font-mono text-rose-300">
                          ${activeSimulation.total_operating_profit_loss_bil.toFixed(2)} B
                        </span>
                        {activeSimulation.total_revenue_at_risk_bil !== undefined && (
                          <span className="text-[9px] font-mono text-sky-300 block">
                            RevRisk ${activeSimulation.total_revenue_at_risk_bil.toFixed(2)}B
                          </span>
                        )}
                      </div>
                      <div className="bg-slate-950/80 border border-slate-800 p-3 rounded-lg text-center">
                        <span className="text-[10px] text-slate-400 block mb-0.5">傳導深度 / 期間</span>
                        <span className="text-lg font-bold font-mono text-indigo-400">
                          T{activeSimulation.max_propagation_depth} · {activeSimulation.duration_days}d
                        </span>
                        <span className="text-[9px] font-mono text-emerald-300 block">
                          {activeSimulation.margin_basis === 'through_the_cycle'
                            ? '跨景氣均值 (TTC)'
                            : '4Q GAAP TTM'}
                        </span>
                      </div>
                    </div>

                    <div className="px-3 py-2 rounded-lg bg-slate-950/70 border border-slate-800 flex flex-wrap items-center justify-between gap-2 text-[10px] font-mono text-slate-400">
                      <div className="flex items-center gap-3 flex-wrap">
                        <span>
                          Ghosh 線性乘數:{' '}
                          <strong data-testid="shock-ghosh-multiplier" className="text-sky-300">
                            {activeSimulation.ghosh_linear_multiplier != null
                              ? `${activeSimulation.ghosh_linear_multiplier.toFixed(2)}×`
                              : '發散 (ρ≥1)'}
                          </strong>
                        </span>
                        {activeSimulation.ghosh_normalized_multiplier !== undefined && (
                          <span>
                            正規化乘數:{' '}
                            <strong className="text-indigo-300">
                              {activeSimulation.ghosh_normalized_multiplier.toFixed(2)}×
                            </strong>
                          </span>
                        )}
                        {activeSimulation.spillover_multiplier != null && (
                          <span>
                            外溢倍數:{' '}
                            <strong className="text-amber-300">
                              {activeSimulation.spillover_multiplier.toFixed(2)}×
                            </strong>
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-2.5 text-slate-500">
                        {activeSimulation.spectral_radius !== undefined && (
                          <span>ρ(T)={activeSimulation.spectral_radius}</span>
                        )}
                        {activeSimulation.matrix_l1_norm !== undefined && (
                          <span>‖T‖₁={activeSimulation.matrix_l1_norm}</span>
                        )}
                        {activeSimulation.matrix_linf_norm !== undefined && (
                          <span>‖T‖∞={activeSimulation.matrix_linf_norm}</span>
                        )}
                      </div>
                    </div>

                    {activeSimulation.layer_summary && activeSimulation.layer_summary.length > 0 && (
                      <div data-testid="shock-layer-summary" className="space-y-1.5">
                        <div className="text-[11px] font-semibold text-slate-300 flex items-center gap-1.5">
                          <Layers className="w-3.5 h-3.5 text-indigo-400" />
                          各層級連鎖衝擊分佈 (Layer Summary)
                        </div>
                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                          {activeSimulation.layer_summary.map((ls) => (
                            <div
                              key={ls.layer_id}
                              className="p-2 rounded-lg bg-slate-950/75 border border-slate-800 text-[10px] font-mono space-y-0.5"
                            >
                              <div className="flex items-center justify-between">
                                <span className="font-sans font-bold text-slate-200">
                                  {LAYER_SHORT_NAMES[ls.layer_id] || `L${ls.layer_id}`}
                                </span>
                                <span className="text-slate-400">{ls.count} 家</span>
                              </div>
                              <div className="flex items-center justify-between">
                                <span className="text-rose-400 font-bold">
                                  均 -{ls.avg_severity_pct}%
                                </span>
                                <span className="text-amber-400">
                                  ${(ls.value_added_loss_bil ?? 0).toFixed(2)}B
                                </span>
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    <div>
                      <h3 className="text-xs font-semibold text-slate-300 mb-2 flex items-center gap-1.5">
                        <TrendingDown className="w-4 h-4 text-rose-400" />
                        各階下游受損企業明細 (點擊任一列即可聚焦畫布節點)
                      </h3>
                      <div className="space-y-1.5 max-h-60 overflow-y-auto pr-1">
                        {activeSimulation.affected_nodes.map((node) => {
                          const nNames = formatNodeNames(node);
                          const isInternal = node.entity_scope === 'INTERNAL_DIVISION';
                          const vaLoss = node.value_added_loss_bil ?? node.est_value_loss_bil ?? 0;
                          const opLoss = node.operating_profit_loss_bil ?? 0;
                          const pathChain =
                            node.path && node.path.length > 1 ? formatPathChain(node.path) : null;

                          return (
                            <div
                              key={node.node_id}
                              role="button"
                              tabIndex={0}
                              onClick={() => {
                                onFocusNode?.(node.node_id);
                                onClose();
                              }}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter' || e.key === ' ') {
                                  e.preventDefault();
                                  onFocusNode?.(node.node_id);
                                  onClose();
                                }
                              }}
                              className="p-2.5 bg-slate-950/60 hover:bg-slate-800/80 border border-slate-800 hover:border-sky-600/70 rounded-lg flex items-center justify-between text-xs gap-2 cursor-pointer transition-all group"
                            >
                              <div className="flex items-start gap-2.5 min-w-0">
                                <span
                                  className={`font-mono text-[10px] px-1.5 py-0.5 rounded font-bold shrink-0 mt-0.5 ${
                                    node.is_trigger
                                      ? 'bg-rose-950 text-rose-300 border border-rose-800'
                                      : 'bg-slate-800 text-slate-400'
                                  }`}
                                >
                                  {node.is_trigger ? '衝擊源' : `Tier ${node.depth}`}
                                </span>
                                <div className="min-w-0">
                                  <div className="font-semibold text-slate-200 group-hover:text-sky-300 flex items-center gap-1.5 flex-wrap">
                                    <span>{nNames.zhName}</span>
                                    {nNames.enShort && (
                                      <span className="text-[11px] text-sky-400 font-mono">
                                        ({nNames.enShort})
                                      </span>
                                    )}
                                    <Crosshair className="w-3 h-3 text-slate-600 group-hover:text-sky-400" />
                                  </div>
                                  <div className="text-[10px] text-slate-500 truncate">
                                    L{node.layer_id} · 交期落後 {node.cumulative_lead_time_days} 天
                                    {node.inventory_days !== undefined &&
                                      ` · DIO ${node.inventory_days.toFixed(0)}天`}
                                  </div>
                                  {pathChain && (
                                    <div
                                      data-testid="affected-node-path"
                                      className="text-[10px] font-mono text-indigo-300/90 truncate mt-0.5"
                                    >
                                      鏈路: {pathChain}
                                    </div>
                                  )}
                                </div>
                              </div>
                              <div className="flex items-center gap-3 font-mono shrink-0">
                                <span className="text-rose-400 font-bold">-{node.severity_pct}%</span>
                                {isInternal ? (
                                  <span className="text-sky-400 text-[10px]">$0 (內部隔離)</span>
                                ) : (
                                  <div className="text-right leading-tight">
                                    <div className="text-amber-400 text-[11px]">
                                      VA ${vaLoss.toFixed(2)}B
                                    </div>
                                    <div className="text-slate-400 text-[9px]">
                                      OP ${opLoss.toFixed(2)}B
                                    </div>
                                  </div>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="text-center py-8 text-slate-500 text-xs">
                    請選擇單一衝擊源、中斷幅度、傳導階數、持續天數與利潤率口徑，點擊「啟動連鎖衝擊傳導」量化全供應鏈無偏附加價值損失。
                  </div>
                )}
              </div>
            </div>
          )}

          {/* ================================================================ */}
          {/* TAB 2: GEOPOLITICAL COUNTERFACTUAL / MULTI-ORIGIN / EDGE-BLOCKING */}
          {/* ================================================================ */}
          {activeTab === 'geopolitical' && (
            <div className="p-4 space-y-4">
              {/* 4 Built-in Geopolitical Preset Cards */}
              <div className="space-y-2">
                <div className="flex items-center justify-between text-xs font-semibold text-purple-300">
                  <span className="flex items-center gap-1.5">
                    <Globe className="w-3.5 h-3.5" />
                    一鍵執行地緣反事實預設劇本 (4 大實證場景)
                  </span>
                  {presetsLoading && (
                    <span className="text-[10px] font-mono text-slate-400">載入預設劇本...</span>
                  )}
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {(presets?.geopolitical || []).map((preset) => {
                    const isSelectedPreset =
                      activeMultiSimulation?.scenario_label === preset.preset_id;
                    const isEdgeCut = preset.mode === 'edge_blocking';
                    return (
                      <button
                        key={preset.preset_id}
                        type="button"
                        disabled={loading}
                        data-testid={`preset-btn-${preset.preset_id}`}
                        onClick={() => void handleApplyGeoPreset(preset)}
                        className={`p-2.5 rounded-lg border text-left transition-all disabled:opacity-50 ${
                          isSelectedPreset
                            ? isEdgeCut
                              ? 'bg-purple-950/70 border-purple-400 shadow-md shadow-purple-950/60'
                              : 'bg-rose-950/60 border-rose-400 shadow-md shadow-rose-950/60'
                            : 'bg-slate-950/75 border-slate-800 hover:border-purple-600/80 hover:bg-slate-900'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-1.5 mb-1">
                          <span className="text-xs font-bold text-slate-100 truncate">
                            {preset.title_zh}
                          </span>
                          <span
                            className={`text-[9px] font-mono px-1.5 py-0.5 rounded border shrink-0 ${
                              isEdgeCut
                                ? 'bg-purple-950 text-purple-300 border-purple-700'
                                : 'bg-rose-950 text-rose-300 border-rose-800'
                            }`}
                          >
                            {isEdgeCut
                              ? `切邊 ${preset.blocked_edges.length} 條`
                              : `${preset.triggers.length} 點共震`}
                          </span>
                        </div>
                        <p className="text-[10px] text-slate-400 leading-relaxed line-clamp-2">
                          {preset.description}
                        </p>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Custom Multi-Trigger & Edge-Blocking Configurator */}
              <div className="p-3.5 rounded-xl bg-slate-950/70 border border-slate-800 space-y-3">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  {/* Multi-trigger picker */}
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between text-[11px] font-semibold text-slate-300">
                      <span>自訂多點衝擊源 ({multiTriggers.length} 家)</span>
                      {multiTriggers.length > 0 && (
                        <button
                          type="button"
                          onClick={() => {
                            setMultiTriggers([]);
                            setMultiScenarioLabel(null);
                          }}
                          className="text-[10px] text-slate-400 hover:text-rose-300 underline"
                        >
                          清空節點
                        </button>
                      )}
                    </div>
                    <div className="flex items-center gap-1.5">
                      <select
                        data-testid="multi-add-trigger-select"
                        value={multiPickerNodeId}
                        onChange={(e) => setMultiPickerNodeId(e.target.value)}
                        className="flex-1 min-w-0 bg-slate-900 border border-slate-700 rounded-md px-2 py-1.5 text-[11px] text-slate-100 focus:outline-none focus:border-purple-500"
                      >
                        {allGroupedNodes.map((g) => (
                          <optgroup key={g.layerId} label={g.label}>
                            {g.nodes.map((n) => (
                              <option key={n.id} value={n.id}>
                                {shortLabelFor(n.id)}
                              </option>
                            ))}
                          </optgroup>
                        ))}
                      </select>
                      <input
                        type="number"
                        min={5}
                        max={100}
                        step={5}
                        value={multiPickerPct}
                        onChange={(e) =>
                          setMultiPickerPct(Math.max(1, Math.min(100, Number(e.target.value) || 50)))
                        }
                        aria-label="新增節點衝擊百分比"
                        className="w-16 bg-slate-900 border border-slate-700 rounded-md px-2 py-1.5 text-[11px] font-mono text-rose-300 text-right"
                      />
                      <button
                        type="button"
                        data-testid="multi-add-trigger-btn"
                        onClick={handleAddMultiTrigger}
                        className="px-2 py-1.5 rounded-md bg-slate-800 hover:bg-purple-700 text-slate-200 border border-slate-700 text-[11px] font-semibold flex items-center gap-0.5 shrink-0"
                      >
                        <Plus className="w-3 h-3" />
                        加入
                      </button>
                    </div>
                    {multiTriggers.length > 0 && (
                      <div className="flex flex-wrap gap-1 max-h-20 overflow-y-auto pt-1">
                        {multiTriggers.map((t) => (
                          <span
                            key={t.node_id}
                            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-rose-950/70 border border-rose-800/80 text-[10px] text-rose-200 font-mono"
                          >
                            <span className="font-sans">{shortLabelFor(t.node_id)}</span>
                            <strong className="text-rose-400">-{t.shock_magnitude_pct}%</strong>
                            <button
                              type="button"
                              aria-label={`移除 ${t.node_id}`}
                              onClick={() => {
                                setMultiScenarioLabel(null);
                                setMultiTriggers((prev) =>
                                  prev.filter((x) => x.node_id !== t.node_id)
                                );
                              }}
                              className="text-rose-400 hover:text-white"
                            >
                              <X className="w-2.5 h-2.5" />
                            </button>
                          </span>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Bilateral edge blocking picker */}
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between text-[11px] font-semibold text-slate-300">
                      <span className="flex items-center gap-1">
                        <Scissors className="w-3 h-3 text-purple-400" />
                        雙邊切斷出口邊 ({multiBlockedEdges.length} 條)
                      </span>
                      {multiBlockedEdges.length > 0 && (
                        <button
                          type="button"
                          onClick={() => {
                            setMultiBlockedEdges([]);
                            setMultiScenarioLabel(null);
                          }}
                          className="text-[10px] text-slate-400 hover:text-purple-300 underline"
                        >
                          清空切邊
                        </button>
                      )}
                    </div>
                    <div className="flex items-center gap-1.5">
                      <select
                        data-testid="multi-add-edge-select"
                        value={multiEdgePickerKey}
                        onChange={(e) => setMultiEdgePickerKey(e.target.value)}
                        className="flex-1 min-w-0 bg-slate-900 border border-slate-700 rounded-md px-2 py-1.5 text-[11px] text-slate-100 focus:outline-none focus:border-purple-500"
                      >
                        <option value="">選擇供應商 → 買方有向邊進行切斷...</option>
                        {selectableEdges.map((edgeOpt) => (
                          <option key={edgeOpt.key} value={edgeOpt.key}>
                            {edgeOpt.label}
                          </option>
                        ))}
                      </select>
                      <input
                        type="number"
                        data-testid="multi-edge-block-pct"
                        min={5}
                        max={100}
                        step={5}
                        value={multiEdgeBlockPct}
                        onChange={(e) =>
                          setMultiEdgeBlockPct(
                            Math.max(1, Math.min(100, Number(e.target.value) || 100))
                          )
                        }
                        aria-label="切斷出口比例百分比"
                        title="出口管制切斷比例 (1% ~ 100%)"
                        className="w-16 bg-slate-900 border border-slate-700 rounded-md px-2 py-1.5 text-[11px] font-mono text-purple-300 text-right"
                      />
                      <button
                        type="button"
                        data-testid="multi-add-edge-btn"
                        disabled={!multiEdgePickerKey}
                        onClick={handleAddBlockedEdge}
                        className="px-2 py-1.5 rounded-md bg-slate-800 hover:bg-purple-700 text-slate-200 border border-slate-700 text-[11px] font-semibold flex items-center gap-0.5 shrink-0 disabled:opacity-40"
                      >
                        <Plus className="w-3 h-3" />
                        切邊
                      </button>
                    </div>
                    {multiBlockedEdges.length > 0 && (
                      <div
                        data-testid="multi-blocked-edges-summary"
                        className="flex flex-wrap gap-1 max-h-20 overflow-y-auto pt-1"
                      >
                        {multiBlockedEdges.map((b) => (
                          <span
                            key={`${b.source_node_id}->${b.target_node_id}`}
                            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-purple-950/75 border border-purple-700/80 text-[10px] text-purple-200 font-mono"
                          >
                            <span>
                              {b.source_node_id.replace(/^COMP_/, '')} ✂{' '}
                              {b.target_node_id.replace(/^COMP_/, '')}
                            </span>
                            <strong className="text-purple-300">-{b.block_pct}%</strong>
                            <button
                              type="button"
                              aria-label={`移除切邊 ${b.source_node_id} -> ${b.target_node_id}`}
                              onClick={() => {
                                setMultiScenarioLabel(null);
                                setMultiBlockedEdges((prev) =>
                                  prev.filter(
                                    (x) =>
                                      !(
                                        x.source_node_id === b.source_node_id &&
                                        x.target_node_id === b.target_node_id
                                      )
                                  )
                                );
                              }}
                              className="text-purple-400 hover:text-white"
                            >
                              <X className="w-2.5 h-2.5" />
                            </button>
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                </div>

                {/* Controls row: correlation_mode, duration, margin_basis, run */}
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 pt-1 border-t border-slate-800/80">
                  <div>
                    <span className="text-[10px] font-semibold text-slate-400 block mb-1">
                      跨次產業關聯模式 (correlation_mode)
                    </span>
                    <div className="grid grid-cols-2 gap-1">
                      <button
                        type="button"
                        data-testid="multi-corr-common"
                        onClick={() => setMultiCorrMode('common_factor')}
                        className={`px-2 py-1 rounded border text-[10px] font-bold transition-all ${
                          multiCorrMode === 'common_factor'
                            ? 'bg-purple-950/80 border-purple-500 text-purple-200'
                            : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        共因子 (max_g)
                      </button>
                      <button
                        type="button"
                        data-testid="multi-corr-independent"
                        onClick={() => setMultiCorrMode('independent')}
                        className={`px-2 py-1 rounded border text-[10px] font-bold transition-all ${
                          multiCorrMode === 'independent'
                            ? 'bg-amber-950/80 border-amber-500 text-amber-200'
                            : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        獨立多災 (1-∏)
                      </button>
                    </div>
                  </div>

                  <div>
                    <span className="text-[10px] font-semibold text-slate-400 block mb-1">
                      持續天數 (T_shock)
                    </span>
                    <div className="grid grid-cols-3 gap-1">
                      {DURATION_PRESETS.map((p) => (
                        <button
                          key={p.days}
                          type="button"
                          onClick={() => setMultiDuration(p.days)}
                          className={`py-1 rounded border text-[10px] font-mono font-bold ${
                            multiDuration === p.days
                              ? 'bg-sky-950/80 border-sky-500 text-sky-200'
                              : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-slate-200'
                          }`}
                        >
                          {p.days}d
                        </button>
                      ))}
                    </div>
                  </div>

                  <div>
                    <span className="text-[10px] font-semibold text-slate-400 block mb-1">
                      利潤率口徑 (margin_basis)
                    </span>
                    <div className="grid grid-cols-2 gap-1">
                      <button
                        type="button"
                        onClick={() => setMultiMarginBasis('ttm')}
                        className={`py-1 rounded border text-[10px] font-bold ${
                          multiMarginBasis === 'ttm'
                            ? 'bg-emerald-950/80 border-emerald-500 text-emerald-200'
                            : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        TTM
                      </button>
                      <button
                        type="button"
                        onClick={() => setMultiMarginBasis('through_the_cycle')}
                        className={`py-1 rounded border text-[10px] font-bold ${
                          multiMarginBasis === 'through_the_cycle'
                            ? 'bg-amber-950/80 border-amber-500 text-amber-200'
                            : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        TTC 跨週期
                      </button>
                    </div>
                  </div>
                </div>

                <div className="flex items-center justify-between gap-2 pt-1">
                  <div className="flex items-center gap-1 text-[10px] text-slate-400">
                    <span>傳導深度:</span>
                    {DEPTH_OPTIONS.map((d) => (
                      <button
                        key={d}
                        type="button"
                        onClick={() => setMultiMaxDepth(d)}
                        className={`px-1.5 py-0.5 rounded border font-mono ${
                          multiMaxDepth === d
                            ? 'bg-indigo-600 border-indigo-400 text-white'
                            : 'bg-slate-900 border-slate-800 text-slate-400'
                        }`}
                      >
                        T{d}
                      </button>
                    ))}
                  </div>
                  <button
                    type="button"
                    data-testid="multi-run-btn"
                    disabled={loading}
                    onClick={() => void executeMultiShock()}
                    className="flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-purple-600 hover:bg-purple-500 text-white font-semibold text-xs shadow-md shadow-purple-950/40 disabled:opacity-50"
                  >
                    <Scissors className="w-3.5 h-3.5" />
                    {loading ? '模擬計算中...' : '執行地緣 / 多點切邊模擬'}
                  </button>
                </div>
              </div>

              {/* Tab 2 Results */}
              {isStaleMultiSimulation && (
                <div
                  data-testid="multi-stale-banner"
                  className="p-2.5 rounded-lg bg-amber-950/60 border border-amber-600/80 text-xs text-amber-200 flex items-center justify-between gap-3 flex-wrap"
                >
                  <div className="flex items-start gap-2 min-w-0">
                    <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                    <span>
                      地緣 / 切邊條件已調整（{multiTriggers.length} 衝擊源 · {multiBlockedEdges.length} 切邊 ·{' '}
                      {multiCorrMode === 'independent' ? '獨立多災' : '共因子'} · {multiDuration}d ·{' '}
                      {multiMarginBasis === 'through_the_cycle' ? 'TTC' : 'TTM'}
                      ），下方仍顯示前次模擬結果，請重新計算以更新。
                    </span>
                  </div>
                  <button
                    type="button"
                    disabled={loading}
                    onClick={() => void executeMultiShock()}
                    className="px-2.5 py-1 rounded-md bg-amber-600 hover:bg-amber-500 text-white font-semibold text-[11px] shrink-0 transition-colors disabled:opacity-50"
                  >
                    立即重算
                  </button>
                </div>
              )}

              {activeMultiSimulation ? (
                <div
                  className={
                    isStaleMultiSimulation ? 'opacity-55 transition-opacity space-y-4' : 'space-y-4'
                  }
                >
                  {/* Action Toolbar: Pin A / Pin B / Share / Export */}
                  <div className="flex items-center justify-between gap-2 flex-wrap p-2 rounded-lg bg-slate-950/75 border border-slate-800">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <button
                        type="button"
                        data-testid="pin-scenario-a-btn"
                        onClick={() =>
                          onPinScenarioA?.(pinFromMultiSimulation(activeMultiSimulation))
                        }
                        className={`flex items-center gap-1 px-2 py-1 rounded text-[11px] font-semibold border transition-colors ${
                          scenarioA?.rawMulti === activeMultiSimulation
                            ? 'bg-sky-900/80 border-sky-400 text-sky-100'
                            : 'bg-slate-900 hover:bg-sky-950/70 border-slate-700 text-sky-300'
                        }`}
                      >
                        {scenarioA?.rawMulti === activeMultiSimulation ? (
                          <Check className="w-3 h-3" />
                        ) : (
                          <GitCompare className="w-3 h-3" />
                        )}
                        設為情境 A
                      </button>
                      <button
                        type="button"
                        data-testid="pin-scenario-b-btn"
                        onClick={() =>
                          onPinScenarioB?.(pinFromMultiSimulation(activeMultiSimulation))
                        }
                        className={`flex items-center gap-1 px-2 py-1 rounded text-[11px] font-semibold border transition-colors ${
                          scenarioB?.rawMulti === activeMultiSimulation
                            ? 'bg-violet-900/80 border-violet-400 text-violet-100'
                            : 'bg-slate-900 hover:bg-violet-950/70 border-slate-700 text-violet-300'
                        }`}
                      >
                        {scenarioB?.rawMulti === activeMultiSimulation ? (
                          <Check className="w-3 h-3" />
                        ) : (
                          <GitCompare className="w-3 h-3" />
                        )}
                        設為情境 B
                      </button>
                      {scenarioA && scenarioB && (
                        <button
                          type="button"
                          onClick={() => setActiveTab('compare')}
                          className="px-2 py-1 rounded text-[11px] font-semibold bg-emerald-950/80 hover:bg-emerald-900 border border-emerald-700 text-emerald-200"
                        >
                          檢視 A/B 差異 →
                        </button>
                      )}
                    </div>
                    <div className="flex items-center gap-1.5">
                      {activeMultiSimulation.scenario_label &&
                        BUILT_IN_GEO_PRESET_IDS.has(activeMultiSimulation.scenario_label) && (
                          <button
                            type="button"
                            data-testid="copy-share-link-btn"
                            onClick={() =>
                              void handleCopyShareUrl('multi', {
                                mode: 'preset',
                                preset: activeMultiSimulation.scenario_label || undefined,
                                days: activeMultiSimulation.duration_days,
                                depth: activeMultiSimulation.max_depth,
                                basis: activeMultiSimulation.margin_basis,
                                corr:
                                  activeMultiSimulation.correlation_mode === 'independent'
                                    ? 'independent'
                                    : undefined,
                              })
                            }
                            className="flex items-center gap-1 px-2 py-1 rounded bg-slate-900 hover:bg-slate-800 border border-slate-700 text-[11px] text-slate-200"
                          >
                            {copiedShareKey === 'multi' ? (
                              <>
                                <Check className="w-3 h-3 text-emerald-400" />
                                <span className="text-emerald-300">已複製</span>
                              </>
                            ) : (
                              <>
                                <Share2 className="w-3 h-3 text-sky-400" />
                                複製分享連結
                              </>
                            )}
                          </button>
                        )}
                      <button
                        type="button"
                        data-testid="export-csv-btn"
                        onClick={() =>
                          triggerFileDownload(
                            `multi-shock-${activeMultiSimulation.scenario_label || 'custom'}-${activeMultiSimulation.duration_days}d.csv`,
                            buildMultiShockCsv(activeMultiSimulation),
                            'text/csv;charset=utf-8'
                          )
                        }
                        className="flex items-center gap-1 px-2 py-1 rounded bg-slate-900 hover:bg-slate-800 border border-slate-700 text-[11px] text-slate-200"
                      >
                        <Download className="w-3 h-3 text-emerald-400" />
                        CSV
                      </button>
                      <button
                        type="button"
                        data-testid="export-json-btn"
                        onClick={() =>
                          triggerFileDownload(
                            `multi-shock-${activeMultiSimulation.scenario_label || 'custom'}-${activeMultiSimulation.duration_days}d.json`,
                            buildReportJson(
                              activeMultiSimulation.scenario_type,
                              {
                                scenario_label: activeMultiSimulation.scenario_label,
                                correlation_mode: activeMultiSimulation.correlation_mode,
                                duration_days: activeMultiSimulation.duration_days,
                                max_depth: activeMultiSimulation.max_depth,
                                margin_basis: activeMultiSimulation.margin_basis,
                              },
                              activeMultiSimulation
                            ),
                            'application/json;charset=utf-8'
                          )
                        }
                        className="flex items-center gap-1 px-2 py-1 rounded bg-slate-900 hover:bg-slate-800 border border-slate-700 text-[11px] text-slate-200"
                      >
                        <FileJson className="w-3 h-3 text-sky-400" />
                        JSON
                      </button>
                    </div>
                  </div>

                  {/* KPI Cards */}
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                    <div className="bg-slate-950/80 border border-slate-800 p-2.5 rounded-lg text-center">
                      <span className="text-[10px] text-slate-400 block">買方供給波及</span>
                      <span className="text-base font-bold font-mono text-rose-400">
                        {activeMultiSimulation.affected_count} 家
                      </span>
                      <span className="text-[9px] font-mono text-slate-400 block">
                        {activeMultiSimulation.triggers.length > 0 &&
                        activeMultiSimulation.blocked_edges.length > 0
                          ? `${activeMultiSimulation.triggers.length} 衝擊源 + ${activeMultiSimulation.blocked_edges.length} 切邊`
                          : activeMultiSimulation.scenario_type === 'EDGE_BLOCK'
                          ? `切斷 ${activeMultiSimulation.blocked_edges.length} 條出口邊`
                          : `${activeMultiSimulation.triggers.length} 個衝擊源`}
                      </span>
                    </div>
                    <div className="bg-slate-950/80 border border-slate-800 p-2.5 rounded-lg text-center">
                      <span className="text-[10px] text-slate-400 block">買方供給 VAaR</span>
                      <span
                        data-testid="multi-buyer-vaar"
                        className="text-base font-bold font-mono text-amber-400"
                      >
                        ${activeMultiSimulation.total_value_added_loss_bil.toFixed(2)} B
                      </span>
                      <span className="text-[9px] font-mono text-slate-400 block">
                        外溢 ${activeMultiSimulation.spillover_value_added_loss_bil.toFixed(2)}B · 自有 $
                        {activeMultiSimulation.own_value_added_loss_bil.toFixed(2)}B
                      </span>
                    </div>
                    <div className="bg-slate-950/80 border border-slate-800 p-2.5 rounded-lg text-center">
                      <span className="text-[10px] text-slate-400 block">買方 OPaR / RevRisk</span>
                      <span className="text-base font-bold font-mono text-rose-300">
                        ${activeMultiSimulation.total_operating_profit_loss_bil.toFixed(2)} B
                      </span>
                      <span className="text-[9px] font-mono text-sky-300 block">
                        RevRisk ${activeMultiSimulation.total_revenue_at_risk_bil.toFixed(2)}B
                      </span>
                    </div>
                    <div className="bg-slate-950/80 border border-purple-800/70 p-2.5 rounded-lg text-center">
                      <span className="text-[10px] text-purple-300 block">出口商直接營收損失</span>
                      <span
                        data-testid="multi-exporter-rev-foregone"
                        className="text-base font-bold font-mono text-purple-300"
                      >
                        ${activeMultiSimulation.total_exporter_revenue_foregone_bil.toFixed(2)} B
                      </span>
                      <span className="text-[9px] font-mono text-slate-400 block">
                        VA ${activeMultiSimulation.total_exporter_va_foregone_bil.toFixed(2)}B · OP $
                        {activeMultiSimulation.total_exporter_op_foregone_bil.toFixed(2)}B
                      </span>
                    </div>
                  </div>

                  {/* Exporter Foregone Revenue & Profit Table (when edges are blocked) */}
                  {activeMultiSimulation.exporter_losses.length > 0 && (
                    <div
                      data-testid="exporter-losses-table"
                      className="rounded-xl border border-purple-800/70 bg-purple-950/20 overflow-hidden"
                    >
                      <div className="px-3 py-2 bg-purple-950/50 border-b border-purple-800/60 flex items-center justify-between text-xs">
                        <span className="font-bold text-purple-200 flex items-center gap-1.5">
                          <Scissors className="w-3.5 h-3.5 text-purple-400" />
                          受管制出口商直接營收與利潤損失明細 ({activeMultiSimulation.exporter_losses.length}{' '}
                          家｜非受限客戶維持 0% 受損)
                        </span>
                        <span className="text-[10px] font-mono text-purple-300">
                          {activeMultiSimulation.duration_days}d ·{' '}
                          {activeMultiSimulation.margin_basis === 'through_the_cycle' ? 'TTC' : 'TTM'}
                        </span>
                      </div>
                      <div className="max-h-48 overflow-y-auto">
                        <table className="w-full text-[11px] font-mono">
                          <thead>
                            <tr className="bg-slate-950/80 text-slate-400 border-b border-slate-800">
                              <th className="py-1.5 px-2.5 text-left font-sans">出口企業</th>
                              <th className="py-1.5 px-2 text-center font-sans">國別</th>
                              <th className="py-1.5 px-2 text-left font-sans">切斷對象</th>
                              <th className="py-1.5 px-2 text-right">受限佔比</th>
                              <th className="py-1.5 px-2 text-right">營收損失</th>
                              <th className="py-1.5 px-2 text-right">VAaR</th>
                              <th className="py-1.5 px-2.5 text-right">OPaR</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-800/60">
                            {activeMultiSimulation.exporter_losses.map((exp) => {
                              const en = formatNodeNames(exp);
                              return (
                                <tr
                                  key={exp.node_id}
                                  onClick={() => {
                                    onFocusNode?.(exp.node_id);
                                    onClose();
                                  }}
                                  className="hover:bg-purple-900/30 cursor-pointer transition-colors"
                                >
                                  <td className="py-1.5 px-2.5 font-sans font-semibold text-slate-200">
                                    {en.zhName}{' '}
                                    {en.enShort && (
                                      <span className="text-[10px] font-mono text-sky-400">
                                        ({en.enShort})
                                      </span>
                                    )}
                                  </td>
                                  <td className="py-1.5 px-2 text-center">
                                    <span className="px-1.5 py-0.5 rounded bg-slate-800 text-purple-300 text-[10px]">
                                      {exp.headquarters_country}
                                    </span>
                                  </td>
                                  <td className="py-1.5 px-2 font-sans text-[10px] text-slate-400">
                                    {exp.blocked_targets
                                      .map((t) => t.target_short_en || t.target_name_zh)
                                      .join(', ')}
                                  </td>
                                  <td className="py-1.5 px-2 text-right text-purple-300">
                                    {exp.total_blocked_share_pct.toFixed(1)}%
                                  </td>
                                  <td className="py-1.5 px-2 text-right text-rose-300 font-bold">
                                    ${exp.revenue_foregone_bil.toFixed(3)}B
                                  </td>
                                  <td className="py-1.5 px-2 text-right text-amber-300">
                                    ${exp.value_added_foregone_bil.toFixed(3)}B
                                  </td>
                                  <td className="py-1.5 px-2.5 text-right text-slate-300">
                                    ${exp.operating_profit_foregone_bil.toFixed(3)}B
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}

                  {/* Applied Regulatory Citations */}
                  {activeMultiSimulation.applied_restrictions.length > 0 && (
                    <div
                      data-testid="applied-restrictions-list"
                      className="rounded-xl border border-amber-800/60 bg-amber-950/15 p-3 space-y-2"
                    >
                      <div className="text-xs font-bold text-amber-300 flex items-center gap-1.5">
                        <ShieldAlert className="w-3.5 h-3.5" />
                        觸發之真實出口管制法規引用 ({activeMultiSimulation.applied_restrictions.length}{' '}
                        筆)
                      </div>
                      <div className="space-y-1.5 max-h-36 overflow-y-auto pr-1">
                        {activeMultiSimulation.applied_restrictions.map((r) => (
                          <div
                            key={r.restriction_id}
                            className="p-2 rounded-lg bg-slate-950/75 border border-slate-800 text-[10px] space-y-0.5"
                          >
                            <div className="flex items-center justify-between gap-2 flex-wrap">
                              <div className="flex items-center gap-1.5 font-semibold text-slate-200">
                                <span className="px-1.5 py-0.2 rounded bg-amber-950 text-amber-300 border border-amber-700 font-mono">
                                  {r.regulating_country} → {r.target_country}
                                </span>
                                <span>{r.rule_name}</span>
                              </div>
                              <span className="font-mono text-slate-400">
                                {r.node_short_en || r.node_id.replace(/^COMP_/, '')} · 生效{' '}
                                {r.effective_date}
                              </span>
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

                  {/* Affected Buyer Supply Disruption List */}
                  <div>
                    <h3 className="text-xs font-semibold text-slate-300 mb-2 flex items-center gap-1.5">
                      <TrendingDown className="w-4 h-4 text-rose-400" />
                      受斷鏈 / 斷料影響企業明細 ({activeMultiSimulation.affected_nodes.length}{' '}
                      家 · 點擊聚焦畫布)
                    </h3>
                    <div className="space-y-1.5 max-h-56 overflow-y-auto pr-1">
                      {activeMultiSimulation.affected_nodes.map((node) => {
                        const nNames = formatNodeNames(node);
                        const isInternal = node.entity_scope === 'INTERNAL_DIVISION';
                        const pathChain =
                          node.path && node.path.length > 1 ? formatPathChain(node.path) : null;
                        return (
                          <div
                            key={node.node_id}
                            role="button"
                            tabIndex={0}
                            onClick={() => {
                              onFocusNode?.(node.node_id);
                              onClose();
                            }}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' || e.key === ' ') {
                                e.preventDefault();
                                onFocusNode?.(node.node_id);
                                onClose();
                              }
                            }}
                            className="p-2 bg-slate-950/60 hover:bg-slate-800/80 border border-slate-800 hover:border-purple-500/70 rounded-lg flex items-center justify-between text-xs gap-2 cursor-pointer transition-all group"
                          >
                            <div className="flex items-start gap-2 min-w-0">
                              <span
                                className={`font-mono text-[10px] px-1.5 py-0.5 rounded font-bold shrink-0 mt-0.5 ${
                                  node.is_trigger
                                    ? 'bg-rose-950 text-rose-300 border border-rose-800'
                                    : node.is_blocked_buyer
                                    ? 'bg-purple-950 text-purple-300 border border-purple-700'
                                    : 'bg-slate-800 text-slate-400'
                                }`}
                              >
                                {node.is_trigger
                                  ? '衝擊源'
                                  : node.is_blocked_buyer
                                  ? '遭切斷買方'
                                  : `Tier ${node.depth}`}
                              </span>
                              <div className="min-w-0">
                                <div className="font-semibold text-slate-200 group-hover:text-sky-300 flex items-center gap-1.5 flex-wrap">
                                  <span>{nNames.zhName}</span>
                                  {nNames.enShort && (
                                    <span className="text-[11px] text-sky-400 font-mono">
                                      ({nNames.enShort})
                                    </span>
                                  )}
                                  {node.headquarters_country && (
                                    <span className="text-[9px] font-mono px-1 rounded bg-slate-800 text-slate-400">
                                      {node.headquarters_country}
                                    </span>
                                  )}
                                  <Crosshair className="w-3 h-3 text-slate-600 group-hover:text-sky-400" />
                                </div>
                                {pathChain && (
                                  <div className="text-[10px] font-mono text-indigo-300/90 truncate">
                                    主鏈路: {pathChain}
                                  </div>
                                )}
                              </div>
                            </div>
                            <div className="flex items-center gap-3 font-mono shrink-0">
                              <span className="text-rose-400 font-bold">-{node.severity_pct}%</span>
                              {isInternal ? (
                                <span className="text-sky-400 text-[10px]">$0 (內部隔離)</span>
                              ) : (
                                <div className="text-right leading-tight">
                                  <div className="text-amber-400 text-[11px]">
                                    VA ${(node.value_added_loss_bil ?? 0).toFixed(2)}B
                                  </div>
                                  <div className="text-slate-400 text-[9px]">
                                    OP ${(node.operating_profit_loss_bil ?? 0).toFixed(2)}B
                                  </div>
                                </div>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </div>
              ) : (
                <div className="text-center py-6 text-slate-500 text-xs">
                  點選上方任一地緣政治預設劇本，或自訂多點衝擊源 / 雙邊切斷出口邊後執行模擬。
                </div>
              )}
            </div>
          )}

          {/* ================================================================ */}
          {/* TAB 3: BACKWARD LEONTIEF DEMAND PULL & BULLWHIP (SIDE-BY-SIDE)   */}
          {/* ================================================================ */}
          {activeTab === 'demand' && (
            <div className="p-4 space-y-4">
              {/* 2 One-Click Demand Presets */}
              <div className="space-y-2">
                <div className="text-xs font-semibold text-indigo-300 flex items-center gap-1.5">
                  <ArrowDownLeft className="w-3.5 h-3.5" />
                  一鍵執行反向需求砍單劇本 (2 大終端收縮場景 · 線性 vs 長鞭並列呈現)
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {(presets?.demand || []).map((preset) => {
                    const isSelectedPreset =
                      activeDemandSimulation?.scenario_label === preset.preset_id;
                    return (
                      <button
                        key={preset.preset_id}
                        type="button"
                        disabled={loading}
                        data-testid={`preset-btn-${preset.preset_id}`}
                        onClick={() => void handleApplyDemandPreset(preset)}
                        className={`p-2.5 rounded-lg border text-left transition-all disabled:opacity-50 ${
                          isSelectedPreset
                            ? 'bg-indigo-950/75 border-indigo-400 shadow-md shadow-indigo-950/60'
                            : 'bg-slate-950/75 border-slate-800 hover:border-indigo-500/80 hover:bg-slate-900'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-1.5 mb-1">
                          <span className="text-xs font-bold text-slate-100 truncate">
                            {preset.title_zh}
                          </span>
                          <span className="text-[9px] font-mono px-1.5 py-0.5 rounded bg-indigo-950 text-indigo-300 border border-indigo-700 shrink-0">
                            {preset.demand_triggers.length} 買方 · -
                            {preset.demand_triggers[0]?.contraction_pct}%
                          </span>
                        </div>
                        <p className="text-[10px] text-slate-400 leading-relaxed line-clamp-2">
                          {preset.description}
                        </p>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Demand Trigger & Bullwhip Parameter Controls */}
              <div className="p-3.5 rounded-xl bg-slate-950/70 border border-slate-800 space-y-3">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                  {/* Multi-buyer selector */}
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between text-[11px] font-semibold text-slate-300">
                      <span>1. 終端砍單買方 ({demandTriggers.length} 家)</span>
                      {demandTriggers.length > 0 && (
                        <button
                          type="button"
                          onClick={() => {
                            setDemandTriggers([]);
                            setDemandScenarioLabel(null);
                          }}
                          className="text-[10px] text-slate-400 hover:text-indigo-300 underline"
                        >
                          清空買方
                        </button>
                      )}
                    </div>
                    <div className="flex items-center gap-1.5">
                      <select
                        data-testid="demand-add-buyer-select"
                        value={demandPickerNodeId}
                        onChange={(e) => setDemandPickerNodeId(e.target.value)}
                        className="flex-1 min-w-0 bg-slate-900 border border-slate-700 rounded-md px-2 py-1.5 text-[11px] text-slate-100 focus:outline-none focus:border-indigo-500"
                      >
                        {demandGroupedNodes.map((g) => (
                          <optgroup key={g.layerId} label={g.label}>
                            {g.nodes.map((n) => (
                              <option key={n.id} value={n.id}>
                                {shortLabelFor(n.id)}
                              </option>
                            ))}
                          </optgroup>
                        ))}
                      </select>
                      <button
                        type="button"
                        data-testid="demand-add-buyer-btn"
                        onClick={handleAddDemandBuyer}
                        className="px-2.5 py-1.5 rounded-md bg-slate-800 hover:bg-indigo-700 text-slate-200 border border-slate-700 text-[11px] font-semibold flex items-center gap-0.5 shrink-0"
                      >
                        <Plus className="w-3 h-3" />
                        加入買方
                      </button>
                    </div>
                    {demandTriggers.length > 0 && (
                      <div className="flex flex-wrap gap-1 max-h-16 overflow-y-auto pt-0.5">
                        {demandTriggers.map((t) => (
                          <span
                            key={t.node_id}
                            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-indigo-950/80 border border-indigo-700/80 text-[10px] text-indigo-200 font-mono"
                          >
                            <span className="font-sans">{shortLabelFor(t.node_id)}</span>
                            <strong className="text-sky-300">-{t.contraction_pct}%</strong>
                            <button
                              type="button"
                              aria-label={`移除買方 ${t.node_id}`}
                              onClick={() => {
                                setDemandScenarioLabel(null);
                                setDemandTriggers((prev) =>
                                  prev.filter((x) => x.node_id !== t.node_id)
                                );
                              }}
                              className="text-indigo-400 hover:text-white"
                            >
                              <X className="w-2.5 h-2.5" />
                            </button>
                          </span>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Global Contraction + Duration / Margin */}
                  <div className="space-y-2.5">
                    <div>
                      <div className="flex items-center justify-between mb-0.5">
                        <label
                          htmlFor="demand-contraction-range"
                          className="text-[11px] font-semibold text-slate-300"
                        >
                          2. 需求 / CapEx 下修幅度
                        </label>
                        <span className="text-xs font-mono font-bold text-indigo-300 bg-indigo-950/70 px-2 py-0.5 rounded border border-indigo-700/70">
                          -{demandGlobalPct}%
                        </span>
                      </div>
                      <input
                        id="demand-contraction-range"
                        data-testid="demand-contraction-range"
                        type="range"
                        min={5}
                        max={80}
                        step={5}
                        value={demandGlobalPct}
                        onChange={(e) => handleGlobalContractionChange(Number(e.target.value))}
                        className="w-full h-1.5 bg-slate-700 rounded-lg appearance-none cursor-pointer accent-indigo-500"
                      />
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <span className="text-[10px] text-slate-400 block mb-1">持續天數</span>
                        <div className="grid grid-cols-3 gap-1">
                          {DURATION_PRESETS.map((p) => (
                            <button
                              key={p.days}
                              type="button"
                              onClick={() => setDemandDuration(p.days)}
                              className={`py-1 rounded border text-[10px] font-mono font-bold ${
                                demandDuration === p.days
                                  ? 'bg-sky-950/80 border-sky-500 text-sky-200'
                                  : 'bg-slate-900 border-slate-800 text-slate-400'
                              }`}
                            >
                              {p.days}d
                            </button>
                          ))}
                        </div>
                      </div>
                      <div>
                        <span className="text-[10px] text-slate-400 block mb-1">利潤率口徑</span>
                        <div className="grid grid-cols-2 gap-1">
                          <button
                            type="button"
                            onClick={() => setDemandMarginBasis('ttm')}
                            className={`py-1 rounded border text-[10px] font-bold ${
                              demandMarginBasis === 'ttm'
                                ? 'bg-emerald-950/80 border-emerald-500 text-emerald-200'
                                : 'bg-slate-900 border-slate-800 text-slate-400'
                            }`}
                          >
                            TTM
                          </button>
                          <button
                            type="button"
                            onClick={() => setDemandMarginBasis('through_the_cycle')}
                            className={`py-1 rounded border text-[10px] font-bold ${
                              demandMarginBasis === 'through_the_cycle'
                                ? 'bg-amber-950/80 border-amber-500 text-amber-200'
                                : 'bg-slate-900 border-slate-800 text-slate-400'
                            }`}
                          >
                            TTC
                          </button>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>

                {/* Transparent Econometric Bullwhip Parameters */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-slate-800/80">
                  <div>
                    <div className="flex items-center justify-between text-[10px] mb-0.5">
                      <span className="text-slate-300 font-semibold flex items-center gap-1">
                        <Sliders className="w-3 h-3 text-violet-400" />
                        去庫存長鞭係數 λ (Lee et al. 1997)
                      </span>
                      <span className="font-mono font-bold text-violet-300">
                        λ = {bullwhipLambda.toFixed(2)} (0.00–0.50)
                      </span>
                    </div>
                    <input
                      data-testid="demand-lambda-range"
                      type="range"
                      min={0}
                      max={0.5}
                      step={0.05}
                      value={bullwhipLambda}
                      onChange={(e) => setBullwhipLambda(Number(e.target.value))}
                      className="w-full h-1.5 bg-slate-700 rounded-lg appearance-none cursor-pointer accent-violet-500"
                    />
                  </div>
                  <div>
                    <div className="flex items-center justify-between text-[10px] mb-0.5">
                      <span className="text-slate-300 font-semibold flex items-center gap-1">
                        <Scale className="w-3 h-3 text-sky-400" />
                        CapEx 設備加速因子 (含 25% 維運下限)
                      </span>
                      <span className="font-mono font-bold text-sky-300">
                        {capexAccelerator.toFixed(2)}× (1.00–1.80×)
                      </span>
                    </div>
                    <input
                      data-testid="demand-capex-range"
                      type="range"
                      min={1}
                      max={1.8}
                      step={0.05}
                      value={capexAccelerator}
                      onChange={(e) => setCapexAccelerator(Number(e.target.value))}
                      className="w-full h-1.5 bg-slate-700 rounded-lg appearance-none cursor-pointer accent-sky-500"
                    />
                  </div>
                </div>

                <div className="flex items-center justify-between gap-2 pt-1">
                  <div className="flex items-center gap-1 text-[10px] text-slate-400">
                    <span>逆向深度:</span>
                    {DEPTH_OPTIONS.map((d) => (
                      <button
                        key={d}
                        type="button"
                        onClick={() => setDemandMaxDepth(d)}
                        className={`px-1.5 py-0.5 rounded border font-mono ${
                          demandMaxDepth === d
                            ? 'bg-indigo-600 border-indigo-400 text-white'
                            : 'bg-slate-900 border-slate-800 text-slate-400'
                        }`}
                      >
                        T{d}
                      </button>
                    ))}
                  </div>
                  <button
                    type="button"
                    data-testid="demand-run-btn"
                    disabled={loading}
                    onClick={() => void executeDemandShock()}
                    className="flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-semibold text-xs shadow-md shadow-indigo-950/40 disabled:opacity-50"
                  >
                    <ArrowDownLeft className="w-3.5 h-3.5" />
                    {loading ? '逆向計算中...' : '啟動反向需求與長鞭並列模擬'}
                  </button>
                </div>
              </div>

              {/* Tab 3 Side-by-Side Results */}
              {isStaleDemandSimulation && (
                <div
                  data-testid="demand-stale-banner"
                  className="p-2.5 rounded-lg bg-amber-950/60 border border-amber-600/80 text-xs text-amber-200 flex items-center justify-between gap-3 flex-wrap"
                >
                  <div className="flex items-start gap-2 min-w-0">
                    <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                    <span>
                      反向需求或長鞭參數已調整（{demandTriggers.length} 買方 · λ={bullwhipLambda.toFixed(2)} · CapEx{' '}
                      {capexAccelerator.toFixed(2)}× · {demandDuration}d ·{' '}
                      {demandMarginBasis === 'through_the_cycle' ? 'TTC' : 'TTM'}
                      ），下方仍顯示前次計算結果，請重新執行以更新並列數據。
                    </span>
                  </div>
                  <button
                    type="button"
                    disabled={loading}
                    onClick={() => void executeDemandShock()}
                    className="px-2.5 py-1 rounded-md bg-amber-600 hover:bg-amber-500 text-white font-semibold text-[11px] shrink-0 transition-colors disabled:opacity-50"
                  >
                    立即重算
                  </button>
                </div>
              )}

              {activeDemandSimulation ? (
                <div
                  className={
                    isStaleDemandSimulation
                      ? 'opacity-55 transition-opacity space-y-3.5'
                      : 'space-y-3.5'
                  }
                >
                  {/* Action Toolbar: Pin A / Pin B / Linear vs Bullwhip / Share / Export */}
                  <div className="flex items-center justify-between gap-2 flex-wrap p-2 rounded-lg bg-slate-950/75 border border-slate-800">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <button
                        type="button"
                        data-testid="pin-scenario-a-btn"
                        onClick={() =>
                          onPinScenarioA?.(pinFromDemandSimulation(activeDemandSimulation, 'bullwhip'))
                        }
                        className={`flex items-center gap-1 px-2 py-1 rounded text-[11px] font-semibold border transition-colors ${
                          scenarioA?.rawDemand === activeDemandSimulation &&
                          scenarioA?.demand_track === 'bullwhip'
                            ? 'bg-sky-900/80 border-sky-400 text-sky-100'
                            : 'bg-slate-900 hover:bg-sky-950/70 border-slate-700 text-sky-300'
                        }`}
                      >
                        {scenarioA?.rawDemand === activeDemandSimulation &&
                        scenarioA?.demand_track === 'bullwhip' ? (
                          <Check className="w-3 h-3" />
                        ) : (
                          <GitCompare className="w-3 h-3" />
                        )}
                        設為情境 A
                      </button>
                      <button
                        type="button"
                        data-testid="pin-scenario-b-btn"
                        onClick={() =>
                          onPinScenarioB?.(pinFromDemandSimulation(activeDemandSimulation, 'bullwhip'))
                        }
                        className={`flex items-center gap-1 px-2 py-1 rounded text-[11px] font-semibold border transition-colors ${
                          scenarioB?.rawDemand === activeDemandSimulation &&
                          scenarioB?.demand_track === 'bullwhip'
                            ? 'bg-violet-900/80 border-violet-400 text-violet-100'
                            : 'bg-slate-900 hover:bg-violet-950/70 border-slate-700 text-violet-300'
                        }`}
                      >
                        {scenarioB?.rawDemand === activeDemandSimulation &&
                        scenarioB?.demand_track === 'bullwhip' ? (
                          <Check className="w-3 h-3" />
                        ) : (
                          <GitCompare className="w-3 h-3" />
                        )}
                        設為情境 B
                      </button>
                      <button
                        type="button"
                        data-testid="pin-demand-linear-vs-bullwhip"
                        onClick={() => {
                          onPinScenarioA?.(pinFromDemandSimulation(activeDemandSimulation, 'linear'));
                          onPinScenarioB?.(pinFromDemandSimulation(activeDemandSimulation, 'bullwhip'));
                          setActiveTab('compare');
                        }}
                        className="px-2 py-1 rounded text-[11px] font-semibold bg-indigo-950/80 hover:bg-indigo-900 border border-indigo-700 text-indigo-200"
                      >
                        線性 A vs 長鞭 B
                      </button>
                      {scenarioA && scenarioB && (
                        <button
                          type="button"
                          onClick={() => setActiveTab('compare')}
                          className="px-2 py-1 rounded text-[11px] font-semibold bg-emerald-950/80 hover:bg-emerald-900 border border-emerald-700 text-emerald-200"
                        >
                          檢視 A/B 差異 →
                        </button>
                      )}
                    </div>
                    <div className="flex items-center gap-1.5">
                      {activeDemandSimulation.scenario_label &&
                        BUILT_IN_DEMAND_PRESET_IDS.has(activeDemandSimulation.scenario_label) && (
                          <button
                            type="button"
                            data-testid="copy-share-link-btn"
                            onClick={() =>
                              void handleCopyShareUrl('demand', {
                                mode: 'preset',
                                preset: activeDemandSimulation.scenario_label || undefined,
                                days: activeDemandSimulation.duration_days,
                                depth: activeDemandSimulation.max_depth,
                                basis: activeDemandSimulation.margin_basis,
                                lambda: activeDemandSimulation.bullwhip_lambda,
                                capex: activeDemandSimulation.capex_accelerator,
                              })
                            }
                            className="flex items-center gap-1 px-2 py-1 rounded bg-slate-900 hover:bg-slate-800 border border-slate-700 text-[11px] text-slate-200"
                          >
                            {copiedShareKey === 'demand' ? (
                              <>
                                <Check className="w-3 h-3 text-emerald-400" />
                                <span className="text-emerald-300">已複製</span>
                              </>
                            ) : (
                              <>
                                <Share2 className="w-3 h-3 text-sky-400" />
                                複製分享連結
                              </>
                            )}
                          </button>
                        )}
                      <button
                        type="button"
                        data-testid="export-csv-btn"
                        onClick={() =>
                          triggerFileDownload(
                            `demand-shock-${activeDemandSimulation.scenario_label || 'custom'}-${activeDemandSimulation.duration_days}d.csv`,
                            buildDemandShockCsv(activeDemandSimulation),
                            'text/csv;charset=utf-8'
                          )
                        }
                        className="flex items-center gap-1 px-2 py-1 rounded bg-slate-900 hover:bg-slate-800 border border-slate-700 text-[11px] text-slate-200"
                      >
                        <Download className="w-3 h-3 text-emerald-400" />
                        CSV
                      </button>
                      <button
                        type="button"
                        data-testid="export-json-btn"
                        onClick={() =>
                          triggerFileDownload(
                            `demand-shock-${activeDemandSimulation.scenario_label || 'custom'}-${activeDemandSimulation.duration_days}d.json`,
                            buildReportJson(
                              'DEMAND_PULL',
                              {
                                scenario_label: activeDemandSimulation.scenario_label,
                                duration_days: activeDemandSimulation.duration_days,
                                max_depth: activeDemandSimulation.max_depth,
                                margin_basis: activeDemandSimulation.margin_basis,
                                bullwhip_lambda: activeDemandSimulation.bullwhip_lambda,
                                capex_accelerator: activeDemandSimulation.capex_accelerator,
                              },
                              activeDemandSimulation
                            ),
                            'application/json;charset=utf-8'
                          )
                        }
                        className="flex items-center gap-1 px-2 py-1 rounded bg-slate-900 hover:bg-slate-800 border border-slate-700 text-[11px] text-slate-200"
                      >
                        <FileJson className="w-3 h-3 text-sky-400" />
                        JSON
                      </button>
                    </div>
                  </div>

                  {/* Capacity-Reallocation Externality Warning Banner */}
                  <div
                    data-testid="demand-externality-banner"
                    className="p-2.5 rounded-lg bg-amber-950/35 border border-amber-700/70 text-[11px] text-amber-200 flex items-start gap-2 leading-relaxed"
                  >
                    <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                    <span>{activeDemandSimulation.externality_disclaimer}</span>
                  </div>

                  {/* Side-by-Side KPI Cards: Pure Linear Pull (Left) vs Bullwhip Pull (Right) */}
                  <div
                    data-testid="demand-side-by-side-kpis"
                    className="grid grid-cols-1 md:grid-cols-2 gap-3"
                  >
                    {/* Left: Pure Linear Leontief Demand Pull */}
                    <div
                      data-testid="demand-linear-kpi"
                      className="p-3 rounded-xl bg-sky-950/25 border border-sky-700/70 space-y-2"
                    >
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-bold text-sky-300">
                          純線性 Leontief 需求拉動 (Linear Pull)
                        </span>
                        <span className="text-[9px] font-mono px-1.5 py-0.5 rounded bg-sky-950 text-sky-300 border border-sky-700">
                          守恆基準 · 1.00×
                        </span>
                      </div>
                      <div className="grid grid-cols-3 gap-2 text-center font-mono">
                        <div className="bg-slate-950/80 border border-slate-800 p-2 rounded-lg">
                          <span className="text-[9px] text-slate-400 font-sans block">線性營收損失</span>
                          <span className="text-sm font-bold text-sky-300">
                            ${activeDemandSimulation.total_linear_revenue_loss_bil.toFixed(2)}B
                          </span>
                        </div>
                        <div className="bg-slate-950/80 border border-slate-800 p-2 rounded-lg">
                          <span className="text-[9px] text-slate-400 font-sans block">線性 VAaR</span>
                          <span className="text-sm font-bold text-amber-300">
                            ${activeDemandSimulation.total_linear_va_loss_bil.toFixed(2)}B
                          </span>
                        </div>
                        <div className="bg-slate-950/80 border border-slate-800 p-2 rounded-lg">
                          <span className="text-[9px] text-slate-400 font-sans block">線性 OPaR</span>
                          <span className="text-sm font-bold text-slate-200">
                            ${activeDemandSimulation.total_linear_op_loss_bil.toFixed(2)}B
                          </span>
                        </div>
                      </div>
                    </div>

                    {/* Right: Bullwhip De-stocking & CapEx Accelerator */}
                    <div
                      data-testid="demand-bullwhip-kpi"
                      className="p-3 rounded-xl bg-violet-950/30 border border-violet-600/80 space-y-2"
                    >
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-bold text-violet-300">
                          長鞭去庫存 + CapEx 加速 (Bullwhip Pull)
                        </span>
                        <span className="text-[9px] font-mono px-1.5 py-0.5 rounded bg-violet-950 text-violet-200 border border-violet-600 font-bold">
                          均放大 {activeDemandSimulation.avg_bullwhip_amplification.toFixed(2)}×
                        </span>
                      </div>
                      <div className="grid grid-cols-3 gap-2 text-center font-mono">
                        <div className="bg-slate-950/80 border border-slate-800 p-2 rounded-lg">
                          <span className="text-[9px] text-slate-400 font-sans block">長鞭營收損失</span>
                          <span className="text-sm font-bold text-violet-300">
                            ${activeDemandSimulation.total_bullwhip_revenue_loss_bil.toFixed(2)}B
                          </span>
                        </div>
                        <div className="bg-slate-950/80 border border-slate-800 p-2 rounded-lg">
                          <span className="text-[9px] text-slate-400 font-sans block">長鞭 VAaR</span>
                          <span className="text-sm font-bold text-amber-400">
                            ${activeDemandSimulation.total_bullwhip_va_loss_bil.toFixed(2)}B
                          </span>
                        </div>
                        <div className="bg-slate-950/80 border border-slate-800 p-2 rounded-lg">
                          <span className="text-[9px] text-slate-400 font-sans block">長鞭 OPaR</span>
                          <span className="text-sm font-bold text-rose-300">
                            ${activeDemandSimulation.total_bullwhip_op_loss_bil.toFixed(2)}B
                          </span>
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* Side-by-Side Layer Summary */}
                  {activeDemandSimulation.layer_summary.length > 0 && (
                    <div data-testid="demand-layer-summary" className="space-y-1.5">
                      <div className="text-[11px] font-semibold text-slate-300 flex items-center justify-between">
                        <span className="flex items-center gap-1.5">
                          <Layers className="w-3.5 h-3.5 text-indigo-400" />
                          各層級逆向需求承壓對照 (線性 VAaR vs 長鞭 VAaR)
                        </span>
                        <span className="text-[10px] font-mono text-slate-400">
                          波及上游 {activeDemandSimulation.upstream_affected_count} 家 · λ=
                          {activeDemandSimulation.bullwhip_lambda} · CapEx{' '}
                          {activeDemandSimulation.capex_accelerator}×
                        </span>
                      </div>
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                        {activeDemandSimulation.layer_summary.map((ls) => (
                          <div
                            key={ls.layer_id}
                            className="p-2 rounded-lg bg-slate-950/75 border border-slate-800 text-[10px] font-mono space-y-0.5"
                          >
                            <div className="flex items-center justify-between">
                              <span className="font-sans font-bold text-slate-200">
                                {LAYER_SHORT_NAMES[ls.layer_id] || `L${ls.layer_id}`}
                              </span>
                              <span className="text-slate-400">{ls.count} 家</span>
                            </div>
                            <div className="flex items-center justify-between text-[9px]">
                              <span className="text-sky-300">線 ${ls.linear_va_loss_bil.toFixed(2)}B</span>
                              <span className="text-violet-300 font-bold">
                                鞭 ${ls.bullwhip_va_loss_bil.toFixed(2)}B
                              </span>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Per-Node Side-by-Side Linear vs Bullwhip Table */}
                  <div
                    data-testid="demand-comparison-table"
                    className="rounded-xl border border-indigo-800/70 bg-slate-950/70 overflow-hidden"
                  >
                    <div className="px-3 py-2 bg-indigo-950/45 border-b border-indigo-800/60 flex items-center justify-between text-xs">
                      <span className="font-bold text-indigo-200">
                        上游承壓企業並列對照表（線性跌幅 vs 長鞭跌幅 · 點擊聚焦畫布）
                      </span>
                      <span className="text-[10px] font-mono text-slate-400">
                        共 {activeDemandSimulation.affected_nodes.length} 家
                      </span>
                    </div>
                    <div className="max-h-64 overflow-y-auto">
                      <table className="w-full text-[11px] font-mono">
                        <thead className="sticky top-0 bg-slate-950 z-10">
                          <tr className="text-slate-400 border-b border-slate-800">
                            <th className="py-1.5 px-2.5 text-left font-sans">企業 / 階數</th>
                            <th className="py-1.5 px-2 text-right text-sky-300">線性跌幅</th>
                            <th className="py-1.5 px-2 text-right text-violet-300">長鞭跌幅</th>
                            <th className="py-1.5 px-2 text-right">放大倍率</th>
                            <th className="py-1.5 px-2 text-right text-sky-300">線性 VAaR</th>
                            <th className="py-1.5 px-2.5 text-right text-amber-300">長鞭 VAaR</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-800/60">
                          {activeDemandSimulation.affected_nodes.map((node) => {
                            const nNames = formatNodeNames(node);
                            const isInternal = node.entity_scope === 'INTERNAL_DIVISION';
                            return (
                              <tr
                                key={node.node_id}
                                onClick={() => {
                                  onFocusNode?.(node.node_id);
                                  onClose();
                                }}
                                title={node.reallocation_note}
                                className="hover:bg-indigo-950/50 cursor-pointer transition-colors"
                              >
                                <td className="py-1.5 px-2.5 font-sans">
                                  <div className="flex items-center gap-1.5 flex-wrap">
                                    <span
                                      className={`font-mono text-[9px] px-1 py-0.2 rounded font-bold ${
                                        node.is_trigger
                                          ? 'bg-indigo-600 text-white'
                                          : 'bg-slate-800 text-slate-400'
                                      }`}
                                    >
                                      {node.is_trigger ? '砍單源' : `T${node.depth}·L${node.layer_id}`}
                                    </span>
                                    <span className="font-semibold text-slate-200">
                                      {nNames.zhName}
                                    </span>
                                    {nNames.enShort && (
                                      <span className="text-[10px] font-mono text-sky-400">
                                        ({nNames.enShort})
                                      </span>
                                    )}
                                  </div>
                                </td>
                                <td className="py-1.5 px-2 text-right text-sky-300">
                                  -{node.linear_order_drop_pct.toFixed(2)}%
                                </td>
                                <td className="py-1.5 px-2 text-right text-violet-300 font-bold">
                                  -{node.bullwhip_order_drop_pct.toFixed(2)}%
                                </td>
                                <td className="py-1.5 px-2 text-right">
                                  <span
                                    className={`px-1 py-0.2 rounded text-[10px] ${
                                      node.amplification_ratio > 1.25
                                        ? 'bg-violet-950 text-violet-200 border border-violet-700'
                                        : 'text-slate-400'
                                    }`}
                                  >
                                    {node.amplification_ratio.toFixed(2)}×
                                  </span>
                                </td>
                                <td className="py-1.5 px-2 text-right text-sky-300">
                                  {node.is_trigger
                                    ? '—'
                                    : isInternal
                                    ? '$0 (隔離)'
                                    : `$${node.linear_va_loss_bil.toFixed(2)}B`}
                                </td>
                                <td className="py-1.5 px-2.5 text-right text-amber-300 font-bold">
                                  {node.is_trigger
                                    ? '—'
                                    : isInternal
                                    ? '$0 (隔離)'
                                    : `$${node.bullwhip_va_loss_bil.toFixed(2)}B`}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </div>
              ) : (
                <div className="text-center py-6 text-slate-500 text-xs">
                  點選上方任一反向需求預設劇本，或自訂終端買方與長鞭參數後執行模擬，即時並列對照「純線性 Leontief」與「長鞭效應」。
                </div>
              )}
            </div>
          )}

          {/* ================================================================ */}
          {/* TAB 4: SCENARIO A vs. B DIFF VIEW & PERSISTED SIMULATION HISTORY */}
          {/* ================================================================ */}
          {activeTab === 'compare' && (
            <div className="p-4 space-y-4">
              {/* Section 1: Scenario A vs. B Diff Panel */}
              <div
                data-testid="scenario-diff-panel"
                className="rounded-xl border border-emerald-800/60 bg-slate-950/75 p-3.5 space-y-3"
              >
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="text-xs font-bold text-emerald-300 flex items-center gap-1.5">
                    <GitCompare className="w-4 h-4" />
                    情境 A vs. B 量化差異對照 (Delta = B − A)
                  </div>
                  <div className="flex items-center gap-1.5 flex-wrap">
                    {(scenarioA || scenarioB) && (
                      <>
                        <button
                          type="button"
                          data-testid="diff-swap-btn"
                          onClick={onSwapScenarios}
                          className="flex items-center gap-1 px-2 py-1 rounded bg-slate-900 hover:bg-slate-800 border border-slate-700 text-[11px] text-slate-200"
                        >
                          <ArrowLeftRight className="w-3 h-3 text-sky-400" />
                          互換 A ↔ B
                        </button>
                        <button
                          type="button"
                          data-testid="diff-clear-btn"
                          onClick={onClearScenarios}
                          className="flex items-center gap-1 px-2 py-1 rounded bg-slate-900 hover:bg-slate-800 border border-slate-700 text-[11px] text-slate-400 hover:text-rose-300"
                        >
                          <RotateCcw className="w-3 h-3" />
                          清空
                        </button>
                      </>
                    )}
                    {diffResult && (
                      <>
                        <button
                          type="button"
                          data-testid="diff-export-csv"
                          onClick={() =>
                            triggerFileDownload(
                              `scenario-diff-${new Date().toISOString().slice(0, 10)}.csv`,
                              buildScenarioDiffCsv(diffResult),
                              'text/csv;charset=utf-8'
                            )
                          }
                          className="flex items-center gap-1 px-2 py-1 rounded bg-slate-900 hover:bg-slate-800 border border-slate-700 text-[11px] text-slate-200"
                        >
                          <Download className="w-3 h-3 text-emerald-400" />
                          匯出 CSV
                        </button>
                        <button
                          type="button"
                          data-testid="diff-export-json"
                          onClick={() =>
                            triggerFileDownload(
                              `scenario-diff-${new Date().toISOString().slice(0, 10)}.json`,
                              buildReportJson(
                                'SCENARIO_AB_DIFF',
                                {
                                  scenario_a_label: diffResult.scenarioA.label,
                                  scenario_b_label: diffResult.scenarioB.label,
                                },
                                {
                                  scenarioA: {
                                    ...diffResult.scenarioA,
                                    rawSingle: undefined,
                                    rawMulti: undefined,
                                    rawDemand: undefined,
                                  },
                                  scenarioB: {
                                    ...diffResult.scenarioB,
                                    rawSingle: undefined,
                                    rawMulti: undefined,
                                    rawDemand: undefined,
                                  },
                                  deltas: {
                                    delta_va_loss_bil: diffResult.delta_va_loss_bil,
                                    delta_va_loss_pct: diffResult.delta_va_loss_pct,
                                    delta_op_loss_bil: diffResult.delta_op_loss_bil,
                                    delta_rev_risk_bil: diffResult.delta_rev_risk_bil,
                                    delta_affected_count: diffResult.delta_affected_count,
                                  },
                                  rows: diffResult.rows,
                                }
                              ),
                              'application/json;charset=utf-8'
                            )
                          }
                          className="flex items-center gap-1 px-2 py-1 rounded bg-slate-900 hover:bg-slate-800 border border-slate-700 text-[11px] text-slate-200"
                        >
                          <FileJson className="w-3 h-3 text-sky-400" />
                          匯出 JSON
                        </button>
                      </>
                    )}
                  </div>
                </div>

                {/* Slot A & Slot B Summary Cards */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  {[
                    { slot: 'A', data: scenarioA, border: 'border-sky-700/70 bg-sky-950/20', tagCls: 'bg-sky-600 text-white' },
                    { slot: 'B', data: scenarioB, border: 'border-violet-700/70 bg-violet-950/20', tagCls: 'bg-violet-600 text-white' },
                  ].map(({ slot, data, border, tagCls }) => (
                    <div
                      key={slot}
                      data-testid={`scenario-slot-${slot.toLowerCase()}`}
                      className={`p-2.5 rounded-lg border ${border} space-y-1`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5">
                          <span className={`text-[10px] font-mono font-bold px-1.5 py-0.5 rounded ${tagCls}`}>
                            情境 {slot}
                          </span>
                          {data && (() => {
                            const mBadge = scenarioTypeBadge(data.mode);
                            return (
                              <span className={`text-[9px] font-bold px-1.5 py-0.2 rounded border ${mBadge.cls}`}>
                                {mBadge.label}
                              </span>
                            );
                          })()}
                        </div>
                        {data && (
                          <span className="text-[10px] font-mono text-slate-400">
                            {data.duration_days}d ·{' '}
                            {data.margin_basis === 'through_the_cycle' ? 'TTC' : 'TTM'}
                          </span>
                        )}
                      </div>
                      {data ? (
                        <>
                          <div className="text-xs font-bold text-slate-100 truncate" title={data.label}>
                            {data.label}
                          </div>
                          <div className="flex items-center gap-3 text-[10px] font-mono text-slate-300 flex-wrap">
                            <span className="text-amber-300">
                              VA ${data.total_value_added_loss_bil.toFixed(2)}B
                            </span>
                            <span className="text-rose-300">
                              OP ${data.total_operating_profit_loss_bil.toFixed(2)}B
                            </span>
                            <span className="text-sky-300">
                              Rev ${data.total_revenue_at_risk_bil.toFixed(2)}B
                            </span>
                            <span className="text-slate-400">{data.affected_count} 家</span>
                            {data.exporter_va_foregone_bil != null && data.exporter_va_foregone_bil > 0 && (
                              <span className="text-purple-300">
                                出口商損失 ${data.exporter_va_foregone_bil.toFixed(2)}B
                              </span>
                            )}
                          </div>
                        </>
                      ) : (
                        <p className="text-[11px] text-slate-500">
                          尚未釘選情境 {slot}。請於任一模擬頁籤點擊「設為情境 {slot}」，或由下方歷史紀錄載入。
                        </p>
                      )}
                    </div>
                  ))}
                </div>

                {/* Macro Delta KPIs + Per-Node Unified Diff Table */}
                {diffResult ? (
                  <div className="space-y-3">
                    {diffResult.scenarioA.mode !== diffResult.scenarioB.mode && (
                      <div
                        data-testid="diff-cross-mode-notice"
                        className="p-2 rounded-lg bg-amber-950/40 border border-amber-700/70 text-[11px] text-amber-200 flex items-start gap-2"
                      >
                        <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0 mt-0.5" />
                        <span>
                          跨模式對照提醒：情境 A 為「{scenarioTypeBadge(diffResult.scenarioA.mode).label}」，情境 B 為「
                          {scenarioTypeBadge(diffResult.scenarioB.mode).label}
                          」。表中 Δ VAaR / Δ OPaR 統一以美金十億（$B）比較，受損% 分別對應供給中斷率或逆向訂單跌幅；切邊情境另列出口商營收/VA 損失。
                        </span>
                      </div>
                    )}
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 font-mono text-center">
                      <div className="p-2 rounded-lg bg-slate-900 border border-slate-800">
                        <span className="text-[9px] text-slate-400 font-sans block">Δ VAaR (B−A)</span>
                        <span
                          data-testid="diff-delta-vaar"
                          className={`text-sm font-bold ${
                            diffResult.delta_va_loss_bil > 0
                              ? 'text-rose-400'
                              : diffResult.delta_va_loss_bil < 0
                              ? 'text-emerald-400'
                              : 'text-slate-300'
                          }`}
                        >
                          {formatSignedDelta(diffResult.delta_va_loss_bil, 'B')}
                        </span>
                        {diffResult.delta_va_loss_pct !== null && (
                          <span className="text-[9px] text-slate-400 block">
                            ({formatSignedDelta(diffResult.delta_va_loss_pct, '%', 1)})
                          </span>
                        )}
                      </div>
                      <div className="p-2 rounded-lg bg-slate-900 border border-slate-800">
                        <span className="text-[9px] text-slate-400 font-sans block">Δ OPaR (B−A)</span>
                        <span
                          data-testid="diff-delta-opar"
                          className={`text-sm font-bold ${
                            diffResult.delta_op_loss_bil > 0
                              ? 'text-rose-300'
                              : diffResult.delta_op_loss_bil < 0
                              ? 'text-emerald-400'
                              : 'text-slate-300'
                          }`}
                        >
                          {formatSignedDelta(diffResult.delta_op_loss_bil, 'B')}
                        </span>
                      </div>
                      <div className="p-2 rounded-lg bg-slate-900 border border-slate-800">
                        <span className="text-[9px] text-slate-400 font-sans block">Δ 受波及家數</span>
                        <span
                          data-testid="diff-delta-affected"
                          className="text-sm font-bold text-indigo-300"
                        >
                          {diffResult.delta_affected_count > 0 ? '+' : ''}
                          {diffResult.delta_affected_count} 家
                        </span>
                        <span className="text-[9px] text-slate-500 block">
                          重疊 {diffResult.shared_nodes_count} / 聯集 {diffResult.total_union_nodes}
                        </span>
                      </div>
                      <div className="p-2 rounded-lg bg-slate-900 border border-slate-800">
                        <span className="text-[9px] text-slate-400 font-sans block">Δ 營收風險</span>
                        <span
                          data-testid="diff-delta-rev"
                          className="text-sm font-bold text-sky-300"
                        >
                          {formatSignedDelta(diffResult.delta_rev_risk_bil, 'B')}
                        </span>
                      </div>
                    </div>

                    <div
                      data-testid="scenario-diff-table"
                      className="rounded-lg border border-slate-800 overflow-hidden"
                    >
                      <div className="max-h-60 overflow-y-auto">
                        <table className="w-full text-[11px] font-mono">
                          <thead className="sticky top-0 bg-slate-950 z-10">
                            <tr className="text-slate-400 border-b border-slate-800">
                              <th className="py-1.5 px-2.5 text-left font-sans">企業 / 層級</th>
                              <th className="py-1.5 px-2 text-right text-sky-300">A 受損%</th>
                              <th className="py-1.5 px-2 text-right text-violet-300">B 受損%</th>
                              <th className="py-1.5 px-2 text-right">Δ pp</th>
                              <th className="py-1.5 px-2 text-right text-sky-300">A VAaR</th>
                              <th className="py-1.5 px-2 text-right text-violet-300">B VAaR</th>
                              <th className="py-1.5 px-2.5 text-right text-amber-300">Δ VAaR</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-800/60">
                            {diffResult.rows.map((r) => (
                              <tr
                                key={r.node_id}
                                onClick={() => {
                                  onFocusNode?.(r.node_id);
                                  onClose();
                                }}
                                className="hover:bg-slate-800/70 cursor-pointer transition-colors"
                              >
                                <td className="py-1.5 px-2.5 font-sans">
                                  <div className="flex items-center gap-1.5 flex-wrap">
                                    <span className="font-mono text-[9px] px-1 rounded bg-slate-800 text-slate-400">
                                      L{r.layer_id}
                                    </span>
                                    <span className="font-semibold text-slate-200">{r.name_zh}</span>
                                    {r.short_en && (
                                      <span className="text-[10px] font-mono text-sky-400">
                                        ({r.short_en})
                                      </span>
                                    )}
                                    {r.presence !== 'BOTH' && (
                                      <span
                                        className={`text-[9px] font-mono px-1 rounded border ${
                                          r.presence === 'ONLY_A'
                                            ? 'bg-sky-950 text-sky-300 border-sky-800'
                                            : 'bg-violet-950 text-violet-300 border-violet-800'
                                        }`}
                                      >
                                        {r.presence === 'ONLY_A' ? '僅 A' : '僅 B'}
                                      </span>
                                    )}
                                  </div>
                                </td>
                                <td className="py-1.5 px-2 text-right text-sky-300">
                                  {r.severity_a_pct.toFixed(1)}%
                                </td>
                                <td className="py-1.5 px-2 text-right text-violet-300">
                                  {r.severity_b_pct.toFixed(1)}%
                                </td>
                                <td
                                  className={`py-1.5 px-2 text-right font-bold ${
                                    r.delta_severity_pp > 0
                                      ? 'text-rose-400'
                                      : r.delta_severity_pp < 0
                                      ? 'text-emerald-400'
                                      : 'text-slate-500'
                                  }`}
                                >
                                  {formatSignedDelta(r.delta_severity_pp, 'pp', 1)}
                                </td>
                                <td className="py-1.5 px-2 text-right text-slate-300">
                                  ${r.va_loss_a_bil.toFixed(2)}B
                                </td>
                                <td className="py-1.5 px-2 text-right text-slate-300">
                                  ${r.va_loss_b_bil.toFixed(2)}B
                                </td>
                                <td
                                  className={`py-1.5 px-2.5 text-right font-bold ${
                                    r.delta_va_loss_bil > 0
                                      ? 'text-rose-400'
                                      : r.delta_va_loss_bil < 0
                                      ? 'text-emerald-400'
                                      : 'text-slate-500'
                                  }`}
                                >
                                  {formatSignedDelta(r.delta_va_loss_bil, 'B', 2)}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="text-center py-4 text-xs text-slate-500">
                    請同時釘選「情境 A」與「情境 B」，即可即時檢視總體 Δ VAaR / Δ OPaR 與全網逐企業聯集差異表。
                  </div>
                )}
              </div>

              {/* Section 2: Persisted Simulation History Panel */}
              <div
                data-testid="simulation-history-panel"
                className="rounded-xl border border-slate-800 bg-slate-950/75 overflow-hidden"
              >
                <div className="px-3.5 py-2.5 bg-slate-950 border-b border-slate-800 flex items-center justify-between gap-2 flex-wrap">
                  <div className="text-xs font-bold text-slate-100 flex items-center gap-1.5">
                    <History className="w-4 h-4 text-sky-400" />
                    持久化模擬歷史紀錄 (shock_simulation_logs · {historyItems.length} 筆)
                  </div>
                  <div className="flex items-center gap-1 flex-wrap">
                    {(
                      [
                        { id: 'ALL', label: '全部' },
                        { id: 'SINGLE_SUPPLY', label: '單點' },
                        { id: 'MULTI_SUPPLY', label: '多點' },
                        { id: 'EDGE_BLOCK', label: '切邊' },
                        { id: 'DEMAND_PULL', label: '反向需求' },
                      ] as Array<{ id: SimulationMode | 'ALL'; label: string }>
                    ).map((f) => (
                      <button
                        key={f.id}
                        type="button"
                        onClick={() => setHistoryTypeFilter(f.id)}
                        className={`px-2 py-0.5 rounded text-[10px] font-semibold border transition-colors ${
                          historyTypeFilter === f.id
                            ? 'bg-sky-900/80 border-sky-500 text-sky-100'
                            : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        {f.label}
                      </button>
                    ))}
                    <button
                      type="button"
                      data-testid="history-refresh-btn"
                      disabled={historyLoading}
                      onClick={() => setHistoryRefreshNonce((n) => n + 1)}
                      className="p-1 rounded bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-300 disabled:opacity-40"
                      title="重新整理歷史紀錄"
                      aria-label="重新整理歷史紀錄"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${historyLoading ? 'animate-spin' : ''}`} />
                    </button>
                  </div>
                </div>

                {historyError && (
                  <div className="p-2.5 bg-rose-950/50 border-b border-rose-800/70 text-[11px] text-rose-300">
                    {historyError}
                  </div>
                )}

                {historyLoading && historyItems.length === 0 ? (
                  <div className="p-6 text-center text-xs font-mono text-slate-400">
                    載入模擬歷史紀錄中...
                  </div>
                ) : historyItems.length === 0 ? (
                  <div className="p-6 text-center text-xs text-slate-500">
                    尚無符合條件之模擬紀錄。執行任一衝擊模擬後將自動持久化於資料庫。
                  </div>
                ) : (
                  <div className="divide-y divide-slate-800/70 max-h-64 overflow-y-auto">
                    {historyItems.map((item) => {
                      const badge = scenarioTypeBadge(item.scenario_type);
                      const title = formatHistoryTitle(item);
                      const isBusy = historyBusyId === item.simulation_id;
                      return (
                        <div
                          key={item.simulation_id}
                          data-testid={`history-row-${item.simulation_id}`}
                          className="px-3 py-2 hover:bg-slate-900/70 flex items-center justify-between gap-2 flex-wrap text-xs"
                        >
                          <div className="min-w-0 space-y-0.5">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <span className="font-mono text-[10px] text-slate-500">
                                #{item.simulation_id}
                              </span>
                              <span
                                className={`text-[9px] font-bold px-1.5 py-0.2 rounded border ${badge.cls}`}
                              >
                                {badge.label}
                              </span>
                              {item.correlation_mode === 'independent' && (
                                <span className="text-[9px] font-bold px-1.5 py-0.2 rounded border bg-amber-950 text-amber-300 border-amber-700">
                                  獨立多災
                                </span>
                              )}
                              <span className="font-semibold text-slate-200 truncate">{title}</span>
                              <span className="text-[10px] font-mono text-slate-400">
                                -{item.shock_magnitude_pct}% · {item.duration_days}d ·{' '}
                                {item.margin_basis === 'through_the_cycle' ? 'TTC' : 'TTM'}
                              </span>
                            </div>
                            <div className="flex items-center gap-3 text-[10px] font-mono text-slate-400 flex-wrap">
                              <span className="text-amber-300">
                                VA ${item.total_value_added_loss_bil.toFixed(2)}B
                              </span>
                              <span className="text-rose-300">
                                OP ${item.total_operating_profit_loss_bil.toFixed(2)}B
                              </span>
                              <span>{item.affected_count} 家</span>
                              <span className="text-slate-500">{item.executed_at}</span>
                            </div>
                          </div>

                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              data-testid={`history-load-a-${item.simulation_id}`}
                              disabled={isBusy}
                              onClick={() =>
                                void fetchHistoryDetailAndRun(item.simulation_id, 'loadA')
                              }
                              className="px-2 py-1 rounded bg-sky-950/70 hover:bg-sky-700 border border-sky-800 text-sky-200 text-[10px] font-semibold disabled:opacity-40"
                            >
                              載入 A
                            </button>
                            <button
                              type="button"
                              data-testid={`history-load-b-${item.simulation_id}`}
                              disabled={isBusy}
                              onClick={() =>
                                void fetchHistoryDetailAndRun(item.simulation_id, 'loadB')
                              }
                              className="px-2 py-1 rounded bg-violet-950/70 hover:bg-violet-700 border border-violet-800 text-violet-200 text-[10px] font-semibold disabled:opacity-40"
                            >
                              載入 B
                            </button>
                            {item.has_replay_payload && (
                              <button
                                type="button"
                                data-testid={`history-replay-${item.simulation_id}`}
                                disabled={isBusy}
                                onClick={() =>
                                  void fetchHistoryDetailAndRun(item.simulation_id, 'replay')
                                }
                                className="flex items-center gap-0.5 px-2 py-1 rounded bg-emerald-950/70 hover:bg-emerald-700 border border-emerald-800 text-emerald-200 text-[10px] font-semibold disabled:opacity-40"
                                title="重播此筆模擬於全景畫布"
                              >
                                <Play className="w-2.5 h-2.5" />
                                重播
                              </button>
                            )}
                            <button
                              type="button"
                              data-testid={`history-delete-${item.simulation_id}`}
                              disabled={isBusy}
                              onClick={() => void handleDeleteHistory(item.simulation_id)}
                              className="p-1 rounded bg-slate-900 hover:bg-rose-950 border border-slate-800 hover:border-rose-700 text-slate-500 hover:text-rose-300 disabled:opacity-40"
                              aria-label={`刪除模擬紀錄 #${item.simulation_id}`}
                              title="刪除此筆紀錄"
                            >
                              <Trash2 className="w-3 h-3" />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
