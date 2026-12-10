import { AtlasEdge, AtlasNode, LayoutOrder } from '../types/atlas';

export const INDUSTRY_LAYER_ORDER: readonly number[] = [1, 2, 3, 4, 5, 6, 7, 8];
export const TOPOLOGY_LAYER_ORDER: readonly number[] = [1, 2, 3, 5, 4, 6, 7, 8];

export interface AtlasLayoutOptions {
  cardHeight?: number;
  colSpacing?: number;
  rowGap?: number;
  subsectorGap?: number;
  headerOffsetY?: number;
  sweeps?: number;
}

export interface AtlasLayoutOutput {
  orderedLayerIds: number[];
  layerColumnMap: Map<number, number>;
  nodePositions: Map<string, { x: number; y: number }>;
  laneHeights: Map<number, number>;
}

/**
 * 依選取層級與排版序模式回傳欄位由左至右之層級順序：
 * - INDUSTRY: 產業分類序 (L1 → L8)
 * - TOPOLOGY: 物理供給拓撲序 (L1 → L2 → L3 → L5 → L4 → L6 → L7 → L8)，將 L5 晶圓代工置於 L4 IC 設計之前，
 *             使台積電→Fabless 實體晶圓供給流向順向右行。
 */
export function getOrderedLayerIds(
  selectedLayers: number[],
  layoutOrder: LayoutOrder
): number[] {
  const selectedSet = new Set(selectedLayers);
  const template = layoutOrder === 'TOPOLOGY' ? TOPOLOGY_LAYER_ORDER : INDUSTRY_LAYER_ORDER;
  return template.filter((lid) => selectedSet.has(lid));
}

/**
 * 雙向 Sugiyama 重心法 (Bidirectional L→R + R→L Sweeps) 分層拓撲自動排版：
 * 1. 僅統計跨欄位鄰居邊 (嚴格忽略同欄位邊，避免同層連線干擾垂直重心)
 * 2. 於每次 .sort() 前預先計算所有節點與次產業群組重心 (O(V+E)，保證嚴格弱序不抖動)
 * 3. 執行多趟雙向 (L→R 與 R→L) 重心掃描，維持 MECE 次產業群組內聚的同時最小化跨欄邊交叉
 */
