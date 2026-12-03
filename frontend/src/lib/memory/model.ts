/**
 * The Living Memory's model and layout.
 *
 * Spatial grammar (explained to the user in the key):
 *   - distance from the centre follows TIME. Each contour is a year. Contours are spaced by how
 *     many records each period holds (equal area for an equal number of records), so busy years
 *     get room and silent years stay thin. A record never leaves the band of its own year;
 *   - direction is KIND. Each region owns a wedge, and inside it each facet (a decision's recorded
 *     type, a milestone's kind, an ambition's status, a person's commit count) owns a narrower one;
 *   - regions are ordered so that those joined by the most threads sit side by side, which keeps
 *     the strongest connections short. The order is computed from the repository's own links;
 *   - only drawn threads are CONNECTIONS. Records near each other share a period and a kind.
 *
 * The anchors are refined by a force simulation (Barnes-Hut repulsion, link springs, collision
 * avoidance) under the time and kind constraints above. It converges and stops; pinned nodes stay
 * where they were put; dragging re-settles only the neighbourhood. Everything is deterministic:
 * the same evidence always draws the same map.
 */
import { AMBITION_STATUS, entityKey, entityOf, facetOf, type EntityStyle, type Region } from "@/lib/entities";
import type { Graph, GraphEdge, GraphNode } from "@/lib/types";

/** Horizontal stretch of the map: labels are wide and screens are wider than they are tall. */
export const ELLIPSE = 1.5;

const REGION_LIST: Region[] = ["evolution", "discussions", "decisions", "milestones", "unfinished", "architecture", "contributors"];

const FACET_ORDER = [
  "Regular committers", "Occasional committers", "Discussion only",
  "Issues", "Pull requests",
  "Open plans", "Partly built", "Completed", "Fate unrecorded", "Markers in code", "GitHub milestones",
  "Beginnings & endings", "Periods", "Releases", "Turning points", "Milestones", "Silences",
  "Security", "Rejected alternatives", "Architecture", "API design", "Infrastructure", "Dependencies",
  "Directories", "Manifests", "Structural changes", "Dependency changes",
];

const DAY = 86_400_000;
const TAU = Math.PI * 2;
const GOLDEN = 0.6180339887498949;

export function hash(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % 1_000_003) / 1_000_003;
}

export interface MNode {
  id: string;
  data: GraphNode;
  entity: string;
  style: EntityStyle;
  region: Region;
  facet: string;
  /** own timestamp, if the record has one */
  time: number | null;
  /** end of a period (phases, silences) */
  end: number | null;
  /** when the node exists in the historical record (its time, or the earliest time it can be supported) */
  reveal: number;
  dated: boolean;
  x: number;
  y: number;
  vx: number;
  vy: number;
  /** computed home position */
  ax: number;
  ay: number;
  /** sector index (-1 = origins, the centre) */
  sector: number;
  /** angular range the node must stay inside (normalised polar angle, radians) */
  ss: number;
  se: number;
  /** precomputed time positions u (0..1) for [left, own, right] sector x [reveal, year start, year end] */
  us: Float64Array;
  /** drawn radius */
  r: number;
  /** collision radius (the node plus breathing room for its label) */
  coll: number;
  phase: number;
  importance: number;
  fill: number;
  pinned: boolean;
  neighbors: number[];
  edges: number[];
}

export interface MEdge {
  id: string;
  data: GraphEdge;
  s: number;
  t: number;
  type: string;
  /** a link exists once both of its records do */
  reveal: number;
  bend: number;
  phase: number;
}

export interface Facet {
  label: string;
  start: number;
  end: number;
  mid: number;
  count: number;
}

interface Cdf {
  xs: number[];
  us: number[];
}

export interface Sector {
  region: Region;
  start: number;
  end: number;
  mid: number;
  count: number;
  facets: Facet[];
  cdf: Cdf;
  /** how much the sector's own time distribution shapes its contours (0 = global only) */
  local: number;
}

export interface Phase {
  node: number;
  label: string;
  kind: string;
  start: number;
  end: number;
}

export interface Model {
  nodes: MNode[];
  edges: MEdge[];
  byId: Map<string, number>;
  byKey: Map<string, number>;
  t0: number;
  t1: number;
  inner: number;
  outer: number;
  sectors: Sector[];
  /** year boundaries inside the record, for the contours */
  years: Array<{ year: number; time: number }>;
  phases: Phase[];
  /** time position (0..1) of a moment at a polar angle */
  uAt: (time: number, angle: number) => number;
  /** the two sectors whose time scales shape the contour at an angle, and the share of the second */
  blend: (angle: number) => [number, number, number];
  /** normalised radius of a time position */
  radiusOfU: (u: number) => number;
  /** sector index at a normalised polar angle (-1 = in a gap) */
  sectorAt: (angle: number) => number;
  /** world point of a normalised polar position */
  point: (rn: number, angle: number) => [number, number];
  /** shared control point for bundled threads between two sectors */
  corridor: (a: number, b: number) => [number, number];
}

/* ------------------------------------------------------------------- building */

function importanceOf(entity: string, weight: number, degree: number): number {
  const connected = Math.min(0.12, degree * 0.012);
  switch (entity) {
    case "repository":
    case "milestone":
      return 1;
    case "decision":
    case "ambition":
      return 0.84 + weight * 0.1;
    case "contributor":
      return 0.42 + weight * 0.53;
    case "release":
      return 0.66 + connected;
    case "module":
    case "architecture_change":
      return 0.5 + weight * 0.2 + connected;
    case "issue":
    case "pull_request":
      return 0.22 + weight * 0.45 + connected;
    case "commit":
      return 0.08 + weight * 0.55 + connected;
    default:
      return 0.2 + weight * 0.3 + connected;
  }
}

