export type LayerCode = 'L1' | 'L2' | 'L3' | 'L4' | 'L5' | 'L6' | 'L7' | 'L8';

export type ViewMode = 'EXPLORE' | 'BEGINNER_TOUR' | 'CAREER_NAVIGATOR' | 'INVESTOR';

export type InvestorFilter =
  | 'ALL'
  | 'HIGH_MARGIN'
  | 'CUSTOMER_CONCENTRATION'
  | 'ENTITY_LIST'
  | 'EXPORT_CONTROLLED'
  | 'CHIPS_ACT_BENEFICIARY';

export type LayoutOrder = 'INDUSTRY' | 'TOPOLOGY';

export type MoatTier = 'WIDE_MOAT' | 'NARROW_MOAT' | 'NO_MOAT';
export type GeopoliticalStatus = 'CLEAN' | 'EXPORT_CONTROLLED' | 'ENTITY_LIST' | 'CHIPS_ACT_BENEFICIARY';
export type CapexCyclicality = 'HIGH' | 'MEDIUM' | 'LOW';
export type EntityScope = 'CONSOLIDATED' | 'BUSINESS_UNIT' | 'INTERNAL_DIVISION';
export type ValuationScope = 'STANDALONE_EQUITY' | 'PARENT_EQUITY' | 'PRIVATE_NO_QUOTE';
export type FlowChannel =
  | 'CONSUMABLE_OPEX'
  | 'COMPONENT_BOM'
  | 'CAPEX_EQUIPMENT'
  | 'RND_IP_LICENSE'
  | 'CAPEX_INFRA';
export type MarginBasis = 'ttm' | 'through_the_cycle';

export interface HighConcentrationCustomer {
  customerName: string;
  exposurePct: number;
  riskNote: string;
}

export interface FinancialHistoryRow {
  fiscal_year: number;
  fiscal_period_end?: string | null;
  annual_revenue_usd_bil?: number | null;
  gross_margin_pct?: number | null;
  operating_margin_pct?: number | null;
  rd_intensity_pct?: number | null;
  capex_intensity_pct?: number | null;
  da_intensity_pct?: number | null;
  inventory_days?: number | null;
  data_source?: string;
}

export interface FinancialProfile {
  company_id?: number;
  ticker: string;
  exchange?: string | null;
  headquarters_country?: string | null;
  market_cap_usd_bil?: number | null;
  annual_revenue_usd_bil?: number | null;
  gross_margin_pct: number;
  operating_margin_pct: number;
  segment_gross_margin_pct?: number | null;
  segment_operating_margin_pct?: number | null;
  effective_gross_margin_pct?: number | null;
  effective_operating_margin_pct?: number | null;
  through_the_cycle_gm_pct?: number | null;
  through_the_cycle_om_pct?: number | null;
  rd_intensity_pct: number;
  inventory_days?: number | null;
  capex_intensity_pct?: number | null;
  da_intensity_pct?: number | null;
  moat_tier: MoatTier;
  moat_type: string;
  geopolitical_status: GeopoliticalStatus;
  geopolitical_note?: string | null;
  capex_cyclicality: CapexCyclicality;
  high_concentration_customer?: HighConcentrationCustomer | null;
  entity_scope: EntityScope;
  segment_revenue_ratio: number;
  is_idm?: boolean;
  share_price_local?: number | null;
  price_currency?: string | null;
  week_52_high?: number | null;
  week_52_low?: number | null;
  price_52w_position_pct?: number | null;
  trailing_pe?: number | null;
  forward_pe?: number | null;
  ev_to_ebitda?: number | null;
  ev_to_sales?: number | null;
  beta?: number | null;
  valuation_scope?: ValuationScope;
  cyclical_peak_trap?: boolean;
  data_source: string;
  ttm_basis?: string | null;
  fiscal_period?: string | null;
  fetched_at?: string | null;
  source_note?: string | null;
  history?: FinancialHistoryRow[];
}

export type HHITier =
  | 'MONOPOLY_RISK'
  | 'HIGHLY_CONCENTRATED'
  | 'MODERATELY_CONCENTRATED'
  | 'COMPETITIVE';

export interface Subsector {
  subsector_id: number;
  layer_id: number;
  layer_code?: LayerCode;
  layer_name_zh?: string;
  code: string;
  name_zh: string;
  name_en: string;
  hhi_index: number;
  hhi_tier?: HHITier;
  avg_margin_pct: number;
  description?: string;
  chokepoints?: string[];
  node_count?: number;
}

