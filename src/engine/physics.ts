/**
 * 2D tactile liquid simulation for POUR OFF:
 * - 28-node 1D spring-wave glass liquid surface
 * - Splash droplets & rising micro-bubbles
 * - Bottle tilt & glug inertia
 */

export interface Droplet {
  x: number;
  y: number;
  vx: number;
  vy: number;
  r: number;
  alpha: number;
  life: number;
}

export interface Bubble {
  x: number; // normalized 0..1 across glass width
  y: number; // normalized 0..1 of liquid height (0 = bottom, 1 = surface)
  r: number;
  speed: number;
  wobblePhase: number;
}

export class LiquidSurface {
  readonly count: number;
  readonly heights: Float32Array;
  readonly velocities: Float32Array;
  readonly leftDeltas: Float32Array;
  readonly rightDeltas: Float32Array;
  bubbles: Bubble[] = [];
  droplets: Droplet[] = [];

  constructor(count = 28) {
    this.count = count;
    this.heights = new Float32Array(count);
    this.velocities = new Float32Array(count);
    this.leftDeltas = new Float32Array(count);
    this.rightDeltas = new Float32Array(count);
  }

  reset() {
    this.heights.fill(0);
    this.velocities.fill(0);
    this.bubbles = [];
    this.droplets = [];
  }

  /** Inject splash impulse at normalized horizontal position 0..1 */
  splash(normX: number, force: number) {
    const idx = Math.max(
      1,
      Math.min(this.count - 2, Math.round(normX * (this.count - 1))),
    );
    this.velocities[idx] += force;
    this.velocities[idx - 1] += force * 0.5;
    this.velocities[idx + 1] += force * 0.5;
  }

  /** Apply lateral acceleration tilt (e.g. when close-call glasses slide together) */
  applyLateralSlosh(accel: number) {
    for (let i = 0; i < this.count; i++) {
      const offset = (i / (this.count - 1) - 0.5) * 2; // -1..1
      this.velocities[i] += offset * accel;
    }
  }

  spawnImpactParticles(
    impactX: number,
    impactY: number,
    intensity: number,
    glassWidth: number,
  ) {
    const count = Math.min(4, Math.max(1, Math.round(intensity * 2.5)));
    for (let i = 0; i < count; i++) {
      if (this.droplets.length > 48) break;
      this.droplets.push({
        x: impactX + (Math.random() - 0.5) * 10,
        y: impactY,
        vx: (Math.random() - 0.5) * 90 * intensity,
        vy: -(45 + Math.random() * 85) * intensity,
        r: 1.5 + Math.random() * 2.2,
        alpha: 0.9,
        life: 0.45 + Math.random() * 0.3,
      });
    }

    if (this.bubbles.length < 24 && Math.random() < 0.55) {
      const normX = Math.max(
        0.1,
        Math.min(0.9, 0.5 + ((Math.random() - 0.5) * 26) / Math.max(40, glassWidth)),
      );
      this.bubbles.push({
        x: normX,
        y: 0.08 + Math.random() * 0.45,
        r: 1.2 + Math.random() * 2.6,
        speed: 0.25 + Math.random() * 0.45,
        wobblePhase: Math.random() * Math.PI * 2,
      });
    }
  }

  step(dt: number, fillRatio: number) {
    const clampedDt = Math.min(dt, 0.033);
    const tension = 160;
    const damping = 4.6;
    const spread = 0.22;

    for (let i = 0; i < this.count; i++) {
      const acc = -tension * this.heights[i] - damping * this.velocities[i];
      this.velocities[i] += acc * clampedDt;
      this.heights[i] += this.velocities[i] * clampedDt;
    }

    for (let pass = 0; pass < 3; pass++) {
      for (let i = 0; i < this.count; i++) {
        if (i > 0) {
          this.leftDeltas[i] = spread * (this.heights[i] - this.heights[i - 1]);
          this.velocities[i - 1] += this.leftDeltas[i];
        }
        if (i < this.count - 1) {
          this.rightDeltas[i] =
            spread * (this.heights[i] - this.heights[i + 1]);
          this.velocities[i + 1] += this.rightDeltas[i];
        }
      }
      for (let i = 0; i < this.count; i++) {
        if (i > 0) this.heights[i - 1] += this.leftDeltas[i] * 0.25;
        if (i < this.count - 1) this.heights[i + 1] += this.rightDeltas[i] * 0.25;
      }
    }

    // Update bubbles
    if (fillRatio > 0.04) {
      for (let i = this.bubbles.length - 1; i >= 0; i--) {
        const b = this.bubbles[i];
        b.y += b.speed * clampedDt;
        b.wobblePhase += clampedDt * 5;
        if (b.y >= 0.96) {
          this.bubbles.splice(i, 1);
        }
      }
    } else {
      this.bubbles = [];
    }

    // Update splash droplets
    for (let i = this.droplets.length - 1; i >= 0; i--) {
      const d = this.droplets[i];
      d.vy += 420 * clampedDt;
      d.x += d.vx * clampedDt;
      d.y += d.vy * clampedDt;
      d.life -= clampedDt;
      d.alpha = Math.max(0, Math.min(1, d.life * 2));
      if (d.life <= 0) {
        this.droplets.splice(i, 1);
      }
    }
  }
}
