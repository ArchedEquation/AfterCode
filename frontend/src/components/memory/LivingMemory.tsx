"use client";

import { AnimatePresence, motion } from "motion/react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { EntityGlyph } from "@/components/EntityGlyph";
import { Chip, ContextMenu, Divider, Icons, PopoverSection, Toggle, ToolButton, ToolGroup, type MenuItem } from "@/components/memory/controls";
import { EdgePanel } from "@/components/memory/EdgePanel";
import { NodePanel, sectionLink } from "@/components/memory/NodePanel";
import { TimeNavigator } from "@/components/memory/TimeNavigator";
import { ENTITIES, REGIONS, relationOf } from "@/lib/entities";
import { buildModel, ELLIPSE, Layout, neighbourhood, polar, shortestPath } from "@/lib/memory/model";
import { buildStory, storyQuestions, type Story } from "@/lib/memory/stories";
import { loadPins, savePins } from "@/lib/memory/pins";
import { REGION_COLOR, drawFrame, drawMinimap, edgePoint, pick, pickEdge, updatePositions, zoomLevel, type Camera, type Fonts, type Mode, type Rect, type View } from "@/lib/memory/render";
import type { Graph } from "@/lib/types";

const BINS = 72;
const PANEL = 436;
const ALL_CLASSES = ["EXPLICIT", "INFERRED", "SPECULATIVE"];
const SHORT = new Intl.DateTimeFormat("en-GB", { month: "short", year: "numeric", timeZone: "UTC" });

function readFonts(): Fonts {
  const style = getComputedStyle(document.documentElement);
  const read = (name: string, fallback: string) => style.getPropertyValue(name).trim() || fallback;
  return { sans: read("--font-body", "sans-serif"), serif: read("--font-editorial", "serif"), mono: read("--font-code", "monospace") };
}

function isTyping(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  return !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable);
}

const MODES: Array<{ value: Mode; label: string; key: string; note: string }> = [
  { value: "memory", label: "Living Memory", key: "m", note: "the whole recorded history" },
  { value: "investigate", label: "Investigation", key: "i", note: "follow one record's trail" },
  { value: "time", label: "Time", key: "t", note: "replay the history" },
];

interface LivingMemoryProps {
  graph: Graph;
  repoId: string;
  /** a node id ("d:<uuid>") or a citation key ("key:issue:42") to open on arrival */
  focus: string | null;
  /** a region to frame on arrival */
  region?: string | null;
}

interface Menu {
  x: number;
  y: number;
  node: number;
  edge: number;
}

