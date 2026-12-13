import { describe, expect, it } from 'vitest';
import { ValuationRadarItem } from '../types/atlas';
import {
  classifyXAxisValidity,
  computeAxisDomain,
  computeBubbleRadius,
  computeNonOverlappingLabels,
  computeSampleMedian,
  getQuadrantLabels,
  partitionValuationRadar,
  resolveBubbleDisplayPositions,
} from '../utils/valuationRadar';

function makeItem(overrides: Partial<ValuationRadarItem>): ValuationRadarItem {
  return {
    node_id: 'COMP_BASE',
    name_zh: '基準公司',
    name_en: 'Base Corp',
    short_en: 'Base',
    ticker: 'BASE',
    exchange: 'NASDAQ',
    headquarters_country: 'US',
    layer_id: 4,
    layer_code: 'L4',
    layer_name_zh: 'IC設計',
    subsector_code: 'L4_AI_GPU_ACCELERATORS',
    subsector_name_zh: 'AI GPU',
    market_cap_usd_bil: 100,
    annual_revenue_usd_bil: 20,
    gross_margin_pct: 60,
    operating_margin_pct: 35,
    through_the_cycle_gm_pct: 55,
    through_the_cycle_om_pct: 28,
    rd_intensity_pct: 15,
    moat_tier: 'WIDE_MOAT',
    geopolitical_status: 'CLEAN',
    entity_scope: 'CONSOLIDATED',
    segment_revenue_ratio: 1.0,
    valuation_scope: 'STANDALONE_EQUITY',
    cyclical_peak_trap: false,
    share_price_local: 100,
    price_currency: 'USD',
    week_52_high: 140,
    week_52_low: 60,
    price_52w_position_pct: 50,
    trailing_pe: 25,
    forward_pe: 20,
    ev_to_ebitda: 15,
    ev_to_sales: 8,
    beta: 1.2,
    spillover_value_added_loss_bil: 10,
    data_source: 'yfinance_live',
    ...overrides,
  };
}

