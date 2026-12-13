import { describe, expect, it } from 'vitest';
import {
  buildCsvDocument,
  buildPortfolioXRayCsv,
  buildReportJson,
  buildScenarioDiffCsv,
  buildSingleShockCsv,
  buildValuationRadarCsv,
  buildValuationRadarJson,
  escapeCsvCell,
} from '../utils/exportReport';
import { computeScenarioDiff, pinFromSingleSimulation } from '../utils/scenarioDiff';
import {
  PortfolioXRayResponse,
  ShockSimulationResponse,
  ValuationRadarItem,
} from '../types/atlas';

describe('exportReport CSV/JSON security & formatting', () => {
  it('neutralizes CSV formula injection in text cells while preserving negative numeric cells', () => {
    // Dangerous text prefixes must be neutralized with leading single quote
    expect(escapeCsvCell('=SUM(A1:A10)')).toBe("'=SUM(A1:A10)");
    expect(escapeCsvCell('+cmd|/C calc!A0')).toBe("'+cmd|/C calc!A0");
    expect(escapeCsvCell('-1+1')).toBe("'-1+1");
    expect(escapeCsvCell('@ALERT')).toBe("'@ALERT");
    expect(escapeCsvCell('@SUM(1,2)')).toBe('"\'@SUM(1,2)"');
    expect(escapeCsvCell('\t=1+1')).toBe("'\t=1+1");
    expect(escapeCsvCell('\r=1+1')).toBe("\"'\\r=1+1\"".replace('\\r', '\r'));

    // Numeric values (including negative deltas) stay clean numeric cells without quote prefix
    expect(escapeCsvCell(-12.34)).toBe('-12.34');
    expect(escapeCsvCell(0)).toBe('0');
    expect(escapeCsvCell(42.5)).toBe('42.5');

    // RFC 4180 quoting for commas and embedded quotes
    expect(escapeCsvCell('台積電, "TSMC"')).toBe('"台積電, ""TSMC"""');
    expect(escapeCsvCell(null)).toBe('');
    expect(escapeCsvCell(undefined)).toBe('');
  });

  it('prepends UTF-8 BOM for Excel Traditional Chinese compatibility', () => {
    const csv = buildCsvDocument(['企業名稱', 'Δ VAaR'], [['台灣積體電路 (TSMC)', -3.45]]);
    expect(csv.charCodeAt(0)).toBe(0xfeff);
    expect(csv).toContain('台灣積體電路 (TSMC),-3.45');
  });

  it('builds structured single-shock, scenario A/B diff, and Portfolio X-Ray CSV & JSON reports', () => {
    const simTtm: ShockSimulationResponse = {
      trigger_node: {
        node_id: 'COMP_TSMC',
        name_zh: '台灣積體電路 (TSMC)',
        name_en: 'Taiwan Semiconductor Manufacturing Co.',
        short_en: 'TSMC',
        layer_id: 5,
      },
      shock_magnitude_pct: 50,
      duration_days: 90,
      margin_basis: 'ttm',
      affected_count: 2,
      total_revenue_at_risk_bil: 80.0,
      total_value_added_loss_bil: 50.0,
      total_operating_profit_loss_bil: 30.0,
      total_estimated_value_loss_bil: 50.0,
      max_propagation_depth: 1,
      layer_summary: [],
      affected_nodes: [
        {
          node_id: 'COMP_TSMC',
          name_zh: '台灣積體電路 (TSMC)',
          short_en: 'TSMC',
          layer_id: 5,
          severity_pct: 50,
          depth: 0,
          cumulative_lead_time_days: 0,
          is_trigger: true,
          path: ['COMP_TSMC'],
          revenue_at_risk_bil: 20.0,
          value_added_loss_bil: 12.0,
          operating_profit_loss_bil: 9.0,
        },
        {
          node_id: 'COMP_NVIDIA',
          name_zh: '輝達 (NVIDIA)',
          short_en: 'NVIDIA',
          layer_id: 4,
          severity_pct: 35.0,
          depth: 1,
          cumulative_lead_time_days: 180,
          is_trigger: false,
          path: ['COMP_TSMC', 'COMP_NVIDIA'],
          revenue_at_risk_bil: 60.0,
          value_added_loss_bil: 38.0,
          operating_profit_loss_bil: 21.0,
        },
      ],
    };

    const simTtc: ShockSimulationResponse = {
      ...simTtm,
      margin_basis: 'through_the_cycle',
      total_value_added_loss_bil: 42.0,
      total_operating_profit_loss_bil: 24.0,
      affected_nodes: [
        { ...simTtm.affected_nodes[0], value_added_loss_bil: 10.0, operating_profit_loss_bil: 7.0 },
        { ...simTtm.affected_nodes[1], value_added_loss_bil: 32.0, operating_profit_loss_bil: 17.0 },
      ],
    };

    const singleCsv = buildSingleShockCsv(simTtm);
    expect(singleCsv.startsWith('\uFEFF')).toBe(true);
    expect(singleCsv).toContain('COMP_TSMC -> COMP_NVIDIA');

    const diff = computeScenarioDiff(
      pinFromSingleSimulation(simTtm, 5),
      pinFromSingleSimulation(simTtc, 5)
    );
    const diffCsv = buildScenarioDiffCsv(diff);
    expect(diffCsv.startsWith('\uFEFF')).toBe(true);
    expect(diffCsv).toContain('COMP_NVIDIA');
    expect(diffCsv).toContain(',-6,'); // Negative numeric delta preserved without quote prefix

    const sampleXRay: PortfolioXRayResponse = {
      parameters: {
        shock_magnitude_pct: 50,
        duration_days: 90,
        max_depth: 5,
        margin_basis: 'ttm',
        raw_weight_sum_pct: 100,
        was_weight_normalized: false,
      },
      holdings: [
        {
          node_id: 'COMP_NVIDIA',
          name_zh: '輝達 (NVIDIA)',
          name_en: 'NVIDIA Corporation',
          short_en: 'NVIDIA',
          layer_id: 4,
          headquarters_country: 'US',
          input_weight_pct: 40,
          normalized_weight_pct: 40,
          weight_fraction: 0.4,
        },
      ],
      summary: {
        holdings_count: 3,
        portfolio_hhi: 3400,
        portfolio_hhi_tier: 'HIGHLY_CONCENTRATED',
        hidden_chokepoints_count: 1,
        single_source_hidden_count: 1,
        top_hidden_chokepoint: 'COMP_TSMC',
        top_hidden_chokepoint_name_zh: '台灣積體電路 (TSMC)',
        top_hidden_indirect_severity_pct: 27.07,
        surface_countries_count: 1,
        lookthrough_exposed_countries_count: 2,
      },
      portfolio_hhi: 3400,
      portfolio_hhi_tier: 'HIGHLY_CONCENTRATED',
      surface_country_exposure: [{ country: 'US', weight_pct: 100, holding_count: 3 }],
      lookthrough_country_exposure: [
        {
          country: 'TW',
          country_node_count: 24,
          surface_weight_pct: 0,
          portfolio_weighted_severity_pct: 27.65,
          direct_weighted_severity_pct: 0,
          indirect_weighted_severity_pct: 27.65,
          affected_holdings_count: 3,
          indirect_affected_holdings_count: 3,
          relative_risk_share_pct: 18.91,
        },
      ],
      hidden_chokepoints: [
        {
          node_id: 'COMP_TSMC',
          name_zh: '台灣積體電路 (TSMC)',
          name_en: 'TSMC',
          short_en: 'TSMC',
          layer_id: 5,
          headquarters_country: 'TW',
          is_direct_holding: false,
          direct_holding_weight_pct: 0,
          is_single_source_chokepoint: true,
          portfolio_weighted_severity_pct: 27.07,
          indirect_weighted_severity_pct: 27.07,
          affected_holdings_count: 3,
          indirect_affected_holdings_count: 3,
          portfolio_weighted_va_loss_bil: 11.77,
          portfolio_weighted_op_loss_bil: 8.5,
          systemic_spillover_va_loss_bil: 45.0,
          holding_impacts: [
            {
              holding_id: 'COMP_NVIDIA',
              name_zh: '輝達',
              name_en: 'NVIDIA',
              short_en: 'NVIDIA',
              layer_id: 4,
              weight_pct: 40,
              severity_pct: 36.2,
              weighted_contribution_pct: 14.48,
              depth: 1,
              bottleneck_path: ['COMP_TSMC', 'COMP_NVIDIA'],
              is_direct_holding: false,
              value_added_loss_bil: 20.0,
              operating_profit_loss_bil: 14.0,
            },
          ],
        },
      ],
      top_all_risks: [],
    };

    const xrayCsv = buildPortfolioXRayCsv(sampleXRay);
    expect(xrayCsv.startsWith('\uFEFF')).toBe(true);
    expect(xrayCsv).toContain('HOLDING,COMP_NVIDIA');
    expect(xrayCsv).toContain('COUNTRY_EXPOSURE,TW');
    expect(xrayCsv).toContain('HIDDEN_CHOKEPOINT,COMP_TSMC');

    const jsonStr = buildReportJson('PORTFOLIO_XRAY', { shock: 50 }, sampleXRay, '2026-01-01T00:00:00.000Z');
    const parsed = JSON.parse(jsonStr);
    expect(parsed.report_type).toBe('PORTFOLIO_XRAY');
    expect(parsed.exported_at).toBe('2026-01-01T00:00:00.000Z');
    expect(parsed.data.portfolio_hhi).toBe(3400);
  });

  it('exports Valuation Radar CSV & JSON with UTF-8 BOM, OWASP formula neutralization, and strict private nulls', () => {
    const rows: ValuationRadarItem[] = [
      {
        node_id: 'COMP_SK_HYNIX',
        name_zh: '=SK海力士',
        name_en: 'SK hynix Inc.',
        short_en: 'SK hynix',
        ticker: '000660.KS',
        exchange: 'KRX',
        headquarters_country: 'KR',
        layer_id: 7,
        layer_code: 'L7',
        layer_name_zh: '記憶體與次系統',
        subsector_code: 'L7_DRAM_HBM_MEMORY',
        subsector_name_zh: 'DRAM 與 HBM 記憶體',
        market_cap_usd_bil: 600,
        annual_revenue_usd_bil: 80,
        gross_margin_pct: 79.1,
        operating_margin_pct: 74.5,
        through_the_cycle_gm_pct: 32.0,
        through_the_cycle_om_pct: 17.7,
        rd_intensity_pct: 8.0,
        moat_tier: 'WIDE_MOAT',
        geopolitical_status: 'CHIPS_ACT_BENEFICIARY',
        entity_scope: 'CONSOLIDATED',
        segment_revenue_ratio: 1.0,
        valuation_scope: 'STANDALONE_EQUITY',
        cyclical_peak_trap: true,
        share_price_local: 1165000,
        price_currency: 'KRW',
        week_52_high: 2987000,
        week_52_low: 525000,
        price_52w_position_pct: 26.0,
        trailing_pe: null,
        forward_pe: 2.19,
        ev_to_ebitda: 3.39,
        ev_to_sales: 2.72,
        beta: 2.485,
        spillover_value_added_loss_bil: 18.5,
        data_source: 'yfinance_live',
        fetched_at: '2026-12-13T13:10:59Z',
      },
      {
        node_id: 'COMP_CARL_ZEISS',
        name_zh: '卡爾蔡司 (Carl Zeiss SMT)',
        name_en: 'Carl Zeiss SMT GmbH',
        short_en: 'Zeiss SMT',
        ticker: 'PRIVATE',
        exchange: 'PRIVATE',
        headquarters_country: 'DE',
        layer_id: 2,
        layer_code: 'L2',
        layer_name_zh: '核心設備',
        subsector_code: 'L2_LITHOGRAPHY',
        subsector_name_zh: '微影曝光',
        market_cap_usd_bil: 35,
        annual_revenue_usd_bil: 4.45,
        gross_margin_pct: 54.0,
        operating_margin_pct: 26.5,
        through_the_cycle_gm_pct: 53.8,
        through_the_cycle_om_pct: 26.2,
        rd_intensity_pct: 16.0,
        moat_tier: 'WIDE_MOAT',
        geopolitical_status: 'EXPORT_CONTROLLED',
        entity_scope: 'CONSOLIDATED',
        segment_revenue_ratio: 1.0,
        valuation_scope: 'PRIVATE_NO_QUOTE',
        cyclical_peak_trap: false,
        share_price_local: null,
        price_currency: null,
        week_52_high: null,
        week_52_low: null,
        price_52w_position_pct: null,
        trailing_pe: null,
        forward_pe: null,
        ev_to_ebitda: null,
        ev_to_sales: null,
        beta: null,
        spillover_value_added_loss_bil: 21.4,
        data_source: 'annual_report_curated',
        fetched_at: '2026-12-13T13:10:59Z',
      },
    ];

    const csv = buildValuationRadarCsv(rows);
    expect(csv.charCodeAt(0)).toBe(0xfeff);
    expect(csv).toContain("COMP_SK_HYNIX,'=SK海力士,SK hynix");
    expect(csv).toContain(',STANDALONE_EQUITY,TRUE,1165000,KRW,');
    expect(csv).toContain('COMP_CARL_ZEISS,卡爾蔡司 (Carl Zeiss SMT)');
    expect(csv).toContain(',PRIVATE_NO_QUOTE,FALSE,,,,,,35,,,,,,54,26.5,');

    const json = buildValuationRadarJson(
      rows,
      { pure_play_only: true, x_axis: 'forward_pe' },
      '2026-12-13T13:15:00.000Z'
    );
    const parsedVal = JSON.parse(json);
    expect(parsedVal.report_type).toBe('valuation_radar');
    expect(parsedVal.parameters.pure_play_only).toBe(true);
    expect(parsedVal.data).toHaveLength(2);
    expect(parsedVal.data[1].forward_pe).toBeNull();
  });
});
