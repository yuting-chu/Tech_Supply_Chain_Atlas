import { describe, expect, it } from 'vitest';
import { matchesInvestorFilter, resolveNodeFinancialProfile } from '../data/investorData';
import { AtlasNode } from '../types/atlas';

function makeNode(overrides: Partial<AtlasNode> = {}): AtlasNode {
  return {
    id: 'COMP_TEST',
    node_type: 'COMPANY',
    name_zh: '測試企業',
    name_en: 'Test Semiconductor Corp.',
    layer_id: 5,
    elasticity_score: 0.1,
    global_market_share_pct: 50,
    metadata: { country: 'US', ticker: 'TEST' },
    financial_profile: {
      ticker: 'TEST',
      exchange: 'NASDAQ',
      headquarters_country: 'TW',
      market_cap_usd_bil: 200,
      annual_revenue_usd_bil: 40,
      gross_margin_pct: 45,
      operating_margin_pct: 25,
      segment_gross_margin_pct: 58,
      segment_operating_margin_pct: 42,
      effective_gross_margin_pct: 58,
      effective_operating_margin_pct: 42,
      through_the_cycle_gm_pct: 52.5,
      through_the_cycle_om_pct: 36.2,
      rd_intensity_pct: 12,
      inventory_days: 70,
      capex_intensity_pct: 22,
      da_intensity_pct: 14.8,
      moat_tier: 'WIDE_MOAT',
      moat_type: 'EUV 製程壁壘',
      geopolitical_status: 'CHIPS_ACT_BENEFICIARY',
      geopolitical_note: '獲美國晶片法案補助',
      capex_cyclicality: 'HIGH',
      high_concentration_customer: null,
      entity_scope: 'BUSINESS_UNIT',
      segment_revenue_ratio: 0.4,
      is_idm: true,
      data_source: 'yfinance_live',
      ttm_basis: 'quarterly_4q_gaap',
      fiscal_period: 'TTM (4Q ending 2026-09)',
      fetched_at: '2026-12-09T14:30:00Z',
      source_note: '4Q GAAP TTM verified',
    },
    ...overrides,
  };
}

describe('resolveNodeFinancialProfile', () => {
  it('returns null when node or financial_profile is missing', () => {
    expect(resolveNodeFinancialProfile(null)).toBeNull();
    expect(resolveNodeFinancialProfile(makeNode({ financial_profile: null }))).toBeNull();
  });

  it('preserves all SSOT fields including headquarters_country, is_idm, fetched_at, TTC margins and D&A', () => {
    const profile = resolveNodeFinancialProfile(makeNode());
    expect(profile).not.toBeNull();
    expect(profile!.headquartersCountry).toBe('TW');
    expect(profile!.isIdm).toBe(true);
    expect(profile!.fetchedAt).toBe('2026-12-09T14:30:00Z');
    expect(profile!.throughTheCycleGmPct).toBe(52.5);
    expect(profile!.throughTheCycleOmPct).toBe(36.2);
    expect(profile!.daIntensityPct).toBe(14.8);
    // Effective margins reflect segment override while retaining consolidated values
    expect(profile!.grossMarginPct).toBe(58);
    expect(profile!.operatingMarginPct).toBe(42);
    expect(profile!.consolidatedGrossMarginPct).toBe(45);
    expect(profile!.consolidatedOperatingMarginPct).toBe(25);
  });
});

describe('matchesInvestorFilter (split geopolitical chips)', () => {
  const entityListNode = makeNode({
    id: 'COMP_SMIC',
    financial_profile: {
      ...makeNode().financial_profile!,
      gross_margin_pct: 20,
      segment_gross_margin_pct: null,
      effective_gross_margin_pct: 20,
      geopolitical_status: 'ENTITY_LIST',
    },
  });

  const exportCtrlNode = makeNode({
    id: 'COMP_ASML',
    financial_profile: {
      ...makeNode().financial_profile!,
      gross_margin_pct: 52,
      segment_gross_margin_pct: null,
      effective_gross_margin_pct: 52,
      geopolitical_status: 'EXPORT_CONTROLLED',
    },
  });

  const chipsBeneficiaryNode = makeNode({
    id: 'COMP_TSMC',
    financial_profile: {
      ...makeNode().financial_profile!,
      gross_margin_pct: 58,
      segment_gross_margin_pct: null,
      effective_gross_margin_pct: 58,
      geopolitical_status: 'CHIPS_ACT_BENEFICIARY',
      high_concentration_customer: {
        customerName: 'Apple',
        exposurePct: 24,
        riskNote: '最大客戶',
      },
    },
  });

  it('strictly isolates ENTITY_LIST, EXPORT_CONTROLLED, and CHIPS_ACT_BENEFICIARY', () => {
    expect(matchesInvestorFilter(entityListNode, 'ENTITY_LIST')).toBe(true);
    expect(matchesInvestorFilter(entityListNode, 'EXPORT_CONTROLLED')).toBe(false);
    expect(matchesInvestorFilter(entityListNode, 'CHIPS_ACT_BENEFICIARY')).toBe(false);

    expect(matchesInvestorFilter(exportCtrlNode, 'EXPORT_CONTROLLED')).toBe(true);
    expect(matchesInvestorFilter(exportCtrlNode, 'ENTITY_LIST')).toBe(false);
    expect(matchesInvestorFilter(exportCtrlNode, 'CHIPS_ACT_BENEFICIARY')).toBe(false);

    // US CHIPS Act beneficiary must NEVER match Entity List sanctions or Export Controls
    expect(matchesInvestorFilter(chipsBeneficiaryNode, 'CHIPS_ACT_BENEFICIARY')).toBe(true);
    expect(matchesInvestorFilter(chipsBeneficiaryNode, 'ENTITY_LIST')).toBe(false);
    expect(matchesInvestorFilter(chipsBeneficiaryNode, 'EXPORT_CONTROLLED')).toBe(false);
  });

  it('filters HIGH_MARGIN and CUSTOMER_CONCENTRATION accurately', () => {
    expect(matchesInvestorFilter(chipsBeneficiaryNode, 'HIGH_MARGIN')).toBe(true);
    expect(matchesInvestorFilter(entityListNode, 'HIGH_MARGIN')).toBe(false);
    expect(matchesInvestorFilter(chipsBeneficiaryNode, 'CUSTOMER_CONCENTRATION')).toBe(true);
    expect(matchesInvestorFilter(exportCtrlNode, 'CUSTOMER_CONCENTRATION')).toBe(false);
    expect(matchesInvestorFilter(entityListNode, 'ALL')).toBe(true);
  });
});
