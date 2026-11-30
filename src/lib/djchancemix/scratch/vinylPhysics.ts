/**
 * DJChanceMix — Realistic Vinyl Turntable Physics & Scratch Technique Engine
 *
 * Pure deterministic math module (zero DOM dependencies — 100% unit-testable):
 * - 33⅓ RPM nominal vinyl angular speed (Technics SL-1200 reference: 1.8 sec/revolution)
 * - Unwrapped polar finger tracking (clockwise = forward, counterclockwise = reverse)
 * - Configurable platter inertia, slipmat torque recovery, Vinyl Brake, Vinyl Stop, Short/Long Backspin
 * - All 12 real-audio DJ Scratch Techniques (velocity + sample-accurate fader gate curves)
 */

import {
  ScratchDirection,
  ScratchSettings,
  ScratchTechniqueId,
} from '@/types/djchancemix';

/** Authentic 12-inch vinyl rotation at 33⅓ RPM = 3.4906585 rad/sec (1.8s per revolution). */
export const VINYL_NOMINAL_RAD_PER_SEC = (33.333333 / 60) * Math.PI * 2;

export interface VinylPhysicsState {
  /** Current cumulative platter rotation in radians */
  angleRad: number;
  /** Current signed audio playback rate multiplier (1.0 = normal forward, -1.0 = reverse, 0 = stopped) */
  velocity: number;
  /** Whether a finger/pointer is currently holding the platter */
  isTouching: boolean;
  /** Active braking countdown state */
  braking: {
    active: boolean;
    startVelocity: number;
    elapsedMs: number;
    durationMs: number;
  } | null;
  /** Active backspin momentum state */
  backspin: {
    active: boolean;
    remainingSec: number;
    decayRate: number;
  } | null;
  /** Continuous reverse playback toggle */
  reversePlayback: boolean;
}

export function createInitialVinylPhysicsState(): VinylPhysicsState {
  return {
    angleRad: 0,
    velocity: 0,
    isTouching: false,
    braking: null,
    backspin: null,
    reversePlayback: false,
  };
}

/**
 * Computes shortest signed angular displacement in [-PI, +PI] between two polar angles.
 * Positive = clockwise (forward playback). Negative = counterclockwise (reverse playback).
 */
export function computeAngularDelta(prevAngleRad: number, nextAngleRad: number): number {
  let delta = nextAngleRad - prevAngleRad;
  while (delta > Math.PI) delta -= Math.PI * 2;
  while (delta < -Math.PI) delta += Math.PI * 2;
  return delta;
}

/**
 * Converts finger angular velocity (rad/s) into signed audio playback rate multiplier.
 * Clockwise (+rad/s) advances audio forward; counterclockwise (-rad/s) reverses audio.
 */
export function angularVelocityToPlaybackRate(
  angularVelRadPerSec: number,
  sensitivity: number,
  maxRate = 10
): number {
  if (!Number.isFinite(angularVelRadPerSec) || Math.abs(angularVelRadPerSec) < 0.02) {
    return 0;
  }
  const raw = (angularVelRadPerSec / VINYL_NOMINAL_RAD_PER_SEC) * sensitivity;
  return Math.max(-maxRate, Math.min(maxRate, raw));
}

export function classifyScratchDirection(velocity: number): ScratchDirection {
  if (velocity > 0.04) return 'forward';
  if (velocity < -0.04) return 'backward';
  return 'stopped';
}

/**
 * Advances vinyl platter physics by `dtSec` when NOT held by a finger:
 * - Vinyl Brake: smooth power-down pitch drop from startVelocity -> 0 over `brakeTimeMs`
 * - Backspin: rapid reverse spin with natural exponential momentum slowdown -> recovers to playback
 * - Release Coast / Motor Recovery: realistic Technics high-torque slipmat inertia back to targetRate (or stop)
 */
