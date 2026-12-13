import React, { useState, useEffect, useMemo, useCallback, useRef, Suspense } from 'react';
import { LayerNav } from './components/LayerNav/LayerNav';
import { AtlasGraph, FocusRequest } from './components/GraphView/AtlasGraph';
import { DetailPanel } from './components/DetailPanel/DetailPanel';
import { BeginnerTour } from './components/BeginnerTour/BeginnerTour';
import { CareerBar } from './components/CareerNav/CareerBar';
import { InvestorBar } from './components/InvestorNav/InvestorBar';
import { BEGINNER_STEPS } from './data/beginnerSteps';
import { MajorCategory } from './data/careerData';
import { matchesInvestorFilter } from './data/investorData';
import {
  Layer,
  Subsector,
  AtlasNode,
  AtlasEdge,
  CanvasShockOverlay,
  DemandPreset,
  DemandShockSimulationResponse,
  GeopoliticalPreset,
  LayoutOrder,
  MultiShockSimulationResponse,
  ShockSimulationResponse,
  SimulationHistoryDetail,
  SimulationMode,
  SimulationPresetsPayload,
  ViewMode,
  InvestorFilter,
  MarginBasis,
} from './types/atlas';
import type {
  DemandShockParams,
  MultiShockParams,
  StudioTab,
} from './components/ShockModal/ShockModal';
import type { PinnedScenario } from './utils/scenarioDiff';
import { parseAtlasUrlState } from './utils/urlState';
import {
  buildDemandShockOverlay,
  buildMultiShockOverlay,
  buildSimulationBanner,
  buildSingleShockOverlay,
} from './utils/simulationOverlay';
import {
  Database,
  GitBranch,
  Zap,
  GraduationCap,
  Briefcase,
  TrendingUp,
  Search,
  X,
  Flame,
  AlertTriangle,
  RefreshCw,
  Scissors,
  ArrowDownLeft,
  ScanSearch,
  Radar,
} from 'lucide-react';
import { formatNodeNames } from './utils/formatters';

// 延遲載入重型模擬彈窗、系統性風險排行榜、投組 X 光與估值雷達抽屜，縮減首屏 JS 體積
const ShockModal = React.lazy(() =>
  import('./components/ShockModal/ShockModal').then((m) => ({ default: m.ShockModal }))
);
const SystemicRiskDrawer = React.lazy(() =>
  import('./components/SystemicRiskDrawer/SystemicRiskDrawer').then((m) => ({
    default: m.SystemicRiskDrawer,
  }))
);
const PortfolioXRayDrawer = React.lazy(() =>
  import('./components/PortfolioXRayDrawer/PortfolioXRayDrawer').then((m) => ({
    default: m.PortfolioXRayDrawer,
  }))
);
const ValuationRadarDrawer = React.lazy(() =>
  import('./components/ValuationRadarDrawer/ValuationRadarDrawer').then((m) => ({
    default: m.ValuationRadarDrawer,
  }))
);

const ALL_LAYERS = [1, 2, 3, 4, 5, 6, 7, 8];

