import {
  AtlasNode,
  DemandShockSimulationResponse,
  EntityScope,
  MarginBasis,
  MultiShockSimulationResponse,
  ShockSimulationResponse,
  SimulationHistoryDetail,
  SimulationHistorySummary,
  SimulationMode,
} from '../types/atlas';
import { formatNodeNames } from './formatters';

export interface PinnedScenarioNodeMetric {
  node_id: string;
  name_zh: string;
  name_en?: string;
  short_en?: string;
  layer_id: number;
  severity_pct: number;
  value_added_loss_bil: number;
  operating_profit_loss_bil: number;
  revenue_at_risk_bil: number;
  is_trigger: boolean;
  depth: number;
  entity_scope?: EntityScope;
}

export interface PinnedScenario {
  id: string;
  label: string;
  mode: SimulationMode;
  demand_track?: 'bullwhip' | 'linear';
  duration_days: number;
  margin_basis: MarginBasis;
  max_depth: number;
  affected_count: number;
  total_value_added_loss_bil: number;
  total_operating_profit_loss_bil: number;
  total_revenue_at_risk_bil: number;
  exporter_revenue_foregone_bil?: number;
  exporter_va_foregone_bil?: number;
  simulation_id?: number;
  captured_at: string;
  nodes: PinnedScenarioNodeMetric[];
  rawSingle?: ShockSimulationResponse | null;
  rawMulti?: MultiShockSimulationResponse | null;
  rawDemand?: DemandShockSimulationResponse | null;
}

export interface ScenarioDiffNodeRow {
  node_id: string;
  name_zh: string;
  short_en: string;
  layer_id: number;
  entity_scope?: EntityScope;
  presence: 'BOTH' | 'ONLY_A' | 'ONLY_B';
  severity_a_pct: number;
  severity_b_pct: number;
  delta_severity_pp: number;
  va_loss_a_bil: number;
  va_loss_b_bil: number;
  delta_va_loss_bil: number;
  op_loss_a_bil: number;
  op_loss_b_bil: number;
  delta_op_loss_bil: number;
  rev_risk_a_bil: number;
  rev_risk_b_bil: number;
  delta_rev_risk_bil: number;
}

export interface ScenarioDiffResult {
  scenarioA: PinnedScenario;
  scenarioB: PinnedScenario;
  delta_va_loss_bil: number;
  delta_va_loss_pct: number | null;
  delta_op_loss_bil: number;
  delta_op_loss_pct: number | null;
  delta_rev_risk_bil: number;
  delta_rev_risk_pct: number | null;
  delta_affected_count: number;
  shared_nodes_count: number;
  only_in_a_count: number;
  only_in_b_count: number;
  total_union_nodes: number;
  rows: ScenarioDiffNodeRow[];
}

export const PRESET_LABEL_ZH: Record<string, string> = {
  taiwan_strait_crisis: '台海危機 (24 家共震)',
  japan_l1_materials_embargo: '日本 L1 材料與載板禁運',
  us_nl_jp_china_bis_cutoff: '美荷日 BIS 聯合切邊',
  korea_memory_shock: '韓系記憶體雙巨頭衝擊',
  hyperscaler_capex_cut: '四大雲端 AI CapEx 下修',
  apple_consumer_order_cut: '蘋果消費電子終端砍單',
};

export function formatHistoryTitle(
  item: Pick<
    SimulationHistorySummary,
    | 'scenario_type'
    | 'scenario_label'
    | 'trigger_name_zh'
    | 'trigger_short_en'
    | 'shock_trigger_node'
    | 'trigger_count'
    | 'blocked_edge_count'
  >
): string {
  if (item.scenario_label) {
    return PRESET_LABEL_ZH[item.scenario_label] || item.scenario_label;
  }
  const trigCount = Number(item.trigger_count || 0);
  const edgeCount = Number(item.blocked_edge_count || 0);

  if (item.scenario_type === 'EDGE_BLOCK') {
    return edgeCount > 0 ? `雙邊切邊 (${edgeCount} 條)` : '雙邊切邊反事實';
  }
  if (item.scenario_type === 'MULTI_SUPPLY') {
    if (trigCount > 0 && edgeCount > 0) {
      return `混合模擬 (${trigCount} 源 + ${edgeCount} 切邊)`;
    }
    if (trigCount > 1) {
      const lead = item.trigger_name_zh
        ? formatNodeNames({ name_zh: item.trigger_name_zh, short_en: item.trigger_short_en }).zhName
        : null;
      return lead ? `${lead} 等 ${trigCount} 家共震` : `多點共震 (${trigCount} 家)`;
    }
  }
  if (item.trigger_name_zh) {
    const fn = formatNodeNames({ name_zh: item.trigger_name_zh, short_en: item.trigger_short_en });
    return fn.enShort ? `${fn.zhName} (${fn.enShort})` : fn.zhName;
  }
  if (item.shock_trigger_node) {
    return item.shock_trigger_node;
  }
  return item.scenario_type === 'DEMAND_PULL' ? '反向需求砍單' : '供給斷鏈模擬';
}

