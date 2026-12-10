import { describe, expect, it } from 'vitest';
import { bottleOutline, fillBelow, liquidLevel, toGravityFrame } from '../bottleLiquid';

const outline = bottleOutline(72, 168, 10);
const POUR_TILT = 1.72; // fully tipped, as in TableCanvas

describe('bottle liquid level', () => {
  it('covers the requested share of the bottle at any tilt', () => {
    for (const tilt of [0, 0.6, 1.2, Math.PI / 2, POUR_TILT]) {
      const g = toGravityFrame(outline, tilt);
      for (const fill of [0.05, 0.25, 0.5, 0.9]) {
        expect(fillBelow(g, liquidLevel(g, fill))).toBeCloseTo(fill, 3);
      }
    }
  });

  it('keeps a quarter-full bottle visibly wet when tipped on its side', () => {
    const g = toGravityFrame(outline, POUR_TILT);
    const bottomEdge = Math.max(...g.map(([, y]) => y));
    const level = liquidLevel(g, 0.25);
    // Liquid depth is a real fraction of the sideways bottle's ~72-unit height.
    expect(bottomEdge - level).toBeGreaterThan(15);
  });

  it('rises as the bottle fills and spans the full range', () => {
    const g = toGravityFrame(outline, 0);
    expect(liquidLevel(g, 0.1)).toBeGreaterThan(liquidLevel(g, 0.6));
    expect(liquidLevel(g, 0)).toBeCloseTo(84, 0);
    expect(liquidLevel(g, 1)).toBeCloseTo(-84, 0);
  });
});
