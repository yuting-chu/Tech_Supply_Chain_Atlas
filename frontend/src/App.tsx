import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { LayerNav } from './components/LayerNav/LayerNav';
import { AtlasGraph, FocusRequest } from './components/GraphView/AtlasGraph';
import { DetailPanel } from './components/DetailPanel/DetailPanel';
import { ShockModal } from './components/ShockModal/ShockModal';
import { SystemicRiskDrawer } from './components/SystemicRiskDrawer/SystemicRiskDrawer';
import { BeginnerTour } from './components/BeginnerTour/BeginnerTour';
import { CareerBar } from './components/CareerNav/CareerBar';
import { InvestorBar } from './components/InvestorNav/InvestorBar';
import { BEGINNER_STEPS } from './data/beginnerSteps';
import { MajorCategory } from './data/careerData';
import { resolveNodeFinancialProfile } from './data/investorData';
import {
  Layer,
  Subsector,
  AtlasNode,
  AtlasEdge,
  AffectedNode,
  ShockSimulationResponse,
  ViewMode,
  InvestorFilter,
} from './types/atlas';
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
} from 'lucide-react';
import { formatNodeNames } from './utils/formatters';

export default function App() {
  const [layers, setLayers] = useState<Layer[]>([]);
  const [selectedLayers, setSelectedLayers] = useState<number[]>([1, 2, 3, 4, 5, 6, 7, 8]);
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

  // 衝擊模擬 & 系統性風險排行狀態
  const [isShockModalOpen, setIsShockModalOpen] = useState(false);
  const [isSystemicRiskOpen, setIsSystemicRiskOpen] = useState(false);
  const [simulationResult, setSimulationResult] = useState<ShockSimulationResponse | null>(null);
  const [shockMap, setShockMap] = useState<Record<string, AffectedNode>>({});
  const [shockInitialNodeId, setShockInitialNodeId] = useState<string>('COMP_TSMC');

  // 初學者導覽狀態
  const [tourStepIndex, setTourStepIndex] = useState(0);

  // 求職者模式狀態
  const [selectedMajor, setSelectedMajor] = useState<MajorCategory | 'ALL'>('ALL');

  // 投資人模式狀態
  const [selectedInvestorFilter, setSelectedInvestorFilter] = useState<InvestorFilter>('ALL');

  // 全域企業搜尋狀態與點擊外部收合監聽
  const [searchQuery, setSearchQuery] = useState('');
  const [isSearchOpen, setIsSearchOpen] = useState(false);
  const searchContainerRef = useRef<HTMLDivElement | null>(null);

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

  const requestCameraFocus = useCallback((nodeIds: string[]) => {
    if (nodeIds.length === 0) return;
    setFocusRequest({ nodeIds, nonce: Date.now() + Math.random() });
  }, []);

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

  const handleSelectSearchResult = (node: AtlasNode) => {
    setSelectedSubsector(null);
    setSelectedNode(node);
    if (!selectedLayers.includes(node.layer_id)) {
      setSelectedLayers((prev) => [...prev, node.layer_id]);
    }
    requestCameraFocus([node.id]);
    setSearchQuery('');
    setIsSearchOpen(false);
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

  // 初學者導覽控制
  const handleStartTour = () => {
    setSelectedSubsector(null);
    setViewMode('BEGINNER_TOUR');
    setTourStepIndex(0);
    const step = BEGINNER_STEPS[0];
    setSelectedLayers([step.layerId]);
    const firstNode = nodes.find((n) => n.id === step.featuredNodeIds[0]);
    if (firstNode) setSelectedNode(firstNode);
    requestCameraFocus(step.featuredNodeIds);
  };

  const handleTourStepChange = (newIndex: number) => {
    setTourStepIndex(newIndex);
    const step = BEGINNER_STEPS[newIndex];
    setSelectedLayers([step.layerId]);
    const firstNode = nodes.find((n) => n.id === step.featuredNodeIds[0]);
    if (firstNode) setSelectedNode(firstNode);
    requestCameraFocus(step.featuredNodeIds);
  };

  const handleCloseTour = () => {
    setViewMode('EXPLORE');
    setSelectedLayers([1, 2, 3, 4, 5, 6, 7, 8]);
    if (nodes.length > 0) {
      requestCameraFocus(nodes.map((n) => n.id));
    }
  };

  // 求職者模式控制
  const handleStartCareerMode = () => {
    if (viewMode === 'CAREER_NAVIGATOR') {
      setViewMode('EXPLORE');
      setSelectedMajor('ALL');
      setSelectedLayers([1, 2, 3, 4, 5, 6, 7, 8]);
    } else {
      setSelectedSubsector(null);
      setViewMode('CAREER_NAVIGATOR');
      setSelectedMajor('ALL');
    }
  };

  const matchingMajorCount = useMemo(() => {
    if (selectedMajor === 'ALL') return nodes.length;
    return nodes.filter((n) => n.metadata?.hiring_majors?.includes(selectedMajor)).length;
  }, [nodes, selectedMajor]);

  const handleSelectMajor = (major: MajorCategory | 'ALL') => {
    setSelectedMajor(major);
    setSelectedLayers([1, 2, 3, 4, 5, 6, 7, 8]);
  };

  // 投資人模式控制
  const handleStartInvestorMode = () => {
    if (viewMode === 'INVESTOR') {
      setViewMode('EXPLORE');
      setSelectedInvestorFilter('ALL');
      setSelectedLayers([1, 2, 3, 4, 5, 6, 7, 8]);
    } else {
      setSelectedSubsector(null);
      setViewMode('INVESTOR');
      setSelectedInvestorFilter('ALL');
    }
  };

  const matchingInvestorCount = useMemo(() => {
    if (selectedInvestorFilter === 'ALL') return nodes.length;
    return nodes.filter((n) => {
      const inv = resolveNodeFinancialProfile(n);
      if (!inv) return false;
      if (selectedInvestorFilter === 'HIGH_MARGIN') return inv.grossMarginPct >= 50;
      if (selectedInvestorFilter === 'CUSTOMER_CONCENTRATION')
        return Boolean(inv.highConcentrationCustomer);
      if (selectedInvestorFilter === 'GEOPOLITICAL_RISK')
        return inv.geopoliticalStatus !== 'CLEAN';
      return true;
    }).length;
  }, [nodes, selectedInvestorFilter]);

  // 衝擊模擬控制
  const handleRunSimulation = useCallback(
    async (
      nodeId: string,
      shockPct: number,
      durationDays: number = 90
    ): Promise<ShockSimulationResponse | null> => {
      try {
        const res = await fetch('/api/v1/simulate/shock', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            node_id: nodeId,
            shock_pct: shockPct,
            duration_days: durationDays,
          }),
        });
        if (!res.ok) {
          console.error('Shock simulation HTTP error:', res.status);
          return null;
        }
        const json = await res.json();
        if (json?.data) {
          const data: ShockSimulationResponse = json.data;
          setSimulationResult(data);
          const map: Record<string, AffectedNode> = {};
          data.affected_nodes.forEach((n) => {
            map[n.node_id] = n;
          });
          setShockMap(map);
          setSelectedSubsector(null);
          setSelectedLayers([1, 2, 3, 4, 5, 6, 7, 8]);
          setViewMode((prev) => (prev === 'BEGINNER_TOUR' ? 'EXPLORE' : prev));
          return data;
        }
      } catch (err) {
        console.error('Shock simulation failed', err);
      }
      return null;
    },
    []
  );

  const handleResetSimulation = () => {
    setSimulationResult(null);
    setShockMap({});
  };

  const handleOpenShockWithNode = (nodeId: string) => {
    setShockInitialNodeId(nodeId);
    setIsShockModalOpen(true);
  };

  // 系統性風險榜：一鍵聚焦節點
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
    async (nodeId: string, shockPct: number, durationDays: number) => {
      setShockInitialNodeId(nodeId);
      const data = await handleRunSimulation(nodeId, shockPct, durationDays);
      if (data) {
        const target = nodes.find((n) => n.id === nodeId);
        if (target) setSelectedNode(target);
        const affectedIds = data.affected_nodes.slice(0, 12).map((a) => a.node_id);
        requestCameraFocus(affectedIds.length > 0 ? affectedIds : [nodeId]);
      }
    },
    [handleRunSimulation, nodes, requestCameraFocus]
  );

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
      <header className="h-14 bg-slate-900 border-b border-slate-800 px-4 flex items-center justify-between gap-2 shrink-0 z-30">
        <div className="flex items-center gap-2.5 shrink-0">
          <div className="w-8 h-8 rounded-lg bg-indigo-600 flex items-center justify-center text-white font-black shadow-md shadow-indigo-500/20">
            Ω
          </div>
          <div>
            <h1 className="text-sm font-bold text-slate-100 flex items-center gap-1.5">
              Tech Supply Chain Atlas
              <span className="text-[10px] font-mono px-1.5 py-0.2 rounded bg-indigo-950 text-indigo-400 border border-indigo-800">
                v2.0.0
              </span>
            </h1>
            <p className="text-[10px] text-slate-400">全球半導體與科技硬體 8 大層級全景圖譜</p>
          </div>
        </div>

        {/* 全域企業中英文搜尋列 */}
        <div ref={searchContainerRef} className="relative w-56 xl:w-64 hidden md:block">
          <div className="relative flex items-center">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 pointer-events-none" />
            <input
              type="text"
              placeholder="搜尋企業 / 代號 / 次產業..."
              value={searchQuery}
              onChange={(e) => {
                setSearchQuery(e.target.value);
                setIsSearchOpen(true);
              }}
              onFocus={() => setIsSearchOpen(true)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') setIsSearchOpen(false);
              }}
              className="w-full bg-slate-950/80 border border-slate-700/80 rounded-lg pl-8 pr-7 py-1 text-xs text-slate-200 placeholder-slate-500 focus:outline-none focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 transition-all"
            />
            {searchQuery && (
              <button
                onClick={() => {
                  setSearchQuery('');
                  setIsSearchOpen(false);
                }}
                className="absolute right-2 text-slate-500 hover:text-slate-300"
              >
                <X className="w-3 h-3" />
              </button>
            )}
          </div>

          {/* 搜尋結果下拉選單 */}
          {isSearchOpen && searchQuery.trim() && (
            <div className="absolute top-full left-0 right-0 mt-1.5 max-h-80 overflow-y-auto bg-slate-900 border border-slate-700 rounded-lg shadow-2xl z-50 divide-y divide-slate-800/60 backdrop-blur-md">
              {filteredSearchNodes.length === 0 ? (
                <div className="p-3 text-xs text-slate-500 text-center">
                  查無符合「{searchQuery}」之企業
                </div>
              ) : (
                filteredSearchNodes.map((n) => {
                  const names = formatNodeNames(n);
                  const ticker = n.financial_profile?.ticker || n.metadata?.ticker;
                  return (
                    <div
                      key={n.id}
                      onClick={() => handleSelectSearchResult(n)}
                      className="p-2 hover:bg-slate-800/80 cursor-pointer transition-all flex items-center justify-between group"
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
        <div className="flex items-center gap-1.5 xl:gap-2 shrink-0">
          {/* 1. 初學者模式 */}
          <button
            onClick={viewMode === 'BEGINNER_TOUR' ? handleCloseTour : handleStartTour}
            className={`flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-semibold transition-all border ${
              viewMode === 'BEGINNER_TOUR'
                ? 'bg-indigo-600 text-white border-indigo-500 shadow-md ring-2 ring-indigo-400/30'
                : 'bg-slate-800 hover:bg-slate-700 text-indigo-300 border-indigo-800/60'
            }`}
          >
            <GraduationCap className="w-3.5 h-3.5 text-indigo-300" />
            <span className="hidden xl:inline">
              {viewMode === 'BEGINNER_TOUR' ? '退出導覽' : '初學者導覽'}
            </span>
          </button>

          {/* 2. 求職者模式 */}
          <button
            onClick={handleStartCareerMode}
            className={`flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-semibold transition-all border ${
              viewMode === 'CAREER_NAVIGATOR'
                ? 'bg-emerald-600 text-white border-emerald-500 shadow-md ring-2 ring-emerald-400/30'
                : 'bg-slate-800 hover:bg-slate-700 text-emerald-300 border-emerald-800/60'
            }`}
          >
            <Briefcase className="w-3.5 h-3.5 text-emerald-300" />
            <span className="hidden xl:inline">
              {viewMode === 'CAREER_NAVIGATOR' ? '退出求職' : '求職導航'}
            </span>
          </button>

          {/* 3. 投資人模式 */}
          <button
            onClick={handleStartInvestorMode}
            className={`flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-semibold transition-all border ${
              viewMode === 'INVESTOR'
                ? 'bg-amber-600 text-white border-amber-500 shadow-md ring-2 ring-amber-400/30'
                : 'bg-slate-800 hover:bg-slate-700 text-amber-300 border-amber-800/60'
            }`}
          >
            <TrendingUp className="w-3.5 h-3.5 text-amber-300" />
            <span className="hidden xl:inline">
              {viewMode === 'INVESTOR' ? '退出投資' : '投資人透視'}
            </span>
          </button>

          <div className="h-4 w-px bg-slate-800 mx-0.5" />

          {/* 衝擊模擬狀態條 */}
          {simulationResult && (
            <div className="flex items-center gap-1.5 px-2 py-1 rounded-md bg-rose-950/80 border border-rose-800 text-rose-300 text-[11px]">
              <span className="flex items-center gap-1 font-semibold">
                <Zap className="w-3.5 h-3.5 text-rose-400 animate-pulse" />
                {(() => {
                  const tNames = formatNodeNames(simulationResult.trigger_node as any);
                  return (
                    <span>
                      {tNames.zhName} (-{simulationResult.shock_magnitude_pct}% · {simulationResult.duration_days || 90}d)
                    </span>
                  );
                })()}
              </span>
              <button
                onClick={handleResetSimulation}
                className="text-[10px] text-slate-400 hover:text-slate-100 underline ml-0.5"
              >
                清除
              </button>
            </div>
          )}

          {/* 系統性風險排行榜抽屜按鈕 */}
          <button
            onClick={() => setIsSystemicRiskOpen(true)}
            className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-amber-950/70 hover:bg-amber-900/80 text-amber-200 border border-amber-700/80 font-semibold text-xs transition-all shadow-sm"
            title="開啟全網系統性風險排行榜 (Systemic Risk Leaderboard)"
          >
            <Flame className="w-3.5 h-3.5 text-amber-400" />
            系統性風險榜
          </button>

          {/* 單點斷鏈衝擊模擬器按鈕 */}
          <button
            onClick={() => setIsShockModalOpen(true)}
            className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white font-semibold text-xs shadow-md shadow-rose-900/30 transition-all"
          >
            <Zap className="w-3.5 h-3.5" />
            斷鏈模擬
          </button>

          <div className="h-4 w-px bg-slate-800 mx-0.5 hidden sm:block" />

          {/* 節點與邊即時統計 */}
          <div className="hidden sm:flex items-center gap-2 text-xs text-slate-400">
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
        {/* 左欄：8 大層級階梯導航 + 32 次產業 HHI 集中度與卡脖子手風琴 */}
        <LayerNav
          layers={layers}
          selectedLayers={selectedLayers}
          selectedSubsectorId={selectedSubsector?.subsector_id ?? null}
          onToggleLayer={handleToggleLayer}
          onSelectAll={handleSelectAllLayers}
          onSelectSubsector={handleSelectSubsector}
        />

        {/* 中欄：模式停靠列 + React Flow 動態分層拓撲畫布 + 初學者導覽停靠區 (零重疊排版) */}
        <div className="flex-1 flex flex-col min-w-0 h-full overflow-hidden bg-slate-950">
          {/* 投資人模式頂部停靠列 */}
          {viewMode === 'INVESTOR' && (
            <InvestorBar
              selectedFilter={selectedInvestorFilter}
              onSelectFilter={setSelectedInvestorFilter}
              onClose={() => {
                setViewMode('EXPLORE');
                setSelectedInvestorFilter('ALL');
              }}
              matchingCount={matchingInvestorCount}
              totalCount={nodes.length}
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
              }}
              matchingCount={matchingMajorCount}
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
              activePropagationEdgeIds={simulationResult?.active_propagation_edge_ids}
              isCareerMode={viewMode === 'CAREER_NAVIGATOR'}
              selectedMajor={selectedMajor}
              isInvestorMode={viewMode === 'INVESTOR'}
              investorFilter={selectedInvestorFilter}
              isBeginnerTour={viewMode === 'BEGINNER_TOUR'}
              tourFeaturedNodeIds={activeTourStep?.featuredNodeIds || []}
              focusRequest={focusRequest}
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

        {/* 右欄：節點深度洞察側邊抽屜 (含次產業 HHI 與卡脖子瓶頸) */}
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
          />
        )}
      </div>

      {/* 斷鏈衝擊傳導模擬彈窗 */}
      <ShockModal
        isOpen={isShockModalOpen}
        onClose={() => setIsShockModalOpen(false)}
        nodes={nodes}
        initialNodeId={shockInitialNodeId}
        onRunSimulation={handleRunSimulation}
        activeSimulation={simulationResult}
        onResetSimulation={handleResetSimulation}
      />

      {/* 全網系統性風險排行榜滑出抽屜 */}
      <SystemicRiskDrawer
        isOpen={isSystemicRiskOpen}
        onClose={() => setIsSystemicRiskOpen(false)}
        onFocusNode={handleFocusNodeById}
        onSimulateNode={handleSimulateFromLeaderboard}
      />
    </div>
  );
}
