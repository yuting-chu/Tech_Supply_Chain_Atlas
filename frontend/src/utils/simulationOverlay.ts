import {
  CanvasShockOverlay,
  DemandShockSimulationResponse,
  MultiShockSimulationResponse,
  ShockSimulationResponse,
  SimulationMode,
} from '../types/atlas';
import { formatNodeNames } from './formatters';

export interface ActiveSimulationBanner {
  mode: SimulationMode;
  shortTitle: string;
  compactMeta: string;
  tooltip: string;
}

const PRESET_SHORT_LABELS: Record<string, string> = {
  taiwan_strait_crisis: '台海危機',
  japan_l1_materials_embargo: '日材料禁運',
  us_nl_jp_china_bis_cutoff: '美荷日BIS切邊',
  korea_memory_shock: '韓記憶體雙震',
  hyperscaler_capex_cut: '四大雲CapEx',
  apple_consumer_order_cut: '蘋果砍單',
};

export function buildSingleShockOverlay(
  res: ShockSimulationResponse
): Record<string, CanvasShockOverlay> {
  const map: Record<string, CanvasShockOverlay> = {};
  for (const item of res.affected_nodes) {
    map[item.node_id] = {
      node_id: item.node_id,
      mode: 'SINGLE_SUPPLY',
      is_trigger: item.is_trigger,
      depth: item.depth,
      severity_pct: item.severity_pct,
      cumulative_lead_time_days: item.cumulative_lead_time_days,
      cumulative_lag_days: item.cumulative_lag_days,
      entity_scope: item.entity_scope,
      revenue_at_risk_bil: item.revenue_at_risk_bil,
      value_added_loss_bil: item.value_added_loss_bil ?? item.est_value_loss_bil ?? 0,
      operating_profit_loss_bil: item.operating_profit_loss_bil,
    };
  }
  return map;
}

export function buildMultiShockOverlay(
  res: MultiShockSimulationResponse
): Record<string, CanvasShockOverlay> {
  const mode: SimulationMode = res.scenario_type === 'EDGE_BLOCK' ? 'EDGE_BLOCK' : 'MULTI_SUPPLY';
  const map: Record<string, CanvasShockOverlay> = {};

  for (const item of res.affected_nodes) {
    map[item.node_id] = {
      node_id: item.node_id,
      mode,
      is_trigger: item.is_trigger,
      is_blocked_buyer: item.is_blocked_buyer,
      depth: item.depth,
      severity_pct: item.severity_pct,
      cumulative_lead_time_days: item.cumulative_lead_time_days,
      cumulative_lag_days: item.cumulative_lag_days,
      entity_scope: item.entity_scope,
      revenue_at_risk_bil: item.revenue_at_risk_bil,
      value_added_loss_bil: item.value_added_loss_bil ?? item.est_value_loss_bil ?? 0,
      operating_profit_loss_bil: item.operating_profit_loss_bil,
    };
  }

  for (const exp of res.exporter_losses) {
    const existing = map[exp.node_id];
    if (existing) {
      existing.is_exporter_affected = true;
      existing.exporter_revenue_foregone_bil = exp.revenue_foregone_bil;
      existing.exporter_va_foregone_bil = exp.value_added_foregone_bil;
      existing.exporter_op_foregone_bil = exp.operating_profit_foregone_bil;
      existing.exporter_blocked_share_pct = exp.total_blocked_share_pct;
      existing.exporter_blocked_targets_count = exp.blocked_targets.length;
    } else {
      map[exp.node_id] = {
        node_id: exp.node_id,
        mode,
        is_trigger: false,
        is_exporter_affected: true,
        depth: 0,
        severity_pct: 0,
        entity_scope: exp.entity_scope,
        exporter_revenue_foregone_bil: exp.revenue_foregone_bil,
        exporter_va_foregone_bil: exp.value_added_foregone_bil,
        exporter_op_foregone_bil: exp.operating_profit_foregone_bil,
        exporter_blocked_share_pct: exp.total_blocked_share_pct,
        exporter_blocked_targets_count: exp.blocked_targets.length,
      };
    }
  }

  return map;
}

export function buildDemandShockOverlay(
  res: DemandShockSimulationResponse
): Record<string, CanvasShockOverlay> {
  const map: Record<string, CanvasShockOverlay> = {};
  for (const item of res.affected_nodes) {
    map[item.node_id] = {
      node_id: item.node_id,
      mode: 'DEMAND_PULL',
      is_trigger: item.is_trigger,
      depth: item.depth,
      severity_pct: item.bullwhip_order_drop_pct,
      entity_scope: item.entity_scope,
      linear_order_drop_pct: item.linear_order_drop_pct,
      bullwhip_order_drop_pct: item.bullwhip_order_drop_pct,
      amplification_ratio: item.amplification_ratio,
      linear_va_loss_bil: item.linear_va_loss_bil,
      bullwhip_va_loss_bil: item.bullwhip_va_loss_bil,
      linear_op_loss_bil: item.linear_op_loss_bil,
      bullwhip_op_loss_bil: item.bullwhip_op_loss_bil,
      linear_revenue_loss_bil: item.linear_revenue_loss_bil,
      bullwhip_revenue_loss_bil: item.bullwhip_revenue_loss_bil,
      reallocation_note: item.reallocation_note,
    };
  }
  return map;
}

