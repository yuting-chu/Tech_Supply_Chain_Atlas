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