function makeCdf(times: number[], t0: number, t1: number): Cdf {
  const sorted = [...times].sort((a, b) => a - b);
  const m = sorted.length;
  const xs = [t0];
  const us = [0];
  for (let i = 0; i < m; ) {
    let j = i;
    while (j < m && sorted[j] === sorted[i]) j++;
    const u = (i + j) / 2 / m;
    if (sorted[i] > xs[xs.length - 1]) {
      xs.push(sorted[i]);
      us.push(u);
    } else {
      us[us.length - 1] = Math.max(us[us.length - 1], u);
    }
    i = j;
  }
  if (t1 > xs[xs.length - 1]) {
    xs.push(t1);
    us.push(1);
  } else {
    us[us.length - 1] = 1;
  }
  return { xs, us };
}

function cdfAt(cdf: Cdf, t: number): number {
  const { xs, us } = cdf;
  if (t <= xs[0]) return us[0];
  const last = xs.length - 1;
  if (t >= xs[last]) return us[last];
  let lo = 0;
  let hi = last;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (xs[mid] <= t) lo = mid;
    else hi = mid;
  }
  const f = (t - xs[lo]) / (xs[hi] - xs[lo] || 1);
  return us[lo] + (us[hi] - us[lo]) * f;
}

function smoothstep(x: number): number {
  const t = Math.max(0, Math.min(1, x));
  return t * t * (3 - 2 * t);
}

function circularDistance(a: number, b: number): number {
  const d = Math.abs(a - b) % TAU;
  return d > Math.PI ? TAU - d : d;
}

function normAngle(a: number): number {
  return ((a % TAU) + TAU) % TAU;
}

function permutations<T>(items: T[]): T[][] {
  if (items.length <= 1) return [items];
  const result: T[][] = [];
  items.forEach((item, i) => {
    for (const rest of permutations([...items.slice(0, i), ...items.slice(i + 1)])) result.push([item, ...rest]);
  });
  return result;
}

function drawnRadius(entity: string, style: EntityStyle, weight: number, degree: number, scale: number): number {
  const connected = Math.min(4, Math.sqrt(degree) * 0.5);
  if (entity === "contributor") return (style.size * (0.5 + 1.1 * Math.sqrt(weight)) + connected * 0.4) * scale;
  if (entity === "repository") return style.size * scale;
  return (style.size * (0.8 + 0.55 * Math.sqrt(weight)) + connected) * scale;
}

