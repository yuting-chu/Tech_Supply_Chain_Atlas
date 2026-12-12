import { CorrelationMode, InvestorFilter, LayoutOrder, MarginBasis } from '../types/atlas';
import { MAJOR_CATEGORIES, MajorCategory } from '../data/careerData';

export type UrlMode = 'shock' | 'preset' | 'investor' | 'career' | 'tour' | 'explore';

export interface AtlasUrlState {
  mode?: UrlMode;
  node?: string;
  shock?: number;
  days?: number;
  depth?: number;
  basis?: MarginBasis;
  preset?: string;
  corr?: CorrelationMode;
  lambda?: number;
  capex?: number;
  filter?: InvestorFilter;
  major?: MajorCategory | 'ALL';
  layout?: LayoutOrder;
}

const VALID_MODES = new Set<UrlMode>(['shock', 'preset', 'investor', 'career', 'tour', 'explore']);
const VALID_MAJORS = new Set<string>(['ALL', ...Object.keys(MAJOR_CATEGORIES)]);

const INVESTOR_FILTER_ALIASES: Record<string, InvestorFilter> = {
  ALL: 'ALL',
  HIGH_MARGIN: 'HIGH_MARGIN',
  CUSTOMER_CONCENTRATION: 'CUSTOMER_CONCENTRATION',
  ENTITY_LIST: 'ENTITY_LIST',
  EXPORT_CONTROLLED: 'EXPORT_CONTROLLED',
  CHIPS_ACT: 'CHIPS_ACT_BENEFICIARY',
  CHIPS_ACT_BENEFICIARY: 'CHIPS_ACT_BENEFICIARY',
};

const NODE_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const PRESET_ID_RE = /^[a-z0-9_]{1,64}$/;

function parseBoundedNumber(raw: string | null, min: number, max: number): number | undefined {
  if (raw === null || raw.trim() === '') return undefined;
  const num = Number(raw);
  if (!Number.isFinite(num)) return undefined;
  return Math.min(max, Math.max(min, num));
}

function parseBoundedInt(raw: string | null, min: number, max: number): number | undefined {
  const num = parseBoundedNumber(raw, min, max);
  return num !== undefined ? Math.round(num) : undefined;
}

function parseMarginBasis(raw: string | null): MarginBasis | undefined {
  if (!raw) return undefined;
  const norm = raw.trim().toLowerCase();
  if (norm === 'ttc' || norm === 'through_the_cycle') return 'through_the_cycle';
  if (norm === 'ttm') return 'ttm';
  return undefined;
}

function parseLayoutOrder(raw: string | null): LayoutOrder | undefined {
  if (!raw) return undefined;
  const norm = raw.trim().toUpperCase();
  if (norm === 'TOPOLOGY') return 'TOPOLOGY';
  if (norm === 'INDUSTRY') return 'INDUSTRY';
  return undefined;
}

function parseCorrelationMode(raw: string | null): CorrelationMode | undefined {
  if (!raw) return undefined;
  const norm = raw.trim().toLowerCase();
  if (norm === 'independent') return 'independent';
  if (norm === 'common_factor') return 'common_factor';
  return undefined;
}

/**
 * 解析網址查詢字串 (window.location.search) 為強型別、嚴格有界之深層連結狀態。
 * 支援：
 *  - ?node=COMP_TSMC
 *  - ?mode=shock&node=COMP_TSMC&shock=50&days=90&depth=5&basis=ttc
 *  - ?mode=preset&preset=us_nl_jp_china_bis_cutoff&days=90&basis=ttm
 *  - ?mode=investor&filter=CHIPS_ACT (或 CHIPS_ACT_BENEFICIARY)
 *  - ?mode=career&major=ECONOMICS_FINANCE
 *  - ?layout=TOPOLOGY
 */
