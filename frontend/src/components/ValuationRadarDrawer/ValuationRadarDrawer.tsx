import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  GeopoliticalStatus,
  Layer,
  MoatTier,
  ValuationRadarItem,
  ValuationRadarResponse,
} from '../../types/atlas';
import {
  VALUATION_X_AXIS_OPTIONS,
  VALUATION_Y_AXIS_OPTIONS,
  ValuationColorMode,
  ValuationSizeKey,
  ValuationXAxisKey,
  ValuationYAxisKey,
  computeAxisDomain,
  computeBubbleRadius,
  computeNonOverlappingLabels,
  formatRawMetricBadge,
  formatXAxisTick,
  formatYAxisTick,
  getQuadrantLabels,
  partitionValuationRadar,
  resolveBubbleDisplayPositions,
} from '../../utils/valuationRadar';
import {
  buildValuationRadarCsv,
  buildValuationRadarJson,
  triggerFileDownload,
} from '../../utils/exportReport';
import {
  X,
  Radar,
  Download,
  FileJson,
  AlertTriangle,
  RefreshCw,
  Crosshair,
  Layers,
  Filter,
  Info,
  Building2,
  ShieldAlert,
} from 'lucide-react';

interface ValuationRadarDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  layers: Layer[];
  onFocusNode: (nodeId: string) => void;
}

const LAYER_COLORS: Record<number, { hex: string; label: string }> = {
  1: { hex: '#14B8A6', label: 'L1 材料' },
  2: { hex: '#F59E0B', label: 'L2 設備' },
  3: { hex: '#A855F7', label: 'L3 EDA/IP' },
  4: { hex: '#3B82F6', label: 'L4 IC設計' },
  5: { hex: '#EF4444', label: 'L5 晶圓代工' },
  6: { hex: '#EC4899', label: 'L6 封裝測試' },
  7: { hex: '#10B981', label: 'L7 記憶體/零組件' },
  8: { hex: '#6366F1', label: 'L8 系統/雲端' },
};

const MOAT_COLORS: Record<MoatTier, { hex: string; label: string }> = {
  WIDE_MOAT: { hex: '#F59E0B', label: '寬護城河 (Wide)' },
  NARROW_MOAT: { hex: '#38BDF8', label: '窄護城河 (Narrow)' },
  NO_MOAT: { hex: '#94A3B8', label: '競爭型 (No Moat)' },
};

const GEO_COLORS: Record<GeopoliticalStatus, { hex: string; label: string }> = {
  CLEAN: { hex: '#10B981', label: '低地緣限制 (Clean)' },
  CHIPS_ACT_BENEFICIARY: { hex: '#38BDF8', label: 'CHIPS 法案受惠' },
  EXPORT_CONTROLLED: { hex: '#A855F7', label: '出口管制 (Export)' },
  ENTITY_LIST: { hex: '#F43F5E', label: '實體清單 (Entity List)' },
};

let cachedRadarResponse: ValuationRadarResponse | null = null;

function getBubbleColor(item: ValuationRadarItem, mode: ValuationColorMode): string {
  if (mode === 'moat') {
    return MOAT_COLORS[item.moat_tier]?.hex || '#38BDF8';
  }
  if (mode === 'geopolitics') {
    return GEO_COLORS[item.geopolitical_status]?.hex || '#10B981';
  }
  return LAYER_COLORS[item.layer_id]?.hex || '#6366F1';
}

function formatMultiple(val: number | null | undefined): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return 'N/A';
  return `${val.toFixed(1)}x`;
}

function formatPct(val: number | null | undefined): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return 'N/A';
  return `${val.toFixed(1)}%`;
}

function formatPrice(price: number | null | undefined, currency: string | null | undefined): string {
  if (price === null || price === undefined || !Number.isFinite(price)) return 'N/A';
  const formatted =
    price >= 1000
      ? price.toLocaleString('en-US', { maximumFractionDigits: 1 })
      : price.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return currency ? `${formatted} ${currency}` : formatted;
}

