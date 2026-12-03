"use client";

import { useEffect, useRef } from "react";

import type { GhostState } from "@/lib/types";

interface SpecterProps {
  /** rendered width in CSS pixels; height is 1.25x */
  size?: number;
  /** 0..1: how much of the form has been recovered */
  presence?: number;
  /** quickens the motion while the ghost is working (kept for screens without a state) */
  active?: boolean;
  /** what the ghost is doing: each state changes the figure's motion and light, never its form */
  state?: GhostState;
  className?: string;
}

interface Mote {
  x: number;
  y: number;
  phase: number;
  speed: number;
  edge: number; // 0..1, how close to the silhouette's edge
  tone: number; // 0 teal, 1 cyan, 2 ivory
  rank: number; // 0..1, order in which the mote is recovered
  rise: number; // 0..1 progress of an evaporating mote, or -1
}

/**
 * Distance to the edge of the ghost's silhouette in a 1 x 1.25 box, or -1 outside it.
 * A domed head, a body that flares toward a scalloped hem, two eyes and a small mouth.
 * Holes count as edges, so motes gather around them and the face reads clearly.
 */
function silhouette(x: number, y: number): number {
  const eye = (cx: number) => Math.hypot((x - cx) / 0.07, (y - 0.43) / 0.102);
  const eyes = Math.min(eye(0.385), eye(0.615));
  const mouth = Math.hypot((x - 0.5) / 0.05, (y - 0.615) / 0.04);
  if (eyes < 1 || mouth < 1) return -1;
  const t = Math.max(0, Math.min(1, (y - 0.4) / 0.62));
  const half = 0.31 + 0.075 * t * t;
  const across = (x - (0.5 - half)) / (half * 2);
  const hem = 1.0 + 0.1 * Math.abs(Math.sin(across * Math.PI * 4));
  let inside = -1;
  if (y <= 0.4) {
    const d = Math.hypot(x - 0.5, y - 0.4);
    if (d < 0.31) inside = 0.31 - d;
  } else if (y < hem && Math.abs(x - 0.5) < half) {
    inside = Math.min(half - Math.abs(x - 0.5), hem - y);
  }
  if (inside > 0) inside = Math.min(inside, (eyes - 1) * 0.07, (mouth - 1) * 0.05);
  return inside;
}

const TONES = ["52,214,194", "116,226,244", "237,231,217"];

/** Motion and light for each state; the figure blends between them, never jumps. */
interface Look {
  tempo: number; // speed of the drift
  jitter: number; // amplitude of the drift
  glow: [number, number, number]; // core light colour
  glowAlpha: number;
  scan: number; // 0..1 strength of the investigating scan line
  wave: number; // 0..1 strength of the speaking waveform
  pulse: number; // 0..1 strength of recalling memory pulses
  flicker: number; // 0..1 strength of the uncertain disturbance
  contract: number; // 0..1 how much the figure draws in (challenged)
  edgeTint: [number, number, number] | null;
}

const LOOKS: Record<GhostState, Look> = {
  idle: { tempo: 1, jitter: 1, glow: [52, 214, 194], glowAlpha: 0.16, scan: 0, wave: 0, pulse: 0, flicker: 0, contract: 0, edgeTint: null },
  speaking: { tempo: 1.5, jitter: 1, glow: [116, 226, 244], glowAlpha: 0.2, scan: 0, wave: 1, pulse: 0, flicker: 0, contract: 0, edgeTint: null },
  recalling: { tempo: 1.3, jitter: 1.1, glow: [52, 214, 194], glowAlpha: 0.22, scan: 0, wave: 0, pulse: 1, flicker: 0, contract: 0, edgeTint: null },
  investigating: { tempo: 1.9, jitter: 1, glow: [116, 226, 244], glowAlpha: 0.18, scan: 1, wave: 0, pulse: 0, flicker: 0, contract: 0, edgeTint: null },
  storytelling: { tempo: 0.8, jitter: 1.15, glow: [240, 180, 92], glowAlpha: 0.2, scan: 0, wave: 0.35, pulse: 0, flicker: 0, contract: 0, edgeTint: null },
  uncertain: { tempo: 1.1, jitter: 1.9, glow: [171, 157, 227], glowAlpha: 0.13, scan: 0, wave: 0, pulse: 0, flicker: 1, contract: 0, edgeTint: [171, 157, 227] },
  challenged: { tempo: 1.4, jitter: 0.7, glow: [224, 140, 94], glowAlpha: 0.15, scan: 0, wave: 0.2, pulse: 0, flicker: 0, contract: 1, edgeTint: [224, 140, 94] },
};