export function LivingMemory({ graph, repoId, focus, region = null }: LivingMemoryProps) {
  const router = useRouter();
  const model = useMemo(() => buildModel(graph), [graph]);
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const miniRef = useRef<HTMLCanvasElement>(null);
  const miniScale = useRef(1);
  const searchRef = useRef<HTMLInputElement>(null);
  const tooltipRef = useRef<HTMLDivElement>(null);
  const whereRef = useRef<HTMLSpanElement>(null);
  const viewRef = useRef<View | null>(null);
  const layoutRef = useRef<Layout | null>(null);
  const targetRef = useRef<Camera | null>(null);
  const dirtyRef = useRef(true);
  const fitRef = useRef<number[] | "all" | null>("all");
  const reducedRef = useRef(false);
  const overviewShownRef = useRef(true);
  const pauseAtMilestonesRef = useRef(true);
  const holdRef = useRef({ until: 0, next: 0 });

  const [mode, setMode] = useState<Mode>("memory");
  const [selected, setSelected] = useState(-1);
  const [selectedEdge, setSelectedEdge] = useState(-1);
  const [history, setHistory] = useState<number[]>([]);
  const [trail, setTrail] = useState<Set<number>>(() => new Set());
  const [hiddenEntities, setHiddenEntities] = useState<Set<string>>(() => new Set());
  const [hiddenRelations, setHiddenRelations] = useState<Set<string>>(() => new Set());
  const [classes, setClasses] = useState<Set<string>>(() => new Set(ALL_CLASSES));
  const [documentedOnly, setDocumentedOnly] = useState(false);
  const [contributor, setContributor] = useState(-1);
  const [period, setPeriod] = useState<[number, number] | null>(null);
  const [regionFocus, setRegionFocus] = useState(-1);
  const [isolate, setIsolate] = useState<{ root: number; depth: number } | null>(null);
  const [tracing, setTracing] = useState(-1);
  const [path, setPath] = useState<{ nodes: number[]; edges: number[] } | null>(null);
  const [story, setStory] = useState<Story | null>(null);
  const [pathMiss, setPathMiss] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [range, setRange] = useState<[number, number]>([model.t0, model.t1]);
  const [playing, setPlaying] = useState(false);
  const [pauseAtMilestones, setPauseAtMilestones] = useState(true);
  const [caption, setCaption] = useState<{ label: string; time: number; node: number } | null>(null);
  const [labels, setLabels] = useState(true);
  const [edgesOn, setEdgesOn] = useState(true);
  const [clusters, setClusters] = useState(true);
  const [rings, setRings] = useState(true);
  const [bundle, setBundle] = useState(true);
  const [ambient, setAmbient] = useState(true);
  const [layoutPaused, setLayoutPaused] = useState(false);
  const [interaction, setInteraction] = useState<"move" | "pan">("move");
  const [popover, setPopover] = useState<"filters" | "key" | "keys" | null>(null);
  const [menu, setMenu] = useState<Menu | null>(null);
  const [hoverInfo, setHoverInfo] = useState<{ node: number; edge: number }>({ node: -1, edge: -1 });
  const [dragging, setDragging] = useState(false);
  const [pinCount, setPinCount] = useState(0);
  const [overviewOpen, setOverviewOpen] = useState(true);
  const [fullscreen, setFullscreen] = useState(false);
  const [settled, setSettled] = useState(false);
  const [narrow, setNarrow] = useState(false);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [hinted, setHinted] = useState(false);

  const timeMode = mode === "time";

  /* ------------------------------------------------------------ derived sets */

  const baseVisible = useMemo(() => {
    const visible = new Uint8Array(model.nodes.length);
    const from = period ? Date.UTC(period[0], 0, 1) : -Infinity;
    const to = period ? Date.UTC(period[1] + 1, 0, 1) : Infinity;
    model.nodes.forEach((node, i) => {
      if (hiddenEntities.has(node.entity)) return;
      if (node.data.classification && !classes.has(node.data.classification)) return;
      if (node.entity !== "repository" && (node.reveal < from || node.reveal >= to)) return;
      visible[i] = 1;
    });
    return visible;
  }, [model, hiddenEntities, classes, period]);

  const visible = useMemo(() => {
    if (!isolate) return baseVisible;
    const keep = neighbourhood(model, isolate.root, isolate.depth, baseVisible);
    const result = new Uint8Array(model.nodes.length);
    keep.forEach((i) => (result[i] = 1));
    return result;
  }, [baseVisible, isolate, model]);

  const edgeVisible = useMemo(
    () => Uint8Array.from(model.edges, (edge) => (hiddenRelations.has(edge.type) || (documentedOnly && edge.data.origin === "inferred") ? 0 : 1)),
    [model, hiddenRelations, documentedOnly],
  );

  const shown = useMemo(() => {
    let nodes = 0;
    let edges = 0;
    const until = timeMode ? range[1] : Infinity;
    model.nodes.forEach((node, i) => {
      if (visible[i] && node.reveal <= until) nodes++;
    });
    model.edges.forEach((edge, e) => {
      if (edgeVisible[e] && visible[edge.s] && visible[edge.t] && edge.type !== "AUTHORED_BY" && edge.reveal <= until) edges++;
    });
    return { nodes, edges };
  }, [model, visible, edgeVisible, timeMode, range]);

  const hits = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (q.length < 2) return [];
    const found: number[] = [];
    model.nodes.forEach((node, i) => {
      if (!visible[i]) return;
      if (`${node.data.label} ${node.data.key ?? ""} ${node.data.actor ?? ""} ${node.facet}`.toLowerCase().includes(q)) found.push(i);
    });
    return found.sort((a, b) => model.nodes[b].importance - model.nodes[a].importance);
  }, [query, model, visible]);

  const focusSets = useMemo(() => {
    const make = (ids: Iterable<number>) => {
      const result = new Uint8Array(model.nodes.length);
      for (const i of ids) result[i] = 1;
      return result;
    };
    const edgesOf = (ids: number[]) => {
      const result = new Uint8Array(model.edges.length);
      ids.forEach((i) => (result[i] = 1));
      return result;
    };
    if (story) return { focus: make([story.subject, ...story.steps.map((s) => s.node)]), edges: edgesOf(story.steps.map((s) => s.edge)) };
    if (path) return { focus: make(path.nodes), edges: edgesOf(path.edges) };
    if (selected >= 0) {
      const ids = [selected, ...model.nodes[selected].neighbors.filter((n) => visible[n])];
      if (mode === "investigate") ids.push(...history);
      return { focus: make(ids), edges: edgesOf(model.nodes[selected].edges) };
    }
    if (selectedEdge >= 0) return { focus: make([model.edges[selectedEdge].s, model.edges[selectedEdge].t]), edges: edgesOf([selectedEdge]) };
    if (contributor >= 0) return { focus: make([contributor, ...model.nodes[contributor].neighbors]), edges: edgesOf(model.nodes[contributor].edges) };
    if (regionFocus >= 0) {
      const region = model.sectors[regionFocus]?.region;
      return { focus: make(model.nodes.map((n, i) => (n.region === region ? i : -1)).filter((i) => i >= 0)), edges: null };
    }
    return { focus: null, edges: null };
  }, [model, story, path, selected, selectedEdge, contributor, regionFocus, visible, mode, history]);

  const counts = useMemo(() => {
    const entities = new Map<string, number>();
    const relations = new Map<string, number>();
    for (const node of model.nodes) entities.set(node.entity, (entities.get(node.entity) ?? 0) + 1);
    for (const edge of model.edges) relations.set(edge.type, (relations.get(edge.type) ?? 0) + 1);
    return { entities: [...entities.entries()].sort((a, b) => b[1] - a[1]), relations: [...relations.entries()].sort((a, b) => b[1] - a[1]) };
  }, [model]);

  const contributors = useMemo(
    () => model.nodes.map((n, i) => ({ n, i })).filter(({ n }) => n.data.kind === "contributor").sort((a, b) => (b.n.data.weight ?? 0) - (a.n.data.weight ?? 0)),
    [model],
  );

  const milestones = useMemo(
    () =>
      model.nodes
        .map((n, i) => ({ n, i }))
        .filter(({ n }) => n.entity === "milestone" && n.time !== null)
        .map(({ n, i }) => ({ node: i, time: n.time as number, label: n.data.label }))
        .sort((a, b) => a.time - b.time),
    [model],
  );

  const bins = useMemo(() => {
    const result = new Array(BINS).fill(0);
    const span = model.t1 - model.t0 || 1;
    model.nodes.forEach((node, i) => {
      if (!baseVisible[i]) return;
      result[Math.min(BINS - 1, Math.floor(((node.reveal - model.t0) / span) * BINS))]++;
    });
    return result;
  }, [model, baseVisible]);

  const yearSpan = useMemo(() => [new Date(model.t0).getUTCFullYear(), new Date(model.t1).getUTCFullYear()] as const, [model]);

  /* ------------------------------------------------------------ camera */

  const panelOpen = selected >= 0 || selectedEdge >= 0 || path !== null || story !== null;

  /** The camera that shows a box in the free part of the screen (clear of the title, toolbars and panel). */
  const frame = useCallback(
    (view: View, box: { minX: number; minY: number; maxX: number; maxY: number }, panel: boolean, clampK: (k: number) => number = (k) => k, clearOverview = false) => {
      const isNarrow = view.width < 768;
      const panelWidth = panel && !isNarrow ? PANEL : 0;
      // a close-up keeps its records clear of the overview card in the lower-left corner
      const left = isNarrow ? 12 : clearOverview ? 360 : 100;
      const top = isNarrow ? 150 : 132;
      const bottom = isNarrow ? (panel ? view.height * 0.58 : 120) : 76;
      const right = isNarrow ? 12 : panelWidth + 72;
      const availW = Math.max(120, view.width - left - right);
      const availH = Math.max(120, view.height - top - bottom);
      const k = clampK(Math.min(availW / Math.max(1, box.maxX - box.minX), availH / Math.max(1, box.maxY - box.minY)));
      const screenX = left + availW / 2;
      const screenY = top + availH / 2;
      return { k, x: (box.minX + box.maxX) / 2 - (screenX - view.width / 2) / k, y: (box.minY + box.maxY) / 2 - (screenY - view.height / 2) / k };
    },
    [],
  );

  const wholeBox = useCallback(() => {
    const ex = (model.outer + 64) * ELLIPSE;
    const ey = model.outer + 84;
    const box = { minX: -ex, minY: -ey, maxX: ex, maxY: ey };
    for (const node of model.nodes) {
      if (!node.pinned) continue;
      box.minX = Math.min(box.minX, node.x - 40);
      box.maxX = Math.max(box.maxX, node.x + 160);
      box.minY = Math.min(box.minY, node.y - 40);
      box.maxY = Math.max(box.maxY, node.y + 40);
    }
    return box;
  }, [model]);

  const fitTo = useCallback(
    (target: number[] | "all", options: { immediate?: boolean; panel?: boolean; minZoom?: number; maxZoom?: number } = {}) => {
      const view = viewRef.current;
      if (!view || view.width === 0) return;
      view.kFit = frame(view, wholeBox(), false).k;
      let box = wholeBox();
      if (target !== "all") {
        box = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
        for (const i of target) {
          const node = model.nodes[i];
          box.minX = Math.min(box.minX, node.x - node.r * 3 - 20);
          box.minY = Math.min(box.minY, node.y - node.r * 3 - 20);
          box.maxX = Math.max(box.maxX, node.x + node.r * 3 + 150);
          box.maxY = Math.max(box.maxY, node.y + node.r * 3 + 20);
        }
      }
      const kFit = view.kFit;
      const camera = frame(view, box, !!options.panel, (k) => Math.max((options.minZoom ?? 0) * kFit, Math.min((options.maxZoom ?? 12) * kFit, k)), target !== "all" && overviewShownRef.current);
      if (options.immediate || reducedRef.current) {
        view.cam = camera;
        targetRef.current = null;
      } else {
        targetRef.current = camera;
      }
      dirtyRef.current = true;
    },
    [model, frame, wholeBox],
  );

  /** Pan (never zoom) so a record is clear of the panel and the edges of the screen. */
  const ensureVisible = useCallback(
    (i: number, panel: boolean) => {
      const view = viewRef.current;
      if (!view) return;
      const node = model.nodes[i];
      const cam = targetRef.current ?? view.cam;
      const sx = (node.x - cam.x) * cam.k + view.width / 2;
      const sy = (node.y - cam.y) * cam.k + view.height / 2;
      const isNarrow = view.width < 768;
      const right = panel && !isNarrow ? view.width - PANEL - 90 : view.width - 80;
      const bottom = panel && isNarrow ? view.height * 0.4 : view.height - 90;
      if (sx > 110 && sx < right && sy > 140 && sy < bottom) return;
      const cx = isNarrow ? view.width / 2 : (110 + right) / 2;
      const cy = isNarrow ? Math.min(bottom - 40, view.height * 0.3) : (140 + bottom) / 2;
      targetRef.current = { k: cam.k, x: node.x - (cx - view.width / 2) / cam.k, y: node.y - (cy - view.height / 2) / cam.k };
      fitRef.current = null;
      dirtyRef.current = true;
    },
    [model],
  );

  const focusSetFor = useCallback(
    (i: number) => {
      const node = model.nodes[i];
      const near = node.neighbors
        .filter((n) => visible[n])
        .sort((a, b) => Math.hypot(model.nodes[a].x - node.x, model.nodes[a].y - node.y) - Math.hypot(model.nodes[b].x - node.x, model.nodes[b].y - node.y))
        .slice(0, 10);
      return [i, ...near];
    },
    [model, visible],
  );

  const focusCamera = useCallback(
    (i: number) => {
      const set = focusSetFor(i);
      fitRef.current = set;
      fitTo(set, { panel: true, minZoom: 1.6, maxZoom: 7 });
    },
    [focusSetFor, fitTo],
  );

  const select = useCallback(
    (i: number, camera: "ensure" | "focus" | "none" = "ensure") => {
      setSelectedEdge(-1);
      setPath(null);
      setStory(null);
      setPathMiss(null);
      setMenu(null);
      if (i < 0) {
        setSelected(-1);
        return;
      }
      if (mode === "investigate") {
        setHistory((h) => (h[h.length - 1] === i ? h : [...h, i].slice(-40)));
        if (selected >= 0 && selected !== i) {
          const link = model.nodes[selected].edges.find((e) => model.edges[e].s === i || model.edges[e].t === i);
          if (link !== undefined) setTrail((t) => new Set(t).add(link));
        }
      }
      setSelected(i);
      if (camera === "focus" || (mode === "investigate" && camera === "ensure")) focusCamera(i);
      else if (camera === "ensure") ensureVisible(i, true);
    },
    [mode, selected, model, focusCamera, ensureVisible],
  );

  const selectEdge = useCallback(
    (e: number) => {
      setSelected(-1);
      setPath(null);
      setStory(null);
      setMenu(null);
      setSelectedEdge(e);
      if (e >= 0) {
        const edge = model.edges[e];
        fitRef.current = [edge.s, edge.t];
        fitTo([edge.s, edge.t], { panel: true, maxZoom: 6 });
      }
    },
    [model, fitTo],
  );

  const switchMode = useCallback(
    (next: Mode) => {
      if (next === mode) return;
      setMenu(null);
      if (mode === "time") {
        setPlaying(false);
        setCaption(null);
        setRange([model.t0, model.t1]);
      }
      setTrail(new Set());
      if (next === "investigate") {
        setHistory(selected >= 0 ? [selected] : []);
        if (selected >= 0) focusCamera(selected);
      } else {
        setHistory([]);
      }
      if (next === "time") {
        setRange([model.t0, model.t1]);
        setPath(null);
      }
      setMode(next);
    },
    [mode, selected, model, focusCamera],
  );

  const completePath = useCallback(
    (from: number, to: number) => {
      setTracing(-1);
      // Prefer substantive links; a shared author connects almost everything, so authorship
      // is used only when nothing else joins the two records. Thread filters are respected.
      const allowed = (e: number) => edgeVisible[e] === 1;
      const result = shortestPath(model, from, to, visible, (e) => allowed(e) && model.edges[e].type !== "AUTHORED_BY") ?? shortestPath(model, from, to, visible, allowed);
      if (!result) {
        setPathMiss(`No chain of recorded links connects “${model.nodes[from].data.label}” to “${model.nodes[to].data.label}” with the current filters.`);
        return;
      }
      setSelected(-1);
      setSelectedEdge(-1);
      setPath(result);
      setPathMiss(null);
      fitRef.current = result.nodes;
      fitTo(result.nodes, { panel: true, maxZoom: 6 });
    },
    [model, visible, edgeVisible, fitTo],
  );

  /** Picking a record from search: completes a path while tracing, otherwise opens it. */
  const choose = useCallback(
    (i: number) => {
      if (tracing >= 0 && i !== tracing) completePath(tracing, i);
      else select(i, "focus");
    },
    [tracing, completePath, select],
  );

  const zoomBy = useCallback((factor: number, at?: { x: number; y: number }) => {
    const view = viewRef.current;
    if (!view) return;
    const base = targetRef.current ?? view.cam;
    const k = Math.max(view.kFit * 0.35, Math.min(view.kFit * 14, base.k * factor));
    if (at) {
      const wx = (at.x - view.width / 2) / base.k + base.x;
      const wy = (at.y - view.height / 2) / base.k + base.y;
      targetRef.current = { k, x: wx - (at.x - view.width / 2) / k, y: wy - (at.y - view.height / 2) / k };
    } else {
      targetRef.current = { ...base, k };
    }
    fitRef.current = null;
    dirtyRef.current = true;
  }, []);

  const fitVisible = useCallback(() => {
    const ids: number[] = [];
    visible.forEach((v, i) => v && ids.push(i));
    fitRef.current = ids.length ? ids : "all";
    fitTo(ids.length && ids.length < model.nodes.length ? ids : "all", { panel: panelOpen });
  }, [visible, model, fitTo, panelOpen]);

  const resetCamera = useCallback(() => {
    setRegionFocus(-1);
    fitRef.current = "all";
    fitTo("all", { panel: panelOpen });
  }, [fitTo, panelOpen]);

  const focusCluster = useCallback(
    (s: number, facet = -1) => {
      setRegionFocus((current) => (current === s && facet < 0 ? -1 : s));
      const sector = model.sectors[s];
      if (!sector) return;
      const members = model.nodes
        .map((n, i) => {
          if (n.region !== sector.region || !visible[i]) return -1;
          if (facet >= 0 && n.facet !== sector.facets[facet]?.label) return -1;
          return i;
        })
        .filter((i) => i >= 0);
      if (members.length) {
        fitRef.current = members;
        fitTo(members, { panel: panelOpen, maxZoom: 5 });
      }
    },
    [model, visible, fitTo, panelOpen],
  );

  /* ------------------------------------------------------------ pins */

  const refreshPins = useCallback(() => {
    savePins(repoId, model);
    setPinCount(model.nodes.reduce((n, node) => n + (node.pinned ? 1 : 0), 0));
    const view = viewRef.current;
    if (view) view.cloudVersion++;
    dirtyRef.current = true;
  }, [repoId, model]);

  const togglePin = useCallback(
    (i: number) => {
      const layout = layoutRef.current;
      if (!layout || i < 0) return;
      layout.setPinned(i, !model.nodes[i].pinned);
      refreshPins();
    },
    [model, refreshPins],
  );

  const resetPosition = useCallback(
    (i: number) => {
      const layout = layoutRef.current;
      const view = viewRef.current;
      if (!layout || !view || i < 0) return;
      layout.resetNode(i);
      view.glide = true;
      refreshPins();
    },
    [refreshPins],
  );

  const resetLayout = useCallback(() => {
    const layout = layoutRef.current;
    const view = viewRef.current;
    if (!layout || !view) return;
    layout.restart();
    view.glide = true;
    setSettled(false);
    setLayoutPaused(false);
    refreshPins();
  }, [refreshPins]);

  /* ------------------------------------------------------------ time */

  const togglePlay = useCallback(() => {
    const view = viewRef.current;
    if (playing) {
      setPlaying(false);
      if (view) setRange([range[0], view.timeEnd]);
      return;
    }
    if (mode !== "time") switchMode("time");
    if (view) {
      const restart = range[1] >= model.t1 - (model.t1 - model.t0) * 0.01;
      view.timeEnd = restart ? range[0] + (model.t1 - model.t0) * 0.01 : range[1];
      holdRef.current = { until: 0, next: milestones.findIndex((m) => m.time > view.timeEnd) };
      if (holdRef.current.next < 0) holdRef.current.next = milestones.length;
    }
    setCaption(null);
    setPlaying(true);
  }, [playing, range, model, mode, switchMode, milestones]);

  const toggleFullscreen = useCallback(() => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void containerRef.current?.requestFullscreen?.();
  }, []);

  /* ------------------------------------------------------------ render loop */

  useEffect(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;
    const context = canvas.getContext("2d");
    if (!context) return;
    const n = model.nodes.length;
    reducedRef.current = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reducedRef.current || n > 1600) setAmbient(false);

    const pinned = loadPins(repoId, model);
    setPinCount(pinned);
    const layout = new Layout(model);
    layoutRef.current = layout;
    // settle as much as possible before the first frame, so the map arrives composed
    const budget = performance.now() + 220;
    while (!layout.settled && performance.now() < budget) layout.step(1);

    const view: View = {
      cam: { x: 0, y: 0, k: 0.4 },
      kFit: 0.4,
      width: 0,
      height: 0,
      dpr: 1,
      clock: 0,
      mode: "memory",
      hover: -1,
      hoverEdge: -1,
      selected: -1,
      selectedEdge: -1,
      drag: -1,
      spotlight: -1,
      focus: null,
      focusEdges: null,
      trail: new Set(),
      visible: new Uint8Array(n).fill(1),
      edgeVisible: new Uint8Array(model.edges.length).fill(1),
      timeMode: false,
      timeStart: model.t0,
      timeEnd: model.t1,
      playing: false,
      labels: true,
      edges: true,
      clusters: true,
      rings: true,
      bundle: true,
      ambient: !reducedRef.current && n <= 1600,
      searchHits: null,
      regionFocus: -1,
      fonts: readFonts(),
      px: Float32Array.from(model.nodes, (node) => node.x),
      py: Float32Array.from(model.nodes, (node) => node.y),
      glide: false,
      emph: new Float32Array(n),
      order: Int32Array.from(model.nodes.map((_, i) => i).sort((a, b) => model.nodes[a].importance - model.nodes[b].importance)),
      obstacles: [],
      clusterHits: [],
      drawnEdges: new Int32Array(model.edges.length),
      drawnEdgeCount: 0,
      labelBoxes: [],
      cloudVersion: 1,
      sceneDirty: true,
    };
    viewRef.current = view;

    const measureObstacles = () => {
      const base = container.getBoundingClientRect();
      const rects: Rect[] = [];
      // interface panels marked data-obstacle: labels are never placed underneath them
      for (const el of container.querySelectorAll<HTMLElement>("[data-obstacle]")) {
        const r = el.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) continue;
        rects.push({ x0: r.left - base.left - 6, y0: r.top - base.top - 6, x1: r.right - base.left + 6, y1: r.bottom - base.top + 6 });
      }
      view.obstacles = rects;
    };

    const resize = () => {
      const rect = container.getBoundingClientRect();
      view.width = rect.width;
      view.height = rect.height;
      view.dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.round(rect.width * view.dpr);
      canvas.height = Math.round(rect.height * view.dpr);
      canvas.style.width = `${rect.width}px`;
      canvas.style.height = `${rect.height}px`;
      setNarrow(rect.width < 768);
      setSize({ width: rect.width, height: rect.height });
      measureObstacles();
      dirtyRef.current = true;
    };
    resize();
    fitTo("all", { immediate: true });
    const observer = new ResizeObserver(() => {
      resize();
      if (fitRef.current) fitTo(fitRef.current, { immediate: true, panel: view.selected >= 0 || view.selectedEdge >= 0 });
      else view.kFit = frame(view, wholeBox(), false).k;
    });
    observer.observe(container);
    const obstacleTimer = window.setInterval(measureObstacles, 700);

    void document.fonts?.ready.then(() => {
      view.fonts = readFonts();
      dirtyRef.current = true;
    });

    const emphasis = (i: number) => (view.focus ? (view.focus[i] ? 1 : view.mode === "investigate" ? 0 : 0.2) : 1);
    let raf = 0;
    let last = performance.now();
    let lastSync = 0;
    let lastWhere = "";
    let lastCam = "";
    // the first frame reports a layout that settled before it (setState from the loop, not the effect)
    let wasSettled = false;

    const describeWhere = () => {
      if (zoomLevel(view) < 1.3) return "the whole record";
      const [rn, angle] = polar(view.cam.x, view.cam.y);
      if (rn < model.inner) return "Origins · the repository record";
      if (rn > model.outer + 40) return "beyond the edge of the record";
      const s = model.sectorAt(angle);
      if (s < 0) return "between regions";
      const sector = model.sectors[s];
      const rel = (((angle - sector.start) % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2) + sector.start;
      const facet = sector.facets.find((f) => rel >= f.start && rel <= f.end);
      // the moment at the centre of the screen, read back from the contours
      const u = ((rn - model.inner) / (model.outer - model.inner)) ** 2;
      let lo = model.t0;
      let hi = model.t1;
      for (let step = 0; step < 32; step++) {
        const mid = (lo + hi) / 2;
        if (model.uAt(mid, angle) < u) lo = mid;
        else hi = mid;
      }
      return `${REGIONS[sector.region].label}${facet ? ` › ${facet.label}` : ""} · around ${new Date(lo).getUTCFullYear()}`;
    };

    const tick = (now: number) => {
      raf = requestAnimationFrame(tick);
      const dt = Math.min(64, now - last);
      last = now;
      // scene = anything other than the ambient clock changed (the cached thread layer is redrawn)
      let scene = dirtyRef.current;
      let changed = scene;
      dirtyRef.current = false;
      const purposeful = view.selected >= 0 || view.hover >= 0 || view.hoverEdge >= 0 || view.selectedEdge >= 0 || view.drag >= 0 || view.trail.size > 0 || (view.focusEdges !== null && view.focus !== null);
      if (!reducedRef.current && (view.ambient || purposeful || view.playing)) {
        view.clock += dt / 1000;
        changed = true;
      }
      if (!layout.settled && !layout.paused) {
        const until = performance.now() + (n > 1400 ? 9 : 6);
        do layout.step(1);
        while (!layout.settled && performance.now() < until);
        changed = scene = true;
        if (layout.iterations % 40 === 0) view.cloudVersion++;
      }
      if (layout.settled !== wasSettled) {
        wasSettled = layout.settled;
        if (layout.settled) {
          setSettled(true);
          view.cloudVersion++;
        }
      }
      if (view.playing) {
        const hold = holdRef.current;
        if (now < hold.until) {
          changed = true;
        } else {
          if (hold.until) {
            hold.until = 0;
            view.spotlight = -1;
            setCaption(null);
          }
          view.timeEnd += ((model.t1 - model.t0) * dt) / 32000;
          changed = scene = true;
          if (pauseAtMilestonesRef.current && hold.next < milestones.length && milestones[hold.next].time <= view.timeEnd) {
            const m = milestones[hold.next];
            hold.next++;
            if (m.time >= view.timeStart && view.visible[m.node]) {
              view.timeEnd = m.time;
              hold.until = now + 2300;
              view.spotlight = m.node;
              setCaption({ label: m.label, time: m.time, node: m.node });
              setRange([view.timeStart, view.timeEnd]);
            }
          }
          if (view.timeEnd >= model.t1) {
            view.timeEnd = model.t1;
            view.playing = false;
            view.spotlight = -1;
            setPlaying(false);
            setCaption(null);
            setRange([view.timeStart, model.t1]);
          } else if (now - lastSync > 140) {
            lastSync = now;
            setRange([view.timeStart, view.timeEnd]);
          }
        }
      }
      const target = targetRef.current;
      if (target) {
        const ease = 0.14;
        view.cam.x += (target.x - view.cam.x) * ease;
        view.cam.y += (target.y - view.cam.y) * ease;
        view.cam.k = Math.exp(Math.log(view.cam.k) + (Math.log(target.k) - Math.log(view.cam.k)) * ease);
        if (Math.abs(target.x - view.cam.x) * view.cam.k < 0.4 && Math.abs(target.y - view.cam.y) * view.cam.k < 0.4 && Math.abs(target.k / view.cam.k - 1) < 0.002) {
          view.cam = { ...target };
          targetRef.current = null;
        }
        changed = scene = true;
      }
      if (updatePositions(model, view, emphasis)) changed = scene = true;
      if (!changed) return;
      view.sceneDirty = scene;
      drawFrame(context, model, view);
      const mini = miniRef.current;
      if (mini && mini.clientWidth > 0) {
        const w = mini.clientWidth;
        const h = mini.clientHeight;
        if (mini.width !== Math.round(w * view.dpr) || mini.height !== Math.round(h * view.dpr)) {
          mini.width = Math.round(w * view.dpr);
          mini.height = Math.round(h * view.dpr);
        }
        const miniContext = mini.getContext("2d");
        if (miniContext) miniScale.current = drawMinimap(miniContext, model, view, w, h, view.dpr);
      }
      const cam = `${Math.round(view.cam.x)}|${Math.round(view.cam.y)}|${view.cam.k.toFixed(3)}`;
      if (cam !== lastCam) {
        lastCam = cam;
        const where = describeWhere();
        if (where !== lastWhere && whereRef.current) {
          lastWhere = where;
          whereRef.current.textContent = where;
        }
      }
    };
    raf = requestAnimationFrame(tick);

    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const rect = canvas.getBoundingClientRect();
      const sx = event.clientX - rect.left;
      const sy = event.clientY - rect.top;
      const base = view.cam;
      const factor = Math.exp(-event.deltaY * (event.ctrlKey ? 0.01 : 0.0016));
      const k = Math.max(view.kFit * 0.35, Math.min(view.kFit * 14, base.k * factor));
      const wx = (sx - view.width / 2) / base.k + base.x;
      const wy = (sy - view.height / 2) / base.k + base.y;
      view.cam = { k, x: wx - (sx - view.width / 2) / k, y: wy - (sy - view.height / 2) / k };
      targetRef.current = null;
      fitRef.current = null;
      dirtyRef.current = true;
    };
    canvas.addEventListener("wheel", onWheel, { passive: false });
    const onFullscreen = () => {
      setFullscreen(document.fullscreenElement === container);
      dirtyRef.current = true;
    };
    document.addEventListener("fullscreenchange", onFullscreen);

    // A read-only handle for automated checks: where each record is drawn, and what was labelled.
    Object.defineProperty(canvas, "__memory", {
      configurable: true,
      value: {
        settled: () => layout.settled,
        camera: () => ({ ...view.cam, kFit: view.kFit }),
        node: (id: string) => {
          const i = model.byId.get(id);
          if (i === undefined) return null;
          const node = model.nodes[i];
          return { index: i, id, home: layout.homeOf(i), anchor: [node.ax, node.ay], x: node.x, y: node.y, sx: (view.px[i] - view.cam.x) * view.cam.k + view.width / 2, sy: (view.py[i] - view.cam.y) * view.cam.k + view.height / 2, pinned: node.pinned, shown: view.visible[i] === 1 };
        },
        nodes: () => model.nodes.map((node, i) => ({ id: node.id, entity: node.entity, emph: view.emph[i], x: node.x, y: node.y, sx: (view.px[i] - view.cam.x) * view.cam.k + view.width / 2, sy: (view.py[i] - view.cam.y) * view.cam.k + view.height / 2, r: node.r * view.cam.k, pinned: node.pinned, shown: view.visible[i] === 1 })),
        labels: () => view.labelBoxes.map((b) => ({ ...b })),
        sectors: () => model.sectors.map((s) => ({ region: s.region, start: +s.start.toFixed(3), end: +s.end.toFixed(3), count: s.count, facets: s.facets.map((f) => `${f.label} ${f.count} ${(f.end - f.start).toFixed(3)}`) })),
        geometry: () => ({ inner: model.inner, outer: model.outer }),
        clusters: () => view.clusterHits.map((h) => ({ ...h, name: h.facet < 0 ? model.sectors[h.sector].region : model.sectors[h.sector].facets[h.facet].label })),
        edges: () =>
          Array.from(view.drawnEdges.subarray(0, view.drawnEdgeCount), (e) => {
            const [x, y] = edgePoint(model, view, e, 0.5);
            const edge = model.edges[e];
            return { index: e, id: edge.id, type: edge.type, source: model.nodes[edge.s].id, target: model.nodes[edge.t].id, sx: (x - view.cam.x) * view.cam.k + view.width / 2, sy: (y - view.cam.y) * view.cam.k + view.height / 2 };
          }),
        obstacles: () => view.obstacles.map((b) => ({ ...b })),
        stats: () => ({ nodes: n, edges: model.edges.length, drawnEdges: view.drawnEdgeCount, labels: view.labelBoxes.length, iterations: layout.iterations, selected: view.selected, selectedEdge: view.selectedEdge, mode: view.mode }),
      },
    });

    return () => {
      cancelAnimationFrame(raf);
      observer.disconnect();
      window.clearInterval(obstacleTimer);
      canvas.removeEventListener("wheel", onWheel);
      document.removeEventListener("fullscreenchange", onFullscreen);
      viewRef.current = null;
      layoutRef.current = null;
    };
  }, [model, repoId, fitTo, frame, wholeBox, milestones]);

  // hand the latest interface state to the render loop
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    if (view.visible !== visible) view.cloudVersion++;
    view.visible = visible;
    view.edgeVisible = edgeVisible;
    view.mode = mode;
    view.selected = selected >= 0 ? selected : path ? path.nodes[0] : -1;
    view.selectedEdge = selectedEdge;
    view.focus = focusSets.focus;
    view.focusEdges = focusSets.edges;
    view.trail = trail;
    view.labels = labels;
    view.edges = edgesOn;
    view.clusters = clusters;
    view.rings = rings;
    view.bundle = bundle;
    view.ambient = ambient && !reducedRef.current;
    view.timeMode = timeMode;
    view.timeStart = range[0];
    if (!playing) view.timeEnd = timeMode ? range[1] : model.t1;
    view.playing = playing;
    view.searchHits = hits.length ? new Set(hits.slice(0, 60)) : null;
    view.regionFocus = regionFocus;
    if (!caption) view.spotlight = -1;
    if (layoutRef.current) layoutRef.current.paused = layoutPaused;
    pauseAtMilestonesRef.current = pauseAtMilestones;
    dirtyRef.current = true;
  }, [visible, edgeVisible, mode, selected, selectedEdge, path, focusSets, trail, labels, edgesOn, clusters, rings, bundle, ambient, timeMode, range, playing, hits, regionFocus, layoutPaused, pauseAtMilestones, caption, model]);

  // a freshly shown overview map needs a frame
  useEffect(() => {
    overviewShownRef.current = !narrow && overviewOpen && !(timeMode || (panelOpen && size.width < 1500));
    dirtyRef.current = true;
  }, [overviewOpen, timeMode, panelOpen, narrow, size.width]);

  // arrive focused on a record when linked from elsewhere in the product
  useEffect(() => {
    if (!focus) return;
    const index = focus.startsWith("key:") ? model.byKey.get(focus.slice(4)) : model.byId.get(focus);
    if (index === undefined) return;
    const timer = window.setTimeout(() => select(index, "focus"), 80);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only on arrival
  }, [focus, model]);

  useEffect(() => {
    if (!region || focus) return;
    const s = model.sectors.findIndex((sector) => sector.region === region);
    if (s < 0) return;
    const timer = window.setTimeout(() => focusCluster(s), 80);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only on arrival
  }, [region, focus, model]);

  // keyboard
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (isTyping(event.target)) {
        if (event.key === "Escape") (event.target as HTMLElement).blur();
        return;
      }
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const view = viewRef.current;
      const pan = (dx: number, dy: number) => {
        if (!view) return;
        view.cam = { ...view.cam, x: view.cam.x + dx / view.cam.k, y: view.cam.y + dy / view.cam.k };
        targetRef.current = null;
        fitRef.current = null;
        dirtyRef.current = true;
      };
      switch (event.key) {
        case "/":
          event.preventDefault();
          searchRef.current?.focus();
          setSearchOpen(true);
          break;
        case "Escape":
          if (menu) setMenu(null);
          else if (popover) setPopover(null);
          else if (tracing >= 0) setTracing(-1);
          else if (story) setStory(null);
          else if (path) setPath(null);
          else if (selectedEdge >= 0) setSelectedEdge(-1);
          else if (selected >= 0) select(-1);
          else if (isolate) setIsolate(null);
          else if (contributor >= 0) setContributor(-1);
          else if (regionFocus >= 0) setRegionFocus(-1);
          else if (mode !== "memory") switchMode("memory");
          break;
        case "Backspace":
          if (mode === "investigate" && history.length > 1) {
            event.preventDefault();
            const previous = history[history.length - 2];
            setHistory((h) => h.slice(0, -1));
            setSelected(previous);
            focusCamera(previous);
          }
          break;
        case "0":
          fitVisible();
          break;
        case "r":
          resetCamera();
          break;
        case "+":
        case "=":
          zoomBy(1.3);
          break;
        case "-":
        case "_":
          zoomBy(1 / 1.3);
          break;
        case "ArrowLeft":
          pan(-60, 0);
          break;
        case "ArrowRight":
          pan(60, 0);
          break;
        case "ArrowUp":
          pan(0, -60);
          break;
        case "ArrowDown":
          pan(0, 60);
          break;
        case "l":
          setLabels((v) => !v);
          break;
        case "e":
          setEdgesOn((v) => !v);
          break;
        case "c":
          setClusters((v) => !v);
          break;
        case "g":
          setRings((v) => !v);
          break;
        case "b":
          setBundle((v) => !v);
          break;
        case "a":
          setAmbient((v) => !v);
          break;
        case " ":
          event.preventDefault();
          if (mode === "time") togglePlay();
          else setLayoutPaused((v) => !v);
          break;
        case "f":
          toggleFullscreen();
          break;
        case "v":
          setInteraction("move");
          break;
        case "h":
          setInteraction("pan");
          break;
        case "x":
          if (selected >= 0) togglePin(selected);
          break;
        case "m":
          switchMode("memory");
          break;
        case "i":
          switchMode("investigate");
          break;
        case "t":
          switchMode(mode === "time" ? "memory" : "time");
          break;
        case "o":
          if (selected >= 0) setIsolate(isolate && isolate.root === selected ? null : { root: selected, depth: 1 });
          break;
        case "]":
          setIsolate((v) => (v ? { ...v, depth: v.depth + 1 } : selected >= 0 ? { root: selected, depth: 2 } : v));
          break;
        case "[":
          setIsolate((v) => (v ? (v.depth > 1 ? { ...v, depth: v.depth - 1 } : null) : v));
          break;
        case "p":
          if (selected >= 0) setTracing(selected);
          break;
        case "?":
          setPopover((p) => (p === "keys" ? null : "keys"));
          break;
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [menu, popover, tracing, story, path, selected, selectedEdge, isolate, contributor, regionFocus, mode, history, select, switchMode, focusCamera, fitVisible, resetCamera, zoomBy, toggleFullscreen, togglePlay, togglePin]);

  /* ------------------------------------------------------------ pointer */

  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const gesture = useRef<{ sx: number; sy: number; cam: Camera; moved: boolean; pinch?: number } | null>(null);
  const drag = useRef<{ node: number; ox: number; oy: number; sx: number; sy: number; moved: boolean; moves: number } | null>(null);

  const local = (event: { clientX: number; clientY: number }) => {
    const rect = canvasRef.current!.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  };
  const toWorld = (view: View, p: { x: number; y: number }) => [(p.x - view.width / 2) / view.cam.k + view.cam.x, (p.y - view.height / 2) / view.cam.k + view.cam.y] as const;

  const clickAt = (p: { x: number; y: number }) => {
    const view = viewRef.current;
    if (!view) return;
    // whatever is chosen opens a panel; the tooltip under the pointer is no longer needed
    view.hover = -1;
    view.hoverEdge = -1;
    setHoverInfo({ node: -1, edge: -1 });
    const cluster = view.clusterHits.find((h) => p.x >= h.x0 && p.x <= h.x1 && p.y >= h.y0 && p.y <= h.y1);
    if (cluster) {
      focusCluster(cluster.sector, cluster.facet);
      return;
    }
    const [wx, wy] = toWorld(view, p);
    const index = pick(model, view, wx, wy);
    if (tracing >= 0) {
      if (index >= 0 && index !== tracing) completePath(tracing, index);
      return;
    }
    if (index >= 0) {
      if (index !== selected) select(index);
      return;
    }
    const edge = pickEdge(model, view, wx, wy);
    if (edge >= 0) {
      selectEdge(edge);
      return;
    }
    if (selected >= 0 || selectedEdge >= 0 || path) {
      select(-1);
      setSelectedEdge(-1);
    }
  };

  const onPointerDown = (event: React.PointerEvent) => {
    const view = viewRef.current;
    if (!view || event.button === 2) return;
    setMenu(null);
    setPopover(null);
    canvasRef.current?.setPointerCapture(event.pointerId);
    const p = local(event);
    pointers.current.set(event.pointerId, p);
    targetRef.current = null;
    if (pointers.current.size === 1) {
      const [wx, wy] = toWorld(view, p);
      const hit = interaction === "move" && tracing < 0 ? pick(model, view, wx, wy) : -1;
      if (hit >= 0) {
        drag.current = { node: hit, ox: model.nodes[hit].x - wx, oy: model.nodes[hit].y - wy, sx: p.x, sy: p.y, moved: false, moves: 0 };
        gesture.current = null;
      } else {
        drag.current = null;
        gesture.current = { sx: p.x, sy: p.y, cam: { ...view.cam }, moved: false };
      }
    } else if (pointers.current.size === 2) {
      if (drag.current?.moved) {
        view.drag = -1;
        setDragging(false);
        refreshPins();
      }
      drag.current = null;
      const [a, b] = [...pointers.current.values()];
      gesture.current = { sx: (a.x + b.x) / 2, sy: (a.y + b.y) / 2, cam: { ...view.cam }, moved: true, pinch: Math.hypot(a.x - b.x, a.y - b.y) };
    }
  };

  const onPointerMove = (event: React.PointerEvent) => {
    const view = viewRef.current;
    const layout = layoutRef.current;
    if (!view || !layout) return;
    const p = local(event);
    if (tooltipRef.current) tooltipRef.current.style.transform = `translate(${Math.min(p.x + 16, view.width - 300)}px, ${Math.min(p.y + 18, view.height - 120)}px)`;
    const d = drag.current;
    if (d && pointers.current.has(event.pointerId)) {
      if (!d.moved && Math.hypot(p.x - d.sx, p.y - d.sy) > 4) {
        d.moved = true;
        view.drag = d.node;
        view.hover = -1;
        setHoverInfo({ node: -1, edge: -1 });
        setDragging(true);
        setHinted(true);
        layout.setPinned(d.node, true);
        layout.reheatAround([d.node], 150, 0.12);
      }
      if (d.moved) {
        const [wx, wy] = toWorld(view, p);
        layout.moveTo(d.node, wx + d.ox, wy + d.oy);
        d.moves++;
        // nodes near the new position make room as it arrives
        if (d.moves % 6 === 0) layout.reheatAround([d.node], 150, 0.1);
        else layout.alpha = Math.max(layout.alpha, 0.08);
        dirtyRef.current = true;
      }
      return;
    }
    if (pointers.current.has(event.pointerId)) {
      pointers.current.set(event.pointerId, p);
      const g = gesture.current;
      if (!g) return;
      if (g.pinch && pointers.current.size === 2) {
        const [a, b] = [...pointers.current.values()];
        const k = Math.max(view.kFit * 0.35, Math.min(view.kFit * 14, g.cam.k * (Math.hypot(a.x - b.x, a.y - b.y) / g.pinch)));
        const wx = (g.sx - view.width / 2) / g.cam.k + g.cam.x;
        const wy = (g.sy - view.height / 2) / g.cam.k + g.cam.y;
        const cx = (a.x + b.x) / 2;
        const cy = (a.y + b.y) / 2;
        view.cam = { k, x: wx - (cx - view.width / 2) / k, y: wy - (cy - view.height / 2) / k };
      } else {
        const dx = p.x - g.sx;
        const dy = p.y - g.sy;
        if (!g.moved && Math.hypot(dx, dy) > 4) {
          g.moved = true;
          setHinted(true);
        }
        if (g.moved) {
          view.cam = { ...view.cam, x: g.cam.x - dx / view.cam.k, y: g.cam.y - dy / view.cam.k };
          canvasRef.current!.style.cursor = "grabbing";
        }
      }
      fitRef.current = null;
      dirtyRef.current = true;
      return;
    }
    // hover (mouse and pen only; a finger has no hover): a record first, then a thread
    if (event.pointerType === "touch") return;
    const [wx, wy] = toWorld(view, p);
    const hover = pick(model, view, wx, wy);
    const hoverEdge = hover < 0 && (view.edges || view.focusEdges) ? pickEdge(model, view, wx, wy) : -1;
    const overCluster = view.clusterHits.some((h) => p.x >= h.x0 && p.x <= h.x1 && p.y >= h.y0 && p.y <= h.y1);
    if (hover !== view.hover || hoverEdge !== view.hoverEdge) {
      view.hover = hover;
      view.hoverEdge = hoverEdge;
      setHoverInfo({ node: hover, edge: hoverEdge });
      dirtyRef.current = true;
    }
    canvasRef.current!.style.cursor = tracing >= 0 ? "crosshair" : hover >= 0 ? (interaction === "move" ? "grab" : "pointer") : hoverEdge >= 0 || overCluster ? "pointer" : "default";
  };

  const onPointerUp = (event: React.PointerEvent) => {
    const view = viewRef.current;
    const p = local(event);
    const wasDown = pointers.current.has(event.pointerId);
    pointers.current.delete(event.pointerId);
    const d = drag.current;
    if (d && wasDown) {
      drag.current = null;
      if (view) view.drag = -1;
      setDragging(false);
      if (d.moved) {
        // the record stays where it was put; nothing else is selected by accident
        refreshPins();
        return;
      }
      clickAt(p);
      return;
    }
    if (pointers.current.size > 0) return;
    const g = gesture.current;
    gesture.current = null;
    if (canvasRef.current) canvasRef.current.style.cursor = "default";
    if (!view || !g || g.moved || !wasDown) return;
    clickAt(p);
  };

  const onDoubleClick = (event: React.MouseEvent) => {
    const view = viewRef.current;
    if (!view) return;
    const p = local(event);
    const [wx, wy] = toWorld(view, p);
    const index = pick(model, view, wx, wy);
    if (index >= 0) {
      if (mode !== "investigate") {
        setMode("investigate");
        setHistory([index]);
        setTrail(new Set());
      }
      setSelected(index);
      setSelectedEdge(-1);
      setPath(null);
      focusCamera(index);
      return;
    }
    zoomBy(1.8, p);
  };

  const onContextMenu = (event: React.MouseEvent) => {
    event.preventDefault();
    const view = viewRef.current;
    if (!view) return;
    const p = local(event);
    const [wx, wy] = toWorld(view, p);
    const node = pick(model, view, wx, wy);
    const edge = node < 0 ? pickEdge(model, view, wx, wy) : -1;
    setPopover(null);
    view.hover = -1;
    view.hoverEdge = -1;
    setHoverInfo({ node: -1, edge: -1 });
    setMenu({ x: p.x, y: p.y, node, edge });
  };

  const onMinimap = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const view = viewRef.current;
    if (!view || (event.type === "pointermove" && event.buttons !== 1)) return;
    if (event.type === "pointerdown") event.currentTarget.setPointerCapture(event.pointerId);
    const rect = event.currentTarget.getBoundingClientRect();
    const s = miniScale.current || 1;
    const wx = (event.clientX - rect.left - rect.width / 2) / s;
    const wy = (event.clientY - rect.top - rect.height / 2) / s;
    view.cam = { ...view.cam, x: wx, y: wy };
    targetRef.current = null;
    fitRef.current = null;
    dirtyRef.current = true;
  };

  /* ------------------------------------------------------------ interface */

  const toggleIn = <T,>(set: Set<T>, value: T) => {
    const next = new Set(set);
    if (next.has(value)) next.delete(value);
    else next.add(value);
    return next;
  };
  const filtersActive = hiddenEntities.size + hiddenRelations.size + (3 - classes.size) + (documentedOnly ? 1 : 0) + (contributor >= 0 ? 1 : 0) + (period ? 1 : 0);
  const clearFilters = () => {
    setHiddenEntities(new Set());
    setHiddenRelations(new Set());
    setClasses(new Set(ALL_CLASSES));
    setDocumentedOnly(false);
    setContributor(-1);
    setPeriod(null);
  };

  const menuItems = (): { title: string; items: Array<MenuItem | "divider"> } => {
    if (!menu) return { title: "", items: [] };
    if (menu.node >= 0) {
      const i = menu.node;
      const node = model.nodes[i];
      const section = sectionLink(repoId, model, i);
      return {
        title: node.data.label,
        items: [
          { label: "Inspect", onSelect: () => select(i) },
          { label: "Investigate from here", hint: "dbl-click", tone: "teal", onSelect: () => {
            setMode("investigate");
            setHistory([i]);
            setTrail(new Set());
            setSelected(i);
            setSelectedEdge(-1);
            focusCamera(i);
          } },
          { label: "Focus the camera", onSelect: () => focusCamera(i) },
          { label: "Show connections only", hint: "o", onSelect: () => {
            setIsolate({ root: i, depth: 1 });
            select(i, "focus");
          } },
          { label: "Expand neighbours · 2 hops", hint: "]", onSelect: () => {
            setIsolate({ root: i, depth: 2 });
            select(i, "focus");
          } },
          { label: "Trace a path from here", hint: "p", tone: "amber", onSelect: () => setTracing(i) },
          "divider",
          { label: node.pinned ? "Unpin" : "Pin in place", hint: "x", onSelect: () => togglePin(i) },
          { label: "Reset its position", disabled: !node.pinned, onSelect: () => resetPosition(i) },
          "divider",
          { label: "Open the original source ↗", disabled: !node.data.url, onSelect: () => node.data.url && window.open(node.data.url, "_blank", "noopener,noreferrer") },
          ...(section ? [{ label: section.label, tone: "muted" as const, onSelect: () => router.push(section.href) }] : []),
        ],
      };
    }
    if (menu.edge >= 0) {
      const edge = model.edges[menu.edge];
      return {
        title: `${relationOf(edge.type).label} · ${edge.data.origin}`,
        items: [
          { label: "Inspect this link", onSelect: () => selectEdge(menu.edge) },
          { label: `Go to “${model.nodes[edge.s].data.label.slice(0, 28)}”`, onSelect: () => select(edge.s, "focus") },
          { label: `Go to “${model.nodes[edge.t].data.label.slice(0, 28)}”`, onSelect: () => select(edge.t, "focus") },
        ],
      };
    }
    return {
      title: "The map",
      items: [
        { label: "Fit what is shown", hint: "0", onSelect: fitVisible },
        { label: "Reset the camera", hint: "r", onSelect: resetCamera },
        { label: layoutPaused ? "Resume the layout" : "Pause the layout", hint: "space", onSelect: () => setLayoutPaused((v) => !v) },
        { label: `Reset the layout${pinCount ? ` · unpin ${pinCount}` : ""}`, tone: "amber", onSelect: resetLayout },
        "divider",
        { label: labels ? "Hide labels" : "Show labels", hint: "l", onSelect: () => setLabels((v) => !v) },
        { label: clusters ? "Hide clusters" : "Show clusters", hint: "c", onSelect: () => setClusters((v) => !v) },
      ],
    };
  };

  const hoverNode = hoverInfo.node >= 0 && !dragging ? model.nodes[hoverInfo.node] : null;
  const hoverEdge = hoverInfo.node < 0 && hoverInfo.edge >= 0 && !dragging ? model.edges[hoverInfo.edge] : null;
  const panelRight = panelOpen && !narrow ? `${PANEL + 16}px` : "16px";
  const compactOverview = timeMode || (panelOpen && size.width < 1500);

  return (
    <div ref={containerRef} className="absolute inset-0 overflow-hidden bg-ink" aria-label="The Living Memory: an interactive map of the repository's recorded history">
      <canvas
        ref={canvasRef}
        className="absolute inset-0 touch-none select-none outline-none"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onPointerLeave={() => {
          const view = viewRef.current;
          if (view && (view.hover !== -1 || view.hoverEdge !== -1) && !drag.current) {
            view.hover = -1;
            view.hoverEdge = -1;
            setHoverInfo({ node: -1, edge: -1 });
            dirtyRef.current = true;
          }
        }}
        onDoubleClick={onDoubleClick}
        onContextMenu={onContextMenu}
        role="img"
        aria-label={`${shown.nodes} records and ${shown.edges} recorded links. Use search, the toolbar or the keyboard to explore.`}
      />

      {/* hover tooltip */}
      <div ref={tooltipRef} className="pointer-events-none absolute left-0 top-0 z-40" aria-hidden>
        {hoverNode && (
          <div className="instrument max-w-[280px] px-3 py-2.5">
            <p className="meta flex items-center gap-2" style={{ color: hoverNode.style.color }}>
              <EntityGlyph shape={hoverNode.style.shape} color={hoverNode.style.color} size={11} fill={hoverNode.fill} />
              {hoverNode.style.label}
              {hoverNode.time !== null && <span className="text-fog">· {SHORT.format(hoverNode.time)}</span>}
            </p>
            <p className="mt-1 text-[13.5px] leading-snug text-ivory">{hoverNode.data.label.length > 110 ? `${hoverNode.data.label.slice(0, 109)}…` : hoverNode.data.label}</p>
            <p className="code mt-1 text-fog">
              {[hoverNode.data.key && hoverNode.data.kind === "evidence" ? hoverNode.data.key : null, hoverNode.data.actor, `${hoverNode.edges.length} link${hoverNode.edges.length === 1 ? "" : "s"}`, hoverNode.pinned ? "pinned" : null].filter(Boolean).join(" · ")}
            </p>
          </div>
        )}
        {hoverEdge && (
          <div className="instrument max-w-[300px] px-3 py-2.5">
            <p className="meta" style={{ color: relationOf(hoverEdge.type).color }}>
              {relationOf(hoverEdge.type).label} · {hoverEdge.data.origin}
            </p>
            <p className="mt-1 text-[13px] leading-snug text-parchment">
              <span className="text-ivory">{model.nodes[hoverEdge.s].data.label.slice(0, 48)}</span> → <span className="text-ivory">{model.nodes[hoverEdge.t].data.label.slice(0, 48)}</span>
            </p>
            <p className="code mt-1 text-fog">{hoverEdge.data.basis.slice(0, 120)}</p>
          </div>
        )}
      </div>

      {/* title + search */}
      <div data-obstacle className={`pointer-events-none absolute top-[84px] z-10 ${narrow ? "left-3 right-3" : "left-[100px] w-[23rem]"}`}>
        <p className="meta text-teal">The Living Memory</p>
        <p className="statement mt-1 text-[1.35rem] text-ivory">
          {shown.nodes.toLocaleString()} records <span className="text-mist">·</span> {shown.edges.toLocaleString()} threads
        </p>
        <p className="meta mt-1.5 text-fog">
          {!settled ? (
            <span className="animate-breathe text-cyan">arranging the record…</span>
          ) : graph.truncated ? (
            `showing ${graph.nodes.length} of ${graph.totals.nodes} connected records`
          ) : (
            "centre = origin · contours = years · direction = kind"
          )}
        </p>
        <p className="pointer-events-auto mt-2 flex flex-wrap gap-x-4 gap-y-1">
          <Link href={`/ghost/${repoId}/transmission`} className="meta text-cyan hover:text-ivory">its final chapter →</Link>
          <Link href={`/ghost/${repoId}/whatif`} className="meta text-violet hover:text-ivory">its other futures →</Link>
        </p>
        <div className="pointer-events-auto relative mt-3.5">
          <div className="instrument flex items-center gap-2 px-3">
            <svg viewBox="0 0 16 16" className="h-3.5 w-3.5 shrink-0 text-fog" fill="none" stroke="currentColor" strokeWidth="1.5"><circle cx="7" cy="7" r="4.5" /><path d="m10.5 10.5 3.5 3.5" /></svg>
            <input
              ref={searchRef}
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setSearchOpen(true);
              }}
              onFocus={() => setSearchOpen(true)}
              onBlur={() => window.setTimeout(() => setSearchOpen(false), 160)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && hits[0] !== undefined) {
                  choose(hits[0]);
                  setSearchOpen(false);
                  (e.target as HTMLInputElement).blur();
                }
              }}
              placeholder="Search records, people, keys…"
              aria-label="Search the Living Memory"
              className="min-w-0 flex-1 bg-transparent py-2.5 text-[13.5px] text-ivory placeholder:text-fog focus:outline-none"
            />
            {query ? (
              <button type="button" onClick={() => setQuery("")} className="code text-fog hover:text-cyan" aria-label="Clear search">✕</button>
            ) : (
              <kbd className="code border border-line px-1.5 text-fog">/</kbd>
            )}
          </div>
          <AnimatePresence>
            {searchOpen && query.trim().length >= 2 && (
              <motion.ul initial={{ opacity: 0, y: -4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} className="instrument quiet-scroll absolute inset-x-0 top-full z-30 mt-1 max-h-80 overflow-y-auto py-1">
                {hits.length === 0 && <li className="px-3 py-2.5 text-[13px] text-mist">Nothing in view matches.</li>}
                {hits.slice(0, 9).map((i) => {
                  const node = model.nodes[i];
                  return (
                    <li key={node.id}>
                      <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => { choose(i); setSearchOpen(false); }} className="flex w-full items-center gap-2.5 px-3 py-2 text-left hover:bg-slate">
                        <EntityGlyph shape={node.style.shape} color={node.style.color} size={12} fill={node.fill} />
                        <span className="min-w-0 flex-1 truncate text-[13px] text-parchment">{node.data.label}</span>
                        <span className="meta shrink-0 text-fog">{node.style.label}</span>
                      </button>
                    </li>
                  );
                })}
                {hits.length > 9 && <li className="meta px-3 py-2 text-fog">+ {hits.length - 9} more highlighted on the map</li>}
              </motion.ul>
            )}
          </AnimatePresence>
        </div>
        <div className="pointer-events-auto mt-2 flex flex-wrap gap-1.5">
          {regionFocus >= 0 && model.sectors[regionFocus] && (
            <Chip onClear={() => setRegionFocus(-1)} color={REGION_COLOR[model.sectors[regionFocus].region]}>{REGIONS[model.sectors[regionFocus].region].label}</Chip>
          )}
          {contributor >= 0 && <Chip onClear={() => setContributor(-1)} color="#34d6c2">by {model.nodes[contributor].data.label}</Chip>}
          {isolate && <Chip onClear={() => setIsolate(null)} color="#74e2f4">connections · {isolate.depth} hop{isolate.depth > 1 ? "s" : ""}</Chip>}
          {filtersActive > 0 && <Chip onClear={clearFilters} color="#f0b45c">{filtersActive} filter{filtersActive > 1 ? "s" : ""}</Chip>}
          {pinCount > 0 && <Chip onClear={resetLayout} color="#ede7d9">{pinCount} placed by hand</Chip>}
        </div>
      </div>

      {/* modes */}
      <div data-obstacle className={`absolute z-20 ${narrow ? "left-3 right-3 top-[236px]" : "left-1/2 top-[84px] -translate-x-1/2"}`}>
        <div role="tablist" aria-label="Exploration mode" className="instrument flex p-1">
          {MODES.map((m) => (
            <button
              key={m.value}
              type="button"
              role="tab"
              aria-selected={mode === m.value}
              title={`${m.label} — ${m.note} (${m.key})`}
              onClick={() => switchMode(m.value)}
              className={`meta flex-1 whitespace-nowrap px-3.5 py-2 transition ${mode === m.value ? "bg-slate text-ivory" : "text-mist hover:text-cyan"}`}
            >
              {m.label}
            </button>
          ))}
        </div>
        {/* investigation trail */}
        <AnimatePresence>
          {mode === "investigate" && (
            <motion.div initial={{ opacity: 0, y: -6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} className="instrument mt-2 max-w-[min(40rem,calc(100vw-2rem))] px-3.5 py-2.5">
              {history.length === 0 ? (
                <p className="text-[13px] text-parchment">
                  <span className="meta mr-2 text-teal">investigation</span>Choose a record to start — click one, or search.
                </p>
              ) : (
                <div className="flex items-center gap-2 overflow-hidden">
                  <span className="meta shrink-0 text-teal">trail</span>
                  <ol className="flex min-w-0 items-center gap-1.5 overflow-hidden">
                    {history.slice(-5).map((i, step, list) => (
                      <li key={`${i}-${step}`} className="flex min-w-0 items-center gap-1.5">
                        <button type="button" onClick={() => select(i, "focus")} className={`truncate text-[12.5px] hover:text-cyan ${i === selected ? "text-ivory" : "text-mist"}`} style={{ maxWidth: "9rem" }}>
                          {model.nodes[i].data.label}
                        </button>
                        {step < list.length - 1 && <span className="text-fog">→</span>}
                      </li>
                    ))}
                  </ol>
                  {history.length > 1 && (
                    <button
                      type="button"
                      onClick={() => {
                        const previous = history[history.length - 2];
                        setHistory((h) => h.slice(0, -1));
                        setSelected(previous);
                        focusCamera(previous);
                      }}
                      className="meta ml-auto shrink-0 text-fog hover:text-cyan"
                    >
                      ← back
                    </button>
                  )}
                </div>
              )}
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      {/* tracing banner */}
      <AnimatePresence>
        {(tracing >= 0 || pathMiss) && (
          <motion.div initial={{ opacity: 0, y: -8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} className={`instrument absolute left-1/2 z-20 max-w-[min(34rem,calc(100vw-2rem))] -translate-x-1/2 px-4 py-3 ${narrow ? "top-[290px]" : "top-[184px]"}`}>
            {tracing >= 0 ? (
              <p className="text-[13px] text-parchment">
                <span className="meta mr-2 text-amber">tracing</span>
                Choose a second record to find the shortest chain of recorded links from <span className="text-ivory">“{model.nodes[tracing].data.label}”</span>.
                <button type="button" onClick={() => setTracing(-1)} className="meta ml-3 text-fog hover:text-cyan">cancel</button>
              </p>
            ) : (
              <p className="text-[13px] text-parchment">
                {pathMiss}
                <button type="button" onClick={() => setPathMiss(null)} className="meta ml-3 text-fog hover:text-cyan">dismiss</button>
              </p>
            )}
          </motion.div>
        )}
      </AnimatePresence>

      {/* inspection panels */}
      <AnimatePresence>
        {selected >= 0 && (
          <motion.div
            key={`node-${selected}`}
            data-obstacle
            initial={narrow ? { y: "100%" } : { x: 40, opacity: 0 }}
            animate={narrow ? { y: 0 } : { x: 0, opacity: 1 }}
            exit={narrow ? { y: "100%" } : { x: 40, opacity: 0 }}
            transition={{ type: "spring", stiffness: 280, damping: 32 }}
            className={`absolute z-30 ${narrow ? "inset-x-0 bottom-14 h-[56vh]" : "bottom-4 right-4 top-[76px] w-[420px]"}`}
          >
            <NodePanel
              model={model}
              index={selected}
              repoId={repoId}
              visible={visible}
              mode={mode}
              pinned={model.nodes[selected].pinned && pinCount >= 0}
              isolated={isolate && isolate.root === selected ? { depth: isolate.depth } : null}
              onSelect={(i) => select(i)}
              onPreview={(i) => {
                const view = viewRef.current;
                if (view) {
                  view.hover = i;
                  dirtyRef.current = true;
                }
              }}
              onFocus={() => focusCamera(selected)}
              onInvestigate={() => (mode === "investigate" ? switchMode("memory") : switchMode("investigate"))}
              onIsolate={() => setIsolate({ root: selected, depth: 1 })}
              onExpand={() => setIsolate((v) => (v ? { ...v, depth: v.depth + 1 } : v))}
              onCollapse={() => setIsolate((v) => (v ? { ...v, depth: Math.max(1, v.depth - 1) } : v))}
              onExitIsolate={() => setIsolate(null)}
              onTrace={() => setTracing(selected)}
              onTogglePin={() => togglePin(selected)}
              onResetPosition={() => resetPosition(selected)}
              onClose={() => select(-1)}
              stories={storyQuestions(model, selected)}
              onStory={(key) => {
                const found = buildStory(model, selected, key, visible);
                if (!found) return;
                setStory(found);
                setSelected(-1);
                const ids = [found.subject, ...found.steps.map((s) => s.node)];
                fitRef.current = ids;
                fitTo(ids, { panel: true, maxZoom: 6 });
              }}
            />
          </motion.div>
        )}
        {selectedEdge >= 0 && (
          <motion.div
            key={`edge-${selectedEdge}`}
            data-obstacle
            initial={narrow ? { y: "100%" } : { x: 40, opacity: 0 }}
            animate={narrow ? { y: 0 } : { x: 0, opacity: 1 }}
            exit={narrow ? { y: "100%" } : { x: 40, opacity: 0 }}
            transition={{ type: "spring", stiffness: 280, damping: 32 }}
            className={`absolute z-30 ${narrow ? "inset-x-0 bottom-14 h-[56vh]" : "bottom-4 right-4 top-[76px] w-[420px]"}`}
          >
            <EdgePanel
              model={model}
              index={selectedEdge}
              repoId={repoId}
              onSelectNode={(i) => select(i, "focus")}
              onFrame={() => fitTo([model.edges[selectedEdge].s, model.edges[selectedEdge].t], { panel: true, maxZoom: 6 })}
              onClose={() => setSelectedEdge(-1)}
            />
          </motion.div>
        )}
        {story && (
          <motion.aside
            key={`story-${story.key}-${story.subject}`}
            data-obstacle
            initial={narrow ? { y: "100%" } : { x: 40, opacity: 0 }}
            animate={narrow ? { y: 0 } : { x: 0, opacity: 1 }}
            exit={narrow ? { y: "100%" } : { x: 40, opacity: 0 }}
            transition={{ type: "spring", stiffness: 280, damping: 32 }}
            className={`instrument absolute z-30 flex flex-col ${narrow ? "inset-x-0 bottom-14 h-[56vh]" : "bottom-4 right-4 top-[76px] w-[420px]"}`}
          >
            <header className="flex items-start gap-3 px-6 pb-4 pt-5">
              <div className="flex-1">
                <p className="meta text-amber">An investigation path</p>
                <h2 className="statement mt-2 text-[1.4rem] leading-snug text-ivory">{story.question}</h2>
                <p className="mt-2 text-[12.5px] text-mist">
                  {story.steps.length} linked record{story.steps.length === 1 ? "" : "s"}, oldest first. Every step is a link stated in the repository or cited by a finding.
                </p>
              </div>
              <button type="button" onClick={() => setStory(null)} className="meta text-fog hover:text-cyan">esc</button>
            </header>
            <div className="rule" />
            <div className="quiet-scroll flex-1 overflow-y-auto px-6 py-5">
              <button type="button" onClick={() => select(story.subject)} className="group mb-5 flex w-full items-start gap-3 text-left">
                <EntityGlyph shape={model.nodes[story.subject].style.shape} color={model.nodes[story.subject].style.color} size={15} fill={model.nodes[story.subject].fill} className="mt-[3px] shrink-0" />
                <span className="min-w-0">
                  <span className="meta block text-fog">the record in question</span>
                  <span className="block text-[14px] leading-snug text-ivory group-hover:text-cyan">{model.nodes[story.subject].data.label}</span>
                </span>
              </button>
              {story.steps.length === 0 ? (
                <p className="text-[13px] text-mist">No linked record is in view.</p>
              ) : (
                <ol className="space-y-3.5 border-l border-amber/30 pl-4">
                  {story.steps.map((step) => {
                    const node = model.nodes[step.node];
                    const edge = model.edges[step.edge];
                    const relation = relationOf(edge.type);
                    const outgoing = edge.s === step.node;
                    return (
                      <li key={`${step.node}-${step.edge}`}>
                        <button type="button" onClick={() => select(step.node)} className="group flex w-full items-start gap-2.5 text-left">
                          <EntityGlyph shape={node.style.shape} color={node.style.color} size={12} fill={node.fill} className="mt-[3px] shrink-0" />
                          <span className="min-w-0">
                            <span className="code block text-fog">{node.time !== null ? SHORT.format(node.time) : "undated"} · {step.role}</span>
                            <span className="block text-[13.5px] leading-snug text-parchment group-hover:text-cyan">{node.data.label}</span>
                          </span>
                        </button>
                        <button type="button" onClick={() => selectEdge(step.edge)} className="code mt-1 block pl-[22px] text-left hover:opacity-80" style={{ color: relation.color }} title={edge.data.basis}>
                          {outgoing ? "→" : "←"} {relation.label} {model.nodes[step.anchor].data.label.length > 40 ? `“${model.nodes[step.anchor].data.label.slice(0, 39)}…”` : `“${model.nodes[step.anchor].data.label}”`}
                          <span className="block text-fog">{edge.data.origin === "inferred" ? "inferred · " : ""}{edge.data.basis}</span>
                        </button>
                      </li>
                    );
                  })}
                </ol>
              )}
              {story.gaps.length > 0 && (
                <div className="mt-6 space-y-1.5 border-l-2 border-violet/50 pl-3">
                  {story.gaps.map((gap) => (
                    <p key={gap} className="text-[12.5px] leading-relaxed text-mist">{gap}</p>
                  ))}
                </div>
              )}
            </div>
          </motion.aside>
        )}
        {path && (
          <motion.aside
            key="path"
            data-obstacle
            initial={{ x: 40, opacity: 0 }}
            animate={{ x: 0, opacity: 1 }}
            exit={{ x: 40, opacity: 0 }}
            className={`instrument absolute z-30 flex flex-col ${narrow ? "inset-x-0 bottom-14 h-[56vh]" : "bottom-4 right-4 top-[76px] w-[420px]"}`}
          >
            <header className="flex items-start gap-3 px-6 pb-4 pt-5">
              <div className="flex-1">
                <p className="meta text-amber">A chain of recorded links</p>
                <h2 className="statement mt-2 text-[1.45rem] text-ivory">
                  {path.edges.length} step{path.edges.length === 1 ? "" : "s"} between two records
                </h2>
                <p className="mt-2 text-[12.5px] text-mist">The shortest route through links stated in the repository or cited by a finding. It shows connection, not cause.</p>
              </div>
              <button type="button" onClick={() => setPath(null)} className="meta text-fog hover:text-cyan">esc</button>
            </header>
            <div className="rule" />
            <ol className="quiet-scroll flex-1 overflow-y-auto px-6 py-5">
              {path.nodes.map((i, step) => {
                const node = model.nodes[i];
                const edge = step < path.edges.length ? model.edges[path.edges[step]] : null;
                const relation = edge ? relationOf(edge.type) : null;
                return (
                  <li key={`${i}-${step}`}>
                    <button type="button" onClick={() => select(i)} className="group flex w-full items-start gap-3 text-left">
                      <EntityGlyph shape={node.style.shape} color={node.style.color} size={15} fill={node.fill} className="mt-[3px] shrink-0" />
                      <span className="min-w-0">
                        <span className="block text-[13.5px] leading-snug text-ivory group-hover:text-cyan">{node.data.label}</span>
                        <span className="meta text-fog">{node.style.label}</span>
                      </span>
                    </button>
                    {edge && relation && (
                      <button type="button" onClick={() => selectEdge(path.edges[step])} className="code my-2 ml-[7px] block border-l border-dashed py-2 pl-5 text-left hover:opacity-80" style={{ borderColor: relation.color, color: relation.color }}>
                        {edge.s === i ? "↓" : "↑"} {relation.label}
                        <span className="block text-fog">{edge.data.origin === "inferred" ? "inferred · " : ""}{edge.data.basis}</span>
                      </button>
                    )}
                  </li>
                );
              })}
            </ol>
          </motion.aside>
        )}
      </AnimatePresence>

      {/* navigation */}
      {!narrow && (
        <div data-obstacle className="instrument absolute top-1/2 z-20 flex -translate-y-1/2 flex-col items-center py-1 transition-[right] duration-300" style={{ right: panelRight }}>
          <ToolGroup label="Navigation" className="flex-col">
            <ToolButton side="left" label="Zoom in" shortcut="+" onClick={() => zoomBy(1.35)}>{Icons.zoomIn}</ToolButton>
            <ToolButton side="left" label="Zoom out" shortcut="−" onClick={() => zoomBy(1 / 1.35)}>{Icons.zoomOut}</ToolButton>
            <Divider vertical />
            <ToolButton side="left" label="Fit what is shown" shortcut="0" onClick={fitVisible}>{Icons.fit}</ToolButton>
            <ToolButton side="left" label="Reset the camera" shortcut="R" onClick={resetCamera}>{Icons.reset}</ToolButton>
            <ToolButton side="left" label={fullscreen ? "Leave full screen" : "Full screen"} shortcut="F" active={fullscreen} onClick={toggleFullscreen}>
              {fullscreen ? Icons.exitFullscreen : Icons.fullscreen}
            </ToolButton>
          </ToolGroup>
        </div>
      )}

      {/* toolbar + popovers */}
      <div className={`absolute z-20 flex flex-col items-end gap-2 ${narrow ? (panelOpen ? "hidden" : "bottom-[4.25rem] left-3 right-3") : "bottom-4"}`} style={narrow ? undefined : { right: panelRight }}>
        <AnimatePresence>
          {popover && (
            <motion.div initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 6 }} className="instrument quiet-scroll max-h-[calc(100vh-15rem)] w-[min(23rem,calc(100vw-1.5rem))] overflow-y-auto p-5">
              {popover === "filters" && (
                <div className="space-y-5">
                  <div className="flex items-baseline justify-between">
                    <p className="meta text-ivory">Filters</p>
                    {filtersActive > 0 && (
                      <button type="button" onClick={clearFilters} className="meta text-fog hover:text-cyan">clear all</button>
                    )}
                  </div>
                  <PopoverSection title="Records">
                    {counts.entities.map(([entity, count]) => {
                      const style = ENTITIES[entity];
                      if (!style) return null;
                      return (
                        <Toggle key={entity} on={!hiddenEntities.has(entity)} onClick={() => setHiddenEntities((s) => toggleIn(s, entity))}>
                          <EntityGlyph shape={style.shape} color={style.color} size={12} />
                          <span className="flex-1">{style.plural}</span>
                          <span className="code text-fog">{count}</span>
                        </Toggle>
                      );
                    })}
                  </PopoverSection>
                  <PopoverSection title="Threads">
                    {counts.relations.map(([type, count]) => {
                      const style = relationOf(type);
                      return (
                        <Toggle key={type} on={!hiddenRelations.has(type)} onClick={() => setHiddenRelations((s) => toggleIn(s, type))}>
                          <span className="inline-block h-[2px] w-4" style={{ background: style.color }} />
                          <span className="flex-1">{style.label}</span>
                          <span className="code text-fog">{count}</span>
                        </Toggle>
                      );
                    })}
                  </PopoverSection>
                  <PopoverSection title="Period">
                    <div className="flex items-center gap-2 text-[13px] text-parchment">
                      <select
                        aria-label="From year"
                        value={period?.[0] ?? yearSpan[0]}
                        onChange={(e) => setPeriod([Number(e.target.value), Math.max(Number(e.target.value), period?.[1] ?? yearSpan[1])])}
                        className="flex-1 border border-line bg-ink px-2 py-1.5 text-ivory focus:border-cyan focus:outline-none"
                      >
                        {Array.from({ length: yearSpan[1] - yearSpan[0] + 1 }, (_, i) => yearSpan[0] + i).map((y) => <option key={y} value={y}>{y}</option>)}
                      </select>
                      <span className="text-fog">to</span>
                      <select
                        aria-label="To year"
                        value={period?.[1] ?? yearSpan[1]}
                        onChange={(e) => setPeriod([Math.min(Number(e.target.value), period?.[0] ?? yearSpan[0]), Number(e.target.value)])}
                        className="flex-1 border border-line bg-ink px-2 py-1.5 text-ivory focus:border-cyan focus:outline-none"
                      >
                        {Array.from({ length: yearSpan[1] - yearSpan[0] + 1 }, (_, i) => yearSpan[0] + i).map((y) => <option key={y} value={y}>{y}</option>)}
                      </select>
                    </div>
                    {period && (
                      <button type="button" onClick={() => setPeriod(null)} className="meta mt-1 text-fog hover:text-cyan">whole history</button>
                    )}
                  </PopoverSection>
                  <PopoverSection title="Evidence">
                    {ALL_CLASSES.map((c) => (
                      <Toggle key={c} on={classes.has(c)} onClick={() => setClasses((s) => toggleIn(s, c))}>
                        <span className="flex-1">{c === "EXPLICIT" ? "Documented findings" : c === "INFERRED" ? "Inferred findings" : "Speculative findings"}</span>
                      </Toggle>
                    ))}
                    <Toggle on={documentedOnly} onClick={() => setDocumentedOnly((v) => !v)}>
                      <span className="flex-1">Documented links only</span>
                    </Toggle>
                  </PopoverSection>
                  {contributors.length > 0 && (
                    <PopoverSection title="Contributor">
                      <select
                        value={contributor}
                        aria-label="Contributor"
                        onChange={(e) => {
                          const i = Number(e.target.value);
                          setContributor(i);
                          if (i >= 0) {
                            const set = [i, ...model.nodes[i].neighbors];
                            fitRef.current = set;
                            fitTo(set, { panel: panelOpen, maxZoom: 5 });
                          }
                        }}
                        className="w-full border border-line bg-ink px-2 py-2 text-[13px] text-ivory focus:border-cyan focus:outline-none"
                      >
                        <option value={-1}>Everyone</option>
                        {contributors.map(({ n, i }) => (
                          <option key={n.id} value={i}>{n.data.label}{n.data.summary ? ` — ${n.data.summary}` : ""}</option>
                        ))}
                      </select>
                    </PopoverSection>
                  )}
                </div>
              )}
              {popover === "key" && (
                <div className="space-y-5 text-[13px] leading-relaxed text-parchment">
                  <PopoverSection title="How to read it">
                    <p><span className="text-ivory">Distance from the centre follows time.</span> The origin sits in the middle; each contour is a year. Busy periods get more room and quiet ones stay thin, and a record never leaves the band of its own year.</p>
                    <p><span className="text-ivory">Direction is kind.</span> Each region holds one kind of record, divided into the groups the record itself states — a decision&apos;s type, a milestone&apos;s kind, an ambition&apos;s status. Regions joined by the most threads sit side by side.</p>
                    <p><span className="text-ivory">Only threads are connections.</span> Records near each other share a period and a kind — nothing more. Dashed threads are inferred; arrows show which way a link points. Bundled threads still end at their own records.</p>
                    <p className="text-[12px] text-mist">Bands mark periods the investigation identified (phases and silences). Authorship threads appear when a person or one of their records is in focus. A pin marks a record you placed by hand.</p>
                  </PopoverSection>
                  <PopoverSection title="Regions">
                    {model.sectors.map((sector, s) => (
                      <div key={sector.region}>
                        <button type="button" onClick={() => focusCluster(s)} className="flex w-full items-baseline gap-2 py-0.5 text-left hover:text-cyan">
                          <span className="meta" style={{ color: REGION_COLOR[sector.region] }}>{REGIONS[sector.region].label}</span>
                          <span className="code text-fog">{sector.count}</span>
                        </button>
                        <p className="text-[12px] text-mist">{sector.facets.map((f) => `${f.label} ${f.count}`).join(" · ")}</p>
                      </div>
                    ))}
                  </PopoverSection>
                  <PopoverSection title="Shapes">
                    {counts.entities.map(([entity]) => {
                      const style = ENTITIES[entity];
                      if (!style) return null;
                      return (
                        <p key={entity} className="flex items-center gap-2.5">
                          <EntityGlyph shape={style.shape} color={style.color} size={13} fill={entity === "ambition" ? 0.4 : 1} />
                          {style.label}
                        </p>
                      );
                    })}
                    <p className="text-[12px] text-mist">Decisions are solid when documented and hollow when inferred. Ambitions fill as far as the work got. Size shows prominence measured at ingestion.</p>
                  </PopoverSection>
                </div>
              )}
              {popover === "keys" && (
                <PopoverSection title="Mouse and keyboard">
                  {[
                    ["drag record", "move it (it stays pinned)"], ["drag space", "pan"], ["scroll", "zoom"], ["click", "inspect a record or thread"], ["dbl-click", "investigate from a record"], ["right-click", "actions"],
                    ["/", "search"], ["esc", "clear selection, path or filter"], ["0 · r", "fit what is shown · reset camera"], ["+ −", "zoom"], ["← → ↑ ↓", "pan"],
                    ["m · i · t", "Living Memory · Investigation · Time"], ["⌫", "back along the trail"], ["v · h", "select & move · pan only"], ["x", "pin or unpin the selection"],
                    ["o · ] · [", "connections only · expand · collapse"], ["p", "trace a path"], ["space", "pause the layout (play in Time)"],
                    ["l e c g b a", "labels, threads, clusters, contours, bundling, ambient"], ["f", "full screen"], ["1–6", "switch section"],
                  ].map(([key, what]) => (
                    <p key={key} className="flex items-baseline gap-3 text-[13px] text-parchment">
                      <kbd className="code w-24 shrink-0 text-cyan">{key}</kbd>
                      {what}
                    </p>
                  ))}
                </PopoverSection>
              )}
            </motion.div>
          )}
        </AnimatePresence>
        <div data-obstacle className={`instrument flex items-center px-1 ${narrow ? "quiet-scroll w-full overflow-x-auto" : ""}`}>
          <ToolGroup label="Interaction">
            <ToolButton label="Select & move records" shortcut="V" active={interaction === "move"} onClick={() => setInteraction("move")}>{Icons.move}</ToolButton>
            <ToolButton label="Pan only (records stay put)" shortcut="H" active={interaction === "pan"} onClick={() => setInteraction("pan")}>{Icons.pan}</ToolButton>
            <ToolButton label={layoutPaused ? "Resume the layout" : "Pause the layout"} shortcut="space" active={layoutPaused} onClick={() => setLayoutPaused((v) => !v)}>
              {layoutPaused ? Icons.play : Icons.pause}
            </ToolButton>
            <ToolButton label={selected >= 0 && model.nodes[selected].pinned ? "Unpin the selection" : "Pin the selection"} shortcut="X" disabled={selected < 0} active={selected >= 0 && model.nodes[selected].pinned && pinCount >= 0} onClick={() => togglePin(selected)}>
              {Icons.pin}
            </ToolButton>
          </ToolGroup>
          <Divider />
          <ToolGroup label="Visualisation">
            <ToolButton label={labels ? "Hide labels" : "Show labels"} shortcut="L" active={labels} onClick={() => setLabels((v) => !v)}>{Icons.labels}</ToolButton>
            <ToolButton label={edgesOn ? "Hide threads" : "Show threads"} shortcut="E" active={edgesOn} onClick={() => setEdgesOn((v) => !v)}>{Icons.threads}</ToolButton>
            <ToolButton label={clusters ? "Hide clusters" : "Show clusters"} shortcut="C" active={clusters} onClick={() => setClusters((v) => !v)}>{Icons.clusters}</ToolButton>
            <ToolButton label={rings ? "Hide year contours" : "Show year contours"} shortcut="G" active={rings} onClick={() => setRings((v) => !v)}>{Icons.rings}</ToolButton>
            <ToolButton label={bundle ? "Unbundle threads" : "Bundle threads between regions"} shortcut="B" active={bundle} onClick={() => setBundle((v) => !v)}>{Icons.bundle}</ToolButton>
            <ToolButton label={ambient ? "Still the ambient motion" : "Ambient motion"} shortcut="A" active={ambient} onClick={() => setAmbient((v) => !v)}>{Icons.ambient}</ToolButton>
          </ToolGroup>
          <Divider />
          <ToolGroup label="Exploration">
            <ToolButton label="Filters" active={popover === "filters" || filtersActive > 0} onClick={() => setPopover((p) => (p === "filters" ? null : "filters"))}>{Icons.filters}</ToolButton>
            <ToolButton label="How to read the map" active={popover === "key"} onClick={() => setPopover((p) => (p === "key" ? null : "key"))}>{Icons.key}</ToolButton>
            <ToolButton label="Mouse and keyboard" shortcut="?" active={popover === "keys"} onClick={() => setPopover((p) => (p === "keys" ? null : "keys"))}>{Icons.keyboard}</ToolButton>
            {narrow && <ToolButton label="Fit what is shown" shortcut="0" onClick={fitVisible}>{Icons.fit}</ToolButton>}
          </ToolGroup>
        </div>
      </div>

      {/* overview */}
      {!narrow && (
        <div data-obstacle className="instrument absolute bottom-4 left-[100px] z-20 w-[236px]">
          <div className="flex items-center gap-2 px-3 py-2">
            <span className="meta flex-1 text-mist">Overview</span>
            <button type="button" onClick={() => setOverviewOpen((v) => !v)} aria-expanded={overviewOpen && !compactOverview} className="meta text-fog hover:text-cyan">
              {overviewOpen && !compactOverview ? "hide" : "show"}
            </button>
          </div>
          {overviewOpen && !compactOverview && (
            <>
              <canvas
                ref={miniRef}
                className="block h-[142px] w-full cursor-crosshair touch-none border-y border-line"
                onPointerDown={onMinimap}
                onPointerMove={onMinimap}
                aria-label="Overview map: click or drag to move the view"
              />
              <div className="space-y-1.5 px-3 py-2.5">
                <p className="text-[12px] leading-snug text-parchment">
                  <span className="meta text-fog">here · </span>
                  <span ref={whereRef}>the whole record</span>
                </p>
                <p className="code text-fog">
                  {shown.nodes} records · {shown.edges} threads
                  <br />
                  {timeMode ? `${SHORT.format(range[0])} – ${SHORT.format(range[1])}` : period ? `${period[0]}–${period[1]}` : `${yearSpan[0]}–${yearSpan[1]}`}
                  {filtersActive > 0 ? ` · ${filtersActive} filter${filtersActive > 1 ? "s" : ""}` : ""}
                </p>
                {!hinted && (
                  <p className="text-[11.5px] leading-snug text-mist">Drag a record to move it, drag empty space to pan, scroll to zoom, right-click for actions.</p>
                )}
                <div className="flex flex-wrap gap-1 pt-1">
                  {model.sectors.map((sector, s) => (
                    <button
                      key={sector.region}
                      type="button"
                      onClick={() => focusCluster(s)}
                      title={`${REGIONS[sector.region].label} — ${REGIONS[sector.region].note}`}
                      className={`code flex items-center gap-1.5 border px-1.5 py-0.5 transition hover:text-ivory ${regionFocus === s ? "border-linehi text-ivory" : "border-line text-mist"}`}
                    >
                      <span className="h-1.5 w-1.5 rounded-full" style={{ background: REGION_COLOR[sector.region] }} />
                      {REGIONS[sector.region].label.split(" ")[0]}
                    </button>
                  ))}
                </div>
              </div>
            </>
          )}
        </div>
      )}

      {/* time */}
      <AnimatePresence>
        {timeMode && (
          <motion.div
            key="time"
            data-obstacle
            initial={{ opacity: 0, y: 16 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 16 }}
            className={`absolute z-20 ${narrow ? "bottom-[7.75rem] left-1/2 -translate-x-1/2" : `bottom-[68px] ${panelOpen ? "left-[100px]" : "left-1/2 -translate-x-1/2"}`}`}
          >
            <TimeNavigator
              t0={model.t0}
              t1={model.t1}
              bins={bins}
              start={range[0]}
              end={range[1]}
              playing={playing}
              milestones={milestones}
              pauseAtMilestones={pauseAtMilestones}
              caption={caption}
              onRange={(start, end) => {
                setPlaying(false);
                setCaption(null);
                setRange([start, end]);
              }}
              onTogglePlay={togglePlay}
              onTogglePause={() => setPauseAtMilestones((v) => !v)}
              onClose={() => switchMode("memory")}
            />
          </motion.div>
        )}
      </AnimatePresence>

      {menu && (
        <ContextMenu x={menu.x} y={menu.y} bounds={size} onClose={() => setMenu(null)} {...menuItems()} />
      )}
    </div>
  );
}
