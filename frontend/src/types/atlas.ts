export type LayerCode = 'L1' | 'L2' | 'L3' | 'L4' | 'L5' | 'L6' | 'L7' | 'L8';

export type ViewMode = 'EXPLORE' | 'BEGINNER_TOUR' | 'CAREER_NAVIGATOR' | 'INVESTOR';

export type InvestorFilter = 'ALL' | 'HIGH_MARGIN' | 'CUSTOMER_CONCENTRATION' | 'GEOPOLITICAL_RISK';

export type MoatTier = 'WIDE_MOAT' | 'NARROW_MOAT' | 'NO_MOAT';
export type GeopoliticalStatus = 'CLEAN' | 'EXPORT_CONTROLLED' | 'ENTITY_LIST' | 'CHIPS_ACT_BENEFICIARY';
export type CapexCyclicality = 'HIGH' | 'MEDIUM' | 'LOW';
export type EntityScope = 'CONSOLIDATED' | 'BUSINESS_UNIT' | 'INTERNAL_DIVISION';

export interface HighConcentrationCustomer {
  customerName: string;
  exposurePct: number;
  riskNote: string;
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
  rd_intensity_pct: number;
  inventory_days?: number | null;
  capex_intensity_pct?: number | null;
  moat_tier: MoatTier;
  moat_type: string;
  geopolitical_status: GeopoliticalStatus;
  geopolitical_note?: string | null;
  capex_cyclicality: CapexCyclicality;
  high_concentration_customer?: HighConcentrationCustomer | null;
  entity_scope: EntityScope;
  segment_revenue_ratio: number;
  is_idm?: boolean;
  data_source: string;
  fiscal_period?: string | null;
  fetched_at?: string | null;
  source_note?: string | null;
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
  dependency_weight: number; // 0.0 ~ 1.0 (技術依賴矩陣係數 a_ij)
  lead_time_days: number;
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
  value_added_loss_bil?: number;
  operating_profit_loss_bil?: number;
  est_value_loss_bil?: number;
  metadata?: Record<string, any>;
}

export interface ShockSimulationResponse {
  trigger_node: Record<string, any>;
  shock_magnitude_pct: number;
  duration_days: number;
  spectral_radius?: number;
  is_ghosh_convergent?: boolean;
  ghosh_linear_multiplier?: number | null;
  affected_count: number;
  total_value_added_loss_bil: number;
  total_operating_profit_loss_bil: number;
  total_estimated_value_loss_bil: number;
  max_propagation_depth: number;
  layer_summary: Array<{
    layer_id: number;
    count: number;
    avg_severity_pct: number;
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
  downstream_affected_count: number;
  systemic_value_added_loss_bil: number;
  systemic_operating_profit_loss_bil: number;
  systemic_value_loss_bil?: number;
  ghosh_linear_multiplier?: number | null;
  max_depth: number;
}