function round3(v: number): number {
  return Math.round(v * 1000) / 1000;
}

function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

function pctDelta(a: number, b: number): number | null {
  if (Math.abs(a) < 1e-9) return null;
  return round2(((b - a) / a) * 100);
}

function basisTag(basis: MarginBasis): string {
  return basis === 'through_the_cycle' ? 'TTC' : 'TTM';
}

export function pinFromSingleSimulation(
  sim: ShockSimulationResponse,
  maxDepth: number = 5,
  customLabel?: string
): PinnedScenario {
  const names = formatNodeNames(sim.trigger_node);
  const basis: MarginBasis = sim.margin_basis || 'ttm';
  const defaultLabel = `${names.enShort || names.zhName} -${sim.shock_magnitude_pct}% · ${sim.duration_days}d · ${basisTag(basis)}`;

  return {
    id: `single:${sim.trigger_node.node_id}:${sim.shock_magnitude_pct}:${sim.duration_days}:${maxDepth}:${basis}`,
    label: customLabel || defaultLabel,
    mode: 'SINGLE_SUPPLY',
    duration_days: sim.duration_days,
    margin_basis: basis,
    max_depth: maxDepth,
    affected_count: sim.affected_count,
    total_value_added_loss_bil: Number(sim.total_value_added_loss_bil ?? 0),
    total_operating_profit_loss_bil: Number(sim.total_operating_profit_loss_bil ?? 0),
    total_revenue_at_risk_bil: Number(sim.total_revenue_at_risk_bil ?? 0),
    simulation_id: sim.simulation_id,
    captured_at: new Date().toISOString(),
    nodes: sim.affected_nodes.map((n) => {
      const fn = formatNodeNames(n);
      return {
        node_id: n.node_id,
        name_zh: fn.zhName,
        name_en: n.name_en,
        short_en: fn.enShort,
        layer_id: n.layer_id,
        severity_pct: Number(n.severity_pct ?? 0),
        value_added_loss_bil: Number(n.value_added_loss_bil ?? n.est_value_loss_bil ?? 0),
        operating_profit_loss_bil: Number(n.operating_profit_loss_bil ?? 0),
        revenue_at_risk_bil: Number(n.revenue_at_risk_bil ?? 0),
        is_trigger: Boolean(n.is_trigger),
        depth: Number(n.depth ?? 0),
        entity_scope: n.entity_scope,
      };
    }),
    rawSingle: sim,
  };
}

export function pinFromMultiSimulation(
  sim: MultiShockSimulationResponse,
  customLabel?: string
): PinnedScenario {
  const basis: MarginBasis = sim.margin_basis || 'ttm';
  const baseTitle = sim.scenario_label
    ? PRESET_LABEL_ZH[sim.scenario_label] || sim.scenario_label
    : sim.scenario_type === 'EDGE_BLOCK'
    ? `雙邊切邊 (${sim.blocked_edges.length} 條)`
    : sim.blocked_edges.length > 0
    ? `混合模擬 (${sim.triggers.length} 源 + ${sim.blocked_edges.length} 切邊)`
    : `多點共震 (${sim.triggers.length} 家)`;
  const corrSuffix = sim.correlation_mode === 'independent' ? ' · 獨立' : '';
  const defaultLabel = `${baseTitle} · ${sim.duration_days}d · ${basisTag(basis)}${corrSuffix}`;

  return {
    id: `multi:${sim.scenario_type}:${sim.scenario_label || 'custom'}:${sim.duration_days}:${sim.max_depth}:${basis}:${sim.correlation_mode}`,
    label: customLabel || defaultLabel,
    mode: sim.scenario_type,
    duration_days: sim.duration_days,
    margin_basis: basis,
    max_depth: sim.max_depth,
    affected_count: sim.affected_count,
    total_value_added_loss_bil: Number(sim.total_value_added_loss_bil ?? 0),
    total_operating_profit_loss_bil: Number(sim.total_operating_profit_loss_bil ?? 0),
    total_revenue_at_risk_bil: Number(sim.total_revenue_at_risk_bil ?? 0),
    exporter_revenue_foregone_bil: Number(sim.total_exporter_revenue_foregone_bil ?? 0),
    exporter_va_foregone_bil: Number(sim.total_exporter_va_foregone_bil ?? 0),
    simulation_id: sim.simulation_id,
    captured_at: new Date().toISOString(),
    nodes: sim.affected_nodes.map((n) => {
      const fn = formatNodeNames(n);
      return {
        node_id: n.node_id,
        name_zh: fn.zhName,
        name_en: n.name_en,
        short_en: fn.enShort,
        layer_id: n.layer_id,
        severity_pct: Number(n.severity_pct ?? 0),
        value_added_loss_bil: Number(n.value_added_loss_bil ?? n.est_value_loss_bil ?? 0),
        operating_profit_loss_bil: Number(n.operating_profit_loss_bil ?? 0),
        revenue_at_risk_bil: Number(n.revenue_at_risk_bil ?? 0),
        is_trigger: Boolean(n.is_trigger),
        depth: Number(n.depth ?? 0),
        entity_scope: n.entity_scope,
      };
    }),
    rawMulti: sim,
  };
}

