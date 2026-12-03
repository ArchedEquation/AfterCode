"use client";

import { useEffect, useMemo, useRef, useState } from "react";

import type { Milestone, Timeline } from "@/lib/types";

export const DISCUSSION_TYPES = ["issue_opened", "issue_closed", "pull_request_created", "pull_request_merged"];
export const CHANGE_TYPES = ["release_published", "architecture_changed", "dependency_changed", "file_created", "file_deleted", "roadmap_updated"];

export type MonthRange = [number, number];

const MONTH = new Intl.DateTimeFormat("en-GB", { month: "short", year: "numeric", timeZone: "UTC" });

export function monthsBetween(first: string, last: string): string[] {
  const out: string[] = [];
  let y = Number(first.slice(0, 4));
  let m = Number(first.slice(5, 7));
  const ly = Number(last.slice(0, 4));
  const lm = Number(last.slice(5, 7));
  while (y < ly || (y === ly && m <= lm)) {
    out.push(`${y}-${String(m).padStart(2, "0")}`);
    m++;
    if (m > 12) {
      m = 1;
      y++;
    }
  }
  return out;
}

export function monthLabel(key: string): string {
  return MONTH.format(new Date(`${key}-01T00:00:00Z`));
}

export interface MonthDatum {
  key: string;
  commits: number;
  discussions: number;
  changes: number;
  releases: number;
  authors: number;
}

export function buildMonths(timeline: Timeline): MonthDatum[] {
  const density = timeline.density ?? [];
  const keys = [...density.map((d) => d.month), ...timeline.activity.map((a) => a.month)].sort();
  if (keys.length === 0) return [];
  const months = monthsBetween(keys[0], keys[keys.length - 1]);
  const index = new Map(months.map((key, i) => [key, i]));
  const data: MonthDatum[] = months.map((key) => ({ key, commits: 0, discussions: 0, changes: 0, releases: 0, authors: 0 }));
  for (const d of density) {
    const row = data[index.get(d.month)!];
    if (!row) continue;
    if (d.event_type === "commit") row.commits += d.count;
    else if (DISCUSSION_TYPES.includes(d.event_type)) row.discussions += d.count;
    else {
      row.changes += d.count;
      if (d.event_type === "release_published") row.releases += d.count;
    }
  }
  for (const a of timeline.activity) {
    const row = data[index.get(a.month) ?? -1];
    if (row) row.authors = a.authors;
  }
  return data;
}

interface LandscapeProps {
  months: MonthDatum[];
  gaps: Timeline["gaps"];
  milestones: Milestone[];
  archived: boolean;
  focusLabel: string | null;
  selection: MonthRange | null;
  compare: MonthRange | null;
  activeMilestone: string | null;
  onSelect: (range: MonthRange | null, mode: "primary" | "compare") => void;
  onMilestone: (id: string) => void;
}

const H = 300;
const BASE = 168;

/** Path through month points, smoothed by passing through the midpoints between them. */
function ridge(points: Array<[number, number]>, base: number): string {
  if (points.length === 0) return "";
  let d = `M${points[0][0].toFixed(1)},${base} L${points[0][0].toFixed(1)},${points[0][1].toFixed(1)}`;
  for (let i = 1; i < points.length; i++) {
    const [x0, y0] = points[i - 1];
    const [x1, y1] = points[i];
    d += ` Q${x0.toFixed(1)},${y0.toFixed(1)} ${((x0 + x1) / 2).toFixed(1)},${((y0 + y1) / 2).toFixed(1)}`;
  }
  const lastPoint = points[points.length - 1];
  d += ` L${lastPoint[0].toFixed(1)},${lastPoint[1].toFixed(1)} L${lastPoint[0].toFixed(1)},${base} Z`;
  return d;
}

/**
 * The repository's life as terrain. Above the line: commits. Below it: discussion (issues and
 * pull requests). On the line: releases and structural changes. Height grows with the square
 * root of activity so that quiet periods remain visible beside busy ones.
 */
