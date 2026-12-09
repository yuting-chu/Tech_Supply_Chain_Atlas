import React, { useState, useEffect } from 'react';
import { AtlasNode, ShockSimulationResponse } from '../../types/atlas';
import { formatNodeNames } from '../../utils/formatters';
import {
  Zap,
  X,
  TrendingDown,
  RotateCcw,
  Clock,
} from 'lucide-react';

interface ShockModalProps {
  isOpen: boolean;
  onClose: () => void;
  nodes: AtlasNode[];
  initialNodeId?: string;
  onRunSimulation: (
    nodeId: string,
    shockPct: number,
    durationDays: number
  ) => Promise<ShockSimulationResponse | null>;
  activeSimulation: ShockSimulationResponse | null;
  onResetSimulation: () => void;
}

const DURATION_PRESETS = [
  { days: 30, label: '30 天', hint: '短期庫存緩衝' },
  { days: 90, label: '90 天', hint: '單季基準衝擊' },
  { days: 180, label: '180 天', hint: '長期庫存耗盡' },
];

export const ShockModal: React.FC<ShockModalProps> = ({
  isOpen,
  onClose,
  nodes,
  initialNodeId,
  onRunSimulation,
  activeSimulation,
  onResetSimulation,
}) => {
  const [selectedNodeId, setSelectedNodeId] = useState<string>(
    initialNodeId || 'COMP_TSMC'
  );
  const [shockPct, setShockPct] = useState<number>(40);
  const [durationDays, setDurationDays] = useState<number>(90);
  const [loading, setLoading] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (initialNodeId) {
      setSelectedNodeId(initialNodeId);
    }
  }, [initialNodeId]);

  if (!isOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await onRunSimulation(selectedNodeId, shockPct, durationDays);
      if (!res) {
        setErrorMsg('衝擊模擬請求失敗，請確認後端 API 服務已啟動且參數在有效範圍內。');
      }
    } catch {
      setErrorMsg('衝擊模擬運算發生連線錯誤，請稍後再試。');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4">
      <div className="bg-slate-900 border border-slate-700 w-full max-w-3xl rounded-xl shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
        {/* Header */}
        <div className="p-4 border-b border-slate-800 bg-slate-950/80 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="p-1.5 rounded-lg bg-rose-950/80 border border-rose-800/80 text-rose-400">
              <Zap className="w-5 h-5 animate-pulse" />
            </div>
            <div>
              <h2 className="text-base font-bold text-slate-100 flex items-center gap-2">
                Ghosh 斷鏈衝擊與附加價值風險 (VAaR) 模擬器
                <span className="text-[10px] px-1.5 py-0.5 rounded bg-rose-900/60 text-rose-300 font-mono">
                  Ghosh + DIO + O-Ring
                </span>
              </h2>
              <p className="text-xs text-slate-400">
                結合真實存貨週轉天數 (DIO) 緩衝與 O-Ring 有界瓶頸合成，量化無偏附加價值損失與營業利益風險
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-1 hover:bg-slate-800 rounded-lg text-slate-400 hover:text-slate-200"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* 參數設定 Form */}
        <form onSubmit={handleSubmit} className="p-5 border-b border-slate-800 space-y-4 bg-slate-900/60">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            {/* 選擇衝擊源 */}
            <div>
              <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                1. 選擇外生衝擊源 (Trigger Node)
              </label>
              <select
                value={selectedNodeId}
                onChange={(e) => setSelectedNodeId(e.target.value)}
                className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-xs text-slate-100 focus:outline-none focus:border-rose-500"
              >
                {nodes.map((n) => {
                  const names = formatNodeNames(n);
                  return (
                    <option key={n.id} value={n.id}>
                      [L{n.layer_id}] {names.zhName} {names.enShort ? `(${names.enShort})` : ''} | {n.name_en}
                    </option>
                  );
                })}
              </select>
            </div>

            {/* 衝擊幅度拉桿 */}
            <div>
              <div className="flex items-center justify-between mb-1.5">
                <label className="text-xs font-semibold text-slate-300">
                  2. 產能中斷幅度 (Shock Magnitude)
                </label>
                <span className="text-xs font-mono font-bold text-rose-400 bg-rose-950/60 px-2 py-0.5 rounded border border-rose-800/60">
                  -{shockPct}%
                </span>
              </div>
              <input
                type="range"
                min="5"
                max="100"
                step="5"
                value={shockPct}
                onChange={(e) => setShockPct(Number(e.target.value))}
                className="w-full h-1.5 bg-slate-700 rounded-lg appearance-none cursor-pointer accent-rose-500"
              />
              <div className="flex justify-between text-[10px] text-slate-500 mt-1">
                <span>輕微中斷 (-5%)</span>
                <span>全面停擺 (-100%)</span>
              </div>
            </div>
          </div>

          {/* 3. 斷鏈持續天數 T_shock (存貨緩衝評估) */}
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label className="text-xs font-semibold text-slate-300 flex items-center gap-1.5">
                <Clock className="w-3.5 h-3.5 text-sky-400" />
                3. 斷鏈持續時間 T_shock (決定下游 DIO 存貨與在途交期緩衝耗盡程度)
              </label>
              <span className="text-xs font-mono font-bold text-sky-300">
                {durationDays} 天
              </span>
            </div>
            <div className="grid grid-cols-3 gap-2">
              {DURATION_PRESETS.map((preset) => {
                const active = durationDays === preset.days;
                return (
                  <button
                    key={preset.days}
                    type="button"
                    onClick={() => setDurationDays(preset.days)}
                    className={`px-3 py-2 rounded-lg border text-left transition-all ${
                      active
                        ? 'bg-sky-950/70 border-sky-500 text-sky-200 shadow-sm shadow-sky-900/40'
                        : 'bg-slate-950/60 border-slate-800 text-slate-400 hover:border-slate-700 hover:text-slate-200'
                    }`}
                  >
                    <div className="text-xs font-bold font-mono">{preset.label}</div>
                    <div className="text-[10px] opacity-80">{preset.hint}</div>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="flex items-center justify-end gap-3 pt-1">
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
          {activeSimulation ? (
            <>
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
                  <span className="text-lg font-bold font-mono text-amber-400">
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
                </div>
              </div>

              {/* 受害節點排名 */}
              <div>
                <h3 className="text-xs font-semibold text-slate-300 mb-2 flex items-center justify-between gap-1.5">
                  <span className="flex items-center gap-1.5">
                    <TrendingDown className="w-4 h-4 text-rose-400" />
                    各階下游受損企業明細 (無偏 VAaR / OPaR 部門隔離口徑)
                  </span>
                  {activeSimulation.spectral_radius !== undefined && (
                    <span className="text-[10px] font-mono text-slate-500">
                      ρ(T)={activeSimulation.spectral_radius}
                    </span>
                  )}
                </h3>
                <div className="space-y-1.5 max-h-60 overflow-y-auto pr-1">
                  {activeSimulation.affected_nodes.map((node) => {
                    const nNames = formatNodeNames(node);
                    const isInternal = node.entity_scope === 'INTERNAL_DIVISION';
                    const vaLoss = node.value_added_loss_bil ?? node.est_value_loss_bil ?? 0;
                    const opLoss = node.operating_profit_loss_bil ?? 0;
                    return (
                      <div
                        key={node.node_id}
                        className="p-2.5 bg-slate-950/60 border border-slate-800 rounded-lg flex items-center justify-between text-xs gap-2"
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <span
                            className={`font-mono text-[10px] px-1.5 py-0.5 rounded font-bold shrink-0 ${
                              node.is_trigger
                                ? 'bg-rose-950 text-rose-300 border border-rose-800'
                                : 'bg-slate-800 text-slate-400'
                            }`}
                          >
                            {node.is_trigger ? '衝擊源' : `Tier ${node.depth}`}
                          </span>
                          <div className="min-w-0">
                            <div className="font-semibold text-slate-200 flex items-center gap-1.5 flex-wrap">
                              <span>{nNames.zhName}</span>
                              {nNames.enShort && (
                                <span className="text-[11px] text-sky-400 font-mono">({nNames.enShort})</span>
                              )}
                              {node.entity_scope === 'BUSINESS_UNIT' && node.segment_revenue_ratio !== undefined && (
                                <span className="text-[9px] font-mono px-1 py-0.2 rounded bg-sky-950 text-sky-300 border border-sky-800">
                                  部門權重 {Math.round(node.segment_revenue_ratio * 100)}%
                                </span>
                              )}
                            </div>
                            <div className="text-[10px] text-slate-500 truncate">
                              L{node.layer_id} · 交期落後 {node.cumulative_lead_time_days} 天
                              {node.inventory_days !== undefined && ` · DIO ${node.inventory_days.toFixed(0)}天`}
                            </div>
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
            </>
          ) : (
            <div className="text-center py-10 text-slate-500 text-xs">
              請選擇衝擊源、中斷幅度與持續天數 (T_shock)，點擊「啟動連鎖衝擊傳導」量化全供應鏈無偏附加價值損失。
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