export function computeAtlasLayout(
  visibleNodes: AtlasNode[],
  visibleEdges: AtlasEdge[],
  selectedLayers: number[],
  layoutOrder: LayoutOrder = 'INDUSTRY',
  options: AtlasLayoutOptions = {}
): AtlasLayoutOutput {
  const cardHeight = options.cardHeight ?? 82;
  const colSpacing = options.colSpacing ?? 340;
  const rowGap = options.rowGap ?? 14;
  const subsectorGap = options.subsectorGap ?? 26;
  const headerOffsetY = options.headerOffsetY ?? 104;
  const sweeps = Math.max(2, Math.min(options.sweeps ?? 3, 4));

  const orderedLayerIds = getOrderedLayerIds(selectedLayers, layoutOrder);
  const layerColumnMap = new Map<number, number>();
  orderedLayerIds.forEach((lid, idx) => layerColumnMap.set(lid, idx));

  const nodeColumnMap = new Map<string, number>();
  visibleNodes.forEach((n) => {
    const col = layerColumnMap.get(n.layer_id);
    if (col !== undefined) {
      nodeColumnMap.set(n.id, col);
    }
  });

  // 建立跨欄位無向鄰接表 (嚴格忽略同欄位邊 srcCol === tgtCol)
  const leftNeighbors = new Map<string, string[]>();
  const rightNeighbors = new Map<string, string[]>();

  for (const e of visibleEdges) {
    const srcCol = nodeColumnMap.get(e.source);
    const tgtCol = nodeColumnMap.get(e.target);
    if (srcCol === undefined || tgtCol === undefined || srcCol === tgtCol) {
      continue;
    }
    if (srcCol < tgtCol) {
      const rList = rightNeighbors.get(e.source);
      if (rList) rList.push(e.target);
      else rightNeighbors.set(e.source, [e.target]);

      const lList = leftNeighbors.get(e.target);
      if (lList) lList.push(e.source);
      else leftNeighbors.set(e.target, [e.source]);
    } else {
      const lList = leftNeighbors.get(e.source);
      if (lList) lList.push(e.target);
      else leftNeighbors.set(e.source, [e.target]);

      const rList = rightNeighbors.get(e.target);
      if (rList) rList.push(e.source);
      else rightNeighbors.set(e.target, [e.source]);
    }
  }

  interface SubGroupState {
    subsectorId: number;
    hhi: number;
    nodes: AtlasNode[];
  }

  // 每欄位依 MECE 次產業分組，初始以 HHI 降冪 + 市佔降冪排序
  const columns: SubGroupState[][] = orderedLayerIds.map((lid) => {
    const layerNodes = visibleNodes.filter((n) => n.layer_id === lid);
    const subMap = new Map<number, AtlasNode[]>();
    for (const n of layerNodes) {
      const sid = n.subsector_id ?? -1;
      const arr = subMap.get(sid);
      if (arr) arr.push(n);
      else subMap.set(sid, [n]);
    }

    const groups: SubGroupState[] = Array.from(subMap.entries()).map(([sid, arr]) => {
      const sortedNodes = [...arr].sort((a, b) => {
        const shareDiff = (b.global_market_share_pct || 0) - (a.global_market_share_pct || 0);
        if (Math.abs(shareDiff) > 1e-6) return shareDiff;
        return a.id.localeCompare(b.id);
      });
      return {
        subsectorId: sid,
        hhi: sortedNodes[0]?.subsector?.hhi_index ?? 0,
        nodes: sortedNodes,
      };
    });

    groups.sort((a, b) => {
      if (b.hhi !== a.hhi) return b.hhi - a.hhi;
      return a.subsectorId - b.subsectorId;
    });

    return groups;
  });

  const nodePositions = new Map<string, { x: number; y: number }>();
  const laneHeights = new Map<number, number>();

  const assignColumnPositions = (colIdx: number) => {
    const lid = orderedLayerIds[colIdx];
    const colX = colIdx * colSpacing;
    const groups = columns[colIdx];
    let cursorY = headerOffsetY;

    groups.forEach((group, gIdx) => {
      if (gIdx > 0) cursorY += subsectorGap;
      for (const n of group.nodes) {
        nodePositions.set(n.id, { x: colX, y: cursorY });
        cursorY += cardHeight + rowGap;
      }
    });

    laneHeights.set(lid, Math.max(cursorY - headerOffsetY + 32, 240));
  };

  // Pass 0: 初始放置座標
  for (let c = 0; c < columns.length; c++) {
    assignColumnPositions(c);
  }

  // 單欄重心重排 (於 .sort() 外預先計算所有節點與群組重心)
  const reorderColumn = (colIdx: number, neighborLookup: Map<string, string[]>) => {
    const groups = columns[colIdx];
    if (groups.length === 0) return;

    const nodeBary = new Map<string, number | null>();
    const groupBary = new Map<number, number | null>();

    for (const g of groups) {
      let gSum = 0;
      let gCnt = 0;
      for (const n of g.nodes) {
        const nbrs = neighborLookup.get(n.id);
        if (!nbrs || nbrs.length === 0) {
          nodeBary.set(n.id, null);
          continue;
        }
        let sumY = 0;
        let cnt = 0;
        for (const nbrId of nbrs) {
          const p = nodePositions.get(nbrId);
          if (p !== undefined) {
            sumY += p.y;
            cnt += 1;
          }
        }
        if (cnt > 0) {
          const avg = sumY / cnt;
          nodeBary.set(n.id, avg);
          gSum += avg;
          gCnt += 1;
        } else {
          nodeBary.set(n.id, null);
        }
      }
      groupBary.set(g.subsectorId, gCnt > 0 ? gSum / gCnt : null);

      // 群內節點排序 (使用預計算重心)
      g.nodes.sort((a, b) => {
        const ba = nodeBary.get(a.id) ?? null;
        const bb = nodeBary.get(b.id) ?? null;
        if (ba !== null && bb !== null && Math.abs(ba - bb) > 1.0) {
          return ba - bb;
        }
        if (ba !== null && bb === null) return -1;
        if (ba === null && bb !== null) return 1;
        const shareDiff = (b.global_market_share_pct || 0) - (a.global_market_share_pct || 0);
        if (Math.abs(shareDiff) > 1e-6) return shareDiff;
        return a.id.localeCompare(b.id);
      });
    }

    // 欄內次產業群組排序 (維持 MECE 次產業完整內聚，以預計算群組重心對齊相鄰欄)
    groups.sort((a, b) => {
      const ba = groupBary.get(a.subsectorId) ?? null;
      const bb = groupBary.get(b.subsectorId) ?? null;
      if (ba !== null && bb !== null && Math.abs(ba - bb) > 1.0) {
        return ba - bb;
      }
      if (ba !== null && bb === null) return -1;
      if (ba === null && bb !== null) return 1;
      if (b.hhi !== a.hhi) return b.hhi - a.hhi;
      return a.subsectorId - b.subsectorId;
    });

    assignColumnPositions(colIdx);
  };

  // 多趟雙向 Sugiyama 重心掃描 (L→R + R→L)
  for (let sweep = 0; sweep < sweeps; sweep++) {
    // Left-to-Right sweep
    for (let c = 1; c < columns.length; c++) {
      reorderColumn(c, leftNeighbors);
    }
    // Right-to-Left sweep
    for (let c = columns.length - 2; c >= 0; c--) {
      reorderColumn(c, rightNeighbors);
    }
  }

  return {
    orderedLayerIds,
    layerColumnMap,
    nodePositions,
    laneHeights,
  };
}

/**
 * 計算相鄰與跨欄邊的直線交叉數 (用於量化驗證排版品質)
 */
export function countAdjacentColumnCrossings(
  visibleEdges: AtlasEdge[],
  layout: AtlasLayoutOutput,
  visibleNodeMap: Map<string, AtlasNode>
): number {
  const byColPair = new Map<string, Array<{ y1: number; y2: number }>>();

  for (const e of visibleEdges) {
    const sNode = visibleNodeMap.get(e.source);
    const tNode = visibleNodeMap.get(e.target);
    if (!sNode || !tNode) continue;
    const c1 = layout.layerColumnMap.get(sNode.layer_id);
    const c2 = layout.layerColumnMap.get(tNode.layer_id);
    if (c1 === undefined || c2 === undefined || c1 === c2) continue;

    const p1 = layout.nodePositions.get(e.source);
    const p2 = layout.nodePositions.get(e.target);
    if (!p1 || !p2) continue;

    const [loCol, hiCol, loY, hiY] =
      c1 < c2 ? [c1, c2, p1.y, p2.y] : [c2, c1, p2.y, p1.y];
    const key = `${loCol}-${hiCol}`;
    const list = byColPair.get(key) || [];
    list.push({ y1: loY, y2: hiY });
    byColPair.set(key, list);
  }

  let crossings = 0;
  byColPair.forEach((segs) => {
    for (let i = 0; i < segs.length; i++) {
      for (let j = i + 1; j < segs.length; j++) {
        const d1 = segs[i].y1 - segs[j].y1;
        const d2 = segs[i].y2 - segs[j].y2;
        if (d1 * d2 < 0) crossings += 1;
      }
    }
  });
  return crossings;
}
