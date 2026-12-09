import { useCallback, useEffect, useRef, useState } from 'react';
import { BOTTLE_CAPACITY_TENTHS, GLASS_CAPACITY_TENTHS } from '../engine/rules';
import { soundEngine } from '../engine/audio';

const POUR_RATE_TENTHS_PER_SEC = 980; // ~98 mL/s full glug stream
const DRIP_AMOUNT_TENTHS = 25; // 2.5 mL precision drip

/**
 * The tactile pour: a 60fps loop moving liquid from the bottle to the glass
 * while the player holds, plus drip / dump-all / lock-in helpers. Shared by
 * every game mode; callers decide *when* pouring is allowed.
 */
export function usePourLoop() {
  const [glassTenths, setGlassTenths] = useState(0);
  const [bottleTenths, setBottleTenths] = useState(BOTTLE_CAPACITY_TENTHS);
  const [isPouring, setIsPouring] = useState(false);
  const [flowIntensity, setFlowIntensity] = useState(0);
  const [dripPulseCount, setDripPulseCount] = useState(0);

  const isPouringRef = useRef(false);
  const startRoundBottleRef = useRef(BOTTLE_CAPACITY_TENTHS);
  const maxGlassForTurnRef = useRef(GLASS_CAPACITY_TENTHS);
  const glassRef = useRef(0);
  const bottleRef = useRef(BOTTLE_CAPACITY_TENTHS);
  const flowRef = useRef(0);
  const dumpingAllRef = useRef(false);

  const resetPourBuffer = useCallback((rem: number, suddenDeath = false) => {
    isPouringRef.current = false;
    dumpingAllRef.current = false;
    flowRef.current = 0;
    startRoundBottleRef.current = rem;
    maxGlassForTurnRef.current = suddenDeath
      ? rem
      : Math.min(rem, GLASS_CAPACITY_TENTHS);
    glassRef.current = 0;
    bottleRef.current = rem;
    setIsPouring(false);
    setFlowIntensity(0);
    setGlassTenths(0);
    setBottleTenths(rem);
    soundEngine.stopPour();
  }, []);

  // 60fps tactile pouring loop with inertia tail
  useEffect(() => {
    let raf = 0;
    let last = performance.now();

    const tick = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;

      const activeDump = dumpingAllRef.current;
      const pouring = isPouringRef.current || activeDump;
      const maxAllowed = activeDump
        ? startRoundBottleRef.current
        : maxGlassForTurnRef.current;
      const roomLeft = Math.max(0, maxAllowed - glassRef.current);

      if (pouring && bottleRef.current > 0 && roomLeft > 0) {
        // Ramp flow smoothly up to 1.0 (faster when dumping all in 4-4)
        const ramp = activeDump ? 9.0 : 4.5;
        flowRef.current = Math.min(1, flowRef.current + dt * ramp);
      } else {
        // Brief inertial stream tail as bottle tilts back upright (~140ms)
        flowRef.current = Math.max(0, flowRef.current - dt * 7.5);
      }

      if (flowRef.current > 0.02 && bottleRef.current > 0 && roomLeft > 0) {
        const speedMult = activeDump ? 2.4 : 1.0;
        const glugMod = 1 + Math.sin(now * 0.024) * 0.12;
        const delta = Math.min(
          roomLeft,
          bottleRef.current,
          POUR_RATE_TENTHS_PER_SEC * speedMult * flowRef.current * glugMod * dt,
        );
        glassRef.current = Math.min(maxAllowed, glassRef.current + delta);
        bottleRef.current = Math.max(0, startRoundBottleRef.current - glassRef.current);

        setBottleTenths(Math.round(bottleRef.current));
        setGlassTenths(Math.round(glassRef.current));
        setFlowIntensity(flowRef.current);

        soundEngine.updatePour(
          true,
          Math.min(1, glassRef.current / GLASS_CAPACITY_TENTHS),
          flowRef.current,
        );

        if (maxAllowed - glassRef.current <= 0.5 || bottleRef.current <= 0.5) {
          glassRef.current = maxAllowed;
          bottleRef.current = Math.max(0, startRoundBottleRef.current - maxAllowed);
          setGlassTenths(Math.round(glassRef.current));
          setBottleTenths(Math.round(bottleRef.current));
          flowRef.current = 0;
          setFlowIntensity(0);
          dumpingAllRef.current = false;
          isPouringRef.current = false;
          setIsPouring(false);
          soundEngine.stopPour();
        }
      } else {
        if (flowRef.current === 0 || roomLeft <= 0) {
          flowRef.current = 0;
          setFlowIntensity(0);
          soundEngine.stopPour();
        }
      }

      raf = requestAnimationFrame(tick);
    };

    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      soundEngine.stopPour();
    };
  }, []);

  // Stop pouring if window loses focus
  useEffect(() => {
    const onBlur = () => {
      isPouringRef.current = false;
      setIsPouring(false);
    };
    window.addEventListener('blur', onBlur);
    return () => window.removeEventListener('blur', onBlur);
  }, []);

  /** Begin a held pour, if `allowed` and there's room. */
  const startPour = useCallback((allowed: boolean) => {
    if (
      !allowed ||
      bottleRef.current <= 0 ||
      glassRef.current >= maxGlassForTurnRef.current
    ) {
      return;
    }
    isPouringRef.current = true;
    setIsPouring(true);
  }, []);

  const endPour = useCallback(() => {
    isPouringRef.current = false;
    setIsPouring(false);
  }, []);

  const drip = useCallback((allowed: boolean) => {
    const roomLeft = Math.max(0, maxGlassForTurnRef.current - glassRef.current);
    if (!allowed || bottleRef.current <= 0 || roomLeft <= 0) return;
    const amt = Math.min(bottleRef.current, roomLeft, DRIP_AMOUNT_TENTHS);
    glassRef.current = Math.min(maxGlassForTurnRef.current, glassRef.current + amt);
    bottleRef.current = Math.max(0, startRoundBottleRef.current - glassRef.current);
    setBottleTenths(Math.round(bottleRef.current));
    setGlassTenths(Math.round(glassRef.current));
    setDripPulseCount((c) => c + 1);
    soundEngine.playDrip(Math.min(1, glassRef.current / GLASS_CAPACITY_TENTHS));
  }, []);

  const dumpAll = useCallback((allowed: boolean) => {
    if (!allowed || bottleRef.current <= 0) return;
    dumpingAllRef.current = true;
    isPouringRef.current = true;
    setIsPouring(true);
  }, []);

  /** Stop all flow for a lock-in and return the poured amount (tenths). */
  const stopForLockIn = useCallback((): number => {
    isPouringRef.current = false;
    dumpingAllRef.current = false;
    setIsPouring(false);
    soundEngine.stopPour();
    soundEngine.playLockIn();
    return Math.round(glassRef.current);
  }, []);

  /** Current glass amount without stopping (for keyboard checks). */
  const readGlass = useCallback(() => Math.round(glassRef.current), []);
  const isHoldingPour = useCallback(() => isPouringRef.current, []);

  return {
    glassTenths,
    bottleTenths,
    isPouring,
    flowIntensity,
    dripPulseCount,
    resetPourBuffer,
    startPour,
    endPour,
    drip,
    dumpAll,
    stopForLockIn,
    readGlass,
    isHoldingPour,
  };
}

export type PourLoop = ReturnType<typeof usePourLoop>;
