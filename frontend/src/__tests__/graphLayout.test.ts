import { describe, expect, it } from 'vitest';
import {
  computeAtlasLayout,
  countAdjacentColumnCrossings,
  getOrderedLayerIds,
} from '../utils/graphLayout';
import { AtlasEdge, AtlasNode } from '../types/atlas';
import sampleNodes from '../../../data/seed/sample_nodes.json';
import sampleEdges from '../../../data/seed/sample_edges.json';

describe('getOrderedLayerIds', () => {
  it('orders INDUSTRY as L1..L8 and TOPOLOGY with L5 Foundry before L4 IC Design', () => {
    const all = [8, 7, 6, 5, 4, 3, 2, 1];
    expect(getOrderedLayerIds(all, 'INDUSTRY')).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(getOrderedLayerIds(all, 'TOPOLOGY')).toEqual([1, 2, 3, 5, 4, 6, 7, 8]);
    expect(getOrderedLayerIds([4, 5, 2], 'TOPOLOGY')).toEqual([2, 5, 4]);
  });
});

describe('computeAtlasLayout (Bidirectional Sugiyama Barycenter)', () => {
  it('ignores same-column edges during barycenter sorting and aligns crossed two-column pairs cleanly', () => {
    const nodes: AtlasNode[] = [
      { id: 'A1', node_type: 'COMPANY', name_zh: 'A1', name_en: 'A1', layer_id: 1, subsector_id: 1, elasticity_score: 0.2, global_market_share_pct: 60 },
      { id: 'A2', node_type: 'COMPANY', name_zh: 'A2', name_en: 'A2', layer_id: 1, subsector_id: 1, elasticity_score: 0.2, global_market_share_pct: 30 },
      { id: 'B1', node_type: 'COMPANY', name_zh: 'B1', name_en: 'B1', layer_id: 2, subsector_id: 2, elasticity_score: 0.2, global_market_share_pct: 60 },
      { id: 'B2', node_type: 'COMPANY', name_zh: 'B2', name_en: 'B2', layer_id: 2, subsector_id: 2, elasticity_score: 0.2, global_market_share_pct: 30 },
    ];
    // Crossed topology: A1 (top) -> B2, A2 (bottom) -> B1, plus a same-column edge B1 -> B2
    const edges: AtlasEdge[] = [
      { id: '1', source: 'A1', target: 'B2', relation_type: 'SUPPLIES_TO', dependency_weight: 0.8, lead_time_days: 30, revenue_exposure_pct: 20, is_single_source: false },
      { id: '2', source: 'A2', target: 'B1', relation_type: 'SUPPLIES_TO', dependency_weight: 0.8, lead_time_days: 30, revenue_exposure_pct: 20, is_single_source: false },
      { id: '3', source: 'B1', target: 'B2', relation_type: 'SUPPLIES_TO', dependency_weight: 0.5, lead_time_days: 10, revenue_exposure_pct: 10, is_single_source: false },
    ];

    const layout = computeAtlasLayout(nodes, edges, [1, 2], 'INDUSTRY', { sweeps: 3 });
    const nodeMap = new Map(nodes.map((n) => [n.id, n]));
    expect(countAdjacentColumnCrossings(edges, layout, nodeMap)).toBe(0);
    // B2 should be placed at the top aligned with A1
    expect(layout.nodePositions.get('B2')!.y).toBeLessThan(layout.nodePositions.get('B1')!.y);
  });

  it('places L5 Foundry strictly left of L4 IC Design in TOPOLOGY mode on real 101-node seed graph', () => {
    const subCodeToId = new Map<string, number>();
    let nextSid = 1;
    const atlasNodes: AtlasNode[] = sampleNodes.map((n) => {
      let sid = subCodeToId.get(n.subsector_code);
      if (!sid) {
        sid = nextSid++;
        subCodeToId.set(n.subsector_code, sid);
      }
      return {
        id: n.node_id,
        node_type: n.node_type as AtlasNode['node_type'],
        name_zh: n.name_zh,
        name_en: n.name_en,
        layer_id: n.layer_id,
        subsector_id: sid,
        elasticity_score: n.elasticity_score,
        global_market_share_pct: n.global_market_share_pct,
      };
    });

    const atlasEdges: AtlasEdge[] = sampleEdges.map((e, i) => ({
      id: String(i + 1),
      source: e.source_node_id,
      target: e.target_node_id,
      relation_type: e.relation_type as AtlasEdge['relation_type'],
      dependency_weight: e.dependency_weight,
      lead_time_days: e.lead_time_days,
      revenue_exposure_pct: e.supplier_revenue_share_pct ?? 0,
      is_single_source: Boolean(e.is_single_source),
    }));

    const allLayers = [1, 2, 3, 4, 5, 6, 7, 8];
    const industryLayout = computeAtlasLayout(atlasNodes, atlasEdges, allLayers, 'INDUSTRY');
    const topologyLayout = computeAtlasLayout(atlasNodes, atlasEdges, allLayers, 'TOPOLOGY');

    expect(industryLayout.nodePositions.size).toBe(101);
    expect(topologyLayout.nodePositions.size).toBe(101);

    // In INDUSTRY mode: TSMC (L5) is right of NVIDIA (L4)
    expect(industryLayout.nodePositions.get('COMP_TSMC')!.x).toBeGreaterThan(
      industryLayout.nodePositions.get('COMP_NVIDIA')!.x
    );
    // In TOPOLOGY mode: TSMC (L5) is strictly LEFT of NVIDIA (L4) -> clean forward flow!
    expect(topologyLayout.nodePositions.get('COMP_TSMC')!.x).toBeLessThan(
      topologyLayout.nodePositions.get('COMP_NVIDIA')!.x
    );

    // Count backward cross-column edges: TOPOLOGY mode should dramatically reduce backward edges vs INDUSTRY mode
    const nodeMap = new Map(atlasNodes.map((n) => [n.id, n]));
    const countBackward = (layout: ReturnType<typeof computeAtlasLayout>) =>
      atlasEdges.filter((e) => {
        const sc = layout.layerColumnMap.get(nodeMap.get(e.source)!.layer_id)!;
        const tc = layout.layerColumnMap.get(nodeMap.get(e.target)!.layer_id)!;
        return sc > tc;
      }).length;

    expect(countBackward(topologyLayout)).toBeLessThan(countBackward(industryLayout));
  });
});