export function parseAtlasUrlState(search: string): AtlasUrlState {
  const query = search.startsWith('?') ? search.slice(1) : search;
  const params = new URLSearchParams(query);
  const out: AtlasUrlState = {};

  const rawMode = params.get('mode')?.trim().toLowerCase();
  if (rawMode && VALID_MODES.has(rawMode as UrlMode)) {
    out.mode = rawMode as UrlMode;
  }

  const rawNode = params.get('node')?.trim();
  if (rawNode && NODE_ID_RE.test(rawNode)) {
    out.node = rawNode;
  }

  const shock = parseBoundedNumber(params.get('shock'), 1, 100);
  if (shock !== undefined) out.shock = shock;

  const days = parseBoundedInt(params.get('days'), 1, 365);
  if (days !== undefined) out.days = days;

  const depth = parseBoundedInt(params.get('depth'), 1, 10);
  if (depth !== undefined) out.depth = depth;

  const basis = parseMarginBasis(params.get('basis'));
  if (basis) out.basis = basis;

  const rawPreset = params.get('preset')?.trim().toLowerCase();
  if (rawPreset && PRESET_ID_RE.test(rawPreset)) {
    out.preset = rawPreset;
  }

  const corr = parseCorrelationMode(params.get('corr'));
  if (corr) out.corr = corr;

  const lambda = parseBoundedNumber(params.get('lambda'), 0, 0.5);
  if (lambda !== undefined) out.lambda = Math.round(lambda * 1000) / 1000;

  const capex = parseBoundedNumber(params.get('capex'), 1, 1.8);
  if (capex !== undefined) out.capex = Math.round(capex * 1000) / 1000;

  const rawFilter = params.get('filter')?.trim().toUpperCase();
  if (rawFilter && INVESTOR_FILTER_ALIASES[rawFilter]) {
    out.filter = INVESTOR_FILTER_ALIASES[rawFilter];
  }

  const rawMajor = params.get('major')?.trim().toUpperCase();
  if (rawMajor && VALID_MAJORS.has(rawMajor)) {
    out.major = rawMajor as MajorCategory | 'ALL';
  }

  const layout = parseLayoutOrder(params.get('layout'));
  if (layout) out.layout = layout;

  return out;
}

/**
 * 將應用程式分析狀態序列化為精簡可分享之查詢字串（含前導 '?'；若為預設空狀態則回傳 ''）。
 */
export function serializeAtlasUrlState(state: AtlasUrlState): string {
  const params = new URLSearchParams();

  if (state.mode && state.mode !== 'explore') {
    params.set('mode', state.mode);
  }
  if (state.node && NODE_ID_RE.test(state.node.trim())) {
    params.set('node', state.node.trim());
  }
  if (state.preset && PRESET_ID_RE.test(state.preset.trim().toLowerCase())) {
    params.set('preset', state.preset.trim().toLowerCase());
  }
  if (state.shock !== undefined && Number.isFinite(state.shock)) {
    const clamped = Math.min(100, Math.max(1, state.shock));
    params.set('shock', String(clamped));
  }
  if (state.days !== undefined && Number.isFinite(state.days)) {
    const clamped = Math.round(Math.min(365, Math.max(1, state.days)));
    params.set('days', String(clamped));
  }
  if (state.depth !== undefined && Number.isFinite(state.depth)) {
    const clamped = Math.round(Math.min(10, Math.max(1, state.depth)));
    params.set('depth', String(clamped));
  }
  if (state.basis) {
    params.set('basis', state.basis === 'through_the_cycle' ? 'ttc' : 'ttm');
  }
  if (state.corr && state.corr !== 'common_factor') {
    params.set('corr', state.corr);
  }
  if (state.lambda !== undefined && Number.isFinite(state.lambda) && Math.abs(state.lambda - 0.35) > 1e-6) {
    const clamped = Math.round(Math.min(0.5, Math.max(0, state.lambda)) * 1000) / 1000;
    params.set('lambda', String(clamped));
  }
  if (state.capex !== undefined && Number.isFinite(state.capex) && Math.abs(state.capex - 1.5) > 1e-6) {
    const clamped = Math.round(Math.min(1.8, Math.max(1, state.capex)) * 1000) / 1000;
    params.set('capex', String(clamped));
  }
  if (state.filter && state.filter !== 'ALL') {
    const serializedFilter =
      state.filter === 'CHIPS_ACT_BENEFICIARY' ? 'CHIPS_ACT' : state.filter;
    params.set('filter', serializedFilter);
  }
  if (state.major && state.major !== 'ALL') {
    params.set('major', state.major);
  }
  if (state.layout && state.layout !== 'INDUSTRY') {
    params.set('layout', state.layout);
  }

  const qs = params.toString();
  return qs ? `?${qs}` : '';
}

export function buildShareableUrl(baseUrl: string, state: AtlasUrlState): string {
  const cleanBase = baseUrl.split('?')[0].split('#')[0];
  return `${cleanBase}${serializeAtlasUrlState(state)}`;
}

/**
 * 複製文字至剪貼簿，並在非 HTTPS 或無 Clipboard API 環境下優雅降級至離屏 textarea。
 */
export async function copyTextToClipboard(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fallback below
    }
  }
  if (typeof document !== 'undefined') {
    try {
      const el = document.createElement('textarea');
      el.value = text;
      el.setAttribute('readonly', '');
      el.style.position = 'fixed';
      el.style.top = '-9999px';
      el.style.left = '-9999px';
      document.body.appendChild(el);
      el.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(el);
      return ok;
    } catch {
      return false;
    }
  }
  return false;
}
