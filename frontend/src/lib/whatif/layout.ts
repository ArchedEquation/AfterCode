/**
 * Layout for the What If Engine's branching timelines.
 *
 * The repository's real history is the trunk: a horizontal line from its first record to its last
 * commit, with every real starting point (decisions, ambitions, turning points, silences) placed on
 * it by date. Each simulated scenario leaves the trunk at its starting point and runs forward in its
 * own lane, above or below, with its hypothetical milestones spaced along it. A branch of a branch
 * leaves from its parent's last milestone and runs further out. Starting points that have a
 * suggested question but no simulation yet show a faint potential branch.
 *
 * Everything here is pure: the same data always gives the same picture.
 */

import type { Anchor, Confidence, ScenarioSummary, WhatIfSuggestion } from "@/lib/types";

export const HISTORY_WIDTH = 1700;
const RISE = 130; // how far a branch travels while leaving the trunk
const STAGE_DX = 200; // distance between hypothetical milestones
const LANE = 150; // distance between lanes

export type NodeKind = "root" | "anchor" | "end" | "stage" | "potential";

export interface LNode {
  id: string;
  kind: NodeKind;
  x: number;
  y: number;
  label: string;
  sub?: string;
  anchorId?: string;
  scenarioId?: string;
  stageIndex?: number;
  confidence?: Confidence;
  suggestion?: WhatIfSuggestion;
  /** 0..1: where along the trunk (for the drawing-in animation) */
  along?: number;
}

export interface LBranch {
  id: string;
  kind: "history" | "scenario" | "potential";
  scenarioId?: string;
  parentId?: string | null;
  /** cubic segments: start, control 1, control 2, end - then straight runs through the points */
  start: [number, number];
  c1: [number, number];
  c2: [number, number];
  bend: [number, number];
  run: Array<[number, number]>;
  confidence?: Confidence;
  title?: string;
  side: 1 | -1;
}

export interface Layout {
  nodes: LNode[];
  branches: LBranch[];
  /** year marks along the trunk */
  ticks: Array<{ x: number; label: string }>;
  /** where development ends (the last commit); the trunk beyond it holds only later signals */
  devEnd: number;
  bounds: { minX: number; maxX: number; minY: number; maxY: number };
}

function time(value: string | null | undefined): number | null {
  if (!value) return null;
  const t = Date.parse(value);
  return Number.isNaN(t) ? null : t;
}

