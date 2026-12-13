import { ValuationRadarItem } from '../types/atlas';

export type ValuationXAxisKey =
  | 'forward_pe'
  | 'trailing_pe'
  | 'ev_to_ebitda'
  | 'ev_to_sales'
  | 'price_52w_position_pct';

export type ValuationYAxisKey =
  | 'operating_margin_pct'
  | 'through_the_cycle_om_pct'
  | 'gross_margin_pct'
  | 'spillover_value_added_loss_bil'
  | 'rd_intensity_pct';

export type ValuationSizeKey = 'market_cap_usd_bil' | 'spillover_value_added_loss_bil';

export type ValuationColorMode = 'layer' | 'moat' | 'geopolitics';

export type ValuationQuadrant = 'TOP_LEFT' | 'TOP_RIGHT' | 'BOTTOM_LEFT' | 'BOTTOM_RIGHT';

export type OutlierReasonCode =
  | 'PRIVATE_NO_QUOTE'
  | 'MISSING_METRIC'
  | 'NEGATIVE_OR_LOSS_MAKING'
  | 'EXTREME_HIGH_MULTIPLE'
  | 'INVALID_RANGE'
  | 'MISSING_Y_METRIC';

export interface ValuationFilterOptions {
  purePlayOnly: boolean;
  layerId?: number | null;
  subsectorCode?: string | null;
  xAxis: ValuationXAxisKey;
  yAxis: ValuationYAxisKey;
  sizeBy: ValuationSizeKey;
}

export interface PlottedValuationPoint {
  item: ValuationRadarItem;
  x: number;
  y: number;
  sizeValue: number;
  quadrant: ValuationQuadrant;
}

export interface ValuationOutlierEntry {
  item: ValuationRadarItem;
  reasonCode: OutlierReasonCode;
  reasonLabel: string;
  rawX: number | null;
  rawY: number | null;
}

export interface QuadrantCounts {
  topLeft: number;
  topRight: number;
  bottomLeft: number;
  bottomRight: number;
}

export interface ValuationRadarPartition {
  plotted: PlottedValuationPoint[];
  outliers: ValuationOutlierEntry[];
  excludedParentCount: number;
  totalMatchingScopeAndFilter: number;
  medianX: number | null;
  medianY: number | null;
  quadrantCounts: QuadrantCounts;
}

export interface ValuationXAxisMeta {
  key: ValuationXAxisKey;
  label: string;
  shortLabel: string;
  unit: string;
  maxCap: number | null;
}

export interface ValuationYAxisMeta {
  key: ValuationYAxisKey;
  label: string;
  shortLabel: string;
  unit: string;
}

export const VALUATION_X_AXIS_OPTIONS: ValuationXAxisMeta[] = [
  {
    key: 'forward_pe',
    label: 'Forward P/E (預估本益比)',
    shortLabel: 'Forward P/E',
    unit: 'x',
    maxCap: 150,
  },
  {
    key: 'ev_to_ebitda',
    label: 'EV / EBITDA',
    shortLabel: 'EV/EBITDA',
    unit: 'x',
    maxCap: 100,
  },
  {
    key: 'ev_to_sales',
    label: 'EV / Sales',
    shortLabel: 'EV/Sales',
    unit: 'x',
    maxCap: 60,
  },
  {
    key: 'price_52w_position_pct',
    label: '52 週股價位階 %',
    shortLabel: '52W 位階',
    unit: '%',
    maxCap: 100,
  },
];

export const VALUATION_Y_AXIS_OPTIONS: ValuationYAxisMeta[] = [
  {
    key: 'operating_margin_pct',
    label: '營業利益率 OM% (合併)',
    shortLabel: 'OM%',
    unit: '%',
  },
  {
    key: 'through_the_cycle_om_pct',
    label: '跨景氣均值 TTC OM%',
    shortLabel: 'TTC OM%',
    unit: '%',
  },
  {
    key: 'gross_margin_pct',
    label: '毛利率 GM% (合併)',
    shortLabel: 'GM%',
    unit: '%',
  },
  {
    key: 'spillover_value_added_loss_bil',
    label: '系統性外溢 VAaR ($B)',
    shortLabel: '外溢 VAaR',
    unit: '$B',
  },
  {
    key: 'rd_intensity_pct',
    label: '研發強度 R&D%',
    shortLabel: 'R&D%',
    unit: '%',
  },
];