export function stepVinylPhysics(
  state: VinylPhysicsState,
  dtSec: number,
  settings: ScratchSettings,
  targetNormalRate: number,
  wasPlayingBeforeTouch: boolean
): {
  velocity: number;
  angleRad: number;
  settledToNormalPlayback: boolean;
  stopped: boolean;
} {
  const dt = Math.max(0.001, Math.min(0.1, dtSec));
  const desiredRate = state.reversePlayback ? -Math.abs(targetNormalRate || 1) : targetNormalRate || 1;

  // 1. Active Vinyl Brake (power-down pitch drop to zero)
  if (state.braking?.active) {
    state.braking.elapsedMs += dt * 1000;
    const p = Math.min(1, state.braking.elapsedMs / Math.max(80, state.braking.durationMs));
    // Authentic turntable motor power-off curve (ease-out quadratic)
    const eased = 1 - p;
    state.velocity = state.braking.startVelocity * eased * eased;
    state.angleRad += state.velocity * VINYL_NOMINAL_RAD_PER_SEC * dt;
    if (p >= 1 || Math.abs(state.velocity) < 0.015) {
      state.velocity = 0;
      state.braking = null;
      return {
        velocity: 0,
        angleRad: state.angleRad,
        settledToNormalPlayback: false,
        stopped: true,
      };
    }
    return {
      velocity: state.velocity,
      angleRad: state.angleRad,
      settledToNormalPlayback: false,
      stopped: false,
    };
  }

  // 2. Active Backspin (fast counterclockwise whip with exponential friction decay)
  if (state.backspin?.active) {
    state.backspin.remainingSec -= dt;
    state.velocity *= Math.exp(-state.backspin.decayRate * dt);
    state.angleRad += state.velocity * VINYL_NOMINAL_RAD_PER_SEC * dt;

    if (state.backspin.remainingSec <= 0 || Math.abs(state.velocity) < 0.25) {
      state.backspin = null;
      // After backspin completes, coast smoothly back into playback if playing
      if (!wasPlayingBeforeTouch) {
        state.velocity = 0;
        return {
          velocity: 0,
          angleRad: state.angleRad,
          settledToNormalPlayback: false,
          stopped: true,
        };
      }
    } else {
      return {
        velocity: state.velocity,
        angleRad: state.angleRad,
        settledToNormalPlayback: false,
        stopped: false,
      };
    }
  }

  // 3. Continuous Reverse Playback mode
  if (state.reversePlayback && !state.isTouching) {
    const revTarget = -Math.abs(targetNormalRate || 1);
    const tau = 0.06 + settings.inertia * 0.14;
    state.velocity += (revTarget - state.velocity) * Math.min(1, dt / tau);
    state.angleRad += state.velocity * VINYL_NOMINAL_RAD_PER_SEC * dt;
    return {
      velocity: state.velocity,
      angleRad: state.angleRad,
      settledToNormalPlayback: false,
      stopped: false,
    };
  }

  // 4. Finger Released — Apply Configured Release Behavior & Vinyl Inertia
  if (!state.isTouching) {
    if (settings.releaseBehavior === 'vinyl-stop' || !wasPlayingBeforeTouch) {
      // Friction slowdown to complete platter stop
      const friction = 3.5 + (1 - settings.inertia) * 14;
      state.velocity *= Math.exp(-friction * dt);
      state.angleRad += state.velocity * VINYL_NOMINAL_RAD_PER_SEC * dt;
      if (Math.abs(state.velocity) < 0.03) {
        state.velocity = 0;
        return {
          velocity: 0,
          angleRad: state.angleRad,
          settledToNormalPlayback: false,
          stopped: true,
        };
      }
      return {
        velocity: state.velocity,
        angleRad: state.angleRad,
        settledToNormalPlayback: false,
        stopped: false,
      };
    }

    // 'resume-playback' = tight battle slipmat snap (~75ms)
    // 'coast-to-play' = realistic vinyl inertia momentum (~140ms–480ms depending on inertia)
    const recoveryTau =
      settings.releaseBehavior === 'resume-playback'
        ? 0.055 + settings.inertia * 0.05
        : 0.09 + settings.inertia * 0.32;

    state.velocity += (desiredRate - state.velocity) * Math.min(1, dt / recoveryTau);
    state.angleRad += state.velocity * VINYL_NOMINAL_RAD_PER_SEC * dt;

    const settled =
      !state.reversePlayback && Math.abs(state.velocity - desiredRate) < 0.035;
    if (settled) {
      state.velocity = desiredRate;
    }

    return {
      velocity: state.velocity,
      angleRad: state.angleRad,
      settledToNormalPlayback: settled,
      stopped: false,
    };
  }

  // While held by finger, angle is updated directly by pointer gestures
  return {
    velocity: state.velocity,
    angleRad: state.angleRad,
    settledToNormalPlayback: false,
    stopped: Math.abs(state.velocity) < 0.02,
  };
}

export interface TechniqueFrame {
  /** Signed audio speed multiplier (positive = forward, negative = reverse) */
  velocity: number;
  /** Fader gate level (1 = open, 0 = cut closed) */
  faderGate: number;
  /** True once the one-shot scratch phrase completes */
  done: boolean;
}

export interface ScratchTechniqueMeta {
  id: ScratchTechniqueId;
  label: string;
  shortLabel: string;
  skillLevel: 'beginner' | 'intermediate' | 'professional';
  durationSec: number;
  description: string;
}