export interface Layer {
  layer_id: number;
  code: LayerCode;
  name_zh: string;
  name_en: string;
  description: string;
  bottleneck_risk_level: number; // 1 ~ 5
  node_count?: number;
  subsectors?: Subsector[];
}

export type NodeType = 'COMPANY' | 'PRODUCT' | 'MATERIAL' | 'EQUIPMENT' | 'IP';

export interface AtlasNode {
  id: string;
  node_type: NodeType;
  name_zh: string;
  name_en: string;
  layer_id: number;
  subsector_id?: number;
  subsector?: Subsector | null;
  company_id?: number | null;
  elasticity_score: number; // 0 (不可替代) ~ 1 (高度可替代)
  global_market_share_pct: number;
  metadata?: Record<string, any>;
  financial_profile?: FinancialProfile | null;
}

export type RelationType = 'SUPPLIES_TO' | 'DEPENDS_ON' | 'LICENSES_TO' | 'CO_DEVELOPS' | 'SUBSTITUTES';

export interface AtlasEdge {
  id: string;
  source: string;
  target: string;
  relation_type: RelationType;
  flow_channel?: FlowChannel;
  dependency_weight: number; // 0.0 ~ 1.0 (技術依賴矩陣係數 a_ij)
  lead_time_days: number;
  supplier_revenue_share_pct?: number;
  revenue_exposure_pct: number;
  is_single_source: boolean;
  qualitative_notes?: string;
}

export interface AffectedNode {
  node_id: string;
  name_zh: string;
  name_en?: string;
  short_en?: string;
  layer_id: number;
  severity_pct: number;
  depth: number;
  cumulative_lead_time_days: number;
  cumulative_lag_days?: number;
  is_trigger: boolean;
  path: string[];
  entity_scope?: EntityScope;
  segment_revenue_ratio?: number;
  annual_revenue_usd_bil?: number;
  effective_segment_revenue_bil?: number;
  gross_margin_pct?: number;
  operating_margin_pct?: number;
  inventory_days?: number;
  market_cap_bil?: number;
  revenue_at_risk_bil?: number;
  value_added_loss_bil?: number;
  operating_profit_loss_bil?: number;
  est_value_loss_bil?: number;
  metadata?: Record<string, any>;
}

export interface TriggerNodeSummary {
  node_id: string;
  node_type?: NodeType;
  name_zh: string;
  name_en: string;
  short_en?: string;
  layer_id: number;
  subsector_id?: number | null;
  ticker?: string | null;
  headquarters_country?: string | null;
  entity_scope?: EntityScope;
  segment_revenue_ratio?: number;
  elasticity_score?: number | null;
  global_market_share_pct?: number | null;
  annual_revenue_usd_bil?: number | null;
  market_cap_usd_bil?: number | null;
  gross_margin_pct?: number;
  operating_margin_pct?: number;
  inventory_days?: number | null;
  is_idm?: boolean;
  metadata?: Record<string, any>;
}

export interface ShockSimulationResponse {
  simulation_id?: number;
  trigger_node: TriggerNodeSummary;
  shock_magnitude_pct: number;
  duration_days: number;
  margin_basis?: MarginBasis;
  spectral_radius?: number;
  matrix_l1_norm?: number;
  matrix_linf_norm?: number;
  is_ghosh_convergent?: boolean;
  ghosh_linear_multiplier?: number | null;
  ghosh_normalized_multiplier?: number;
  affected_count: number;
  total_revenue_at_risk_bil?: number;
  own_revenue_at_risk_bil?: number;
  spillover_revenue_at_risk_bil?: number;
  total_value_added_loss_bil: number;
  own_value_added_loss_bil?: number;
  spillover_value_added_loss_bil?: number;
  spillover_multiplier?: number | null;
  total_operating_profit_loss_bil: number;
  own_operating_profit_loss_bil?: number;
  spillover_operating_profit_loss_bil?: number;
  total_estimated_value_loss_bil: number;
  max_propagation_depth: number;
  active_propagation_edge_ids?: number[];
  bottleneck_edge_ids?: number[];
  layer_summary: Array<{
    layer_id: number;
    count: number;
    avg_severity_pct: number;
    revenue_at_risk_bil?: number;
    value_added_loss_bil?: number;
  }>;
  affected_nodes: AffectedNode[];
}

