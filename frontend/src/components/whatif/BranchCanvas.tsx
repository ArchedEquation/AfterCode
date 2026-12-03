"use client";

import { useEffect, useRef, type MutableRefObject } from "react";

import type { Confidence } from "@/lib/types";
import { pointAt, type LBranch, type LNode, type Layout } from "@/lib/whatif/layout";

export interface CanvasApi {
  reset: () => void;
  zoom: (factor: number) => void;
  focus: (scenarioIds: string[]) => void;
}

interface Props {
  layout: Layout;
  /** scenarios that are lit: the selection and its ancestors, or the two being compared */
  active: Set<string>;
  /** a second highlight colour for the second scenario in a comparison */
  second: string | null;
  selectedNode: string | null;
  paused: boolean;
  onSelect: (node: LNode | null) => void;
  onDragScenario: (scenarioId: string, offset: number) => void;
  onTogglePause: () => void;
  apiRef: MutableRefObject<CanvasApi | null>;
  offsets: Record<string, number>;
  /** screen space taken by panels on each side, so fitting keeps the picture visible */
  inset: { left: number; right: number; top: number; bottom: number };
}

/* palette (matches the design tokens) */
const C = {
  ink: "6,8,11",
  ivory: "237,231,217",
  parchment: "203,197,182",
  mist: "141,151,163",
  fog: "90,100,112",
  teal: "52,214,194",
  cyan: "116,226,244",
  amber: "240,180,92",
  violet: "171,157,227",
  rust: "224,140,94",
};

const ANCHOR_TONE: Record<string, string> = {
  decision: C.amber, architecture_change: C.amber, turning_point: C.amber, origin: C.ivory, last_activity: C.ivory,
  ambition: C.violet, inactivity: C.mist,
};

function tone(confidence?: Confidence): string {
  return confidence === "low" ? C.violet : C.cyan;
}

function clamp(v: number, a = 0, b = 1): number {
  return Math.max(a, Math.min(b, v));
}