export function layout(
  anchors: Anchor[],
  scenarios: ScenarioSummary[],
  suggestions: WhatIfSuggestion[],
  history: { created: string | null; last_commit: string | null },
  options: { offsets?: Record<string, number>; collapsed?: Set<string> } = {},
): Layout {
  const offsets = options.offsets ?? {};
  const collapsed = options.collapsed ?? new Set<string>();
  const dated = anchors.map((a) => time(a.date)).filter((t): t is number => t !== null);
  const start = Math.min(time(history.created) ?? Infinity, ...dated);
  const end = Math.max(time(history.last_commit) ?? -Infinity, ...dated);
  const span = Math.max(1, end - start);
  const xOf = (value: string | null): number => {
    const t = time(value);
    return t === null ? HISTORY_WIDTH * 0.92 : ((t - start) / span) * HISTORY_WIDTH;
  };

  const nodes: LNode[] = [];
  const branches: LBranch[] = [];
  nodes.push({ id: "root", kind: "root", x: 0, y: 0, label: "first record", sub: history.created?.slice(0, 10), along: 0 });
  // the last commit sits at its own date; later records (issues, pushes) extend the trunk faintly past it
  const devEnd = history.last_commit ? xOf(history.last_commit) : HISTORY_WIDTH;
  nodes.push({ id: "end", kind: "end", x: devEnd, y: 0, label: "last commit", sub: history.last_commit?.slice(0, 10), along: devEnd / HISTORY_WIDTH });
  branches.push({ id: "history", kind: "history", start: [0, 0], c1: [0, 0], c2: [0, 0], bend: [0, 0], run: [[HISTORY_WIDTH, 0]], side: 1 });

  // undated starting points share the trunk's end, spread so they do not sit on top of each other
  let undated = 0;
  const anchorX = new Map<string, number>();
  for (const a of anchors) {
    let x = xOf(a.date);
    if (time(a.date) === null) x = HISTORY_WIDTH * 0.86 + (undated++ % 6) * 22;
    anchorX.set(a.id, x);
    nodes.push({ id: `anchor:${a.id}`, kind: "anchor", x, y: 0, label: a.title, sub: a.date?.slice(0, 10) ?? "undated", anchorId: a.id, along: x / HISTORY_WIDTH });
  }

  // lanes: each holds branches whose horizontal extents do not overlap
  const occupied = new Map<number, Array<[number, number]>>();
  const take = (lane: number, from: number, to: number) => {
    const list = occupied.get(lane) ?? [];
    list.push([from, to]);
    occupied.set(lane, list);
  };
  const free = (lane: number, from: number, to: number) =>
    !(occupied.get(lane) ?? []).some(([a, b]) => from < b + 40 && to > a - 40);
  const pickLane = (from: number, to: number, preferred: 1 | -1, base = 0): number => {
    for (let step = 1; step < 40; step++) {
      for (const side of [preferred, -preferred] as const) {
        const lane = base + side * step;
        if (base !== 0 && Math.sign(lane) !== Math.sign(base)) continue; // children stay on their parent's side
        if (free(lane, from, to)) return lane;
      }
    }
    return base + preferred * 40;
  };

  const byId = new Map(scenarios.map((s) => [s.id, s]));
  const depth = (s: ScenarioSummary): number => (s.parent_id && byId.has(s.parent_id) ? 1 + depth(byId.get(s.parent_id)!) : 0);
  const ordered = [...scenarios].sort((a, b) => depth(a) - depth(b) || (a.created_at < b.created_at ? -1 : 1));
  const tips = new Map<string, { x: number; y: number; lane: number }>();
  let alternate: 1 | -1 = -1;

  for (const s of ordered) {
    const parent = s.parent_id ? tips.get(s.parent_id) : undefined;
    const stageCount = collapsed.has(s.id) ? 1 : Math.max(1, s.stages);
    let sx: number;
    let sy: number;
    let lane: number;
    if (parent) {
      sx = parent.x;
      sy = parent.y;
      const width = RISE + stageCount * STAGE_DX;
      lane = pickLane(sx, sx + width, (Math.sign(parent.lane) || 1) as 1 | -1, parent.lane);
    } else {
      sx = s.anchor_id && anchorX.has(s.anchor_id) ? anchorX.get(s.anchor_id)! : HISTORY_WIDTH;
      sy = 0;
      const width = RISE + stageCount * STAGE_DX;
      alternate = (alternate === 1 ? -1 : 1) as 1 | -1;
      lane = pickLane(sx, sx + width, alternate);
    }
    const width = RISE + stageCount * STAGE_DX;
    take(lane, sx, sx + width);
    const side = (Math.sign(lane) || 1) as 1 | -1;
    const ly = lane * LANE + (offsets[s.id] ?? 0);
    const bend: [number, number] = [sx + RISE, ly];
    const run: Array<[number, number]> = [];
    for (let i = 0; i < stageCount; i++) {
      const x = sx + RISE + (i + 1) * STAGE_DX;
      run.push([x, ly]);
      const title = collapsed.has(s.id) ? `${s.stages} milestones` : (s.stage_titles?.[i] ?? `Milestone ${i + 1}`);
      nodes.push({
        id: `stage:${s.id}:${i}`, kind: "stage", x, y: ly, label: title, scenarioId: s.id, stageIndex: collapsed.has(s.id) ? -1 : i,
        confidence: s.confidence, sub: collapsed.has(s.id) ? "collapsed" : `milestone ${i + 1}`,
      });
    }
    branches.push({
      id: `scenario:${s.id}`, kind: "scenario", scenarioId: s.id, parentId: s.parent_id, start: [sx, sy],
      c1: [sx + RISE * 0.55, sy], c2: [sx + RISE * 0.35, ly], bend, run, confidence: s.confidence, title: s.title, side,
    });
    tips.set(s.id, { x: run[run.length - 1][0], y: ly, lane });
  }

  // potential branches: suggested questions not yet simulated
  const simulated = new Set(scenarios.map((s) => s.anchor_id));
  let flip: 1 | -1 = 1;
  for (const suggestion of suggestions) {
    if (!suggestion.anchor_id || simulated.has(suggestion.anchor_id) || !anchorX.has(suggestion.anchor_id)) continue;
    const x = anchorX.get(suggestion.anchor_id)!;
    flip = (flip === 1 ? -1 : 1) as 1 | -1;
    const y = flip * 78;
    branches.push({
      id: `potential:${suggestion.anchor_id}:${suggestion.question}`, kind: "potential", start: [x, 0], c1: [x + 40, 0], c2: [x + 30, y],
      bend: [x + 70, y], run: [[x + 120, y]], side: flip, title: suggestion.question,
    });
    nodes.push({ id: `potential:${suggestion.anchor_id}:${suggestion.question}`, kind: "potential", x: x + 120, y, label: suggestion.question,
                 anchorId: suggestion.anchor_id, suggestion });
  }

  const ticks: Array<{ x: number; label: string }> = [];
  if (Number.isFinite(start) && Number.isFinite(end)) {
    const first = new Date(start).getUTCFullYear() + 1;
    const last = new Date(end).getUTCFullYear();
    const step = Math.max(1, Math.ceil((last - first + 1) / 10));
    for (let y = first; y <= last; y += step) ticks.push({ x: ((Date.UTC(y, 0, 1) - start) / span) * HISTORY_WIDTH, label: String(y) });
  }
  const xs = nodes.map((n) => n.x);
  const ys = nodes.map((n) => n.y);
  return { nodes, branches, ticks, devEnd, bounds: { minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys, -120), maxY: Math.max(...ys, 120) } };
}

