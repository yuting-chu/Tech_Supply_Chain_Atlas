import {
  DemandShockSimulationResponse,
  MultiShockSimulationResponse,
  PortfolioXRayResponse,
  ShockSimulationResponse,
  ValuationRadarItem,
} from '../types/atlas';
import { ScenarioDiffResult } from './scenarioDiff';

export type CsvCell = string | number | boolean | null | undefined;

const UTF8_BOM = '\uFEFF';
const FORMULA_INJECTION_RE = /^[=+\-@\t\r]/;

/**
 * RFC 4180 CSV 欄位轉義 + OWASP CSV Formula-Injection 中和防護：
 * - 純數值型別 (含負數如 -12.34) 直接輸出為乾淨數字，保留 Excel 數值運算能力；
 * - 文字型別若以 '=', '+', '-', '@', '\t', '\r' 開頭，強制前綴單引號 "'" 以防試算表公式注入。
 */
export function escapeCsvCell(value: CsvCell): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') {
    return Number.isFinite(value) ? String(value) : '';
  }
  if (typeof value === 'boolean') {
    return value ? 'TRUE' : 'FALSE';
  }
  let text = String(value);
  if (FORMULA_INJECTION_RE.test(text)) {
    text = `'${text}`;
  }
  if (/[",\r\n]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

export function buildCsvDocument(headers: string[], rows: CsvCell[][]): string {
  const lines = [
    headers.map((h) => escapeCsvCell(h)).join(','),
    ...rows.map((row) => row.map((cell) => escapeCsvCell(cell)).join(',')),
  ];
  return `${UTF8_BOM}${lines.join('\r\n')}\r\n`;
}

export function buildReportJson(
  reportType: string,
  parameters: Record<string, unknown>,
  data: unknown,
  exportedAt: string = new Date().toISOString()
): string {
  return JSON.stringify(
    {
      atlas_version: '2.0.0',
      report_type: reportType,
      exported_at: exportedAt,
      parameters,
      data,
    },
    null,
    2
  );
}

export function buildSingleShockCsv(sim: ShockSimulationResponse): string {
  const headers = [
    'node_id',
    'name_zh',
    'short_en',
    'layer_id',
    'role',
    'depth',
    'severity_pct',
    'cumulative_lead_time_days',
    'cumulative_lag_days',
    'entity_scope',
    'revenue_at_risk_bil',
    'value_added_loss_bil',
    'operating_profit_loss_bil',
    'bottleneck_path',
  ];

  const rows: CsvCell[][] = sim.affected_nodes.map((n) => [
    n.node_id,
    n.name_zh,
    n.short_en || '',
    n.layer_id,
    n.is_trigger ? 'TRIGGER' : 'DOWNSTREAM',
    n.depth,
    n.severity_pct,
    n.cumulative_lead_time_days,
    n.cumulative_lag_days ?? 0,
    n.entity_scope || 'CONSOLIDATED',
    n.revenue_at_risk_bil ?? 0,
    n.value_added_loss_bil ?? n.est_value_loss_bil ?? 0,
    n.operating_profit_loss_bil ?? 0,
    (n.path || []).join(' -> '),
  ]);

  return buildCsvDocument(headers, rows);
}

export function buildMultiShockCsv(sim: MultiShockSimulationResponse): string {
  const headers = [
    'record_type',
    'node_id',
    'name_zh',
    'short_en',
    'layer_id',
    'country',
    'depth',
    'severity_or_share_pct',
    'revenue_impact_bil',
    'va_impact_bil',
    'op_impact_bil',
    'entity_scope',
    'path_or_blocked_targets',
  ];

  const rows: CsvCell[][] = [];
  for (const n of sim.affected_nodes) {
    rows.push([
      n.is_trigger ? 'TRIGGER' : n.is_blocked_buyer ? 'BLOCKED_BUYER' : 'AFFECTED_BUYER',
      n.node_id,
      n.name_zh,
      n.short_en || '',
      n.layer_id,
      n.headquarters_country || '',
      n.depth,
      n.severity_pct,
      n.revenue_at_risk_bil ?? 0,
      n.value_added_loss_bil ?? n.est_value_loss_bil ?? 0,
      n.operating_profit_loss_bil ?? 0,
      n.entity_scope || 'CONSOLIDATED',
      (n.path || []).join(' -> '),
    ]);
  }
  for (const exp of sim.exporter_losses) {
    rows.push([
      'EXPORTER_FOREGONE',
      exp.node_id,
      exp.name_zh,
      exp.short_en || '',
      exp.layer_id,
      exp.headquarters_country || '',
      0,
      exp.total_blocked_share_pct,
      exp.revenue_foregone_bil,
      exp.value_added_foregone_bil,
      exp.operating_profit_foregone_bil,
      exp.entity_scope,
      exp.blocked_targets.map((t) => `${t.target_node_id} (${t.block_pct}%)`).join('; '),
    ]);
  }

  return buildCsvDocument(headers, rows);
}

export function buildDemandShockCsv(sim: DemandShockSimulationResponse): string {
  const headers = [
    'node_id',
    'name_zh',
    'short_en',
    'layer_id',
    'role',
    'depth',
    'linear_order_drop_pct',
    'bullwhip_order_drop_pct',
    'amplification_ratio',
    'linear_revenue_loss_bil',
    'bullwhip_revenue_loss_bil',
    'linear_va_loss_bil',
    'bullwhip_va_loss_bil',
    'linear_op_loss_bil',
    'bullwhip_op_loss_bil',
    'entity_scope',
    'path',
  ];

  const rows: CsvCell[][] = sim.affected_nodes.map((n) => [
    n.node_id,
    n.name_zh,
    n.short_en || '',
    n.layer_id,
    n.is_trigger ? 'DEMAND_TRIGGER' : 'UPSTREAM_SUPPLIER',
    n.depth,
    n.linear_order_drop_pct,
    n.bullwhip_order_drop_pct,
    n.amplification_ratio,
    n.linear_revenue_loss_bil,
    n.bullwhip_revenue_loss_bil,
    n.linear_va_loss_bil,
    n.bullwhip_va_loss_bil,
    n.linear_op_loss_bil,
    n.bullwhip_op_loss_bil,
    n.entity_scope,
    (n.path || []).join(' -> '),
  ]);

  return buildCsvDocument(headers, rows);
}

export function buildScenarioDiffCsv(diff: ScenarioDiffResult): string {
  const headers = [
    'node_id',
    'name_zh',
    'short_en',
    'layer_id',
    'presence',
    'scenario_a_severity_pct',
    'scenario_b_severity_pct',
    'delta_severity_pp',
    'scenario_a_va_loss_bil',
    'scenario_b_va_loss_bil',
    'delta_va_loss_bil',
    'scenario_a_op_loss_bil',
    'scenario_b_op_loss_bil',
    'delta_op_loss_bil',
    'scenario_a_rev_risk_bil',
    'scenario_b_rev_risk_bil',
    'delta_rev_risk_bil',
  ];

  const rows: CsvCell[][] = diff.rows.map((r) => [
    r.node_id,
    r.name_zh,
    r.short_en,
    r.layer_id,
    r.presence,
    r.severity_a_pct,
    r.severity_b_pct,
    r.delta_severity_pp,
    r.va_loss_a_bil,
    r.va_loss_b_bil,
    r.delta_va_loss_bil,
    r.op_loss_a_bil,
    r.op_loss_b_bil,
    r.delta_op_loss_bil,
    r.rev_risk_a_bil,
    r.rev_risk_b_bil,
    r.delta_rev_risk_bil,
  ]);

  return buildCsvDocument(headers, rows);
}

export function buildPortfolioXRayCsv(xray: PortfolioXRayResponse): string {
  const headers = [
    'section',
    'id_or_country',
    'name_zh',
    'short_en',
    'country',
    'layer_id',
    'is_direct_holding',
    'is_single_source_chokepoint',
    'surface_weight_pct',
    'portfolio_weighted_severity_pct',
    'indirect_weighted_severity_pct',
    'relative_risk_share_pct',
    'affected_holdings_count',
    'portfolio_weighted_va_loss_bil',
    'portfolio_weighted_op_loss_bil',
    'impact_breakdown',
  ];

  const rows: CsvCell[][] = [];

  for (const h of xray.holdings) {
    rows.push([
      'HOLDING',
      h.node_id,
      h.name_zh,
      h.short_en || '',
      h.headquarters_country,
      h.layer_id,
      true,
      false,
      h.normalized_weight_pct,
      '',
      '',
      '',
      1,
      '',
      '',
      `InputWeight=${h.input_weight_pct}%, Normalized=${h.normalized_weight_pct}%`,
    ]);
  }

  for (const c of xray.lookthrough_country_exposure) {
    if (c.surface_weight_pct <= 0 && c.portfolio_weighted_severity_pct <= 0) continue;
    rows.push([
      'COUNTRY_EXPOSURE',
      c.country,
      `${c.country} (${c.country_node_count}家)`,
      c.country,
      c.country,
      '',
      c.surface_weight_pct > 0,
      false,
      c.surface_weight_pct,
      c.portfolio_weighted_severity_pct,
      c.indirect_weighted_severity_pct,
      c.relative_risk_share_pct,
      c.affected_holdings_count,
      '',
      '',
      `Direct=${c.direct_weighted_severity_pct}%, Indirect=${c.indirect_weighted_severity_pct}%`,
    ]);
  }

  for (const cp of xray.hidden_chokepoints) {
    rows.push([
      'HIDDEN_CHOKEPOINT',
      cp.node_id,
      cp.name_zh,
      cp.short_en || '',
      cp.headquarters_country,
      cp.layer_id,
      false,
      cp.is_single_source_chokepoint,
      0,
      cp.portfolio_weighted_severity_pct,
      cp.indirect_weighted_severity_pct,
      '',
      cp.affected_holdings_count,
      cp.portfolio_weighted_va_loss_bil,
      cp.portfolio_weighted_op_loss_bil,
      cp.holding_impacts
        .map((hi) => `${hi.short_en || hi.holding_id}(-${hi.severity_pct}%): ${hi.bottleneck_path.join('->')}`)
        .join(' | '),
    ]);
  }

  return buildCsvDocument(headers, rows);
}

export function buildValuationRadarCsv(items: ValuationRadarItem[]): string {
  const headers = [
    'node_id',
    'name_zh',
    'short_en',
    'ticker',
    'exchange',
    'headquarters_country',
    'layer_id',
    'layer_name_zh',
    'subsector_code',
    'subsector_name_zh',
    'entity_scope',
    'valuation_scope',
    'cyclical_peak_trap',
    'share_price_local',
    'price_currency',
    'week_52_low',
    'week_52_high',
    'price_52w_position_pct',
    'market_cap_usd_bil',
    'forward_pe',
    'trailing_pe',
    'ev_to_ebitda',
    'ev_to_sales',
    'beta',
    'gross_margin_pct',
    'operating_margin_pct',
    'through_the_cycle_om_pct',
    'rd_intensity_pct',
    'spillover_value_added_loss_bil',
    'moat_tier',
    'geopolitical_status',
    'data_source',
    'fetched_at',
  ];

  const rows: CsvCell[][] = items.map((item) => [
    item.node_id,
    item.name_zh,
    item.short_en || '',
    item.ticker || '',
    item.exchange || '',
    item.headquarters_country || '',
    item.layer_id,
    item.layer_name_zh || '',
    item.subsector_code || '',
    item.subsector_name_zh || '',
    item.entity_scope,
    item.valuation_scope,
    item.cyclical_peak_trap,
    item.share_price_local,
    item.price_currency || '',
    item.week_52_low,
    item.week_52_high,
    item.price_52w_position_pct,
    item.market_cap_usd_bil,
    item.forward_pe,
    item.trailing_pe,
    item.ev_to_ebitda,
    item.ev_to_sales,
    item.beta,
    item.gross_margin_pct,
    item.operating_margin_pct,
    item.through_the_cycle_om_pct,
    item.rd_intensity_pct,
    item.spillover_value_added_loss_bil,
    item.moat_tier,
    item.geopolitical_status,
    item.data_source,
    item.fetched_at || '',
  ]);

  return buildCsvDocument(headers, rows);
}

export function buildValuationRadarJson(
  items: ValuationRadarItem[],
  parameters: Record<string, unknown> = {},
  exportedAt: string = new Date().toISOString()
): string {
  return buildReportJson('valuation_radar', parameters, items, exportedAt);
}

export function triggerFileDownload(
  filename: string,
  content: string,
  mimeType: string
): void {
  if (typeof document === 'undefined' || typeof URL === 'undefined') return;
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
