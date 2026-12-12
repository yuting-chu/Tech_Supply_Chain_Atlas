import { describe, expect, it } from 'vitest';
import {
  computeScenarioDiff,
  formatHistoryTitle,
  pinFromDemandSimulation,
  pinFromHistoryDetail,
  pinFromSingleSimulation,
} from '../utils/scenarioDiff';
import {
  DemandShockSimulationResponse,
  ShockSimulationResponse,
  SimulationHistoryDetail,
} from '../types/atlas';

describe('scenarioDiff engine', () => {
  const baseSingle: ShockSimulationResponse = {
    trigger_node: {
      node_id: 'COMP_TSMC',
      name_zh: '台灣積體電路 (TSMC)',
      name_en: 'TSMC',
      short_en: 'TSMC',
      layer_id: 5,
    },
    shock_magnitude_pct: 50,
    duration_days: 90,
    margin_basis: 'ttm',
    affected_count: 2,
    total_revenue_at_risk_bil: 100.0,
    total_value_added_loss_bil: 55.0,
    total_operating_profit_loss_bil: 35.0,
    total_estimated_value_loss_bil: 55.0,
    max_propagation_depth: 2,
    layer_summary: [],
    affected_nodes: [
      {
        node_id: 'COMP_TSMC',
        name_zh: '台灣積體電路 (TSMC)',
        short_en: 'TSMC',
        layer_id: 5,
        severity_pct: 50.0,
        depth: 0,
        cumulative_lead_time_days: 0,
        is_trigger: true,
        path: ['COMP_TSMC'],
        revenue_at_risk_bil: 30.0,
        value_added_loss_bil: 15.0,
        operating_profit_loss_bil: 11.0,
      },
      {
        node_id: 'COMP_NVIDIA',
        name_zh: '輝達 (NVIDIA)',
        short_en: 'NVIDIA',
        layer_id: 4,
        severity_pct: 36.0,
        depth: 1,
        cumulative_lead_time_days: 180,
        is_trigger: false,
        path: ['COMP_TSMC', 'COMP_NVIDIA'],
        revenue_at_risk_bil: 70.0,
        value_added_loss_bil: 40.0,
        operating_profit_loss_bil: 24.0,
      },
    ],
  };

  it('computes accurate macro deltas, union presence flags, and |Δ VAaR| descending sort', () => {
    const scenarioA = pinFromSingleSimulation(baseSingle, 5);
    const scenarioB = pinFromSingleSimulation(
      {
        ...baseSingle,
        margin_basis: 'through_the_cycle',
        affected_count: 2,
        total_revenue_at_risk_bil: 85.0,
        total_value_added_loss_bil: 43.0,
        total_operating_profit_loss_bil: 26.0,
        affected_nodes: [
          {
            ...baseSingle.affected_nodes[0],
            value_added_loss_bil: 13.0,
            operating_profit_loss_bil: 9.0,
          },
          {
            node_id: 'COMP_AMD',
            name_zh: '超微 (AMD)',
            short_en: 'AMD',
            layer_id: 4,
            severity_pct: 30.0,
            depth: 1,
            cumulative_lead_time_days: 120,
            is_trigger: false,
            path: ['COMP_TSMC', 'COMP_AMD'],
            revenue_at_risk_bil: 55.0,
            value_added_loss_bil: 30.0,
            operating_profit_loss_bil: 17.0,
          },
        ],
      },
      5
    );

    const diff = computeScenarioDiff(scenarioA, scenarioB);
    expect(diff.delta_va_loss_bil).toBe(-12);
    expect(diff.delta_op_loss_bil).toBe(-9);
    expect(diff.delta_rev_risk_bil).toBe(-15);
    expect(diff.delta_affected_count).toBe(0);
    expect(diff.shared_nodes_count).toBe(1);
    expect(diff.only_in_a_count).toBe(1);
    expect(diff.only_in_b_count).toBe(1);
    expect(diff.total_union_nodes).toBe(3);

    // Sorted by |delta_va_loss_bil| DESC: NVIDIA (-40), AMD (+30), TSMC (-2)
    expect(diff.rows.map((r) => r.node_id)).toEqual(['COMP_NVIDIA', 'COMP_AMD', 'COMP_TSMC']);
    expect(diff.rows[0].presence).toBe('ONLY_A');
    expect(diff.rows[0].delta_va_loss_bil).toBe(-40);
    expect(diff.rows[1].presence).toBe('ONLY_B');
    expect(diff.rows[1].delta_va_loss_bil).toBe(30);
    expect(diff.rows[2].presence).toBe('BOTH');
    expect(diff.rows[2].delta_va_loss_bil).toBe(-2);
  });

  it('supports comparing Linear vs Bullwhip tracks from a DemandShockSimulationResponse', () => {
    const demand: DemandShockSimulationResponse = {
      scenario_type: 'DEMAND_PULL',
      scenario_label: 'apple_consumer_order_cut',
      duration_days: 90,
      margin_basis: 'ttm',
      max_depth: 5,
      bullwhip_lambda: 0.35,
      capex_accelerator: 1.5,
      max_trigger_contraction_pct: 20,
      demand_triggers: [
        {
          node_id: 'COMP_APPLE',
          name_zh: '蘋果 (Apple)',
          name_en: 'Apple Inc.',
          short_en: 'Apple',
          layer_id: 8,
          contraction_pct: 20,
        },
      ],
      affected_count: 2,
      upstream_affected_count: 1,
      total_linear_revenue_loss_bil: 10.0,
      total_bullwhip_revenue_loss_bil: 14.0,
      total_linear_va_loss_bil: 5.0,
      total_bullwhip_va_loss_bil: 7.2,
      total_linear_op_loss_bil: 3.0,
      total_bullwhip_op_loss_bil: 4.5,
      avg_bullwhip_amplification: 1.4,
      max_propagation_depth: 2,
      active_demand_edge_ids: [1],
      externality_disclaimer: 'disclaimer',
      layer_summary: [],
      affected_nodes: [
        {
          node_id: 'COMP_TSMC',
          name_zh: '台灣積體電路 (TSMC)',
          name_en: 'TSMC',
          short_en: 'TSMC',
          layer_id: 5,
          is_trigger: false,
          depth: 2,
          path: ['COMP_APPLE', 'COMP_TSMC'],
          entity_scope: 'CONSOLIDATED',
          segment_revenue_ratio: 1,
          inventory_days: 80,
          gross_margin_pct: 55,
          operating_margin_pct: 45,
          linear_order_drop_pct: 5.0,
          bullwhip_order_drop_pct: 7.2,
          amplification_ratio: 1.44,
          linear_revenue_loss_bil: 10.0,
          bullwhip_revenue_loss_bil: 14.0,
          linear_va_loss_bil: 5.0,
          bullwhip_va_loss_bil: 7.2,
          linear_op_loss_bil: 3.0,
          bullwhip_op_loss_bil: 4.5,
          reallocation_note: 'note',
        },
      ],
    };

    const lin = pinFromDemandSimulation(demand, 'linear');
    const bw = pinFromDemandSimulation(demand, 'bullwhip');
    const diff = computeScenarioDiff(lin, bw);
    expect(diff.delta_va_loss_bil).toBe(2.2);
    expect(diff.rows[0].delta_severity_pp).toBe(2.2);
  });

  it('reconstructs PinnedScenario cleanly from SimulationHistoryDetail', () => {
    const detail: SimulationHistoryDetail = {
      simulation_id: 42,
      scenario_type: 'SINGLE_SUPPLY',
      margin_basis: 'ttm',
      scenario_label: null,
      shock_trigger_node: 'COMP_TSMC',
      trigger_name_zh: '台灣積體電路 (TSMC)',
      trigger_name_en: 'TSMC',
      trigger_short_en: 'TSMC',
      trigger_layer_id: 5,
      shock_magnitude_pct: 50,
      duration_days: 90,
      propagation_depth: 2,
      total_value_added_loss_bil: 55.0,
      total_operating_profit_loss_bil: 35.0,
      executed_at: '2026-12-11 16:00:00',
      result_breakdown: {
        schema_version: 2,
        scenario_type: 'SINGLE_SUPPLY',
        margin_basis: 'ttm',
        request_params: { node_id: 'COMP_TSMC', shock_pct: 50, duration_days: 90, max_depth: 5 },
        simulation_result: baseSingle,
      },
    };

    const pinned = pinFromHistoryDetail(detail);
    expect(pinned).not.toBeNull();
    expect(pinned!.simulation_id).toBe(42);
    expect(pinned!.label).toContain('#42');
    expect(pinned!.nodes).toHaveLength(2);
  });

  it('formats history titles cleanly and handles legacy schema_version=1 rows with nodeLookup & linear demand track', () => {
    expect(
      formatHistoryTitle({
        scenario_type: 'EDGE_BLOCK',
        scenario_label: 'us_nl_jp_china_bis_cutoff',
        trigger_name_zh: null,
        trigger_short_en: '',
        shock_trigger_node: null,
        trigger_count: 0,
        blocked_edge_count: 18,
      })
    ).toBe('美荷日 BIS 聯合切邊');

    expect(
      formatHistoryTitle({
        scenario_type: 'EDGE_BLOCK',
        scenario_label: null,
        trigger_name_zh: null,
        trigger_short_en: '',
        shock_trigger_node: null,
        trigger_count: 0,
        blocked_edge_count: 2,
      })
    ).toBe('雙邊切邊 (2 條)');

    expect(
      formatHistoryTitle({
        scenario_type: 'MULTI_SUPPLY',
        scenario_label: null,
        trigger_name_zh: '三星電子記憶體 (Samsung Memory)',
        trigger_short_en: 'Samsung Memory',
        shock_trigger_node: 'COMP_SAMSUNG_MEMORY',
        trigger_count: 3,
        blocked_edge_count: 2,
      })
    ).toBe('混合模擬 (3 源 + 2 切邊)');

    const nodeLookup = new Map([
      [
        'COMP_TSMC',
        {
          id: 'COMP_TSMC',
          name_zh: '台灣積體電路 (TSMC)',
          name_en: 'Taiwan Semiconductor Manufacturing Co.',
          layer_id: 5,
          metadata: { short_en: 'TSMC' },
        },
      ],
      [
        'COMP_NVIDIA',
        {
          id: 'COMP_NVIDIA',
          name_zh: '輝達 (NVIDIA)',
          name_en: 'NVIDIA Corporation',
          layer_id: 4,
          metadata: { short_en: 'NVIDIA' },
        },
      ],
    ]);

    const legacySingle: SimulationHistoryDetail = {
      simulation_id: 7,
      scenario_type: 'SINGLE_SUPPLY',
      margin_basis: 'ttm',
      scenario_label: null,
      shock_trigger_node: 'COMP_TSMC',
      trigger_name_zh: '台灣積體電路 (TSMC)',
      trigger_name_en: 'TSMC',
      trigger_short_en: 'TSMC',
      trigger_layer_id: 5,
      shock_magnitude_pct: 50,
      duration_days: 90,
      propagation_depth: 1,
      total_value_added_loss_bil: 19.5,
      total_operating_profit_loss_bil: 16.0,
      executed_at: '2026-12-11 16:00:00',
      result_breakdown: {
        schema_version: 1,
        nodes: [
          { node_id: 'COMP_TSMC', severity_pct: 50, depth: 0, revenue_at_risk_bil: 11, value_added_loss_bil: 6.5, operating_profit_loss_bil: 5 },
          { node_id: 'COMP_NVIDIA', severity_pct: 36.2, depth: 1, revenue_at_risk_bil: 18, value_added_loss_bil: 13, operating_profit_loss_bil: 11 },
        ],
      },
    };
    const pinnedSingle = pinFromHistoryDetail(legacySingle, 'bullwhip', nodeLookup)!;
    expect(pinnedSingle.nodes[0].layer_id).toBe(5);
    expect(pinnedSingle.nodes[0].short_en).toBe('TSMC');
    expect(pinnedSingle.nodes[1].layer_id).toBe(4);
    expect(pinnedSingle.total_revenue_at_risk_bil).toBe(29);

    const legacyDemand: SimulationHistoryDetail = {
      simulation_id: 8,
      scenario_type: 'DEMAND_PULL',
      margin_basis: 'ttm',
      scenario_label: 'apple_consumer_order_cut',
      shock_trigger_node: 'COMP_APPLE',
      trigger_name_zh: '蘋果 (Apple)',
      trigger_name_en: 'Apple Inc.',
      trigger_short_en: 'Apple',
      trigger_layer_id: 8,
      shock_magnitude_pct: 20,
      duration_days: 90,
      propagation_depth: 2,
      total_value_added_loss_bil: 0.8,
      total_operating_profit_loss_bil: 0.6,
      executed_at: '2026-12-11 16:01:00',
      result_breakdown: {
        schema_version: 1,
        nodes: [
          { node_id: 'COMP_TSMC', depth: 2, linear_order_drop_pct: 4.2, bullwhip_order_drop_pct: 5.5, linear_va_loss_bil: 0.6, bullwhip_va_loss_bil: 0.8 },
        ],
      },
    };
    const pinnedLinear = pinFromHistoryDetail(legacyDemand, 'linear', nodeLookup)!;
    expect(pinnedLinear.label).toContain('蘋果消費電子終端砍單');
    expect(pinnedLinear.label).toContain('[純線性]');
    expect(pinnedLinear.total_value_added_loss_bil).toBe(0.6);
    expect(pinnedLinear.nodes[0].layer_id).toBe(5);
  });
});
