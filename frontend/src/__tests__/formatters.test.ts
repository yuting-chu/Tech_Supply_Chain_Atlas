import { describe, expect, it } from 'vitest';
import { formatNodeNames, getHHIBadgeStyle } from '../utils/formatters';

describe('formatNodeNames', () => {
  it('handles null and empty inputs gracefully', () => {
    expect(formatNodeNames(null)).toEqual({
      zhName: '',
      enShort: '',
      enFull: '',
      combined: '',
    });
    expect(formatNodeNames({})).toEqual({
      zhName: '',
      enShort: '',
      enFull: '',
      combined: '',
    });
  });

  it('prefers direct short_en and strips parenthetical suffix from zhName', () => {
    const res = formatNodeNames({
      name_zh: '台灣積體電路 (TSMC)',
      name_en: 'Taiwan Semiconductor Manufacturing Co., Ltd.',
      short_en: 'TSMC',
    });
    expect(res.zhName).toBe('台灣積體電路');
    expect(res.enShort).toBe('TSMC');
    expect(res.combined).toBe('台灣積體電路 (TSMC)');
  });

  it('parses JSON-string metadata when short_en is stored inside metadata', () => {
    const res = formatNodeNames({
      name_zh: '豪雅',
      name_en: 'HOYA Corporation',
      metadata: JSON.stringify({ short_en: 'Hoya' }),
    });
    expect(res.enShort).toBe('Hoya');
    expect(res.combined).toBe('豪雅 (Hoya)');
  });

  it('extracts short name from parenthetical Chinese name or strips corporate suffix from name_en', () => {
    const fromParen = formatNodeNames({
      name_zh: '味之素 (Ajinomoto)',
      name_en: 'Ajinomoto Co., Inc.',
    });
    expect(fromParen.enShort).toBe('Ajinomoto');
    expect(fromParen.zhName).toBe('味之素');

    const fromEn = formatNodeNames({
      name_zh: '輝達',
      name_en: 'NVIDIA Corporation',
    });
    expect(fromEn.enShort).toBe('NVIDIA');
    expect(fromEn.combined).toBe('輝達 (NVIDIA)');
  });

  it('handles malformed JSON metadata without throwing', () => {
    const res = formatNodeNames({
      name_zh: '超微',
      name_en: 'Advanced Micro Devices, Inc.',
      metadata: '{invalid-json',
    });
    expect(res.zhName).toBe('超微');
    expect(res.enShort).toBe('Advanced Micro Devices');
  });
});

describe('getHHIBadgeStyle', () => {
  it('classifies all four DOJ/FTC HHI thresholds accurately at exact boundaries', () => {
    expect(getHHIBadgeStyle(0).shortLabel).toBe('分散競爭');
    expect(getHHIBadgeStyle(1499).shortLabel).toBe('分散競爭');
    expect(getHHIBadgeStyle(1500).shortLabel).toBe('中度集中');
    expect(getHHIBadgeStyle(2499).shortLabel).toBe('中度集中');
    expect(getHHIBadgeStyle(2500).shortLabel).toBe('高度集中');
    expect(getHHIBadgeStyle(4999).shortLabel).toBe('高度集中');
    expect(getHHIBadgeStyle(5000).shortLabel).toBe('極度壟斷');
    expect(getHHIBadgeStyle(10000).shortLabel).toBe('極度壟斷');
  });
});