export function buildModel(graph: Graph): Model {
  const nodes: MNode[] = [];
  const byId = new Map<string, number>();
  const byKey = new Map<string, number>();
  const degreeOf = new Map<string, number>();
  for (const edge of graph.edges) {
    if (edge.type === "AUTHORED_BY") continue;
    degreeOf.set(edge.source, (degreeOf.get(edge.source) ?? 0) + 1);
    degreeOf.set(edge.target, (degreeOf.get(edge.target) ?? 0) + 1);
  }
  // Size adapts to the record: a 50-record repository draws larger than a 3,000-record one.
  const sizeScale = Math.max(0.82, Math.min(1.16, 1.24 - graph.nodes.length / 2400));

  for (const data of graph.nodes) {
    const entity = entityKey(data);
    const style = entityOf(data);
    const parsed = data.date ? Date.parse(data.date) : NaN;
    const time = Number.isFinite(parsed) ? parsed : null;
    const parsedEnd = data.end_date ? Date.parse(data.end_date) : NaN;
    const weight = Math.max(0, Math.min(1, data.weight ?? 0));
    const degree = degreeOf.get(data.id) ?? 0;
    byId.set(data.id, nodes.length);
    if (data.key) byKey.set(data.key, nodes.length);
    const fill = entity === "ambition" ? AMBITION_STATUS[data.status ?? ""]?.fill ?? -1 : entity === "decision" ? (data.status === "explicit" ? 1 : 0) : 1;
    const importance = importanceOf(entity, weight, degree);
    const r = drawnRadius(entity, style, weight, degree, sizeScale);
    nodes.push({
      id: data.id,
      data,
      entity,
      style,
      region: style.region,
      facet: facetOf(data),
      time,
      end: Number.isFinite(parsedEnd) ? parsedEnd : null,
      reveal: time ?? 0,
      dated: time !== null,
      x: 0,
      y: 0,
      vx: 0,
      vy: 0,
      ax: 0,
      ay: 0,
      sector: -1,
      ss: 0,
      se: 0,
      us: new Float64Array(9),
      r,
      coll: r + 2.5 + (importance >= 0.84 ? 7 : importance >= 0.55 ? 3.5 : 0),
      phase: hash(data.id) * TAU,
      importance,
      fill,
      pinned: false,
      neighbors: [],
      edges: [],
    });
  }

  const edges: MEdge[] = [];
  for (const data of graph.edges) {
    const s = byId.get(data.source);
    const t = byId.get(data.target);
    if (s === undefined || t === undefined || s === t) continue;
    const index = edges.length;
    edges.push({ id: data.id, data, s, t, type: data.type, reveal: 0, bend: (hash(data.id) - 0.5) * 0.3, phase: hash(`${data.id}~`) });
    nodes[s].neighbors.push(t);
    nodes[t].neighbors.push(s);
    nodes[s].edges.push(index);
    nodes[t].edges.push(index);
  }

  // ---- landmarks: the records worth naming at a glance ----------------------------------------
  const landmark = (list: MNode[], count: number) =>
    list.slice(0, count).forEach((node) => {
      node.importance = Math.max(node.importance, 0.94);
      node.coll = node.r + 9.5;
    });
  const linked = (a: MNode, b: MNode) => b.neighbors.length - a.neighbors.length || a.id.localeCompare(b.id);
  landmark(nodes.filter((n) => n.entity === "contributor" && (n.data.weight ?? 0) >= 0.05).sort((a, b) => (b.data.weight ?? 0) - (a.data.weight ?? 0)), 3);
  landmark(nodes.filter((n) => n.entity === "decision").sort(linked), 2);
  landmark(nodes.filter((n) => n.entity === "release").sort(linked), 2);

  // ---- time ---------------------------------------------------------------------------------
  const datedTimes = nodes.filter((n) => n.time !== null).map((n) => n.time as number).sort((a, b) => a - b);
  const t0 = datedTimes[0] ?? Date.now();
  let t1 = datedTimes[datedTimes.length - 1] ?? t0;
  if (t1 - t0 < DAY) t1 = t0 + DAY;
  for (const node of nodes) {
    if (node.time !== null) continue;
    // A finding without its own date exists once its earliest record does. Snapshots taken at
    // the last commit (directories, manifests, documents) exist at the end of the record.
    const neighbourTimes = node.neighbors.map((i) => nodes[i].time).filter((v): v is number => v !== null);
    const finding = node.data.kind === "decision" || node.data.kind === "ambition" || node.data.kind === "milestone";
    node.reveal = finding && neighbourTimes.length ? Math.min(...neighbourTimes) : t1;
  }
  for (const edge of edges) edge.reveal = Math.max(nodes[edge.s].reveal, nodes[edge.t].reveal);

  // ---- size of the map: room proportional to what has to fit ------------------------------
  const needOf = (node: MNode) => (node.coll + 5) ** 2;
  const totalNeed = nodes.reduce((sum, node) => sum + Math.PI * needOf(node) * 2.5, 0);
  const rough = Math.sqrt(totalNeed / (Math.PI * ELLIPSE));
  const inner = Math.max(46, rough * 0.13);
  const outer = Math.max(230, Math.sqrt(totalNeed / (Math.PI * ELLIPSE) + inner * inner));
  const span = outer - inner;

  // ---- regions: widths by need, order by the threads between them ----------------------------
  const regionNeed = new Map<Region, number>();
  const regionCount = new Map<Region, number>();
  for (const node of nodes) {
    if (node.region === "origins") continue;
    regionNeed.set(node.region, (regionNeed.get(node.region) ?? 0) + needOf(node));
    regionCount.set(node.region, (regionCount.get(node.region) ?? 0) + 1);
  }
  const present = REGION_LIST.filter((region) => (regionCount.get(region) ?? 0) > 0);
  const gap = present.length > 1 ? 0.075 : 0;
  const facetGap = 0.016;
  const available = TAU - gap * present.length;
  const midRadius = inner + span * 0.62;

  // Facets (the real sub-groups) need room to spread sideways: roughly sqrt(n) records abreast
  // at mid radius. Otherwise records of the same years can only stack outward, in a thin line.
  const facetsOf = new Map<Region, Map<string, MNode[]>>();
  for (const node of nodes) {
    if (node.region === "origins") continue;
    const groups = facetsOf.get(node.region) ?? new Map<string, MNode[]>();
    groups.set(node.facet, [...(groups.get(node.facet) ?? []), node]);
    facetsOf.set(node.region, groups);
  }
  const facetMinimum = (members: MNode[]) => {
    const diameter = (2 * members.reduce((sum, n) => sum + n.coll, 0)) / members.length + 5;
    return Math.max(0.045, (Math.sqrt(members.length) * 1.5 * diameter) / midRadius);
  };
  let minWidths = present.map((region) => {
    const groups = [...(facetsOf.get(region)?.values() ?? [])];
    return Math.max(0.22, groups.reduce((sum, g) => sum + facetMinimum(g), 0) + facetGap * (groups.length - 1));
  });
  const minTotal = minWidths.reduce((a, b) => a + b, 0);
  if (minTotal > available * 0.92) minWidths = minWidths.map((w) => (w / minTotal) * available * 0.92);
  const needTotal = present.reduce((sum, region) => sum + (regionNeed.get(region) ?? 0), 0) || 1;
  let widths = present.map((region) => ((regionNeed.get(region) ?? 0) / needTotal) * available);
  const deficit = widths.reduce((sum, w, i) => sum + Math.max(0, minWidths[i] - w), 0);
  if (deficit > 0) {
    const spare = widths.reduce((sum, w, i) => sum + Math.max(0, w - minWidths[i]), 0) || 1;
    widths = widths.map((w, i) => (w < minWidths[i] ? minWidths[i] : w - ((w - minWidths[i]) / spare) * deficit));
  }
  const widthOf = new Map(present.map((region, i) => [region, widths[i]]));

  const pairWeight = new Map<string, number>();
  for (const edge of edges) {
    const a = nodes[edge.s].region;
    const b = nodes[edge.t].region;
    if (a === b || a === "origins" || b === "origins") continue;
    const key = a < b ? `${a}|${b}` : `${b}|${a}`;
    pairWeight.set(key, (pairWeight.get(key) ?? 0) + (edge.type === "AUTHORED_BY" ? 0.15 : 1));
  }
  let order = present;
  if (present.length > 2) {
    let best = Infinity;
    for (const rest of permutations(present.slice(1))) {
      const candidate = [present[0], ...rest];
      const mids = new Map<Region, number>();
      let angle = 0;
      for (const region of candidate) {
        const w = widthOf.get(region) ?? 0;
        mids.set(region, angle + w / 2);
        angle += w + gap;
      }
      let cost = 0;
      for (const [key, weight] of pairWeight) {
        const [a, b] = key.split("|") as Region[];
        cost += weight * circularDistance(mids.get(a)!, mids.get(b)!);
      }
      if (cost < best - 1e-9) {
        best = cost;
        order = candidate;
      }
    }
  }
  // the widest region faces east, where the ellipse is roomiest
  const widest = order.reduce((a, b) => ((widthOf.get(b) ?? 0) > (widthOf.get(a) ?? 0) ? b : a), order[0]);
  let offset = 0;
  for (const region of order) {
    if (region === widest) break;
    offset += (widthOf.get(region) ?? 0) + gap;
  }
  let cursor = -offset - (widthOf.get(widest) ?? 0) / 2;

  const globalCdf = makeCdf(nodes.map((n) => n.reveal), t0, t1);
  const sectors: Sector[] = order.map((region) => {
    const w = widthOf.get(region) ?? 0;
    const members = nodes.filter((n) => n.region === region);
    const sector: Sector = {
      region,
      start: cursor,
      end: cursor + w,
      mid: cursor + w / 2,
      count: members.length,
      facets: [],
      cdf: makeCdf(members.map((n) => n.reveal), t0, t1),
      local: 0.5 * Math.min(1, members.length / 30),
    };
    cursor += w + gap;
    return sector;
  });

  // ---- time position: global rank, the sector's own rank, and a little linear time ------------
  const LINEAR = 0.1;
  const uSector = (s: number, t: number) => {
    const sector = sectors[s];
    const linear = Math.max(0, Math.min(1, (t - t0) / (t1 - t0)));
    return (1 - LINEAR - sector.local) * cdfAt(globalCdf, t) + sector.local * cdfAt(sector.cdf, t) + LINEAR * linear;
  };
  const base = sectors[0]?.start ?? 0;
  /** which two sectors shape the contour at an angle, and how much each */
  const blendAt = (angle: number): [number, number, number] => {
    const m = sectors.length;
    if (m === 0) return [-1, -1, 0];
    if (m === 1) return [0, 0, 0];
    let rel = normAngle(angle - base) + base;
    let i = m - 1;
    for (let k = 0; k < m; k++) if (sectors[k].mid <= rel) i = k;
    const j = (i + 1) % m;
    let midI = sectors[i].mid;
    let midJ = sectors[j].mid;
    if (j === 0) midJ += TAU;
    if (rel < midI) rel += TAU;
    if (rel < midI) midI -= TAU;
    const length = midJ - midI;
    const pi = 0.32 * (sectors[i].end - sectors[i].start);
    const pj = 0.32 * (sectors[j].end - sectors[j].start);
    const a = rel - midI;
    const f = a <= pi ? 0 : a >= length - pj ? 1 : smoothstep((a - pi) / Math.max(1e-6, length - pi - pj));
    return [i, j, f];
  };
  const uAt = (time: number, angle: number) => {
    const [i, j, f] = blendAt(angle);
    if (i < 0) return cdfAt(globalCdf, time);
    return f === 0 ? uSector(i, time) : f === 1 ? uSector(j, time) : (1 - f) * uSector(i, time) + f * uSector(j, time);
  };
  const radiusOfU = (u: number) => inner + span * Math.sqrt(Math.max(0, Math.min(1, u)));
  const point = (rn: number, angle: number): [number, number] => [Math.cos(angle) * rn * ELLIPSE, Math.sin(angle) * rn];
  const sectorAt = (angle: number) => {
    const rel = normAngle(angle - base) + base;
    for (let k = 0; k < sectors.length; k++) if (rel >= sectors[k].start && rel <= sectors[k].end) return k;
    return -1;
  };

  // ---- facets: the real sub-groups inside each region -----------------------------------------
  for (const [s, sector] of sectors.entries()) {
    const groups = facetsOf.get(sector.region) ?? new Map<string, MNode[]>();
    const labels = [...groups.keys()].sort((a, b) => {
      const ia = FACET_ORDER.indexOf(a);
      const ib = FACET_ORDER.indexOf(b);
      return (ia < 0 ? 999 : ia) - (ib < 0 ? 999 : ib) || a.localeCompare(b);
    });
    const width = sector.end - sector.start - facetGap * (labels.length - 1);
    const need = labels.map((label) => groups.get(label)!.reduce((sum, n) => sum + needOf(n), 0));
    const total = need.reduce((a, b) => a + b, 0) || 1;
    let minFacets = labels.map((label) => facetMinimum(groups.get(label)!));
    const minSum = minFacets.reduce((a, b) => a + b, 0);
    if (minSum > width) minFacets = minFacets.map((w) => (w / minSum) * width);
    let facetWidths = need.map((n) => (n / total) * width);
    const short = facetWidths.reduce((sum, w, f) => sum + Math.max(0, minFacets[f] - w), 0);
    if (short > 0) {
      const spare = facetWidths.reduce((sum, w, f) => sum + Math.max(0, w - minFacets[f]), 0) || 1;
      facetWidths = facetWidths.map((w, f) => (w < minFacets[f] ? minFacets[f] : w - ((w - minFacets[f]) / spare) * short));
    }
    let at = sector.start;
    labels.forEach((label, f) => {
      const facet: Facet = { label, start: at, end: at + facetWidths[f], mid: at + facetWidths[f] / 2, count: groups.get(label)!.length };
      sector.facets.push(facet);
      at += facetWidths[f] + facetGap;
      const group = groups.get(label)!.sort((a, b) => a.reveal - b.reveal || a.id.localeCompare(b.id));
      group.forEach((node, k) => {
        node.sector = s;
        node.ss = facet.start;
        node.se = facet.end;
        // a golden-ratio sequence spreads records of the same period evenly across the facet
        const frac = ((k + 1) * GOLDEN) % 1;
        const angle = facet.start + (facet.end - facet.start) * (0.1 + 0.8 * frac);
        const [ax, ay] = point(radiusOfU(uAt(node.reveal, angle)), angle);
        node.ax = node.x = ax;
        node.ay = node.y = ay;
      });
    });
  }

  // precompute each node's time positions against its own and neighbouring sectors
  const m = sectors.length;
  for (const node of nodes) {
    if (node.sector < 0) continue;
    const year = new Date(node.reveal).getUTCFullYear();
    const moments = [node.reveal, Math.max(t0, Date.UTC(year, 0, 1)), Math.min(t1, Date.UTC(year + 1, 0, 1))];
    const around = [(node.sector - 1 + m) % m, node.sector, (node.sector + 1) % m];
    around.forEach((s, side) => moments.forEach((moment, k) => (node.us[side * 3 + k] = uSector(s, moment))));
  }

  // ---- origins: the repository record at the centre, its founding documents around it -----
  let originOrder = 0;
  for (const node of nodes) {
    if (node.region !== "origins") continue;
    if (node.entity === "repository") {
      node.ax = node.ay = node.x = node.y = 0;
      continue;
    }
    const a = originOrder++ * 2.399963229728653;
    const rr = inner * (0.42 + 0.3 * hash(node.id));
    [node.ax, node.ay] = point(rr, a);
    node.x = node.ax;
    node.y = node.ay;
  }

  // ---- years and periods ----------------------------------------------------------------------
  const years: Array<{ year: number; time: number }> = [];
  for (let year = new Date(t0).getUTCFullYear() + 1; year <= new Date(t1).getUTCFullYear(); year++) years.push({ year, time: Date.UTC(year, 0, 1) });
  const phases: Phase[] = nodes
    .map((node, i) => ({ node, i }))
    .filter(({ node }) => node.data.kind === "milestone" && node.end !== null && node.time !== null && node.end - node.time > 20 * DAY && (node.data.type === "phase" || node.data.type === "inactivity"))
    .map(({ node, i }) => ({ node: i, label: node.data.label, kind: node.data.type, start: node.time as number, end: Math.min(t1, node.end as number) }))
    .sort((a, b) => a.start - b.start);

  const corridor = (a: number, b: number): [number, number] => {
    if (a < 0 || b < 0) return [0, 0];
    const ma = sectors[a].mid;
    const mb = sectors[b].mid;
    let delta = normAngle(mb - ma);
    if (delta > Math.PI) delta -= TAU;
    const angle = ma + delta / 2;
    const closeness = 1 - Math.abs(delta) / Math.PI;
    return point(inner + span * (0.12 + 0.4 * closeness), angle);
  };

  return { nodes, edges, byId, byKey, t0, t1, inner, outer, sectors, years, phases, uAt, blend: blendAt, radiusOfU, sectorAt, point, corridor };
}

