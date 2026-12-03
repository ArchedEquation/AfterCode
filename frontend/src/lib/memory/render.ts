/**
 * Canvas renderer for the Living Memory.
 *
 * Nothing moves unless it means something: nodes sit still once the layout has settled, light
 * travels only along threads that are selected or hovered, and emphasis fades rather than jumps.
 * Drawing is batched by relation and state, culled to the viewport, and simplified with distance
 * (level of detail). Labels are placed by priority into a screen-space occupancy grid that also
 * holds the nodes and the interface panels, so no label covers another label, a node or a control.
 */
import { COLORS, REGIONS, relationOf, type Region, type Shape } from "@/lib/entities";
import { ELLIPSE, type Model } from "@/lib/memory/model";

export interface Camera {
  x: number;
  y: number;
  k: number;
}

export interface Fonts {
  sans: string;
  serif: string;
  mono: string;
}

export interface Rect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface ClusterHit extends Rect {
  sector: number;
  /** facet index inside the sector, -1 = the whole region */
  facet: number;
}

export type Mode = "memory" | "investigate" | "time";

export interface View {
  cam: Camera;
  /** zoom at which the whole map fits; labels and detail are tiered relative to it */
  kFit: number;
  width: number;
  height: number;
  dpr: number;
  /** animation clock in seconds (frozen while ambient motion is off) */
  clock: number;
  mode: Mode;
  hover: number;
  hoverEdge: number;
  selected: number;
  selectedEdge: number;
  drag: number;
  /** a record lit up by the time replay as it pauses on a milestone */
  spotlight: number;
  /** emphasised nodes; null = everything is emphasised */
  focus: Uint8Array | null;
  /** emphasised edges; null = derived from focused nodes */
  focusEdges: Uint8Array | null;
  /** edges followed during an investigation (drawn as a trail) */
  trail: Set<number>;
  /** nodes passing the filters */
  visible: Uint8Array;
  /** edges passing the relation filters */
  edgeVisible: Uint8Array;
  timeMode: boolean;
  timeStart: number;
  timeEnd: number;
  playing: boolean;
  labels: boolean;
  edges: boolean;
  clusters: boolean;
  rings: boolean;
  bundle: boolean;
  ambient: boolean;
  searchHits: Set<number> | null;
  regionFocus: number;
  fonts: Fonts;
  /** displayed positions (glide toward the layout after a reset) */
  px: Float32Array;
  py: Float32Array;
  glide: boolean;
  /** displayed emphasis per node, eased toward the target */
  emph: Float32Array;
  order: Int32Array;
  /** interface panels, in screen pixels, that labels must not cover */
  obstacles: Rect[];
  /** clickable cluster names drawn this frame */
  clusterHits: ClusterHit[];
  /** edges drawn this frame (for picking) */
  drawnEdges: Int32Array;
  drawnEdgeCount: number;
  /** node label boxes placed this frame (screen pixels) */
  labelBoxes: Array<Rect & { node: number }>;
  /** bumped when positions or visibility change enough to redraw the cluster shading */
  cloudVersion: number;
  /** something other than the ambient clock changed since the last frame */
  sceneDirty: boolean;
}

/* ---------------------------------------------------------------- colour */

const rgbCache = new Map<string, [number, number, number]>();
function rgb(hex: string): [number, number, number] {
  let value = rgbCache.get(hex);
  if (!value) {
    const n = parseInt(hex.slice(1), 16);
    value = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
    rgbCache.set(hex, value);
  }
  return value;
}
export function rgba(hex: string, alpha: number): string {
  const [r, g, b] = rgb(hex);
  return `rgba(${r},${g},${b},${Math.max(0, Math.min(1, alpha)).toFixed(3)})`;
}

const glowCache = new Map<string, HTMLCanvasElement>();
function glowSprite(hex: string, soft = false): HTMLCanvasElement {
  const key = `${hex}${soft ? "s" : ""}`;
  let sprite = glowCache.get(key);
  if (!sprite) {
    sprite = document.createElement("canvas");
    sprite.width = sprite.height = 64;
    const c = sprite.getContext("2d")!;
    const g = c.createRadialGradient(32, 32, 0, 32, 32, 32);
    if (soft) {
      g.addColorStop(0, rgba(hex, 1));
      g.addColorStop(0.5, rgba(hex, 0.45));
      g.addColorStop(1, rgba(hex, 0));
    } else {
      g.addColorStop(0, rgba(hex, 0.55));
      g.addColorStop(0.35, rgba(hex, 0.18));
      g.addColorStop(1, rgba(hex, 0));
    }
    c.fillStyle = g;
    c.fillRect(0, 0, 64, 64);
    glowCache.set(key, sprite);
  }
  return sprite;
}

export const REGION_COLOR: Record<Region, string> = {
  origins: COLORS.ivory,
  evolution: COLORS.cyan,
  milestones: COLORS.amber,
  decisions: COLORS.amber,
  discussions: COLORS.parchment,
  unfinished: COLORS.violet,
  architecture: COLORS.teal,
  contributors: COLORS.teal,
};

/* ---------------------------------------------------------------- shapes */

