import { describe, expect, it } from 'vitest';
import {
  LAYER_CAREER_PROFILES,
  MAJOR_CATEGORIES,
  MajorCategory,
  getMajorRoleLabel,
} from '../data/careerData';

describe('careerData integrity', () => {
  const allMajors = Object.keys(MAJOR_CATEGORIES) as MajorCategory[];

  it('defines all 8 cross-disciplinary majors spanning STEM and HUMANITIES_BIZ', () => {
    expect(allMajors).toHaveLength(8);
    const stem = allMajors.filter((m) => MAJOR_CATEGORIES[m].group === 'STEM');
    const biz = allMajors.filter((m) => MAJOR_CATEGORIES[m].group === 'HUMANITIES_BIZ');
    expect(stem).toHaveLength(4);
    expect(biz).toHaveLength(4);
  });

  it('returns non-empty role labels for every major × layer (8×8) and safe fallback for out-of-range layer', () => {
    for (const major of allMajors) {
      for (let layerId = 1; layerId <= 8; layerId++) {
        const label = getMajorRoleLabel(major, layerId);
        expect(label.length).toBeGreaterThan(0);
        expect(label).not.toBe('半導體專業職位');
      }
    }
    expect(getMajorRoleLabel('EE_CS', 99)).toBe('半導體專業職位');
  });

  it('covers all 8 supply chain layers with representative roles and skills', () => {
    for (let layerId = 1; layerId <= 8; layerId++) {
      const profile = LAYER_CAREER_PROFILES[layerId];
      expect(profile).toBeDefined();
      expect(profile.layerId).toBe(layerId);
      expect(profile.representativeRoles.length).toBeGreaterThanOrEqual(4);
      for (const role of profile.representativeRoles) {
        expect(role.title.length).toBeGreaterThan(0);
        expect(role.requiredSkills.length).toBeGreaterThanOrEqual(3);
      }
    }
  });
});