/** The node's polar coordinates on the normalised (circular) map. */
export function polar(x: number, y: number): [number, number] {
  const nx = x / ELLIPSE;
  return [Math.sqrt(nx * nx + y * y), Math.atan2(y, nx)];
}

/* ------------------------------------------------------------------- simulation */

interface Quad {
  x: number;
  y: number;
  size: number;
  mass: number;
  cx: number;
  cy: number;
  body: number;
  kids: (Quad | null)[] | null;
}

function makeQuad(x: number, y: number, size: number): Quad {
  return { x, y, size, mass: 0, cx: 0, cy: 0, body: -1, kids: null };
}

function insert(q: Quad, i: number, nodes: MNode[], charge: Float64Array, depth: number): void {
  const node = nodes[i];
  if (q.kids === null && q.body === -1 && q.mass === 0) {
    q.body = i;
    q.mass = charge[i];
    q.cx = node.x;
    q.cy = node.y;
    return;
  }
  if (q.kids === null) {
    if (depth > 28) {
      // coincident points: fold into this leaf's mass rather than recursing forever
      const total = q.mass + charge[i];
      q.cx = (q.cx * q.mass + node.x * charge[i]) / total;
      q.cy = (q.cy * q.mass + node.y * charge[i]) / total;
      q.mass = total;
      return;
    }
    q.kids = [null, null, null, null];
    const existing = q.body;
    q.body = -2;
    if (existing >= 0) insertChild(q, existing, nodes, charge, depth);
  }
  insertChild(q, i, nodes, charge, depth);
  const total = q.mass + charge[i];
  q.cx = (q.cx * q.mass + node.x * charge[i]) / total;
  q.cy = (q.cy * q.mass + node.y * charge[i]) / total;
  q.mass = total;
}