export interface SystemicRiskEntry {
  node_id: string;
  name_zh: string;
  name_en: string;
  short_en: string;
  layer_id: number;
  entity_scope: EntityScope;
  duration_days: number;
  margin_basis?: MarginBasis;
  downstream_affected_count: number;
  own_value_added_loss_bil?: number;
  spillover_value_added_loss_bil?: number;
  spillover_multiplier?: number | null;
  systemic_value_added_loss_bil: number;
  systemic_operating_profit_loss_bil: number;
  systemic_revenue_at_risk_bil?: number;
  systemic_value_loss_bil?: number;
  ghosh_linear_multiplier?: number | null;
  ghosh_normalized_multiplier?: number;
  matrix_l1_norm?: number;
  matrix_linf_norm?: number;
  max_depth: number;
}

// ============================================================================
// Phase 3A: Geopolitical Restrictions, Multi-Origin / Edge-Blocking & Demand Pull
// ============================================================================

export type CorrelationMode = 'common_factor' | 'independent';
export type SimulationMode = 'SINGLE_SUPPLY' | 'MULTI_SUPPLY' | 'EDGE_BLOCK' | 'DEMAND_PULL';

export interface GeopoliticalRestriction {
  restriction_id: number;
  regulating_country: string;
  target_country: string;
  node_id: string;
  rule_name: string;
  threshold_description?: string | null;
  effective_date: string;
  node_name_zh?: string | null;
  node_name_en?: string | null;
  node_short_en?: string | null;
  node_layer_id?: number | null;
}

export interface ShockTriggerInput {
  node_id: string;
  shock_magnitude_pct: number;
}

export interface BlockedEdgeInput {
  source_node_id: string;
  target_node_id: string;
  block_pct: number;
}

export interface BlockedEdgeSummary {
  edge_id?: number | null;
  source_node_id: string;
  source_name_zh: string;
  source_short_en?: string;
  source_country?: string | null;
  target_node_id: string;
  target_name_zh: string;
  target_short_en?: string;
  target_country?: string | null;
  flow_channel: FlowChannel;
  block_pct: number;
  supplier_revenue_share_pct: number;
}

export interface ExporterLossTarget {
  edge_id?: number | null;
  target_node_id: string;
  target_name_zh: string;
  target_short_en?: string;
  block_pct: number;
  supplier_revenue_share_pct: number;
}

export interface ExporterLoss {
  node_id: string;
  name_zh: string;
  name_en: string;
  short_en?: string;
  layer_id: number;
  headquarters_country?: string | null;
  entity_scope: EntityScope;
  segment_revenue_ratio: number;
  blocked_targets: ExporterLossTarget[];
  total_blocked_share_pct: number;
  revenue_foregone_bil: number;
  value_added_foregone_bil: number;
  operating_profit_foregone_bil: number;
}

export interface MultiTriggerSummary extends TriggerNodeSummary {
  shock_magnitude_pct: number;
}

export interface MultiAffectedNode extends AffectedNode {
  headquarters_country?: string | null;
  is_blocked_buyer?: boolean;
}

export interface MultiShockSimulationResponse {
  simulation_id?: number;
  scenario_type: 'MULTI_SUPPLY' | 'EDGE_BLOCK';
  scenario_label?: string | null;
  correlation_mode: CorrelationMode;
  duration_days: number;
  margin_basis: MarginBasis;
  max_depth: number;
  triggers: MultiTriggerSummary[];
  blocked_edges: BlockedEdgeSummary[];
  blocked_edge_ids: number[];
  active_propagation_edge_ids: number[];
  bottleneck_edge_ids?: number[];
  applied_restrictions: GeopoliticalRestriction[];
  affected_count: number;
  total_revenue_at_risk_bil: number;
  own_revenue_at_risk_bil: number;
  spillover_revenue_at_risk_bil: number;
  total_value_added_loss_bil: number;
  own_value_added_loss_bil: number;
  spillover_value_added_loss_bil: number;
  spillover_multiplier?: number | null;
  total_operating_profit_loss_bil: number;
  own_operating_profit_loss_bil: number;
  spillover_operating_profit_loss_bil: number;
  exporter_losses: ExporterLoss[];
  total_exporter_revenue_foregone_bil: number;
  total_exporter_va_foregone_bil: number;
  total_exporter_op_foregone_bil: number;
  max_propagation_depth: number;
  layer_summary: Array<{
    layer_id: number;
    count: number;
    avg_severity_pct: number;
    revenue_at_risk_bil: number;
    value_added_loss_bil: number;
  }>;
  affected_nodes: MultiAffectedNode[];
}