function isFiniteNum(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

export function extractXAxisValue(
  item: ValuationRadarItem,
  xAxis: ValuationXAxisKey
): number | null {
  const raw = item[xAxis];
  return isFiniteNum(raw) ? raw : null;
}

export function extractYAxisValue(
  item: ValuationRadarItem,
  yAxis: ValuationYAxisKey
): number | null {
  const raw = item[yAxis];
  return isFiniteNum(raw) ? raw : null;
}

export function extractSizeValue(
  item: ValuationRadarItem,
  sizeBy: ValuationSizeKey
): number {
  const raw = item[sizeBy];
  return isFiniteNum(raw) && raw > 0 ? raw : 0;
}

/**
 * 精確樣本中位數：空陣列回傳 null；奇數長取中間值；偶數長取中央兩數算術平均。
 */
export function computeSampleMedian(values: number[]): number | null {
  const clean = values.filter((v) => isFiniteNum(v)).sort((a, b) => a - b);
  if (clean.length === 0) return null;
  const mid = Math.floor(clean.length / 2);
  if (clean.length % 2 === 1) {
    return clean[mid];
  }
  return (clean[mid - 1] + clean[mid]) / 2;
}

/**
 * 評估單一上市企業之 X 軸估值倍數是否超出繪圖有效區間或屬虧損負值離群。
 */
export function classifyXAxisValidity(
  xAxis: ValuationXAxisKey,
  rawX: number | null
): { valid: true } | { valid: false; reasonCode: OutlierReasonCode; reasonLabel: string } {
  if (rawX === null || !Number.isFinite(rawX)) {
    return {
      valid: false,
      reasonCode: 'MISSING_METRIC',
      reasonLabel: '缺少估值指標',
    };
  }

  if (xAxis === 'forward_pe' || xAxis === 'trailing_pe') {
    if (rawX <= 0) {
      return {
        valid: false,
        reasonCode: 'NEGATIVE_OR_LOSS_MAKING',
        reasonLabel: '虧損 / 負值本益比',
      };
    }
    if (rawX > 150) {
      return {
        valid: false,
        reasonCode: 'EXTREME_HIGH_MULTIPLE',
        reasonLabel: '極端高估值離群 (>150x)',
      };
    }
    return { valid: true };
  }

  if (xAxis === 'ev_to_ebitda') {
    if (rawX <= 0) {
      return {
        valid: false,
        reasonCode: 'NEGATIVE_OR_LOSS_MAKING',
        reasonLabel: '虧損 / 負值 EV/EBITDA',
      };
    }
    if (rawX > 100) {
      return {
        valid: false,
        reasonCode: 'EXTREME_HIGH_MULTIPLE',
        reasonLabel: '極端高估值離群 (>100x)',
      };
    }
    return { valid: true };
  }

  if (xAxis === 'ev_to_sales') {
    if (rawX <= 0) {
      return {
        valid: false,
        reasonCode: 'NEGATIVE_OR_LOSS_MAKING',
        reasonLabel: '負值 EV/Sales',
      };
    }
    if (rawX > 60) {
      return {
        valid: false,
        reasonCode: 'EXTREME_HIGH_MULTIPLE',
        reasonLabel: '極端高估值離群 (>60x)',
      };
    }
    return { valid: true };
  }

  // price_52w_position_pct: valid strictly inside [0, 100]
  if (rawX < 0 || rawX > 100) {
    return {
      valid: false,
      reasonCode: 'INVALID_RANGE',
      reasonLabel: '52 週位階數值異常',
    };
  }
  return { valid: true };
}

export function classifyQuadrant(
  x: number,
  y: number,
  medianX: number,
  medianY: number
): ValuationQuadrant {
  const isLeft = x <= medianX;
  const isTop = y >= medianY;
  if (isLeft && isTop) return 'TOP_LEFT';
  if (!isLeft && isTop) return 'TOP_RIGHT';
  if (isLeft && !isTop) return 'BOTTOM_LEFT';
  return 'BOTTOM_RIGHT';
}

const OUTLIER_REASON_PRIORITY: Record<OutlierReasonCode, number> = {
  EXTREME_HIGH_MULTIPLE: 1,
  NEGATIVE_OR_LOSS_MAKING: 2,
  MISSING_METRIC: 3,
  MISSING_Y_METRIC: 4,
  INVALID_RANGE: 5,
  PRIVATE_NO_QUOTE: 6,
};

/**
 * 估值與景氣雷達純函數核心分割器：
 * 1. 先套用層級 (layerId) 與 MECE 次產業 (subsectorCode) 同業篩選。
 * 2. 依 purePlayOnly (預設 true) 決定是否納入 PARENT_EQUITY (BUSINESS_UNIT / INTERNAL_DIVISION)。
 * 3. PRIVATE_NO_QUOTE、缺漏指標、虧損負值倍數或極端高倍數企業嚴格移入 outliers 觀察區並附明確中文標籤。
 * 4. 針對有效繪圖點計算精確 X/Y 樣本中位數與四象限分布計數。
 */
export function partitionValuationRadar(
  items: ValuationRadarItem[],
  options: ValuationFilterOptions
): ValuationRadarPartition {
  const { purePlayOnly, layerId = null, subsectorCode = null, xAxis, yAxis, sizeBy } = options;

  let excludedParentCount = 0;
  const rawPlotted: Array<{ item: ValuationRadarItem; x: number; y: number; sizeValue: number }> = [];
  const outliers: ValuationOutlierEntry[] = [];

  for (const item of items) {
    if (layerId !== null && item.layer_id !== layerId) {
      continue;
    }
    if (subsectorCode && item.subsector_code !== subsectorCode) {
      continue;
    }

    if (item.valuation_scope === 'PRIVATE_NO_QUOTE') {
      outliers.push({
        item,
        reasonCode: 'PRIVATE_NO_QUOTE',
        reasonLabel: '私有/下市無公開報價',
        rawX: null,
        rawY: extractYAxisValue(item, yAxis),
      });
      continue;
    }

    if (purePlayOnly && item.valuation_scope !== 'STANDALONE_EQUITY') {
      excludedParentCount += 1;
      continue;
    }

    const rawX = extractXAxisValue(item, xAxis);
    const rawY = extractYAxisValue(item, yAxis);

    const xCheck = classifyXAxisValidity(xAxis, rawX);
    if (xCheck.valid === false) {
      outliers.push({
        item,
        reasonCode: xCheck.reasonCode,
        reasonLabel: xCheck.reasonLabel,
        rawX,
        rawY,
      });
      continue;
    }

    if (rawY === null || !Number.isFinite(rawY)) {
      outliers.push({
        item,
        reasonCode: 'MISSING_Y_METRIC',
        reasonLabel: '缺少縱軸指標',
        rawX,
        rawY: null,
      });
      continue;
    }

    rawPlotted.push({
      item,
      x: rawX as number,
      y: rawY,
      sizeValue: extractSizeValue(item, sizeBy),
    });
  }

  const medianX = computeSampleMedian(rawPlotted.map((p) => p.x));
  const medianY = computeSampleMedian(rawPlotted.map((p) => p.y));

  const quadrantCounts: QuadrantCounts = {
    topLeft: 0,
    topRight: 0,
    bottomLeft: 0,
    bottomRight: 0,
  };

  const plotted: PlottedValuationPoint[] = rawPlotted.map((p) => {
    const q = classifyQuadrant(p.x, p.y, medianX ?? p.x, medianY ?? p.y);
    if (q === 'TOP_LEFT') quadrantCounts.topLeft += 1;
    else if (q === 'TOP_RIGHT') quadrantCounts.topRight += 1;
    else if (q === 'BOTTOM_LEFT') quadrantCounts.bottomLeft += 1;
    else quadrantCounts.bottomRight += 1;
    return {
      ...p,
      quadrant: q,
    };
  });

  // Sort outliers by category priority, then descending market cap
  outliers.sort((a, b) => {
    const prioDiff =
      OUTLIER_REASON_PRIORITY[a.reasonCode] - OUTLIER_REASON_PRIORITY[b.reasonCode];
    if (prioDiff !== 0) return prioDiff;
    return (b.item.market_cap_usd_bil ?? 0) - (a.item.market_cap_usd_bil ?? 0);
  });

  return {
    plotted,
    outliers,
    excludedParentCount,
    totalMatchingScopeAndFilter: plotted.length + outliers.length,
    medianX,
    medianY,
    quadrantCounts,
  };
}

export function computeAxisDomain(
  values: number[],
  axisKey: ValuationXAxisKey | ValuationYAxisKey
): [number, number] {
  if (axisKey === 'price_52w_position_pct') {
    return [0, 100];
  }
  const clean = values.filter((v) => isFiniteNum(v));
  if (clean.length === 0) {
    return [0, 100];
  }
  const minVal = Math.min(...clean);
  const maxVal = Math.max(...clean);
  if (maxVal === minVal) {
    const pad = Math.max(Math.abs(minVal) * 0.25, 5);
    const low =
      axisKey === 'forward_pe' ||
      axisKey === 'trailing_pe' ||
      axisKey === 'ev_to_ebitda' ||
      axisKey === 'ev_to_sales' ||
      axisKey === 'spillover_value_added_loss_bil' ||
      axisKey === 'rd_intensity_pct'
        ? Math.max(0, minVal - pad)
        : minVal - pad;
    return [low, maxVal + pad];
  }
  const span = maxVal - minVal;
  const pad = span * 0.09;
  const nonNegativeAxis =
    axisKey === 'forward_pe' ||
    axisKey === 'trailing_pe' ||
    axisKey === 'ev_to_ebitda' ||
    axisKey === 'ev_to_sales' ||
    axisKey === 'spillover_value_added_loss_bil' ||
    axisKey === 'rd_intensity_pct';
  const lo = nonNegativeAxis ? Math.max(0, minVal - pad) : minVal - pad;
  const hi = maxVal + pad;
  return [lo, hi];
}

export function computeBubbleRadius(sizeValue: number, maxSizeValue: number): number {
  const MIN_R = 5.5;
  const MAX_R = 21;
  if (!Number.isFinite(sizeValue) || sizeValue <= 0 || maxSizeValue <= 0) {
    return MIN_R;
  }
  const norm = Math.sqrt(sizeValue / maxSizeValue);
  return Number((MIN_R + norm * (MAX_R - MIN_R)).toFixed(2));
}

export function formatXAxisTick(value: number, xAxis: ValuationXAxisKey): string {
  if (xAxis === 'price_52w_position_pct') {
    return `${Math.round(value)}%`;
  }
  return value >= 10 ? `${Math.round(value)}x` : `${value.toFixed(1)}x`;
}

export function formatYAxisTick(value: number, yAxis: ValuationYAxisKey): string {
  if (yAxis === 'spillover_value_added_loss_bil') {
    return `$${value >= 10 ? Math.round(value) : value.toFixed(1)}B`;
  }
  return `${Math.round(value)}%`;
}

export function formatRawMetricBadge(value: number | null, xAxis: ValuationXAxisKey): string | null {
  if (value === null || !Number.isFinite(value)) return null;
  if (xAxis === 'price_52w_position_pct') {
    return `${value.toFixed(1)}%`;
  }
  return `${value.toFixed(1)}x`;
}

export interface QuadrantLabelSet {
  topLeft: string;
  topRight: string;
  bottomLeft: string;
  bottomRight: string;
}

/**
 * 依當前 X 軸 (估值倍數 vs 52 週股價位階) 與 Y 軸 (獲利率 / 系統外溢 / 研發強度)
 * 動態產生語意精確之四象限標題，杜絕將 52W 低位階誤標為「低估值」或將高 R&D% 誤標為「高獲利」。
 */
export function getQuadrantLabels(
  xAxis: ValuationXAxisKey,
  yAxis: ValuationYAxisKey
): QuadrantLabelSet {
  const is52wX = xAxis === 'price_52w_position_pct';

  if (yAxis === 'spillover_value_added_loss_bil') {
    return is52wX
      ? {
          topLeft: '高系統關鍵性・52W 低位階',
          topRight: '高系統關鍵性・52W 高位階',
          bottomLeft: '低系統外溢・52W 低位階',
          bottomRight: '低系統外溢・52W 高位階',
        }
      : {
          topLeft: '高系統關鍵性・低估值',
          topRight: '高系統關鍵性・高估值',
          bottomLeft: '低系統外溢・低估值',
          bottomRight: '低系統外溢・高估值',
        };
  }

  if (yAxis === 'rd_intensity_pct') {
    return is52wX
      ? {
          topLeft: '高研發強度・52W 低位階',
          topRight: '高研發強度・52W 高位階',
          bottomLeft: '低研發強度・52W 低位階',
          bottomRight: '低研發強度・52W 高位階',
        }
      : {
          topLeft: '高研發強度・低估值',
          topRight: '高研發強度・高估值',
          bottomLeft: '低研發強度・低估值',
          bottomRight: '低研發強度・高估值',
        };
  }

  return is52wX
    ? {
        topLeft: '高獲利・52W 低位階 (回檔關注)',
        topRight: '高獲利・52W 高位階 (強勢領漲)',
        bottomLeft: '低獲利・52W 低位階 (弱勢整理)',
        bottomRight: '低獲利・52W 高位階 (反彈/轉機)',
      }
    : {
        topLeft: '高獲利・低估值 (價值甜蜜區)',
        topRight: '高獲利・高估值 (優質溢價區)',
        bottomLeft: '低獲利・低估值 (景氣折價觀察)',
        bottomRight: '低獲利・高估值 (轉機/成長溢價)',
      };
}

export interface PlotBounds {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

export interface ProjectedBubbleInput {
  nodeId: string;
  cx: number;
  cy: number;
  r: number;
}

export interface ResolvedBubblePosition {
  nodeId: string;
  anchorX: number;
  anchorY: number;
  displayX: number;
  displayY: number;
  r: number;
  wasOffset: boolean;
}

/**
 * 視覺微偏移解析器：僅針對完全重合 (距離 <= 2px) 之共母公司股權節點
 * (如 Apple / Apple Silicon、Samsung Foundry / Samsung Memory) 做對稱小幅視覺分離，
 * 使每個氣泡均可獨立懸停與點擊，同時保留原始數值於 Tooltip 與匯出資料中。
 */
export function resolveBubbleDisplayPositions(
  bubbles: ProjectedBubbleInput[],
  bounds: PlotBounds
): Map<string, ResolvedBubblePosition> {
  const result = new Map<string, ResolvedBubblePosition>();
  const sorted = [...bubbles].sort((a, b) => a.nodeId.localeCompare(b.nodeId));
  const visited = new Set<string>();

  for (let i = 0; i < sorted.length; i += 1) {
    const seed = sorted[i];
    if (visited.has(seed.nodeId)) continue;
    visited.add(seed.nodeId);

    const cluster: ProjectedBubbleInput[] = [seed];
    for (let j = i + 1; j < sorted.length; j += 1) {
      const cand = sorted[j];
      if (visited.has(cand.nodeId)) continue;
      if (Math.hypot(cand.cx - seed.cx, cand.cy - seed.cy) <= 2.0) {
        visited.add(cand.nodeId);
        cluster.push(cand);
      }
    }

    if (cluster.length === 1) {
      result.set(seed.nodeId, {
        nodeId: seed.nodeId,
        anchorX: seed.cx,
        anchorY: seed.cy,
        displayX: seed.cx,
        displayY: seed.cy,
        r: seed.r,
        wasOffset: false,
      });
      continue;
    }

    const maxR = Math.max(...cluster.map((c) => c.r));
    const spread = Math.min(Math.max(maxR * 0.85, 11), 18);
    const nearHorizEdge =
      seed.cx - spread < bounds.left + maxR + 3 || seed.cx + spread > bounds.right - maxR - 3;
    cluster.forEach((member, idx) => {
      const angle =
        cluster.length === 2
          ? nearHorizEdge
            ? idx === 0
              ? -Math.PI / 2
              : Math.PI / 2
            : idx === 0
            ? (-5 * Math.PI) / 6
            : Math.PI / 6
          : (2 * Math.PI * idx) / cluster.length - Math.PI / 2;
      const minX = bounds.left + member.r + 3;
      const maxX = bounds.right - member.r - 3;
      const minY = bounds.top + member.r + 3;
      const maxY = bounds.bottom - member.r - 3;
      const dx = Math.min(Math.max(member.cx + Math.cos(angle) * spread, minX), maxX);
      const dy = Math.min(Math.max(member.cy + Math.sin(angle) * spread, minY), maxY);
      result.set(member.nodeId, {
        nodeId: member.nodeId,
        anchorX: member.cx,
        anchorY: member.cy,
        displayX: Number(dx.toFixed(2)),
        displayY: Number(dy.toFixed(2)),
        r: member.r,
        wasOffset: true,
      });
    });
  }

  return result;
}

export interface LabelCandidate {
  nodeId: string;
  text: string;
  cx: number;
  cy: number;
  r: number;
  isTrap: boolean;
  priority: number;
}

export interface PlacedLabel {
  nodeId: string;
  text: string;
  x: number;
  y: number;
  textAnchor: 'start' | 'middle' | 'end';
  showLeader: boolean;
}

interface Box2D {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

function estimateLabelWidth(text: string): number {
  let w = 0;
  for (const ch of text) {
    // CJK characters are wider than Latin glyphs at 9px font-size
    w += ch.charCodeAt(0) > 255 ? 10.2 : 6.2;
  }
  return Math.max(w, 16);
}

function boxesOverlap(a: Box2D, b: Box2D): boolean {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

/**
 * 確定性 SVG 氣泡標籤避碰排版器：
 * 依優先級 (高優先為景氣陷阱與大型權值股) 嘗試 12 個候選方位並嚴格夾緊於繪圖框內部，
 * 確保高密度聚落 (如記憶體雙雄/台系 ODM/共母公司節點) 零文字重疊、零左/上邊界裁切。
 */
export function computeNonOverlappingLabels(
  candidates: LabelCandidate[],
  bounds: PlotBounds,
  obstacles: Box2D[] = []
): PlacedLabel[] {
  const placed: PlacedLabel[] = [];
  const placedBoxes: Box2D[] = [];
  const LABEL_H = 12;
  const PAD_X = 4;
  const PAD_Y = 3;

  const sorted = [...candidates].sort((a, b) => {
    if (b.priority !== a.priority) return b.priority - a.priority;
    return a.nodeId.localeCompare(b.nodeId);
  });

  const minLeft = bounds.left + 4;
  const maxRight = bounds.right - 4;
  const minTop = bounds.top + 12;
  const maxBottom = bounds.bottom - 6;

  const clampAnchorBox = (
    rawX: number,
    rawBaselineY: number,
    anchor: 'start' | 'middle' | 'end',
    width: number
  ): { x: number; y: number; box: Box2D } => {
    let left = anchor === 'middle' ? rawX - width / 2 : anchor === 'start' ? rawX : rawX - width;
    if (left < minLeft) left = minLeft;
    if (left + width > maxRight) left = Math.max(minLeft, maxRight - width);

    let top = rawBaselineY - LABEL_H + 2;
    if (top < minTop) top = minTop;
    if (top + LABEL_H > maxBottom) top = Math.max(minTop, maxBottom - LABEL_H);

    const clampedY = top + LABEL_H - 2;
    const clampedX =
      anchor === 'middle' ? left + width / 2 : anchor === 'start' ? left : left + width;

    return {
      x: Number(clampedX.toFixed(1)),
      y: Number(clampedY.toFixed(1)),
      box: {
        left: left - PAD_X,
        right: left + width + PAD_X,
        top: top - PAD_Y,
        bottom: top + LABEL_H + PAD_Y,
      },
    };
  };

  for (const cand of sorted) {
    const w = estimateLabelWidth(cand.text);
    const gap = cand.r + (cand.isTrap ? 8 : 5);
    const farGap1 = gap + 15;
    const farGap2 = gap + 32;
    const farGap3 = gap + 52;

    const slots: Array<{
      x: number;
      y: number;
      anchor: 'start' | 'middle' | 'end';
      leader: boolean;
    }> = [
      // Ring 0: immediate neighbors (no leader line needed)
      { x: cand.cx, y: cand.cy - gap, anchor: 'middle', leader: false }, // top
      { x: cand.cx + gap + 2, y: cand.cy + 3, anchor: 'start', leader: false }, // right
      { x: cand.cx, y: cand.cy + gap + 9, anchor: 'middle', leader: false }, // bottom
      { x: cand.cx - gap - 2, y: cand.cy + 3, anchor: 'end', leader: false }, // left
      { x: cand.cx + gap * 0.85, y: cand.cy - gap * 0.85, anchor: 'start', leader: false }, // top-right
      { x: cand.cx + gap * 0.85, y: cand.cy + gap * 0.85 + 7, anchor: 'start', leader: false }, // bottom-right
      { x: cand.cx - gap * 0.85, y: cand.cy - gap * 0.85, anchor: 'end', leader: false }, // top-left
      { x: cand.cx - gap * 0.85, y: cand.cy + gap * 0.85 + 7, anchor: 'end', leader: false }, // bottom-left
      // Ring 1..3: radial leader-line callouts for dense clusters (e.g. memory peak traps)
      { x: cand.cx + farGap1, y: cand.cy + 3, anchor: 'start', leader: true },
      { x: cand.cx + farGap1, y: cand.cy - farGap1 * 0.55, anchor: 'start', leader: true },
      { x: cand.cx + farGap1, y: cand.cy + farGap1 * 0.65 + 6, anchor: 'start', leader: true },
      { x: cand.cx, y: cand.cy + farGap1 + 9, anchor: 'middle', leader: true },
      { x: cand.cx, y: cand.cy - farGap1, anchor: 'middle', leader: true },
      { x: cand.cx - farGap1, y: cand.cy + 3, anchor: 'end', leader: true },
      { x: cand.cx + farGap2, y: cand.cy + 3, anchor: 'start', leader: true },
      { x: cand.cx + farGap2, y: cand.cy - 14, anchor: 'start', leader: true },
      { x: cand.cx + farGap2, y: cand.cy + 20, anchor: 'start', leader: true },
      { x: cand.cx, y: cand.cy + farGap2 + 9, anchor: 'middle', leader: true },
      { x: cand.cx - farGap2, y: cand.cy + 3, anchor: 'end', leader: true },
      { x: cand.cx + farGap3, y: cand.cy + 3, anchor: 'start', leader: true },
      { x: cand.cx + farGap3, y: cand.cy + 20, anchor: 'start', leader: true },
      { x: cand.cx + farGap3, y: cand.cy - 14, anchor: 'start', leader: true },
      { x: cand.cx, y: cand.cy + farGap3 + 9, anchor: 'middle', leader: true },
    ];

    let chosen: {
      x: number;
      y: number;
      anchor: 'start' | 'middle' | 'end';
      box: Box2D;
      leader: boolean;
    } | null = null;
    let fallbackNoLabelOverlap: typeof chosen = null;

    for (const slot of slots) {
      const fitted = clampAnchorBox(slot.x, slot.y, slot.anchor, w);
      const hitsLabel = placedBoxes.some((b) => boxesOverlap(fitted.box, b));
      if (hitsLabel) continue;
      const hitsObstacle = obstacles.some((o) => boxesOverlap(fitted.box, o));
      if (!hitsObstacle) {
        chosen = { ...fitted, anchor: slot.anchor, leader: slot.leader };
        break;
      }
      if (!fallbackNoLabelOverlap) {
        fallbackNoLabelOverlap = { ...fitted, anchor: slot.anchor, leader: slot.leader };
      }
    }

    const finalPick = chosen || fallbackNoLabelOverlap;
    if (finalPick) {
      placedBoxes.push(finalPick.box);
      placed.push({
        nodeId: cand.nodeId,
        text: cand.text,
        x: finalPick.x,
        y: finalPick.y,
        textAnchor: finalPick.anchor,
        showLeader: finalPick.leader,
      });
    }
  }

  return placed;
}
