import { describe, expect, it } from 'vitest';
import {
  buildShareableUrl,
  parseAtlasUrlState,
  serializeAtlasUrlState,
} from '../utils/urlState';

describe('urlState parser and serializer', () => {
  it('parses single node focus and layout deep links cleanly', () => {
    expect(parseAtlasUrlState('?node=COMP_TSMC')).toEqual({ node: 'COMP_TSMC' });
    expect(parseAtlasUrlState('?node=COMP_ASML&layout=TOPOLOGY')).toEqual({
      node: 'COMP_ASML',
      layout: 'TOPOLOGY',
    });
  });

  it('parses full shock deep link with ttc alias and clamps out-of-range values', () => {
    const parsed = parseAtlasUrlState(
      '?mode=shock&node=COMP_TSMC&shock=50&days=90&depth=5&basis=ttc'
    );
    expect(parsed).toEqual({
      mode: 'shock',
      node: 'COMP_TSMC',
      shock: 50,
      days: 90,
      depth: 5,
      basis: 'through_the_cycle',
    });

    const clamped = parseAtlasUrlState('?mode=shock&node=COMP_TSMC&shock=999&days=0&depth=50');
    expect(clamped.shock).toBe(100);
    expect(clamped.days).toBe(1);
    expect(clamped.depth).toBe(10);
  });

  it('parses preset, investor (with CHIPS_ACT alias), and career deep links', () => {
    expect(
      parseAtlasUrlState('?mode=preset&preset=us_nl_jp_china_bis_cutoff&days=90&basis=ttm')
    ).toEqual({
      mode: 'preset',
      preset: 'us_nl_jp_china_bis_cutoff',
      days: 90,
      basis: 'ttm',
    });

    expect(parseAtlasUrlState('?mode=investor&filter=CHIPS_ACT')).toEqual({
      mode: 'investor',
      filter: 'CHIPS_ACT_BENEFICIARY',
    });
    expect(parseAtlasUrlState('?mode=investor&filter=CHIPS_ACT_BENEFICIARY')).toEqual({
      mode: 'investor',
      filter: 'CHIPS_ACT_BENEFICIARY',
    });

    expect(parseAtlasUrlState('?mode=career&major=ECONOMICS_FINANCE')).toEqual({
      mode: 'career',
      major: 'ECONOMICS_FINANCE',
    });
  });

  it('ignores malformed / injected query parameters safely', () => {
    const parsed = parseAtlasUrlState(
      '?mode=evil&node=<script>alert(1)</script>&shock=NaN&days=abc&basis=invalid&filter=NOPE&major=FAKE&layout=RANDOM&preset=BAD!SLUG'
    );
    expect(parsed).toEqual({});
  });

  it('round-trips serialized URLs concisely without default clutter', () => {
    const qs = serializeAtlasUrlState({
      mode: 'shock',
      node: 'COMP_TSMC',
      shock: 50,
      days: 90,
      depth: 5,
      basis: 'through_the_cycle',
      layout: 'TOPOLOGY',
    });
    expect(qs).toBe('?mode=shock&node=COMP_TSMC&shock=50&days=90&depth=5&basis=ttc&layout=TOPOLOGY');
    expect(parseAtlasUrlState(qs)).toEqual({
      mode: 'shock',
      node: 'COMP_TSMC',
      shock: 50,
      days: 90,
      depth: 5,
      basis: 'through_the_cycle',
      layout: 'TOPOLOGY',
    });

    const investorUrl = buildShareableUrl('http://localhost:3000/?stale=1', {
      mode: 'investor',
      filter: 'CHIPS_ACT_BENEFICIARY',
    });
    expect(investorUrl).toBe('http://localhost:3000/?mode=investor&filter=CHIPS_ACT');
    expect(serializeAtlasUrlState({ mode: 'explore', layout: 'INDUSTRY' })).toBe('');
  });

  it('preserves modified preset parameters (corr, lambda, capex) while omitting defaults', () => {
    const geoInd = serializeAtlasUrlState({
      mode: 'preset',
      preset: 'taiwan_strait_crisis',
      days: 90,
      depth: 5,
      basis: 'ttm',
      corr: 'independent',
    });
    expect(geoInd).toBe(
      '?mode=preset&preset=taiwan_strait_crisis&days=90&depth=5&basis=ttm&corr=independent'
    );
    expect(parseAtlasUrlState(geoInd)).toEqual({
      mode: 'preset',
      preset: 'taiwan_strait_crisis',
      days: 90,
      depth: 5,
      basis: 'ttm',
      corr: 'independent',
    });

    // Default corr/lambda/capex must be omitted to keep URLs concise
    const defaultPreset = serializeAtlasUrlState({
      mode: 'preset',
      preset: 'hyperscaler_capex_cut',
      days: 90,
      basis: 'ttm',
      corr: 'common_factor',
      lambda: 0.35,
      capex: 1.5,
    });
    expect(defaultPreset).toBe('?mode=preset&preset=hyperscaler_capex_cut&days=90&basis=ttm');

    // Non-default lambda/capex serialize & parse cleanly with bounds
    const customDemand = serializeAtlasUrlState({
      mode: 'preset',
      preset: 'hyperscaler_capex_cut',
      days: 180,
      basis: 'through_the_cycle',
      lambda: 0.5,
      capex: 1.8,
    });
    expect(customDemand).toBe(
      '?mode=preset&preset=hyperscaler_capex_cut&days=180&basis=ttc&lambda=0.5&capex=1.8'
    );
    expect(parseAtlasUrlState(customDemand)).toEqual({
      mode: 'preset',
      preset: 'hyperscaler_capex_cut',
      days: 180,
      basis: 'through_the_cycle',
      lambda: 0.5,
      capex: 1.8,
    });
    expect(parseAtlasUrlState('?corr=evil&lambda=9&capex=0.2')).toEqual({
      lambda: 0.5,
      capex: 1,
    });
  });
});