export interface DemandTriggerInput {
  node_id: string;
  contraction_pct: number;
}

export interface DemandTriggerSummary extends TriggerNodeSummary {
  contraction_pct: number;
}

export interface DemandAffectedNode {
  node_id: string;
  name_zh: string;
  name_en: string;
  short_en?: string;
  layer_id: number;
  headquarters_country?: string | null;
  is_trigger: boolean;
  depth: number;
  path: string[];
  entity_scope: EntityScope;
  segment_revenue_ratio: number;
  inventory_days: number;
  gross_margin_pct: number;
  operating_margin_pct: number;
  linear_order_drop_pct: number;
  bullwhip_order_drop_pct: number;
  amplification_ratio: number;
  linear_revenue_loss_bil: number;
  bullwhip_revenue_loss_bil: number;
  linear_va_loss_bil: number;
  bullwhip_va_loss_bil: number;
  linear_op_loss_bil: number;
  bullwhip_op_loss_bil: number;
  reallocation_note: string;
  metadata?: Record<string, any>;
}

export interface DemandLayerSummary {
  layer_id: number;
  count: number;
  avg_linear_drop_pct: number;
  avg_bullwhip_drop_pct: number;
  linear_revenue_loss_bil: number;
  bullwhip_revenue_loss_bil: number;
  linear_va_loss_bil: number;
  bullwhip_va_loss_bil: number;
  linear_op_loss_bil: number;
  bullwhip_op_loss_bil: number;
}

export interface DemandShockSimulationResponse {
  simulation_id?: number;
  scenario_type: 'DEMAND_PULL';
  scenario_label?: string | null;
  duration_days: number;
  margin_basis: MarginBasis;
  max_depth: number;
  bullwhip_lambda: number;
  capex_accelerator: number;
  max_trigger_contraction_pct: number;
  demand_triggers: DemandTriggerSummary[];
  affected_count: number;
  upstream_affected_count: number;
  total_linear_revenue_loss_bil: number;
  total_bullwhip_revenue_loss_bil: number;
  total_linear_va_loss_bil: number;
  total_bullwhip_va_loss_bil: number;
  total_linear_op_loss_bil: number;
  total_bullwhip_op_loss_bil: number;
  avg_bullwhip_amplification: number;
  va_bullwhip_amplification?: number;
  max_propagation_depth: number;
  active_demand_edge_ids: number[];
  externality_disclaimer: string;
  layer_summary: DemandLayerSummary[];
  affected_nodes: DemandAffectedNode[];
}

export interface GeopoliticalPreset {
  preset_id: string;
  category: 'geopolitical';
  mode: 'multi_shock' | 'edge_blocking';
  title_zh: string;
  title_en: string;
  description: string;
  correlation_mode: CorrelationMode;
  duration_days: number;
  max_depth: number;
  margin_basis: MarginBasis;
  triggers: ShockTriggerInput[];
  blocked_edges: BlockedEdgeInput[];
}

export interface DemandPreset {
  preset_id: string;
  category: 'demand';
  mode: 'demand_shock';
  title_zh: string;
  title_en: string;
  description: string;
  duration_days: number;
  max_depth: number;
  margin_basis: MarginBasis;
  bullwhip_lambda: number;
  capex_accelerator: number;
  demand_triggers: DemandTriggerInput[];
}

export interface SimulationPresetsPayload {
  geopolitical: GeopoliticalPreset[];
  demand: DemandPreset[];
  all: Array<GeopoliticalPreset | DemandPreset>;
}

/**
 * 畫布與 DetailPanel 共用之統一衝擊覆蓋層結構（涵蓋正向供給、雙邊切邊出口商受損與反向需求長鞭並列）
 */
export interface CanvasShockOverlay {
  node_id: string;
  mode: SimulationMode;
  is_trigger: boolean;
  is_blocked_buyer?: boolean;
  is_exporter_affected?: boolean;
  depth: number;
  severity_pct: number;
  cumulative_lead_time_days?: number;
  cumulative_lag_days?: number;
  entity_scope?: EntityScope;
  revenue_at_risk_bil?: number;
  value_added_loss_bil?: number;
  operating_profit_loss_bil?: number;
  // Exporter foregone sales (Edge Blocking)
  exporter_revenue_foregone_bil?: number;
  exporter_va_foregone_bil?: number;
  exporter_op_foregone_bil?: number;
  exporter_blocked_share_pct?: number;
  exporter_blocked_targets_count?: number;
  // Backward Demand Pull (Side-by-Side Linear vs Bullwhip)
  linear_order_drop_pct?: number;
  bullwhip_order_drop_pct?: number;
  amplification_ratio?: number;
  linear_va_loss_bil?: number;
  bullwhip_va_loss_bil?: number;
  linear_op_loss_bil?: number;
  bullwhip_op_loss_bil?: number;
  linear_revenue_loss_bil?: number;
  bullwhip_revenue_loss_bil?: number;
  reallocation_note?: string;
}