function insertChild(q: Quad, i: number, nodes: MNode[], charge: Float64Array, depth: number): void {
  const half = q.size / 2;
  const k = (nodes[i].x >= q.x + half ? 1 : 0) + (nodes[i].y >= q.y + half ? 2 : 0);
  if (!q.kids![k]) q.kids![k] = makeQuad(q.x + (k & 1 ? half : 0), q.y + (k & 2 ? half : 0), half);
  insert(q.kids![k]!, i, nodes, charge, depth + 1);
}

const THETA2 = 0.81;

function repel(q: Quad, i: number, nodes: MNode[], charge: Float64Array, out: { fx: number; fy: number }): void {
  if (q.mass === 0 || q.body === i) return;
  const node = nodes[i];
  const dx = node.x - q.cx;
  const dy = node.y - q.cy;
  const d2 = Math.max(dx * dx + dy * dy, 25);
  if (q.kids === null || (q.size * q.size) / d2 < THETA2) {
    const f = (charge[i] * q.mass) / d2;
    const d = Math.sqrt(d2);
    out.fx += (dx / d) * f;
    out.fy += (dy / d) * f;
    return;
  }
  for (const kid of q.kids) if (kid) repel(kid, i, nodes, charge, out);
}

/** Room around each record on the map; a record may move this far from its time contour. */
const TIME_SLACK = 0.05;

