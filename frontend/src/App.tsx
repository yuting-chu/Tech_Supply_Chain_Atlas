import React, { useState, useEffect, useMemo } from 'react';
import { LayerNav } from './components/LayerNav/LayerNav';
import { AtlasGraph } from './components/GraphView/AtlasGraph';
import { DetailPanel } from './components/DetailPanel/DetailPanel';
import { ShockModal } from './components/ShockModal/ShockModal';
import { BeginnerTour } from './components/BeginnerTour/BeginnerTour';
import { CareerBar } from './components/CareerNav/CareerBar';
import { InvestorBar } from './components/InvestorNav/InvestorBar';
import { BEGINNER_STEPS } from './data/beginnerSteps';
import { MajorCategory, MAJOR_CATEGORIES } from './data/careerData';
import { resolveNodeFinancialProfile } from './data/investorData';
import {
  Layer,
  AtlasNode,
  AtlasEdge,
  AffectedNode,
  ShockSimulationResponse,
  ViewMode,
  InvestorFilter,
} from './types/atlas';
import {
  Activity,
  Database,
  GitBranch,
  Sparkles,
  Zap,
  RotateCcw,
  GraduationCap,
  Briefcase,
  TrendingUp,
  Compass,
  Search,
  X,
} from 'lucide-react';
import { formatNodeNames } from './utils/formatters';

