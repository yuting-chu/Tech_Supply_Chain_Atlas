/**
 * 企業名稱與資料格式化工具
 * 支援中英文名稱雙軌呈現與簡稱提取
 */

export interface FormattedNodeNames {
  zhName: string;
  enShort: string;
  enFull: string;
  combined: string;
}

export function formatNodeNames(node?: {
  name_zh?: string;
  name_en?: string;
  short_en?: string;
  metadata?: Record<string, any> | string;
} | null): FormattedNodeNames {
  if (!node) {
    return { zhName: '', enShort: '', enFull: '', combined: '' };
  }

  const zh = node.name_zh || '';
  const enFull = node.name_en || '';

  // 解析 string 型別的 metadata (防禦後端未經 json.loads 的邊界狀況)
  let metaObj = node.metadata;
  if (typeof metaObj === 'string') {
    try {
      metaObj = JSON.parse(metaObj);
    } catch {
      metaObj = undefined;
    }
  }

  // 1. 優先使用直接屬性 short_en 或 metadata 中的 short_en
  let enShort = node.short_en || (metaObj as Record<string, any>)?.short_en;

  // 2. 若無，則從 name_zh 括號中提取：如 "台灣積體電路 (TSMC)" -> "TSMC"
  if (!enShort) {
    const match = zh.match(/\((.*?)\)/);
    if (match) {
      enShort = match[1].trim();
    }
  }

  // 3. 若仍無，從 name_en 提取去除公司法人後綴的簡潔英文名
  if (!enShort && enFull) {
    const cleaned = enFull
      .replace(/,\s*(Inc\.|LLC|Ltd\.|Corporation|Corp\.|plc|S\.A\.|GmbH|N\.V\.).*$/i, '')
      .replace(/\s+(Inc\.|LLC|Ltd\.|Corporation|Corp\.|plc|S\.A\.|GmbH|N\.V\.).*$/i, '')
      .replace(/\s*\([^)]*\)/g, '')
      .trim();
    enShort = cleaned || enFull.split(/[\s,]+/)[0];
  }

  // 4. 提取純中文名稱 (移除括號及其內容)
  const zhPure = zh.replace(/\s*\(.*?\)\s*/, '').trim() || zh;

  return {
    zhName: zhPure,
    enShort: enShort || '',
    enFull: enFull,
    combined: enShort && !zhPure.includes(enShort) ? `${zhPure} (${enShort})` : zh,
  };
}

export interface HHIBadgeStyle {
  label: string;
  shortLabel: string;
  badgeClass: string;
  barClass: string;
}

/**
 * 依據美國司法部/FTC 併購指引分類赫芬達爾市場集中度指數 (HHI) 視覺樣式
 */
export function getHHIBadgeStyle(hhi: number): HHIBadgeStyle {
  if (hhi >= 5000) {
    return {
      label: '極度壟斷瓶頸 (HHI ≥ 5000)',
      shortLabel: '極度壟斷',
      badgeClass: 'bg-rose-950/90 text-rose-300 border-rose-700/80',
      barClass: 'bg-rose-500',
    };
  }
  if (hhi >= 2500) {
    return {
      label: '高度集中市場 (DOJ/FTC ≥ 2500)',
      shortLabel: '高度集中',
      badgeClass: 'bg-amber-950/90 text-amber-300 border-amber-700/80',
      barClass: 'bg-amber-500',
    };
  }
  if (hhi >= 1500) {
    return {
      label: '中度集中市場 (1500–2499)',
      shortLabel: '中度集中',
      badgeClass: 'bg-sky-950/90 text-sky-300 border-sky-700/80',
      barClass: 'bg-sky-500',
    };
  }
  return {
    label: '競爭分散市場 (< 1500)',
    shortLabel: '分散競爭',
    badgeClass: 'bg-emerald-950/90 text-emerald-300 border-emerald-700/80',
    barClass: 'bg-emerald-500',
  };
}