describe('valuationRadar pure helpers', () => {
  it('computes exact sample median for empty, odd, even, and NaN-tainted inputs', () => {
    expect(computeSampleMedian([])).toBeNull();
    expect(computeSampleMedian([Number.NaN, Number.POSITIVE_INFINITY])).toBeNull();
    expect(computeSampleMedian([30, 10, 20])).toBe(20);
    expect(computeSampleMedian([40, 10, 30, 20])).toBe(25);
    expect(computeSampleMedian([5, Number.NaN, 15, 25])).toBe(15);
  });

  it('enforces strict X-axis validity bounds across all valuation metrics', () => {
    // Forward / Trailing P/E: (0, 150]
    expect(classifyXAxisValidity('forward_pe', 25).valid).toBe(true);
    expect(classifyXAxisValidity('forward_pe', 150).valid).toBe(true);
    expect(classifyXAxisValidity('forward_pe', 150.01)).toMatchObject({
      valid: false,
      reasonCode: 'EXTREME_HIGH_MULTIPLE',
    });
    expect(classifyXAxisValidity('forward_pe', 0)).toMatchObject({
      valid: false,
      reasonCode: 'NEGATIVE_OR_LOSS_MAKING',
    });
    expect(classifyXAxisValidity('trailing_pe', -4.2)).toMatchObject({
      valid: false,
      reasonCode: 'NEGATIVE_OR_LOSS_MAKING',
    });
    expect(classifyXAxisValidity('forward_pe', null)).toMatchObject({
      valid: false,
      reasonCode: 'MISSING_METRIC',
    });

    // EV/EBITDA: (0, 100]
    expect(classifyXAxisValidity('ev_to_ebitda', 100).valid).toBe(true);
    expect(classifyXAxisValidity('ev_to_ebitda', 100.1)).toMatchObject({
      valid: false,
      reasonCode: 'EXTREME_HIGH_MULTIPLE',
    });
    expect(classifyXAxisValidity('ev_to_ebitda', -5.2)).toMatchObject({
      valid: false,
      reasonCode: 'NEGATIVE_OR_LOSS_MAKING',
    });

    // EV/Sales: (0, 60]
    expect(classifyXAxisValidity('ev_to_sales', 60).valid).toBe(true);
    expect(classifyXAxisValidity('ev_to_sales', 60.5)).toMatchObject({
      valid: false,
      reasonCode: 'EXTREME_HIGH_MULTIPLE',
    });
    expect(classifyXAxisValidity('ev_to_sales', -1)).toMatchObject({
      valid: false,
      reasonCode: 'NEGATIVE_OR_LOSS_MAKING',
    });

    // 52w position %: [0, 100]
    expect(classifyXAxisValidity('price_52w_position_pct', 0).valid).toBe(true);
    expect(classifyXAxisValidity('price_52w_position_pct', 100).valid).toBe(true);
    expect(classifyXAxisValidity('price_52w_position_pct', -0.1)).toMatchObject({
      valid: false,
      reasonCode: 'INVALID_RANGE',
    });
    expect(classifyXAxisValidity('price_52w_position_pct', 105)).toMatchObject({
      valid: false,
      reasonCode: 'INVALID_RANGE',
    });
  });

  it('defaults to Pure-Play (STANDALONE_EQUITY), partitions outliers & private firms, and computes quadrant crosshairs', () => {
    const dataset: ValuationRadarItem[] = [
      // 4 valid standalone firms spanning all 4 quadrants around median (X=20, Y=30)
      makeItem({ node_id: 'A_TL', forward_pe: 10, operating_margin_pct: 50, market_cap_usd_bil: 400 }),
      makeItem({ node_id: 'B_TR', forward_pe: 30, operating_margin_pct: 40, market_cap_usd_bil: 300 }),
      makeItem({ node_id: 'C_BL', forward_pe: 12, operating_margin_pct: 10, market_cap_usd_bil: 200 }),
      makeItem({ node_id: 'D_BR', forward_pe: 40, operating_margin_pct: 20, market_cap_usd_bil: 100 }),
      // Business unit -> PARENT_EQUITY (excluded when purePlayOnly=true, included when false)
      makeItem({
        node_id: 'E_PARENT',
        entity_scope: 'BUSINESS_UNIT',
        valuation_scope: 'PARENT_EQUITY',
        forward_pe: 22,
        operating_margin_pct: 33,
      }),
      // Private -> always in outliers tray with PRIVATE_NO_QUOTE
      makeItem({
        node_id: 'F_PRIVATE',
        ticker: 'PRIVATE',
        valuation_scope: 'PRIVATE_NO_QUOTE',
        share_price_local: null,
        price_currency: null,
        forward_pe: null,
        trailing_pe: null,
        ev_to_ebitda: null,
        ev_to_sales: null,
        price_52w_position_pct: null,
      }),
      // Loss-making negative P/E -> outlier tray
      makeItem({
        node_id: 'G_LOSS',
        forward_pe: -3.72,
        ev_to_ebitda: -5.26,
        ev_to_sales: 2.8,
        operating_margin_pct: -45,
      }),
      // Extreme high P/E > 150 -> outlier tray on forward_pe, plotted on ev_to_sales
      makeItem({
        node_id: 'H_HIGH_PE',
        forward_pe: 161.3,
        ev_to_ebitda: 132.2,
        ev_to_sales: 13.05,
        operating_margin_pct: 3.5,
      }),
      // Missing forward_pe -> outlier tray on forward_pe
      makeItem({
        node_id: 'I_NULL_FPE',
        forward_pe: null,
        ev_to_ebitda: 3.1,
        ev_to_sales: 2.3,
        operating_margin_pct: 69,
        cyclical_peak_trap: true,
      }),
    ];

    // 1. Default Pure-Play ON
    const purePlay = partitionValuationRadar(dataset, {
      purePlayOnly: true,
      xAxis: 'forward_pe',
      yAxis: 'operating_margin_pct',
      sizeBy: 'market_cap_usd_bil',
    });

    expect(purePlay.plotted.map((p) => p.item.node_id).sort()).toEqual([
      'A_TL',
      'B_TR',
      'C_BL',
      'D_BR',
    ]);
    expect(purePlay.excludedParentCount).toBe(1);
    expect(purePlay.medianX).toBe(21); // median of [10, 12, 30, 40] = 21
    expect(purePlay.medianY).toBe(30); // median of [10, 20, 40, 50] = 30
    expect(purePlay.quadrantCounts).toEqual({
      topLeft: 1,
      topRight: 1,
      bottomLeft: 1,
      bottomRight: 1,
    });

    const outlierById = new Map(purePlay.outliers.map((o) => [o.item.node_id, o]));
    expect(outlierById.size).toBe(4);
    expect(outlierById.get('F_PRIVATE')?.reasonCode).toBe('PRIVATE_NO_QUOTE');
    expect(outlierById.get('G_LOSS')?.reasonCode).toBe('NEGATIVE_OR_LOSS_MAKING');
    expect(outlierById.get('H_HIGH_PE')?.reasonCode).toBe('EXTREME_HIGH_MULTIPLE');
    expect(outlierById.get('I_NULL_FPE')?.reasonCode).toBe('MISSING_METRIC');

    // 2. Toggle Pure-Play OFF -> E_PARENT joins plotted points!
    const withParents = partitionValuationRadar(dataset, {
      purePlayOnly: false,
      xAxis: 'forward_pe',
      yAxis: 'operating_margin_pct',
      sizeBy: 'market_cap_usd_bil',
    });
    expect(withParents.plotted.length).toBe(5);
    expect(withParents.excludedParentCount).toBe(0);
    expect(withParents.plotted.some((p) => p.item.node_id === 'E_PARENT')).toBe(true);

    // 3. Switching X-axis to ev_to_sales rescues G_LOSS, H_HIGH_PE, and I_NULL_FPE cleanly
    const evSales = partitionValuationRadar(dataset, {
      purePlayOnly: true,
      xAxis: 'ev_to_sales',
      yAxis: 'operating_margin_pct',
      sizeBy: 'spillover_value_added_loss_bil',
    });
    expect(evSales.plotted.length).toBe(7);
    expect(evSales.outliers.map((o) => o.item.node_id)).toEqual(['F_PRIVATE']);
  });

  it('filters strictly by layerId and subsectorCode and handles degenerate axis domains safely', () => {
    const items: ValuationRadarItem[] = [
      makeItem({ node_id: 'L5_A', layer_id: 5, subsector_code: 'L5_ADVANCED_FOUNDRY', forward_pe: 14 }),
      makeItem({ node_id: 'L5_B', layer_id: 5, subsector_code: 'L5_MATURE_FOUNDRY', forward_pe: 18 }),
      makeItem({ node_id: 'L7_A', layer_id: 7, subsector_code: 'L7_DRAM_HBM_MEMORY', forward_pe: 3 }),
    ];

    const l5Only = partitionValuationRadar(items, {
      purePlayOnly: true,
      layerId: 5,
      xAxis: 'forward_pe',
      yAxis: 'operating_margin_pct',
      sizeBy: 'market_cap_usd_bil',
    });
    expect(l5Only.plotted.map((p) => p.item.node_id)).toEqual(['L5_A', 'L5_B']);

    const subOnly = partitionValuationRadar(items, {
      purePlayOnly: true,
      layerId: 5,
      subsectorCode: 'L5_ADVANCED_FOUNDRY',
      xAxis: 'forward_pe',
      yAxis: 'operating_margin_pct',
      sizeBy: 'market_cap_usd_bil',
    });
    expect(subOnly.plotted.map((p) => p.item.node_id)).toEqual(['L5_A']);

    // Single-point domain must have non-zero span; 52w position stays fixed [0, 100]
    const [lo, hi] = computeAxisDomain([14], 'forward_pe');
    expect(hi).toBeGreaterThan(lo);
    expect(lo).toBeGreaterThanOrEqual(0);
    expect(computeAxisDomain([12, 88], 'price_52w_position_pct')).toEqual([0, 100]);
    expect(computeBubbleRadius(0, 100)).toBeGreaterThan(0);
    expect(computeBubbleRadius(100, 100)).toBeGreaterThan(computeBubbleRadius(10, 100));
  });

  it('produces accurate quadrant labels across valuation multiples, 52W position, spillover VAaR, and R&D intensity', () => {
    const peOm = getQuadrantLabels('forward_pe', 'operating_margin_pct');
    expect(peOm.topLeft).toContain('低估值');
    expect(peOm.topLeft).toContain('高獲利');

    const w52Om = getQuadrantLabels('price_52w_position_pct', 'operating_margin_pct');
    expect(w52Om.topLeft).toContain('52W 低位階');
    expect(w52Om.topLeft).not.toContain('低估值');
    expect(w52Om.topRight).toContain('52W 高位階');

    const w52Rd = getQuadrantLabels('price_52w_position_pct', 'rd_intensity_pct');
    expect(w52Rd.topLeft).toContain('高研發強度');
    expect(w52Rd.topLeft).toContain('52W 低位階');
    expect(w52Rd.topLeft).not.toContain('高獲利');
    expect(w52Rd.topLeft).not.toContain('低估值');

    const peRd = getQuadrantLabels('ev_to_ebitda', 'rd_intensity_pct');
    expect(peRd.topLeft).toContain('高研發強度');
    expect(peRd.topLeft).toContain('低估值');

    const w52Spill = getQuadrantLabels('price_52w_position_pct', 'spillover_value_added_loss_bil');
    expect(w52Spill.topLeft).toContain('高系統關鍵性');
    expect(w52Spill.topLeft).toContain('52W 低位階');
  });

  it('visually separates coincident shared-ticker bubbles and computes non-overlapping clamped labels', () => {
    const bounds = { left: 62, right: 794, top: 26, bottom: 374 };
    const positions = resolveBubbleDisplayPositions(
      [
        { nodeId: 'COMP_APPLE', cx: 262.88, cy: 197.78, r: 21 },
        { nodeId: 'COMP_APPLE_SILICON', cx: 262.88, cy: 197.78, r: 21 },
        { nodeId: 'COMP_SAMSUNG_FOUNDRY', cx: 76.55, cy: 156.11, r: 12 },
        { nodeId: 'COMP_SAMSUNG_MEMORY', cx: 76.55, cy: 156.11, r: 12 },
        { nodeId: 'COMP_TSMC', cx: 180, cy: 100, r: 16 },
      ],
      bounds
    );

    const a1 = positions.get('COMP_APPLE')!;
    const a2 = positions.get('COMP_APPLE_SILICON')!;
    const s1 = positions.get('COMP_SAMSUNG_FOUNDRY')!;
    const s2 = positions.get('COMP_SAMSUNG_MEMORY')!;
    const tsmc = positions.get('COMP_TSMC')!;
    expect(a1.wasOffset).toBe(true);
    expect(a2.wasOffset).toBe(true);
    expect(Math.hypot(a1.displayX - a2.displayX, a1.displayY - a2.displayY)).toBeGreaterThan(20);
    expect(s1.wasOffset).toBe(true);
    expect(s2.wasOffset).toBe(true);
    expect(Math.hypot(s1.displayX - s2.displayX, s1.displayY - s2.displayY)).toBeGreaterThan(20);
    expect(tsmc.wasOffset).toBe(false);
    expect(tsmc.displayX).toBe(180);
    expect(tsmc.displayY).toBe(100);

    // Dense cluster near left-top edge (similar to SK Hynix / SanDisk / Micron traps)
    const placed = computeNonOverlappingLabels(
      [
        { nodeId: 'COMP_SK_HYNIX', text: 'SK Hynix', cx: 70, cy: 55, r: 10, isTrap: true, priority: 1_000_600 },
        { nodeId: 'COMP_SANDISK', text: 'SanDisk', cx: 72, cy: 58, r: 7, isTrap: true, priority: 1_000_100 },
        { nodeId: 'COMP_MICRON', text: 'Micron', cx: 80, cy: 55, r: 10, isTrap: true, priority: 1_000_500 },
      ],
      bounds
    );
    expect(placed.length).toBe(3);
    for (const lbl of placed) {
      expect(lbl.x).toBeGreaterThanOrEqual(bounds.left);
      expect(lbl.x).toBeLessThanOrEqual(bounds.right);
      expect(lbl.y).toBeGreaterThanOrEqual(bounds.top + 10);
      expect(lbl.y).toBeLessThanOrEqual(bounds.bottom);
    }
  });
});