export function pinFromDemandSimulation(
  sim: DemandShockSimulationResponse,
  track: 'bullwhip' | 'linear' = 'bullwhip',
  customLabel?: string
): PinnedScenario {
  const basis: MarginBasis = sim.margin_basis || 'ttm';
  const baseTitle = sim.scenario_label
    ? PRESET_LABEL_ZH[sim.scenario_label] || sim.scenario_label
    : sim.demand_triggers.length === 1
    ? `${formatNodeNames(sim.demand_triggers[0]).zhName} 砍單 -${sim.demand_triggers[0].contraction_pct}%`
    : `${sim.demand_triggers.length} 買方需求砍單`;
  const trackLabel = track === 'linear' ? '純線性' : `長鞭(λ=${sim.bullwhip_lambda})`;
  const defaultLabel = `${baseTitle} [${trackLabel}] · ${sim.duration_days}d · ${basisTag(basis)}`;

  const isLinear = track === 'linear';
  return {
    id: `demand:${track}:${sim.scenario_label || 'custom'}:${sim.duration_days}:${sim.max_depth}:${basis}:${sim.bullwhip_lambda}:${sim.capex_accelerator}`,
    label: customLabel || defaultLabel,
    mode: 'DEMAND_PULL',
    demand_track: track,
    duration_days: sim.duration_days,
    margin_basis: basis,
    max_depth: sim.max_depth,
    affected_count: sim.affected_count,
    total_value_added_loss_bil: Number(
      isLinear ? sim.total_linear_va_loss_bil : sim.total_bullwhip_va_loss_bil
    ),
    total_operating_profit_loss_bil: Number(
      isLinear ? sim.total_linear_op_loss_bil : sim.total_bullwhip_op_loss_bil
    ),
    total_revenue_at_risk_bil: Number(
      isLinear ? sim.total_linear_revenue_loss_bil : sim.total_bullwhip_revenue_loss_bil
    ),
    simulation_id: sim.simulation_id,
    captured_at: new Date().toISOString(),
    nodes: sim.affected_nodes.map((n) => {
      const fn = formatNodeNames(n);
      return {
        node_id: n.node_id,
        name_zh: fn.zhName,
        name_en: n.name_en,
        short_en: fn.enShort,
        layer_id: n.layer_id,
        severity_pct: Number(isLinear ? n.linear_order_drop_pct : n.bullwhip_order_drop_pct),
        value_added_loss_bil: Number(isLinear ? n.linear_va_loss_bil : n.bullwhip_va_loss_bil),
        operating_profit_loss_bil: Number(isLinear ? n.linear_op_loss_bil : n.bullwhip_op_loss_bil),
        revenue_at_risk_bil: Number(
          isLinear ? n.linear_revenue_loss_bil : n.bullwhip_revenue_loss_bil
        ),
        is_trigger: Boolean(n.is_trigger),
        depth: Number(n.depth ?? 0),
        entity_scope: n.entity_scope,
      };
    }),
    rawDemand: sim,
  };
}