export const SCRATCH_TECHNIQUES: ScratchTechniqueMeta[] = [
  {
    id: 'baby',
    label: 'Baby Scratch',
    shortLabel: 'Baby',
    skillLevel: 'beginner',
    durationSec: 0.9,
    description: 'Rhythmic forward & backward vinyl push-pull with open crossfader.',
  },
  {
    id: 'forward',
    label: 'Forward Scratch',
    shortLabel: 'Forward',
    skillLevel: 'beginner',
    durationSec: 0.75,
    description: 'Pushes forward with open fader, then cuts fader closed on the silent rewind.',
  },
  {
    id: 'backward',
    label: 'Backward Scratch',
    shortLabel: 'Backward',
    skillLevel: 'intermediate',
    durationSec: 0.75,
    description: 'Cuts forward silently and opens the fader strictly on the reverse pull.',
  },
  {
    id: 'chirp',
    label: 'Chirp Scratch',
    shortLabel: 'Chirp',
    skillLevel: 'intermediate',
    durationSec: 0.65,
    description: 'Crisp high-pitch chirp created by closing the fader right at the forward apex.',
  },
  {
    id: 'transform',
    label: 'Transform Scratch',
    shortLabel: 'Transform',
    skillLevel: 'professional',
    durationSec: 1.0,
    description: 'Rapid rhythmic fader chopping (3-tap staccato cuts) over a continuous vinyl drag.',
  },
  {
    id: 'flare',
    label: 'Flare Scratch',
    shortLabel: 'Flare',
    skillLevel: 'professional',
    durationSec: 0.85,
    description: 'Starts with fader open and slices mid-stroke with razor-fast 2-click fader cuts.',
  },
  {
    id: 'drag',
    label: 'Drag Scratch',
    shortLabel: 'Drag',
    skillLevel: 'beginner',
    durationSec: 1.25,
    description: 'Deep, heavy slow-motion pitch drag forward and back across the groove.',
  },
  {
    id: 'backspin-short',
    label: 'Short Backspin',
    shortLabel: 'Backspin S',
    skillLevel: 'beginner',
    durationSec: 0.65,
    description: 'Punchy half-second reverse vinyl whip with instant beat drop recovery.',
  },
  {
    id: 'backspin-long',
    label: 'Long Backspin',
    shortLabel: 'Backspin L',
    skillLevel: 'intermediate',
    durationSec: 1.6,
    description: 'Dramatic high-speed club rewind spin-back with authentic platter momentum.',
  },
  {
    id: 'needle-drop',
    label: 'Needle Drop',
    shortLabel: 'Needle Drop',
    skillLevel: 'intermediate',
    durationSec: 0.1,
    description: 'Instant click-free tonearm cue drop straight onto the set cue marker.',
  },
  {
    id: 'reverse',
    label: 'Reverse Playback',
    shortLabel: 'Reverse',
    skillLevel: 'professional',
    durationSec: 0,
    description: 'Toggle continuous real-time backwards audio playback (-1.0x).',
  },
  {
    id: 'vinyl-brake',
    label: 'Vinyl Brake',
    shortLabel: 'Brake',
    skillLevel: 'beginner',
    durationSec: 0.6,
    description: 'Classic turntable power-down pitch drop smoothly slowing platter to a halt.',
  },
  {
    id: 'vinyl-stop',
    label: 'Vinyl Stop',
    shortLabel: 'Stop',
    skillLevel: 'beginner',
    durationSec: 0.05,
    description: 'Immediate high-torque finger stop locking the vinyl dead in its tracks.',
  },
];

/**
 * Evaluates real-time velocity + fader-gate automation for any of the performed DJ scratch techniques.
 * Manipulates ACTUAL PCM audio in the AudioWorklet (never prerecorded scratch samples!).
 *
 * By default (`continuous = true`), every performance technique (Baby, Forward, Backward, Chirp,
 * Transform, Flare, Drag, Short Backspin, Long Backspin) loops seamlessly until the DJ presses
 * the button again to release it!
 */
