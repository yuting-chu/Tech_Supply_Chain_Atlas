import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AtlasNode,
  Layer,
  MarginBasis,
  PortfolioChokepointEntry,
  PortfolioHoldingInput,
  PortfolioPreset,
  PortfolioXRayResponse,
} from '../../types/atlas';
import { formatNodeNames, getHHIBadgeStyle } from '../../utils/formatters';
import {
  buildPortfolioXRayCsv,
  buildReportJson,
  triggerFileDownload,
} from '../../utils/exportReport';
import {
  X,
  ScanSearch,
  Plus,
  Zap,
  Crosshair,
  Clock,
  Activity,
  Download,
  FileJson,
  AlertTriangle,
  ShieldAlert,
  Globe,
  Briefcase,
  Layers,
} from 'lucide-react';

interface PortfolioXRayDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  nodes: AtlasNode[];
  layers?: Layer[];
  onFocusNode: (nodeId: string) => void;
  onSimulateNode: (
    nodeId: string,
    shockPct: number,
    durationDays: number,
    marginBasis: MarginBasis
  ) => Promise<boolean>;
}

const DURATION_OPTIONS = [
  { days: 30, label: '30d' },
  { days: 90, label: '90d' },
  { days: 180, label: '180d' },
];

const SHOCK_OPTIONS = [25, 50, 75, 100];

const COUNTRY_NAMES_ZH: Record<string, string> = {
  US: '美國',
  TW: '台灣',
  JP: '日本',
  KR: '韓國',
  NL: '荷蘭',
  CN: '中國',
  DE: '德國',
  UK: '英國',
  FR: '法國',
  CH: '瑞士',
  CA: '加拿大',
};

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

const DEFAULT_HOLDINGS: PortfolioHoldingInput[] = [
  { node_id: 'COMP_NVIDIA', weight_pct: 40 },
  { node_id: 'COMP_APPLE', weight_pct: 30 },
  { node_id: 'COMP_MICROSOFT', weight_pct: 30 },
];

let cachedPortfolioPresets: PortfolioPreset[] | null = null;

function extractApiErrorDetail(errJson: unknown, status: number): string {
  const detail = (errJson as { detail?: unknown } | null)?.detail;
  if (typeof detail === 'string' && detail.trim()) {
    return detail.trim();
  }
  if (Array.isArray(detail) && detail.length > 0) {
    const msgs = detail
      .map((item) => {
        if (typeof item === 'string') return item;
        if (item && typeof item === 'object') {
          const rec = item as { msg?: unknown; loc?: unknown };
          const msg = typeof rec.msg === 'string' ? rec.msg : '';
          const loc = Array.isArray(rec.loc)
            ? rec.loc.filter((part) => part !== 'body').join('.')
            : '';
          return loc && msg ? `${loc}: ${msg}` : msg;
        }
        return '';
      })
      .filter(Boolean);
    if (msgs.length > 0) return msgs.join('；');
  }
  return `HTTP ${status}`;
}

function serializeHoldingsKey(
  holdings: PortfolioHoldingInput[],
  shockPct: number,
  durationDays: number,
  marginBasis: MarginBasis
): string {
  const hPart = [...holdings]
    .sort((a, b) => a.node_id.localeCompare(b.node_id))
    .map((h) => `${h.node_id}:${Number(h.weight_pct).toFixed(4)}`)
    .join('|');
  return `${hPart}::${shockPct}::${durationDays}::${marginBasis}`;
}