export function pinFromHistoryDetail(
  detail: SimulationHistoryDetail,
  demandTrack: 'bullwhip' | 'linear' = 'bullwhip',
  nodeLookup?: Map<string, Pick<AtlasNode, 'id' | 'name_zh' | 'name_en' | 'layer_id' | 'metadata'>>
): PinnedScenario | null {
  const bd = detail.result_breakdown;
  const fullSim = bd?.simulation_result;
  const reqParams = (bd?.request_params || {}) as Record<string, unknown>;
  const reqMaxDepth =
    typeof reqParams.max_depth === 'number' ? reqParams.max_depth : detail.propagation_depth || 5;

  if (fullSim) {
    if (detail.scenario_type === 'DEMAND_PULL') {
      const pinned = pinFromDemandSimulation(
        fullSim as DemandShockSimulationResponse,
        demandTrack
      );
      return {
        ...pinned,
        simulation_id: detail.simulation_id,
        label: `#${detail.simulation_id} ${pinned.label}`,
      };
    }
    if (detail.scenario_type === 'MULTI_SUPPLY' || detail.scenario_type === 'EDGE_BLOCK') {
      const pinned = pinFromMultiSimulation(fullSim as MultiShockSimulationResponse);
      return {
        ...pinned,
        simulation_id: detail.simulation_id,
        label: `#${detail.simulation_id} ${pinned.label}`,
      };
    }
    const pinned = pinFromSingleSimulation(fullSim as ShockSimulationResponse, reqMaxDepth);
    return {
      ...pinned,
      simulation_id: detail.simulation_id,
      label: `#${detail.simulation_id} ${pinned.label}`,
    };
  }

  // Fallback for legacy schema_version=1 rows without full simulation_result
  const rawNodes = Array.isArray(bd?.nodes) ? bd.nodes : [];
  const isDemand = detail.scenario_type === 'DEMAND_PULL';
  const nodes: PinnedScenarioNodeMetric[] = rawNodes.map((item) => {
    const nid = String(item.node_id || '');
    const ref = nodeLookup?.get(nid);
    const refNames = ref ? formatNodeNames(ref) : null;
    return {
      node_id: nid,
      name_zh: String(item.name_zh || refNames?.zhName || nid),
      short_en: String(item.short_en || refNames?.enShort || ''),
      layer_id: Number(item.layer_id ?? ref?.layer_id ?? 0),
      severity_pct: Number(
        isDemand
          ? demandTrack === 'linear'
            ? item.linear_order_drop_pct ?? 0
            : item.bullwhip_order_drop_pct ?? 0
          : item.severity_pct ?? 0
      ),
      value_added_loss_bil: Number(
        isDemand
          ? demandTrack === 'linear'
            ? item.linear_va_loss_bil ?? 0
            : item.bullwhip_va_loss_bil ?? 0
          : item.value_added_loss_bil ?? 0
      ),
      operating_profit_loss_bil: Number(
        isDemand
          ? demandTrack === 'linear'
            ? item.linear_op_loss_bil ?? 0
            : item.bullwhip_op_loss_bil ?? 0
          : item.operating_profit_loss_bil ?? 0
      ),
      revenue_at_risk_bil: Number(
        isDemand
          ? demandTrack === 'linear'
            ? item.linear_revenue_loss_bil ?? 0
            : item.bullwhip_revenue_loss_bil ?? 0
          : item.revenue_at_risk_bil ?? 0
      ),
      is_trigger: Boolean(item.is_trigger),
      depth: Number(item.depth ?? 0),
    };
  });

  const labelBase = formatHistoryTitle({
    scenario_type: detail.scenario_type,
    scenario_label: detail.scenario_label,
    trigger_name_zh: detail.trigger_name_zh,
    trigger_short_en: detail.trigger_short_en,
    shock_trigger_node: detail.shock_trigger_node,
    trigger_count: null,
    blocked_edge_count: null,
  });
  const isLegacyLinearDemand = isDemand && demandTrack === 'linear';
  const totalVa = isLegacyLinearDemand
    ? round3(nodes.reduce((acc, n) => acc + n.value_added_loss_bil, 0))
    : detail.total_value_added_loss_bil;
  const totalOp = isLegacyLinearDemand
    ? round3(nodes.reduce((acc, n) => acc + n.operating_profit_loss_bil, 0))
    : detail.total_operating_profit_loss_bil;
  const trackSuffix = isDemand ? (demandTrack === 'linear' ? ' [純線性]' : ' [長鞭]') : '';

  return {
    id: `history:${detail.simulation_id}:${demandTrack}`,
    label: `#${detail.simulation_id} ${labelBase}${trackSuffix} · ${detail.duration_days}d · ${basisTag(detail.margin_basis)}`,
    mode: detail.scenario_type,
    demand_track: isDemand ? demandTrack : undefined,
    duration_days: detail.duration_days,
    margin_basis: detail.margin_basis,
    max_depth: reqMaxDepth,
    affected_count: nodes.length,
    total_value_added_loss_bil: totalVa,
    total_operating_profit_loss_bil: totalOp,
    total_revenue_at_risk_bil: round3(nodes.reduce((acc, n) => acc + n.revenue_at_risk_bil, 0)),
    simulation_id: detail.simulation_id,
    captured_at: detail.executed_at,
    nodes,
  };
}