function mix(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/**
 * The Digital Ghost: a figure assembled from recovered fragments. It is drawn as drifting motes
 * inside a silhouette, a few of which keep lifting away - a memory held together, not a mascot.
 * Its state changes how it moves and glows: a scan while it investigates, pulses while it recalls,
 * a waveform while it speaks, warmer light for a story, a restrained flicker when it is unsure.
 */
export function Specter({ size = 240, presence = 1, active = false, state, className }: SpecterProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const effective: GhostState = state ?? (active ? "investigating" : "idle");
  const target = useRef({ presence, state: effective });
  useEffect(() => {
    target.current = { presence, state: effective };
  }, [presence, effective]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const context = canvas.getContext("2d");
    if (!context) return;
    const height = size * 1.25;
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(size * ratio);
    canvas.height = Math.round(height * ratio);
    context.setTransform(ratio, 0, 0, ratio, 0, 0);

    // A deterministic scatter (no Math.random): the same ghost every time.
    let seed = 7;
    const random = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    const count = Math.max(160, Math.min(2400, Math.round((size * size) / 46)));
    const motes: Mote[] = [];
    let guard = 0;
    while (motes.length < count && guard++ < count * 30) {
      const x = random();
      const y = random() * 1.25;
      const inside = silhouette(x, y);
      if (inside < 0) continue;
      // keep more motes near the edge so the outline reads clearly
      if (inside > 0.05 && random() < 0.42) continue;
      motes.push({
        x,
        y,
        phase: random() * Math.PI * 2,
        speed: 0.4 + random() * 0.9,
        edge: Math.max(0, 1 - inside / 0.06),
        tone: random() < 0.55 ? 0 : random() < 0.7 ? 1 : 2,
        rank: random(),
        rise: random() < 0.07 ? random() : -1,
      });
    }

    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let frame = 0;
    let visible = true;
    let shown = target.current.presence;
    const look: Look = { ...LOOKS[target.current.state] };
    const observer = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
    });
    observer.observe(canvas);

    const draw = (time: number) => {
      const t = time / 1000;
      const goal = LOOKS[target.current.state];
      shown += (Math.max(0, Math.min(1, target.current.presence)) - shown) * 0.04;
      // ease every parameter toward the current state's look
      const k = reduced ? 1 : 0.06;
      look.tempo = mix(look.tempo, goal.tempo, k);
      look.jitter = mix(look.jitter, goal.jitter, k);
      look.glowAlpha = mix(look.glowAlpha, goal.glowAlpha, k);
      look.glow = [mix(look.glow[0], goal.glow[0], k), mix(look.glow[1], goal.glow[1], k), mix(look.glow[2], goal.glow[2], k)];
      look.scan = mix(look.scan, goal.scan, k);
      look.wave = mix(look.wave, goal.wave, k);
      look.pulse = mix(look.pulse, goal.pulse, k);
      look.flicker = mix(look.flicker, goal.flicker, k);
      look.contract = mix(look.contract, goal.contract, k);
      look.edgeTint = goal.edgeTint;
      const tempo = look.tempo;
      context.clearRect(0, 0, size, height);

      // a soft core, so the figure has weight
      const [r, g, b] = look.glow.map(Math.round);
      const flick = look.flicker > 0.05 ? 1 - look.flicker * 0.35 * Math.max(0, Math.sin(t * 7.3) * Math.sin(t * 2.9)) : 1;
      const glow = context.createRadialGradient(size * 0.5, height * 0.4, 0, size * 0.5, height * 0.45, size * 0.62);
      glow.addColorStop(0, `rgba(${r},${g},${b},${(look.glowAlpha * shown * flick).toFixed(3)})`);
      glow.addColorStop(1, `rgba(${r},${g},${b},0)`);
      context.fillStyle = glow;
      context.fillRect(0, 0, size, height);

      // recalling: memory pulses ripple outward from the core
      if (look.pulse > 0.02) {
        for (let i = 0; i < 2; i++) {
          const p = (t * 0.45 + i * 0.5) % 1;
          context.strokeStyle = `rgba(116,226,244,${(0.22 * (1 - p) * look.pulse).toFixed(3)})`;
          context.lineWidth = 1;
          context.beginPath();
          context.ellipse(size * 0.5, height * 0.42, size * (0.12 + p * 0.42), size * (0.12 + p * 0.42) * 1.1, 0, 0, Math.PI * 2);
          context.stroke();
        }
      }

      const scanY = ((t * 0.55) % 1.3) - 0.15; // in silhouette units (0..1.25)
      const dot = Math.max(1, size / 190);
      const squeeze = 1 - look.contract * 0.035;
      for (const mote of motes) {
        if (mote.rank > shown) continue;
        const amp = 0.006 * look.jitter;
        let x = mote.x + Math.sin(t * mote.speed * tempo + mote.phase) * amp;
        let y = mote.y + Math.cos(t * mote.speed * 0.8 * tempo + mote.phase) * amp;
        x = 0.5 + (x - 0.5) * squeeze;
        y = 0.6 + (y - 0.6) * squeeze;
        let alpha = 0.3 + mote.edge * 0.5 + 0.2 * Math.sin(t * 1.3 * tempo + mote.phase * 3);
        if (look.wave > 0.02) alpha += 0.28 * look.wave * Math.max(0, Math.sin(y * 18 - t * 6.5));
        if (look.scan > 0.02) alpha += 0.55 * look.scan * Math.max(0, 1 - Math.abs(y - scanY) / 0.05);
        if (look.flicker > 0.02 && mote.edge > 0.6) alpha *= 1 - look.flicker * 0.4 * Math.max(0, Math.sin(t * 11 + mote.phase * 5));
        if (mote.rise >= 0) {
          // a fragment lifting away from the figure, then returning
          const lift = (mote.rise + t * 0.045 * mote.speed * tempo * (1 + look.pulse * 0.8)) % 1;
          y -= lift * 0.3;
          x += Math.sin(lift * 6 + mote.phase) * 0.02;
          alpha *= 1 - lift;
        }
        alpha *= 0.35 + shown * 0.65;
        if (alpha <= 0.02) continue;
        const tint = look.edgeTint && mote.edge > 0.75 ? look.edgeTint.join(",") : TONES[mote.tone];
        context.fillStyle = `rgba(${tint},${Math.min(1, alpha).toFixed(3)})`;
        const s = dot * (0.7 + mote.edge * 0.7);
        context.fillRect(x * size - s / 2, (y / 1.25) * height - s / 2, s, s);
      }

      // investigating: a faint scan line passing through the figure
      if (look.scan > 0.02 && scanY > 0 && scanY < 1.25) {
        const yy = (scanY / 1.25) * height;
        const line = context.createLinearGradient(0, 0, size, 0);
        line.addColorStop(0, "rgba(116,226,244,0)");
        line.addColorStop(0.5, `rgba(116,226,244,${(0.35 * look.scan).toFixed(3)})`);
        line.addColorStop(1, "rgba(116,226,244,0)");
        context.fillStyle = line;
        context.fillRect(size * 0.1, yy, size * 0.8, 1);
      }
      if (!reduced) frame = requestAnimationFrame(loop);
    };
    const loop = (time: number) => {
      if (visible && !document.hidden) draw(time);
      else frame = requestAnimationFrame(loop);
    };
    if (reduced) {
      shown = Math.max(0, Math.min(1, target.current.presence));
      draw(0);
    } else {
      frame = requestAnimationFrame(loop);
    }
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [size]);

  return <canvas ref={canvasRef} aria-hidden className={className} style={{ width: size, height: size * 1.25 }} />;
}

export const GHOST_STATE_LABEL: Record<GhostState, string> = {
  idle: "listening",
  speaking: "speaking",
  recalling: "recalling",
  investigating: "searching its records",
  storytelling: "telling its story",
  uncertain: "unsure of the record",
  challenged: "answering a challenge",
};