export class Layout {
  alpha = 1;
  iterations = 0;
  paused = false;
  /** when set, only these nodes move (dragging re-settles a neighbourhood, not the map) */
  local: Uint8Array | null = null;
  private charge: Float64Array;
  private head: Int32Array;
  private next: Int32Array;
  private readonly force = { fx: 0, fy: 0 };
  /** where each node came to rest after the first full settle (NaN for nodes pinned at the time) */
  private home: Float64Array | null = null;
  private fullRun = true;

  constructor(private model: Model) {
    this.charge = Float64Array.from(model.nodes, (n) => 6 + n.coll * 2.6);
    this.head = new Int32Array(0);
    this.next = new Int32Array(model.nodes.length);
  }

  get settled(): boolean {
    return this.alpha < 0.01;
  }

  /** Re-settle around some nodes without disturbing the rest. */
  reheatAround(seeds: number[], radius = 160, alpha = 0.14, places: Array<[number, number]> = []): void {
    const { nodes } = this.model;
    const active = this.local && !this.settled ? this.local : new Uint8Array(nodes.length);
    const r2 = radius * radius;
    const wake = (x: number, y: number) => {
      for (let i = 0; i < nodes.length; i++) {
        const dx = nodes[i].x - x;
        const dy = nodes[i].y - y;
        if (dx * dx + dy * dy < r2) active[i] = 1;
      }
    };
    for (const seed of seeds) {
      const node = nodes[seed];
      active[seed] = 1;
      for (const n of node.neighbors) {
        active[n] = 1;
        for (const nn of nodes[n].neighbors) if (nodes[nn].region === nodes[n].region) active[nn] = 1;
      }
      wake(node.x, node.y);
    }
    for (const [x, y] of places) wake(x, y);
    this.local = active;
    this.alpha = Math.max(this.alpha, alpha);
  }

  /** Where a node came to rest in the first full settle, if known. */
  homeOf(i: number): [number, number] | null {
    if (!this.home || !Number.isFinite(this.home[i * 2])) return null;
    return [this.home[i * 2], this.home[i * 2 + 1]];
  }

  /** Fix a node where it is (pinned) or hand it back to the layout. */
  setPinned(i: number, pinned: boolean): void {
    const node = this.model.nodes[i];
    node.pinned = pinned;
    node.vx = node.vy = 0;
    if (!pinned) {
      // it returns to its own wedge and year: wake both where it is and where it is going
      const back = this.homeOf(i) ?? [node.ax, node.ay];
      this.reheatAround([i], 120, 0.12, [back]);
    }
  }

  /** Place a node (while dragging). Its neighbourhood re-settles around it. */
  moveTo(i: number, x: number, y: number): void {
    const node = this.model.nodes[i];
    node.x = x;
    node.y = y;
    node.vx = node.vy = 0;
  }

  /**
   * Unpin a node and send it back to where the settled layout put it. The unpinned records
   * around it that made room while it was away go back too, so the neighbourhood returns to
   * the arrangement it had rather than settling somewhere new.
   */
  resetNode(i: number): void {
    const { nodes } = this.model;
    const node = nodes[i];
    const fromX = node.x;
    const fromY = node.y;
    node.pinned = false;
    node.vx = node.vy = 0;
    const home = this.home;
    if (!home || !Number.isFinite(home[i * 2])) {
      node.x = node.ax;
      node.y = node.ay;
      this.reheatAround([i], 160, 0.16);
      return;
    }
    node.x = home[i * 2];
    node.y = home[i * 2 + 1];
    const near = new Set<number>([i]);
    for (const n of node.neighbors) {
      near.add(n);
      for (const nn of nodes[n].neighbors) near.add(nn);
    }
    const r2 = 240 * 240;
    for (let j = 0; j < nodes.length; j++) {
      const other = nodes[j];
      if (other.pinned || near.has(j) || !Number.isFinite(home[j * 2])) continue;
      const dFrom = (other.x - fromX) ** 2 + (other.y - fromY) ** 2;
      const dHome = (other.x - node.x) ** 2 + (other.y - node.y) ** 2;
      if (dFrom < r2 || dHome < r2) near.add(j);
    }
    for (const j of near) {
      const other = nodes[j];
      if (other.pinned || !Number.isFinite(home[j * 2])) continue;
      other.x = home[j * 2];
      other.y = home[j * 2 + 1];
      other.vx = other.vy = 0;
    }
    this.reheatAround([i], 120, 0.04);
  }