export default function App() {
  const [layers, setLayers] = useState<Layer[]>([]);
  const [selectedLayers, setSelectedLayers] = useState<number[]>([1, 2, 3, 4, 5, 6, 7, 8]);
  const [nodes, setNodes] = useState<AtlasNode[]>([]);
  const [edges, setEdges] = useState<AtlasEdge[]>([]);
  const [selectedNode, setSelectedNode] = useState<AtlasNode | null>(null);
  const [loading, setLoading] = useState(true);

  // 視角模式 (Explore / Beginner / Career / Investor)
  const [viewMode, setViewMode] = useState<ViewMode>('EXPLORE');

  // 衝擊模擬狀態
  const [isShockModalOpen, setIsShockModalOpen] = useState(false);
  const [simulationResult, setSimulationResult] = useState<ShockSimulationResponse | null>(null);
  const [shockMap, setShockMap] = useState<Record<string, AffectedNode>>({});
  const [shockInitialNodeId, setShockInitialNodeId] = useState<string>('COMP_TSMC');

  // 初學者導覽狀態
  const [tourStepIndex, setTourStepIndex] = useState(0);

  // 求職者模式狀態
  const [selectedMajor, setSelectedMajor] = useState<MajorCategory | 'ALL'>('ALL');

  // 投資人模式狀態
  const [selectedInvestorFilter, setSelectedInvestorFilter] = useState<InvestorFilter>('ALL');

  // 全域企業搜尋狀態
  const [searchQuery, setSearchQuery] = useState('');
  const [isSearchOpen, setIsSearchOpen] = useState(false);

  // 搜尋結果過濾 (支援中英簡稱、全名、股票代號)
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
          n.id.toLowerCase().includes(q)
        );
      })
      .slice(0, 8);
  }, [nodes, searchQuery]);

  const handleSelectSearchResult = (node: AtlasNode) => {
    setSelectedNode(node);
    if (!selectedLayers.includes(node.layer_id)) {
      setSelectedLayers((prev) => [...prev, node.layer_id]);
    }
    setSearchQuery('');
    setIsSearchOpen(false);
  };

  // 載入資料
  useEffect(() => {
    async function fetchData() {
      try {
        const [resLayers, resGraph] = await Promise.all([
          fetch('/api/v1/layers').then((r) => r.json()),
          fetch('/api/v1/graph').then((r) => r.json()),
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
            dependency_weight: e.dependency_weight,
            lead_time_days: e.lead_time_days,
            revenue_exposure_pct: e.revenue_exposure_pct,
            is_single_source: Boolean(e.is_single_source),
            qualitative_notes: e.qualitative_notes,
          }));
          setNodes(formattedNodes);
          setEdges(formattedEdges);
        }
      } catch (err) {
        console.warn('Backend API not responding, using offline seed fallback.', err);
      } finally {
        setLoading(false);
      }
    }
    fetchData();
  }, []);

  const handleToggleLayer = (layerId: number) => {
    setSelectedLayers((prev) =>
      prev.includes(layerId)
        ? prev.filter((id) => id !== layerId)
        : [...prev, layerId]
    );
  };

  const handleSelectAllLayers = () => {
    if (selectedLayers.length === layers.length) {
      setSelectedLayers([]);
    } else {
      setSelectedLayers(layers.map((l) => l.layer_id));
    }
  };

  // 初學者導覽控制
  const handleStartTour = () => {
    setViewMode('BEGINNER_TOUR');
    setTourStepIndex(0);
    const step = BEGINNER_STEPS[0];
    setSelectedLayers([step.layerId]);
    const firstNode = nodes.find((n) => n.id === step.featuredNodeIds[0]);
    if (firstNode) setSelectedNode(firstNode);
  };

  const handleTourStepChange = (newIndex: number) => {
    setTourStepIndex(newIndex);
    const step = BEGINNER_STEPS[newIndex];
    setSelectedLayers([step.layerId]);
    const firstNode = nodes.find((n) => n.id === step.featuredNodeIds[0]);
    if (firstNode) setSelectedNode(firstNode);
  };

  const handleCloseTour = () => {
    setViewMode('EXPLORE');
    setSelectedLayers([1, 2, 3, 4, 5, 6, 7, 8]);
  };

  // 求職者模式控制
  const handleStartCareerMode = () => {
    if (viewMode === 'CAREER_NAVIGATOR') {
      setViewMode('EXPLORE');
      setSelectedMajor('ALL');
      setSelectedLayers([1, 2, 3, 4, 5, 6, 7, 8]);
    } else {
      setViewMode('CAREER_NAVIGATOR');
      setSelectedMajor('ALL');
    }
  };

  // 計算當前選取科系之聘僱企業數
  const matchingMajorCount = useMemo(() => {
    if (selectedMajor === 'ALL') return nodes.length;
    return nodes.filter((n) => n.metadata?.hiring_majors?.includes(selectedMajor)).length;
  }, [nodes, selectedMajor]);

  const handleSelectMajor = (major: MajorCategory | 'ALL') => {
    setSelectedMajor(major);
    // 保持 8 大層級全部開啟，由畫布對符合聘僱科系之企業進行高亮與非匹配節點淡化
    setSelectedLayers([1, 2, 3, 4, 5, 6, 7, 8]);
  };

  // 投資人模式控制
  const handleStartInvestorMode = () => {
    if (viewMode === 'INVESTOR') {
      setViewMode('EXPLORE');
      setSelectedInvestorFilter('ALL');
      setSelectedLayers([1, 2, 3, 4, 5, 6, 7, 8]);
    } else {
      setViewMode('INVESTOR');
      setSelectedInvestorFilter('ALL');
    }
  };

  // 投資人模式匹配節點統計 (基於單一真相財務畫像)
  const matchingInvestorCount = useMemo(() => {
    if (selectedInvestorFilter === 'ALL') return nodes.length;
    return nodes.filter((n) => {
      const inv = resolveNodeFinancialProfile(n);
      if (!inv) return false;
      if (selectedInvestorFilter === 'HIGH_MARGIN') return inv.grossMarginPct >= 50;
      if (selectedInvestorFilter === 'CUSTOMER_CONCENTRATION') return Boolean(inv.highConcentrationCustomer);
      if (selectedInvestorFilter === 'GEOPOLITICAL_RISK') return inv.geopoliticalStatus !== 'CLEAN';
      return true;
    }).length;
  }, [nodes, selectedInvestorFilter]);

  // 衝擊模擬控制
  const handleRunSimulation = async (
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
        return data;
      }
    } catch (err) {
      console.error('Shock simulation failed', err);
    }
    return null;
  };

  const handleResetSimulation = () => {
    setSimulationResult(null);
    setShockMap({});
  };

  const handleOpenShockWithNode = (nodeId: string) => {
    setShockInitialNodeId(nodeId);
    setIsShockModalOpen(true);
  };

  const currentLayer = layers.find((l) => l.layer_id === selectedNode?.layer_id);
  const currentShockImpact = selectedNode ? shockMap[selectedNode.id] : undefined;

  return (
    <div className="flex flex-col h-screen w-screen bg-slate-950 overflow-hidden font-sans">
      {/* 頂部全域導航列 */}
      <header className="h-14 bg-slate-900 border-b border-slate-800 px-5 flex items-center justify-between shrink-0 z-30">
        <div className="flex items-center gap-3">
          <div className="w-8 h-8 rounded-lg bg-indigo-600 flex items-center justify-center text-white font-black shadow-md shadow-indigo-500/20">
            Ω
          </div>
          <div>
            <h1 className="text-sm font-bold text-slate-100 flex items-center gap-2">
              Tech Supply Chain Atlas
              <span className="text-[10px] font-mono px-1.5 py-0.2 rounded bg-indigo-950 text-indigo-400 border border-indigo-800">
                v1.0.0
              </span>
            </h1>
            <p className="text-[11px] text-slate-400">全球半導體與科技硬體 8 大層級全景圖譜</p>
          </div>
        </div>

        {/* 全域企業中英文搜尋列 */}
        <div className="relative w-64 max-w-xs hidden md:block">
          <div className="relative flex items-center">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 pointer-events-none" />
            <input
              type="text"
              placeholder="搜尋企業 / 代號 / 英文 (TSMC, 2330)..."
              value={searchQuery}
              onChange={(e) => {
                setSearchQuery(e.target.value);
                setIsSearchOpen(true);
              }}
              onFocus={() => setIsSearchOpen(true)}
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
            <div className="absolute top-full left-0 right-0 mt-1.5 max-h-72 overflow-y-auto bg-slate-900 border border-slate-800 rounded-lg shadow-2xl z-50 divide-y divide-slate-800/60 backdrop-blur-md">
              {filteredSearchNodes.length === 0 ? (
                <div className="p-3 text-xs text-slate-500 text-center">
                  查無符合「{searchQuery}」之企業
                </div>
              ) : (
                filteredSearchNodes.map((n) => {
                  const names = formatNodeNames(n);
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
                        {n.metadata?.ticker && (
                          <span className="text-[10px] font-mono px-1 py-0.2 rounded bg-slate-800 text-slate-400 border border-slate-700">
                            {n.metadata.ticker}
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

        {/* 三大客群模式切換器與工具列 */}
        <div className="flex items-center gap-2.5">
          {/* 1. 初學者模式 */}
          <button
            onClick={viewMode === 'BEGINNER_TOUR' ? handleCloseTour : handleStartTour}
            className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold transition-all border ${
              viewMode === 'BEGINNER_TOUR'
                ? 'bg-indigo-600 text-white border-indigo-500 shadow-md shadow-indigo-900/40 ring-2 ring-indigo-400/30'
                : 'bg-slate-800 hover:bg-slate-700 text-indigo-300 border-indigo-800/60'
            }`}
          >
            <GraduationCap className="w-3.5 h-3.5 text-indigo-300" />
            {viewMode === 'BEGINNER_TOUR' ? '退出導覽' : '🎓 初學者導覽'}
          </button>

          {/* 2. 求職者模式 */}
          <button
            onClick={handleStartCareerMode}
            className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold transition-all border ${
              viewMode === 'CAREER_NAVIGATOR'
                ? 'bg-emerald-600 text-white border-emerald-500 shadow-md shadow-emerald-900/40 ring-2 ring-emerald-400/30'
                : 'bg-slate-800 hover:bg-slate-700 text-emerald-300 border-emerald-800/60'
            }`}
          >
            <Briefcase className="w-3.5 h-3.5 text-emerald-300" />
            {viewMode === 'CAREER_NAVIGATOR' ? '退出求職' : '💼 求職導航'}
          </button>

          {/* 3. 投資人模式 */}
          <button
            onClick={handleStartInvestorMode}
            className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold transition-all border ${
              viewMode === 'INVESTOR'
                ? 'bg-amber-600 text-white border-amber-500 shadow-md shadow-amber-900/40 ring-2 ring-amber-400/30'
                : 'bg-slate-800 hover:bg-slate-700 text-amber-300 border-amber-800/60'
            }`}
          >
            <TrendingUp className="w-3.5 h-3.5 text-amber-300" />
            {viewMode === 'INVESTOR' ? '退出投資' : '📈 投資人透視'}
          </button>

          <div className="h-4 w-px bg-slate-800 mx-1" />

          {/* 衝擊模擬器狀態 */}
          {simulationResult && (
            <div className="flex items-center gap-2 px-2.5 py-1 rounded-md bg-rose-950/80 border border-rose-800 text-rose-300 text-xs">
              <span className="flex items-center gap-1 font-semibold">
                <Zap className="w-3.5 h-3.5 text-rose-400 animate-pulse" />
                {(() => {
                  const tNames = formatNodeNames(simulationResult.trigger_node as any);
                  return (
                    <span>
                      中斷: {tNames.zhName} {tNames.enShort ? `(${tNames.enShort})` : ''} (-{simulationResult.shock_magnitude_pct}% · {simulationResult.duration_days || 90}天)
                    </span>
                  );
                })()}
              </span>
              <button
                onClick={handleResetSimulation}
                className="text-[11px] text-slate-400 hover:text-slate-200 underline ml-1"
              >
                清除
              </button>
            </div>
          )}

          <button
            onClick={() => setIsShockModalOpen(true)}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white font-semibold text-xs shadow-md shadow-rose-900/30 transition-all"
          >
            <Zap className="w-3.5 h-3.5" />
            斷鏈衝擊模擬
          </button>

          <div className="h-4 w-px bg-slate-800 mx-1" />

          {/* 統計指標 */}
          <div className="flex items-center gap-2 text-xs text-slate-400">
            <div className="flex items-center gap-1">
              <Database className="w-3.5 h-3.5 text-indigo-400" />
              <span><strong className="text-slate-200 font-mono">{nodes.length}</strong></span>
            </div>
            <div className="flex items-center gap-1">
              <GitBranch className="w-3.5 h-3.5 text-emerald-400" />
              <span><strong className="text-slate-200 font-mono">{edges.length}</strong></span>
            </div>
          </div>
        </div>
      </header>

      {/* 核心三欄內容主體 */}
      <div className="flex-1 flex overflow-hidden relative">
        {/* 投資人模式浮動工具列 */}
        {viewMode === 'INVESTOR' && (
          <InvestorBar
            selectedFilter={selectedInvestorFilter}
            onSelectFilter={setSelectedInvestorFilter}
            onClose={() => setViewMode('EXPLORE')}
            matchingCount={matchingInvestorCount}
            totalCount={nodes.length}
          />
        )}

        {/* 求職導航浮動工具列 */}
        {viewMode === 'CAREER_NAVIGATOR' && (
          <CareerBar
            selectedMajor={selectedMajor}
            onSelectMajor={handleSelectMajor}
            onClose={() => setViewMode('EXPLORE')}
            matchingCount={matchingMajorCount}
          />
        )}

        {/* 左欄：8 大層級階梯導航 */}
        <LayerNav
          layers={layers}
          selectedLayers={selectedLayers}
          onToggleLayer={handleToggleLayer}
          onSelectAll={handleSelectAllLayers}
        />

        {/* 中欄：動態圖形視覺化拓撲畫布 */}
        <AtlasGraph
          nodes={nodes}
          edges={edges}
          selectedLayers={selectedLayers}
          selectedNode={selectedNode}
          onSelectNode={setSelectedNode}
          shockMap={shockMap}
          isCareerMode={viewMode === 'CAREER_NAVIGATOR'}
          selectedMajor={selectedMajor}
          isInvestorMode={viewMode === 'INVESTOR'}
          investorFilter={selectedInvestorFilter}
        />

        {/* 右欄：節點深度洞察側邊抽屜 */}
        {selectedNode && (
          <DetailPanel
            node={selectedNode}
            layer={currentLayer}
            edges={edges}
            allNodes={nodes}
            onClose={() => setSelectedNode(null)}
            onSelectNode={setSelectedNode}
            onTriggerShock={handleOpenShockWithNode}
            shockImpact={currentShockImpact}
            isCareerMode={viewMode === 'CAREER_NAVIGATOR'}
            selectedMajor={selectedMajor}
            isInvestorMode={viewMode === 'INVESTOR'}
          />
        )}

        {/* 初學者導覽浮動控制面板 */}
        {viewMode === 'BEGINNER_TOUR' && (
          <BeginnerTour
            currentStepIndex={tourStepIndex}
            onStepChange={handleTourStepChange}
            onClose={handleCloseTour}
            allNodes={nodes}
            onSelectNode={setSelectedNode}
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
    </div>
  );
}