/** A point along a branch at progress t (0..1): the rising curve first, then the straight run. */
export function pointAt(b: LBranch, t: number): [number, number] {
  const curveShare = b.kind === "history" ? 0 : 0.28;
  if (t <= curveShare && curveShare > 0) {
    const u = t / curveShare;
    const m = 1 - u;
    return [
      m * m * m * b.start[0] + 3 * m * m * u * b.c1[0] + 3 * m * u * u * b.c2[0] + u * u * u * b.bend[0],
      m * m * m * b.start[1] + 3 * m * m * u * b.c1[1] + 3 * m * u * u * b.c2[1] + u * u * u * b.bend[1],
    ];
  }
  const from: [number, number] = b.kind === "history" ? b.start : b.bend;
  const pts = [from, ...b.run];
  const u = curveShare > 0 ? (t - curveShare) / (1 - curveShare) : t;
  const total = pts.slice(1).reduce((acc, p, i) => acc + Math.hypot(p[0] - pts[i][0], p[1] - pts[i][1]), 0) || 1;
  let left = u * total;
  for (let i = 1; i < pts.length; i++) {
    const seg = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    if (left <= seg || i === pts.length - 1) {
      const k = seg ? Math.min(1, left / seg) : 0;
      return [pts[i - 1][0] + (pts[i][0] - pts[i - 1][0]) * k, pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * k];
    }
    left -= seg;
  }
  return pts[pts.length - 1];
}

/** The scenario and every ancestor up to the trunk: the path a selection lights up. */
export function lineage(scenarios: ScenarioSummary[], id: string | null): Set<string> {
  const out = new Set<string>();
  const byId = new Map(scenarios.map((s) => [s.id, s]));
  let current = id ? byId.get(id) : undefined;
  while (current && !out.has(current.id)) {
    out.add(current.id);
    current = current.parent_id ? byId.get(current.parent_id) : undefined;
  }
  return out;
}
