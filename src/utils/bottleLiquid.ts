/**
 * Geometry for drawing liquid inside a tilted bottle.
 *
 * The liquid surface is always level with the world. Its height is chosen
 * so the liquid covers `fill` of the bottle's (2D) area, whatever the
 * tilt — so a quarter-full bottle lying on its side still shows a quarter
 * of its body wet, as a real one would.
 */

export type Pt = readonly [number, number];

function quadPoints(p0: Pt, c: Pt, p1: Pt, steps: number): Pt[] {
  const out: Pt[] = [];
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const u = 1 - t;
    out.push([
      u * u * p0[0] + 2 * u * t * c[0] + t * t * p1[0],
      u * u * p0[1] + 2 * u * t * c[1] + t * t * p1[1],
    ]);
  }
  return out;
}

/**
 * Outline of the bottle in its own frame (centre at 0,0, spout at
 * y = -bh/2). Must match the path TableCanvas draws.
 */
export function bottleOutline(bw: number, bh: number, corner: number): Pt[] {
  const hw = bw / 2;
  const hh = bh / 2;
  const pts: Pt[] = [
    [-hw * 0.34, -hh],
    [hw * 0.34, -hh],
    [hw * 0.38, -hh + bh * 0.14],
  ];
  pts.push(...quadPoints(pts[2], [hw * 1.02, -hh + bh * 0.22], [hw, -hh + bh * 0.34], 8));
  pts.push([hw * 0.9, -hh + bh * 0.56], [hw, -hh + bh * 0.68], [hw, hh - corner]);
  pts.push(...quadPoints([hw, hh - corner], [hw, hh], [hw - corner, hh], 4));
  pts.push([-hw + corner, hh]);
  pts.push(...quadPoints([-hw + corner, hh], [-hw, hh], [-hw, hh - corner], 4));
  pts.push([-hw, -hh + bh * 0.68], [-hw * 0.9, -hh + bh * 0.56], [-hw, -hh + bh * 0.34]);
  pts.push(
    ...quadPoints([-hw, -hh + bh * 0.34], [-hw * 1.02, -hh + bh * 0.22], [-hw * 0.38, -hh + bh * 0.14], 8),
  );
  return pts;
}

function polygonArea(pts: Pt[]): number {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x1, y1] = pts[i];
    const [x2, y2] = pts[(i + 1) % pts.length];
    a += x1 * y2 - x2 * y1;
  }
  return Math.abs(a) / 2;
}

/** Part of a polygon with y >= level (canvas y points down). */
function clipBelow(pts: Pt[], level: number): Pt[] {
  const out: Pt[] = [];
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    const aIn = a[1] >= level;
    const bIn = b[1] >= level;
    if (aIn) out.push(a);
    if (aIn !== bIn) {
      const t = (level - a[1]) / (b[1] - a[1]);
      out.push([a[0] + (b[0] - a[0]) * t, level]);
    }
  }
  return out;
}

/** Outline rotated into the gravity frame of a bottle drawn with ctx.rotate(tiltRad). */
export function toGravityFrame(outline: Pt[], tiltRad: number): Pt[] {
  const c = Math.cos(tiltRad);
  const s = Math.sin(tiltRad);
  return outline.map(([x, y]) => [x * c - y * s, x * s + y * c] as const);
}

/**
 * Height of the liquid surface in the gravity frame (y down, origin at the
 * bottle centre) such that the liquid covers `fill` (0..1) of the bottle.
 */
export function liquidLevel(gravityOutline: Pt[], fill: number): number {
  const total = polygonArea(gravityOutline);
  const target = Math.max(0, Math.min(1, fill)) * total;
  let top = Infinity;
  let bottom = -Infinity;
  for (const [, y] of gravityOutline) {
    top = Math.min(top, y);
    bottom = Math.max(bottom, y);
  }
  let lo = top; // everything below → full
  let hi = bottom; // nothing below → empty
  for (let i = 0; i < 24; i++) {
    const mid = (lo + hi) / 2;
    if (polygonArea(clipBelow(gravityOutline, mid)) > target) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

/** Fraction of the bottle's area below `level` (for tests). */
export function fillBelow(gravityOutline: Pt[], level: number): number {
  return polygonArea(clipBelow(gravityOutline, level)) / polygonArea(gravityOutline);
}