  /** Start over from the computed anchors (used by "reset layout"). */
  restart(): void {
    for (const node of this.model.nodes) {
      node.x = node.ax;
      node.y = node.ay;
      node.vx = node.vy = 0;
      node.pinned = false;
    }
    this.local = null;
    this.alpha = 1;
    this.iterations = 0;
    this.home = null;
    this.fullRun = true;
  }

  step(count = 1): void {
    const { nodes, edges } = this.model;
    const n = nodes.length;
    if (n === 0 || this.paused) return;
    const force = this.force;
    const local = this.local;
    const moves = (i: number) => !nodes[i].pinned && nodes[i].entity !== "repository" && (local === null || local[i] === 1);

    for (let iteration = 0; iteration < count && !this.settled; iteration++) {
      const a = this.alpha;

      // repulsion (Barnes-Hut)
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (const node of nodes) {
        if (node.x < minX) minX = node.x;
        if (node.y < minY) minY = node.y;
        if (node.x > maxX) maxX = node.x;
        if (node.y > maxY) maxY = node.y;
      }
      const root = makeQuad(minX - 1, minY - 1, Math.max(maxX - minX, maxY - minY) + 2);
      for (let i = 0; i < n; i++) insert(root, i, nodes, this.charge, 0);
      for (let i = 0; i < n; i++) {
        if (!moves(i)) continue;
        force.fx = 0;
        force.fy = 0;
        repel(root, i, nodes, this.charge, force);
        nodes[i].vx += force.fx * a * 0.7;
        nodes[i].vy += force.fy * a * 0.7;
      }

      // threads: links inside a region shape it; links across regions only tug
      for (const edge of edges) {
        const s = nodes[edge.s];
        const t = nodes[edge.t];
        const ms = moves(edge.s);
        const mt = moves(edge.t);
        if (!ms && !mt) continue;
        const dx = t.x - s.x;
        const dy = t.y - s.y;
        const dist = Math.sqrt(dx * dx + dy * dy) || 0.01;
        const rest = 16 + s.coll + t.coll;
        const k = edge.type === "AUTHORED_BY" ? 0.0015 : s.region === t.region ? 0.05 : 0.004;
        const f = ((dist - rest) / dist) * k * a;
        if (ms) {
          s.vx += dx * f;
          s.vy += dy * f;
        }
        if (mt) {
          t.vx -= dx * f;
          t.vy -= dy * f;
        }
      }

      // a gentle pull home keeps the arrangement stable and deterministic
      for (let i = 0; i < n; i++) {
        if (!moves(i)) continue;
        const node = nodes[i];
        const pull = node.region === "origins" ? 0.06 : 0.012;
        node.vx += (node.ax - node.x) * pull * a;
        node.vy += (node.ay - node.y) * pull * a;
      }

      // integrate
      for (let i = 0; i < n; i++) {
        const node = nodes[i];
        if (!moves(i)) {
          node.vx = node.vy = 0;
          continue;
        }
        node.vx *= 0.58;
        node.vy *= 0.58;
        const speed = Math.sqrt(node.vx * node.vx + node.vy * node.vy);
        if (speed > 30) {
          node.vx = (node.vx / speed) * 30;
          node.vy = (node.vy / speed) * 30;
        }
        node.x += node.vx;
        node.y += node.vy;
      }

      this.collide(moves);

      // constraints: kind (the facet's wedge) and time (the band of the record's own year)
      for (let i = 0; i < n; i++) {
        if (!moves(i)) continue;
        const node = nodes[i];
        let [rn, angle] = polar(node.x, node.y);
        if (node.sector < 0) {
          const limit = this.model.inner * 0.86;
          if (rn > limit) [node.x, node.y] = this.model.point(limit, angle);
          continue;
        }
        const margin = Math.min((node.se - node.ss) * 0.45, (node.coll + 3) / Math.max(rn, 1));
        const lo = node.ss + margin;
        const hi = node.se - margin;
        const width = hi - lo;
        const rel = normAngle(angle - lo);
        if (rel > width) angle = rel - width < TAU - rel ? hi : lo;

        // the same blend the contours are drawn with, so a record sits exactly on its contour
        const [bi, bj, bf] = this.model.blend(angle);
        let side = 1;
        let f = 0;
        if (bi === node.sector && bj !== node.sector) {
          side = 2;
          f = bf;
        } else if (bj === node.sector && bi !== node.sector) {
          side = 0;
          f = 1 - bf;
        }
        const u = (k: number) => (1 - f) * node.us[3 + k] + f * node.us[side * 3 + k];
        const uNow = u(0);
        const rTarget = this.model.radiusOfU(uNow);
        // an undated snapshot (a directory or manifest as it stood at the last commit) has no
        // moment of its own: it may sit anywhere in the outer band of its region
        const rLo = this.model.radiusOfU(node.dated ? Math.max(u(1), uNow - TIME_SLACK) : 0.62);
        const rHi = this.model.radiusOfU(node.dated ? Math.min(u(2), uNow + TIME_SLACK) : 1);
        rn += (rTarget - rn) * 0.05 * a;
        if (rn < rLo) rn = rLo;
        else if (rn > rHi) rn = rHi;
        [node.x, node.y] = this.model.point(rn, angle);
      }

      this.alpha *= 0.985;
      this.iterations++;
    }
    if (this.settled) {
      if (this.fullRun && this.local === null) {
        this.fullRun = false;
        this.home = new Float64Array(n * 2);
        nodes.forEach((node, i) => {
          this.home![i * 2] = node.pinned ? NaN : node.x;
          this.home![i * 2 + 1] = node.pinned ? NaN : node.y;
        });
      }
      this.local = null;
    }
  }

