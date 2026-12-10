import { useEffect, useRef } from 'react';
import {
  BOTTLE_CAPACITY_TENTHS,
  GLASS_CAPACITY_TENTHS,
  formatMl,
} from '../engine/rules';
import { LiquidSurface } from '../engine/physics';
import { FLAVORS, type BottleVisibility, type FlavorId, type PlayerSlot, type RoundRecord } from '../engine/types';
import { bottleOutline, liquidLevel, toGravityFrame } from '../utils/bottleLiquid';

export type StageViewMode =
  | 'pouring'
  | 'waiting_opponent'
  | 'revealing';

export interface TableCanvasProps {
  viewMode: StageViewMode;
  activeSlot: PlayerSlot; // which player is currently pouring on screen (p1 or p2)
  localRole: PlayerSlot; // which side is "left" on screen (always p1 left, p2 right in reveal)
  p1Flavor: FlavorId;
  p2Flavor: FlavorId;
  p1Name: string;
  p2Name: string;
  visibility: BottleVisibility;
  isSuddenDeath: boolean;
  /** Current active player's glass pour in tenths of mL */
  activeGlassTenths: number;
  /** Current active player's bottle remaining in tenths of mL */
  activeBottleTenths: number;
  /** Bottle max capacity in tenths of mL (6000 standard/elim, 4800 3P race, 3600 4-5P race) */
  bottleCapacityTenths?: number;
  /** Whether the user is actively holding pour right now */
  isPouring: boolean;
  /** Flow intensity 0..1 */
  flowIntensity: number;
  /** Opponent locked in indicator during pouring/waiting */
  opponentLocked: boolean;
  /** Optional custom divider badge copy (used in Party Mode for X/10 locked in) */
  dividerBadgeTitle?: string;
  dividerBadgeSubtitle?: string;
  /** Reveal record when viewMode === 'revealing' */
  revealRecord: RoundRecord | null;
  /** Triggered when a +DRIP pulse happens so surface splashes */
  dripPulseCount: number;
  /** Whether holding directly on the glass can initiate pouring */
  canPour?: boolean;
  onPourStart?: () => void;
  onPourEnd?: () => void;
  /** Callback when reveal choreography finishes crowning the winner */
  onRevealSettled?: () => void;
}

function easeOutCubic(t: number): number {
  return 1 - Math.pow(1 - Math.max(0, Math.min(1, t)), 3);
}

function easeInOutCubic(t: number): number {
  const x = Math.max(0, Math.min(1, t));
  return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
}

function easeOutBack(t: number): number {
  const x = Math.max(0, Math.min(1, t));
  const c1 = 1.70158;
  const c3 = c1 + 1;
  return 1 + c3 * Math.pow(x - 1, 3) + c1 * Math.pow(x - 1, 2);
}

