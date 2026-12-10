import React, { useState, useEffect, useMemo } from 'react';
import { MarginBasis, SystemicRiskEntry } from '../../types/atlas';
import { formatNodeNames } from '../../utils/formatters';
import {
  X,
  Flame,
  Zap,
  Crosshair,
  Clock,
  RefreshCw,
  Search,
  AlertTriangle,
  BarChart3,
  Activity,
} from 'lucide-react';

interface SystemicRiskDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  onFocusNode: (nodeId: string) => void;
  onSimulateNode: (
    nodeId: string,
    shockPct: number,
    durationDays: number,
    marginBasis: MarginBasis
  ) => Promise<boolean>;
}

const LAYER_BADGE_COLORS: Record<number, string> = {
  1: 'bg-blue-950/80 text-blue-300 border-blue-700/70',
  2: 'bg-cyan-950/80 text-cyan-300 border-cyan-700/70',
  3: 'bg-emerald-950/80 text-emerald-300 border-emerald-700/70',
  4: 'bg-amber-950/80 text-amber-300 border-amber-700/70',
  5: 'bg-rose-950/80 text-rose-300 border-rose-700/70',
  6: 'bg-violet-950/80 text-violet-300 border-violet-700/70',
  7: 'bg-pink-950/80 text-pink-300 border-pink-700/70',
  8: 'bg-indigo-950/80 text-indigo-300 border-indigo-700/70',
};

const DURATION_OPTIONS = [
  { days: 30, label: '30 天', hint: '短期緩衝' },
  { days: 90, label: '90 天', hint: '單季基準' },
  { days: 180, label: '180 天', hint: '長期斷鏈' },
];

const SHOCK_OPTIONS = [25, 50, 75, 100];

// 模組級用戶端回應快取 (以 shockPct|durationDays|marginBasis 為鍵，重開抽屜零重複請求)
const systemicRiskClientCache = new Map<string, SystemicRiskEntry[]>();

