import { describe, expect, it } from 'vitest';
import { BEGINNER_STEPS } from '../data/beginnerSteps';
import sampleNodes from '../../../data/seed/sample_nodes.json';

describe('BEGINNER_STEPS integrity against sample_nodes.json', () => {
  const nodeById = new Map(sampleNodes.map((n) => [n.node_id, n]));

  it('covers all 8 layers sequentially from step 1 to step 8', () => {
    expect(BEGINNER_STEPS).toHaveLength(8);
    BEGINNER_STEPS.forEach((step, idx) => {
      expect(step.step).toBe(idx + 1);
      expect(step.layerId).toBe(idx + 1);
      expect(step.featuredNodeIds.length).toBeGreaterThanOrEqual(4);
    });
  });

  it('references only valid node_ids existing in sample_nodes.json and belonging to each step layer', () => {
    for (const step of BEGINNER_STEPS) {
      for (const nid of step.featuredNodeIds) {
        const seedNode = nodeById.get(nid);
        expect(seedNode, `Missing node_id in sample_nodes.json: ${nid}`).toBeDefined();
        expect(
          seedNode!.layer_id,
          `Node ${nid} belongs to L${seedNode!.layer_id}, not L${step.layerId}`
        ).toBe(step.layerId);
      }
    }
  });

  it('highlights key v2/P0 chokepoints (Hoya, Ajinomoto, Advantest, Samsung Memory)', () => {
    const allFeatured = new Set(BEGINNER_STEPS.flatMap((s) => s.featuredNodeIds));
    for (const keyNode of [
      'COMP_HOYA',
      'COMP_AJINOMOTO',
      'COMP_ADVANTEST',
      'COMP_SAMSUNG_MEMORY',
      'COMP_TSMC',
      'COMP_ASML',
    ]) {
      expect(allFeatured.has(keyNode), `Expected chokepoint ${keyNode} to be featured in tour`).toBe(
        true
      );
    }
  });
});