  /** Position-based collision avoidance on a uniform grid. */
  private collide(moves: (i: number) => boolean): void {
    const { nodes } = this.model;
    const n = nodes.length;
    let maxColl = 1;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const node of nodes) {
      if (node.coll > maxColl) maxColl = node.coll;
      if (node.x < minX) minX = node.x;
      if (node.y < minY) minY = node.y;
      if (node.x > maxX) maxX = node.x;
      if (node.y > maxY) maxY = node.y;
    }
    const cell = maxColl * 2;
    const cols = Math.max(1, Math.ceil((maxX - minX) / cell) + 1);
    const rows = Math.max(1, Math.ceil((maxY - minY) / cell) + 1);
    if (this.head.length < cols * rows) this.head = new Int32Array(cols * rows);
    const head = this.head;
    head.fill(-1, 0, cols * rows);
    const next = this.next;
    for (let i = 0; i < n; i++) {
      const c = Math.floor((nodes[i].x - minX) / cell) + Math.floor((nodes[i].y - minY) / cell) * cols;
      next[i] = head[c];
      head[c] = i;
    }
    for (let i = 0; i < n; i++) {
      const a = nodes[i];
      const cx = Math.floor((a.x - minX) / cell);
      const cy = Math.floor((a.y - minY) / cell);
      let ma = moves(i);
      for (let oy = -1; oy <= 1; oy++) {
        const yy = cy + oy;
        if (yy < 0 || yy >= rows) continue;
        for (let ox = -1; ox <= 1; ox++) {
          const xx = cx + ox;
          if (xx < 0 || xx >= cols) continue;
          for (let j = head[xx + yy * cols]; j !== -1; j = next[j]) {
            if (j <= i) continue;
            const b = nodes[j];
            let mb = moves(j);
            if (!ma && !mb) continue;
            let dx = b.x - a.x;
            let dy = b.y - a.y;
            let d2 = dx * dx + dy * dy;
            const min = a.coll + b.coll;
            if (d2 >= min * min) continue;
            // a resting record that a moving one runs into wakes up and makes room
            const local = this.local;
            if (local && ma && !mb && !b.pinned && b.entity !== "repository") {
              local[j] = 1;
              mb = true;
            } else if (local && mb && !ma && !a.pinned && a.entity !== "repository") {
              local[i] = 1;
              ma = true;
            }
            if (d2 < 1e-6) {
              dx = (hash(`${a.id}${b.id}`) - 0.5) * 0.1;
              dy = 0.05;
              d2 = dx * dx + dy * dy;
            }
            const d = Math.sqrt(d2);
            const push = ((min - d) / d) * 0.5;
            const share = ma && mb ? 0.5 : 1;
            if (ma) {
              a.x -= dx * push * share;
              a.y -= dy * push * share;
            }
            if (mb) {
              b.x += dx * push * share;
              b.y += dy * push * share;
            }
          }
        }
      }
    }
  }
}

/* ------------------------------------------------------------------- queries */

/** Breadth-first shortest chain of recorded links between two nodes, over visible nodes. */
export function shortestPath(model: Model, from: number, to: number, visible: Uint8Array, edgeAllowed: (edge: number) => boolean = () => true): { nodes: number[]; edges: number[] } | null {
  if (from === to) return { nodes: [from], edges: [] };
  const previous = new Int32Array(model.nodes.length).fill(-1);
  const via = new Int32Array(model.nodes.length).fill(-1);
  previous[from] = from;
  const queue = [from];
  for (let head = 0; head < queue.length; head++) {
    const current = queue[head];
    for (const edgeIndex of model.nodes[current].edges) {
      if (!edgeAllowed(edgeIndex)) continue;
      const edge = model.edges[edgeIndex];
      const next = edge.s === current ? edge.t : edge.s;
      if (previous[next] !== -1 || !visible[next]) continue;
      previous[next] = current;
      via[next] = edgeIndex;
      if (next === to) {
        const nodes = [to];
        const edges: number[] = [];
        let walk = to;
        while (walk !== from) {
          edges.push(via[walk]);
          walk = previous[walk];
          nodes.push(walk);
        }
        return { nodes: nodes.reverse(), edges: edges.reverse() };
      }
      queue.push(next);
    }
  }
  return null;
}

/** Nodes within `depth` hops of `root`. */
export function neighbourhood(model: Model, root: number, depth: number, visible: Uint8Array): Set<number> {
  const seen = new Set([root]);
  let frontier = [root];
  for (let d = 0; d < depth; d++) {
    const next: number[] = [];
    for (const index of frontier) {
      for (const neighbour of model.nodes[index].neighbors) {
        if (!seen.has(neighbour) && visible[neighbour]) {
          seen.add(neighbour);
          next.push(neighbour);
        }
      }
    }
    frontier = next;
  }
  return seen;
}