// ============================================================================
// Phase 3B Module 3: Portfolio Indirect Single-Source Exposure X-Ray
// ============================================================================

export interface PortfolioHoldingInput {
  node_id: string;
  weight_pct: number;
}

export interface PortfolioPresetHolding extends PortfolioHoldingInput {
  name_zh: string;
  name_en: string;
  short_en?: string;
  layer_id: number;
  ticker?: string | null;
  headquarters_country: string;
}

export interface PortfolioPreset {
  preset_id: string;
  title_zh: string;
  title_en: string;
  description: string;
  holdings: PortfolioPresetHolding[];
}

export interface PortfolioHoldingNormalized {
  node_id: string;
  name_zh: string;
  name_en: string;
  short_en?: string;
  layer_id: number;
  ticker?: string | null;
  headquarters_country: string;
  input_weight_pct: number;
  normalized_weight_pct: number;
  weight_fraction: number;
}

export interface PortfolioHoldingImpact {
  holding_id: string;
  name_zh: string;
  name_en: string;
  short_en?: string;
  layer_id: number;
  weight_pct: number;
  severity_pct: number;
  weighted_contribution_pct: number;
  depth: number;
  bottleneck_path: string[];
  is_direct_holding: boolean;
  value_added_loss_bil: number;
  operating_profit_loss_bil: number;
}

export interface PortfolioChokepointEntry {
  node_id: string;
  name_zh: string;
  name_en: string;
  short_en?: string;
  layer_id: number;
  entity_scope?: EntityScope;
  ticker?: string | null;
  headquarters_country: string;
  elasticity_score?: number | null;
  global_market_share_pct?: number | null;
  is_direct_holding: boolean;
  direct_holding_weight_pct: number;
  is_single_source_chokepoint: boolean;
  portfolio_weighted_severity_pct: number;
  indirect_weighted_severity_pct: number;
  affected_holdings_count: number;
  indirect_affected_holdings_count: number;
  portfolio_weighted_va_loss_bil: number;
  portfolio_weighted_op_loss_bil: number;
  systemic_spillover_va_loss_bil: number;
  holding_impacts: PortfolioHoldingImpact[];
}

export interface SurfaceCountryExposure {
  country: string;
  weight_pct: number;
  holding_count: number;
}

export interface LookThroughCountryExposure {
  country: string;
  country_node_count: number;
  surface_weight_pct: number;
  portfolio_weighted_severity_pct: number;
  direct_weighted_severity_pct: number;
  indirect_weighted_severity_pct: number;
  affected_holdings_count: number;
  indirect_affected_holdings_count: number;
  relative_risk_share_pct: number;
}

export interface PortfolioXRayResponse {
  parameters: {
    shock_magnitude_pct: number;
    duration_days: number;
    max_depth: number;
    margin_basis: MarginBasis;
    raw_weight_sum_pct: number;
    was_weight_normalized: boolean;
  };
  holdings: PortfolioHoldingNormalized[];
  summary: {
    holdings_count: number;
    portfolio_hhi: number;
    portfolio_hhi_tier: HHITier;
    hidden_chokepoints_count: number;
    single_source_hidden_count: number;
    top_hidden_chokepoint?: string | null;
    top_hidden_chokepoint_name_zh?: string | null;
    top_hidden_indirect_severity_pct: number;
    surface_countries_count: number;
    lookthrough_exposed_countries_count: number;
  };
  portfolio_hhi: number;
  portfolio_hhi_tier: HHITier;
  surface_country_exposure: SurfaceCountryExposure[];
  lookthrough_country_exposure: LookThroughCountryExposure[];
  hidden_chokepoints: PortfolioChokepointEntry[];
  top_all_risks: PortfolioChokepointEntry[];
}

// ============================================================================
// Phase 3B Module 4: Simulation History & Scenario A/B Comparison
// ============================================================================

