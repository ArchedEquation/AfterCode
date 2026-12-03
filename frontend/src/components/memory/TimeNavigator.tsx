"use client";

import { useRef } from "react";

const MONTH_YEAR = new Intl.DateTimeFormat("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });
const SHORT = new Intl.DateTimeFormat("en-GB", { month: "short", year: "numeric", timeZone: "UTC" });

interface TimeNavigatorProps {
  t0: number;
  t1: number;
  /** count of records first appearing in each equal slice of [t0, t1] */
  bins: number[];
  start: number;
  end: number;
  playing: boolean;
  /** milestones on the track, from the investigation's findings */
  milestones: Array<{ time: number; label: string }>;
  pauseAtMilestones: boolean;
  /** the milestone the replay is pausing on */
  caption: { label: string; time: number } | null;
  onRange: (start: number, end: number) => void;
  onTogglePlay: () => void;
  onTogglePause: () => void;
  onClose: () => void;
}

/**
 * Replays the record. Records appear when their own timestamp is reached; a link appears only
 * once both of its records exist, so nothing is shown before the evidence supports it.
 */
export function TimeNavigator({ t0, t1, bins, start, end, playing, milestones, pauseAtMilestones, caption, onRange, onTogglePlay, onTogglePause, onClose }: TimeNavigatorProps) {
  const track = useRef<HTMLDivElement>(null);
  const dragging = useRef<"start" | "end" | null>(null);
  const max = Math.max(1, ...bins);
  const span = t1 - t0 || 1;
  const fStart = (start - t0) / span;
  const fEnd = (end - t0) / span;
  const firstYear = new Date(t0).getUTCFullYear();
  const lastYear = new Date(t1).getUTCFullYear();
  const allYears = Array.from({ length: lastYear - firstYear + 1 }, (_, i) => firstYear + i);
  const stride = Math.ceil(allYears.length / 16);
  const years = allYears.filter((year, i) => i % stride === 0 || year === lastYear);
  const yearStart = (year: number) => Math.max(t0, Date.UTC(year, 0, 1));
  const yearEnd = (year: number) => Math.min(t1, Date.UTC(year + stride, 0, 1) - 1);
  const activeYear = years.find((year) => Math.abs(start - yearStart(year)) < 86_400_000 * 2 && Math.abs(end - yearEnd(year)) < 86_400_000 * 2);

  const timeAt = (clientX: number) => {
    const rect = track.current!.getBoundingClientRect();
    const f = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    return t0 + f * span;
  };
  const onDown = (event: React.PointerEvent) => {
    const time = timeAt(event.clientX);
    dragging.current = Math.abs(time - start) < Math.abs(time - end) && time < end ? "start" : "end";
    (event.target as Element).setPointerCapture(event.pointerId);
    move(time);
  };
  const move = (time: number) => {
    if (dragging.current === "start") onRange(Math.min(time, end - span * 0.005), end);
    else if (dragging.current === "end") onRange(start, Math.max(time, start + span * 0.005));
  };
  const onKey = (event: React.KeyboardEvent, which: "start" | "end") => {
    const step = span / (event.shiftKey ? 12 : 60);
    const delta = event.key === "ArrowRight" || event.key === "ArrowUp" ? step : event.key === "ArrowLeft" || event.key === "ArrowDown" ? -step : 0;
    if (!delta) return;
    event.preventDefault();
    if (which === "start") onRange(Math.max(t0, Math.min(start + delta, end - span * 0.005)), end);
    else onRange(start, Math.min(t1, Math.max(end + delta, start + span * 0.005)));
  };

  return (
    <div className="instrument w-[min(48rem,calc(100vw-2rem))] bg-abyss/95 px-5 pb-4 pt-3.5">
      {caption && (
        <p className="mb-3 flex items-center gap-2.5 border-l-2 border-amber pl-3 text-[13.5px] text-ivory" aria-live="polite">
          <span className="meta text-amber">milestone</span>
          <span className="min-w-0 flex-1 truncate">{caption.label}</span>
          <span className="code shrink-0 text-fog">{SHORT.format(caption.time)}</span>
        </p>
      )}
      <div className="flex items-end gap-4">
        <button
          type="button"
          onClick={onTogglePlay}
          aria-label={playing ? "Pause the replay" : "Replay the history"}
          className="grid h-10 w-10 shrink-0 place-items-center border border-amber/60 text-amber transition hover:bg-amber/10"
        >
          {playing ? (
            <svg viewBox="0 0 12 12" className="h-3 w-3" fill="currentColor"><rect x="2" y="1.5" width="2.6" height="9" /><rect x="7.4" y="1.5" width="2.6" height="9" /></svg>
          ) : (
            <svg viewBox="0 0 12 12" className="h-3 w-3" fill="currentColor"><path d="M3 1.5v9l7-4.5Z" /></svg>
          )}
        </button>
        <div className="min-w-0 flex-1">
          <p className="meta text-fog">The record as it stood in</p>
          <p className="statement text-[1.55rem] leading-none text-ivory" aria-live="polite">{MONTH_YEAR.format(end)}</p>
        </div>
        <div className="hidden text-right sm:block">
          <button type="button" aria-pressed={pauseAtMilestones} onClick={onTogglePause} className={`meta flex items-center gap-2 ${pauseAtMilestones ? "text-amber" : "text-fog"} hover:text-ivory`}>
            <span className={`h-2.5 w-2.5 border ${pauseAtMilestones ? "border-amber bg-amber/70" : "border-linehi"}`} />
            pause at milestones
          </button>
          <p className="meta mt-1.5 text-fog">
            window <span className="text-parchment">{SHORT.format(start)} — {SHORT.format(end)}</span>
          </p>
        </div>
        <button type="button" onClick={onClose} className="meta self-start text-fog hover:text-cyan" aria-label="Leave time exploration">
          close
        </button>
      </div>
      <div
        ref={track}
        className="relative mt-3 h-14 cursor-pointer touch-none select-none"
        onPointerDown={onDown}
        onPointerMove={(event) => dragging.current && move(timeAt(event.clientX))}
        onPointerUp={() => (dragging.current = null)}
      >
        <div className="absolute inset-x-0 bottom-4 flex h-9 items-end gap-px">
          {bins.map((count, i) => {
            const f = (i + 0.5) / bins.length;
            const inside = f >= fStart && f <= fEnd;
            return <span key={i} className={`flex-1 ${inside ? "bg-amber/55" : "bg-linehi/50"}`} style={{ height: `${Math.max(count ? 8 : 2, (count / max) * 100)}%` }} />;
          })}
        </div>
        {milestones.map((m) => (
          <span key={`${m.time}-${m.label}`} title={`${m.label} · ${SHORT.format(m.time)}`} className="absolute bottom-[13px] h-1.5 w-1.5 -translate-x-1/2 rotate-45 bg-amber/80" style={{ left: `${((m.time - t0) / span) * 100}%` }} />
        ))}
        <div className="absolute inset-x-0 bottom-3.5 h-px bg-linehi" />
        <div className="absolute bottom-3.5 h-px bg-amber" style={{ left: `${fStart * 100}%`, width: `${(fEnd - fStart) * 100}%` }} />
        <button
          type="button"
          role="slider"
          aria-label="Window start"
          aria-valuemin={t0}
          aria-valuemax={t1}
          aria-valuenow={start}
          aria-valuetext={SHORT.format(start)}
          onKeyDown={(event) => onKey(event, "start")}
          className="absolute bottom-0 h-12 w-3 -translate-x-1/2 focus-visible:outline-amber"
          style={{ left: `${fStart * 100}%` }}
        >
          <span className="absolute bottom-0 left-1/2 h-12 w-px -translate-x-1/2 bg-amber/60" />
        </button>
        <button
          type="button"
          role="slider"
          aria-label="Window end"
          aria-valuemin={t0}
          aria-valuemax={t1}
          aria-valuenow={end}
          aria-valuetext={SHORT.format(end)}
          onKeyDown={(event) => onKey(event, "end")}
          className="absolute bottom-0 h-14 w-4 -translate-x-1/2"
          style={{ left: `${fEnd * 100}%` }}
        >
          <span className="absolute bottom-0 left-1/2 h-14 w-[2px] -translate-x-1/2 bg-amber shadow-[0_0_10px_var(--color-amber)]" />
          <span className="absolute -top-1 left-1/2 h-2 w-2 -translate-x-1/2 rotate-45 bg-amber" />
        </button>
      </div>
      <div className="quiet-scroll mt-2 flex gap-1 overflow-x-auto pb-0.5" role="group" aria-label="Choose a year">
        <button
          type="button"
          onClick={() => onRange(t0, t1)}
          className={`code shrink-0 border px-2 py-0.5 transition ${start <= t0 && end >= t1 ? "border-amber/70 text-amber" : "border-line text-fog hover:text-cyan"}`}
        >
          all
        </button>
        {years.map((year) => (
          <button
            key={year}
            type="button"
            onClick={() => onRange(yearStart(year), yearEnd(year))}
            aria-pressed={activeYear === year}
            className={`code shrink-0 border px-2 py-0.5 transition ${activeYear === year ? "border-amber/70 text-amber" : "border-line text-fog hover:text-cyan"}`}
          >
            {stride > 1 ? `${year}–${String(Math.min(lastYear, year + stride - 1)).slice(2)}` : year}
          </button>
        ))}
      </div>
    </div>
  );
}