export const PortfolioXRayDrawer: React.FC<PortfolioXRayDrawerProps> = ({
  isOpen,
  onClose,
  nodes,
  layers = [],
  onFocusNode,
  onSimulateNode,
}) => {
  const [presets, setPresets] = useState<PortfolioPreset[]>(cachedPortfolioPresets || []);
  const [activePresetId, setActivePresetId] = useState<string | null>('us_ai_big3');
  const [holdings, setHoldings] = useState<PortfolioHoldingInput[]>(DEFAULT_HOLDINGS);
  const [pickerNodeId, setPickerNodeId] = useState<string>('COMP_TSMC');
  const [pickerWeight, setPickerWeight] = useState<number>(15);

  const [shockPct, setShockPct] = useState<number>(50);
  const [durationDays, setDurationDays] = useState<number>(90);
  const [marginBasis, setMarginBasis] = useState<MarginBasis>('ttm');
  const [riskView, setRiskView] = useState<'hidden' | 'all'>('hidden');

  const [result, setResult] = useState<PortfolioXRayResponse | null>(null);
  const [lastRunKey, setLastRunKey] = useState<string | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [simulatingId, setSimulatingId] = useState<string | null>(null);

  const hasAutoRunRef = useRef<boolean>(false);
  const requestAbortRef = useRef<AbortController | null>(null);

  // Escape key close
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

  // Fetch 3 built-in portfolio presets
  useEffect(() => {
    if (!isOpen || cachedPortfolioPresets) return;
    const controller = new AbortController();
    fetch('/api/v1/portfolio/presets', { signal: controller.signal })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then((json) => {
        if (controller.signal.aborted) return;
        if (Array.isArray(json?.data)) {
          cachedPortfolioPresets = json.data as PortfolioPreset[];
          setPresets(cachedPortfolioPresets);
        }
      })
      .catch(() => {
        // Keep default holdings functional even if presets fetch fails
      });
    return () => controller.abort();
  }, [isOpen]);

  const executeXRay = async (
    targetHoldings: PortfolioHoldingInput[] = holdings,
    targetShock: number = shockPct,
    targetDays: number = durationDays,
    targetBasis: MarginBasis = marginBasis
  ): Promise<boolean> => {
    if (targetHoldings.length === 0) {
      setErrorMsg('請至少加入一檔權重 > 0 的持股企業再執行 X 光掃描。');
      return false;
    }
    const invalidHoldings = targetHoldings.filter(
      (h) => !h.node_id || !Number.isFinite(h.weight_pct) || h.weight_pct <= 0
    );
    if (invalidHoldings.length > 0) {
      setErrorMsg('所有持股權重皆須大於 0（請輸入正數權重，或點擊 × 移除該筆持股）。');
      return false;
    }

    requestAbortRef.current?.abort();
    const controller = new AbortController();
    requestAbortRef.current = controller;

    setLoading(true);
    setErrorMsg(null);
    const runKey = serializeHoldingsKey(targetHoldings, targetShock, targetDays, targetBasis);

    try {
      const resp = await fetch('/api/v1/portfolio/xray', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          holdings: targetHoldings.map((h) => ({
            node_id: h.node_id,
            weight_pct: Number(h.weight_pct),
          })),
          shock_magnitude_pct: targetShock,
          duration_days: targetDays,
          max_depth: 5,
          margin_basis: targetBasis,
        }),
      });
      if (!resp.ok) {
        let detail = `HTTP ${resp.status}`;
        try {
          const errJson = await resp.json();
          detail = extractApiErrorDetail(errJson, resp.status);
        } catch {
          // ignore
        }
        throw new Error(detail);
      }
      const json = await resp.json();
      if (controller.signal.aborted) return false;
      if (json?.data) {
        hasAutoRunRef.current = true;
        setResult(json.data as PortfolioXRayResponse);
        setLastRunKey(runKey);
        return true;
      } else {
        throw new Error('回傳資料格式異常');
      }
    } catch (err: any) {
      if (err?.name === 'AbortError') return false;
      setErrorMsg(`投組 X 光掃描失敗：${err?.message || '網路異常'}`);
      return false;
    } finally {
      if (!controller.signal.aborted) {
        setLoading(false);
      }
    }
  };

  // Auto-run default US AI Big 3 preset on first open (React 18 StrictMode-safe) and abort in-flight fetches on close/unmount
  useEffect(() => {
    if (!isOpen) {
      requestAbortRef.current?.abort();
      return;
    }
    if (!hasAutoRunRef.current) {
      void executeXRay(DEFAULT_HOLDINGS, 50, 90, 'ttm');
    }
    return () => {
      requestAbortRef.current?.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen]);

  const nodeMap = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes]);

  const layerNameMap = useMemo(
    () => new Map(layers.map((l) => [l.layer_id, `${l.code} · ${l.name_zh}`])),
    [layers]
  );

  const groupedNodes = useMemo(() => {
    const byLayer = new Map<number, AtlasNode[]>();
    for (const n of nodes) {
      const arr = byLayer.get(n.layer_id) || [];
      arr.push(n);
      byLayer.set(n.layer_id, arr);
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

  // Live raw weight sum & normalized percentages
  const liveRawWeightSum = useMemo(
    () =>
      holdings.reduce(
        (acc, h) => acc + (Number.isFinite(h.weight_pct) && h.weight_pct > 0 ? h.weight_pct : 0),
        0
      ),
    [holdings]
  );

  const liveHhi = useMemo(() => {
    if (liveRawWeightSum <= 0) return 0;
    return Math.round(
      holdings.reduce((acc, h) => {
        const w = h.weight_pct > 0 ? (h.weight_pct / liveRawWeightSum) * 100 : 0;
        return acc + w * w;
      }, 0)
    );
  }, [holdings, liveRawWeightSum]);

  const currentKey = useMemo(
    () => serializeHoldingsKey(holdings, shockPct, durationDays, marginBasis),
    [holdings, shockPct, durationDays, marginBasis]
  );
  const isStale = Boolean(result && lastRunKey && currentKey !== lastRunKey);

  if (!isOpen) return null;

  const handleApplyPreset = (preset: PortfolioPreset) => {
    const nextHoldings = preset.holdings.map((h) => ({
      node_id: h.node_id,
      weight_pct: h.weight_pct,
    }));
    setActivePresetId(preset.preset_id);
    setHoldings(nextHoldings);
    void executeXRay(nextHoldings, shockPct, durationDays, marginBasis);
  };

  const handleAddHolding = () => {
    if (!pickerNodeId) return;
    const w = Math.max(0.5, Number(pickerWeight) || 10);
    setActivePresetId(null);
    setHoldings((prev) => {
      if (prev.some((h) => h.node_id === pickerNodeId)) {
        return prev.map((h) => (h.node_id === pickerNodeId ? { ...h, weight_pct: w } : h));
      }
      return [...prev, { node_id: pickerNodeId, weight_pct: w }];
    });
  };

  const handleUpdateWeight = (nodeId: string, nextVal: number) => {
    setActivePresetId(null);
    setHoldings((prev) =>
      prev.map((h) =>
        h.node_id === nodeId
          ? { ...h, weight_pct: Number.isFinite(nextVal) ? Math.max(0, nextVal) : 0 }
          : h
      )
    );
  };

  const handleRemoveHolding = (nodeId: string) => {
    setActivePresetId(null);
    setHoldings((prev) => prev.filter((h) => h.node_id !== nodeId));
  };

  const handleSimulateChokepoint = async (nodeId: string) => {
    if (simulatingId !== null) return;
    setSimulatingId(nodeId);
    try {
      const ok = await onSimulateNode(nodeId, shockPct, durationDays, marginBasis);
      if (ok) {
        onClose();
      } else {
        setErrorMsg('斷鏈模擬執行失敗，請稍後再試。');
      }
    } finally {
      setSimulatingId(null);
    }
  };

  const handleExportCsv = () => {
    if (!result) return;
    const csv = buildPortfolioXRayCsv(result);
    const stamp = new Date().toISOString().slice(0, 10);
    triggerFileDownload(
      `portfolio-xray-${activePresetId || 'custom'}-${stamp}.csv`,
      csv,
      'text/csv;charset=utf-8'
    );
  };

  const handleExportJson = () => {
    if (!result) return;
    const jsonText = buildReportJson(
      'PORTFOLIO_XRAY',
      {
        preset_id: activePresetId,
        ...result.parameters,
      },
      result
    );
    const stamp = new Date().toISOString().slice(0, 10);
    triggerFileDownload(
      `portfolio-xray-${activePresetId || 'custom'}-${stamp}.json`,
      jsonText,
      'application/json;charset=utf-8'
    );
  };

  const shortNameFor = (nid: string): string => {
    const ref = nodeMap.get(nid);
    if (!ref) return nid.replace(/^COMP_/, '');
    const fn = formatNodeNames(ref);
    return fn.enShort || fn.zhName;
  };

  const formatPath = (path: string[]): string => path.map((p) => shortNameFor(p)).join(' → ');

  const visibleCountries = result
    ? result.lookthrough_country_exposure.filter(
        (c) => c.surface_weight_pct > 0 || c.portfolio_weighted_severity_pct > 0
      )
    : [];

  const chokepointRows: PortfolioChokepointEntry[] = result
    ? riskView === 'hidden'
      ? result.hidden_chokepoints
      : result.top_all_risks
    : [];

  const hhiStyle = getHHIBadgeStyle(result ? result.portfolio_hhi : liveHhi);

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/65 backdrop-blur-[2px]">
      <div className="flex-1" onClick={onClose} />

      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="portfolio-xray-title"
        data-testid="portfolio-xray-drawer"
        className="w-full max-w-3xl bg-slate-900 border-l border-cyan-800/70 h-full flex flex-col shadow-2xl"
      >
        {/* Header */}
        <div className="p-4 border-b border-slate-800 bg-slate-950/95 flex items-start justify-between gap-3 shrink-0">
          <div className="flex items-start gap-2.5 min-w-0">
            <div className="p-2 rounded-lg bg-gradient-to-br from-cyan-950 to-indigo-950 border border-cyan-700/80 text-cyan-300 shrink-0">
              <ScanSearch className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h2
                id="portfolio-xray-title"
                className="text-base font-bold text-slate-100 flex items-center gap-2 flex-wrap"
              >
                投資組合間接曝險 X 光掃描
                <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-cyan-950 text-cyan-300 border border-cyan-800">
                  Look-Through Chokepoint X-Ray
                </span>
              </h2>
              <p className="text-[11px] text-slate-400 mt-0.5">
                以共單調 Ghosh 引擎掃描全網 101 家上游瓶頸與 11 國共同因子衝擊，揭露帳面國別背後的隱藏單一依賴
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {result && (
              <>
                <button
                  type="button"
                  data-testid="xray-export-csv"
                  onClick={handleExportCsv}
                  className="flex items-center gap-1 px-2 py-1 rounded-md bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 text-[11px] font-medium"
                  title="匯出 UTF-8 BOM Excel 相容 CSV 報表"
                >
                  <Download className="w-3 h-3 text-emerald-400" />
                  CSV
                </button>
                <button
                  type="button"
                  data-testid="xray-export-json"
                  onClick={handleExportJson}
                  className="flex items-center gap-1 px-2 py-1 rounded-md bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 text-[11px] font-medium"
                  title="匯出完整結構化 JSON 報告"
                >
                  <FileJson className="w-3 h-3 text-sky-400" />
                  JSON
                </button>
              </>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="關閉投組 X 光掃描"
              title="關閉 (Esc)"
              className="p-1.5 hover:bg-slate-800 rounded-lg text-slate-400 hover:text-slate-100"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          {/* 1. Built-in 3 Presets */}
          <div className="space-y-2">
            <div className="text-xs font-semibold text-cyan-300 flex items-center gap-1.5">
              <Briefcase className="w-3.5 h-3.5" />
              一鍵套用代表性投資組合範本 (3 組實證配置)
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              {(presets.length > 0
                ? presets
                : [
                    {
                      preset_id: 'us_ai_big3',
                      title_zh: '美股 AI 核心三巨頭',
                      title_en: 'US AI Core Big 3',
                      description: 'NVDA 40% / AAPL 30% / MSFT 30%（帳面 100% 美國）',
                      holdings: DEFAULT_HOLDINGS.map((h) => ({
                        ...h,
                        name_zh: shortNameFor(h.node_id),
                        name_en: h.node_id,
                        layer_id: 8,
                        headquarters_country: 'US',
                      })),
                    },
                  ]
              ).map((preset) => {
                const isActive = activePresetId === preset.preset_id;
                return (
                  <button
                    key={preset.preset_id}
                    type="button"
                    disabled={loading}
                    data-testid={`portfolio-preset-${preset.preset_id}`}
                    onClick={() => handleApplyPreset(preset)}
                    className={`p-2.5 rounded-lg border text-left transition-all disabled:opacity-50 ${
                      isActive
                        ? 'bg-cyan-950/60 border-cyan-400 shadow-md shadow-cyan-950/50'
                        : 'bg-slate-950/75 border-slate-800 hover:border-cyan-600/80 hover:bg-slate-900'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1 mb-0.5">
                      <span className="text-xs font-bold text-slate-100 truncate">
                        {preset.title_zh}
                      </span>
                      <span className="text-[9px] font-mono px-1 py-0.2 rounded bg-slate-800 text-cyan-300 shrink-0">
                        {preset.holdings.length} 檔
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

          {/* 2. Custom Holdings Builder + Simulation Controls */}
          <div className="p-3.5 rounded-xl bg-slate-950/75 border border-slate-800 space-y-3">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <span className="text-xs font-semibold text-slate-200 flex items-center gap-1.5">
                <Layers className="w-3.5 h-3.5 text-indigo-400" />
                自訂持股權重配置 ({holdings.length} 檔)
              </span>
              <div className="flex items-center gap-2 text-[10px] font-mono">
                <span className="text-slate-400">
                  原始合計{' '}
                  <strong className="text-slate-200">{liveRawWeightSum.toFixed(1)}%</strong>
                  {Math.abs(liveRawWeightSum - 100) > 0.05 && liveRawWeightSum > 0 && (
                    <span className="text-cyan-300"> → 自動正規化 100%</span>
                  )}
                </span>
                <span className={`px-1.5 py-0.5 rounded border font-bold ${hhiStyle.badgeClass}`}>
                  HHI {liveHhi.toLocaleString()}
                </span>
              </div>
            </div>

            {/* Add holding row */}
            <div className="flex items-center gap-1.5">
              <select
                data-testid="xray-add-holding-select"
                value={pickerNodeId}
                onChange={(e) => setPickerNodeId(e.target.value)}
                aria-label="選擇欲加入投組之企業"
                className="flex-1 min-w-0 bg-slate-900 border border-slate-700 rounded-md px-2 py-1.5 text-[11px] text-slate-100 focus:outline-none focus:border-cyan-500"
              >
                {groupedNodes.map((g) => (
                  <optgroup key={g.layerId} label={g.label}>
                    {g.nodes.map((n) => {
                      const fn = formatNodeNames(n);
                      const country =
                        n.financial_profile?.headquarters_country || n.metadata?.country || '';
                      return (
                        <option key={n.id} value={n.id}>
                          {fn.zhName} {fn.enShort ? `(${fn.enShort})` : ''}{' '}
                          {country ? `[${country}]` : ''}
                        </option>
                      );
                    })}
                  </optgroup>
                ))}
              </select>
              <input
                type="number"
                data-testid="xray-add-weight-input"
                min={1}
                max={100}
                step={5}
                value={pickerWeight}
                onChange={(e) => setPickerWeight(Math.max(0.5, Number(e.target.value) || 0))}
                aria-label="新增持股權重 (%)"
                className="w-16 bg-slate-900 border border-slate-700 rounded-md px-2 py-1.5 text-[11px] font-mono text-cyan-300 text-right"
              />
              <button
                type="button"
                data-testid="xray-add-holding-btn"
                onClick={handleAddHolding}
                className="px-2.5 py-1.5 rounded-md bg-slate-800 hover:bg-cyan-700 text-slate-100 border border-slate-700 text-[11px] font-semibold flex items-center gap-1 shrink-0 transition-colors"
              >
                <Plus className="w-3.5 h-3.5" />
                加入
              </button>
            </div>

            {/* Holdings Editable Chips/Table */}
            {holdings.length > 0 ? (
              <div
                data-testid="xray-holdings-list"
                className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 max-h-40 overflow-y-auto pr-0.5"
              >
                {holdings.map((h) => {
                  const ref = nodeMap.get(h.node_id);
                  const fn = ref
                    ? formatNodeNames(ref)
                    : { zhName: h.node_id, enShort: '', combined: h.node_id };
                  const country =
                    ref?.financial_profile?.headquarters_country || ref?.metadata?.country || '—';
                  const normPct =
                    liveRawWeightSum > 0 ? (Math.max(h.weight_pct, 0) / liveRawWeightSum) * 100 : 0;
                  return (
                    <div
                      key={h.node_id}
                      data-testid={`xray-holding-row-${h.node_id}`}
                      className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-slate-900/90 border border-slate-800 text-[11px]"
                    >
                      <div className="min-w-0 flex items-center gap-1.5">
                        <span className="text-[9px] font-mono px-1 rounded bg-slate-800 text-cyan-300 border border-slate-700 shrink-0">
                          {country}
                        </span>
                        <span className="font-semibold text-slate-200 truncate">{fn.zhName}</span>
                        {fn.enShort && (
                          <span className="text-[10px] font-mono text-sky-400 shrink-0">
                            ({fn.enShort})
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0 font-mono">
                        <input
                          type="number"
                          data-testid={`xray-weight-${h.node_id}`}
                          min={0.5}
                          step={5}
                          value={h.weight_pct}
                          onChange={(e) => handleUpdateWeight(h.node_id, Number(e.target.value))}
                          aria-label={`${fn.zhName} 權重`}
                          className={`w-16 bg-slate-950 border rounded px-1.5 py-0.5 text-[11px] text-right ${
                            !Number.isFinite(h.weight_pct) || h.weight_pct <= 0
                              ? 'border-rose-500 text-rose-300'
                              : 'border-slate-700 text-slate-100'
                          }`}
                        />
                        <span
                          className="text-[10px] text-cyan-300 w-11 text-right"
                          title="正規化後權重佔比"
                        >
                          {normPct.toFixed(1)}%
                        </span>
                        <button
                          type="button"
                          data-testid={`xray-remove-${h.node_id}`}
                          onClick={() => handleRemoveHolding(h.node_id)}
                          aria-label={`移除 ${h.node_id}`}
                          className="p-0.5 text-slate-500 hover:text-rose-400"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="text-center py-3 text-[11px] text-amber-300 bg-amber-950/20 rounded-lg border border-amber-800/50">
                目前無持股，請由上方範本一鍵套用或手動加入至少一檔企業。
              </div>
            )}

            {/* Parameter Bar */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 pt-2 border-t border-slate-800/80">
              <div>
                <span className="text-[10px] text-slate-400 flex items-center gap-1 mb-1">
                  <Clock className="w-3 h-3 text-sky-400" />
                  斷鏈期間 (T_shock)
                </span>
                <div className="grid grid-cols-3 gap-1">
                  {DURATION_OPTIONS.map((opt) => (
                    <button
                      key={opt.days}
                      type="button"
                      onClick={() => setDurationDays(opt.days)}
                      className={`py-1 rounded border text-[10px] font-mono font-bold ${
                        durationDays === opt.days
                          ? 'bg-sky-950/80 border-sky-500 text-sky-200'
                          : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <span className="text-[10px] text-slate-400 flex items-center gap-1 mb-1">
                  <Zap className="w-3 h-3 text-rose-400" />
                  上游基準衝擊幅度
                </span>
                <div className="grid grid-cols-4 gap-1">
                  {SHOCK_OPTIONS.map((pct) => (
                    <button
                      key={pct}
                      type="button"
                      onClick={() => setShockPct(pct)}
                      className={`py-1 rounded border text-[10px] font-mono font-bold ${
                        shockPct === pct
                          ? 'bg-rose-950/80 border-rose-500 text-rose-200'
                          : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      -{pct}%
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <span className="text-[10px] text-slate-400 flex items-center gap-1 mb-1">
                  <Activity className="w-3 h-3 text-emerald-400" />
                  利潤率口徑
                </span>
                <div className="grid grid-cols-2 gap-1">
                  <button
                    type="button"
                    onClick={() => setMarginBasis('ttm')}
                    className={`py-1 rounded border text-[10px] font-bold ${
                      marginBasis === 'ttm'
                        ? 'bg-emerald-950/80 border-emerald-500 text-emerald-200'
                        : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    TTM
                  </button>
                  <button
                    type="button"
                    onClick={() => setMarginBasis('through_the_cycle')}
                    className={`py-1 rounded border text-[10px] font-bold ${
                      marginBasis === 'through_the_cycle'
                        ? 'bg-amber-950/80 border-amber-500 text-amber-200'
                        : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    TTC 跨週期
                  </button>
                </div>
              </div>
            </div>

            <div className="flex items-center justify-end">
              <button
                type="button"
                data-testid="xray-run-btn"
                disabled={loading || holdings.length === 0}
                onClick={() => void executeXRay()}
                className="flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-cyan-600 hover:bg-cyan-500 text-white text-xs font-semibold shadow-md shadow-cyan-950/40 disabled:opacity-50 transition-colors"
              >
                <ScanSearch className="w-3.5 h-3.5" />
                {loading ? '掃描全網 101 瓶頸中...' : '執行投組 X 光掃描'}
              </button>
            </div>
          </div>

          {errorMsg && (
            <div
              data-testid="xray-error-banner"
              className="p-3 rounded-lg bg-rose-950/60 border border-rose-700/80 text-xs text-rose-300 flex items-center gap-2"
            >
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}

          {isStale && (
            <div
              data-testid="xray-stale-banner"
              className="p-2.5 rounded-lg bg-amber-950/55 border border-amber-600/80 text-xs text-amber-200 flex items-center justify-between gap-2 flex-wrap"
            >
              <span>持股配置或模擬條件已變動，點擊「執行投組 X 光掃描」更新下方穿透分析。</span>
              <button
                type="button"
                disabled={loading}
                onClick={() => void executeXRay()}
                className="px-2.5 py-1 rounded bg-amber-600 hover:bg-amber-500 text-white text-[11px] font-semibold"
              >
                立即更新
              </button>
            </div>
          )}

          {/* 3. Results */}
          {loading && !result ? (
            <div className="py-12 text-center text-xs font-mono text-cyan-300">
              正在遍歷全網 101 家上游節點與 11 國共同因子衝擊...
            </div>
          ) : result ? (
            <div className={isStale ? 'opacity-60 transition-opacity space-y-4' : 'space-y-4'}>
              {/* KPI Strip */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                <div className="bg-slate-950/80 border border-slate-800 p-2.5 rounded-lg text-center">
                  <span className="text-[10px] text-slate-400 block">持股集中度 (HHI)</span>
                  <span className="text-base font-bold font-mono text-cyan-300">
                    {Math.round(result.portfolio_hhi).toLocaleString()}
                  </span>
                  <span className="text-[9px] text-slate-400 block">
                    {result.summary.holdings_count} 檔 · {result.summary.surface_countries_count} 國帳面
                  </span>
                </div>
                <div className="bg-slate-950/80 border border-slate-800 p-2.5 rounded-lg text-center">
                  <span className="text-[10px] text-slate-400 block">隱藏間接瓶頸</span>
                  <span className="text-base font-bold font-mono text-rose-400">
                    {result.summary.hidden_chokepoints_count} 家
                  </span>
                  <span className="text-[9px] text-amber-300 block">
                    單一獨家 {result.summary.single_source_hidden_count} 家
                  </span>
                </div>
                <div className="bg-slate-950/80 border border-slate-800 p-2.5 rounded-lg text-center">
                  <span className="text-[10px] text-slate-400 block">最大隱藏瓶頸</span>
                  <span
                    data-testid="xray-top-hidden-name"
                    className="text-xs font-bold text-amber-300 block truncate mt-0.5"
                    title={result.summary.top_hidden_chokepoint_name_zh || '無'}
                  >
                    {result.summary.top_hidden_chokepoint
                      ? shortNameFor(result.summary.top_hidden_chokepoint)
                      : '無'}
                  </span>
                  <span className="text-[10px] font-mono text-rose-300 block">
                    間接 -{result.summary.top_hidden_indirect_severity_pct.toFixed(1)}%
                  </span>
                </div>
                <div className="bg-slate-950/80 border border-slate-800 p-2.5 rounded-lg text-center">
                  <span className="text-[10px] text-slate-400 block">穿透曝險國別</span>
                  <span className="text-base font-bold font-mono text-indigo-300">
                    {result.summary.lookthrough_exposed_countries_count} 國
                  </span>
                  <span className="text-[9px] font-mono text-slate-400 block">
                    -{result.parameters.shock_magnitude_pct}% · {result.parameters.duration_days}d ·{' '}
                    {result.parameters.margin_basis === 'through_the_cycle' ? 'TTC' : 'TTM'}
                  </span>
                </div>
              </div>

              {/* Surface Country vs. Look-Through Country Vulnerability Bars */}
              <div
                data-testid="xray-country-comparison"
                className="rounded-xl border border-slate-800 bg-slate-950/80 p-3.5 space-y-2.5"
              >
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="text-xs font-bold text-slate-100 flex items-center gap-1.5">
                    <Globe className="w-4 h-4 text-cyan-400" />
                    帳面國別權重 (Surface) vs. 計量穿透脆弱度 (Look-Through)
                  </div>
                  <div className="flex items-center gap-3 text-[10px]">
                    <span className="flex items-center gap-1 text-sky-300">
                      <span className="w-2.5 h-2 rounded-sm bg-sky-500" />
                      帳面總部權重 %
                    </span>
                    <span className="flex items-center gap-1 text-rose-300">
                      <span className="w-2.5 h-2 rounded-sm bg-rose-500" />
                      穿透相對風險份額 % (Ghosh 共因子)
                    </span>
                  </div>
                </div>

                <div className="space-y-2">
                  {visibleCountries.map((c) => {
                    const isHiddenCountry =
                      c.surface_weight_pct <= 0 && c.indirect_weighted_severity_pct > 0;
                    const cNameZh = COUNTRY_NAMES_ZH[c.country] || c.country;
                    return (
                      <div
                        key={c.country}
                        data-testid={`xray-country-row-${c.country}`}
                        className="p-2 rounded-lg bg-slate-900/80 border border-slate-800/90 space-y-1"
                      >
                        <div className="flex items-center justify-between gap-2 text-[11px] flex-wrap">
                          <div className="flex items-center gap-1.5">
                            <span className="font-mono font-bold px-1.5 py-0.2 rounded bg-slate-800 text-slate-100 border border-slate-700">
                              {c.country}
                            </span>
                            <span className="font-semibold text-slate-200">{cNameZh}</span>
                            <span className="text-[10px] font-mono text-slate-500">
                              ({c.country_node_count} 家節點)
                            </span>
                            {isHiddenCountry && (
                              <span className="text-[9px] font-bold px-1.5 py-0.2 rounded bg-amber-950/90 text-amber-300 border border-amber-700/80">
                                隱藏國別依賴
                              </span>
                            )}
                          </div>
                          <div className="flex items-center gap-2.5 font-mono text-[10px]">
                            <span className="text-sky-300">
                              帳面 <strong>{c.surface_weight_pct.toFixed(1)}%</strong>
                            </span>
                            <span className="text-rose-300">
                              穿透受損 <strong>-{c.portfolio_weighted_severity_pct.toFixed(1)}%</strong>
                            </span>
                            <span className="text-amber-300">
                              間接 -{c.indirect_weighted_severity_pct.toFixed(1)}%
                            </span>
                            <span className="text-slate-400">
                              風險份額 {c.relative_risk_share_pct.toFixed(1)}%
                            </span>
                          </div>
                        </div>

                        {/* Paired visual bars */}
                        <div className="space-y-1">
                          <div className="flex items-center gap-2">
                            <span className="w-10 text-[9px] text-sky-400 font-mono shrink-0">
                              Surface
                            </span>
                            <div className="flex-1 h-2 bg-slate-800 rounded-full overflow-hidden">
                              <div
                                className="h-full bg-sky-500 rounded-full transition-all"
                                style={{ width: `${Math.min(100, c.surface_weight_pct)}%` }}
                              />
                            </div>
                          </div>
                          <div className="flex items-center gap-2">
                            <span className="w-10 text-[9px] text-rose-400 font-mono shrink-0">
                              X-Ray
                            </span>
                            <div className="flex-1 h-2 bg-slate-800 rounded-full overflow-hidden">
                              <div
                                className={`h-full rounded-full transition-all ${
                                  isHiddenCountry
                                    ? 'bg-gradient-to-r from-amber-500 to-rose-500'
                                    : 'bg-rose-500'
                                }`}
                                style={{
                                  width: `${Math.min(100, c.relative_risk_share_pct)}%`,
                                }}
                              />
                            </div>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Top Hidden Indirect Chokepoints Table */}
              <div
                data-testid="xray-hidden-chokepoints"
                className="rounded-xl border border-slate-800 bg-slate-950/80 overflow-hidden"
              >
                <div className="px-3.5 py-2.5 bg-slate-950 border-b border-slate-800 flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-1.5 text-xs font-bold text-slate-100">
                    <ShieldAlert className="w-4 h-4 text-rose-400" />
                    關鍵供應鏈瓶頸排行
                  </div>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      data-testid="xray-view-hidden-btn"
                      onClick={() => setRiskView('hidden')}
                      className={`px-2 py-1 rounded text-[10px] font-semibold border transition-colors ${
                        riskView === 'hidden'
                          ? 'bg-rose-950/80 border-rose-500 text-rose-200'
                          : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      隱藏間接瓶頸 ({result.hidden_chokepoints.length})
                    </button>
                    <button
                      type="button"
                      data-testid="xray-view-all-btn"
                      onClick={() => setRiskView('all')}
                      className={`px-2 py-1 rounded text-[10px] font-semibold border transition-colors ${
                        riskView === 'all'
                          ? 'bg-indigo-950/80 border-indigo-500 text-indigo-200'
                          : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      全體風險含直接持股 ({result.top_all_risks.length})
                    </button>
                  </div>
                </div>

                {chokepointRows.length === 0 ? (
                  <div className="p-6 text-center text-xs text-slate-500">
                    在目前參數下未偵測到間接供應鏈瓶頸。
                  </div>
                ) : (
                  <div className="divide-y divide-slate-800/70 max-h-[380px] overflow-y-auto">
                    {chokepointRows.slice(0, 30).map((cp, idx) => {
                      const fn = formatNodeNames(cp);
                      const topPath =
                        cp.holding_impacts.find((hi) => hi.bottleneck_path.length > 1)
                          ?.bottleneck_path ?? cp.holding_impacts[0]?.bottleneck_path;
                      const displaySev =
                        riskView === 'hidden'
                          ? cp.indirect_weighted_severity_pct
                          : cp.portfolio_weighted_severity_pct;
                      return (
                        <div
                          key={cp.node_id}
                          data-testid={`xray-chokepoint-${cp.node_id}`}
                          className="p-3 hover:bg-slate-900/70 transition-colors space-y-2"
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0 flex items-start gap-2">
                              <span className="w-6 h-6 rounded-md bg-slate-800 border border-slate-700 text-[11px] font-mono font-bold text-slate-300 flex items-center justify-center shrink-0 mt-0.5">
                                {idx + 1}
                              </span>
                              <div className="min-w-0">
                                <div className="flex items-center gap-1.5 flex-wrap">
                                  <span className="text-xs font-bold text-slate-100">
                                    {fn.zhName}
                                  </span>
                                  {fn.enShort && (
                                    <span className="text-[11px] font-mono text-sky-400">
                                      ({fn.enShort})
                                    </span>
                                  )}
                                  <span className="text-[9px] font-mono px-1 py-0.2 rounded bg-slate-800 text-slate-300 border border-slate-700">
                                    L{cp.layer_id} · {cp.headquarters_country}
                                  </span>
                                  {cp.is_single_source_chokepoint && (
                                    <span className="text-[9px] font-bold px-1.5 py-0.2 rounded bg-rose-950/90 text-rose-300 border border-rose-700">
                                      單一獨家瓶頸
                                    </span>
                                  )}
                                  {cp.is_direct_holding && (
                                    <span className="text-[9px] font-bold px-1.5 py-0.2 rounded bg-cyan-950/90 text-cyan-300 border border-cyan-700">
                                      直接持股 {cp.direct_holding_weight_pct.toFixed(1)}%
                                    </span>
                                  )}
                                  {cp.entity_scope === 'INTERNAL_DIVISION' && (
                                    <span className="text-[9px] font-mono px-1.5 py-0.2 rounded bg-slate-800 text-sky-300 border border-sky-800">
                                      內部部門
                                    </span>
                                  )}
                                </div>
                                {topPath && topPath.length > 1 && (
                                  <div className="text-[10px] font-mono text-indigo-300/90 truncate mt-0.5">
                                    主瓶頸路徑: {formatPath(topPath)}
                                  </div>
                                )}
                              </div>
                            </div>

                            <div className="text-right font-mono shrink-0">
                              <div className="text-sm font-bold text-rose-400">
                                -{displaySev.toFixed(2)}%
                              </div>
                              <div className="text-[9px] text-slate-400">
                                波及 {cp.affected_holdings_count} 檔 · 加權 VA $
                                {cp.portfolio_weighted_va_loss_bil.toFixed(2)}B
                              </div>
                            </div>
                          </div>

                          {/* Holding Impact Badges + Action Buttons */}
                          <div className="flex items-center justify-between gap-2 flex-wrap pl-8">
                            <div className="flex items-center gap-1 flex-wrap">
                              {cp.holding_impacts.map((hi) => (
                                <span
                                  key={hi.holding_id}
                                  title={`權重 ${hi.weight_pct}% × 衝擊 -${hi.severity_pct}% = 加權 -${hi.weighted_contribution_pct}% · 路徑: ${formatPath(hi.bottleneck_path)}`}
                                  className={`text-[10px] font-mono px-1.5 py-0.5 rounded border ${
                                    hi.is_direct_holding
                                      ? 'bg-cyan-950/60 border-cyan-800 text-cyan-200'
                                      : 'bg-slate-900 border-slate-800 text-slate-300'
                                  }`}
                                >
                                  {hi.short_en || hi.name_zh}{' '}
                                  <strong className="text-rose-400">-{hi.severity_pct}%</strong>
                                </span>
                              ))}
                            </div>

                            <div className="flex items-center gap-1.5 shrink-0">
                              <button
                                type="button"
                                data-testid={`xray-simulate-${cp.node_id}`}
                                disabled={simulatingId !== null}
                                onClick={() => void handleSimulateChokepoint(cp.node_id)}
                                className="flex items-center gap-1 px-2 py-1 rounded bg-rose-950/70 hover:bg-rose-600 text-rose-200 hover:text-white border border-rose-800 text-[10px] font-semibold transition-colors disabled:opacity-50"
                              >
                                <Zap className="w-3 h-3" />
                                {simulatingId === cp.node_id ? '模擬中...' : '模擬此瓶頸斷鏈'}
                              </button>
                              <button
                                type="button"
                                data-testid={`xray-focus-${cp.node_id}`}
                                onClick={() => {
                                  onFocusNode(cp.node_id);
                                  onClose();
                                }}
                                className="flex items-center gap-1 px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 text-[10px] font-semibold transition-colors"
                              >
                                <Crosshair className="w-3 h-3 text-sky-400" />
                                聚焦節點
                              </button>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
};