export function buildSimulationBanner(
  singleSim: ShockSimulationResponse | null,
  multiSim: MultiShockSimulationResponse | null,
  demandSim: DemandShockSimulationResponse | null
): ActiveSimulationBanner | null {
  if (demandSim) {
    const basisTag = demandSim.margin_basis === 'through_the_cycle' ? '·TTC' : '';
    const presetName = demandSim.scenario_label
      ? PRESET_SHORT_LABELS[demandSim.scenario_label] || demandSim.scenario_label
      : demandSim.demand_triggers.length === 1
      ? formatNodeNames(demandSim.demand_triggers[0]).zhName
      : `${demandSim.demand_triggers.length}買方砍單`;
    const compactMeta = `線$${demandSim.total_linear_va_loss_bil.toFixed(1)}B/鞭$${demandSim.total_bullwhip_va_loss_bil.toFixed(1)}B${basisTag}`;
    return {
      mode: 'DEMAND_PULL',
      shortTitle: presetName,
      compactMeta,
      tooltip: `反向需求砍單 · ${presetName} (${demandSim.duration_days}d${basisTag}) · 線性 VAaR $${demandSim.total_linear_va_loss_bil.toFixed(2)}B vs 長鞭 VAaR $${demandSim.total_bullwhip_va_loss_bil.toFixed(2)}B (均 ${demandSim.avg_bullwhip_amplification.toFixed(2)}×)`,
    };
  }

  if (multiSim) {
    const basisTag = multiSim.margin_basis === 'through_the_cycle' ? '·TTC' : '';
    const trigCount = multiSim.triggers.length;
    const blockedCount = multiSim.blocked_edges.length;
    const isPureEdgeBlock = multiSim.scenario_type === 'EDGE_BLOCK' || (blockedCount > 0 && trigCount === 0);
    const isHybrid = trigCount > 0 && blockedCount > 0;
    const presetName = multiSim.scenario_label
      ? PRESET_SHORT_LABELS[multiSim.scenario_label] || multiSim.scenario_label
      : isHybrid
      ? `混合(${trigCount}源+${blockedCount}邊)`
      : isPureEdgeBlock
      ? `切邊(${blockedCount}邊)`
      : `多點(${trigCount}源)`;
    const compactMeta = isHybrid
      ? `${trigCount}源+${blockedCount}邊·${multiSim.duration_days}d${basisTag}`
      : isPureEdgeBlock
      ? `${blockedCount}邊·${multiSim.duration_days}d${basisTag}`
      : `${trigCount}源·${multiSim.duration_days}d${basisTag}`;
    const exporterTooltipPart =
      blockedCount > 0
        ? ` / 出口商營收損失 $${multiSim.total_exporter_revenue_foregone_bil.toFixed(2)}B`
        : '';
    return {
      mode: multiSim.scenario_type,
      shortTitle: presetName,
      compactMeta,
      tooltip: isHybrid
        ? `多點＋雙邊切邊混合模擬 · ${presetName} (${trigCount} 衝擊源 + ${blockedCount} 條切邊 · ${multiSim.duration_days}d${basisTag}) · 買方 VAaR $${multiSim.total_value_added_loss_bil.toFixed(2)}B${exporterTooltipPart}`
        : isPureEdgeBlock
        ? `雙邊出口管制切邊 · ${presetName} (${blockedCount} 條邊 · ${multiSim.duration_days}d${basisTag}) · 買方 VAaR $${multiSim.total_value_added_loss_bil.toFixed(2)}B${exporterTooltipPart}`
        : `多點斷鏈模擬 · ${presetName} (${trigCount} 衝擊源 · ${multiSim.duration_days}d${basisTag}) · VAaR $${multiSim.total_value_added_loss_bil.toFixed(2)}B`,
    };
  }

  if (singleSim) {
    const tNames = formatNodeNames(singleSim.trigger_node);
    const basisTag = singleSim.margin_basis === 'through_the_cycle' ? '·TTC' : '';
    const compactMeta = `-${singleSim.shock_magnitude_pct}%·${singleSim.duration_days || 90}d${basisTag}`;
    return {
      mode: 'SINGLE_SUPPLY',
      shortTitle: tNames.zhName,
      compactMeta,
      tooltip: `單點供給斷鏈 · ${tNames.combined} (${compactMeta}) · VAaR $${singleSim.total_value_added_loss_bil.toFixed(2)}B`,
    };
  }

  return null;
}
