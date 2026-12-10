import React, { useState, useEffect, useMemo } from 'react';
import {
  AtlasNode,
  Layer,
  MarginBasis,
  ShockSimulationResponse,
} from '../../types/atlas';
import { formatNodeNames } from '../../utils/formatters';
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
} from 'lucide-react';

interface ShockModalProps {
  isOpen: boolean;
  onClose: () => void;
  nodes: AtlasNode[];
  layers?: Layer[];
  initialNodeId?: string;
  onRunSimulation: (
    nodeId: string,
    shockPct: number,
    durationDays: number,
    maxDepth: number,
    marginBasis: MarginBasis
  ) => Promise<ShockSimulationResponse | null>;
  activeSimulation: ShockSimulationResponse | null;
  activeMaxDepth?: number;
  onResetSimulation: () => void;
  onFocusNode?: (nodeId: string) => void;
}

const DURATION_PRESETS = [
  { days: 30, label: '30 天', hint: '短期庫存緩衝' },
  { days: 90, label: '90 天', hint: '單季基準衝擊' },
  { days: 180, label: '180 天', hint: '長期庫存耗盡' },
];

const DEPTH_OPTIONS = [1, 2, 3, 4, 5];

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

export const ShockModal: React.FC<ShockModalProps> = ({
  isOpen,
  onClose,
  nodes,
  layers = [],
  initialNodeId,
  onRunSimulation,
  activeSimulation,
  activeMaxDepth,
  onResetSimulation,
  onFocusNode,
}) => {
  const initialTargetId = initialNodeId || 'COMP_TSMC';
  const matchesInitialActive =
    activeSimulation !== null && activeSimulation.trigger_node.node_id === initialTargetId;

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
  const [loading, setLoading] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    const targetId = initialNodeId || 'COMP_TSMC';
    setSelectedNodeId(targetId);
    setErrorMsg(null);
    if (activeSimulation && activeSimulation.trigger_node.node_id === targetId) {
      setShockPct(activeSimulation.shock_magnitude_pct);
      setDurationDays(activeSimulation.duration_days);
      setMarginBasis(activeSimulation.margin_basis || 'ttm');
      if (activeMaxDepth !== undefined) {
        setMaxDepth(activeMaxDepth);
      }
    }
    // 僅在彈窗開啟或外部指定 initialNodeId 變更時同步表單，不覆寫使用者在彈窗內的編輯
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, initialNodeId]);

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

  const nodeMap = useMemo(
    () => new Map(nodes.map((n) => [n.id, n])),
    [nodes]
  );

  const layerNameMap = useMemo(
    () => new Map(layers.map((l) => [l.layer_id, `${l.code} · ${l.name_zh}`])),
    [layers]
  );

  // 依層級分組 101 家企業供 <optgroup> 顯示，並支援快速過濾搜尋與精確匹配回饋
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

    // 確保目前已選節點永遠保留在選單中，避免搜尋時受控 <select> 失配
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

  if (!isOpen) return null;

  const executeSimulation = async () => {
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

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    await executeSimulation();
  };

  const formatPathChain = (pathIds: string[]): string =>
    pathIds
      .map((pid) => {
        const ref = nodeMap.get(pid);
        if (!ref) return pid.replace(/^COMP_/, '');
        const names = formatNodeNames(ref);
        return names.enShort || names.zhName;
      })
      .join(' → ');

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
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="shock-modal-title"
        data-testid="shock-modal"
        onClick={(e) => e.stopPropagation()}
        className="bg-slate-900 border border-slate-700 w-full max-w-3xl rounded-xl shadow-2xl overflow-hidden flex flex-col max-h-[90vh]"
      >
        {/* Header */}
        <div className="p-4 border-b border-slate-800 bg-slate-950/80 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="p-1.5 rounded-lg bg-rose-950/80 border border-rose-800/80 text-rose-400">
              <Zap className="w-5 h-5 animate-pulse" />
            </div>
            <div>
              <h2
                id="shock-modal-title"
                className="text-base font-bold text-slate-100 flex items-center gap-2 flex-wrap"
              >
                Ghosh 斷鏈衝擊與附加價值風險 (VAaR) 模擬器
                <span className="text-[10px] px-1.5 py-0.5 rounded bg-rose-900/60 text-rose-300 font-mono">
                  Comonotonic Ghosh + 5-Channel DIO
                </span>
              </h2>
              <p className="text-xs text-slate-400">
                結合 5 大實體/會計傳導通道、共單調 Pareto 瓶頸波前與同次產業 CES 替代，量化無偏 VAaR 與 OPaR
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="關閉衝擊模擬器"
            className="p-1 hover:bg-slate-800 rounded-lg text-slate-400 hover:text-slate-200"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* 參數設定 Form */}
        <form onSubmit={handleSubmit} className="p-4 border-b border-slate-800 space-y-3.5 bg-slate-900/60">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            {/* 1. 選擇衝擊源 (含快篩與 8 層 <optgroup>) */}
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
                          {names.zhName} {names.enShort ? `(${names.enShort})` : ''} — {n.name_en}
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
                  <label htmlFor="shock-pct-range" className="text-xs font-semibold text-slate-300">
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

              {/* 最大傳導階數 max_depth */}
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

          {/* 3. 斷鏈持續天數 + 4. 利潤率口徑切換 */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div>
              <div className="flex items-center justify-between mb-1">
                <span className="text-xs font-semibold text-slate-300 flex items-center gap-1">
                  <Clock className="w-3.5 h-3.5 text-sky-400" />
                  3. 斷鏈持續天數 (T_shock)
                </span>
                <span className="text-xs font-mono font-bold text-sky-300">{durationDays} 天</span>
              </div>
              <div className="grid grid-cols-3 gap-1.5">
                {DURATION_PRESETS.map((preset) => {
                  const active = durationDays === preset.days;
                  return (
                    <button
                      key={preset.days}
                      type="button"
                      onClick={() => setDurationDays(preset.days)}
                      className={`px-2 py-1.5 rounded-lg border text-left transition-all ${
                        active
                          ? 'bg-sky-950/70 border-sky-500 text-sky-200 shadow-sm shadow-sky-900/40'
                          : 'bg-slate-950/60 border-slate-800 text-slate-400 hover:border-slate-700 hover:text-slate-200'
                      }`}
                    >
                      <div className="text-xs font-bold font-mono">{preset.label}</div>
                      <div className="text-[9px] opacity-80">{preset.hint}</div>
                    </button>
                  );
                })}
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
            {activeSimulation && (
              <button
                type="button"
                onClick={onResetSimulation}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-700 hover:bg-slate-800 text-xs text-slate-300"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                重置模擬
              </button>
            )}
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

        {/* 模擬報告結果展示 */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {errorMsg && (
            <div className="p-3 rounded-lg bg-rose-950/60 border border-rose-700/80 text-xs text-rose-300">
              {errorMsg}
            </div>
          )}

          {/* 過期結果不匹配警示條 (當切換目標節點或修改幅度/天數/階數/利潤率口徑但尚未重算時) */}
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
                      {marginBasis === 'through_the_cycle' ? 'TTC' : 'TTM'}），下方仍顯示前次條件結果，請重新計算以更新。
                    </>
                  )}
                </span>
              </div>
              <button
                type="button"
                disabled={loading}
                onClick={executeSimulation}
                className="px-2.5 py-1 rounded-md bg-amber-600 hover:bg-amber-500 text-white font-semibold text-[11px] shrink-0 transition-colors disabled:opacity-50"
              >
                立即重算 {selectedNodeObj ? formatNodeNames(selectedNodeObj).enShort || formatNodeNames(selectedNodeObj).zhName : ''}
              </button>
            </div>
          )}

          {activeSimulation ? (
            <div className={isStaleSimulation ? 'opacity-55 transition-opacity space-y-4' : 'space-y-4'}>
              {/* 核心計量指標統計 */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div className="bg-slate-950/80 border border-slate-800 p-3 rounded-lg text-center">
                  <span className="text-[10px] text-slate-400 block mb-0.5">波及下游實體</span>
                  <span className="text-lg font-bold font-mono text-rose-400">
                    {activeSimulation.affected_count - 1} 家
                  </span>
                </div>
                <div className="bg-slate-950/80 border border-slate-800 p-3 rounded-lg text-center">
                  <span className="text-[10px] text-slate-400 block mb-0.5">無偏附加價值損失 (VAaR)</span>
                  <span
                    data-testid="shock-total-vaar"
                    className="text-lg font-bold font-mono text-amber-400"
                  >
                    ${activeSimulation.total_value_added_loss_bil.toFixed(2)} B
                  </span>
                  {activeSimulation.spillover_value_added_loss_bil !== undefined && (
                    <span className="text-[9px] font-mono text-slate-400 block">
                      外溢 ${activeSimulation.spillover_value_added_loss_bil.toFixed(2)}B · 自有 ${(activeSimulation.own_value_added_loss_bil ?? 0).toFixed(2)}B
                    </span>
                  )}
                </div>
                <div className="bg-slate-950/80 border border-slate-800 p-3 rounded-lg text-center">
                  <span className="text-[10px] text-slate-400 block mb-0.5">營業利益 / 營收風險</span>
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
                    {activeSimulation.margin_basis === 'through_the_cycle' ? '跨景氣均值 (TTC)' : '4Q GAAP TTM'}
                  </span>
                </div>
              </div>

              {/* Ghosh 矩陣診斷列 */}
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

              {/* 各層級受衝擊分佈 (layer_summary) */}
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
                          <span className="text-rose-400 font-bold">均 -{ls.avg_severity_pct}%</span>
                          <span className="text-amber-400">
                            ${(ls.value_added_loss_bil ?? 0).toFixed(2)}B
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* 受害節點排名 (可點擊聚焦至畫布 + 因果瓶頸路徑) */}
              <div>
                <h3 className="text-xs font-semibold text-slate-300 mb-2 flex items-center justify-between gap-1.5">
                  <span className="flex items-center gap-1.5">
                    <TrendingDown className="w-4 h-4 text-rose-400" />
                    各階下游受損企業明細 (點擊任一列即可聚焦畫布節點)
                  </span>
                </h3>
                <div className="space-y-1.5 max-h-64 overflow-y-auto pr-1">
                  {activeSimulation.affected_nodes.map((node) => {
                    const nNames = formatNodeNames(node);
                    const isInternal = node.entity_scope === 'INTERNAL_DIVISION';
                    const vaLoss = node.value_added_loss_bil ?? node.est_value_loss_bil ?? 0;
                    const opLoss = node.operating_profit_loss_bil ?? 0;
                    const pathChain = node.path && node.path.length > 1 ? formatPathChain(node.path) : null;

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
                                <span className="text-[11px] text-sky-400 font-mono">({nNames.enShort})</span>
                              )}
                              {node.entity_scope === 'BUSINESS_UNIT' && node.segment_revenue_ratio !== undefined && (
                                <span className="text-[9px] font-mono px-1 py-0.2 rounded bg-sky-950 text-sky-300 border border-sky-800">
                                  部門權重 {Math.round(node.segment_revenue_ratio * 100)}%
                                </span>
                              )}
                              <Crosshair className="w-3 h-3 text-slate-600 group-hover:text-sky-400 transition-colors" />
                            </div>
                            <div className="text-[10px] text-slate-500 truncate">
                              L{node.layer_id} · 交期落後 {node.cumulative_lead_time_days} 天
                              {node.inventory_days !== undefined && ` · DIO ${node.inventory_days.toFixed(0)}天`}
                            </div>
                            {pathChain && (
                              <div
                                data-testid="affected-node-path"
                                className="text-[10px] font-mono text-indigo-300/90 truncate mt-0.5"
                                title={`主導瓶頸傳導鏈: ${pathChain}`}
                              >
                                鏈路: {pathChain}
                              </div>
                            )}
                          </div>
                        </div>
                        <div className="flex items-center gap-3 font-mono shrink-0">
                          <span className="text-rose-400 font-bold">
                            -{node.severity_pct}%
                          </span>
                          {isInternal ? (
                            <span className="text-sky-400 text-[10px]" title="內部部門不重複計入母公司附加價值">
                              $0 (內部隔離)
                            </span>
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
            <div className="text-center py-10 text-slate-500 text-xs">
              請選擇衝擊源、中斷幅度、傳導階數、持續天數 (T_shock) 與利潤率口徑，點擊「啟動連鎖衝擊傳導」量化全供應鏈無偏附加價值損失。
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