export default function App() {
  const [layers, setLayers] = useState<Layer[]>([]);
  const [selectedLayers, setSelectedLayers] = useState<number[]>(ALL_LAYERS);
  const [isLayerNavCollapsed, setIsLayerNavCollapsed] = useState<boolean>(false);
  const [selectedSubsector, setSelectedSubsector] = useState<Subsector | null>(null);
  const [nodes, setNodes] = useState<AtlasNode[]>([]);
  const [edges, setEdges] = useState<AtlasEdge[]>([]);
  const [selectedNode, setSelectedNode] = useState<AtlasNode | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  // React Flow 鏡頭平滑聚焦請求
  const [focusRequest, setFocusRequest] = useState<FocusRequest | null>(null);

  // 視角模式 (Explore / Beginner / Career / Investor)
  const [viewMode, setViewMode] = useState<ViewMode>('EXPLORE');

  // 衝擊模擬 (單點 / 多點切邊 / 反向需求長鞭)、投組 X 光、情境 A/B 對照與系統性風險排行狀態
  const [isShockModalOpen, setIsShockModalOpen] = useState(false);
  const [shockModalInitialTab, setShockModalInitialTab] = useState<StudioTab | undefined>(undefined);
  const [isSystemicRiskOpen, setIsSystemicRiskOpen] = useState(false);
  const [isPortfolioXRayOpen, setIsPortfolioXRayOpen] = useState(false);
  const [isValuationRadarOpen, setIsValuationRadarOpen] = useState(false);
  const [latestFetchedAt, setLatestFetchedAt] = useState<string | null>(null);
  const [layoutOrder, setLayoutOrder] = useState<LayoutOrder>('INDUSTRY');
  const [scenarioA, setScenarioA] = useState<PinnedScenario | null>(null);
  const [scenarioB, setScenarioB] = useState<PinnedScenario | null>(null);
  const hasHydratedUrlRef = useRef<boolean>(false);
  const [simulationMode, setSimulationMode] = useState<SimulationMode | null>(null);
  const [simulationResult, setSimulationResult] = useState<ShockSimulationResponse | null>(null);
  const [multiSimulationResult, setMultiSimulationResult] =
    useState<MultiShockSimulationResponse | null>(null);
  const [demandSimulationResult, setDemandSimulationResult] =
    useState<DemandShockSimulationResponse | null>(null);
  const [simulationMaxDepth, setSimulationMaxDepth] = useState<number>(5);
  const [shockMap, setShockMap] = useState<Record<string, CanvasShockOverlay>>({});
  const [activeSimEdgeIds, setActiveSimEdgeIds] = useState<number[] | undefined>(undefined);
  const [blockedSimEdgeIds, setBlockedSimEdgeIds] = useState<number[] | undefined>(undefined);
  const [shockInitialNodeId, setShockInitialNodeId] = useState<string>('COMP_TSMC');

  // 初學者導覽狀態
  const [tourStepIndex, setTourStepIndex] = useState(0);

  // 求職者模式狀態
  const [selectedMajor, setSelectedMajor] = useState<MajorCategory | 'ALL'>('ALL');

  // 投資人模式狀態
  const [selectedInvestorFilter, setSelectedInvestorFilter] = useState<InvestorFilter>('ALL');

  // 全域企業搜尋狀態 (含 Ctrl+K 快捷鍵與上下方向鍵導航)
  const [searchQuery, setSearchQuery] = useState('');
  const [isSearchOpen, setIsSearchOpen] = useState(false);
  const [activeSearchIndex, setActiveSearchIndex] = useState(0);
  const searchContainerRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const searchListboxRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (
        searchContainerRef.current &&
        !searchContainerRef.current.contains(event.target as Node)
      ) {
        setIsSearchOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  // Ctrl+K / Cmd+K 全域聚焦搜尋列（彈窗或抽屜開啟時不搶奪焦點）
  useEffect(() => {
    const handleGlobalKeyDown = (event: KeyboardEvent) => {
      if (isShockModalOpen || isSystemicRiskOpen || isPortfolioXRayOpen || isValuationRadarOpen) return;
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
        setIsSearchOpen(true);
      }
    };
    window.addEventListener('keydown', handleGlobalKeyDown);
    return () => window.removeEventListener('keydown', handleGlobalKeyDown);
  }, [isShockModalOpen, isSystemicRiskOpen, isPortfolioXRayOpen, isValuationRadarOpen]);

  const requestCameraFocus = useCallback((nodeIds: string[]) => {
    if (nodeIds.length === 0) return;
    setFocusRequest({ nodeIds, nonce: Date.now() + Math.random() });
  }, []);

  const clearShockOverlay = useCallback(() => {
    setSimulationMode(null);
    setSimulationResult(null);
    setMultiSimulationResult(null);
    setDemandSimulationResult(null);
    setSimulationMaxDepth(5);
    setShockMap({});
    setActiveSimEdgeIds(undefined);
    setBlockedSimEdgeIds(undefined);
  }, []);

  // 目前可見層級之節點子集 (供模式符合數精準對應畫布真實顯示)
  const visibleNodes = useMemo(
    () => nodes.filter((n) => selectedLayers.includes(n.layer_id)),
    [nodes, selectedLayers]
  );

  // 建立次產業查詢字典 (支援 DetailPanel 與 LayerNav 同步)
  const subsectorById = useMemo(() => {
    const map = new Map<number, Subsector>();
    layers.forEach((l) => {
      (l.subsectors || []).forEach((s) => {
        map.set(s.subsector_id, s);
      });
    });
    return map;
  }, [layers]);

  // 搜尋結果過濾 (支援中英簡稱、全名、股票代號、次產業名稱)
  const filteredSearchNodes = useMemo(() => {
    if (!searchQuery.trim()) return [];
    const q = searchQuery.toLowerCase().trim();
    return nodes
      .filter((n) => {
        const names = formatNodeNames(n);
        return (
          names.zhName.toLowerCase().includes(q) ||
          names.enShort.toLowerCase().includes(q) ||
          (n.name_en && n.name_en.toLowerCase().includes(q)) ||
          (n.metadata?.ticker && String(n.metadata.ticker).toLowerCase().includes(q)) ||
          (n.financial_profile?.ticker &&
            String(n.financial_profile.ticker).toLowerCase().includes(q)) ||
          (n.subsector?.name_zh && n.subsector.name_zh.toLowerCase().includes(q)) ||
          n.id.toLowerCase().includes(q)
        );
      })
      .slice(0, 10);
  }, [nodes, searchQuery]);

  // 搜尋關鍵字變更時重置方向鍵高亮索引
  useEffect(() => {
    setActiveSearchIndex(0);
  }, [searchQuery]);

  // 鍵盤方向鍵上下導航時，自動將高亮結果捲動至下拉視窗可視區內
  useEffect(() => {
    if (!isSearchOpen || filteredSearchNodes.length === 0) return;
    const activeEl = searchListboxRef.current?.querySelector<HTMLElement>('[aria-selected="true"]');
    activeEl?.scrollIntoView({ block: 'nearest' });
  }, [activeSearchIndex, isSearchOpen, filteredSearchNodes.length]);

  const handleSelectSearchResult = useCallback(
    (node: AtlasNode) => {
      setSelectedSubsector(null);
      setSelectedNode(node);
      setSelectedLayers((prev) =>
        prev.includes(node.layer_id) ? prev : [...prev, node.layer_id]
      );
      requestCameraFocus([node.id]);
      setSearchQuery('');
      setIsSearchOpen(false);
      setActiveSearchIndex(0);
      searchInputRef.current?.blur();
    },
    [requestCameraFocus]
  );

  const handleSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') {
      setIsSearchOpen(false);
      searchInputRef.current?.blur();
      return;
    }
    if (filteredSearchNodes.length === 0) return;

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setIsSearchOpen(true);
      setActiveSearchIndex((prev) => (prev + 1) % filteredSearchNodes.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setIsSearchOpen(true);
      setActiveSearchIndex(
        (prev) => (prev - 1 + filteredSearchNodes.length) % filteredSearchNodes.length
      );
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const target = filteredSearchNodes[activeSearchIndex] || filteredSearchNodes[0];
      if (target) {
        handleSelectSearchResult(target);
      }
    }
  };

  // 載入資料 (含錯誤處理與一鍵重試)
  const fetchGraphData = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const [layersResp, graphResp] = await Promise.all([
        fetch('/api/v1/layers'),
        fetch('/api/v1/graph'),
      ]);
      if (!layersResp.ok || !graphResp.ok) {
        throw new Error(`API HTTP ${!layersResp.ok ? layersResp.status : graphResp.status}`);
      }
      const [resLayers, resGraph] = await Promise.all([
        layersResp.json(),
        graphResp.json(),
      ]);
      if (resLayers?.data) setLayers(resLayers.data);
      if (resGraph?.nodes) {
        const formattedNodes: AtlasNode[] = resGraph.nodes.map((n: any) => ({
          id: n.node_id,
          node_type: n.node_type,
          name_zh: n.name_zh,
          name_en: n.name_en,
          layer_id: n.layer_id,
          subsector_id: n.subsector_id,
          subsector: n.subsector ?? null,
          company_id: n.company_id ?? null,
          elasticity_score: n.elasticity_score,
          global_market_share_pct: n.global_market_share_pct,
          metadata: n.metadata,
          financial_profile: n.financial_profile ?? null,
        }));
        const formattedEdges: AtlasEdge[] = resGraph.edges.map((e: any) => ({
          id: String(e.edge_id),
          source: e.source_node_id,
          target: e.target_node_id,
          relation_type: e.relation_type,
          flow_channel: e.flow_channel,
          dependency_weight: e.dependency_weight,
          lead_time_days: e.lead_time_days,
          supplier_revenue_share_pct: e.supplier_revenue_share_pct ?? e.revenue_exposure_pct,
          revenue_exposure_pct: e.revenue_exposure_pct,
          is_single_source: Boolean(e.is_single_source),
          qualitative_notes: e.qualitative_notes,
        }));
        setNodes(formattedNodes);
        setEdges(formattedEdges);
        const summaryLatest =
          typeof resGraph?.summary?.fetched_at_latest === 'string'
            ? resGraph.summary.fetched_at_latest
            : null;
        if (summaryLatest) {
          setLatestFetchedAt(summaryLatest);
        } else {
          const timestamps = formattedNodes
            .map((fn) => fn.financial_profile?.fetched_at)
            .filter((t): t is string => Boolean(t));
          setLatestFetchedAt(timestamps.length > 0 ? timestamps.sort().slice(-1)[0] : null);
        }
      }
    } catch (err: any) {
      console.warn('Backend API not responding, unable to load graph data.', err);
      setLoadError(err?.message || '無法連線至後端圖譜 API (http://127.0.0.1:8000)');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchGraphData();
  }, [fetchGraphData]);

  const handleToggleLayer = (layerId: number) => {
    setSelectedLayers((prev) => {
      const next = prev.includes(layerId)
        ? prev.filter((id) => id !== layerId)
        : [...prev, layerId];
      if (selectedSubsector && !next.includes(selectedSubsector.layer_id)) {
        setSelectedSubsector(null);
      }
      return next;
    });
  };

  const handleSelectAllLayers = () => {
    if (selectedLayers.length === layers.length) {
      setSelectedLayers([]);
      setSelectedSubsector(null);
    } else {
      setSelectedLayers(layers.map((l) => l.layer_id));
    }
  };

  const handleRestoreAllLayers = useCallback(() => {
    setSelectedLayers(ALL_LAYERS);
  }, []);

  // 次產業篩選與鏡頭平滑聚焦
  const handleSelectSubsector = useCallback(
    (sub: Subsector | null) => {
      setSelectedSubsector(sub);
      if (!sub) return;
      if (selectedNode && selectedNode.subsector_id !== sub.subsector_id) {
        setSelectedNode(null);
      }
      setSelectedLayers((prev) =>
        prev.includes(sub.layer_id) ? prev : [...prev, sub.layer_id]
      );
      const matchingIds = nodes
        .filter((n) => n.subsector_id === sub.subsector_id)
        .map((n) => n.id);
      if (matchingIds.length > 0) {
        requestCameraFocus(matchingIds);
      }
    },
    [nodes, selectedNode, requestCameraFocus]
  );

  // 初學者導覽控制 (進入時清除衝擊熱圖，避免 hasShock 劫持淡化優先序)
  const handleStartTour = () => {
    clearShockOverlay();
    setSelectedSubsector(null);
    setSelectedMajor('ALL');
    setSelectedInvestorFilter('ALL');
    setViewMode('BEGINNER_TOUR');
    setTourStepIndex(0);
    const step = BEGINNER_STEPS[0];
    setSelectedLayers([step.layerId]);
    const firstNode = nodes.find((n) => n.id === step.featuredNodeIds[0]);
    if (firstNode) setSelectedNode(firstNode);
    requestCameraFocus(step.featuredNodeIds);
  };

  const handleTourStepChange = useCallback(
    (newIndex: number) => {
      setTourStepIndex(newIndex);
      const step = BEGINNER_STEPS[newIndex];
      setSelectedLayers([step.layerId]);
      const firstNode = nodes.find((n) => n.id === step.featuredNodeIds[0]);
      if (firstNode) setSelectedNode(firstNode);
      requestCameraFocus(step.featuredNodeIds);
    },
    [nodes, requestCameraFocus]
  );

  const handleCloseShockModal = useCallback(() => setIsShockModalOpen(false), []);
  const handleCloseSystemicRisk = useCallback(() => setIsSystemicRiskOpen(false), []);
  const handleClosePortfolioXRay = useCallback(() => setIsPortfolioXRayOpen(false), []);
  const handleCloseValuationRadar = useCallback(() => setIsValuationRadarOpen(false), []);

  const handleSwapScenarios = useCallback(() => {
    setScenarioA(scenarioB);
    setScenarioB(scenarioA);
  }, [scenarioA, scenarioB]);

  const handleClearScenarios = useCallback(() => {
    setScenarioA(null);
    setScenarioB(null);
  }, []);

  const handleCloseTour = () => {
    setViewMode('EXPLORE');
    setSelectedLayers(ALL_LAYERS);
    if (nodes.length > 0) {
      requestCameraFocus(nodes.map((n) => n.id));
    }
  };

  // 求職者模式控制 (清除 shockMap 並於離開單層導覽或全未選時恢復全 8 層)
  const handleStartCareerMode = () => {
    if (viewMode === 'CAREER_NAVIGATOR') {
      setViewMode('EXPLORE');
      setSelectedMajor('ALL');
      setSelectedLayers(ALL_LAYERS);
    } else {
      clearShockOverlay();
      setSelectedSubsector(null);
      setSelectedInvestorFilter('ALL');
      if (viewMode === 'BEGINNER_TOUR' || selectedLayers.length === 0) {
        setSelectedLayers(ALL_LAYERS);
      }
      setViewMode('CAREER_NAVIGATOR');
      setSelectedMajor('ALL');
    }
  };

  const matchingMajorVisibleCount = useMemo(() => {
    if (selectedMajor === 'ALL') return visibleNodes.length;
    return visibleNodes.filter((n) => n.metadata?.hiring_majors?.includes(selectedMajor)).length;
  }, [visibleNodes, selectedMajor]);

  const matchingMajorAllCount = useMemo(() => {
    if (selectedMajor === 'ALL') return nodes.length;
    return nodes.filter((n) => n.metadata?.hiring_majors?.includes(selectedMajor)).length;
  }, [nodes, selectedMajor]);

  const handleSelectMajor = (major: MajorCategory | 'ALL') => {
    setSelectedMajor(major);
    if (selectedLayers.length === 0) {
      setSelectedLayers(ALL_LAYERS);
    }
  };

  // 投資人模式控制 (清除 shockMap 並於離開單層導覽或全未選時恢復全 8 層)
  const handleStartInvestorMode = () => {
    if (viewMode === 'INVESTOR') {
      setViewMode('EXPLORE');
      setSelectedInvestorFilter('ALL');
      setSelectedLayers(ALL_LAYERS);
    } else {
      clearShockOverlay();
      setSelectedSubsector(null);
      setSelectedMajor('ALL');
      if (viewMode === 'BEGINNER_TOUR' || selectedLayers.length === 0) {
        setSelectedLayers(ALL_LAYERS);
      }
      setViewMode('INVESTOR');
      setSelectedInvestorFilter('ALL');
    }
  };

  const handleSelectInvestorFilter = (filter: InvestorFilter) => {
    setSelectedInvestorFilter(filter);
    if (selectedLayers.length === 0) {
      setSelectedLayers(ALL_LAYERS);
    }
  };

  const matchingInvestorVisibleCount = useMemo(() => {
    if (selectedInvestorFilter === 'ALL') return visibleNodes.length;
    return visibleNodes.filter((n) => matchesInvestorFilter(n, selectedInvestorFilter)).length;
  }, [visibleNodes, selectedInvestorFilter]);

  const matchingInvestorAllCount = useMemo(() => {
    if (selectedInvestorFilter === 'ALL') return nodes.length;
    return nodes.filter((n) => matchesInvestorFilter(n, selectedInvestorFilter)).length;
  }, [nodes, selectedInvestorFilter]);

  // 1. 單點衝擊模擬控制 (完整傳遞 max_depth 與 margin_basis，並清除衝突模式)
  const handleRunSimulation = useCallback(
    async (
      nodeId: string,
      shockPct: number,
      durationDays: number = 90,
      maxDepth: number = 5,
      marginBasis: MarginBasis = 'ttm'
    ): Promise<ShockSimulationResponse | null> => {
      try {
        const res = await fetch('/api/v1/simulate/shock', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            node_id: nodeId,
            shock_pct: shockPct,
            duration_days: durationDays,
            max_depth: maxDepth,
            margin_basis: marginBasis,
          }),
        });
        if (!res.ok) {
          console.error('Shock simulation HTTP error:', res.status);
          return null;
        }
        const json = await res.json();
        if (json?.data) {
          const data: ShockSimulationResponse = json.data;
          setSimulationMode('SINGLE_SUPPLY');
          setSimulationResult(data);
          setMultiSimulationResult(null);
          setDemandSimulationResult(null);
          setSimulationMaxDepth(maxDepth);
          setShockInitialNodeId(nodeId);
          setShockMap(buildSingleShockOverlay(data));
          setActiveSimEdgeIds(data.active_propagation_edge_ids);
          setBlockedSimEdgeIds(undefined);
          setSelectedSubsector(null);
          setSelectedMajor('ALL');
          setSelectedInvestorFilter('ALL');
          setSelectedLayers(ALL_LAYERS);
          setViewMode('EXPLORE');
          return data;
        }
      } catch (err) {
        console.error('Shock simulation failed', err);
      }
      return null;
    },
    []
  );

  // 2. 地緣反事實 / 多點共震 / 雙邊切邊模擬控制
  const handleRunMultiShock = useCallback(
    async (params: MultiShockParams): Promise<MultiShockSimulationResponse | null> => {
      try {
        const res = await fetch('/api/v1/simulate/multi-shock', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(params),
        });
        if (!res.ok) {
          console.error('Multi-shock simulation HTTP error:', res.status);
          return null;
        }
        const json = await res.json();
        if (json?.data) {
          const data: MultiShockSimulationResponse = json.data;
          setSimulationMode(data.scenario_type);
          setSimulationResult(null);
          setMultiSimulationResult(data);
          setDemandSimulationResult(null);
          setSimulationMaxDepth(params.max_depth);
          setShockMap(buildMultiShockOverlay(data));
          setActiveSimEdgeIds(data.active_propagation_edge_ids);
          setBlockedSimEdgeIds(data.blocked_edge_ids);
          setSelectedSubsector(null);
          setSelectedMajor('ALL');
          setSelectedInvestorFilter('ALL');
          setSelectedLayers(ALL_LAYERS);
          setViewMode('EXPLORE');
          return data;
        }
      } catch (err) {
        console.error('Multi-shock simulation failed', err);
      }
      return null;
    },
    []
  );

  // 3. 反向 Leontief 需求砍單與長鞭並列模擬控制
  const handleRunDemandShock = useCallback(
    async (params: DemandShockParams): Promise<DemandShockSimulationResponse | null> => {
      try {
        const res = await fetch('/api/v1/simulate/demand-shock', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(params),
        });
        if (!res.ok) {
          console.error('Demand-shock simulation HTTP error:', res.status);
          return null;
        }
        const json = await res.json();
        if (json?.data) {
          const data: DemandShockSimulationResponse = json.data;
          setSimulationMode('DEMAND_PULL');
          setSimulationResult(null);
          setMultiSimulationResult(null);
          setDemandSimulationResult(data);
          setSimulationMaxDepth(params.max_depth);
          setShockMap(buildDemandShockOverlay(data));
          setActiveSimEdgeIds(data.active_demand_edge_ids);
          setBlockedSimEdgeIds(undefined);
          setSelectedSubsector(null);
          setSelectedMajor('ALL');
          setSelectedInvestorFilter('ALL');
          setSelectedLayers(ALL_LAYERS);
          setViewMode('EXPLORE');
          return data;
        }
      } catch (err) {
        console.error('Demand-shock simulation failed', err);
      }
      return null;
    },
    []
  );

  const handleOpenShockWithNode = (nodeId: string) => {
    setShockInitialNodeId(nodeId);
    setShockModalInitialTab('single');
    setIsShockModalOpen(true);
  };

  // 系統性風險榜 / 衝擊模擬明細：一鍵聚焦節點
  const handleFocusNodeById = useCallback(
    (nodeId: string) => {
      const target = nodes.find((n) => n.id === nodeId);
      if (!target) return;
      setSelectedSubsector((prev) =>
        prev && prev.subsector_id === target.subsector_id ? prev : null
      );
      setSelectedNode(target);
      setSelectedLayers((prev) =>
        prev.includes(target.layer_id) ? prev : [...prev, target.layer_id]
      );
      requestCameraFocus([target.id]);
    },
    [nodes, requestCameraFocus]
  );

  // 系統性風險榜：一鍵模擬此節點衝擊並呈現全網熱圖
  const handleSimulateFromLeaderboard = useCallback(
    async (
      nodeId: string,
      shockPct: number,
      durationDays: number,
      marginBasis: MarginBasis = 'ttm'
    ): Promise<boolean> => {
      setShockInitialNodeId(nodeId);
      const data = await handleRunSimulation(nodeId, shockPct, durationDays, 5, marginBasis);
      if (data) {
        const target = nodes.find((n) => n.id === nodeId);
        if (target) setSelectedNode(target);
        const affectedIds = data.affected_nodes.slice(0, 12).map((a) => a.node_id);
        requestCameraFocus(affectedIds.length > 0 ? affectedIds : [nodeId]);
        return true;
      }
      return false;
    },
    [handleRunSimulation, nodes, requestCameraFocus]
  );

  // 歷史模擬紀錄：一鍵重播已持久化之模擬快照於全景畫布
  const handleReplayHistory = useCallback(
    (detail: SimulationHistoryDetail) => {
      const fullSim = detail.result_breakdown?.simulation_result;
      if (!fullSim) return;
      const reqParams = (detail.result_breakdown?.request_params || {}) as Record<string, unknown>;
      const depthVal =
        typeof reqParams.max_depth === 'number'
          ? reqParams.max_depth
          : detail.propagation_depth || 5;

      setSelectedSubsector(null);
      setSelectedMajor('ALL');
      setSelectedInvestorFilter('ALL');
      setSelectedLayers(ALL_LAYERS);
      setViewMode('EXPLORE');
      setSimulationMaxDepth(depthVal);

      if (detail.scenario_type === 'DEMAND_PULL') {
        const dSim = fullSim as DemandShockSimulationResponse;
        setSimulationMode('DEMAND_PULL');
        setSimulationResult(null);
        setMultiSimulationResult(null);
        setDemandSimulationResult(dSim);
        setShockMap(buildDemandShockOverlay(dSim));
        setActiveSimEdgeIds(dSim.active_demand_edge_ids);
        setBlockedSimEdgeIds(undefined);
        const focusIds = dSim.affected_nodes.slice(0, 12).map((n) => n.node_id);
        if (focusIds.length > 0) requestCameraFocus(focusIds);
      } else if (detail.scenario_type === 'MULTI_SUPPLY' || detail.scenario_type === 'EDGE_BLOCK') {
        const mSim = fullSim as MultiShockSimulationResponse;
        setSimulationMode(mSim.scenario_type);
        setSimulationResult(null);
        setMultiSimulationResult(mSim);
        setDemandSimulationResult(null);
        setShockMap(buildMultiShockOverlay(mSim));
        setActiveSimEdgeIds(mSim.active_propagation_edge_ids);
        setBlockedSimEdgeIds(mSim.blocked_edge_ids);
        const focusIds = mSim.affected_nodes.slice(0, 12).map((n) => n.node_id);
        if (focusIds.length > 0) requestCameraFocus(focusIds);
      } else {
        const sSim = fullSim as ShockSimulationResponse;
        setSimulationMode('SINGLE_SUPPLY');
        setSimulationResult(sSim);
        setMultiSimulationResult(null);
        setDemandSimulationResult(null);
        setShockInitialNodeId(sSim.trigger_node.node_id);
        setShockMap(buildSingleShockOverlay(sSim));
        setActiveSimEdgeIds(sSim.active_propagation_edge_ids);
        setBlockedSimEdgeIds(undefined);
        const trigNode = nodes.find((n) => n.id === sSim.trigger_node.node_id);
        if (trigNode) setSelectedNode(trigNode);
        const focusIds = sSim.affected_nodes.slice(0, 12).map((n) => n.node_id);
        if (focusIds.length > 0) requestCameraFocus(focusIds);
      }
    },
    [nodes, requestCameraFocus]
  );

  // URL Deep-Linking 啟動還原 (?node=... / ?mode=shock&... / ?mode=preset&... / ?mode=investor&... / ?mode=career&... / ?layout=TOPOLOGY)
  useEffect(() => {
    if (hasHydratedUrlRef.current || nodes.length === 0) return;
    hasHydratedUrlRef.current = true;
    if (typeof window === 'undefined' || !window.location.search) return;

    const urlState = parseAtlasUrlState(window.location.search);
    if (urlState.layout) {
      setLayoutOrder(urlState.layout);
    }

    const focusTargetNode = (nid?: string) => {
      if (!nid) return null;
      const found = nodes.find((n) => n.id === nid);
      if (!found) return null;
      setSelectedNode(found);
      setSelectedLayers((prev) => (prev.includes(found.layer_id) ? prev : [...prev, found.layer_id]));
      requestCameraFocus([found.id]);
      return found;
    };

    if (urlState.mode === 'shock' && urlState.node) {
      const target = nodes.find((n) => n.id === urlState.node);
      if (target) {
        const shockVal = urlState.shock ?? 50;
        const daysVal = urlState.days ?? 90;
        const depthVal = urlState.depth ?? 5;
        const basisVal: MarginBasis = urlState.basis ?? 'ttm';
        setShockInitialNodeId(target.id);
        setSelectedNode(target);
        void handleRunSimulation(target.id, shockVal, daysVal, depthVal, basisVal).then((res) => {
          if (res) {
            const affIds = res.affected_nodes.slice(0, 12).map((a) => a.node_id);
            requestCameraFocus(affIds.length > 0 ? affIds : [target.id]);
          }
        });
      }
      return;
    }

    if (urlState.mode === 'preset' && urlState.preset) {
      const presetSlug = urlState.preset;
      void fetch('/api/v1/simulate/presets')
        .then((r) => (r.ok ? r.json() : null))
        .then(async (json) => {
          const payload = json?.data as SimulationPresetsPayload | undefined;
          if (!payload) return;
          const geoMatch = payload.geopolitical.find(
            (p: GeopoliticalPreset) => p.preset_id === presetSlug
          );
          if (geoMatch) {
            const res = await handleRunMultiShock({
              triggers: geoMatch.triggers,
              blocked_edges: geoMatch.blocked_edges,
              duration_days: urlState.days ?? geoMatch.duration_days,
              max_depth: urlState.depth ?? geoMatch.max_depth,
              margin_basis: urlState.basis ?? geoMatch.margin_basis,
              correlation_mode: urlState.corr ?? geoMatch.correlation_mode,
              scenario_label: geoMatch.preset_id,
            });
            if (res && res.affected_nodes.length > 0) {
              requestCameraFocus(res.affected_nodes.slice(0, 12).map((n) => n.node_id));
            }
            return;
          }
          const demMatch = payload.demand.find((p: DemandPreset) => p.preset_id === presetSlug);
          if (demMatch) {
            const res = await handleRunDemandShock({
              demand_triggers: demMatch.demand_triggers,
              duration_days: urlState.days ?? demMatch.duration_days,
              max_depth: urlState.depth ?? demMatch.max_depth,
              margin_basis: urlState.basis ?? demMatch.margin_basis,
              bullwhip_lambda: urlState.lambda ?? demMatch.bullwhip_lambda,
              capex_accelerator: urlState.capex ?? demMatch.capex_accelerator,
              scenario_label: demMatch.preset_id,
            });
            if (res && res.affected_nodes.length > 0) {
              requestCameraFocus(res.affected_nodes.slice(0, 12).map((n) => n.node_id));
            }
          }
        })
        .catch(() => {
          // Graceful no-op if preset fetch fails
        });
      return;
    }

    if (urlState.mode === 'investor') {
      setViewMode('INVESTOR');
      setSelectedInvestorFilter(urlState.filter ?? 'ALL');
      setSelectedLayers(ALL_LAYERS);
      if (urlState.node) focusTargetNode(urlState.node);
      return;
    }

    if (urlState.mode === 'career') {
      setViewMode('CAREER_NAVIGATOR');
      setSelectedMajor(urlState.major ?? 'ALL');
      setSelectedLayers(ALL_LAYERS);
      if (urlState.node) focusTargetNode(urlState.node);
      return;
    }

    if (urlState.mode === 'tour') {
      const step = BEGINNER_STEPS[0];
      setViewMode('BEGINNER_TOUR');
      setTourStepIndex(0);
      setSelectedLayers([step.layerId]);
      const firstNode = nodes.find((n) => n.id === step.featuredNodeIds[0]);
      if (firstNode) setSelectedNode(firstNode);
      requestCameraFocus(step.featuredNodeIds);
      return;
    }

    if (urlState.node) {
      focusTargetNode(urlState.node);
    }
  }, [nodes, handleRunSimulation, handleRunMultiShock, handleRunDemandShock, requestCameraFocus]);

  const currentLayer = layers.find((l) => l.layer_id === selectedNode?.layer_id);
  const currentSubsector =
    selectedNode?.subsector ||
    (selectedNode?.subsector_id ? subsectorById.get(selectedNode.subsector_id) : null) ||
    null;
  const currentShockImpact = selectedNode ? shockMap[selectedNode.id] : undefined;
  const activeTourStep = viewMode === 'BEGINNER_TOUR' ? BEGINNER_STEPS[tourStepIndex] : null;

  return (
    <div className="flex flex-col h-screen w-screen bg-slate-950 overflow-hidden font-sans">
      {/* 頂部全域導航列 */}
      <header className="h-14 bg-slate-900 border-b border-slate-800 px-3 sm:px-4 flex items-center justify-between gap-2 shrink-0 z-30">
        <div className="flex items-center gap-2 shrink-0">
          <div className="w-8 h-8 rounded-lg bg-indigo-600 flex items-center justify-center text-white font-black shadow-md shadow-indigo-500/20">
            Ω
          </div>
          <div className="hidden sm:block">
            <h1 className="text-xs xl:text-sm font-bold text-slate-100 flex items-center gap-1.5 whitespace-nowrap">
              Tech Supply Chain Atlas
              <span className="hidden 2xl:inline text-[10px] font-mono px-1.5 py-0.2 rounded bg-indigo-950 text-indigo-400 border border-indigo-800">
                v2.0.0
              </span>
            </h1>
            <p className="hidden 2xl:block text-[10px] text-slate-400">
              全球半導體與科技硬體 8 大層級全景圖譜
            </p>
          </div>
        </div>

        {/* 全域企業中英文搜尋列 (全視窗寬度可用 + Ctrl+K 快捷鍵 + 鍵盤方向鍵導航) */}
        <div ref={searchContainerRef} className="relative flex-1 max-w-[10.5rem] xl:max-w-[11.5rem] 2xl:max-w-[15rem] min-w-[84px]">
          <div className="relative flex items-center">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 pointer-events-none" />
            <input
              ref={searchInputRef}
              data-testid="global-search-input"
              type="text"
              role="combobox"
              aria-expanded={isSearchOpen && Boolean(searchQuery.trim())}
              aria-controls="global-search-listbox"
              aria-autocomplete="list"
              placeholder="搜尋企業 / 代號..."
              value={searchQuery}
              onChange={(e) => {
                setSearchQuery(e.target.value);
                setIsSearchOpen(true);
              }}
              onFocus={() => setIsSearchOpen(true)}
              onKeyDown={handleSearchKeyDown}
              className="w-full bg-slate-950/80 border border-slate-700/80 rounded-lg pl-8 pr-12 py-1 text-xs text-slate-200 placeholder-slate-500 focus:outline-none focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 transition-all"
            />
            {searchQuery ? (
              <button
                type="button"
                aria-label="清除搜尋"
                onClick={() => {
                  setSearchQuery('');
                  setIsSearchOpen(false);
                }}
                className="absolute right-2 text-slate-500 hover:text-slate-300"
              >
                <X className="w-3 h-3" />
              </button>
            ) : (
              <kbd className="hidden sm:inline-block absolute right-2 text-[9px] font-mono px-1 py-0.5 rounded bg-slate-800 text-slate-400 border border-slate-700 pointer-events-none">
                Ctrl+K
              </kbd>
            )}
          </div>

          {/* 搜尋結果下拉選單 */}
          {isSearchOpen && searchQuery.trim() && (
            <div
              ref={searchListboxRef}
              id="global-search-listbox"
              role="listbox"
              data-testid="global-search-results"
              className="absolute top-full left-0 right-0 mt-1.5 max-h-80 overflow-y-auto bg-slate-900 border border-slate-700 rounded-lg shadow-2xl z-50 divide-y divide-slate-800/60 backdrop-blur-md"
            >
              {filteredSearchNodes.length === 0 ? (
                <div className="p-3 text-xs text-slate-500 text-center">
                  查無符合「{searchQuery}」之企業
                </div>
              ) : (
                filteredSearchNodes.map((n, idx) => {
                  const names = formatNodeNames(n);
                  const ticker = n.financial_profile?.ticker || n.metadata?.ticker;
                  const isActive = idx === activeSearchIndex;
                  return (
                    <div
                      key={n.id}
                      role="option"
                      aria-selected={isActive}
                      data-testid={`search-result-${n.id}`}
                      onMouseEnter={() => setActiveSearchIndex(idx)}
                      onClick={() => handleSelectSearchResult(n)}
                      className={`p-2 cursor-pointer transition-all flex items-center justify-between group ${
                        isActive ? 'bg-indigo-950/80' : 'hover:bg-slate-800/80'
                      }`}
                    >
                      <div className="min-w-0 pr-2">
                        <div className="text-xs font-semibold text-slate-200 group-hover:text-indigo-300 truncate flex items-center gap-1.5">
                          <span>{names.zhName}</span>
                          {names.enShort && (
                            <span className="text-[11px] text-sky-400 font-mono font-normal">
                              ({names.enShort})
                            </span>
                          )}
                        </div>
                        <div className="text-[10px] text-slate-400 truncate">
                          {n.name_en}
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        {ticker && (
                          <span className="text-[10px] font-mono px-1 py-0.2 rounded bg-slate-800 text-slate-400 border border-slate-700">
                            {ticker}
                          </span>
                        )}
                        <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-indigo-950 text-indigo-300 border border-indigo-800">
                          L{n.layer_id}
                        </span>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          )}
        </div>

        {/* 模式切換與計量分析工具列 */}
        <div className="flex items-center gap-1 xl:gap-1.5 2xl:gap-2 shrink-0">
          {/* 1. 初學者模式 */}
          <button
            type="button"
            data-testid="mode-btn-tour"
            onClick={viewMode === 'BEGINNER_TOUR' ? handleCloseTour : handleStartTour}
            className={`flex items-center gap-1 px-1.5 2xl:px-2.5 py-1.5 rounded-lg text-xs font-semibold transition-all border whitespace-nowrap ${
              viewMode === 'BEGINNER_TOUR'
                ? 'bg-indigo-600 text-white border-indigo-500 shadow-md ring-2 ring-indigo-400/30'
                : 'bg-slate-800 hover:bg-slate-700 text-indigo-300 border-indigo-800/60'
            }`}
          >
            <GraduationCap className="w-3.5 h-3.5 text-indigo-300 shrink-0" />
            <span className="hidden xl:inline 2xl:hidden">
              {viewMode === 'BEGINNER_TOUR' ? '退出' : '導覽'}
            </span>
            <span className="hidden 2xl:inline">
              {viewMode === 'BEGINNER_TOUR' ? '退出導覽' : '初學者導覽'}
            </span>
          </button>

          {/* 2. 求職者模式 */}
          <button
            type="button"
            data-testid="mode-btn-career"
            onClick={handleStartCareerMode}
            className={`flex items-center gap-1 px-1.5 2xl:px-2.5 py-1.5 rounded-lg text-xs font-semibold transition-all border whitespace-nowrap ${
              viewMode === 'CAREER_NAVIGATOR'
                ? 'bg-emerald-600 text-white border-emerald-500 shadow-md ring-2 ring-emerald-400/30'
                : 'bg-slate-800 hover:bg-slate-700 text-emerald-300 border-emerald-800/60'
            }`}
          >
            <Briefcase className="w-3.5 h-3.5 text-emerald-300 shrink-0" />
            <span className="hidden xl:inline 2xl:hidden">
              {viewMode === 'CAREER_NAVIGATOR' ? '退出' : '求職'}
            </span>
            <span className="hidden 2xl:inline">
              {viewMode === 'CAREER_NAVIGATOR' ? '退出求職' : '求職導航'}
            </span>
          </button>

          {/* 3. 投資人模式 */}
          <button
            type="button"
            data-testid="mode-btn-investor"
            onClick={handleStartInvestorMode}
            className={`flex items-center gap-1 px-1.5 2xl:px-2.5 py-1.5 rounded-lg text-xs font-semibold transition-all border whitespace-nowrap ${
              viewMode === 'INVESTOR'
                ? 'bg-amber-600 text-white border-amber-500 shadow-md ring-2 ring-amber-400/30'
                : 'bg-slate-800 hover:bg-slate-700 text-amber-300 border-amber-800/60'
            }`}
          >
            <TrendingUp className="w-3.5 h-3.5 text-amber-300 shrink-0" />
            <span className="hidden xl:inline 2xl:hidden">
              {viewMode === 'INVESTOR' ? '退出' : '投資'}
            </span>
            <span className="hidden 2xl:inline">
              {viewMode === 'INVESTOR' ? '退出投資' : '投資人透視'}
            </span>
          </button>

          <div className="h-4 w-px bg-slate-800 mx-0.5" />

          {/* 衝擊模擬狀態條 (涵蓋單點 / 多點 / 雙邊切邊 / 反向需求長鞭，防 1280px 橫向溢位) */}
          {(() => {
            const banner = buildSimulationBanner(
              simulationResult,
              multiSimulationResult,
              demandSimulationResult
            );
            if (!banner) return null;
            const isDemand = banner.mode === 'DEMAND_PULL';
            const isEdgeBlock = banner.mode === 'EDGE_BLOCK';
            const badgeStyle = isDemand
              ? 'bg-indigo-950/85 border-indigo-700 text-indigo-200'
              : isEdgeBlock
              ? 'bg-purple-950/85 border-purple-700 text-purple-200'
              : 'bg-rose-950/80 border-rose-800 text-rose-300';
            return (
              <div
                data-testid="header-shock-badge"
                data-simulation-mode={banner.mode}
                title={banner.tooltip}
                className={`flex items-center gap-1 px-1.5 2xl:px-2 py-1 rounded-md border text-[11px] shrink-0 ${badgeStyle}`}
              >
                {isDemand ? (
                  <ArrowDownLeft className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
                ) : isEdgeBlock ? (
                  <Scissors className="w-3.5 h-3.5 text-purple-400 shrink-0" />
                ) : (
                  <Zap className="w-3.5 h-3.5 text-rose-400 animate-pulse shrink-0" />
                )}
                <span className="font-semibold truncate max-w-[54px] 2xl:max-w-[130px]">
                  {banner.shortTitle}
                </span>
                <span className="font-mono text-[10px] whitespace-nowrap hidden xl:inline max-w-[94px] 2xl:max-w-[160px] truncate">
                  ({banner.compactMeta})
                </span>
                <button
                  type="button"
                  onClick={clearShockOverlay}
                  className="text-[10px] text-slate-400 hover:text-slate-100 underline ml-0.5 shrink-0"
                >
                  清除
                </button>
              </div>
            );
          })()}

          {/* 估值與景氣雷達抽屜按鈕 */}
          <button
            type="button"
            data-testid="open-valuation-radar-btn"
            onClick={() => setIsValuationRadarOpen(true)}
            className="flex items-center gap-1 px-1.5 2xl:px-2.5 py-1.5 rounded-lg bg-emerald-950/75 hover:bg-emerald-900/85 text-emerald-200 border border-emerald-700/80 font-semibold text-xs transition-all shadow-sm whitespace-nowrap"
            title="開啟估值與景氣雷達 (Valuation & Cycle Radar)"
          >
            <Radar className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
            <span className="hidden md:inline">估值雷達</span>
          </button>

          {/* 投資組合間接曝險 X 光抽屜按鈕 */}
          <button
            type="button"
            data-testid="open-portfolio-xray-btn"
            onClick={() => setIsPortfolioXRayOpen(true)}
            className="flex items-center gap-1 px-1.5 2xl:px-2.5 py-1.5 rounded-lg bg-cyan-950/75 hover:bg-cyan-900/85 text-cyan-200 border border-cyan-700/80 font-semibold text-xs transition-all shadow-sm whitespace-nowrap"
            title="開啟投資組合間接曝險 X 光掃描 (Portfolio Look-Through X-Ray)"
          >
            <ScanSearch className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
            <span className="hidden md:inline">投組 X 光</span>
          </button>

          {/* 系統性風險排行榜抽屜按鈕 */}
          <button
            type="button"
            data-testid="open-systemic-risk-btn"
            onClick={() => setIsSystemicRiskOpen(true)}
            className="flex items-center gap-1 px-1.5 2xl:px-2.5 py-1.5 rounded-lg bg-amber-950/70 hover:bg-amber-900/80 text-amber-200 border border-amber-700/80 font-semibold text-xs transition-all shadow-sm whitespace-nowrap"
            title="開啟全網系統性風險排行榜 (Systemic Risk Leaderboard)"
          >
            <Flame className="w-3.5 h-3.5 text-amber-400 shrink-0" />
            <span className="hidden md:inline 2xl:hidden">風險榜</span>
            <span className="hidden 2xl:inline">系統性風險榜</span>
          </button>

          {/* 模擬工作室按鈕 */}
          <button
            type="button"
            data-testid="open-shock-modal-btn"
            onClick={() => {
              setShockModalInitialTab(undefined);
              setIsShockModalOpen(true);
            }}
            className="flex items-center gap-1 px-1.5 2xl:px-2.5 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white font-semibold text-xs shadow-md shadow-rose-900/30 transition-all whitespace-nowrap"
          >
            <Zap className="w-3.5 h-3.5 shrink-0" />
            <span className="hidden md:inline">斷鏈模擬</span>
          </button>

          <div className="h-4 w-px bg-slate-800 mx-0.5 hidden 2xl:block" />

          {/* 節點與邊即時統計 */}
          <div className="hidden 2xl:flex items-center gap-2 text-xs text-slate-400">
            <div className="flex items-center gap-1" title="已收錄供應鏈企業節點數">
              <Database className="w-3.5 h-3.5 text-indigo-400" />
              <strong className="text-slate-200 font-mono">{nodes.length}</strong>
            </div>
            <div className="flex items-center gap-1" title="正規化物理/授權依賴邊數">
              <GitBranch className="w-3.5 h-3.5 text-emerald-400" />
              <strong className="text-slate-200 font-mono">{edges.length}</strong>
            </div>
          </div>
        </div>
      </header>

      {/* 核心三欄內容主體 */}
      <div className="flex-1 flex overflow-hidden relative">
        {/* 左欄：可收合 8 大層級階梯導航 + 48 MECE 次產業 HHI 集中度與卡脖子手風琴 */}
        <LayerNav
          layers={layers}
          selectedLayers={selectedLayers}
          selectedSubsectorId={selectedSubsector?.subsector_id ?? null}
          onToggleLayer={handleToggleLayer}
          onSelectAll={handleSelectAllLayers}
          onSelectSubsector={handleSelectSubsector}
          isCollapsed={isLayerNavCollapsed}
          onToggleCollapse={() => setIsLayerNavCollapsed((prev) => !prev)}
        />

        {/* 中欄：模式停靠列 + React Flow 動態分層拓撲畫布 + 初學者導覽停靠區 */}
        <div className="flex-1 flex flex-col min-w-0 h-full overflow-hidden bg-slate-950">
          {/* 投資人模式頂部停靠列 */}
          {viewMode === 'INVESTOR' && (
            <InvestorBar
              selectedFilter={selectedInvestorFilter}
              onSelectFilter={handleSelectInvestorFilter}
              onClose={() => {
                setViewMode('EXPLORE');
                setSelectedInvestorFilter('ALL');
                setSelectedLayers(ALL_LAYERS);
              }}
              matchingCount={matchingInvestorVisibleCount}
              visibleTotalCount={visibleNodes.length}
              allMatchingCount={matchingInvestorAllCount}
              totalCount={nodes.length}
              onShowAllLayers={handleRestoreAllLayers}
              onOpenPortfolioXRay={() => setIsPortfolioXRayOpen(true)}
              onOpenValuationRadar={() => setIsValuationRadarOpen(true)}
              latestFetchedDate={latestFetchedAt ? latestFetchedAt.slice(0, 10) : null}
            />
          )}

          {/* 求職導航頂部停靠列 */}
          {viewMode === 'CAREER_NAVIGATOR' && (
            <CareerBar
              selectedMajor={selectedMajor}
              onSelectMajor={handleSelectMajor}
              onClose={() => {
                setViewMode('EXPLORE');
                setSelectedMajor('ALL');
                setSelectedLayers(ALL_LAYERS);
              }}
              matchingCount={matchingMajorVisibleCount}
              visibleTotalCount={visibleNodes.length}
              allMatchingCount={matchingMajorAllCount}
              totalCount={nodes.length}
              onShowAllLayers={handleRestoreAllLayers}
            />
          )}

          {/* 主畫布區 (含載入中與連線失敗重試態) */}
          {loading ? (
            <div className="flex-1 flex items-center justify-center bg-slate-950 text-slate-400 text-xs font-mono">
              載入全球半導體供應鏈圖譜中...
            </div>
          ) : loadError ? (
            <div className="flex-1 flex items-center justify-center bg-slate-950 p-6">
              <div className="max-w-md w-full rounded-xl bg-slate-900 border border-rose-800/80 p-5 text-center space-y-3 shadow-2xl">
                <AlertTriangle className="w-8 h-8 text-rose-400 mx-auto" />
                <div className="text-sm font-bold text-slate-100">無法載入供應鏈圖譜資料</div>
                <p className="text-xs text-slate-400 leading-relaxed">{loadError}</p>
                <button
                  type="button"
                  onClick={fetchGraphData}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold transition-colors"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  重新連線
                </button>
              </div>
            </div>
          ) : (
            <AtlasGraph
              nodes={nodes}
              edges={edges}
              layers={layers}
              selectedLayers={selectedLayers}
              selectedSubsector={selectedSubsector}
              onClearSubsector={() => setSelectedSubsector(null)}
              selectedNode={selectedNode}
              onSelectNode={setSelectedNode}
              shockMap={shockMap}
              simulationMode={simulationMode}
              activePropagationEdgeIds={activeSimEdgeIds}
              blockedEdgeIds={blockedSimEdgeIds}
              isCareerMode={viewMode === 'CAREER_NAVIGATOR'}
              selectedMajor={selectedMajor}
              isInvestorMode={viewMode === 'INVESTOR'}
              investorFilter={selectedInvestorFilter}
              isBeginnerTour={viewMode === 'BEGINNER_TOUR'}
              tourFeaturedNodeIds={activeTourStep?.featuredNodeIds || []}
              focusRequest={focusRequest}
              onRestoreAllLayers={handleRestoreAllLayers}
              layoutOrder={layoutOrder}
              onLayoutOrderChange={setLayoutOrder}
            />
          )}

          {/* 初學者導覽底部停靠面板 */}
          {viewMode === 'BEGINNER_TOUR' && (
            <BeginnerTour
              currentStepIndex={tourStepIndex}
              onStepChange={handleTourStepChange}
              onClose={handleCloseTour}
              allNodes={nodes}
              onSelectNode={(n) => handleFocusNodeById(n.id)}
            />
          )}
        </div>

        {/* 右欄：節點深度洞察側邊抽屜 (含 3Y-4Y 財報趨勢、次產業 HHI 與邊註記) */}
        {selectedNode && (
          <DetailPanel
            node={selectedNode}
            layer={currentLayer}
            subsector={currentSubsector}
            edges={edges}
            allNodes={nodes}
            onClose={() => setSelectedNode(null)}
            onSelectNode={(n) => handleFocusNodeById(n.id)}
            onFilterSubsector={(sub) => handleSelectSubsector(sub)}
            onTriggerShock={handleOpenShockWithNode}
            shockImpact={currentShockImpact}
            isCareerMode={viewMode === 'CAREER_NAVIGATOR'}
            selectedMajor={selectedMajor}
            isInvestorMode={viewMode === 'INVESTOR'}
            investorFilter={selectedInvestorFilter}
            layoutOrder={layoutOrder}
          />
        )}
      </div>

      {/* 延遲載入：斷鏈衝擊傳導模擬彈窗 */}
      {isShockModalOpen && (
        <Suspense
          fallback={
            <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 text-xs font-mono text-slate-300">
              載入斷鏈衝擊模擬器...
            </div>
          }
        >
          <ShockModal
            isOpen={isShockModalOpen}
            onClose={handleCloseShockModal}
            nodes={nodes}
            edges={edges}
            layers={layers}
            initialNodeId={shockInitialNodeId}
            initialTab={shockModalInitialTab}
            onRunSimulation={handleRunSimulation}
            onRunMultiShock={handleRunMultiShock}
            onRunDemandShock={handleRunDemandShock}
            activeSimulation={simulationResult}
            activeMultiSimulation={multiSimulationResult}
            activeDemandSimulation={demandSimulationResult}
            activeMaxDepth={simulationMaxDepth}
            onResetSimulation={clearShockOverlay}
            onFocusNode={handleFocusNodeById}
            scenarioA={scenarioA}
            scenarioB={scenarioB}
            onPinScenarioA={setScenarioA}
            onPinScenarioB={setScenarioB}
            onSwapScenarios={handleSwapScenarios}
            onClearScenarios={handleClearScenarios}
            onReplayHistory={handleReplayHistory}
            layoutOrder={layoutOrder}
          />
        </Suspense>
      )}

      {/* 延遲載入：投資組合間接曝險 X 光掃描抽屜 */}
      {isPortfolioXRayOpen && (
        <Suspense
          fallback={
            <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 text-xs font-mono text-cyan-300">
              載入投資組合間接曝險 X 光掃描...
            </div>
          }
        >
          <PortfolioXRayDrawer
            isOpen={isPortfolioXRayOpen}
            onClose={handleClosePortfolioXRay}
            nodes={nodes}
            layers={layers}
            onFocusNode={handleFocusNodeById}
            onSimulateNode={handleSimulateFromLeaderboard}
          />
        </Suspense>
      )}

      {/* 延遲載入：估值與景氣雷達抽屜 */}
      {isValuationRadarOpen && (
        <Suspense
          fallback={
            <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 text-xs font-mono text-emerald-300">
              載入估值與景氣雷達...
            </div>
          }
        >
          <ValuationRadarDrawer
            isOpen={isValuationRadarOpen}
            onClose={handleCloseValuationRadar}
            layers={layers}
            onFocusNode={handleFocusNodeById}
          />
        </Suspense>
      )}

      {/* 延遲載入：全網系統性風險排行榜滑出抽屜 */}
      {isSystemicRiskOpen && (
        <Suspense
          fallback={
            <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 text-xs font-mono text-slate-300">
              載入系統性風險排行榜...
            </div>
          }
        >
          <SystemicRiskDrawer
            isOpen={isSystemicRiskOpen}
            onClose={handleCloseSystemicRisk}
            onFocusNode={handleFocusNodeById}
            onSimulateNode={handleSimulateFromLeaderboard}
          />
        </Suspense>
      )}
    </div>
  );
}