export function TableCanvas(props: TableCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const propsRef = useRef(props);
  propsRef.current = props;

  const leftSurfaceRef = useRef(new LiquidSurface(28));
  const rightSurfaceRef = useRef(new LiquidSurface(28));
  const glassHitRectRef = useRef<{
    left: number;
    top: number;
    right: number;
    bottom: number;
  } | null>(null);
  const pointerIdRef = useRef<number | null>(null);
  const hoveringGlassRef = useRef(false);
  const stateRef = useRef({
    tilt: 0, // 0..1 bottle tilt
    revealElapsed: 0,
    revealNotified: false,
    lastRevealRound: -1,
    lastDripPulse: 0,
    lastSlidePos: 0,
    ambientTime: 0,
  });

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let rafId = 0;
    let lastTime = performance.now();

    const resize = () => {
      const parent = canvas.parentElement;
      if (!parent) return;
      const rect = parent.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.max(1, Math.floor(rect.width * dpr));
      canvas.height = Math.max(1, Math.floor(rect.height * dpr));
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    resize();
    const ro = new ResizeObserver(resize);
    if (canvas.parentElement) ro.observe(canvas.parentElement);

    const drawStraightGlass = (
      cx: number,
      bottomY: number,
      w: number,
      h: number,
      fillRatio: number,
      flavor: (typeof FLAVORS)[FlavorId],
      surface: LiquidSurface,
      highlightWinner: boolean,
    ) => {
      const left = cx - w / 2;
      const top = bottomY - h;
      const wall = Math.max(3, w * 0.045);
      const baseThickness = Math.max(10, h * 0.065);
      const innerLeft = left + wall;
      const innerW = w - wall * 2;
      const innerBottom = bottomY - baseThickness;
      const innerMaxH = h - baseThickness - 8;

      // Ground contact shadow
      ctx.save();
      const shadowGrad = ctx.createRadialGradient(
        cx,
        bottomY + 4,
        w * 0.1,
        cx,
        bottomY + 4,
        w * 0.72,
      );
      shadowGrad.addColorStop(0, 'rgba(0,0,0,0.62)');
      shadowGrad.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = shadowGrad;
      ctx.beginPath();
      ctx.ellipse(cx, bottomY + 4, w * 0.68, 12, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      // Winner subtle aura behind glass
      if (highlightWinner) {
        ctx.save();
        const aura = ctx.createRadialGradient(
          cx,
          bottomY - h * 0.45,
          w * 0.1,
          cx,
          bottomY - h * 0.45,
          w * 1.15,
        );
        aura.addColorStop(0, flavor.glow);
        aura.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = aura;
        ctx.fillRect(cx - w * 1.2, top - 30, w * 2.4, h + 50);
        ctx.restore();
      }

      // Back glass body tint
      ctx.save();
      const glassBack = ctx.createLinearGradient(left, top, left + w, top);
      glassBack.addColorStop(0, 'rgba(226, 232, 240, 0.14)');
      glassBack.addColorStop(0.2, 'rgba(255, 255, 255, 0.04)');
      glassBack.addColorStop(0.8, 'rgba(255, 255, 255, 0.03)');
      glassBack.addColorStop(1, 'rgba(226, 232, 240, 0.13)');
      ctx.fillStyle = glassBack;
      ctx.beginPath();
      ctx.roundRect(left, top, w, h, [4, 4, 10, 10]);
      ctx.fill();
      ctx.restore();

      // Liquid inside glass
      const clampedFill = Math.max(0, Math.min(0.985, fillRatio));
      const liqH = clampedFill * innerMaxH;
      const surfaceY = innerBottom - liqH;

      if (liqH > 0.8) {
        ctx.save();
        ctx.beginPath();
        ctx.roundRect(innerLeft, top + 2, innerW, innerBottom - top - 2, [
          2,
          2,
          6,
          6,
        ]);
        ctx.clip();

        // Main liquid body with wave surface
        ctx.beginPath();
        ctx.moveTo(innerLeft, innerBottom + 2);
        ctx.lineTo(innerLeft, surfaceY + surface.heights[0]);
        for (let i = 0; i < surface.count; i++) {
          const px = innerLeft + (i / (surface.count - 1)) * innerW;
          const py = surfaceY + surface.heights[i];
          ctx.lineTo(px, py);
        }
        ctx.lineTo(innerLeft + innerW, innerBottom + 2);
        ctx.closePath();

        const liqGrad = ctx.createLinearGradient(
          innerLeft,
          surfaceY,
          innerLeft,
          innerBottom,
        );
        liqGrad.addColorStop(0, flavor.primary);
        liqGrad.addColorStop(0.55, flavor.primary);
        liqGrad.addColorStop(1, flavor.deep);
        ctx.fillStyle = liqGrad;
        ctx.fill();

        // Internal luminous caustic sheen
        const sheenGrad = ctx.createLinearGradient(
          innerLeft,
          surfaceY,
          innerLeft + innerW,
          surfaceY,
        );
        sheenGrad.addColorStop(0, 'rgba(255,255,255,0.22)');
        sheenGrad.addColorStop(0.22, 'rgba(255,255,255,0.02)');
        sheenGrad.addColorStop(0.78, 'rgba(0,0,0,0.08)');
        sheenGrad.addColorStop(1, 'rgba(255,255,255,0.16)');
        ctx.fillStyle = sheenGrad;
        ctx.fill();

        // Meniscus top glow line
        ctx.beginPath();
        for (let i = 0; i < surface.count; i++) {
          const px = innerLeft + (i / (surface.count - 1)) * innerW;
          const py = surfaceY + surface.heights[i];
          if (i === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.strokeStyle = flavor.foam;
        ctx.lineWidth = 2.6;
        ctx.stroke();

        // Rising micro-bubbles
        ctx.fillStyle = 'rgba(255, 255, 255, 0.42)';
        for (const b of surface.bubbles) {
          const bx =
            innerLeft + b.x * innerW + Math.sin(b.wobblePhase) * 2.5;
          const by = innerBottom - b.y * liqH;
          if (by > surfaceY + 3 && by < innerBottom - 3) {
            ctx.beginPath();
            ctx.arc(bx, by, b.r, 0, Math.PI * 2);
            ctx.fill();
          }
        }
        ctx.restore();
      }

      // Splash droplets inside/above glass
      ctx.save();
      for (const d of surface.droplets) {
        ctx.fillStyle = flavor.foam;
        ctx.globalAlpha = d.alpha * 0.85;
        ctx.beginPath();
        ctx.arc(d.x, d.y, d.r, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();

      // Thick glass bottom refraction block
      ctx.save();
      const baseGrad = ctx.createLinearGradient(
        left,
        innerBottom,
        left,
        bottomY,
      );
      baseGrad.addColorStop(0, 'rgba(255,255,255,0.18)');
      baseGrad.addColorStop(0.5, 'rgba(226,232,240,0.28)');
      baseGrad.addColorStop(1, 'rgba(148,163,184,0.16)');
      ctx.fillStyle = baseGrad;
      ctx.beginPath();
      ctx.roundRect(left + 1, innerBottom, w - 2, baseThickness, [
        0,
        0,
        9,
        9,
      ]);
      ctx.fill();

      // Front glass specular vertical reflections
      ctx.fillStyle = 'rgba(255, 255, 255, 0.22)';
      ctx.beginPath();
      ctx.roundRect(left + wall + 4, top + 8, Math.max(4, w * 0.085), h - baseThickness - 14, 4);
      ctx.fill();

      ctx.fillStyle = 'rgba(255, 255, 255, 0.09)';
      ctx.beginPath();
      ctx.roundRect(left + w - wall - 9, top + 12, 3.5, h - baseThickness - 22, 2);
      ctx.fill();

      // Crisp glass outer outline & rim ellipse
      ctx.strokeStyle = highlightWinner
        ? 'rgba(254, 240, 138, 0.92)'
        : 'rgba(226, 232, 240, 0.45)';
      ctx.lineWidth = highlightWinner ? 2.4 : 1.7;
      ctx.beginPath();
      ctx.roundRect(left, top, w, h, [4, 4, 10, 10]);
      ctx.stroke();

      ctx.strokeStyle = 'rgba(255, 255, 255, 0.52)';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(left + 2, top + 1);
      ctx.lineTo(left + w - 2, top + 1);
      ctx.stroke();
      ctx.restore();

      return { surfaceY, innerLeft, innerW, innerBottom, top };
    };

    const drawBottle = (
      x: number,
      y: number,
      scale: number,
      tiltRad: number,
      fillRatio: number,
      flavor: (typeof FLAVORS)[FlavorId],
      capOff: boolean,
      facingLeft: boolean,
    ) => {
      const bw = 72 * scale;
      const bh = 168 * scale;

      ctx.save();
      ctx.translate(x, y);
      if (facingLeft) ctx.scale(-1, 1);
      ctx.rotate(tiltRad);

      // Bottle path centered at (0,0), spout at top (0, -bh/2)
      const traceBottlePath = () => {
        const hw = bw / 2;
        const hh = bh / 2;
        ctx.beginPath();
        // Neck & spout
        ctx.moveTo(-hw * 0.34, -hh);
        ctx.lineTo(hw * 0.34, -hh);
        ctx.lineTo(hw * 0.38, -hh + bh * 0.14);
        // Shoulders
        ctx.quadraticCurveTo(hw * 1.02, -hh + bh * 0.22, hw, -hh + bh * 0.34);
        // Grip waist indent
        ctx.lineTo(hw * 0.9, -hh + bh * 0.56);
        ctx.lineTo(hw, -hh + bh * 0.68);
        // Lower body
        ctx.lineTo(hw, hh - 10 * scale);
        ctx.quadraticCurveTo(hw, hh, hw - 10 * scale, hh);
        ctx.lineTo(-hw + 10 * scale, hh);
        ctx.quadraticCurveTo(-hw, hh, -hw, hh - 10 * scale);
        ctx.lineTo(-hw, -hh + bh * 0.68);
        ctx.lineTo(-hw * 0.9, -hh + bh * 0.56);
        ctx.lineTo(-hw, -hh + bh * 0.34);
        ctx.quadraticCurveTo(-hw * 1.02, -hh + bh * 0.22, -hw * 0.38, -hh + bh * 0.14);
        ctx.closePath();
      };

      // Translucent plastic shell
      traceBottlePath();
      ctx.fillStyle = 'rgba(226, 232, 240, 0.1)';
      ctx.fill();

      // Liquid clipped inside bottle, staying horizontal relative to world gravity!
      const clampedFill = Math.max(0, Math.min(1, fillRatio));
      if (clampedFill > 0.005) {
        ctx.save();
        traceBottlePath();
        ctx.clip();

        // Undo the tilt so the surface is level with the world, and place it
        // where the liquid covers the right share of the bottle at this angle.
        // (A full bottle keeps a little air in the neck.)
        ctx.rotate(-tiltRad);
        const liqLevelY = liquidLevel(
          toGravityFrame(bottleOutline(bw, bh, 10 * scale), tiltRad),
          clampedFill * 0.95,
        );
        const liqGrad = ctx.createLinearGradient(0, liqLevelY, 0, bh);
        liqGrad.addColorStop(0, flavor.primary);
        liqGrad.addColorStop(1, flavor.deep);
        ctx.fillStyle = liqGrad;
        ctx.fillRect(-bh, liqLevelY, bh * 2, bh * 2);

        // Surface sheen line
        ctx.fillStyle = flavor.foam;
        ctx.fillRect(-bh, liqLevelY - 2, bh * 2, 3.5);
        ctx.restore();
      }

      // Label band (classic athletic stripe)
      ctx.save();
      traceBottlePath();
      ctx.clip();
      ctx.fillStyle = 'rgba(11, 14, 21, 0.58)';
      ctx.fillRect(-bw, -bh * 0.07, bw * 2, bh * 0.22);
      ctx.fillStyle = flavor.primary;
      ctx.fillRect(-bw, -bh * 0.07, bw * 2, 3 * scale);
      ctx.fillRect(-bw, bh * 0.15 - 3 * scale, bw * 2, 3 * scale);
      ctx.restore();

      // Bottle highlight & outline
      traceBottlePath();
      ctx.strokeStyle = 'rgba(241, 245, 249, 0.55)';
      ctx.lineWidth = 1.8;
      ctx.stroke();

      // Specular streak
      ctx.fillStyle = 'rgba(255, 255, 255, 0.22)';
      ctx.beginPath();
      ctx.roundRect(-bw * 0.34, -bh * 0.18, bw * 0.13, bh * 0.56, 4);
      ctx.fill();

      // Screw cap if not pouring
      if (!capOff) {
        ctx.fillStyle = flavor.cap;
        ctx.beginPath();
        ctx.roundRect(-bw * 0.22, -bh / 2 - 11 * scale, bw * 0.44, 13 * scale, 3);
        ctx.fill();
        ctx.strokeStyle = 'rgba(255,255,255,0.4)';
        ctx.lineWidth = 1;
        ctx.stroke();
      }

      // Compute world position of bottle spout
      const spoutLocalX = 0;
      const spoutLocalY = -bh / 2;
      const cos = Math.cos(tiltRad);
      const sin = Math.sin(tiltRad);
      const rotX = spoutLocalX * cos - spoutLocalY * sin;
      const rotY = spoutLocalX * sin + spoutLocalY * cos;
      const worldSpoutX = x + (facingLeft ? -rotX : rotX);
      const worldSpoutY = y + rotY;

      ctx.restore();
      return { spoutX: worldSpoutX, spoutY: worldSpoutY };
    };

    const drawDivider = (
      cx: number,
      tableY: number,
      stageH: number,
      liftProgress: number,
      opponentLocked: boolean,
      showOpponentStatus: boolean,
      badgeTitle?: string,
      badgeSubtitle?: string,
    ) => {
      const divW = 22;
      const divH = Math.min(stageH * 0.78, 340);
      const liftOffset = easeOutBack(liftProgress) * (divH + 120);
      const topY = tableY - divH + 6 - liftOffset;

      if (topY + divH < -40) return;

      ctx.save();
      // Ground shadow when resting on table
      if (liftProgress < 0.35) {
        ctx.fillStyle = `rgba(0,0,0,${0.48 * (1 - liftProgress / 0.35)})`;
        ctx.beginPath();
        ctx.ellipse(cx, tableY + 4, 24, 7, 0, 0, Math.PI * 2);
        ctx.fill();
      }

      // Matte charcoal divider panel
      const grad = ctx.createLinearGradient(cx - divW / 2, topY, cx + divW / 2, topY);
      grad.addColorStop(0, '#334155');
      grad.addColorStop(0.35, '#1e293b');
      grad.addColorStop(0.7, '#0f172a');
      grad.addColorStop(1, '#475569');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.roundRect(cx - divW / 2, topY, divW, divH, [6, 6, 2, 2]);
      ctx.fill();

      ctx.strokeStyle = 'rgba(226, 232, 240, 0.35)';
      ctx.lineWidth = 1.4;
      ctx.stroke();

      // Top grip handle
      ctx.fillStyle = '#fbbf24';
      ctx.beginPath();
      ctx.roundRect(cx - 16, topY - 8, 32, 8, [4, 4, 0, 0]);
      ctx.fill();

      // Vertical studio accent stripe
      ctx.fillStyle = 'rgba(251, 191, 36, 0.45)';
      ctx.fillRect(cx - 1.5, topY + 24, 3, divH - 48);

      // Opponent blind status badge on far side during pouring
      if (showOpponentStatus && liftProgress < 0.05) {
        const badgeX = cx + 22;
        const badgeY = tableY - divH * 0.56;
        ctx.fillStyle = 'rgba(11, 14, 21, 0.86)';
        ctx.strokeStyle = opponentLocked
          ? 'rgba(34, 197, 94, 0.65)'
          : 'rgba(148, 163, 184, 0.35)';
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.roundRect(badgeX, badgeY - 22, 136, 44, 12);
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = opponentLocked ? '#86efac' : '#cbd5e1';
        ctx.font = '700 12px "DM Sans", sans-serif';
        ctx.textAlign = 'left';
        ctx.fillText(
          badgeTitle ?? (opponentLocked ? '✓ LOCKED IN' : '🎧 BLIND SIDE'),
          badgeX + 12,
          badgeY - 2,
        );
        ctx.fillStyle = '#6e7f98';
        ctx.font = '500 10px "DM Sans", sans-serif';
        ctx.fillText(
          badgeSubtitle ??
            (opponentLocked ? 'Ready for reveal' : 'Audio & view blocked'),
          badgeX + 12,
          badgeY + 14,
        );
      }
      ctx.restore();
    };

    const render = (now: number) => {
      const dt = Math.min(0.05, (now - lastTime) / 1000);
      lastTime = now;

      const p = propsRef.current;
      const st = stateRef.current;
      st.ambientTime += dt;

      const rect = canvas.getBoundingClientRect();
      const W = rect.width;
      const H = rect.height;

      // Handle drip pulse splash
      if (p.dripPulseCount !== st.lastDripPulse) {
        st.lastDripPulse = p.dripPulseCount;
        leftSurfaceRef.current.splash(0.5, 95);
      }

      // Reset reveal timer when entering reveal for a new round
      if (p.viewMode === 'revealing' && p.revealRecord) {
        const key = p.revealRecord.roundNumber * 100 + p.revealRecord.p1Pour;
        if (st.lastRevealRound !== key) {
          st.lastRevealRound = key;
          st.revealElapsed = 0;
          st.revealNotified = false;
          st.lastSlidePos = 0;
          leftSurfaceRef.current.splash(0.5, 55);
          rightSurfaceRef.current.splash(0.5, 55);
        }
        st.revealElapsed += dt;
      } else {
        st.revealElapsed = 0;
        st.revealNotified = false;
        st.lastRevealRound = -1;
      }

      // Smooth bottle tilt inertia
      const targetTilt = p.viewMode === 'pouring' && p.isPouring ? 1 : 0;
      const tiltSpeed = targetTilt > st.tilt ? 5.2 : 6.4;
      st.tilt += (targetTilt - st.tilt) * Math.min(1, dt * tiltSpeed);

      // Step spring-wave surfaces
      const activeGlassCap = p.isSuddenDeath
        ? Math.max(GLASS_CAPACITY_TENTHS, p.activeGlassTenths)
        : GLASS_CAPACITY_TENTHS;
      const activeFill = p.activeGlassTenths / activeGlassCap;
      const revealCap = p.revealRecord
        ? Math.max(
            GLASS_CAPACITY_TENTHS,
            p.revealRecord.p1Pour,
            p.revealRecord.p2Pour,
          )
        : GLASS_CAPACITY_TENTHS;
      const revLeftFill = p.revealRecord
        ? p.revealRecord.p1Pour / revealCap
        : activeFill;
      const revRightFill = p.revealRecord
        ? p.revealRecord.p2Pour / revealCap
        : 0;

      leftSurfaceRef.current.step(
        dt,
        p.viewMode === 'revealing' ? revLeftFill : activeFill,
      );
      rightSurfaceRef.current.step(dt, revRightFill);

      // Clear & draw studio spotlight + physical tabletop
      ctx.clearRect(0, 0, W, H);
      const tableY = H * 0.84;

      // Overhead studio spotlight cone
      const spot = ctx.createRadialGradient(
        W * 0.5,
        -H * 0.1,
        20,
        W * 0.5,
        tableY * 0.55,
        Math.max(W, H) * 0.72,
      );
      spot.addColorStop(
        0,
        p.isSuddenDeath
          ? 'rgba(255, 59, 92, 0.16)'
          : 'rgba(251, 191, 36, 0.11)',
      );
      spot.addColorStop(0.55, 'rgba(30, 41, 59, 0.08)');
      spot.addColorStop(1, 'rgba(11, 14, 21, 0)');
      ctx.fillStyle = spot;
      ctx.fillRect(0, 0, W, H);

      // Tabletop surface
      const tableGrad = ctx.createLinearGradient(0, tableY - 22, 0, H);
      tableGrad.addColorStop(0, '#222938');
      tableGrad.addColorStop(0.16, '#181d28');
      tableGrad.addColorStop(1, '#0d1017');
      ctx.fillStyle = tableGrad;
      ctx.fillRect(0, tableY - 18, W, H - tableY + 22);

      // Table edge specular bevel
      ctx.strokeStyle = 'rgba(226, 232, 240, 0.18)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(0, tableY - 18);
      ctx.lineTo(W, tableY - 18);
      ctx.stroke();

      const scale = Math.max(0.65, Math.min(1.12, Math.min(W / 680, H / 440)));
      const glassW = 92 * scale;
      const glassH = 228 * scale;

      if (p.viewMode === 'pouring' || p.viewMode === 'waiting_opponent') {
        const activeFlavor =
          p.activeSlot === 'p1' ? FLAVORS[p.p1Flavor] : FLAVORS[p.p2Flavor];
        const glassX = W < 540 ? W * 0.42 : W * 0.44;
        const dividerX = W < 540 ? W * 0.76 : W * 0.68;

        // Track interactive glass hit-box with generous 18px touch padding
        if (p.viewMode === 'pouring' && !p.isSuddenDeath && p.canPour) {
          glassHitRectRef.current = {
            left: glassX - glassW / 2 - 18,
            top: tableY - glassH - 18,
            right: glassX + glassW / 2 + 18,
            bottom: tableY + 18,
          };
        } else {
          glassHitRectRef.current = null;
        }

        // Draw active player's glass (subtle luminous highlight when hovering/holding on glass)
        const glassGeom = drawStraightGlass(
          glassX,
          tableY,
          glassW,
          glassH,
          activeFill,
          activeFlavor,
          leftSurfaceRef.current,
          Boolean(
            p.viewMode === 'pouring' &&
              p.canPour &&
              (hoveringGlassRef.current || pointerIdRef.current !== null),
          ),
        );

        // Draw active player's bottle (positioned upper-left of glass, tilting smoothly over rim)
        const bottleRestX = glassX - 108 * scale;
        const bottleRestY = tableY - 88 * scale;
        const bottlePourX = glassX - 54 * scale;
        const bottlePourY = glassGeom.top - 58 * scale;

        const bx = bottleRestX + (bottlePourX - bottleRestX) * st.tilt;
        const by = bottleRestY + (bottlePourY - bottleRestY) * st.tilt;
        const tiltRad = st.tilt * 1.72; // ~98 degrees

        const bottleCap = p.bottleCapacityTenths ?? BOTTLE_CAPACITY_TENTHS;
        const bottleFill = p.activeBottleTenths / bottleCap;
        const { spoutX, spoutY } = drawBottle(
          bx,
          by,
          scale,
          tiltRad,
          bottleFill,
          activeFlavor,
          st.tilt > 0.12,
          false,
        );

        // Draw parabolic pouring stream when tilted and liquid flowing
        if (st.tilt > 0.35 && p.flowIntensity > 0.02 && p.activeBottleTenths > 0) {
          const glug = 1 + Math.sin(st.ambientTime * 28) * 0.16;
          const streamW = Math.max(3, (5 + p.flowIntensity * 6.5) * scale * glug);
          const impactX = glassX - 4 * scale;
          const impactY = Math.min(glassGeom.innerBottom - 2, glassGeom.surfaceY + 2);

          ctx.save();
          ctx.beginPath();
          ctx.moveTo(spoutX, spoutY);
          ctx.quadraticCurveTo(
            impactX - 4 * scale,
            spoutY + 14 * scale,
            impactX,
            impactY,
          );
          ctx.strokeStyle = activeFlavor.primary;
          ctx.lineWidth = streamW;
          ctx.lineCap = 'round';
          ctx.stroke();

          // Bright highlight core inside stream
          ctx.strokeStyle = activeFlavor.foam;
          ctx.lineWidth = streamW * 0.38;
          ctx.stroke();
          ctx.restore();

          // Inject impact wave & droplets
          leftSurfaceRef.current.splash(
            0.47,
            (18 + p.flowIntensity * 34) * glug,
          );
          leftSurfaceRef.current.spawnImpactParticles(
            impactX,
            impactY,
            0.6 + p.flowIntensity * 0.7,
            glassW,
          );
        }

        // Subtle mL graduation ticks along the active glass (100, 200, 300 mL)
        if (!p.isSuddenDeath) {
          ctx.save();
          const tickRight = glassX + glassW / 2 + 4;
          const innerH = glassGeom.innerBottom - (glassGeom.top + 8);
          ctx.font = `600 ${Math.round(9 * scale)}px "JetBrains Mono", monospace`;
          ctx.textAlign = 'left';
          [
            [1 / 3, '100'],
            [2 / 3, '200'],
            [1, '300'],
          ].forEach(([frac, label]) => {
            const ty = glassGeom.innerBottom - (frac as number) * innerH;
            ctx.strokeStyle = 'rgba(226, 232, 240, 0.28)';
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(glassX + glassW / 2 - 7, ty);
            ctx.lineTo(tickRight, ty);
            ctx.stroke();
            ctx.fillStyle = 'rgba(148, 163, 184, 0.65)';
            ctx.fillText(label as string, tickRight + 3, ty + 3);
          });
          ctx.restore();
        }

        // Bottle & glass visual labels + live exact mL readouts
        ctx.save();
        ctx.fillStyle = '#94a3b8';
        ctx.font = `700 ${Math.round(11 * scale)}px "DM Sans", sans-serif`;
        ctx.textAlign = 'center';
        ctx.fillText(
          p.activeBottleTenths <= 0 ? 'BOTTLE EMPTY' : 'YOUR BOTTLE',
          bottleRestX,
          tableY + 18,
        );
        ctx.fillText('YOUR GLASS', glassX, tableY + 18);

        ctx.font = `700 ${Math.round(12 * scale)}px "JetBrains Mono", monospace`;
        ctx.fillStyle =
          p.activeBottleTenths <= 0
            ? '#ff3b5c'
            : p.activeBottleTenths < 1200
              ? '#fbbf24'
              : activeFlavor.foam;
        ctx.fillText(
          formatMl(p.activeBottleTenths),
          bottleRestX,
          tableY + 34,
        );

        const glassCapped =
          !p.isSuddenDeath && p.activeGlassTenths >= GLASS_CAPACITY_TENTHS;
        ctx.fillStyle = glassCapped ? '#fbbf24' : activeFlavor.foam;
        ctx.fillText(
          glassCapped
            ? `${formatMl(p.activeGlassTenths)} MAX`
            : formatMl(p.activeGlassTenths),
          glassX,
          tableY + 34,
        );
        ctx.restore();

        // Draw opaque tabletop divider on the right
        drawDivider(
          dividerX,
          tableY,
          H,
          0,
          p.opponentLocked,
          W >= 420,
          p.dividerBadgeTitle,
          p.dividerBadgeSubtitle,
        );
      } else if (p.viewMode === 'revealing' && p.revealRecord) {
        glassHitRectRef.current = null;
        const rec = p.revealRecord;
        const leftFlavor = FLAVORS[p.p1Flavor];
        const rightFlavor = FLAVORS[p.p2Flavor];

        // Reveal choreography timeline:
        // 0.00 - 0.70s: Divider lifts straight up!
        // 0.70 - 1.55s: If close call, glasses physically slide directly side-by-side!
        // 1.55 - 2.15s: Laser-level comparison hairline sweeps down (if close call)
        // > settleTime: Winner glow & margin readout
        const liftProgress = Math.min(1, st.revealElapsed / 0.68);
        const slideProgress = rec.isCloseCall
          ? easeInOutCubic((st.revealElapsed - 0.72) / 0.75)
          : 0;
        const caliperProgress = rec.isCloseCall
          ? easeOutCubic((st.revealElapsed - 1.48) / 0.55)
          : 0;
        const settleTime = rec.isCloseCall ? 2.1 : 0.85;
        const settled = st.revealElapsed >= settleTime;

        if (settled && !st.revealNotified) {
          st.revealNotified = true;
          p.onRevealSettled?.();
        }

        // Apply lateral slosh impulse as glasses slide together!
        const slideDelta = slideProgress - st.lastSlidePos;
        st.lastSlidePos = slideProgress;
        if (Math.abs(slideDelta) > 0.001) {
          leftSurfaceRef.current.applyLateralSlosh(slideDelta * 260);
          rightSurfaceRef.current.applyLateralSlosh(-slideDelta * 260);
        }

        const baseSep = Math.min(W * 0.22, 148 * scale);
        const closeSep = glassW * 0.56; // physically side-by-side!
        const sep = baseSep + (closeSep - baseSep) * slideProgress;

        const leftX = W * 0.5 - sep;
        const rightX = W * 0.5 + sep;

        // Visible Bottles mode: show both bottles sitting on the table flanking the glasses!
        if (p.visibility === 'visible' && liftProgress > 0.25) {
          const bAlpha = Math.min(1, (liftProgress - 0.25) / 0.4);
          ctx.save();
          ctx.globalAlpha = bAlpha * 0.92;
          const flankOffset = Math.min(W * 0.41, baseSep + 118 * scale);
          drawBottle(
            W * 0.5 - flankOffset,
            tableY - 76 * scale,
            scale * 0.82,
            0,
            rec.p1RemainingAfter / BOTTLE_CAPACITY_TENTHS,
            leftFlavor,
            false,
            false,
          );
          drawBottle(
            W * 0.5 + flankOffset,
            tableY - 76 * scale,
            scale * 0.82,
            0,
            rec.p2RemainingAfter / BOTTLE_CAPACITY_TENTHS,
            rightFlavor,
            false,
            true,
          );
          ctx.restore();
        }

        const leftGeom = drawStraightGlass(
          leftX,
          tableY,
          glassW,
          glassH,
          revLeftFill,
          leftFlavor,
          leftSurfaceRef.current,
          settled && rec.outcome === 'p1',
        );

        const rightGeom = drawStraightGlass(
          rightX,
          tableY,
          glassW,
          glassH,
          revRightFill,
          rightFlavor,
          rightSurfaceRef.current,
          settled && rec.outcome === 'p2',
        );

        // Close-call studio laser-level comparison line sweeping down to highest meniscus
        if (rec.isCloseCall && caliperProgress > 0) {
          const targetY = Math.min(leftGeom.surfaceY, rightGeom.surfaceY);
          const sweepY =
            leftGeom.top - 16 + (targetY - (leftGeom.top - 16)) * caliperProgress;
          ctx.save();
          ctx.strokeStyle = '#fbbf24';
          ctx.lineWidth = 2;
          ctx.setLineDash([6, 4]);
          ctx.beginPath();
          ctx.moveTo(leftX - glassW * 0.7, sweepY);
          ctx.lineTo(rightX + glassW * 0.7, sweepY);
          ctx.stroke();
          ctx.setLineDash([]);
          ctx.fillStyle = '#fbbf24';
          ctx.beginPath();
          ctx.arc(leftX - glassW * 0.7, sweepY, 3.5, 0, Math.PI * 2);
          ctx.arc(rightX + glassW * 0.7, sweepY, 3.5, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        }

        // Player labels & post-settle measurement tags
        ctx.save();
        ctx.textAlign = 'center';
        ctx.font = `700 ${Math.round(13 * scale)}px "DM Sans", sans-serif`;
        ctx.fillStyle = '#e2e8f0';
        ctx.fillText(p.p1Name, leftX, tableY + 22);
        ctx.fillText(p.p2Name, rightX, tableY + 22);

        if (settled) {
          ctx.font = `700 ${Math.round(12 * scale)}px "JetBrains Mono", monospace`;
          ctx.fillStyle = leftFlavor.foam;
          ctx.fillText(formatMl(rec.p1Pour), leftX, tableY + 38);
          ctx.fillStyle = rightFlavor.foam;
          ctx.fillText(formatMl(rec.p2Pour), rightX, tableY + 38);
        }
        ctx.restore();

        // Divider lifting straight up in the center!
        drawDivider(W * 0.5, tableY, H, liftProgress, true, false);
      }

      rafId = requestAnimationFrame(render);
    };

    rafId = requestAnimationFrame(render);

    return () => {
      cancelAnimationFrame(rafId);
      ro.disconnect();
    };
  }, []);

  const isPointInGlass = (clientX: number, clientY: number): boolean => {
    const canvas = canvasRef.current;
    const hit = glassHitRectRef.current;
    if (!canvas || !hit) return false;
    const rect = canvas.getBoundingClientRect();
    const x = clientX - rect.left;
    const y = clientY - rect.top;
    return x >= hit.left && x <= hit.right && y >= hit.top && y <= hit.bottom;
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!props.canPour || !isPointInGlass(e.clientX, e.clientY)) return;
    e.preventDefault();
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // ignore synthetic events
    }
    pointerIdRef.current = e.pointerId;
    e.currentTarget.style.cursor = 'grabbing';
    props.onPourStart?.();
  };

  const handlePointerRelease = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (pointerIdRef.current === null) return;
    try {
      if (e.currentTarget.hasPointerCapture(pointerIdRef.current)) {
        e.currentTarget.releasePointerCapture(pointerIdRef.current);
      }
    } catch {
      // ignore
    }
    pointerIdRef.current = null;
    e.currentTarget.style.cursor =
      hoveringGlassRef.current && props.canPour ? 'pointer' : 'default';
    props.onPourEnd?.();
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const over = isPointInGlass(e.clientX, e.clientY);
    hoveringGlassRef.current = over;
    if (pointerIdRef.current !== null) {
      e.currentTarget.style.cursor = 'grabbing';
    } else if (over && props.canPour) {
      e.currentTarget.style.cursor = 'pointer';
    } else {
      e.currentTarget.style.cursor = 'default';
    }
  };

  const handlePointerLeave = (e: React.PointerEvent<HTMLCanvasElement>) => {
    hoveringGlassRef.current = false;
    if (pointerIdRef.current === null) {
      e.currentTarget.style.cursor = 'default';
    }
  };

  return (
    <canvas
      ref={canvasRef}
      className="table-canvas"
      aria-label="Pour Off tabletop arena showing bottles, glasses, and divider"
      onPointerDown={handlePointerDown}
      onPointerUp={handlePointerRelease}
      onPointerCancel={handlePointerRelease}
      onLostPointerCapture={handlePointerRelease}
      onPointerMove={handlePointerMove}
      onPointerLeave={handlePointerLeave}
      onContextMenu={(e) => e.preventDefault()}
    />
  );
}