export const ValuationRadarDrawer: React.FC<ValuationRadarDrawerProps> = ({
  isOpen,
  onClose,
  layers,
  onFocusNode,
}) => {
  const [payload, setPayload] = useState<ValuationRadarResponse | null>(cachedRadarResponse);
  const [loading, setLoading] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [fetchNonce, setFetchNonce] = useState<number>(0);

  // Default Pure-Play ON (purePlayOnly = true -> excludes PARENT_EQUITY unless user explicitly toggles checkbox)
  const [purePlayOnly, setPurePlayOnly] = useState<boolean>(true);
  const [xAxis, setXAxis] = useState<ValuationXAxisKey>('forward_pe');
  const [yAxis, setYAxis] = useState<ValuationYAxisKey>('operating_margin_pct');
  const [sizeBy, setSizeBy] = useState<ValuationSizeKey>('market_cap_usd_bil');
  const [colorMode, setColorMode] = useState<ValuationColorMode>('layer');
  const [selectedLayerId, setSelectedLayerId] = useState<number | null>(null);
  const [selectedSubsectorCode, setSelectedSubsectorCode] = useState<string | null>(null);

  const [hoveredPoint, setHoveredPoint] = useState<{
    item: ValuationRadarItem;
    svgX: number;
    svgY: number;
  } | null>(null);

  const svgContainerRef = useRef<HTMLDivElement | null>(null);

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

  // Fetch /api/v1/valuation/radar when opened
  useEffect(() => {
    if (!isOpen) return;
    if (cachedRadarResponse && fetchNonce === 0) {
      setPayload(cachedRadarResponse);
      setLoading(false);
      setErrorMsg(null);
      return;
    }

    const controller = new AbortController();
    setLoading(true);
    setErrorMsg(null);

    fetch('/api/v1/valuation/radar', {
      signal: controller.signal,
      cache: fetchNonce > 0 ? 'no-cache' : 'default',
    })
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json();
      })
      .then((json: ValuationRadarResponse) => {
        if (controller.signal.aborted) return;
        cachedRadarResponse = json;
        setPayload(json);
      })
      .catch((err) => {
        if (err?.name === 'AbortError') return;
        setErrorMsg(`無法載入估值雷達資料 (${err?.message || '網路異常'})`);
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      });

    return () => controller.abort();
  }, [isOpen, fetchNonce]);

  // Available subsectors filtered by selected layer
  const availableSubsectors = useMemo(() => {
    const subs: Array<{ code: string; name_zh: string; layer_id: number }> = [];
    for (const l of layers) {
      if (selectedLayerId !== null && l.layer_id !== selectedLayerId) continue;
      for (const s of l.subsectors || []) {
        subs.push({ code: s.code, name_zh: s.name_zh, layer_id: l.layer_id });
      }
    }
    return subs;
  }, [layers, selectedLayerId]);

  const handleLayerChange = (val: string) => {
    const nextLayer = val ? Number(val) : null;
    setSelectedLayerId(nextLayer);
    if (nextLayer !== null && selectedSubsectorCode) {
      const stillValid = layers
        .find((l) => l.layer_id === nextLayer)
        ?.subsectors?.some((s) => s.code === selectedSubsectorCode);
      if (!stillValid) {
        setSelectedSubsectorCode(null);
      }
    }
    setHoveredPoint(null);
  };

  const items = payload?.data || [];

  const partition = useMemo(
    () =>
      partitionValuationRadar(items, {
        purePlayOnly,
        layerId: selectedLayerId,
        subsectorCode: selectedSubsectorCode,
        xAxis,
        yAxis,
        sizeBy,
      }),
    [items, purePlayOnly, selectedLayerId, selectedSubsectorCode, xAxis, yAxis, sizeBy]
  );

  // SVG chart dimensions & coordinate projection
  const SVG_W = 820;
  const SVG_H = 420;
  const PAD_L = 62;
  const PAD_R = 26;
  const PAD_T = 26;
  const PAD_B = 46;
  const PLOT_W = SVG_W - PAD_L - PAD_R;
  const PLOT_H = SVG_H - PAD_T - PAD_B;

  const [xMin, xMax] = useMemo(
    () => computeAxisDomain(partition.plotted.map((p) => p.x), xAxis),
    [partition.plotted, xAxis]
  );
  const [yMin, yMax] = useMemo(
    () => computeAxisDomain(partition.plotted.map((p) => p.y), yAxis),
    [partition.plotted, yAxis]
  );

  const maxSizeValue = useMemo(
    () => Math.max(...partition.plotted.map((p) => p.sizeValue), 1),
    [partition.plotted]
  );

  const projectX = (val: number) =>
    PAD_L + ((val - xMin) / Math.max(xMax - xMin, 1e-6)) * PLOT_W;
  const projectY = (val: number) =>
    PAD_T + PLOT_H * (1 - (val - yMin) / Math.max(yMax - yMin, 1e-6));

  const xTicks = useMemo(() => {
    const count = 5;
    return Array.from({ length: count + 1 }, (_, i) => xMin + ((xMax - xMin) * i) / count);
  }, [xMin, xMax]);

  const yTicks = useMemo(() => {
    const count = 4;
    return Array.from({ length: count + 1 }, (_, i) => yMin + ((yMax - yMin) * i) / count);
  }, [yMin, yMax]);

  const plotBounds = useMemo(
    () => ({
      left: PAD_L,
      right: PAD_L + PLOT_W,
      top: PAD_T,
      bottom: PAD_T + PLOT_H,
    }),
    [PAD_L, PAD_T, PLOT_W, PLOT_H]
  );

  // Separate coincident shared-ticker bubbles (e.g. Apple/Apple Silicon, Samsung Foundry/Memory) visually
  const bubblePositions = useMemo(() => {
    const projected = partition.plotted.map((p) => ({
      nodeId: p.item.node_id,
      cx: PAD_L + ((p.x - xMin) / Math.max(xMax - xMin, 1e-6)) * PLOT_W,
      cy: PAD_T + PLOT_H * (1 - (p.y - yMin) / Math.max(yMax - yMin, 1e-6)),
      r: computeBubbleRadius(p.sizeValue, maxSizeValue),
    }));
    return resolveBubbleDisplayPositions(projected, plotBounds);
  }, [partition.plotted, xMin, xMax, yMin, yMax, maxSizeValue, plotBounds, PAD_L, PAD_T, PLOT_W, PLOT_H]);

  // Decide which bubbles get static text labels (top 10 by sizeValue + all cyclical traps), with deterministic collision avoidance
  const placedStaticLabels = useMemo(() => {
    const sorted = [...partition.plotted].sort((a, b) => b.sizeValue - a.sizeValue);
    const topIds = new Set<string>(sorted.slice(0, 10).map((p) => p.item.node_id));
    const showAll = partition.plotted.length <= 16;

    const candidates = partition.plotted
      .filter((p) => showAll || topIds.has(p.item.node_id) || p.item.cyclical_peak_trap)
      .map((p) => {
        const pos = bubblePositions.get(p.item.node_id);
        const cx = pos ? pos.displayX : PAD_L;
        const cy = pos ? pos.displayY : PAD_T;
        const r = pos ? pos.r : 6;
        const priority =
          (p.item.cyclical_peak_trap ? 1_000_000 : 0) +
          (p.sizeValue || 0);
        return {
          nodeId: p.item.node_id,
          text: p.item.short_en || p.item.name_zh,
          cx,
          cy,
          r,
          isTrap: p.item.cyclical_peak_trap,
          priority,
        };
      });

    // Reserve the 4 corner quadrant watermark regions as soft obstacles
    const watermarkObstacles = [
      { left: PAD_L + 4, right: PAD_L + 215, top: PAD_T + 10, bottom: PAD_T + 30 },
      { left: PAD_L + PLOT_W - 215, right: PAD_L + PLOT_W - 4, top: PAD_T + 10, bottom: PAD_T + 30 },
      { left: PAD_L + 4, right: PAD_L + 215, top: PAD_T + PLOT_H - 24, bottom: PAD_T + PLOT_H - 2 },
      { left: PAD_L + PLOT_W - 215, right: PAD_L + PLOT_W - 4, top: PAD_T + PLOT_H - 24, bottom: PAD_T + PLOT_H - 2 },
    ];

    return computeNonOverlappingLabels(candidates, plotBounds, watermarkObstacles);
  }, [partition.plotted, bubblePositions, plotBounds, PAD_L, PAD_T, PLOT_W, PLOT_H]);

  const xAxisMeta =
    VALUATION_X_AXIS_OPTIONS.find((opt) => opt.key === xAxis) || VALUATION_X_AXIS_OPTIONS[0];
  const yAxisMeta =
    VALUATION_Y_AXIS_OPTIONS.find((opt) => opt.key === yAxis) || VALUATION_Y_AXIS_OPTIONS[0];

  const quadrantLabels = useMemo(() => getQuadrantLabels(xAxis, yAxis), [xAxis, yAxis]);
  const exportRowsCount = partition.plotted.length + partition.outliers.length;

  const handleSelectBubble = (nodeId: string) => {
    onFocusNode(nodeId);
    onClose();
  };

  const handleExportCsv = () => {
    const exportRows = [
      ...partition.plotted.map((p) => p.item),
      ...partition.outliers.map((o) => o.item),
    ];
    const csv = buildValuationRadarCsv(exportRows);
    const stamp = payload?.summary?.as_of_date || new Date().toISOString().slice(0, 10);
    const scopeSlug = purePlayOnly ? 'pure_play' : 'all_listed';
    triggerFileDownload(
      `atlas_valuation_radar_${scopeSlug}_${stamp}.csv`,
      csv,
      'text/csv;charset=utf-8'
    );
  };

  const handleExportJson = () => {
    const exportRows = [
      ...partition.plotted.map((p) => p.item),
      ...partition.outliers.map((o) => o.item),
    ];
    const jsonText = buildValuationRadarJson(exportRows, {
      pure_play_only: purePlayOnly,
      layer_id: selectedLayerId,
      subsector_code: selectedSubsectorCode,
      x_axis: xAxis,
      y_axis: yAxis,
      size_by: sizeBy,
      color_mode: colorMode,
      plotted_count: partition.plotted.length,
      outliers_count: partition.outliers.length,
      median_x: partition.medianX,
      median_y: partition.medianY,
      as_of_date: payload?.summary?.as_of_date ?? null,
    });
    const stamp = payload?.summary?.as_of_date || new Date().toISOString().slice(0, 10);
    const scopeSlug = purePlayOnly ? 'pure_play' : 'all_listed';
    triggerFileDownload(
      `atlas_valuation_radar_${scopeSlug}_${stamp}.json`,
      jsonText,
      'application/json;charset=utf-8'
    );
  };

  if (!isOpen) return null;

  const trapPlottedCount = partition.plotted.filter((p) => p.item.cyclical_peak_trap).length;
  const medianSvgX = partition.medianX !== null ? projectX(partition.medianX) : null;
  const medianSvgY = partition.medianY !== null ? projectY(partition.medianY) : null;

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/70 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="valuation-radar-title"
        data-testid="valuation-radar-drawer"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-[1040px] h-full bg-slate-950 border-l border-slate-800 shadow-2xl flex flex-col overflow-hidden"
      >
        {/* Top Header */}
        <div className="px-5 py-3.5 bg-slate-900/95 border-b border-slate-800 flex items-center justify-between gap-3 shrink-0 flex-wrap">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="p-2 rounded-xl bg-emerald-950/90 border border-emerald-700/80 text-emerald-400 shrink-0">
              <Radar className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h2
                  id="valuation-radar-title"
                  className="text-sm sm:text-base font-bold text-slate-100"
                >
                  估值與景氣雷達 (Valuation &amp; Cycle Radar)
                </h2>
                {payload?.summary?.as_of_date && (
                  <span
                    data-testid="valuation-radar-as-of-date"
                    className="text-[10px] font-mono px-2 py-0.5 rounded bg-slate-800 text-emerald-300 border border-emerald-800/70"
                  >
                    基準日: {payload.summary.as_of_date}
                  </span>
                )}
              </div>
              <p className="text-[11px] text-slate-400 truncate">
                公開上市真實倍數 × 獲利能力 / 系統外溢 VAaR 四象限定位（零捏造私募報價・景氣高點低 P/E 陷阱防呆）
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              data-testid="valuation-refresh-btn"
              onClick={() => {
                cachedRadarResponse = null;
                setFetchNonce((n) => n + 1);
              }}
              disabled={loading}
              className="flex items-center gap-1 px-2 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-50 text-slate-200 border border-slate-700 text-xs font-semibold transition-colors"
              title="重新從後端載入最新估值與財報快照"
            >
              <RefreshCw className={`w-3.5 h-3.5 text-emerald-400 ${loading ? 'animate-spin' : ''}`} />
              <span className="hidden sm:inline">重整</span>
            </button>
            <button
              type="button"
              data-testid="valuation-export-csv-btn"
              onClick={handleExportCsv}
              disabled={exportRowsCount === 0}
              className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-50 text-slate-200 border border-slate-700 text-xs font-semibold transition-colors"
              title="匯出目前篩選結果 CSV (含 UTF-8 BOM 與公式注入防護)"
            >
              <Download className="w-3.5 h-3.5 text-emerald-400" />
              CSV
            </button>
            <button
              type="button"
              data-testid="valuation-export-json-btn"
              onClick={handleExportJson}
              disabled={exportRowsCount === 0}
              className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-50 text-slate-200 border border-slate-700 text-xs font-semibold transition-colors"
              title="匯出目前篩選結果 JSON"
            >
              <FileJson className="w-3.5 h-3.5 text-sky-400" />
              JSON
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="關閉估值雷達"
              data-testid="close-valuation-radar-btn"
              className="p-1.5 rounded-lg hover:bg-slate-800 text-slate-400 hover:text-slate-100 transition-colors"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Control Bar */}
        <div className="px-5 py-3 bg-slate-900/60 border-b border-slate-800 space-y-2.5 shrink-0">
          {/* Row 1: Pure-Play Default Guardrail + Scope Status Pills */}
          <div className="flex items-center justify-between gap-2.5 flex-wrap">
            <div className="flex items-center gap-2.5 flex-wrap">
              <span
                data-testid="valuation-scope-badge"
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold border ${
                  purePlayOnly
                    ? 'bg-emerald-950/80 text-emerald-300 border-emerald-700/80'
                    : 'bg-sky-950/80 text-sky-200 border-sky-700/80'
                }`}
              >
                <Building2 className="w-3.5 h-3.5" />
                {purePlayOnly ? '僅 Pure-Play 獨立主體' : 'Pure-Play + 多角化母公司估值'}
              </span>

              <label
                htmlFor="valuation-include-parent-checkbox"
                className="inline-flex items-center gap-2 px-2.5 py-1 rounded-lg bg-slate-900 border border-slate-700/80 hover:border-sky-600/70 cursor-pointer text-xs text-slate-200 select-none"
              >
                <input
                  id="valuation-include-parent-checkbox"
                  data-testid="valuation-include-parent-toggle"
                  type="checkbox"
                  checked={!purePlayOnly}
                  onChange={(e) => {
                    setPurePlayOnly(!e.target.checked);
                    setHoveredPoint(null);
                  }}
                  className="rounded border-slate-600 bg-slate-800 text-sky-500 focus:ring-sky-500"
                />
                <span>
                  納入多角化事業部{' '}
                  <span className="text-[11px] font-mono text-sky-300">
                    (BUSINESS_UNIT · 母公司估值)
                  </span>
                </span>
              </label>
            </div>

            <div className="flex items-center gap-2 text-[11px] font-mono flex-wrap">
              <span
                data-testid="valuation-plotted-count"
                className="px-2 py-0.5 rounded bg-slate-800 text-emerald-300 border border-slate-700"
              >
                繪圖 {partition.plotted.length} 家
              </span>
              <span
                data-testid="valuation-outlier-count"
                className="px-2 py-0.5 rounded bg-slate-800 text-slate-300 border border-slate-700"
              >
                觀察區 {partition.outliers.length} 家
              </span>
              {purePlayOnly && partition.excludedParentCount > 0 && (
                <span className="px-2 py-0.5 rounded bg-sky-950/60 text-sky-300 border border-sky-800/70">
                  已隔離母公司估值 {partition.excludedParentCount} 家
                </span>
              )}
              {trapPlottedCount > 0 && (
                <span
                  data-testid="valuation-trap-count"
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-amber-950/80 text-amber-300 border border-amber-700/80"
                >
                  <AlertTriangle className="w-3 h-3 text-amber-400" />
                  景氣高點警示 {trapPlottedCount} 家
                </span>
              )}
            </div>
          </div>

          {/* Row 2: Axis, Bubble Size, Color Mode, Layer & MECE Subsector Selectors */}
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2 text-xs">
            <label className="space-y-1">
              <span className="text-[10px] text-slate-400 block font-semibold">X 軸 (估值倍數 / 位階)</span>
              <select
                data-testid="valuation-xaxis-select"
                value={xAxis}
                onChange={(e) => {
                  setXAxis(e.target.value as ValuationXAxisKey);
                  setHoveredPoint(null);
                }}
                className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2 py-1.5 text-xs text-slate-100 focus:outline-none focus:border-emerald-500"
              >
                {VALUATION_X_AXIS_OPTIONS.map((opt) => (
                  <option key={opt.key} value={opt.key}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </label>

            <label className="space-y-1">
              <span className="text-[10px] text-slate-400 block font-semibold">Y 軸 (獲利 / 系統外溢)</span>
              <select
                data-testid="valuation-yaxis-select"
                value={yAxis}
                onChange={(e) => {
                  setYAxis(e.target.value as ValuationYAxisKey);
                  setHoveredPoint(null);
                }}
                className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2 py-1.5 text-xs text-slate-100 focus:outline-none focus:border-emerald-500"
              >
                {VALUATION_Y_AXIS_OPTIONS.map((opt) => (
                  <option key={opt.key} value={opt.key}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </label>

            <label className="space-y-1">
              <span className="text-[10px] text-slate-400 block font-semibold">氣泡大小</span>
              <select
                data-testid="valuation-size-select"
                value={sizeBy}
                onChange={(e) => setSizeBy(e.target.value as ValuationSizeKey)}
                className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2 py-1.5 text-xs text-slate-100 focus:outline-none focus:border-emerald-500"
              >
                <option value="market_cap_usd_bil">市值 ($B)</option>
                <option value="spillover_value_added_loss_bil">系統性外溢 VAaR ($B)</option>
              </select>
            </label>

            <label className="space-y-1">
              <span className="text-[10px] text-slate-400 block font-semibold">色彩編碼</span>
              <select
                data-testid="valuation-color-select"
                value={colorMode}
                onChange={(e) => setColorMode(e.target.value as ValuationColorMode)}
                className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2 py-1.5 text-xs text-slate-100 focus:outline-none focus:border-emerald-500"
              >
                <option value="layer">L1–L8 層級</option>
                <option value="moat">護城河等級</option>
                <option value="geopolitics">地緣政治狀態</option>
              </select>
            </label>

            <label className="space-y-1">
              <span className="text-[10px] text-slate-400 flex items-center gap-1 font-semibold">
                <Layers className="w-3 h-3 text-indigo-400" />
                層級篩選
              </span>
              <select
                data-testid="valuation-layer-filter"
                value={selectedLayerId ?? ''}
                onChange={(e) => handleLayerChange(e.target.value)}
                className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2 py-1.5 text-xs text-slate-100 focus:outline-none focus:border-emerald-500"
              >
                <option value="">全 8 層供應鏈</option>
                {layers.map((l) => (
                  <option key={l.layer_id} value={l.layer_id}>
                    {l.code} · {l.name_zh}
                  </option>
                ))}
              </select>
            </label>

            <label className="space-y-1">
              <span className="text-[10px] text-slate-400 flex items-center gap-1 font-semibold">
                <Filter className="w-3 h-3 text-cyan-400" />
                MECE 次產業同業
              </span>
              <select
                data-testid="valuation-subsector-filter"
                value={selectedSubsectorCode ?? ''}
                onChange={(e) => {
                  setSelectedSubsectorCode(e.target.value || null);
                  setHoveredPoint(null);
                }}
                className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2 py-1.5 text-xs text-slate-100 focus:outline-none focus:border-emerald-500"
              >
                <option value="">全部次產業 ({availableSubsectors.length})</option>
                {availableSubsectors.map((s) => (
                  <option key={s.code} value={s.code}>
                    L{s.layer_id} · {s.name_zh}
                  </option>
                ))}
              </select>
            </label>
          </div>
        </div>

        {/* Main Scrollable Body */}
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
          {loading ? (
            <div className="h-80 flex items-center justify-center rounded-xl bg-slate-900/60 border border-slate-800 text-xs font-mono text-emerald-300">
              載入 101 家企業估值與景氣雷達資料中...
            </div>
          ) : errorMsg ? (
            <div className="p-6 rounded-xl bg-rose-950/30 border border-rose-800/70 text-center space-y-3">
              <AlertTriangle className="w-7 h-7 text-rose-400 mx-auto" />
              <div className="text-xs text-rose-200">{errorMsg}</div>
              <button
                type="button"
                onClick={() => setFetchNonce((n) => n + 1)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-semibold text-slate-100 border border-slate-700"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                重新載入
              </button>
            </div>
          ) : (
            <>
              {/* Interactive Pure-SVG Scatter Plot Card */}
              <div
                ref={svgContainerRef}
                className="relative rounded-xl bg-slate-900/75 border border-slate-800 p-3 shadow-inner"
              >
                {partition.plotted.length === 0 ? (
                  <div
                    data-testid="valuation-empty-plot"
                    className="h-72 flex flex-col items-center justify-center text-center gap-2.5 px-6 text-xs text-slate-400"
                  >
                    <Info className="w-6 h-6 text-slate-500" />
                    {purePlayOnly && partition.excludedParentCount > 0 ? (
                      <>
                        <p className="text-slate-300">
                          此篩選範圍內的{' '}
                          <strong className="font-mono text-sky-300">
                            {partition.excludedParentCount}
                          </strong>{' '}
                          家企業皆屬多角化事業部（母公司估值 <span className="font-mono">PARENT_EQUITY</span>），目前已由 Pure-Play 預設模式隔離。
                        </p>
                        <button
                          type="button"
                          data-testid="valuation-enable-parent-cta"
                          onClick={() => {
                            setPurePlayOnly(false);
                            setHoveredPoint(null);
                          }}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-sky-950/90 hover:bg-sky-900 text-sky-200 border border-sky-700/80 text-xs font-semibold transition-colors"
                        >
                          <Building2 className="w-3.5 h-3.5" />
                          納入多角化事業部 (母公司估值) 檢視
                        </button>
                      </>
                    ) : (
                      <p>目前篩選條件下無有效公開估值點可繪製（請見下方離群／私有觀察區或調整篩選）。</p>
                    )}
                  </div>
                ) : (
                  <svg
                    data-testid="valuation-scatter-svg"
                    viewBox={`0 0 ${SVG_W} ${SVG_H}`}
                    className="w-full h-auto max-h-[440px] select-none"
                    role="img"
                    aria-label="估值倍數與獲利能力四象限散佈圖"
                    onMouseLeave={() => setHoveredPoint(null)}
                  >
                    {/* Plot background */}
                    <rect
                      x={PAD_L}
                      y={PAD_T}
                      width={PLOT_W}
                      height={PLOT_H}
                      rx={4}
                      fill="#0B1120"
                      stroke="#1E293B"
                      strokeWidth={1}
                    />

                    {/* Subtle Top-Left Sweet Spot quadrant tint */}
                    {medianSvgX !== null && medianSvgY !== null && (
                      <rect
                        x={PAD_L}
                        y={PAD_T}
                        width={Math.max(medianSvgX - PAD_L, 0)}
                        height={Math.max(medianSvgY - PAD_T, 0)}
                        fill="rgba(16, 185, 129, 0.05)"
                      />
                    )}

                    {/* Horizontal Grid Lines & Y-Axis Ticks */}
                    {yTicks.map((tv, idx) => {
                      const py = projectY(tv);
                      return (
                        <g key={`yt-${idx}`}>
                          <line
                            x1={PAD_L}
                            y1={py}
                            x2={PAD_L + PLOT_W}
                            y2={py}
                            stroke="#1E293B"
                            strokeWidth={1}
                            strokeDasharray="2 3"
                          />
                          <text
                            x={PAD_L - 8}
                            y={py + 3}
                            textAnchor="end"
                            fill="#94A3B8"
                            fontSize="10"
                            fontFamily="monospace"
                          >
                            {formatYAxisTick(tv, yAxis)}
                          </text>
                        </g>
                      );
                    })}

                    {/* Vertical Grid Lines & X-Axis Ticks */}
                    {xTicks.map((tv, idx) => {
                      const px = projectX(tv);
                      return (
                        <g key={`xt-${idx}`}>
                          <line
                            x1={px}
                            y1={PAD_T}
                            x2={px}
                            y2={PAD_T + PLOT_H}
                            stroke="#1E293B"
                            strokeWidth={1}
                            strokeDasharray="2 3"
                          />
                          <text
                            x={px}
                            y={PAD_T + PLOT_H + 16}
                            textAnchor="middle"
                            fill="#94A3B8"
                            fontSize="10"
                            fontFamily="monospace"
                          >
                            {formatXAxisTick(tv, xAxis)}
                          </text>
                        </g>
                      );
                    })}

                    {/* Zero line for Y-axis when negative margins exist */}
                    {yMin < 0 && yMax > 0 && (
                      <line
                        x1={PAD_L}
                        y1={projectY(0)}
                        x2={PAD_L + PLOT_W}
                        y2={projectY(0)}
                        stroke="#475569"
                        strokeWidth={1}
                      />
                    )}

                    {/* Dynamic Sample Median Crosshairs */}
                    {medianSvgX !== null && (
                      <g data-testid="valuation-median-x-line">
                        <line
                          x1={medianSvgX}
                          y1={PAD_T}
                          x2={medianSvgX}
                          y2={PAD_T + PLOT_H}
                          stroke="#38BDF8"
                          strokeOpacity={0.55}
                          strokeWidth={1.3}
                          strokeDasharray="5 4"
                        />
                        <text
                          x={Math.min(Math.max(medianSvgX + 4, PAD_L + 4), PAD_L + PLOT_W - 86)}
                          y={PAD_T + 12}
                          fill="#38BDF8"
                          fontSize="9.5"
                          fontFamily="monospace"
                        >
                          中位數 {formatXAxisTick(partition.medianX!, xAxis)}
                        </text>
                      </g>
                    )}

                    {medianSvgY !== null && (
                      <g data-testid="valuation-median-y-line">
                        <line
                          x1={PAD_L}
                          y1={medianSvgY}
                          x2={PAD_L + PLOT_W}
                          y2={medianSvgY}
                          stroke="#38BDF8"
                          strokeOpacity={0.55}
                          strokeWidth={1.3}
                          strokeDasharray="5 4"
                        />
                        <text
                          x={PAD_L + PLOT_W - 6}
                          y={Math.max(medianSvgY - 4, PAD_T + 12)}
                          textAnchor="end"
                          fill="#38BDF8"
                          fontSize="9.5"
                          fontFamily="monospace"
                        >
                          中位數 {formatYAxisTick(partition.medianY!, yAxis)}
                        </text>
                      </g>
                    )}

                    {/* Four Quadrant Corner Watermarks */}
                    <text
                      x={PAD_L + 8}
                      y={PAD_T + 24}
                      fill="#34D399"
                      fillOpacity={0.75}
                      fontSize="10"
                      fontWeight={600}
                    >
                      {quadrantLabels.topLeft} ({partition.quadrantCounts.topLeft})
                    </text>
                    <text
                      x={PAD_L + PLOT_W - 8}
                      y={PAD_T + 24}
                      textAnchor="end"
                      fill="#93C5FD"
                      fillOpacity={0.75}
                      fontSize="10"
                      fontWeight={600}
                    >
                      {quadrantLabels.topRight} ({partition.quadrantCounts.topRight})
                    </text>
                    <text
                      x={PAD_L + 8}
                      y={PAD_T + PLOT_H - 8}
                      fill="#94A3B8"
                      fillOpacity={0.75}
                      fontSize="10"
                      fontWeight={600}
                    >
                      {quadrantLabels.bottomLeft} ({partition.quadrantCounts.bottomLeft})
                    </text>
                    <text
                      x={PAD_L + PLOT_W - 8}
                      y={PAD_T + PLOT_H - 8}
                      textAnchor="end"
                      fill="#FDBA74"
                      fillOpacity={0.75}
                      fontSize="10"
                      fontWeight={600}
                    >
                      {quadrantLabels.bottomRight} ({partition.quadrantCounts.bottomRight})
                    </text>

                    {/* Axis Titles */}
                    <text
                      x={PAD_L + PLOT_W / 2}
                      y={SVG_H - 8}
                      textAnchor="middle"
                      fill="#CBD5E1"
                      fontSize="11"
                      fontWeight={600}
                    >
                      {xAxisMeta.label}
                    </text>
                    <text
                      x={16}
                      y={PAD_T + PLOT_H / 2}
                      textAnchor="middle"
                      fill="#CBD5E1"
                      fontSize="11"
                      fontWeight={600}
                      transform={`rotate(-90 16 ${PAD_T + PLOT_H / 2})`}
                    >
                      {yAxisMeta.label}
                    </text>

                    {/* Subtle tether connectors for visually separated coincident shared-ticker bubbles */}
                    {partition.plotted.map((p) => {
                      const pos = bubblePositions.get(p.item.node_id);
                      if (!pos || !pos.wasOffset) return null;
                      return (
                        <g key={`tether-${p.item.node_id}`} style={{ pointerEvents: 'none' }}>
                          <line
                            x1={pos.anchorX}
                            y1={pos.anchorY}
                            x2={pos.displayX}
                            y2={pos.displayY}
                            stroke="#38BDF8"
                            strokeOpacity={0.45}
                            strokeWidth={1}
                            strokeDasharray="2 2"
                          />
                          <circle
                            cx={pos.anchorX}
                            cy={pos.anchorY}
                            r={2}
                            fill="#38BDF8"
                            fillOpacity={0.7}
                          />
                        </g>
                      );
                    })}

                    {/* Scatter Bubbles (render largest first so small bubbles remain clickable on top) */}
                    {[...partition.plotted]
                      .sort((a, b) => b.sizeValue - a.sizeValue)
                      .map((p) => {
                        const pos = bubblePositions.get(p.item.node_id);
                        const cx = pos ? pos.displayX : projectX(p.x);
                        const cy = pos ? pos.displayY : projectY(p.y);
                        const r = pos ? pos.r : computeBubbleRadius(p.sizeValue, maxSizeValue);
                        const fillHex = getBubbleColor(p.item, colorMode);
                        const isHovered = hoveredPoint?.item.node_id === p.item.node_id;
                        const isTrap = p.item.cyclical_peak_trap;
                        const isParentEq = p.item.valuation_scope === 'PARENT_EQUITY';

                        return (
                          <g
                            key={p.item.node_id}
                            data-testid={`valuation-bubble-${p.item.node_id}`}
                            data-node-id={p.item.node_id}
                            data-valuation-scope={p.item.valuation_scope}
                            data-cyclical-trap={isTrap ? 'true' : 'false'}
                            role="button"
                            tabIndex={0}
                            aria-label={`${p.item.name_zh} (${p.item.short_en})，${xAxisMeta.shortLabel} ${formatXAxisTick(p.x, xAxis)}，${yAxisMeta.shortLabel} ${formatYAxisTick(p.y, yAxis)}`}
                            className="cursor-pointer focus:outline-none"
                            onMouseEnter={() =>
                              setHoveredPoint({ item: p.item, svgX: cx, svgY: cy })
                            }
                            onFocus={() =>
                              setHoveredPoint({ item: p.item, svgX: cx, svgY: cy })
                            }
                            onBlur={() => setHoveredPoint(null)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' || e.key === ' ') {
                                e.preventDefault();
                                handleSelectBubble(p.item.node_id);
                              }
                            }}
                            onClick={() => handleSelectBubble(p.item.node_id)}
                          >
                            {/* Amber double-ring highlight for cyclical_peak_trap */}
                            {isTrap && (
                              <>
                                <circle
                                  cx={cx}
                                  cy={cy}
                                  r={r + 5.5}
                                  fill="none"
                                  stroke="#F59E0B"
                                  strokeWidth={1.6}
                                  strokeOpacity={0.95}
                                />
                                <circle
                                  cx={cx}
                                  cy={cy}
                                  r={r + 2.5}
                                  fill="none"
                                  stroke="#FCD34D"
                                  strokeWidth={1.2}
                                  strokeDasharray="3 2"
                                />
                              </>
                            )}

                            {/* Dashed outer ring for PARENT_EQUITY (BUSINESS_UNIT / INTERNAL_DIVISION) */}
                            {isParentEq && !isTrap && (
                              <circle
                                cx={cx}
                                cy={cy}
                                r={r + 3}
                                fill="none"
                                stroke="#38BDF8"
                                strokeWidth={1.3}
                                strokeDasharray="3 2"
                                strokeOpacity={0.85}
                              />
                            )}

                            <circle
                              cx={cx}
                              cy={cy}
                              r={isHovered ? r + 1.5 : r}
                              fill={fillHex}
                              fillOpacity={isHovered ? 0.92 : 0.72}
                              stroke={isHovered ? '#FFFFFF' : isTrap ? '#F59E0B' : '#0F172A'}
                              strokeWidth={isHovered ? 2 : 1.3}
                            />
                          </g>
                        );
                      })}

                    {/* Collision-free static labels rendered above all circles */}
                    <g data-testid="valuation-static-labels" style={{ pointerEvents: 'none' }}>
                      {placedStaticLabels.map((lbl) => {
                        if (hoveredPoint?.item.node_id === lbl.nodeId) return null;
                        const point = partition.plotted.find((p) => p.item.node_id === lbl.nodeId);
                        const pos = bubblePositions.get(lbl.nodeId);
                        const isTrap = Boolean(point?.item.cyclical_peak_trap);
                        return (
                          <g key={`lbl-${lbl.nodeId}`} data-testid={`valuation-label-${lbl.nodeId}`}>
                            {lbl.showLeader && pos && (
                              <line
                                x1={pos.displayX}
                                y1={pos.displayY}
                                x2={lbl.x}
                                y2={lbl.y - 3}
                                stroke={isTrap ? '#F59E0B' : '#64748B'}
                                strokeOpacity={0.55}
                                strokeWidth={0.8}
                              />
                            )}
                            <text
                              x={lbl.x}
                              y={lbl.y}
                              textAnchor={lbl.textAnchor}
                              fill={isTrap ? '#FDE68A' : '#E2E8F0'}
                              fontSize="9"
                              fontWeight={isTrap ? 700 : 500}
                              paintOrder="stroke"
                              stroke="#0B1120"
                              strokeWidth={2.5}
                              strokeLinejoin="round"
                            >
                              {lbl.text}
                            </text>
                          </g>
                        );
                      })}

                      {/* Active hovered bubble highlight label (clamped strictly inside plot bounds) */}
                      {hoveredPoint && (() => {
                        const pos = bubblePositions.get(hoveredPoint.item.node_id);
                        if (!pos) return null;
                        const text = hoveredPoint.item.short_en || hoveredPoint.item.name_zh;
                        const estW = Math.max(text.length * 7.2, 24);
                        const clampedX = Math.min(
                          Math.max(pos.displayX, PAD_L + estW / 2 + 6),
                          PAD_L + PLOT_W - estW / 2 - 6
                        );
                        const clampedY = Math.max(
                          pos.displayY - pos.r - (hoveredPoint.item.cyclical_peak_trap ? 9 : 6),
                          PAD_T + 14
                        );
                        return (
                          <text
                            data-testid="valuation-hovered-label"
                            x={clampedX}
                            y={clampedY}
                            textAnchor="middle"
                            fill="#FFFFFF"
                            fontSize="10.5"
                            fontWeight={700}
                            paintOrder="stroke"
                            stroke="#020617"
                            strokeWidth={3.2}
                            strokeLinejoin="round"
                          >
                            {text}
                          </text>
                        );
                      })()}
                    </g>
                  </svg>
                )}

                {/* Rich Floating Hover Tooltip */}
                {hoveredPoint && (() => {
                  const h = hoveredPoint.item;
                  const placeLeft = hoveredPoint.svgX > SVG_W * 0.56;
                  const omSpread =
                    h.operating_margin_pct !== null && h.through_the_cycle_om_pct !== null
                      ? h.operating_margin_pct - h.through_the_cycle_om_pct
                      : null;

                  return (
                    <div
                      data-testid="valuation-tooltip"
                      style={{
                        left: placeLeft ? '16px' : undefined,
                        right: placeLeft ? undefined : '16px',
                        top: '16px',
                      }}
                      className="pointer-events-none absolute z-20 w-72 rounded-xl bg-slate-950/95 border border-slate-700 p-3 shadow-2xl text-[11px] space-y-2 backdrop-blur-md"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="font-bold text-slate-100 truncate">
                            {h.name_zh}{' '}
                            <span className="text-sky-400 font-mono text-[10px]">
                              ({h.short_en})
                            </span>
                          </div>
                          <div className="text-[10px] text-slate-400 font-mono">
                            {h.ticker || 'N/A'} · L{h.layer_id} · {h.subsector_name_zh || '—'}
                          </div>
                        </div>
                        <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-slate-800 text-slate-200 border border-slate-700 shrink-0">
                          {h.market_cap_usd_bil != null ? `$${h.market_cap_usd_bil.toFixed(1)}B` : '—'}
                        </span>
                      </div>

                      {h.valuation_scope === 'PARENT_EQUITY' && (
                        <div className="px-2 py-1 rounded bg-sky-950/80 border border-sky-700/80 text-[10px] text-sky-200">
                          {h.entity_scope === 'INTERNAL_DIVISION'
                            ? '內部部門 · 母公司股權估值 (PARENT_EQUITY)：反映上市母公司合併股權倍數'
                            : '母公司股權估值 (PARENT_EQUITY)：反映上市母公司合併股權倍數'}
                          {h.segment_operating_margin_pct != null && (
                            <> · 部門 OM {h.segment_operating_margin_pct.toFixed(1)}%</>
                          )}
                        </div>
                      )}

                      {h.cyclical_peak_trap && (
                        <div className="px-2 py-1 rounded bg-amber-950/90 border border-amber-600/90 text-[10px] text-amber-200 flex items-start gap-1.5">
                          <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0 mt-0.5" />
                          <span>
                            <strong>景氣高點低 P/E 陷阱：</strong>合併 OM 較 3Y-4Y 均值高{' '}
                            <strong className="font-mono">
                              {omSpread !== null ? `+${omSpread.toFixed(1)} pp` : '≥12 pp'}
                            </strong>
                            ，低倍數可能反映盈餘週期頂峰。
                          </span>
                        </div>
                      )}

                      <div className="grid grid-cols-2 gap-1.5 font-mono text-[10px]">
                        <div className="bg-slate-900/90 rounded px-2 py-1 border border-slate-800">
                          <span className="text-slate-400 block font-sans">股價 / 52W 位階</span>
                          <span className="text-slate-100 font-semibold">
                            {formatPrice(h.share_price_local, h.price_currency)}
                          </span>{' '}
                          <span className="text-emerald-300">
                            ({formatPct(h.price_52w_position_pct)})
                          </span>
                        </div>
                        <div className="bg-slate-900/90 rounded px-2 py-1 border border-slate-800">
                          <span className="text-slate-400 block font-sans">Forward / Trailing P/E</span>
                          <span className="text-amber-300 font-semibold">
                            {formatMultiple(h.forward_pe)}
                          </span>{' '}
                          <span className="text-slate-400">/ {formatMultiple(h.trailing_pe)}</span>
                        </div>
                        <div className="bg-slate-900/90 rounded px-2 py-1 border border-slate-800">
                          <span className="text-slate-400 block font-sans">EV/EBITDA · EV/Sales</span>
                          <span className="text-sky-300 font-semibold">
                            {formatMultiple(h.ev_to_ebitda)}
                          </span>{' '}
                          <span className="text-slate-400">/ {formatMultiple(h.ev_to_sales)}</span>
                        </div>
                        <div className="bg-slate-900/90 rounded px-2 py-1 border border-slate-800">
                          <span className="text-slate-400 block font-sans">OM% / TTC OM%</span>
                          <span className="text-indigo-300 font-semibold">
                            {formatPct(h.operating_margin_pct)}
                          </span>{' '}
                          <span className="text-slate-400">
                            / {formatPct(h.through_the_cycle_om_pct)}
                          </span>
                        </div>
                      </div>

                      <div className="flex items-center justify-between text-[10px] text-slate-400 pt-1 border-t border-slate-800">
                        <span>
                          90d 外溢 VAaR:{' '}
                          <strong className="font-mono text-rose-300">
                            ${h.spillover_value_added_loss_bil.toFixed(2)}B
                          </strong>
                        </span>
                        <span className="text-emerald-300">點擊氣泡聚焦節點 →</span>
                      </div>
                    </div>
                  );
                })()}

                {/* Legend Strip */}
                <div className="mt-2.5 pt-2 border-t border-slate-800/80 flex items-center justify-between gap-2 flex-wrap text-[10px] text-slate-400">
                  <div className="flex items-center gap-2.5 flex-wrap">
                    {colorMode === 'layer' &&
                      Object.entries(LAYER_COLORS).map(([lid, cfg]) => (
                        <span key={lid} className="inline-flex items-center gap-1">
                          <span
                            className="w-2.5 h-2.5 rounded-full"
                            style={{ backgroundColor: cfg.hex }}
                          />
                          {cfg.label}
                        </span>
                      ))}
                    {colorMode === 'moat' &&
                      Object.entries(MOAT_COLORS).map(([k, cfg]) => (
                        <span key={k} className="inline-flex items-center gap-1">
                          <span
                            className="w-2.5 h-2.5 rounded-full"
                            style={{ backgroundColor: cfg.hex }}
                          />
                          {cfg.label}
                        </span>
                      ))}
                    {colorMode === 'geopolitics' &&
                      Object.entries(GEO_COLORS).map(([k, cfg]) => (
                        <span key={k} className="inline-flex items-center gap-1">
                          <span
                            className="w-2.5 h-2.5 rounded-full"
                            style={{ backgroundColor: cfg.hex }}
                          />
                          {cfg.label}
                        </span>
                      ))}
                  </div>

                  <div className="flex items-center gap-3 shrink-0">
                    <span className="inline-flex items-center gap-1 text-amber-300">
                      <span className="w-3 h-3 rounded-full border-2 border-amber-400 ring-1 ring-amber-300/60" />
                      景氣高點低 P/E 陷阱
                    </span>
                    {!purePlayOnly && (
                      <span className="inline-flex items-center gap-1 text-sky-300">
                        <span className="w-3 h-3 rounded-full border border-dashed border-sky-400" />
                        母公司估值 (PARENT_EQUITY)
                      </span>
                    )}
                  </div>
                </div>
              </div>

              {/* Dedicated Outlier / Loss-Making / Private Tray */}
              <div
                data-testid="valuation-outlier-tray"
                className="rounded-xl bg-slate-900/75 border border-slate-800 p-3.5 space-y-2.5"
              >
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-2">
                    <ShieldAlert className="w-4 h-4 text-amber-400" />
                    <h3 className="text-xs font-bold text-slate-200">
                      未繪製企業觀察區：離群倍數・虧損負值・私有/下市無公開報價 ({partition.outliers.length} 家)
                    </h3>
                  </div>
                  <span className="text-[10px] text-slate-400">
                    點擊任一企業立即聚焦畫布並檢視完整財報面板
                  </span>
                </div>

                {partition.outliers.length === 0 ? (
                  <div className="text-xs text-slate-500 py-2">
                    {partition.plotted.length === 0 && purePlayOnly && partition.excludedParentCount > 0
                      ? `目前無私有或離群企業；符合此篩選的 ${partition.excludedParentCount} 家企業皆屬母公司估值 (PARENT_EQUITY)，可於上方勾選「納入多角化事業部」檢視。`
                      : partition.plotted.length === 0
                      ? '目前篩選範圍內無符合條件之企業。'
                      : '目前篩選範圍內所有企業皆具有效公開估值並已繪製於上方散佈圖。'}
                  </div>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                    {partition.outliers.map((entry) => {
                      const rawBadge = formatRawMetricBadge(entry.rawX, xAxis);
                      const reasonClass =
                        entry.reasonCode === 'PRIVATE_NO_QUOTE'
                          ? 'bg-slate-800 text-slate-300 border-slate-600'
                          : entry.reasonCode === 'EXTREME_HIGH_MULTIPLE'
                          ? 'bg-amber-950/80 text-amber-300 border-amber-700/80'
                          : entry.reasonCode === 'NEGATIVE_OR_LOSS_MAKING'
                          ? 'bg-rose-950/80 text-rose-300 border-rose-700/80'
                          : 'bg-indigo-950/80 text-indigo-300 border-indigo-700/80';

                      return (
                        <button
                          key={entry.item.node_id}
                          type="button"
                          data-testid={`outlier-item-${entry.item.node_id}`}
                          onClick={() => handleSelectBubble(entry.item.node_id)}
                          className="text-left p-2.5 rounded-lg bg-slate-950/85 hover:bg-slate-800/80 border border-slate-800 hover:border-emerald-700/70 transition-all flex items-start justify-between gap-2 group"
                        >
                          <div className="min-w-0 space-y-1">
                            <div className="text-xs font-semibold text-slate-200 group-hover:text-emerald-300 truncate flex items-center gap-1.5">
                              <span>{entry.item.name_zh}</span>
                              <span className="text-[10px] font-mono text-sky-400">
                                ({entry.item.short_en})
                              </span>
                            </div>
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <span
                                className={`text-[9px] font-semibold px-1.5 py-0.5 rounded border ${reasonClass}`}
                              >
                                {entry.reasonLabel}
                              </span>
                              {rawBadge && (
                                <span className="text-[10px] font-mono text-slate-300">
                                  {xAxisMeta.shortLabel}: {rawBadge}
                                </span>
                              )}
                            </div>
                            <div className="text-[10px] font-mono text-slate-500">
                              L{entry.item.layer_id} · {entry.item.ticker || 'PRIVATE'} · OM{' '}
                              {formatPct(entry.item.operating_margin_pct)}
                            </div>
                          </div>
                          <Crosshair className="w-3.5 h-3.5 text-slate-500 group-hover:text-emerald-400 shrink-0 mt-0.5" />
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
