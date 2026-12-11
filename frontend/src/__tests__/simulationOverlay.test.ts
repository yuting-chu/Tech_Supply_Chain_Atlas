import { describe, expect, it } from 'vitest';
import {
  buildDemandShockOverlay,
  buildMultiShockOverlay,
  buildSimulationBanner,
  buildSingleShockOverlay,
} from '../utils/simulationOverlay';
import {
  DemandShockSimulationResponse,
  MultiShockSimulationResponse,
  ShockSimulationResponse,
} from '../types/atlas';
import sampleNodes from '../../../data/seed/sample_nodes.json';
import geoRestrictions from '../../../data/seed/geopolitical_restrictions.json';

describe('simulationOverlay builders and header banners', () => {
  const sampleSingle: ShockSimulationResponse = {
    trigger_node: {
      node_id: 'COMP_TSMC',
      name_zh: '台灣積體電路 (TSMC)',
      name_en: 'Taiwan Semiconductor Manufacturing Co.',
      short_en: 'TSMC',
      layer_id: 5,
    },
    shock_magnitude_pct: 50,
    duration_days: 90,
    margin_basis: 'through_the_cycle',
    affected_count: 2,
    total_value_added_loss_bil: 48.2,
    total_operating_profit_loss_bil: 31.4,
    total_estimated_value_loss_bil: 48.2,
    max_propagation_depth: 2,
    layer_summary: [],
    affected_nodes: [
      {
        node_id: 'COMP_TSMC',
        name_zh: '台灣積體電路 (TSMC)',
        layer_id: 5,
        severity_pct: 50,
        depth: 0,
        cumulative_lead_time_days: 0,
        is_trigger: true,
        path: ['COMP_TSMC'],
        value_added_loss_bil: 10.5,
      },
      {
        node_id: 'COMP_NVIDIA',
        name_zh: '輝達 (NVIDIA)',
        layer_id: 4,
        severity_pct: 32.1,
        depth: 1,
        cumulative_lead_time_days: 180,
        is_trigger: false,
        path: ['COMP_TSMC', 'COMP_NVIDIA'],
        value_added_loss_bil: 20.1,
      },
    ],
  };

  const sampleEdgeBlock: MultiShockSimulationResponse = {
    scenario_type: 'EDGE_BLOCK',
    scenario_label: 'us_nl_jp_china_bis_cutoff',
    correlation_mode: 'common_factor',
    duration_days: 90,
    margin_basis: 'ttm',
    max_depth: 5,
    triggers: [],
    blocked_edges: [
      {
        edge_id: 360,
        source_node_id: 'COMP_ASML',
        source_name_zh: '艾司摩爾 (ASML)',
        source_short_en: 'ASML',
        source_country: 'NL',
        target_node_id: 'COMP_SMIC',
        target_name_zh: '中芯國際 (SMIC)',
        target_short_en: 'SMIC',
        target_country: 'CN',
        flow_channel: 'CAPEX_EQUIPMENT',
        block_pct: 100,
        supplier_revenue_share_pct: 5,
      },
    ],
    blocked_edge_ids: [360],
    active_propagation_edge_ids: [244],
    applied_restrictions: [],
    affected_count: 1,
    total_revenue_at_risk_bil: 3.1,
    own_revenue_at_risk_bil: 0,
    spillover_revenue_at_risk_bil: 3.1,
    total_value_added_loss_bil: 1.5,
    own_value_added_loss_bil: 0,
    spillover_value_added_loss_bil: 1.5,
    total_operating_profit_loss_bil: 0.9,
    own_operating_profit_loss_bil: 0,
    spillover_operating_profit_loss_bil: 0.9,
    exporter_losses: [
      {
        node_id: 'COMP_ASML',
        name_zh: '艾司摩爾 (ASML)',
        name_en: 'ASML Holding N.V.',
        short_en: 'ASML',
        layer_id: 2,
        headquarters_country: 'NL',
        entity_scope: 'CONSOLIDATED',
        segment_revenue_ratio: 1,
        blocked_targets: [
          {
            edge_id: 360,
            target_node_id: 'COMP_SMIC',
            target_name_zh: '中芯國際 (SMIC)',
            target_short_en: 'SMIC',
            block_pct: 100,
            supplier_revenue_share_pct: 5,
          },
        ],
        total_blocked_share_pct: 5,
        revenue_foregone_bil: 0.53,
        value_added_foregone_bil: 0.27,
        operating_profit_foregone_bil: 0.17,
      },
    ],
    total_exporter_revenue_foregone_bil: 0.53,
    total_exporter_va_foregone_bil: 0.27,
    total_exporter_op_foregone_bil: 0.17,
    max_propagation_depth: 1,
    layer_summary: [],
    affected_nodes: [
      {
        node_id: 'COMP_SMIC',
        name_zh: '中芯國際 (SMIC)',
        layer_id: 5,
        severity_pct: 29.4,
        depth: 1,
        cumulative_lead_time_days: 360,
        is_trigger: false,
        is_blocked_buyer: true,
        path: ['COMP_ASML', 'COMP_SMIC'],
        value_added_loss_bil: 0.14,
      },
    ],
  };

  const sampleDemand: DemandShockSimulationResponse = {
    scenario_type: 'DEMAND_PULL',
    scenario_label: 'hyperscaler_capex_cut',
    duration_days: 90,
    margin_basis: 'ttm',
    max_depth: 5,
    bullwhip_lambda: 0.35,
    capex_accelerator: 1.5,
    max_trigger_contraction_pct: 25,
    demand_triggers: [
      {
        node_id: 'COMP_MICROSOFT',
        name_zh: '微軟 (Microsoft)',
        name_en: 'Microsoft Corporation',
        short_en: 'Microsoft',
        layer_id: 8,
        contraction_pct: 25,
      },
    ],
    affected_count: 2,
    upstream_affected_count: 1,
    total_linear_revenue_loss_bil: 54.59,
    total_bullwhip_revenue_loss_bil: 63.64,
    total_linear_va_loss_bil: 25.15,
    total_bullwhip_va_loss_bil: 30.85,
    total_linear_op_loss_bil: 20.1,
    total_bullwhip_op_loss_bil: 24.74,
    avg_bullwhip_amplification: 1.478,
    max_propagation_depth: 4,
    active_demand_edge_ids: [320],
    externality_disclaimer: 'Capacity reallocation disclaimer',
    layer_summary: [],
    affected_nodes: [
      {
        node_id: 'COMP_MICROSOFT',
        name_zh: '微軟 (Microsoft)',
        name_en: 'Microsoft Corporation',
        layer_id: 8,
        is_trigger: true,
        depth: 0,
        path: ['COMP_MICROSOFT'],
        entity_scope: 'BUSINESS_UNIT',
        segment_revenue_ratio: 0.42,
        inventory_days: 5,
        gross_margin_pct: 69,
        operating_margin_pct: 45,
        linear_order_drop_pct: 25,
        bullwhip_order_drop_pct: 25,
        amplification_ratio: 1,
        linear_revenue_loss_bil: 0,
        bullwhip_revenue_loss_bil: 0,
        linear_va_loss_bil: 0,
        bullwhip_va_loss_bil: 0,
        linear_op_loss_bil: 0,
        bullwhip_op_loss_bil: 0,
        reallocation_note: 'trigger',
      },
      {
        node_id: 'COMP_NVIDIA',
        name_zh: '輝達 (NVIDIA)',
        name_en: 'NVIDIA Corporation',
        layer_id: 4,
        is_trigger: false,
        depth: 1,
        path: ['COMP_MICROSOFT', 'COMP_NVIDIA'],
        entity_scope: 'CONSOLIDATED',
        segment_revenue_ratio: 1,
        inventory_days: 80,
        gross_margin_pct: 73,
        operating_margin_pct: 62,
        linear_order_drop_pct: 17.02,
        bullwhip_order_drop_pct: 18.56,
        amplification_ratio: 1.09,
        linear_revenue_loss_bil: 13.0,
        bullwhip_revenue_loss_bil: 14.2,
        linear_va_loss_bil: 9.49,
        bullwhip_va_loss_bil: 10.35,
        linear_op_loss_bil: 8.1,
        bullwhip_op_loss_bil: 8.8,
        reallocation_note: 'multi-buyer',
      },
    ],
  };

  it('builds single-supply overlay and banner with TTC tag', () => {
    const overlay = buildSingleShockOverlay(sampleSingle);
    expect(overlay.COMP_TSMC.mode).toBe('SINGLE_SUPPLY');
    expect(overlay.COMP_TSMC.is_trigger).toBe(true);
    expect(overlay.COMP_NVIDIA.value_added_loss_bil).toBe(20.1);

    const banner = buildSimulationBanner(sampleSingle, null, null);
    expect(banner?.mode).toBe('SINGLE_SUPPLY');
    expect(banner?.shortTitle).toBe('台灣積體電路');
    expect(banner?.compactMeta).toContain('TTC');
  });

  it('builds edge-blocking overlay preserving exporter-only nodes at 0% supply disruption', () => {
    const overlay = buildMultiShockOverlay(sampleEdgeBlock);
    expect(overlay.COMP_SMIC.is_blocked_buyer).toBe(true);
    expect(overlay.COMP_SMIC.severity_pct).toBe(29.4);
    expect(overlay.COMP_ASML.is_exporter_affected).toBe(true);
    expect(overlay.COMP_ASML.severity_pct).toBe(0);
    expect(overlay.COMP_ASML.exporter_revenue_foregone_bil).toBe(0.53);

    const banner = buildSimulationBanner(null, sampleEdgeBlock, null);
    expect(banner?.mode).toBe('EDGE_BLOCK');
    expect(banner?.shortTitle).toBe('美荷日BIS切邊');
    expect(banner?.tooltip).toContain('$0.53B');
  });

  it('builds backward demand overlay preserving side-by-side linear and bullwhip figures', () => {
    const overlay = buildDemandShockOverlay(sampleDemand);
    expect(overlay.COMP_NVIDIA.mode).toBe('DEMAND_PULL');
    expect(overlay.COMP_NVIDIA.linear_order_drop_pct).toBe(17.02);
    expect(overlay.COMP_NVIDIA.bullwhip_order_drop_pct).toBe(18.56);
    expect(overlay.COMP_NVIDIA.amplification_ratio).toBe(1.09);

    const banner = buildSimulationBanner(null, null, sampleDemand);
    expect(banner?.mode).toBe('DEMAND_PULL');
    expect(banner?.shortTitle).toBe('四大雲CapEx');
    expect(banner?.compactMeta).toContain('線$25.1B/鞭$30.9B');
  });

  it('builds hybrid trigger + blocked-edge overlay and banner preserving both counts and exporter losses', () => {
    const hybrid: MultiShockSimulationResponse = {
      ...sampleEdgeBlock,
      scenario_type: 'MULTI_SUPPLY',
      scenario_label: null,
      triggers: [
        {
          node_id: 'COMP_ASML',
          name_zh: '艾司摩爾 (ASML)',
          name_en: 'ASML Holding N.V.',
          short_en: 'ASML',
          layer_id: 2,
          shock_magnitude_pct: 50,
        },
      ],
      affected_nodes: [
        {
          node_id: 'COMP_ASML',
          name_zh: '艾司摩爾 (ASML)',
          layer_id: 2,
          severity_pct: 50,
          depth: 0,
          cumulative_lead_time_days: 0,
          is_trigger: true,
          path: ['COMP_ASML'],
          value_added_loss_bil: 2.1,
        },
        ...sampleEdgeBlock.affected_nodes,
      ],
    };

    const overlay = buildMultiShockOverlay(hybrid);
    expect(overlay.COMP_ASML.is_trigger).toBe(true);
    expect(overlay.COMP_ASML.severity_pct).toBe(50);
    expect(overlay.COMP_ASML.is_exporter_affected).toBe(true);
    expect(overlay.COMP_ASML.exporter_revenue_foregone_bil).toBe(0.53);

    const banner = buildSimulationBanner(null, hybrid, null);
    expect(banner?.shortTitle).toBe('混合(1源+1邊)');
    expect(banner?.compactMeta).toBe('1源+1邊·90d');
    expect(banner?.tooltip).toContain('$0.53B');
  });

  it('returns null banner when no simulation is active', () => {
    expect(buildSimulationBanner(null, null, null)).toBeNull();
  });
});