export const SystemicRiskDrawer: React.FC<SystemicRiskDrawerProps> = ({
  isOpen,
  onClose,
  onFocusNode,
  onSimulateNode,
}) => {
  const [durationDays, setDurationDays] = useState<number>(90);
  const [shockPct, setShockPct] = useState<number>(50);
  const [marginBasis, setMarginBasis] = useState<MarginBasis>('ttm');
  const [layerFilter, setLayerFilter] = useState<number | 'ALL'>('ALL');
  const [query, setQuery] = useState<string>('');
  const [rankings, setRankings] = useState<SystemicRiskEntry[]>([]);
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [simError, setSimError] = useState<string | null>(null);
  const [simulatingId, setSimulatingId] = useState<string | null>(null);
  const [refreshNonce, setRefreshNonce] = useState<number>(0);

  const currentCacheKey = `${shockPct}|${durationDays}|${marginBasis}`;
  const cachedRankings =
    refreshNonce === 0 ? systemicRiskClientCache.get(currentCacheKey) : undefined;
  const activeRankings =
    cachedRankings ?? (loadedKey === currentCacheKey ? rankings : []);
  const isDisplayLoading =
    loading || (!fetchError && !cachedRankings && loadedKey !== currentCacheKey);

  // Escape 鍵關閉抽屜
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

  useEffect(() => {
    if (!isOpen) return;
    if (refreshNonce === 0 && systemicRiskClientCache.has(currentCacheKey)) {
      setRankings(systemicRiskClientCache.get(currentCacheKey)!);
      setLoadedKey(currentCacheKey);
      setFetchError(null);
      setLoading(false);
      return;
    }

    const controller = new AbortController();
    async function loadRankings() {
      setLoading(true);
      setFetchError(null);
      try {
        const res = await fetch(
          `/api/v1/simulate/systemic-risk?shock_pct=${shockPct}&duration_days=${durationDays}&max_depth=5&margin_basis=${marginBasis}`,
          {
            signal: controller.signal,
            cache: refreshNonce > 0 ? 'no-cache' : 'default',
          }
        );
        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }
        const json = await res.json();
        if (Array.isArray(json?.data)) {
          systemicRiskClientCache.set(currentCacheKey, json.data);
          setRankings(json.data);
          setLoadedKey(currentCacheKey);
        } else {
          throw new Error('回傳格式異常');
        }
      } catch (err: any) {
        if (err?.name === 'AbortError') return;
        setFetchError(`無法載入全網系統性風險排行 (${err?.message || '網路錯誤'})`);
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      }
    }
    loadRankings();
    return () => controller.abort();
  }, [isOpen, currentCacheKey, durationDays, shockPct, marginBasis, refreshNonce]);

  const maxSpillover = useMemo(() => {
    if (activeRankings.length === 0) return 1;
    return Math.max(
      ...activeRankings.map((r) => r.spillover_value_added_loss_bil ?? r.systemic_value_added_loss_bil ?? 0),
      1
    );
  }, [activeRankings]);

  // 保留全域排名索引，篩選層級或關鍵字時仍顯示真實全網名次
  const indexedRankings = useMemo(
    () => activeRankings.map((entry, idx) => ({ entry, globalRank: idx + 1 })),
    [activeRankings]
  );

  const filteredRankings = useMemo(() => {
    const q = query.trim().toLowerCase();
    return indexedRankings.filter(({ entry }) => {
      if (layerFilter !== 'ALL' && entry.layer_id !== layerFilter) return false;
      if (!q) return true;
      return (
        entry.name_zh.toLowerCase().includes(q) ||
        entry.name_en.toLowerCase().includes(q) ||
        entry.short_en.toLowerCase().includes(q) ||
        entry.node_id.toLowerCase().includes(q)
      );
    });
  }, [indexedRankings, layerFilter, query]);

  if (!isOpen) return null;

  const handleSimulateClick = async (nodeId: string) => {
    if (simulatingId !== null) return;
    setSimulatingId(nodeId);
    setSimError(null);
    try {
      const ok = await onSimulateNode(nodeId, shockPct, durationDays, marginBasis);
      if (ok) {
        onClose();
      } else {
        setSimError('衝擊模擬請求失敗，請確認後端服務運作正常後再試。');
      }
    } catch {
      setSimError('衝擊模擬發生連線異常，請稍後再試。');
    } finally {
      setSimulatingId(null);
    }
  };

  const handleForceRefresh = () => {
    const cacheKey = `${shockPct}|${durationDays}|${marginBasis}`;
    systemicRiskClientCache.delete(cacheKey);
    setSimError(null);
    setRefreshNonce((n) => n + 1);
  };

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/60 backdrop-blur-[2px]">
      {/* 背景點擊關閉 */}
      <div className="flex-1" onClick={onClose} />

      {/* 右側滑出式排行榜抽屜 */}
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="systemic-risk-drawer-title"
        data-testid="systemic-risk-drawer"
        data-loaded-key={cachedRankings ? currentCacheKey : loadedKey || ''}
        className="w-full max-w-xl bg-slate-900 border-l border-slate-700/90 h-full flex flex-col shadow-2xl"
      >
        {/* 頂部 Header */}
        <div className="p-4 border-b border-slate-800 bg-slate-950/90 flex items-start justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <div className="p-2 rounded-lg bg-gradient-to-br from-rose-950 to-amber-950 border border-rose-700/70 text-rose-400">
              <Flame className="w-5 h-5" />
            </div>
            <div>
              <h2
                id="systemic-risk-drawer-title"
                className="text-base font-bold text-slate-100 flex items-center gap-2"
              >
                全網系統性風險排行榜
                <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-rose-950 text-rose-300 border border-rose-800">
                  VAaR / OPaR Live
                </span>
              </h2>
              <p className="text-[11px] text-slate-400 mt-0.5">
                遍歷全網 {activeRankings.length || '—'} 家企業執行共單調瓶頸 + 分通道 DIO 斷鏈傳導，按<strong className="text-amber-300">下游外溢附加價值風險 (Spillover VAaR)</strong> 排序
              </p>
            </div>
          </div>
          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={handleForceRefresh}
              disabled={loading}
              className="p-1.5 hover:bg-slate-800 rounded-lg text-slate-400 hover:text-slate-100 disabled:opacity-40"
              title="重新計算並更新快取"
              aria-label="重新整理排行榜"
            >
              <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            </button>
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 hover:bg-slate-800 rounded-lg text-slate-400 hover:text-slate-100"
              title="關閉排行榜 (Esc)"
              aria-label="關閉排行榜"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* 參數控制區 (持續天數 + 衝擊幅度 + 利潤率口徑 + 層級與搜尋篩選) */}
        <div className="p-3.5 border-b border-slate-800 bg-slate-900/90 space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {/* 斷鏈持續天數 T_shock */}
            <div>
              <div className="text-[11px] font-semibold text-slate-300 mb-1.5 flex items-center gap-1">
                <Clock className="w-3.5 h-3.5 text-sky-400" />
                斷鏈持續期間 (T_shock)
              </div>
              <div className="grid grid-cols-3 gap-1.5">
                {DURATION_OPTIONS.map((opt) => {
                  const active = durationDays === opt.days;
                  return (
                    <button
                      key={opt.days}
                      type="button"
                      onClick={() => {
                        setSimError(null);
                        setRefreshNonce(0);
                        setDurationDays(opt.days);
                      }}
                      className={`px-2 py-1.5 rounded-lg border text-center transition-all ${
                        active
                          ? 'bg-sky-950/80 border-sky-500 text-sky-200 shadow-sm'
                          : 'bg-slate-950/70 border-slate-800 text-slate-400 hover:border-slate-700 hover:text-slate-200'
                      }`}
                    >
                      <div className="text-xs font-bold font-mono">{opt.label}</div>
                      <div className="text-[9px] opacity-75">{opt.hint}</div>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* 外生衝擊幅度 */}
            <div>
              <div className="text-[11px] font-semibold text-slate-300 mb-1.5 flex items-center justify-between">
                <span className="flex items-center gap-1">
                  <Zap className="w-3.5 h-3.5 text-rose-400" />
                  外生衝擊幅度
                </span>
                <span className="font-mono text-rose-400 font-bold">-{shockPct}%</span>
              </div>
              <div className="grid grid-cols-4 gap-1.5">
                {SHOCK_OPTIONS.map((pct) => {
                  const active = shockPct === pct;
                  return (
                    <button
                      key={pct}
                      type="button"
                      onClick={() => {
                        setSimError(null);
                        setRefreshNonce(0);
                        setShockPct(pct);
                      }}
                      className={`py-2 rounded-lg border text-xs font-mono font-bold transition-all ${
                        active
                          ? 'bg-rose-950/80 border-rose-500 text-rose-200 shadow-sm'
                          : 'bg-slate-950/70 border-slate-800 text-slate-400 hover:border-slate-700 hover:text-slate-200'
                      }`}
                    >
                      -{pct}%
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          {/* 利潤率評估口徑切換 (TTM vs Through-the-Cycle) */}
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <span className="text-[11px] font-semibold text-slate-300 flex items-center gap-1">
              <Activity className="w-3.5 h-3.5 text-emerald-400" />
              利潤率基準:
            </span>
            <div className="grid grid-cols-2 gap-1.5 flex-1 max-w-sm">
              <button
                type="button"
                data-testid="drawer-margin-ttm"
                onClick={() => {
                  setSimError(null);
                  setRefreshNonce(0);
                  setMarginBasis('ttm');
                }}
                className={`px-2.5 py-1 rounded-md border text-[11px] font-semibold transition-all ${
                  marginBasis === 'ttm'
                    ? 'bg-emerald-950/80 border-emerald-500 text-emerald-200'
                    : 'bg-slate-950/70 border-slate-800 text-slate-400 hover:text-slate-200'
                }`}
              >
                TTM (最新四季)
              </button>
              <button
                type="button"
                data-testid="drawer-margin-ttc"
                onClick={() => {
                  setSimError(null);
                  setRefreshNonce(0);
                  setMarginBasis('through_the_cycle');
                }}
                className={`px-2.5 py-1 rounded-md border text-[11px] font-semibold transition-all ${
                  marginBasis === 'through_the_cycle'
                    ? 'bg-amber-950/80 border-amber-500 text-amber-200'
                    : 'bg-slate-950/70 border-slate-800 text-slate-400 hover:text-slate-200'
                }`}
              >
                Through-the-Cycle (跨景氣均值)
              </button>
            </div>
          </div>

          {/* 層級快篩 + 搜尋 */}
          <div className="flex flex-wrap items-center gap-1.5 justify-between">
            <div className="flex items-center gap-1 flex-wrap">
              <button
                type="button"
                onClick={() => setLayerFilter('ALL')}
                className={`px-2 py-0.5 rounded text-[10px] font-mono border transition-colors ${
                  layerFilter === 'ALL'
                    ? 'bg-indigo-600 text-white border-indigo-500 font-bold'
                    : 'bg-slate-950 text-slate-400 border-slate-800 hover:text-slate-200'
                }`}
              >
                全部
              </button>
              {[1, 2, 3, 4, 5, 6, 7, 8].map((lid) => (
                <button
                  key={lid}
                  type="button"
                  onClick={() => setLayerFilter(lid)}
                  className={`px-1.5 py-0.5 rounded text-[10px] font-mono border transition-colors ${
                    layerFilter === lid
                      ? 'bg-indigo-600 text-white border-indigo-500 font-bold'
                      : 'bg-slate-950 text-slate-400 border-slate-800 hover:text-slate-200'
                  }`}
                >
                  L{lid}
                </button>
              ))}
            </div>

            <div className="relative flex-1 min-w-[160px]">
              <Search className="w-3 h-3 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="篩選企業排名..."
                className="w-full bg-slate-950 border border-slate-800 rounded-md pl-7 pr-2 py-1 text-[11px] text-slate-200 placeholder-slate-500 focus:outline-none focus:border-indigo-500"
              />
            </div>
          </div>
        </div>

        {/* 排行清單主體 */}
        <div className="flex-1 overflow-y-auto p-3.5 space-y-2">
          {simError && (
            <div
              data-testid="systemic-sim-error-banner"
              className="p-3 rounded-xl bg-rose-950/60 border border-rose-700/80 text-xs text-rose-200 flex items-center justify-between gap-2"
            >
              <div className="flex items-start gap-2 min-w-0">
                <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                <span>{simError}</span>
              </div>
              <button
                type="button"
                onClick={() => setSimError(null)}
                aria-label="關閉錯誤提示"
                className="p-1 rounded hover:bg-rose-900/60 text-rose-300 hover:text-white shrink-0"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {isDisplayLoading ? (
            <div className="py-16 flex flex-col items-center justify-center gap-2.5 text-slate-400 text-xs">
              <RefreshCw className="w-6 h-6 text-indigo-400 animate-spin" />
              <span>
                正在即時求解全供應鏈 {durationDays} 天 / -{shockPct}% (
                {marginBasis === 'ttm' ? 'TTM' : 'Through-the-Cycle'}) 系統性衝擊矩陣...
              </span>
            </div>
          ) : fetchError ? (
            <div
              data-testid="systemic-fetch-error"
              className="p-4 rounded-xl bg-rose-950/50 border border-rose-800 text-xs text-rose-300 flex items-center justify-between gap-3"
            >
              <div className="flex items-start gap-2 min-w-0">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{fetchError}</span>
              </div>
              <button
                type="button"
                onClick={handleForceRefresh}
                className="px-2.5 py-1 rounded-md bg-slate-800 hover:bg-slate-700 text-slate-100 border border-slate-700 text-[11px] font-semibold shrink-0 transition-colors"
              >
                重試載入
              </button>
            </div>
          ) : filteredRankings.length === 0 ? (
            <div className="py-12 text-center text-xs text-slate-500">
              無符合篩選條件的企業節點
            </div>
          ) : (
            filteredRankings.map(({ entry, globalRank }) => {
              const names = formatNodeNames(entry);
              const spilloverVa = entry.spillover_value_added_loss_bil ?? entry.systemic_value_added_loss_bil;
              const ownVa = entry.own_value_added_loss_bil ?? 0;
              const revAtRisk = entry.systemic_revenue_at_risk_bil;
              const barPct = Math.max(
                (spilloverVa / maxSpillover) * 100,
                spilloverVa > 0 ? 2 : 0
              );
              const rankBadge =
                globalRank === 1
                  ? 'bg-amber-500/20 text-amber-300 border-amber-500/80'
                  : globalRank === 2
                  ? 'bg-slate-300/20 text-slate-200 border-slate-400/70'
                  : globalRank === 3
                  ? 'bg-orange-500/20 text-orange-300 border-orange-600/70'
                  : 'bg-slate-950 text-slate-400 border-slate-800';

              return (
                <div
                  key={entry.node_id}
                  data-testid={`systemic-rank-row-${globalRank}`}
                  className="p-3 rounded-xl bg-slate-950/75 border border-slate-800 hover:border-slate-700 transition-all space-y-2"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-start gap-2.5 min-w-0">
                      <span
                        className={`w-8 h-7 rounded-lg border font-mono text-xs font-black flex items-center justify-center shrink-0 ${rankBadge}`}
                      >
                        #{globalRank}
                      </span>
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="text-xs font-bold text-slate-100">
                            {names.zhName}
                          </span>
                          {names.enShort && (
                            <span className="text-[11px] font-mono text-sky-400">
                              ({names.enShort})
                            </span>
                          )}
                          <span
                            className={`text-[9px] font-mono px-1.5 py-0.5 rounded border font-bold ${
                              LAYER_BADGE_COLORS[entry.layer_id] || 'bg-slate-800 text-slate-300 border-slate-700'
                            }`}
                          >
                            L{entry.layer_id}
                          </span>
                          {entry.entity_scope === 'INTERNAL_DIVISION' && (
                            <span className="text-[9px] font-mono px-1 py-0.5 rounded bg-sky-950 text-sky-300 border border-sky-800">
                              內部隔離
                            </span>
                          )}
                          {entry.entity_scope === 'BUSINESS_UNIT' && (
                            <span className="text-[9px] font-mono px-1 py-0.5 rounded bg-indigo-950 text-indigo-300 border border-indigo-800">
                              部門口徑
                            </span>
                          )}
                        </div>
                        <div className="text-[10px] text-slate-500 truncate mt-0.5">
                          {entry.name_en} · 波及下游{' '}
                          <strong className="text-slate-300 font-mono">
                            {entry.downstream_affected_count}
                          </strong>{' '}
                          家 (Tier {entry.max_depth})
                        </div>
                      </div>
                    </div>

                    {/* 外溢 VAaR / 自有 VAaR / 營收風險數值 */}
                    <div className="text-right font-mono shrink-0">
                      <div className="text-sm font-black text-amber-400 leading-tight" title="下游外溢附加價值損失 (Spillover VAaR)">
                        外溢 ${spilloverVa.toFixed(2)}B
                      </div>
                      <div className="text-[10px] text-slate-400">
                        自有 ${ownVa.toFixed(2)}B · 總計 ${entry.systemic_value_added_loss_bil.toFixed(2)}B
                      </div>
                      <div className="text-[9px] text-rose-300">
                        OPaR ${entry.systemic_operating_profit_loss_bil.toFixed(2)}B
                        {revAtRisk !== undefined && ` · RevRisk $${revAtRisk.toFixed(1)}B`}
                      </div>
                    </div>
                  </div>

                  {/* VAaR 相對視覺化長條圖 */}
                  <div className="w-full h-1.5 rounded-full bg-slate-800/90 overflow-hidden">
                    <div
                      className={`h-full rounded-full transition-all ${
                        globalRank <= 3
                          ? 'bg-gradient-to-r from-rose-500 via-orange-500 to-amber-400'
                          : globalRank <= 10
                          ? 'bg-gradient-to-r from-amber-500 to-orange-400'
                          : 'bg-indigo-500/80'
                      }`}
                      style={{ width: `${barPct}%` }}
                    />
                  </div>

                  {/* 操作按鈕 */}
                  <div className="flex items-center justify-end gap-2 pt-0.5">
                    <button
                      type="button"
                      onClick={() => {
                        onFocusNode(entry.node_id);
                        onClose();
                      }}
                      className="flex items-center gap-1 px-2.5 py-1 rounded-md bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 text-[11px] font-medium transition-colors"
                    >
                      <Crosshair className="w-3 h-3 text-sky-400" />
                      聚焦節點
                    </button>
                    <button
                      type="button"
                      disabled={simulatingId !== null}
                      onClick={() => handleSimulateClick(entry.node_id)}
                      className="flex items-center gap-1 px-2.5 py-1 rounded-md bg-rose-950/80 hover:bg-rose-600 text-rose-200 hover:text-white border border-rose-700/80 text-[11px] font-semibold transition-colors disabled:opacity-50"
                    >
                      <Zap className="w-3 h-3" />
                      {simulatingId === entry.node_id ? '模擬中...' : '模擬此節點衝擊'}
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* 底部口徑說明 */}
        <div className="p-3 border-t border-slate-800 bg-slate-950/80 text-[10px] text-slate-400 flex items-center justify-between gap-2">
          <span className="flex items-center gap-1.5">
            <BarChart3 className="w-3.5 h-3.5 text-amber-400 shrink-0" />
            <span>
              預設按外溢 VAaR 排序 ({marginBasis === 'ttm' ? '4Q TTM' : '3Y-4Y 跨景氣均值'})，已隔離內部部門與非半導體營收
            </span>
          </span>
          <span className="font-mono text-slate-500 shrink-0">
            顯示 {filteredRankings.length}/{activeRankings.length}
          </span>
        </div>
      </div>
    </div>
  );
};