function polygon(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, sides: number, rotation: number) {
  for (let i = 0; i <= sides; i++) {
    const a = rotation + (i / sides) * Math.PI * 2;
    const px = x + Math.cos(a) * r;
    const py = y + Math.sin(a) * r;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
}

/** Draw one entity shape in world units. `fill` is the ambition/decision completeness (0..1, -1 = unknown). */
export function drawShape(ctx: CanvasRenderingContext2D, shape: Shape, x: number, y: number, r: number, color: string, alpha: number, fill: number, k: number) {
  const line = Math.max(0.9 / k, r * 0.16);
  ctx.lineWidth = line;
  ctx.strokeStyle = rgba(color, alpha);
  ctx.fillStyle = rgba(color, alpha);
  ctx.beginPath();
  switch (shape) {
    case "dot":
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
      return;
    case "ring":
      ctx.arc(x, y, r * 0.86, 0, Math.PI * 2);
      ctx.fillStyle = rgba(color, alpha * 0.1);
      ctx.fill();
      ctx.stroke();
      return;
    case "merge":
      ctx.arc(x, y, r * 0.86, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(x, y, r * 0.32, 0, Math.PI * 2);
      ctx.fill();
      return;
    case "diamond":
      polygon(ctx, x, y, r * 1.12, 4, 0);
      ctx.fillStyle = rgba(color, alpha * 0.4);
      ctx.fill();
      ctx.stroke();
      return;
    case "hex":
      polygon(ctx, x, y, r, 6, Math.PI / 6);
      // a documented decision is solid; an inferred one is drawn only in outline
      ctx.fillStyle = rgba(color, alpha * (fill >= 1 ? 0.42 : 0.06));
      ctx.fill();
      ctx.stroke();
      return;
    case "partial": {
      ctx.setLineDash([r * 0.32, r * 0.28]);
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.strokeStyle = rgba(color, alpha * 0.75);
      ctx.stroke();
      ctx.setLineDash([]);
      if (fill > 0) {
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.arc(x, y, r * 0.86, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * Math.min(1, fill));
        ctx.closePath();
        ctx.fillStyle = rgba(color, alpha * 0.55);
        ctx.fill();
      } else if (fill < 0) {
        ctx.beginPath();
        ctx.arc(x, y, r * 0.18, 0, Math.PI * 2);
        ctx.fill();
      }
      return;
    }
    case "beacon": {
      for (let i = 0; i <= 8; i++) {
        const a = -Math.PI / 2 + (i / 8) * Math.PI * 2;
        const rr = i % 2 === 0 ? r * 1.25 : r * 0.42;
        const px = x + Math.cos(a) * rr;
        const py = y + Math.sin(a) * rr;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.fillStyle = rgba(color, alpha * 0.92);
      ctx.fill();
      return;
    }
    case "identity":
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(x, y, r * 0.5, 0, Math.PI * 2);
      ctx.fillStyle = rgba(color, alpha * 0.7);
      ctx.fill();
      return;
    case "block":
      ctx.rect(x - r * 0.82, y - r * 0.82, r * 1.64, r * 1.64);
      ctx.fillStyle = rgba(color, alpha * 0.2);
      ctx.fill();
      ctx.stroke();
      return;
    case "sheet":
      ctx.moveTo(x - r * 0.62, y - r * 0.85);
      ctx.lineTo(x + r * 0.25, y - r * 0.85);
      ctx.lineTo(x + r * 0.62, y - r * 0.45);
      ctx.lineTo(x + r * 0.62, y + r * 0.85);
      ctx.lineTo(x - r * 0.62, y + r * 0.85);
      ctx.closePath();
      ctx.fillStyle = rgba(color, alpha * 0.12);
      ctx.fill();
      ctx.stroke();
      return;
    case "tick":
      ctx.moveTo(x - r * 0.7, y - r * 0.7);
      ctx.lineTo(x + r * 0.7, y + r * 0.7);
      ctx.moveTo(x + r * 0.7, y - r * 0.7);
      ctx.lineTo(x - r * 0.7, y + r * 0.7);
      ctx.stroke();
      return;
    case "origin":
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.strokeStyle = rgba(color, alpha * 0.45);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(x, y, r * 0.58, 0, Math.PI * 2);
      ctx.strokeStyle = rgba(color, alpha);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(x, y, r * 0.2, 0, Math.PI * 2);
      ctx.fill();
      return;
  }
}

/* ---------------------------------------------------------------- geometry caches */

interface Cache {
  contours: Map<number, Path2D>;
  bands: Map<number, Path2D>;
  corridors: Map<number, [number, number]>;
  cloud: { version: number; canvas: HTMLCanvasElement; x0: number; y0: number; scale: number } | null;
  widths: Map<string, number>;
  edgeLayer: HTMLCanvasElement | null;
}
const caches = new WeakMap<Model, Cache>();
function cacheOf(model: Model): Cache {
  let cache = caches.get(model);
  if (!cache) {
    cache = { contours: new Map(), bands: new Map(), corridors: new Map(), cloud: null, widths: new Map(), edgeLayer: null };
    caches.set(model, cache);
  }
  return cache;
}

const SAMPLES = 220;

/** Points of the contour of one moment, all the way round the map. */
function contourPoints(model: Model, time: number, samples = SAMPLES): Float32Array {
  const points = new Float32Array(samples * 2);
  for (let i = 0; i < samples; i++) {
    const angle = (i / samples) * Math.PI * 2;
    const rn = model.radiusOfU(model.uAt(time, angle));
    points[i * 2] = Math.cos(angle) * rn * ELLIPSE;
    points[i * 2 + 1] = Math.sin(angle) * rn;
  }
  return points;
}

function contourPath(model: Model, time: number): Path2D {
  const cache = cacheOf(model);
  let path = cache.contours.get(time);
  if (!path) {
    path = new Path2D();
    const pts = contourPoints(model, time);
    path.moveTo(pts[0], pts[1]);
    for (let i = 2; i < pts.length; i += 2) path.lineTo(pts[i], pts[i + 1]);
    path.closePath();
    cache.contours.set(time, path);
  }
  return path;
}

function bandPath(model: Model, index: number): Path2D {
  const cache = cacheOf(model);
  let path = cache.bands.get(index);
  if (!path) {
    const phase = model.phases[index];
    const a = contourPoints(model, phase.start);
    const b = contourPoints(model, phase.end);
    path = new Path2D();
    path.moveTo(a[0], a[1]);
    for (let i = 2; i < a.length; i += 2) path.lineTo(a[i], a[i + 1]);
    path.closePath();
    path.moveTo(b[0], b[1]);
    for (let i = b.length - 2; i >= 0; i -= 2) path.lineTo(b[i], b[i + 1]);
    path.closePath();
    cache.bands.set(index, path);
  }
  return path;
}

function corridorOf(model: Model, a: number, b: number): [number, number] {
  const cache = cacheOf(model);
  const key = a * 64 + b;
  let point = cache.corridors.get(key);
  if (!point) {
    point = model.corridor(a, b);
    cache.corridors.set(key, point);
  }
  return point;
}

/** Region shading: a soft field drawn from where each region's records actually are. */
function cloudLayer(model: Model, view: View) {
  const cache = cacheOf(model);
  if (cache.cloud && cache.cloud.version === view.cloudVersion) return cache.cloud;
  const extentX = model.outer * ELLIPSE + 90;
  const extentY = model.outer + 90;
  const scale = 640 / (extentX * 2);
  const canvas = cache.cloud?.canvas ?? document.createElement("canvas");
  canvas.width = 640;
  canvas.height = Math.round(extentY * 2 * scale);
  const c = canvas.getContext("2d")!;
  c.clearRect(0, 0, canvas.width, canvas.height);
  c.globalCompositeOperation = "source-over";
  for (let i = 0; i < model.nodes.length; i++) {
    if (!view.visible[i]) continue;
    const node = model.nodes[i];
    if (node.region === "origins") continue;
    const radius = (26 + node.r * 2.4) * scale;
    const x = (model.nodes[i].x + extentX) * scale;
    const y = (model.nodes[i].y + extentY) * scale;
    c.globalAlpha = 0.07;
    c.drawImage(glowSprite(REGION_COLOR[node.region], true), x - radius, y - radius, radius * 2, radius * 2);
  }
  c.globalAlpha = 1;
  cache.cloud = { version: view.cloudVersion, canvas, x0: -extentX, y0: -extentY, scale };
  return cache.cloud;
}

/* ---------------------------------------------------------------- frame */

const MONTH = new Intl.DateTimeFormat("en-GB", { month: "short", year: "numeric", timeZone: "UTC" });

function quad(p0: number, c: number, p1: number, t: number) {
  const u = 1 - t;
  return u * u * p0 + 2 * u * t * c + t * t * p1;
}

/**
 * Displayed positions and emphasis. Returns true while something is still easing (so the loop
 * keeps drawing), false once everything has arrived.
 */
export function updatePositions(model: Model, view: View, targetEmphasis: (i: number) => number): boolean {
  const { px, py, emph } = view;
  let moving = false;
  for (let i = 0; i < model.nodes.length; i++) {
    const n = model.nodes[i];
    if (view.glide && i !== view.drag) {
      const dx = n.x - px[i];
      const dy = n.y - py[i];
      if (Math.abs(dx) > 0.3 || Math.abs(dy) > 0.3) {
        px[i] += dx * 0.16;
        py[i] += dy * 0.16;
        moving = true;
      } else {
        px[i] = n.x;
        py[i] = n.y;
      }
    } else {
      px[i] = n.x;
      py[i] = n.y;
    }
    const target = targetEmphasis(i);
    const d = target - emph[i];
    if (Math.abs(d) > 0.01) {
      emph[i] += d * 0.2;
      moving = true;
    } else {
      emph[i] = target;
    }
  }
  if (!moving) view.glide = false;
  return moving;
}

export function nodeShown(model: Model, view: View, i: number): boolean {
  if (!view.visible[i]) return false;
  return !view.timeMode || model.nodes[i].reveal <= view.timeEnd;
}

function edgeShown(model: Model, view: View, e: number): boolean {
  const edge = model.edges[e];
  if (!view.edgeVisible[e] || !nodeShown(model, view, edge.s) || !nodeShown(model, view, edge.t)) return false;
  return !view.timeMode || edge.reveal <= view.timeEnd;
}

/**
 * Control point of a thread: a gentle curve, pulled into a shared corridor between regions when
 * bundling. Threads in a settled focus (the selection, its links, a path, the trail) are drawn
 * on their own; hovering never changes a thread's shape, so it cannot slip away from the pointer.
 */
function controlPoint(model: Model, view: View, e: number): [number, number] {
  const edge = model.edges[e];
  const own = e === view.selectedEdge || view.trail.has(e) || (view.focusEdges !== null && view.focusEdges[e] === 1);
  const sx = view.px[edge.s];
  const sy = view.py[edge.s];
  const tx = view.px[edge.t];
  const ty = view.py[edge.t];
  const bend = own ? edge.bend * 0.6 : edge.bend;
  const cx = (sx + tx) / 2 - (ty - sy) * bend;
  const cy = (sy + ty) / 2 + (tx - sx) * bend;
  const a = model.nodes[edge.s].sector;
  const b = model.nodes[edge.t].sector;
  if (!view.bundle || own || a === b || a < 0 || b < 0) return [cx, cy];
  const [kx, ky] = corridorOf(model, Math.min(a, b), Math.max(a, b));
  const beta = 0.55;
  return [cx * (1 - beta) + kx * beta, cy * (1 - beta) + ky * beta];
}

/** A point along a drawn thread (t = 0 at its source, 1 at its target), in world units. */
export function edgePoint(model: Model, view: View, e: number, t: number): [number, number] {
  const edge = model.edges[e];
  const [cx, cy] = controlPoint(model, view, e);
  return [quad(view.px[edge.s], cx, view.px[edge.t], t), quad(view.py[edge.s], cy, view.py[edge.t], t)];
}

/** Relative zoom: 1 = the whole map fits the screen. */
export function zoomLevel(view: View): number {
  return view.cam.k / (view.kFit || view.cam.k);
}

export function drawFrame(ctx: CanvasRenderingContext2D, model: Model, view: View) {
  const { cam, width, height, dpr, px, py } = view;
  const k = cam.k;
  const z = zoomLevel(view);
  const cache = cacheOf(model);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, width, height);

  const toWorld = (sx: number, sy: number) => [(sx - width / 2) / k + cam.x, (sy - height / 2) / k + cam.y];
  const toScreen = (x: number, y: number) => [(x - cam.x) * k + width / 2, (y - cam.y) * k + height / 2];
  const [wx0, wy0] = toWorld(-40, -40);
  const [wx1, wy1] = toWorld(width + 40, height + 40);
  const inView = (x: number, y: number, pad: number) => x > wx0 - pad && x < wx1 + pad && y > wy0 - pad && y < wy1 + pad;

  // ambient dust, in screen space and very faint
  if (view.ambient) {
    ctx.fillStyle = "rgba(116,226,244,0.07)";
    for (let i = 0; i < 42; i++) {
      const seedX = ((i * 0.618034) % 1) * width;
      const seedY = ((i * 0.381966 + 0.13) % 1) * height;
      const x = (seedX + Math.sin(view.clock * 0.05 + i) * 30 + view.clock * (2 + (i % 5))) % width;
      const y = (seedY + Math.cos(view.clock * 0.04 + i * 1.7) * 24) % height;
      const s = 0.8 + (i % 3) * 0.5;
      ctx.fillRect(x, y, s, s);
    }
  }

  ctx.setTransform(dpr * k, 0, 0, dpr * k, dpr * (width / 2 - cam.x * k), dpr * (height / 2 - cam.y * k));

  // --- the ground: origin glow, region shading, periods, year contours ------------------------
  const core = ctx.createRadialGradient(0, 0, 0, 0, 0, model.inner * 2.2);
  core.addColorStop(0, "rgba(52,214,194,0.09)");
  core.addColorStop(1, "rgba(52,214,194,0)");
  ctx.fillStyle = core;
  ctx.beginPath();
  ctx.arc(0, 0, model.inner * 2.2, 0, Math.PI * 2);
  ctx.fill();

  if (view.clusters) {
    const cloud = cloudLayer(model, view);
    ctx.globalAlpha = 0.85;
    ctx.drawImage(cloud.canvas, cloud.x0, cloud.y0, cloud.canvas.width / cloud.scale, cloud.canvas.height / cloud.scale);
    ctx.globalAlpha = 1;
  }

  if (view.rings) {
    model.phases.forEach((phase, index) => {
      const quiet = phase.kind === "inactivity";
      ctx.fillStyle = quiet ? "rgba(10,13,18,0.55)" : index % 2 === 0 ? "rgba(240,180,92,0.028)" : "rgba(240,180,92,0.018)";
      ctx.fill(bandPath(model, index), "evenodd");
    });
    ctx.lineWidth = 1 / k;
    for (const year of model.years) {
      ctx.strokeStyle = year.year % 5 === 0 ? "rgba(116,226,244,0.16)" : "rgba(116,226,244,0.095)";
      ctx.stroke(contourPath(model, year.time));
    }
    // the outer edge of the record
    ctx.strokeStyle = "rgba(237,231,217,0.07)";
    ctx.setLineDash([3 / k, 6 / k]);
    ctx.beginPath();
    ctx.ellipse(0, 0, (model.outer + 14) * ELLIPSE, model.outer + 14, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);
    if (view.ambient && model.years.length) {
      // a slow light travelling round the latest contour
      const last = model.years[model.years.length - 1].time;
      const start = (view.clock * 0.045) % (Math.PI * 2);
      ctx.strokeStyle = "rgba(116,226,244,0.14)";
      ctx.lineWidth = 1.4 / k;
      ctx.beginPath();
      for (let i = 0; i <= 24; i++) {
        const angle = start + (i / 24) * 0.55;
        const rn = model.radiusOfU(model.uAt(last, angle));
        const x = Math.cos(angle) * rn * ELLIPSE;
        const y = Math.sin(angle) * rn;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
  }

  if (view.clusters) {
    // region seams and, closer in, facet seams
    ctx.lineWidth = 1 / k;
    ctx.strokeStyle = "rgba(237,231,217,0.05)";
    ctx.beginPath();
    model.sectors.forEach((sector, s) => {
      const next = model.sectors[(s + 1) % model.sectors.length];
      let gapMid = (sector.end + next.start + (s === model.sectors.length - 1 ? Math.PI * 2 : 0)) / 2;
      if (model.sectors.length === 1) gapMid = sector.end;
      const [ax, ay] = model.point(model.inner * 1.02, gapMid);
      const [bx, by] = model.point(model.outer + 30, gapMid);
      ctx.moveTo(ax, ay);
      ctx.lineTo(bx, by);
    });
    ctx.stroke();
    if (z > 1.6) {
      ctx.strokeStyle = "rgba(237,231,217,0.035)";
      ctx.setLineDash([2 / k, 5 / k]);
      ctx.beginPath();
      for (const sector of model.sectors) {
        for (let f = 1; f < sector.facets.length; f++) {
          const angle = (sector.facets[f - 1].end + sector.facets[f].start) / 2;
          const [ax, ay] = model.point(model.inner * 1.1, angle);
          const [bx, by] = model.point(model.outer + 8, angle);
          ctx.moveTo(ax, ay);
          ctx.lineTo(bx, by);
        }
      }
      ctx.stroke();
      ctx.setLineDash([]);
    }
  }

  if (view.regionFocus >= 0) {
    const sector = model.sectors[view.regionFocus];
    if (sector) {
      ctx.fillStyle = rgba(REGION_COLOR[sector.region], 0.04);
      ctx.beginPath();
      for (let i = 0; i <= 40; i++) {
        const angle = sector.start + ((sector.end - sector.start) * i) / 40;
        const [x, y] = model.point(model.outer + 20, angle);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      for (let i = 40; i >= 0; i--) {
        const angle = sector.start + ((sector.end - sector.start) * i) / 40;
        const [x, y] = model.point(model.inner, angle);
        ctx.lineTo(x, y);
      }
      ctx.closePath();
      ctx.fill();
    }
  }

  if (view.timeMode) {
    const frontier = contourPoints(model, view.timeEnd, 180);
    for (let pass = 3; pass >= 1; pass--) {
      ctx.lineWidth = (pass * 2.4) / k;
      ctx.strokeStyle = `rgba(240,180,92,${(0.07 * (4 - pass)).toFixed(3)})`;
      ctx.beginPath();
      ctx.moveTo(frontier[0], frontier[1]);
      for (let i = 2; i < frontier.length; i += 2) ctx.lineTo(frontier[i], frontier[i + 1]);
      ctx.closePath();
      ctx.stroke();
    }
    if (view.timeStart > model.t0) {
      const from = contourPoints(model, view.timeStart, 180);
      ctx.lineWidth = 1 / k;
      ctx.strokeStyle = "rgba(240,180,92,0.3)";
      ctx.setLineDash([4 / k, 4 / k]);
      ctx.beginPath();
      ctx.moveTo(from[0], from[1]);
      for (let i = 2; i < from.length; i += 2) ctx.lineTo(from[i], from[i + 1]);
      ctx.closePath();
      ctx.stroke();
      ctx.setLineDash([]);
    }
  }

  // --- threads --------------------------------------------------------------------------------
  const hasFocus = view.focus !== null;
  const loudEdge = (e: number) => {
    if (e === view.selectedEdge || e === view.hoverEdge || view.trail.has(e)) return true;
    if (view.focusEdges) return view.focusEdges[e] === 1;
    if (view.focus) return view.focus[model.edges[e].s] === 1 && view.focus[model.edges[e].t] === 1;
    return false;
  };
  const hoverEdges = view.hover >= 0 ? new Set(model.nodes[view.hover].edges) : view.drag >= 0 ? new Set(model.nodes[view.drag].edges) : null;

  const buckets = new Map<string, number[]>();
  if (view.drawnEdges.length < model.edges.length) view.drawnEdges = new Int32Array(model.edges.length);
  let drawn = 0;
  for (let e = 0; e < model.edges.length; e++) {
    const edge = model.edges[e];
    if (!edgeShown(model, view, e)) continue;
    const loud = loudEdge(e) || (hoverEdges?.has(e) ?? false);
    if (!view.edges && !loud) continue;
    // authorship would blanket the map; it appears when a person or one of their records is in focus
    if (edge.type === "AUTHORED_BY" && !loud) continue;
    const sx = px[edge.s];
    const sy = py[edge.s];
    const tx = px[edge.t];
    const ty = py[edge.t];
    if (Math.max(sx, tx) < wx0 - 200 || Math.min(sx, tx) > wx1 + 200 || Math.max(sy, ty) < wy0 - 200 || Math.min(sy, ty) > wy1 + 200) continue;
    view.drawnEdges[drawn++] = e;
    const state = loud ? "L" : hasFocus ? "D" : "N";
    const key = `${edge.type}|${state}|${edge.data.origin}`;
    let list = buckets.get(key);
    if (!list) buckets.set(key, (list = []));
    list.push(e);
  }
  view.drawnEdgeCount = drawn;

  // quieter when crowded, clearer when close
  const density = Math.min(1, 900 / Math.max(1, drawn));
  const baseAlpha = Math.min(0.3, (0.07 + 0.06 * Math.min(3, z)) * (0.55 + 0.45 * density));
  const arrows = z >= 2.2;
  const paintBucket = (c: CanvasRenderingContext2D, key: string, list: number[]) => {
    const [type, state, origin] = key.split("|");
    const style = relationOf(type);
    const loud = state === "L";
    // dashes are legible only up close or in focus; from afar an inferred thread is fainter
    const dashed = loud || z >= 1.6;
    const alpha = loud ? 0.9 : state === "D" ? 0.03 : baseAlpha * (origin === "inferred" && !dashed ? 0.6 : 1);
    if (loud) {
      // a soft halo under the threads in focus
      c.strokeStyle = rgba(style.color, 0.12);
      c.lineWidth = (style.width * 5) / k;
      c.beginPath();
      for (const e of list) {
        const edge = model.edges[e];
        const [cx, cy] = controlPoint(model, view, e);
        c.moveTo(px[edge.s], py[edge.s]);
        c.quadraticCurveTo(cx, cy, px[edge.t], py[edge.t]);
      }
      c.stroke();
    }
    c.strokeStyle = rgba(style.color, alpha);
    c.lineWidth = (style.width * (loud ? 1.6 : 1)) / k;
    const dash = !dashed ? [] : origin === "inferred" ? [4, 4] : style.dash;
    c.setLineDash(dash.map((d) => d / k));
    c.beginPath();
    for (const e of list) {
      const edge = model.edges[e];
      const [cx, cy] = controlPoint(model, view, e);
      c.moveTo(px[edge.s], py[edge.s]);
      c.quadraticCurveTo(cx, cy, px[edge.t], py[edge.t]);
    }
    c.stroke();
    c.setLineDash([]);

    // direction: a small arrowhead where the thread meets the record it points to
    if ((loud || (arrows && state === "N")) && type !== "AUTHORED_BY") {
      c.fillStyle = rgba(style.color, loud ? 0.95 : Math.min(0.6, alpha * 2.2));
      c.beginPath();
      const size = (loud ? 5 : 3.6) / k;
      for (const e of list) {
        const edge = model.edges[e];
        const [cx, cy] = controlPoint(model, view, e);
        const sx = px[edge.s];
        const sy = py[edge.s];
        const tx = px[edge.t];
        const ty = py[edge.t];
        const length = Math.hypot(tx - sx, ty - sy) || 1;
        const t = Math.max(0.5, Math.min(0.98, 1 - (model.nodes[edge.t].r + 2.5 / k) / length));
        const x = quad(sx, cx, tx, t);
        const y = quad(sy, cy, ty, t);
        const dx = 2 * (1 - t) * (cx - sx) + 2 * t * (tx - cx);
        const dy = 2 * (1 - t) * (cy - sy) + 2 * t * (ty - cy);
        const d = Math.hypot(dx, dy) || 1;
        const ux = dx / d;
        const uy = dy / d;
        c.moveTo(x, y);
        c.lineTo(x - ux * size - uy * size * 0.55, y - uy * size + ux * size * 0.55);
        c.lineTo(x - ux * size + uy * size * 0.55, y - uy * size - ux * size * 0.55);
        c.closePath();
      }
      c.fill();
    }
  };

  // The quiet threads change only when the scene does (camera, positions, focus, filters), so
  // they are drawn once into a layer and reused while only the ambient light moves.
  const layerW = ctx.canvas.width;
  const layerH = ctx.canvas.height;
  let layer = cache.edgeLayer;
  if (view.sceneDirty || !layer || layer.width !== layerW || layer.height !== layerH) {
    if (!layer) layer = cache.edgeLayer = document.createElement("canvas");
    if (layer.width !== layerW || layer.height !== layerH) {
      layer.width = layerW;
      layer.height = layerH;
    }
    const lc = layer.getContext("2d")!;
    lc.setTransform(1, 0, 0, 1, 0, 0);
    lc.clearRect(0, 0, layerW, layerH);
    lc.setTransform(dpr * k, 0, 0, dpr * k, dpr * (width / 2 - cam.x * k), dpr * (height / 2 - cam.y * k));
    for (const [key, list] of buckets) if (!key.includes("|L|")) paintBucket(lc, key, list);
  }
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.drawImage(layer, 0, 0);
  ctx.restore();
  for (const [key, list] of buckets) if (key.includes("|L|")) paintBucket(ctx, key, list);

  // --- light travelling along the threads in focus, in the direction the record states ----------
  const previous = ctx.globalCompositeOperation;
  ctx.globalCompositeOperation = "lighter";
  for (const [key, list] of buckets) {
    const [type, state] = key.split("|");
    if (state !== "L" || type === "AUTHORED_BY") continue;
    const style = relationOf(type);
    const size = 2.4 / k;
    ctx.fillStyle = rgba(style.color, 0.95);
    for (const e of list) {
      const edge = model.edges[e];
      const [cx, cy] = controlPoint(model, view, e);
      const speed = 0.16 + style.flow * 0.1;
      for (let p = 0; p < 3; p++) {
        const t = (view.clock * speed + edge.phase + p / 3) % 1;
        const x = quad(px[edge.s], cx, px[edge.t], t);
        const y = quad(py[edge.s], cy, py[edge.t], t);
        ctx.fillRect(x - size / 2, y - size / 2, size, size);
      }
    }
  }
  ctx.globalCompositeOperation = previous;

  // --- nodes ----------------------------------------------------------------------------------
  const flashWindow = (model.t1 - model.t0) * 0.035;
  const labelCandidates: Array<{ i: number; priority: number }> = [];
  const discs: Array<[number, number, number]> = [];
  const neighbourOfSelection = view.selected >= 0 ? new Set(model.nodes[view.selected].neighbors) : null;
  const labelCut = z < 1.35 ? 0.93 : z < 2.1 ? 0.76 : z < 3.2 ? 0.5 : z < 4.6 ? 0.26 : 0;
  for (let o = 0; o < view.order.length; o++) {
    const i = view.order[o];
    if (!nodeShown(model, view, i)) continue;
    const node = model.nodes[i];
    const x = px[i];
    const y = py[i];
    if (!inView(x, y, node.r * 4)) continue;
    const e = view.emph[i];
    const special = i === view.selected || i === view.hover || i === view.drag || i === view.spotlight || (view.searchHits?.has(i) ?? false);
    let alpha = 0.1 + 0.84 * e;
    if (special) alpha = 0.96;
    if (view.timeMode && node.reveal < view.timeStart) alpha *= 0.3;
    const fresh = view.timeMode && view.playing && view.timeEnd - node.reveal < flashWindow;
    const screenR = node.r * k;
    const color = node.style.color;

    if ((node.importance > 0.82 && e > 0.5) || special || fresh) {
      const pulse = special ? 0.9 : fresh ? 0.85 : view.ambient ? 0.2 + 0.12 * Math.sin(view.clock * 1.1 + node.phase) : 0.24;
      const g = node.r * (special ? 4.8 : 3.4);
      ctx.globalAlpha = pulse * e;
      if (special) ctx.globalAlpha = pulse;
      ctx.drawImage(glowSprite(color), x - g, y - g, g * 2, g * 2);
      ctx.globalAlpha = 1;
    }
    if (screenR < 1.15 && !special) {
      const s = 1.7 / k;
      ctx.fillStyle = rgba(color, alpha * 0.85);
      ctx.fillRect(x - s / 2, y - s / 2, s, s);
    } else {
      drawShape(ctx, node.style.shape, x, y, node.r * (fresh ? 1.35 : 1), color, alpha, node.fill, k);
    }
    // faded records (outside the focus) do not keep a label from being read
    if (screenR >= 1.5 && (e > 0.35 || special)) discs.push([x, y, node.r]);

    if (i === view.selected || i === view.drag) {
      ctx.lineWidth = 1.2 / k;
      ctx.strokeStyle = rgba(i === view.drag ? COLORS.amber : COLORS.cyan, 0.9);
      ctx.setLineDash([5 / k, 4 / k]);
      ctx.lineDashOffset = (-view.clock * 8) / k;
      ctx.beginPath();
      ctx.arc(x, y, node.r * 1.8 + 6 / k, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.lineDashOffset = 0;
    } else if (view.searchHits?.has(i)) {
      ctx.lineWidth = 1 / k;
      ctx.strokeStyle = rgba(COLORS.amber, 0.85);
      ctx.beginPath();
      ctx.arc(x, y, node.r * 1.8 + 4 / k, 0, Math.PI * 2);
      ctx.stroke();
    }
    if (node.pinned && (screenR > 2.4 || special)) {
      // a pin: this record stays where it was placed
      const ox = x + node.r * 0.85 + 1.5 / k;
      const oy = y - node.r * 0.85 - 1.5 / k;
      ctx.strokeStyle = rgba(COLORS.ivory, 0.8);
      ctx.lineWidth = 1 / k;
      ctx.beginPath();
      ctx.moveTo(ox, oy);
      ctx.lineTo(ox + 2.5 / k, oy - 2.5 / k);
      ctx.stroke();
      ctx.fillStyle = rgba(COLORS.ivory, 0.9);
      ctx.beginPath();
      ctx.arc(ox + 3 / k, oy - 3 / k, 1.8 / k, 0, Math.PI * 2);
      ctx.fill();
    }

    // which labels deserve to be read at this zoom
    let priority = -1;
    if (i === view.selected) priority = 100;
    else if (i === view.drag) priority = 96;
    else if (i === view.hover) priority = 92;
    else if (i === view.spotlight) priority = 90;
    else if (view.searchHits?.has(i)) priority = 70;
    else if (neighbourOfSelection?.has(i) && e > 0.5) priority = 50 + node.importance;
    else if (hasFocus && e > 0.5 && view.focus![i] === 1) priority = 40 + node.importance;
    else if (view.labels && !hasFocus && screenR > 1.4 && node.importance >= labelCut) priority = node.importance;
    if (priority >= 0) labelCandidates.push({ i, priority });
  }

  // --- screen-space text ----------------------------------------------------------------------
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  // occupancy: 1 = a label, a panel or a large node (never covered); 2 = a small node (a landmark
  // label may cover one when there is no other room, never anything else)
  const cell = 8;
  const cols = Math.ceil(width / cell) + 1;
  const rows = Math.ceil(height / cell) + 1;
  const occupied = new Uint8Array(cols * rows);
  const mark = (x0: number, y0: number, x1: number, y1: number, value = 1) => {
    const c0 = Math.max(0, Math.floor(x0 / cell));
    const c1 = Math.min(cols - 1, Math.floor(x1 / cell));
    const r0 = Math.max(0, Math.floor(y0 / cell));
    const r1 = Math.min(rows - 1, Math.floor(y1 / cell));
    for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) if (occupied[r * cols + c] !== 1) occupied[r * cols + c] = value;
  };
  /** True when a box is clear. `own` is the labelled node's own disc, whose cells do not count. */
  const free = (x0: number, y0: number, x1: number, y1: number, tolerateSmall = false, own?: Rect) => {
    if (x0 < 0 || y0 < 0 || x1 > width || y1 > height) return false;
    const c0 = Math.floor(x0 / cell);
    const c1 = Math.floor(x1 / cell);
    const r0 = Math.floor(y0 / cell);
    const r1 = Math.floor(y1 / cell);
    const oc0 = own ? Math.floor(own.x0 / cell) : 1;
    const oc1 = own ? Math.floor(own.x1 / cell) : 0;
    const or0 = own ? Math.floor(own.y0 / cell) : 1;
    const or1 = own ? Math.floor(own.y1 / cell) : 0;
    for (let r = r0; r <= r1; r++)
      for (let c = c0; c <= c1; c++) {
        if (c >= oc0 && c <= oc1 && r >= or0 && r <= or1) continue;
        const v = occupied[r * cols + c];
        if (v === 1 || (v === 2 && !tolerateSmall)) return false;
      }
    return true;
  };
  for (const o of view.obstacles) mark(o.x0, o.y0, o.x1, o.y1);
  for (const [x, y, r] of discs) {
    const [sx, sy] = toScreen(x, y);
    const sr = r * k + 1.5;
    mark(sx - sr, sy - sr, sx + sr, sy + sr, r * k >= 5 ? 1 : 2);
  }
  const measure = (text: string, font: string) => {
    const key = `${font}|${text}`;
    let w = cache.widths.get(key);
    if (w === undefined) {
      ctx.font = font;
      w = ctx.measureText(text).width;
      if (cache.widths.size > 6000) cache.widths.clear();
      cache.widths.set(key, w);
    }
    return w;
  };
  const tracking = (value: string) => {
    try {
      (ctx as CanvasRenderingContext2D & { letterSpacing: string }).letterSpacing = value;
    } catch {
      /* older browsers: no tracking */
    }
  };

  // cluster names round the rim, clickable. They are placed in screen space just outside the
  // edge of the record, pushed outward by half their own size so they never sit on the records.
  view.clusterHits = [];
  if (view.clusters) {
    const [ox, oy] = toScreen(0, 0);
    const rimSpot = (angle: number, w: number, h: number, offset: number): [number, number] => {
      const [rx, ry] = toScreen(...model.point(model.outer + 6, angle));
      const length = Math.hypot(rx - ox, ry - oy) || 1;
      const dx = (rx - ox) / length;
      const dy = (ry - oy) / length;
      const push = offset + Math.abs(dx) * (w / 2) + Math.abs(dy) * (h / 2);
      return [rx + dx * push, ry + dy * push];
    };
    ctx.textAlign = "center";
    tracking("2.5px");
    model.sectors.forEach((sector, s) => {
      const active = view.regionFocus === s;
      const text = REGIONS[sector.region].label.toUpperCase();
      const font = `500 11px ${view.fonts.mono}`;
      const w = measure(text, font) + 2.5 * text.length;
      // the middle of the wedge first, then further out, then sliding along the rim inside the wedge
      const reach = (sector.end - sector.start) / 2;
      const spots: Array<[number, number]> = [[0, 30], [0, 48]];
      for (const delta of [0.12, 0.24, 0.36, 0.5]) if (delta < reach) spots.push([-delta, 30], [delta, 30]);
      spots.push([0, 70]);
      for (const [delta, offset] of spots) {
        const [cx, cy] = rimSpot(sector.mid + delta, w + 12, 30, offset);
        const box = { x0: cx - w / 2 - 6, y0: cy - 15, x1: cx + w / 2 + 6, y1: cy + 15 };
        if (!free(box.x0, box.y0, box.x1, box.y1) && !(active && offset === 70)) continue;
        mark(box.x0, box.y0, box.x1, box.y1);
        ctx.font = font;
        ctx.fillStyle = rgba(REGION_COLOR[sector.region], active ? 1 : 0.7);
        ctx.fillText(text, cx, cy - 1);
        ctx.font = `10px ${view.fonts.mono}`;
        ctx.fillStyle = "rgba(141,151,163,0.55)";
        ctx.fillText(String(sector.count), cx, cy + 13);
        view.clusterHits.push({ ...box, sector: s, facet: -1 });
        break;
      }
    });
    if (z > 0.75) {
      tracking("1.5px");
      model.sectors.forEach((sector, s) => {
        if (sector.facets.length < 2) return;
        sector.facets.forEach((facet, f) => {
          const [ax, ay] = toScreen(...model.point(model.outer + 6, facet.start));
          const [bx, by] = toScreen(...model.point(model.outer + 6, facet.end));
          const arc = Math.hypot(bx - ax, by - ay);
          const text = `${facet.label.toUpperCase()} · ${facet.count}`;
          const font = `9.5px ${view.fonts.mono}`;
          const w = measure(text, font) + 1.5 * text.length;
          if (w > arc * 1.8 && z < 2) return;
          const [cx, cy] = rimSpot(facet.mid, w + 8, 14, 8);
          const box = { x0: cx - w / 2 - 4, y0: cy - 7, x1: cx + w / 2 + 4, y1: cy + 7 };
          if (!free(box.x0, box.y0, box.x1, box.y1)) return;
          mark(box.x0, box.y0, box.x1, box.y1);
          ctx.font = font;
          ctx.fillStyle = rgba(REGION_COLOR[sector.region], 0.52);
          ctx.fillText(text, cx, cy + 3.5);
          view.clusterHits.push({ ...box, sector: s, facet: f });
        });
      });
    }
    tracking("0px");
  }

  // years along one seam, periods along the opposite one
  if (view.rings && model.sectors.length) {
    const lastSector = model.sectors[model.sectors.length - 1];
    const seam = (lastSector.end + model.sectors[0].start + Math.PI * 2) / 2;
    ctx.textAlign = "center";
    ctx.font = `10px ${view.fonts.mono}`;
    let lastPlaced: [number, number] | null = null;
    for (const year of model.years) {
      const [sx, sy] = toScreen(...model.point(model.radiusOfU(model.uAt(year.time, seam)), seam));
      if (lastPlaced && Math.hypot(sx - lastPlaced[0], sy - lastPlaced[1]) < 16) continue;
      const text = String(year.year);
      const w = measure(text, ctx.font);
      if (!free(sx - w / 2 - 2, sy - 9, sx + w / 2 + 2, sy + 3)) continue;
      mark(sx - w / 2 - 2, sy - 9, sx + w / 2 + 2, sy + 3);
      ctx.fillStyle = year.year % 5 === 0 ? "rgba(141,151,163,0.75)" : "rgba(141,151,163,0.5)";
      ctx.fillText(text, sx, sy);
      lastPlaced = [sx, sy];
    }
    if (model.phases.length) {
      // the gap furthest from the year seam
      let best = 0;
      let bestDistance = -1;
      model.sectors.forEach((sector, s) => {
        const next = model.sectors[(s + 1) % model.sectors.length];
        const mid = (sector.end + next.start + (s === model.sectors.length - 1 ? Math.PI * 2 : 0)) / 2;
        const d = Math.abs(Math.atan2(Math.sin(mid - seam), Math.cos(mid - seam)));
        if (d > bestDistance) {
          bestDistance = d;
          best = mid;
        }
      });
      tracking("1.2px");
      model.phases.forEach((phase) => {
        const uMid = (model.uAt(phase.start, best) + model.uAt(phase.end, best)) / 2;
        const thickness = (model.radiusOfU(model.uAt(phase.end, best)) - model.radiusOfU(model.uAt(phase.start, best))) * k;
        if (thickness < 11) return;
        const [sx, sy] = toScreen(...model.point(model.radiusOfU(uMid), best));
        const text = phase.label.toUpperCase();
        const font = `9.5px ${view.fonts.mono}`;
        const w = measure(text, font) + 1.2 * text.length;
        if (!free(sx - w / 2 - 3, sy - 9, sx + w / 2 + 3, sy + 3)) return;
        mark(sx - w / 2 - 3, sy - 9, sx + w / 2 + 3, sy + 3);
        ctx.font = font;
        ctx.fillStyle = phase.kind === "inactivity" ? "rgba(141,151,163,0.6)" : "rgba(240,180,92,0.62)";
        ctx.fillText(text, sx, sy);
      });
      tracking("0px");
    }
  }
  if (view.timeMode && model.sectors.length) {
    const angle = -Math.PI / 2;
    const [sx, sy] = toScreen(...model.point(model.radiusOfU(model.uAt(view.timeEnd, angle)), angle));
    ctx.textAlign = "center";
    ctx.font = `600 11px ${view.fonts.mono}`;
    ctx.fillStyle = "rgba(240,180,92,0.95)";
    ctx.fillText(MONTH.format(view.timeEnd).toUpperCase(), sx, sy - 8);
  }

  // node labels, highest priority first, in the first free position round the node
  labelCandidates.sort((a, b) => b.priority - a.priority);
  ctx.textAlign = "left";
  view.labelBoxes = [];
  let placed = 0;
  const budget = Math.min(150, Math.round((width * height) / 10500));
  for (const { i, priority } of labelCandidates) {
    if (placed >= budget && priority < 40) break;
    const node = model.nodes[i];
    const [sx, sy] = toScreen(px[i], py[i]);
    const serif = node.data.kind !== "evidence" || node.entity === "repository";
    const loud = priority >= 40;
    const size = serif ? (priority >= 90 ? 17 : loud ? 15 : 14.5) : priority >= 90 ? 13 : loud ? 12 : 11.5;
    const font = serif ? `${size}px ${view.fonts.serif}` : `${size}px ${view.fonts.sans}`;
    const max = priority >= 90 ? 84 : z > 4 ? 64 : z > 2 ? 46 : 36;
    const label = node.data.label.length > max ? `${node.data.label.slice(0, max - 1)}…` : node.data.label;
    const textWidth = measure(label, font);
    const detailed = priority >= 90 || z >= 4.6;
    const metaFont = `10px ${view.fonts.mono}`;
    const when = node.time !== null ? MONTH.format(node.time) : null;
    const meta = detailed ? [node.style.label.toUpperCase(), when, node.data.key && node.data.kind === "evidence" ? node.data.key : null].filter(Boolean).join(" · ") : "";
    const metaWidth = meta ? measure(meta, metaFont) : 0;
    const boxWidth = Math.max(textWidth, metaWidth);
    const boxHeight = size + (meta ? 14 : 0);
    const gapX = node.r * k + 6;
    const gapY = node.r * k + 4;
    const candidates: Array<[number, number]> = [
      [sx + gapX, sy - size * 0.62],
      [sx - gapX - boxWidth, sy - size * 0.62],
      [sx - boxWidth / 2, sy + gapY],
      [sx - boxWidth / 2, sy - gapY - boxHeight],
      [sx + gapX * 0.7, sy - gapY - boxHeight],
      [sx + gapX * 0.7, sy + gapY],
      [sx - gapX * 0.7 - boxWidth, sy - gapY - boxHeight],
      [sx - gapX * 0.7 - boxWidth, sy + gapY],
    ];
    let spot: [number, number] | null = null;
    const landmark = priority >= 0.9;
    const ownR = node.r * k + 1.5;
    const own = { x0: sx - ownR, y0: sy - ownR, x1: sx + ownR, y1: sy + ownR };
    for (const tolerate of landmark ? [false, true] : [false]) {
      for (const [x0, y0] of candidates) {
        if (free(x0 - 3, y0 - 1, x0 + boxWidth + 3, y0 + boxHeight + 2, tolerate, own)) {
          spot = [x0, y0];
          break;
        }
      }
      if (spot) break;
    }
    if (!spot) {
      if (priority < 90) continue;
      spot = candidates[0];
    }
    const [x0, y0] = spot;
    mark(x0 - 3, y0 - 1, x0 + boxWidth + 3, y0 + boxHeight + 2);
    ctx.fillStyle = "rgba(6,8,11,0.66)";
    ctx.fillRect(x0 - 3, y0 - 1, boxWidth + 6, boxHeight + 3);
    ctx.font = font;
    ctx.fillStyle = loud ? "rgba(237,231,217,0.98)" : serif ? "rgba(237,231,217,0.86)" : "rgba(203,197,182,0.78)";
    ctx.fillText(label, x0, y0 + size * 0.86);
    if (meta) {
      ctx.font = metaFont;
      ctx.fillStyle = rgba(node.style.color, 0.85);
      ctx.fillText(meta, x0, y0 + size + 11);
    }
    view.labelBoxes.push({ node: i, x0: x0 - 3, y0: y0 - 1, x1: x0 + boxWidth + 3, y1: y0 + boxHeight + 2 });
    placed++;
  }
}

/** Nearest visible node to a world point, within a radius that stays usable at every zoom. */
export function pick(model: Model, view: View, wx: number, wy: number): number {
  let best = -1;
  let bestDistance = Infinity;
  const reach = 9 / view.cam.k;
  for (let i = 0; i < model.nodes.length; i++) {
    if (!nodeShown(model, view, i)) continue;
    const dx = view.px[i] - wx;
    const dy = view.py[i] - wy;
    const d = Math.sqrt(dx * dx + dy * dy);
    const limit = Math.max(model.nodes[i].r * 1.3, reach);
    if (d < limit && d < bestDistance) {
      best = i;
      bestDistance = d;
    }
  }
  return best;
}

/** Nearest thread drawn in the last frame, within a few pixels of a world point. */
export function pickEdge(model: Model, view: View, wx: number, wy: number): number {
  const reach = 6 / view.cam.k;
  let best = -1;
  let bestDistance = reach;
  for (let n = 0; n < view.drawnEdgeCount; n++) {
    const e = view.drawnEdges[n];
    const edge = model.edges[e];
    const sx = view.px[edge.s];
    const sy = view.py[edge.s];
    const tx = view.px[edge.t];
    const ty = view.py[edge.t];
    const [cx, cy] = controlPoint(model, view, e);
    if (wx < Math.min(sx, tx, cx) - reach || wx > Math.max(sx, tx, cx) + reach || wy < Math.min(sy, ty, cy) - reach || wy > Math.max(sy, ty, cy) + reach) continue;
    let lx = sx;
    let ly = sy;
    for (let step = 1; step <= 14; step++) {
      const t = step / 14;
      const x = quad(sx, cx, tx, t);
      const y = quad(sy, cy, ty, t);
      const vx = x - lx;
      const vy = y - ly;
      const len2 = vx * vx + vy * vy || 1;
      const f = Math.max(0, Math.min(1, ((wx - lx) * vx + (wy - ly) * vy) / len2));
      const d = Math.hypot(wx - (lx + vx * f), wy - (ly + vy * f));
      if (d < bestDistance) {
        bestDistance = d;
        best = e;
      }
      lx = x;
      ly = y;
    }
  }
  return best;
}

/** The overview map: every visible record as a point, and the part of the map on screen. */
export function drawMinimap(ctx: CanvasRenderingContext2D, model: Model, view: View, w: number, h: number, dpr: number) {
  const extentX = (model.outer + 60) * ELLIPSE;
  const extentY = model.outer + 60;
  const s = Math.min(w / (extentX * 2), h / (extentY * 2));
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  ctx.translate(w / 2, h / 2);
  ctx.strokeStyle = "rgba(116,226,244,0.12)";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.ellipse(0, 0, model.outer * ELLIPSE * s, model.outer * s, 0, 0, Math.PI * 2);
  ctx.stroke();
  for (let i = 0; i < model.nodes.length; i++) {
    if (!nodeShown(model, view, i)) continue;
    const node = model.nodes[i];
    const e = view.emph[i];
    ctx.fillStyle = rgba(node.style.color, 0.25 + 0.6 * e);
    const size = node.importance > 0.8 ? 2.2 : 1.3;
    ctx.fillRect(view.px[i] * s - size / 2, view.py[i] * s - size / 2, size, size);
  }
  if (view.selected >= 0) {
    ctx.strokeStyle = "rgba(116,226,244,0.95)";
    ctx.beginPath();
    ctx.arc(view.px[view.selected] * s, view.py[view.selected] * s, 4, 0, Math.PI * 2);
    ctx.stroke();
  }
  const halfW = view.width / 2 / view.cam.k;
  const halfH = view.height / 2 / view.cam.k;
  ctx.strokeStyle = "rgba(240,180,92,0.85)";
  ctx.lineWidth = 1;
  ctx.strokeRect((view.cam.x - halfW) * s, (view.cam.y - halfH) * s, halfW * 2 * s, halfH * 2 * s);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  return s;
}