export function evaluateScratchTechniqueFrame(
  technique: ScratchTechniqueId,
  elapsedSec: number,
  speedMultiplier = 1.0,
  continuous = true
): TechniqueFrame {
  const spd = Math.max(0.5, Math.min(2.0, speedMultiplier));
  const t = Math.max(0, elapsedSec * spd);

  switch (technique) {
    case 'baby': {
      // Rhythmic forward-backward sine push-pull (open fader throughout, 0 net drift)
      const dur = 0.9;
      if (!continuous && t >= dur) return { velocity: 1.0, faderGate: 1, done: true };
      const ct = t % dur;
      const phase = (ct / dur) * Math.PI * 4;
      const vel = Math.sin(phase) * 2.1;
      return { velocity: vel, faderGate: 1.0, done: false };
    }

    case 'forward': {
      // Forward push (fader OPEN) -> rapid silent rewind (fader CLOSED), 0 net drift
      const dur = 0.76;
      if (!continuous && t >= dur) return { velocity: 1.0, faderGate: 1, done: true };
      const cycle = (t % 0.38) / 0.38;
      if (cycle < 0.58) {
        return { velocity: 1.85, faderGate: 1.0, done: false };
      }
      return { velocity: -2.55, faderGate: 0.0, done: false };
    }

    case 'backward': {
      // Silent forward setup (fader CLOSED) -> expressive reverse pull (fader OPEN), 0 net drift
      const dur = 0.76;
      if (!continuous && t >= dur) return { velocity: 1.0, faderGate: 1, done: true };
      const cycle = (t % 0.38) / 0.38;
      if (cycle < 0.42) {
        return { velocity: 2.35, faderGate: 0.0, done: false };
      }
      return { velocity: -1.7, faderGate: 1.0, done: false };
    }

    case 'chirp': {
      // Fast forward push closing fader RIGHT at peak, reopening RIGHT on reverse snap, 0 net drift
      const dur = 0.64;
      if (!continuous && t >= dur) return { velocity: 1.0, faderGate: 1, done: true };
      const cycle = (t % 0.32) / 0.32;
      if (cycle < 0.36) {
        return { velocity: 2.4, faderGate: 1.0, done: false };
      } else if (cycle < 0.56) {
        // Crisp silent apex turn-around produces the signature "chirp" articulation
        return { velocity: cycle < 0.46 ? 1.2 : -1.2, faderGate: 0.0, done: false };
      } else if (cycle < 0.92) {
        return { velocity: -2.4, faderGate: 1.0, done: false };
      }
      return { velocity: 0.0, faderGate: 0.0, done: false };
    }

    case 'transform': {
      // Smooth forward then backward vinyl drag sliced by staccato fader-gate taps, 0 net drift
      const dur = 0.96;
      if (!continuous && t >= dur) return { velocity: 1.0, faderGate: 1, done: true };
      const ct = t % dur;
      const half = ct < dur * 0.5;
      const vel = half ? 1.35 : -1.35;
      const chopSlot = Math.floor((ct / dur) * 12);
      const gate = chopSlot % 2 === 0 ? 1.0 : 0.0;
      return { velocity: vel, faderGate: gate, done: false };
    }

    case 'flare': {
      // Open-fader start with razor-fast mid-stroke 1-click cuts on forward AND reverse, 0 net drift
      const dur = 0.84;
      if (!continuous && t >= dur) return { velocity: 1.0, faderGate: 1, done: true };
      const cycle = (t % 0.42) / 0.42;
      const vel = cycle < 0.5 ? 2.0 : -2.0;
      // Mid-stroke micro-click cuts at 21%-29% and 71%-79%
      const inClick1 = cycle >= 0.21 && cycle <= 0.29;
      const inClick2 = cycle >= 0.71 && cycle <= 0.79;
      return { velocity: vel, faderGate: inClick1 || inClick2 ? 0.0 : 1.0, done: false };
    }

    case 'drag': {
      // Deep, slow pitch-dropped vinyl drag forward & backward, balanced 0 net drift
      const dur = 1.24;
      if (!continuous && t >= dur) return { velocity: 1.0, faderGate: 1, done: true };
      const p = (t % dur) / dur;
      const vel = p < 0.5 ? 0.44 : -0.44;
      return { velocity: vel, faderGate: 1.0, done: false };
    }

    case 'backspin-short': {
      // Continuous punchy reverse vinyl whip pulses until released
      const dur = 0.62;
      if (!continuous && t >= dur) return { velocity: 1.0, faderGate: 1, done: true };
      const ct = t % dur;
      const vel = -4.6 * Math.exp(-2.1 * ct);
      return { velocity: vel, faderGate: 1.0, done: false };
    }

    case 'backspin-long': {
      // Continuous dramatic high-speed club rewind spin-back until released
      const dur = 1.45;
      if (!continuous && t >= dur) return { velocity: 1.0, faderGate: 1, done: true };
      const ct = t % dur;
      const vel = -7.8 * Math.exp(-1.25 * ct);
      return { velocity: vel, faderGate: 1.0, done: false };
    }

    default:
      return { velocity: 1.0, faderGate: 1.0, done: true };
  }
}