export interface SimulationHistorySummary {
  simulation_id: number;
  scenario_type: SimulationMode;
  margin_basis: MarginBasis;
  scenario_label?: string | null;
  shock_trigger_node?: string | null;
  trigger_name_zh?: string | null;
  trigger_name_en?: string | null;
  trigger_short_en?: string;
  trigger_layer_id?: number | null;
  shock_magnitude_pct: number;
  duration_days: number;
  propagation_depth: number;
  affected_count: number;
  total_value_added_loss_bil: number;
  total_operating_profit_loss_bil: number;
  total_revenue_at_risk_bil: number;
  total_linear_va_loss_bil?: number | null;
  total_bullwhip_va_loss_bil?: number | null;
  total_exporter_revenue_foregone_bil?: number | null;
  trigger_count?: number | null;
  blocked_edge_count?: number | null;
  correlation_mode?: CorrelationMode | null;
  has_replay_payload: boolean;
  request_params?: Record<string, unknown>;
  executed_at: string;
}

export interface SimulationHistoryBreakdown {
  schema_version?: number;
  scenario_type?: SimulationMode;
  margin_basis?: MarginBasis;
  scenario_label?: string | null;
  request_params?: Record<string, unknown>;
  totals?: Record<string, unknown>;
  affected_count?: number;
  nodes?: Array<Record<string, unknown>>;
  simulation_result?:
    | ShockSimulationResponse
    | MultiShockSimulationResponse
    | DemandShockSimulationResponse
    | null;
}

export interface SimulationHistoryDetail {
  simulation_id: number;
  scenario_type: SimulationMode;
  margin_basis: MarginBasis;
  scenario_label?: string | null;
  shock_trigger_node?: string | null;
  trigger_name_zh?: string | null;
  trigger_name_en?: string | null;
  trigger_short_en?: string;
  trigger_layer_id?: number | null;
  shock_magnitude_pct: number;
  duration_days: number;
  propagation_depth: number;
  total_value_added_loss_bil: number;
  total_operating_profit_loss_bil: number;
  executed_at: string;
  result_breakdown: SimulationHistoryBreakdown;
}

// ============================================================================
// Phase 4: Market Valuation & Cycle Radar Workstation
// ============================================================================

export interface ValuationRadarItem {
  node_id: string;
  name_zh: string;
  name_en: string;
  short_en: string;
  ticker: string | null;
  exchange?: string | null;
  headquarters_country: string;
  layer_id: number;
  layer_code?: LayerCode | string | null;
  layer_name_zh?: string | null;
  layer_name_en?: string | null;
  subsector_id?: number | null;
  subsector_code?: string | null;
  subsector_name_zh?: string | null;
  subsector_name_en?: string | null;
  market_cap_usd_bil: number | null;
  annual_revenue_usd_bil: number | null;
  gross_margin_pct: number | null;
  operating_margin_pct: number | null;
  segment_gross_margin_pct?: number | null;
  segment_operating_margin_pct?: number | null;
  effective_gross_margin_pct?: number | null;
  effective_operating_margin_pct?: number | null;
  through_the_cycle_gm_pct: number | null;
  through_the_cycle_om_pct: number | null;
  rd_intensity_pct: number | null;
  moat_tier: MoatTier;
  geopolitical_status: GeopoliticalStatus;
  entity_scope: EntityScope;
  segment_revenue_ratio: number;
  valuation_scope: ValuationScope;
  cyclical_peak_trap: boolean;
  share_price_local: number | null;
  price_currency: string | null;
  week_52_high: number | null;
  week_52_low: number | null;
  price_52w_position_pct: number | null;
  trailing_pe: number | null;
  forward_pe: number | null;
  ev_to_ebitda: number | null;
  ev_to_sales: number | null;
  beta: number | null;
  spillover_value_added_loss_bil: number;
  data_source: string;
  fiscal_period?: string | null;
  fetched_at?: string | null;
}

export interface ValuationRadarSummary {
  total_count: number;
  listed_count: number;
  pure_play_count: number;
  parent_equity_count: number;
  private_no_quote_count: number;
  cyclical_trap_count: number;
  fetched_at_latest: string | null;
  as_of_date: string | null;
  filters: {
    pure_play_only: boolean;
    layer_id: number | null;
    subsector_code: string | null;
  };
}

export interface ValuationRadarResponse {
  status: string;
  data: ValuationRadarItem[];
  summary: ValuationRadarSummary;
}