describe('geopolitical_restrictions.json seed integrity against sample_nodes.json', () => {
  const validNodeIds = new Set(sampleNodes.map((n) => n.node_id));

  it('contains >= 30 verifiable citations referencing valid node_ids, ISO dates and official NL Gazette codes across US/NL/JP', () => {
    expect(geoRestrictions.length).toBeGreaterThanOrEqual(30);
    const regulators = new Set<string>();
    const isoDateRe = /^\d{4}-\d{2}-\d{2}$/;
    const nlRuleNames: string[] = [];

    for (const row of geoRestrictions) {
      expect(validNodeIds.has(row.node_id), `Unknown node_id: ${row.node_id}`).toBe(true);
      expect(isoDateRe.test(row.effective_date), `Invalid date: ${row.effective_date}`).toBe(true);
      expect(row.rule_name.trim().length).toBeGreaterThan(5);
      expect(row.threshold_description.trim().length).toBeGreaterThan(10);
      regulators.add(row.regulating_country);
      if (row.regulating_country === 'NL') {
        nlRuleNames.push(row.rule_name);
      }
    }

    expect(Array.from(regulators).sort()).toEqual(['JP', 'NL', 'US']);
    expect(nlRuleNames.join(' ')).toContain('Stcrt. 2023, 18212');
    expect(nlRuleNames.join(' ')).toContain('Stcrt. 2024, 29008');
    expect(nlRuleNames.join(' ')).not.toContain('18057');
  });
});