/**
 * 計算兩個已釘選計量模擬情境 (A vs. B) 之總體 KPI 差異與全節點聯集對照表 (B - A)。
 * 嚴格按 |Δ VAaR| 降冪、次按 |Δ 受損 pp| 降冪排序，決定性零隨機。
 */
export function computeScenarioDiff(
  scenarioA: PinnedScenario,
  scenarioB: PinnedScenario
): ScenarioDiffResult {
  const mapA = new Map<string, PinnedScenarioNodeMetric>();
  const mapB = new Map<string, PinnedScenarioNodeMetric>();

  for (const n of scenarioA.nodes) mapA.set(n.node_id, n);
  for (const n of scenarioB.nodes) mapB.set(n.node_id, n);

  const unionIds = new Set<string>([...mapA.keys(), ...mapB.keys()]);
  const rows: ScenarioDiffNodeRow[] = [];

  let shared = 0;
  let onlyA = 0;
  let onlyB = 0;

  for (const nid of unionIds) {
    const a = mapA.get(nid);
    const b = mapB.get(nid);
    const ref = b || a!;

    let presence: 'BOTH' | 'ONLY_A' | 'ONLY_B';
    if (a && b) {
      presence = 'BOTH';
      shared += 1;
    } else if (a) {
      presence = 'ONLY_A';
      onlyA += 1;
    } else {
      presence = 'ONLY_B';
      onlyB += 1;
    }

    const sevA = a ? a.severity_pct : 0;
    const sevB = b ? b.severity_pct : 0;
    const vaA = a ? a.value_added_loss_bil : 0;
    const vaB = b ? b.value_added_loss_bil : 0;
    const opA = a ? a.operating_profit_loss_bil : 0;
    const opB = b ? b.operating_profit_loss_bil : 0;
    const revA = a ? a.revenue_at_risk_bil : 0;
    const revB = b ? b.revenue_at_risk_bil : 0;

    rows.push({
      node_id: nid,
      name_zh: ref.name_zh,
      short_en: ref.short_en || '',
      layer_id: ref.layer_id,
      entity_scope: ref.entity_scope,
      presence,
      severity_a_pct: round2(sevA),
      severity_b_pct: round2(sevB),
      delta_severity_pp: round2(sevB - sevA),
      va_loss_a_bil: round3(vaA),
      va_loss_b_bil: round3(vaB),
      delta_va_loss_bil: round3(vaB - vaA),
      op_loss_a_bil: round3(opA),
      op_loss_b_bil: round3(opB),
      delta_op_loss_bil: round3(opB - opA),
      rev_risk_a_bil: round3(revA),
      rev_risk_b_bil: round3(revB),
      delta_rev_risk_bil: round3(revB - revA),
    });
  }

  rows.sort(
    (x, y) =>
      Math.abs(y.delta_va_loss_bil) - Math.abs(x.delta_va_loss_bil) ||
      Math.abs(y.delta_severity_pp) - Math.abs(x.delta_severity_pp) ||
      x.node_id.localeCompare(y.node_id)
  );

  const deltaVa = round3(
    scenarioB.total_value_added_loss_bil - scenarioA.total_value_added_loss_bil
  );
  const deltaOp = round3(
    scenarioB.total_operating_profit_loss_bil - scenarioA.total_operating_profit_loss_bil
  );
  const deltaRev = round3(
    scenarioB.total_revenue_at_risk_bil - scenarioA.total_revenue_at_risk_bil
  );

  return {
    scenarioA,
    scenarioB,
    delta_va_loss_bil: deltaVa,
    delta_va_loss_pct: pctDelta(
      scenarioA.total_value_added_loss_bil,
      scenarioB.total_value_added_loss_bil
    ),
    delta_op_loss_bil: deltaOp,
    delta_op_loss_pct: pctDelta(
      scenarioA.total_operating_profit_loss_bil,
      scenarioB.total_operating_profit_loss_bil
    ),
    delta_rev_risk_bil: deltaRev,
    delta_rev_risk_pct: pctDelta(
      scenarioA.total_revenue_at_risk_bil,
      scenarioB.total_revenue_at_risk_bil
    ),
    delta_affected_count: scenarioB.affected_count - scenarioA.affected_count,
    shared_nodes_count: shared,
    only_in_a_count: onlyA,
    only_in_b_count: onlyB,
    total_union_nodes: rows.length,
    rows,
  };
}