function ease(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

function readFonts() {
  const style = getComputedStyle(document.documentElement);
  const pick = (name: string, fallback: string) => style.getPropertyValue(name).trim() || fallback;
  return { serif: pick("--font-editorial", "Georgia, serif"), mono: pick("--font-code", "ui-monospace, monospace"), sans: pick("--font-body", "system-ui, sans-serif") };
}

/**
 * The branching-timeline canvas: real history as a luminous trunk, simulated futures as branches
 * that leave it at real decision points, with energy travelling along them.
 *
 * Pan by dragging empty space, zoom with the wheel or +/-, drag a milestone to move its branch,
 * click to select, Escape to clear, space to pause the ambient motion, 0 to reset.
 */
export function BranchCanvas({ layout, active, second, selectedNode, paused, onSelect, onDragScenario, onTogglePause, apiRef, offsets, inset }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const live = useRef({ layout, active, second, selectedNode, paused, offsets, inset });
  const kickRef = useRef<() => void>(() => undefined);
  useEffect(() => {
    live.current = { layout, active, second, selectedNode, paused, offsets, inset };
    kickRef.current();
  }, [layout, active, second, selectedNode, paused, offsets, inset]);
  const handlers = useRef({ onSelect, onDragScenario, onTogglePause });
  useEffect(() => {
    handlers.current = { onSelect, onDragScenario, onTogglePause };
  });

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let fonts = readFonts();
    void document.fonts?.ready.then(() => {
      fonts = readFonts();
      kick();
    });

    let width = 0;
    let height = 0;
    const cam = { x: 0, y: 0, k: 1 };
    const goal = { x: 0, y: 0, k: 1 };
    let fitted = false;
    const mounted = performance.now();
    const born = new Map<string, number>(); // branch id -> when it first appeared (for its emergence)
    const emphasis = new Map<string, number>(); // branch id -> current emphasis (eased)
    let hovered: string | null = null;
    let frame = 0;
    let running = false;
    let lastInteraction = performance.now();

    // fine particles at several depths, for the sense of a large space
    let seed = 11;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const motes = Array.from({ length: 110 }, () => ({ x: rnd(), y: rnd(), z: 0.2 + rnd() * 0.8, s: rnd() }));

    const toScreen = (x: number, y: number): [number, number] => [x * cam.k + cam.x, y * cam.k + cam.y];
    const toWorld = (x: number, y: number): [number, number] => [(x - cam.x) / cam.k, (y - cam.y) / cam.k];

    const fitTo = (b: { minX: number; maxX: number; minY: number; maxY: number }, instant = false) => {
      // fit into the area the panels leave free, not under them
      const inset = live.current.inset;
      const w = Math.max(240, width - inset.left - inset.right);
      const h = Math.max(200, height - inset.top - inset.bottom);
      const pad = 60;
      const k = clamp(Math.min(w / (b.maxX - b.minX + pad * 2), h / (b.maxY - b.minY + pad * 2)), 0.18, 1.6);
      goal.k = k;
      goal.x = inset.left + w / 2 - ((b.minX + b.maxX) / 2) * k;
      goal.y = inset.top + h / 2 - ((b.minY + b.maxY) / 2) * k;
      if (instant) Object.assign(cam, goal);
      kick();
    };

    apiRef.current = {
      reset: () => fitTo(live.current.layout.bounds),
      zoom: (factor: number) => {
        const cx = width / 2;
        const cy = height / 2;
        const k = clamp(goal.k * factor, 0.15, 3);
        goal.x = cx - ((cx - goal.x) / goal.k) * k;
        goal.y = cy - ((cy - goal.y) / goal.k) * k;
        goal.k = k;
        kick();
      },
      focus: (ids: string[]) => {
        const pts = live.current.layout.nodes.filter((n) => n.scenarioId && ids.includes(n.scenarioId));
        const starts = live.current.layout.branches.filter((b) => b.scenarioId && ids.includes(b.scenarioId)).map((b) => b.start);
        const xs = [...pts.map((n) => n.x), ...starts.map((s) => s[0])];
        const ys = [...pts.map((n) => n.y), ...starts.map((s) => s[1])];
        if (xs.length) fitTo({ minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys, 0), maxY: Math.max(...ys, 0) });
      },
    };

    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      width = rect.width;
      height = rect.height;
      const ratio = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.round(width * ratio);
      canvas.height = Math.round(height * ratio);
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      if (!fitted && width > 0) {
        fitTo(live.current.layout.bounds, true);
        fitted = true;
      }
      kick();
    };
    const observer = new ResizeObserver(resize);
    observer.observe(canvas);

    /* ---------------------------------------------------------------- drawing */

    const strokeBranch = (b: LBranch, progress: number, color: string, alpha: number, widthPx: number, dashed = false) => {
      if (progress <= 0) return;
      const steps = b.kind === "history" ? 2 : 48;
      ctx.beginPath();
      for (let i = 0; i <= steps; i++) {
        const t = (i / steps) * progress;
        const [x, y] = toScreen(...pointAt(b, t));
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.setLineDash(dashed ? [4, 6] : []);
      // a soft halo under a bright core: light, not neon
      ctx.lineCap = "round";
      ctx.strokeStyle = `rgba(${color},${(alpha * 0.12).toFixed(3)})`;
      ctx.lineWidth = widthPx * 6;
      ctx.stroke();
      ctx.strokeStyle = `rgba(${color},${(alpha * 0.28).toFixed(3)})`;
      ctx.lineWidth = widthPx * 2.6;
      ctx.stroke();
      ctx.strokeStyle = `rgba(${color},${alpha.toFixed(3)})`;
      ctx.lineWidth = widthPx;
      ctx.stroke();
      ctx.setLineDash([]);
    };

    const glowDot = (x: number, y: number, r: number, color: string, alpha: number) => {
      const g = ctx.createRadialGradient(x, y, 0, x, y, r);
      g.addColorStop(0, `rgba(${color},${alpha.toFixed(3)})`);
      g.addColorStop(1, `rgba(${color},0)`);
      ctx.fillStyle = g;
      ctx.fillRect(x - r, y - r, r * 2, r * 2);
    };

    const label = (text: string, x: number, y: number, font: string, color: string, alpha: number, align: CanvasTextAlign = "left", max = 260) => {
      ctx.font = font;
      ctx.textAlign = align;
      ctx.fillStyle = `rgba(${color},${alpha.toFixed(3)})`;
      let t = text;
      if (ctx.measureText(t).width > max) {
        while (t.length > 4 && ctx.measureText(`${t}…`).width > max) t = t.slice(0, -1);
        t = `${t}…`;
      }
      ctx.fillText(t, x, y);
    };

    const targets: Array<{ node: LNode; x: number; y: number; r: number }> = [];

    const draw = (now: number) => {
      const { layout: L, active: act, second: sec, selectedNode: sel, paused: still } = live.current;
      const t = (now - mounted) / 1000;
      const intro = reduced ? 1 : clamp(t / 3.4);
      // ease the camera toward its goal
      const k = reduced ? 1 : 0.14;
      cam.x += (goal.x - cam.x) * k;
      cam.y += (goal.y - cam.y) * k;
      cam.k += (goal.k - cam.k) * k;

      ctx.clearRect(0, 0, width, height);
      // depth: a vignette of near-black, slightly lifted at the centre
      const bg = ctx.createRadialGradient(width / 2, height / 2, 0, width / 2, height / 2, Math.max(width, height) * 0.75);
      bg.addColorStop(0, "rgba(16,24,30,0.9)");
      bg.addColorStop(1, `rgba(${C.ink},1)`);
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, width, height);

      // parallax motes: nearer ones move more with the camera, and drift unless paused
      const drift = still || reduced ? 0 : t;
      for (const m of motes) {
        const px = ((m.x * width + cam.x * m.z * 0.25 + drift * 6 * m.z) % width + width) % width;
        const py = ((m.y * height + cam.y * m.z * 0.25 + Math.sin(drift * 0.3 + m.s * 9) * 6) % height + height) % height;
        ctx.fillStyle = `rgba(${m.s > 0.7 ? C.cyan : C.ivory},${(0.04 + m.z * 0.1).toFixed(3)})`;
        ctx.fillRect(px, py, m.z * 1.6, m.z * 1.6);
      }

      // a faint world grid, so pan and zoom read as moving through space
      if (cam.k > 0.35) {
        const step = 100 * cam.k;
        const ox = ((cam.x % step) + step) % step;
        const oy = ((cam.y % step) + step) % step;
        ctx.fillStyle = `rgba(${C.mist},${(0.07 * clamp((cam.k - 0.35) * 2)).toFixed(3)})`;
        for (let x = ox; x < width; x += step) for (let y = oy; y < height; y += step) ctx.fillRect(x, y, 1, 1);
      }

      const anySelection = act.size > 0;
      const trunk = L.branches.find((b) => b.kind === "history")!;
      const trunkProgress = ease(clamp((intro - 0.06) / 0.34));

      // year marks under the trunk
      for (const tick of L.ticks) {
        if (tick.x / (trunk.run[0][0] || 1) > trunkProgress) continue;
        // the first record and the last commit carry their own dates: no year mark on top of them
        if (Math.abs(tick.x * cam.k) < 70 || Math.abs((tick.x - L.devEnd) * cam.k) < 70) continue;
        const [x, y] = toScreen(tick.x, 0);
        ctx.fillStyle = `rgba(${C.fog},0.6)`;
        ctx.fillRect(x, y + 10, 1, 6);
        label(tick.label, x, y + 30, `10px ${fonts.mono}`, C.fog, 0.85, "center");
      }

      // the real history: an ivory trunk with an amber glow
      // solid up to the last commit; past it, only later signals (issues, pushes): a faint dotted line
      const devShare = clamp(L.devEnd / (trunk.run[0][0] || 1));
      strokeBranch(trunk, Math.min(trunkProgress, devShare), C.amber, 0.35, 2.2);
      strokeBranch(trunk, Math.min(trunkProgress, devShare), C.ivory, anySelection ? 0.75 : 0.95, 1.4);
      if (trunkProgress > devShare + 0.001) {
        ctx.save();
        ctx.beginPath();
        const [ax, ay] = toScreen(L.devEnd, 0);
        const [bx, by] = toScreen(trunk.run[0][0] * trunkProgress, 0);
        ctx.moveTo(ax, ay);
        ctx.lineTo(bx, by);
        ctx.setLineDash([2, 5]);
        ctx.strokeStyle = `rgba(${C.parchment},0.45)`;
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.restore();
      }
      if (!still && !reduced && intro >= 1) {
        const p = (t * 0.05) % 1;
        const [x, y] = toScreen(...pointAt(trunk, p));
        glowDot(x, y, 10, C.amber, 0.6);
      }

      // branches: emerge, then carry energy
      const scenarioBranches = L.branches.filter((b) => b.kind !== "history");
      let order = 0;
      for (const b of scenarioBranches) {
        if (!born.has(b.id)) born.set(b.id, intro < 1 ? mounted + (3400 * (0.42 + order * 0.05)) : now);
        order++;
        const grow = reduced ? 1 : ease(clamp((now - born.get(b.id)!) / 1300));
        const isActive = !anySelection || (b.scenarioId ? act.has(b.scenarioId) : false);
        const target = b.kind === "potential" ? (anySelection ? 0.18 : 0.5) : isActive ? 1 : 0.2;
        const e = emphasis.get(b.id) ?? target;
        const eased = reduced ? target : e + (target - e) * 0.12;
        emphasis.set(b.id, eased);
        const color = b.kind === "potential" ? C.violet : b.scenarioId === sec ? C.violet : tone(b.confidence);
        strokeBranch(b, grow, color, (b.kind === "potential" ? 0.55 : 0.9) * eased, b.kind === "potential" ? 1 : isActive && anySelection ? 2 : 1.5, b.kind === "potential");
        if (b.kind === "scenario" && grow >= 1 && !still && !reduced) {
          for (let i = 0; i < 2; i++) {
            const p = (t * 0.09 + i * 0.5 + (order % 5) * 0.13) % 1;
            const [x, y] = toScreen(...pointAt(b, p));
            glowDot(x, y, 9 * Math.max(0.6, cam.k), color, 0.75 * eased);
          }
        }
        // the scenario's title, where it leaves its lane's bend
        if (b.kind === "scenario" && grow > 0.6 && b.title) {
          const [x, y] = toScreen(b.bend[0] + 14, b.bend[1]);
          // the title sits on the trunk's side of the lane; milestone labels sit on the far side
          label(b.title, x, y + (b.side < 0 ? 26 : -16), `${Math.round(clamp(15 * Math.max(0.75, cam.k), 12, 19))}px ${fonts.serif}`, C.ivory, clamp((grow - 0.6) * 2.5) * (0.4 + 0.6 * eased), "left", Math.max(160, (b.run.length * 200 + 60) * cam.k));
        }
      }

      // nodes
      targets.length = 0;
      for (const n of L.nodes) {
        const [x, y] = toScreen(n.x, n.y);
        if (x < -60 || x > width + 60 || y < -60 || y > height + 60) continue;
        const isSel = sel === n.id;
        const isHover = hovered === n.id;
        if (n.kind === "root" || n.kind === "end") {
          const a = n.kind === "root" ? clamp(intro / 0.12) : clamp((trunkProgress - (n.along ?? 1) + 0.03) * 30);
          glowDot(x, y, 18, C.ivory, 0.45 * a);
          ctx.fillStyle = `rgba(${C.ivory},${a.toFixed(3)})`;
          ctx.beginPath();
          ctx.arc(x, y, 4.5, 0, Math.PI * 2);
          ctx.fill();
          label(n.label, x, y - 18, `10px ${fonts.mono}`, C.parchment, a * 0.9, n.kind === "root" ? "left" : "right");
          if (n.sub) label(n.sub, x, y + 46, `10px ${fonts.mono}`, C.fog, a * 0.8, n.kind === "root" ? "left" : "right");
          targets.push({ node: n, x, y, r: 10 });
          continue;
        }
        if (n.kind === "anchor") {
          if ((n.along ?? 0) > trunkProgress + 0.001) continue;
          const pop = clamp((trunkProgress - (n.along ?? 0)) * 12);
          const c = ANCHOR_TONE[n.anchorId?.split(":")[0] === "ambition" ? "ambition" : n.anchorId?.split(":")[0] ?? ""] ?? C.amber;
          const r = (isSel ? 6 : isHover ? 5.2 : 4) * pop;
          const anchorLit = anySelection && L.branches.some((b) => b.scenarioId && act.has(b.scenarioId) && Math.abs(b.start[0] - n.x) < 0.5 && b.start[1] === 0);
          if (isSel || anchorLit) glowDot(x, y, 22, c, 0.5);
          ctx.save();
          ctx.translate(x, y);
          ctx.rotate(Math.PI / 4);
          ctx.fillStyle = `rgba(${c},${(anySelection && !isSel && !anchorLit ? 0.45 : 0.95).toFixed(3)})`;
          ctx.fillRect(-r, -r, r * 2, r * 2);
          ctx.restore();
          if (isSel || isHover || anchorLit) {
            label(n.label, x + 10, y - 14, `13px ${fonts.sans}`, C.ivory, 0.95, "left", 300);
            if (n.sub) label(n.sub, x + 10, y - 30, `10px ${fonts.mono}`, C.fog, 0.9);
          }
          targets.push({ node: n, x, y, r: 10 });
          continue;
        }
        const branch = L.branches.find((b) => (n.scenarioId ? b.scenarioId === n.scenarioId : b.id === n.id));
        const grow = branch ? (reduced ? 1 : ease(clamp((now - (born.get(branch.id) ?? now)) / 1300))) : 1;
        const e = branch ? (emphasis.get(branch.id) ?? 1) : 1;
        if (n.kind === "potential") {
          if (grow < 1) continue;
          ctx.strokeStyle = `rgba(${C.violet},${(0.7 * e + (isHover ? 0.3 : 0)).toFixed(3)})`;
          ctx.setLineDash([2, 3]);
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.arc(x, y, isHover ? 7 : 5, 0, Math.PI * 2);
          ctx.stroke();
          ctx.setLineDash([]);
          if (isHover || isSel) label(n.label, x + 12, y + 4, `12.5px ${fonts.sans}`, C.violet, 0.95, "left", 340);
          targets.push({ node: n, x, y, r: 10 });
          continue;
        }
        // a hypothetical milestone: it materialises when its branch's energy reaches it
        const along = branch && branch.run.length ? (n.stageIndex! < 0 ? 1 : 0.28 + 0.72 * ((n.stageIndex! + 1) / branch.run.length)) : 1;
        const show = clamp((grow - along + 0.08) / 0.12);
        if (show <= 0) continue;
        const color = n.scenarioId === sec ? C.violet : tone(n.confidence);
        const r = (isSel ? 7.5 : isHover ? 6.5 : 5) * show;
        glowDot(x, y, 20 * show, color, (isSel ? 0.7 : 0.4) * e);
        ctx.fillStyle = `rgba(${C.ink},1)`;
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = `rgba(${color},${(0.95 * e).toFixed(3)})`;
        ctx.lineWidth = isSel ? 2 : 1.4;
        ctx.stroke();
        ctx.fillStyle = `rgba(${color},${(0.9 * e).toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(x, y, r * 0.38, 0, Math.PI * 2);
        ctx.fill();
        if ((cam.k > 0.55 && e > 0.5) || isSel || isHover) {
          // never wider than the gap to the next milestone, so neighbouring labels cannot collide
          label(n.label, x, y + (branch && branch.side < 0 ? -16 : 22), `12px ${fonts.sans}`, C.parchment, show * (0.35 + 0.65 * e), "center",
            isSel || isHover ? 260 : Math.max(48, 200 * cam.k - 14));
        }
        targets.push({ node: n, x, y, r: 11 });
      }

      // settle: keep animating while anything is still moving
      const camMoving = Math.abs(goal.x - cam.x) + Math.abs(goal.y - cam.y) + Math.abs(goal.k - cam.k) * 100 > 0.3;
      const emerging = scenarioBranches.some((b) => now - (born.get(b.id) ?? 0) < 1400);
      const easing = [...emphasis.values()].some((v) => v > 0.21 && v < 0.99);
      return intro < 1 || camMoving || emerging || easing || (!still && !reduced) || now - lastInteraction < 300;
    };

    const loop = (now: number) => {
      if (document.hidden) {
        frame = requestAnimationFrame(loop);
        return;
      }
      const again = draw(now);
      if (again) frame = requestAnimationFrame(loop);
      else running = false;
    };
    function kick() {
      lastInteraction = performance.now();
      if (!running) {
        running = true;
        frame = requestAnimationFrame(loop);
      }
    }
    kickRef.current = kick;

    /* ---------------------------------------------------------------- interaction */

    const hit = (x: number, y: number) => {
      for (let i = targets.length - 1; i >= 0; i--) {
        const target = targets[i];
        if (Math.hypot(target.x - x, target.y - y) <= target.r) return target.node;
      }
      return null;
    };
    let drag: { mode: "pan" | "node"; x: number; y: number; moved: boolean; node: LNode | null; base: number } | null = null;
    const pointers = new Map<number, [number, number]>();
    let pinch: { d: number; k: number } | null = null;

    const local = (e: PointerEvent | WheelEvent | MouseEvent): [number, number] => {
      const rect = canvas.getBoundingClientRect();
      return [e.clientX - rect.left, e.clientY - rect.top];
    };
    const onDown = (e: PointerEvent) => {
      canvas.setPointerCapture(e.pointerId);
      const [x, y] = local(e);
      pointers.set(e.pointerId, [x, y]);
      if (pointers.size === 2) {
        const [a, b] = [...pointers.values()];
        pinch = { d: Math.hypot(a[0] - b[0], a[1] - b[1]), k: goal.k };
        drag = null;
        return;
      }
      const node = hit(x, y);
      drag = node?.kind === "stage" && node.scenarioId
        ? { mode: "node", x, y, moved: false, node, base: live.current.offsets[node.scenarioId] ?? 0 }
        : { mode: "pan", x, y, moved: false, node, base: 0 };
      kick();
    };
    const onMove = (e: PointerEvent) => {
      const [x, y] = local(e);
      if (pointers.has(e.pointerId)) pointers.set(e.pointerId, [x, y]);
      if (pinch && pointers.size === 2) {
        const [a, b] = [...pointers.values()];
        const d = Math.hypot(a[0] - b[0], a[1] - b[1]);
        const cx = (a[0] + b[0]) / 2;
        const cy = (a[1] + b[1]) / 2;
        const k2 = clamp(pinch.k * (d / pinch.d), 0.15, 3);
        goal.x = cx - ((cx - goal.x) / goal.k) * k2;
        goal.y = cy - ((cy - goal.y) / goal.k) * k2;
        goal.k = k2;
        kick();
        return;
      }
      if (!drag) {
        const node = hit(x, y);
        const id = node?.id ?? null;
        if (id !== hovered) {
          hovered = id;
          canvas.style.cursor = node ? (node.kind === "stage" ? "grab" : "pointer") : "default";
          kick();
        }
        return;
      }
      const dx = x - drag.x;
      const dy = y - drag.y;
      if (!drag.moved && Math.hypot(dx, dy) > 4) drag.moved = true;
      if (!drag.moved) return;
      if (drag.mode === "pan") {
        goal.x += dx;
        goal.y += dy;
        cam.x += dx;
        cam.y += dy;
        drag.x = x;
        drag.y = y;
        canvas.style.cursor = "grabbing";
      } else if (drag.node?.scenarioId) {
        canvas.style.cursor = "grabbing";
        handlers.current.onDragScenario(drag.node.scenarioId, drag.base + dy / cam.k);
      }
      kick();
    };
    const onUp = (e: PointerEvent) => {
      pointers.delete(e.pointerId);
      if (pointers.size < 2) pinch = null;
      if (drag && !drag.moved) handlers.current.onSelect(drag.node);
      drag = null;
      canvas.style.cursor = hovered ? "pointer" : "default";
      kick();
    };
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const [x, y] = local(e);
      const k2 = clamp(goal.k * Math.exp(-e.deltaY * 0.0015), 0.15, 3);
      goal.x = x - ((x - goal.x) / goal.k) * k2;
      goal.y = y - ((y - goal.y) / goal.k) * k2;
      goal.k = k2;
      kick();
    };
    const onDouble = (e: MouseEvent) => {
      const [x, y] = local(e);
      const node = hit(x, y);
      if (node?.scenarioId) apiRef.current?.focus([node.scenarioId]);
      else {
        const [wx, wy] = toWorld(x, y);
        const k2 = clamp(goal.k * 1.6, 0.15, 3);
        goal.x = x - wx * k2;
        goal.y = y - wy * k2;
        goal.k = k2;
        kick();
      }
    };
    const onKey = (e: KeyboardEvent) => {
      const stepPx = 60;
      if (e.key === "ArrowLeft") goal.x += stepPx;
      else if (e.key === "ArrowRight") goal.x -= stepPx;
      else if (e.key === "ArrowUp") goal.y += stepPx;
      else if (e.key === "ArrowDown") goal.y -= stepPx;
      else if (e.key === "+" || e.key === "=") apiRef.current?.zoom(1.25);
      else if (e.key === "-" || e.key === "_") apiRef.current?.zoom(0.8);
      else if (e.key === "0") apiRef.current?.reset();
      else if (e.key === " ") handlers.current.onTogglePause();
      else if (e.key === "Escape") handlers.current.onSelect(null);
      else return;
      e.preventDefault();
      kick();
    };
    canvas.addEventListener("pointerdown", onDown);
    canvas.addEventListener("pointermove", onMove);
    canvas.addEventListener("pointerup", onUp);
    canvas.addEventListener("pointercancel", onUp);
    canvas.addEventListener("wheel", onWheel, { passive: false });
    canvas.addEventListener("dblclick", onDouble);
    canvas.addEventListener("keydown", onKey);
    kick();
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      canvas.removeEventListener("pointerdown", onDown);
      canvas.removeEventListener("pointermove", onMove);
      canvas.removeEventListener("pointerup", onUp);
      canvas.removeEventListener("pointercancel", onUp);
      canvas.removeEventListener("wheel", onWheel);
      canvas.removeEventListener("dblclick", onDouble);
      canvas.removeEventListener("keydown", onKey);
      apiRef.current = null;
    };
  }, [apiRef]);

  return (
    <canvas
      ref={canvasRef}
      tabIndex={0}
      role="application"
      aria-roledescription="branching timeline"
      aria-label="Alternative futures branching from the repository's real history. Drag to pan, scroll or use plus and minus to zoom, arrow keys to move, Escape to clear the selection, space to pause the motion, 0 to reset."
      className="absolute inset-0 h-full w-full touch-none outline-none"
    />
  );
}