export function Landscape({ months, gaps, milestones, archived, focusLabel, selection, compare, activeMilestone, onSelect, onMilestone }: LandscapeProps) {
  const wrap = useRef<HTMLDivElement>(null);
  const svg = useRef<SVGSVGElement>(null);
  const [width, setWidth] = useState(900);
  const [view, setView] = useState<MonthRange>([0, Math.max(1, months.length)]);
  const [hover, setHover] = useState<number | null>(null);
  const [drag, setDrag] = useState<{ from: number; to: number; mode: "primary" | "compare" } | null>(null);

  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const observer = new ResizeObserver(([entry]) => setWidth(Math.max(320, entry.contentRect.width)));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const n = months.length;
  const [v0, v1] = view;
  const x = (i: number) => ((i - v0) / (v1 - v0)) * width;
  const monthAt = (px: number) => Math.max(0, Math.min(n - 1, Math.floor(v0 + (px / width) * (v1 - v0))));
  const indexOf = useMemo(() => new Map(months.map((m, i) => [m.key, i])), [months]);
  const scale = useMemo(() => {
    const max = Math.max(1, ...months.map((m) => Math.max(m.commits, m.discussions)));
    return (value: number) => (Math.sqrt(value) / Math.sqrt(max)) * (BASE - 46);
  }, [months]);

  // wheel zoom around the cursor (non-passive so the page does not scroll)
  useEffect(() => {
    const el = svg.current;
    if (!el) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const rect = el.getBoundingClientRect();
      const f = (event.clientX - rect.left) / rect.width;
      setView(([a, b]) => {
        const span = b - a;
        const next = Math.max(Math.min(6, n), Math.min(n, span * Math.exp(event.deltaY * 0.0015)));
        const centre = a + f * span;
        let start = centre - f * next;
        start = Math.max(0, Math.min(n - next, start));
        return [start, start + next];
      });
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [n]);

  const pointsAbove = months.map((m, i) => [x(i + 0.5), BASE - scale(m.commits)] as [number, number]);
  const pointsBelow = months.map((m, i) => [x(i + 0.5), BASE + scale(m.discussions) * 0.72] as [number, number]);

  const years = useMemo(() => months.map((m, i) => ({ i, m })).filter(({ m }) => m.key.endsWith("-01")), [months]);
  const yearStep = Math.max(1, Math.ceil(years.length / Math.max(1, width / 70)) * Math.max(1, Math.round((v1 - v0) / n)));

  const local = (event: React.PointerEvent) => event.clientX - svg.current!.getBoundingClientRect().left;
  const onDown = (event: React.PointerEvent) => {
    svg.current!.setPointerCapture(event.pointerId);
    const i = monthAt(local(event));
    setDrag({ from: i, to: i, mode: event.shiftKey ? "compare" : "primary" });
  };
  const onMove = (event: React.PointerEvent) => {
    const i = monthAt(local(event));
    setHover(i);
    if (drag) setDrag({ ...drag, to: i });
  };
  const onUp = () => {
    if (!drag) return;
    const a = Math.min(drag.from, drag.to);
    const b = Math.max(drag.from, drag.to);
    setDrag(null);
    if (a === b) {
      // a click: a milestone under the cursor, or clear the selection
      const near = milestones.find((m) => m.date && Math.abs((indexOf.get(m.date.slice(0, 7)) ?? -99) - a) <= Math.max(0, Math.round((v1 - v0) / 120)));
      if (near) onMilestone(near.id);
      else onSelect(null, drag.mode);
      return;
    }
    onSelect([a, b], drag.mode);
  };

  const band = (range: MonthRange | null, color: string, label: string) =>
    range ? (
      <g>
        <rect x={x(range[0])} y={16} width={Math.max(2, x(range[1] + 1) - x(range[0]))} height={H - 40} fill={color} opacity={0.08} />
        <line x1={x(range[0])} x2={x(range[0])} y1={16} y2={H - 24} stroke={color} strokeWidth={1} opacity={0.6} />
        <line x1={x(range[1] + 1)} x2={x(range[1] + 1)} y1={16} y2={H - 24} stroke={color} strokeWidth={1} opacity={0.6} />
        <text x={x(range[0]) + 6} y={30} className="code" fill={color} fontSize={10}>
          {label}
        </text>
      </g>
    ) : null;

  const hovered = hover !== null ? months[hover] : null;
  const shownMilestones = milestones
    .filter((m) => m.date && indexOf.has(m.date.slice(0, 7)))
    .map((m) => ({ m, i: indexOf.get(m.date!.slice(0, 7))! }))
    .filter(({ i }) => i >= v0 - 1 && i <= v1);
  // stagger milestone labels so neighbours do not overprint each other
  const placed: Array<{ m: Milestone; i: number; mx: number; tier: number; showLabel: boolean }> = [];
  {
    const tierEnds = [-Infinity, -Infinity, -Infinity];
    for (const { m, i } of shownMilestones) {
      const mx = x(i + 0.5);
      const text = Math.min(34, m.title.length);
      const labelEnd = mx + 12 + text * 5.9;
      let tier = tierEnds.findIndex((endX) => endX < mx);
      const showLabel = tier >= 0 || m.id === activeMilestone;
      if (tier < 0) tier = 0;
      if (showLabel) tierEnds[tier] = labelEnd;
      placed.push({ m, i, mx, tier, showLabel });
    }
  }

  return (
    <div ref={wrap} className="relative select-none overflow-hidden">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <div className="meta flex flex-wrap gap-x-5 gap-y-1 text-fog">
          <span className="text-cyan">▲ commits</span>
          <span className="text-parchment">▼ discussion</span>
          <span className="text-amber">◆ releases and structural changes</span>
          <span className="hatch inline-block h-2.5 w-6 align-middle" /> <span>no commits recorded</span>
        </div>
        <div className="meta flex items-center gap-4 text-fog">
          {focusLabel && <span className="text-teal">showing {focusLabel}</span>}
          <span>drag to select · shift-drag to compare · scroll to zoom</span>
          {(v0 > 0 || v1 < n) && (
            <button type="button" onClick={() => setView([0, n])} className="text-teal hover:text-cyan">
              whole life
            </button>
          )}
          {selection && (v0 !== selection[0] || v1 !== selection[1] + 1) && (
            <button type="button" onClick={() => setView([selection[0], Math.min(n, selection[1] + 1)])} className="text-teal hover:text-cyan">
              zoom to selection
            </button>
          )}
        </div>
      </div>
      <svg
        ref={svg}
        width={width}
        height={H}
        className="block cursor-crosshair touch-none overflow-hidden"
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerLeave={() => setHover(null)}
        role="img"
        aria-label="Activity over the repository's life: commits above the line, discussion below, releases and structural changes on it."
      >
        <defs>
          <linearGradient id="land-above" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#74e2f4" stopOpacity="0.55" />
            <stop offset="100%" stopColor="#34d6c2" stopOpacity="0.04" />
          </linearGradient>
          <linearGradient id="land-below" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#ede7d9" stopOpacity="0.05" />
            <stop offset="100%" stopColor="#ede7d9" stopOpacity="0.28" />
          </linearGradient>
          <pattern id="hatch" width="7" height="7" patternUnits="userSpaceOnUse" patternTransform="rotate(-45)">
            <line x1="0" y1="0" x2="0" y2="7" stroke="rgba(141,151,163,0.28)" strokeWidth="1" />
          </pattern>
        </defs>

        {years.map(({ i, m }, k) =>
          k % yearStep === 0 && x(i) >= -20 && x(i) <= width + 20 ? (
            <g key={m.key}>
              <line x1={x(i)} x2={x(i)} y1={14} y2={H - 26} stroke="rgba(237,231,217,0.05)" />
              <text x={x(i) + 4} y={H - 10} fill="rgba(141,151,163,0.7)" fontSize={10} className="code">
                {m.key.slice(0, 4)}
              </text>
            </g>
          ) : null,
        )}

        {gaps.map((gap) => {
          const a = indexOf.get(gap.start.slice(0, 7));
          const b = indexOf.get(gap.end.slice(0, 7));
          if (a === undefined || b === undefined) return null;
          const gx = x(a + 1);
          const gw = x(b) - gx;
          if (gw <= 2) return null;
          return (
            <g key={gap.start}>
              <rect x={gx} y={40} width={gw} height={BASE + 70 - 40} fill="url(#hatch)" />
              {gw > 90 && (
                <text x={gx + gw / 2} y={56} textAnchor="middle" fontSize={10} fill="rgba(141,151,163,0.9)" className="code">
                  {gap.days} days · no commits recorded
                </text>
              )}
            </g>
          );
        })}

        <path d={ridge(pointsAbove, BASE)} fill="url(#land-above)" stroke="rgba(116,226,244,0.85)" strokeWidth={1.2} />
        <path d={ridge(pointsBelow, BASE)} fill="url(#land-below)" stroke="rgba(237,231,217,0.45)" strokeWidth={1} />
        <line x1={0} x2={width} y1={BASE} y2={BASE} stroke="rgba(237,231,217,0.28)" />

        {months.map((m, i) =>
          m.changes > 0 && x(i + 0.5) > -5 && x(i + 0.5) < width + 5 ? (
            <rect
              key={m.key}
              x={x(i + 0.5) - (m.releases ? 3.5 : 2.5)}
              y={BASE - (m.releases ? 3.5 : 2.5)}
              width={m.releases ? 7 : 5}
              height={m.releases ? 7 : 5}
              transform={`rotate(45 ${x(i + 0.5)} ${BASE})`}
              fill={m.releases ? "#f0b45c" : "rgba(240,180,92,0.55)"}
            />
          ) : null,
        )}

        {placed.map(({ m, mx, tier, showLabel }) => {
          const active = m.id === activeMilestone;
          const top = 70 + tier * 18;
          return (
            <g key={m.id} className="cursor-pointer" onPointerDown={(e) => e.stopPropagation()} onClick={() => onMilestone(m.id)}>
              <line x1={mx} x2={mx} y1={top + 4} y2={BASE} stroke={active ? "#f0b45c" : "rgba(240,180,92,0.35)"} strokeDasharray={active ? undefined : "2 3"} />
              <path d={`M${mx} ${top - 6} L${mx + 2.4} ${top - 1.6} L${mx + 6} ${top} L${mx + 2.4} ${top + 1.6} L${mx} ${top + 6} L${mx - 2.4} ${top + 1.6} L${mx - 6} ${top} L${mx - 2.4} ${top - 1.6}Z`} fill="#f0b45c" opacity={active ? 1 : 0.8} />
              {showLabel && (
                <text x={mx + 9} y={top + 4} fontSize={11.5} fill={active ? "#ede7d9" : "rgba(203,197,182,0.85)"} style={{ fontFamily: "var(--font-editorial)" }}>
                  {m.title.length > 34 ? `${m.title.slice(0, 33)}…` : m.title}
                </text>
              )}
            </g>
          );
        })}

        {n > 0 && (
          <g>
            <line x1={x(n)} x2={x(n)} y1={60} y2={BASE + 30} stroke="rgba(237,231,217,0.4)" />
            <text x={x(n) - 6} y={BASE + 44} textAnchor="end" fontSize={10} fill="rgba(237,231,217,0.7)" className="code">
              last recorded activity{archived ? " · archived on GitHub (date not recorded)" : ""}
            </text>
          </g>
        )}

        {band(selection, "#34d6c2", "A")}
        {band(compare, "#ab9de3", "B")}
        {drag && band([Math.min(drag.from, drag.to), Math.max(drag.from, drag.to)], drag.mode === "compare" ? "#ab9de3" : "#34d6c2", "")}

        {hovered && hover !== null && (
          <line x1={x(hover + 0.5)} x2={x(hover + 0.5)} y1={14} y2={H - 26} stroke="rgba(116,226,244,0.45)" />
        )}
      </svg>
      {hovered && hover !== null && (
        <div
          className="instrument pointer-events-none absolute top-14 z-10 w-48 px-3 py-2.5"
          style={{ left: Math.min(width - 200, Math.max(0, x(hover + 0.5) + 12)) }}
        >
          <p className="statement text-[1.05rem] text-ivory">{monthLabel(hovered.key)}</p>
          <dl className="code mt-1.5 grid grid-cols-[1fr_auto] gap-x-3 text-[11px] text-parchment">
            <dt className="text-cyan">commits</dt>
            <dd>{hovered.commits}</dd>
            <dt>discussion</dt>
            <dd>{hovered.discussions}</dd>
            <dt className="text-amber">changes</dt>
            <dd>{hovered.changes}</dd>
            <dt className="text-fog">authors</dt>
            <dd>{hovered.authors}</dd>
          </dl>
        </div>
      )}
    </div>
  );
}
