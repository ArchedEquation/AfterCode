"use client";

import { useEffect, useRef, type ReactNode } from "react";

/** A toolbar button with a tooltip naming what it does and its shortcut. */
export function ToolButton({
  label,
  shortcut,
  active = false,
  disabled = false,
  side = "top",
  onClick,
  children,
}: {
  label: string;
  shortcut?: string;
  active?: boolean;
  disabled?: boolean;
  side?: "top" | "left";
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={shortcut ? `${label} (${shortcut})` : label}
      aria-pressed={active}
      className={`group relative grid h-9 w-9 shrink-0 place-items-center transition hover:text-cyan disabled:pointer-events-none disabled:opacity-30 ${active ? "text-teal" : "text-mist"}`}
    >
      <svg viewBox="0 0 20 20" className="h-[17px] w-[17px]" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        {children}
      </svg>
      {active && <span className="absolute inset-x-2 bottom-0.5 h-px bg-teal/70" aria-hidden />}
      <span
        role="tooltip"
        className={`pointer-events-none absolute z-50 hidden whitespace-nowrap border border-line bg-abyss px-2.5 py-1.5 text-[12px] text-parchment shadow-lg group-hover:block group-focus-visible:block ${
          side === "top" ? "bottom-full left-1/2 mb-2 -translate-x-1/2" : "right-full top-1/2 mr-2 -translate-y-1/2"
        }`}
      >
        {label}
        {shortcut && <kbd className="code ml-2 text-cyan">{shortcut}</kbd>}
      </span>
    </button>
  );
}

export function ToolGroup({ label, children, className = "" }: { label: string; children: ReactNode; className?: string }) {
  return (
    <div role="group" aria-label={label} className={`flex items-center ${className}`}>
      {children}
    </div>
  );
}

export function Divider({ vertical = false }: { vertical?: boolean }) {
  return <span className={vertical ? "my-0.5 h-px w-5 bg-line" : "mx-1 h-5 w-px shrink-0 bg-line"} aria-hidden />;
}

export function Chip({ children, onClear, color }: { children: ReactNode; onClear: () => void; color: string }) {
  return (
    <span className="instrument meta inline-flex items-center gap-2 px-2.5 py-1.5" style={{ color }}>
      {children}
      <button type="button" onClick={onClear} className="text-fog hover:text-ivory" aria-label="Clear">
        ✕
      </button>
    </span>
  );
}

export function PopoverSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section>
      <p className="meta mb-2.5 text-mist">{title}</p>
      <div className="space-y-1">{children}</div>
    </section>
  );
}

export function Toggle({ on, onClick, children }: { on: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onClick}
      className={`flex w-full items-center gap-2.5 py-1 text-left text-[13px] transition ${on ? "text-parchment" : "text-fog line-through decoration-fog/60"}`}
    >
      <span className={`h-3 w-3 shrink-0 border ${on ? "border-teal bg-teal/70" : "border-linehi"}`} />
      {children}
    </button>
  );
}

export interface MenuItem {
  label: string;
  hint?: string;
  tone?: "default" | "teal" | "amber" | "muted";
  disabled?: boolean;
  onSelect: () => void;
}

/** A context menu at a screen point inside the map; closes on outside click, Escape or scroll. */
export function ContextMenu({ x, y, title, items, onClose, bounds }: { x: number; y: number; title?: string; items: Array<MenuItem | "divider">; onClose: () => void; bounds: { width: number; height: number } }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onDown = (event: PointerEvent) => {
      if (ref.current && !ref.current.contains(event.target as Node)) onClose();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("pointerdown", onDown, true);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("keydown", onKey);
    };
  }, [onClose]);
  useEffect(() => {
    ref.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
  }, []);
  const width = 248;
  const estimated = items.length * 34 + (title ? 40 : 8);
  const left = Math.max(8, Math.min(x, bounds.width - width - 8));
  const top = Math.max(8, Math.min(y, bounds.height - estimated - 8));
  return (
    <div ref={ref} role="menu" aria-label={title ?? "Actions"} className="instrument absolute z-50 py-1.5 shadow-2xl" style={{ left, top, width, background: "var(--color-abyss)" }} onContextMenu={(e) => e.preventDefault()}>
      {title && <p className="meta truncate px-3.5 pb-2 pt-1.5 text-fog">{title}</p>}
      {items.map((item, i) =>
        item === "divider" ? (
          <div key={`d${i}`} className="my-1 h-px bg-line" />
        ) : (
          <button
            key={item.label}
            type="button"
            role="menuitem"
            disabled={item.disabled}
            onClick={() => {
              item.onSelect();
              onClose();
            }}
            className={`flex w-full items-center gap-3 px-3.5 py-2 text-left text-[13px] transition hover:bg-slate focus:bg-slate focus:outline-none disabled:opacity-35 ${
              item.tone === "teal" ? "text-teal" : item.tone === "amber" ? "text-amber" : item.tone === "muted" ? "text-mist" : "text-parchment"
            }`}
          >
            <span className="flex-1">{item.label}</span>
            {item.hint && <kbd className="code text-fog">{item.hint}</kbd>}
          </button>
        ),
      )}
    </div>
  );
}

/* Icons (20x20, stroked) shared by the toolbars. */
export const Icons = {
  zoomIn: <path d="M5 10h10M10 5v10" />,
  zoomOut: <path d="M5 10h10" />,
  fit: <path d="M3 7V3h4M13 3h4v4M17 13v4h-4M7 17H3v-4M7.5 10h5M10 7.5v5" />,
  reset: (
    <>
      <circle cx="10" cy="10" r="6.5" />
      <circle cx="10" cy="10" r="1.5" />
    </>
  ),
  fullscreen: <path d="M3 8V3h5M17 8V3h-5M3 12v5h5M17 12v5h-5" />,
  exitFullscreen: <path d="M8 3v5H3M12 3v5h5M8 17v-5H3M12 17v-5h5" />,
  move: <path d="M10 2.5v15M2.5 10h15M10 2.5 8 4.5M10 2.5l2 2M10 17.5l-2-2M10 17.5l2-2M2.5 10l2-2M2.5 10l2 2M17.5 10l-2-2M17.5 10l-2 2" />,
  pan: <path d="M6.5 10V5.5a1.25 1.25 0 0 1 2.5 0V9m0-4.5V4a1.25 1.25 0 0 1 2.5 0v5m0-3.5a1.25 1.25 0 0 1 2.5 0V11m0-3a1.25 1.25 0 0 1 2.5 0v4.5a5 5 0 0 1-5 5h-1.2a5 5 0 0 1-3.9-1.9L4 13.2a1.3 1.3 0 0 1 2-1.6l.5.6" />,
  pause: <path d="M7 5v10M13 5v10" />,
  play: <path d="M7 5v10l8-5Z" />,
  pin: <path d="M12.5 3.5 16.5 7.5M13.5 4.5l-4 4-3.5.5L12 15l.5-3.5 4-4M8 12l-4.5 4.5" />,
  labels: <path d="M4 15 8 5l4 10M5.5 11.5h5M13.5 15V9.5M13.5 12a2 2 0 1 0 4 0 2 2 0 0 0-4 0" />,
  threads: (
    <>
      <circle cx="4.5" cy="15" r="1.6" />
      <circle cx="15.5" cy="5" r="1.6" />
      <path d="M5.8 13.8C9 11 11 9 14.2 6.2" />
    </>
  ),
  clusters: (
    <>
      <circle cx="7" cy="8" r="4" />
      <circle cx="13.5" cy="12.5" r="4" />
    </>
  ),
  rings: (
    <>
      <ellipse cx="10" cy="10" rx="7.5" ry="6" />
      <ellipse cx="10" cy="10" rx="4" ry="3.2" />
    </>
  ),
  bundle: <path d="M3 4c5 0 6 6 7 6s2-6 7-6M3 16c5 0 6-6 7-6s2 6 7 6" />,
  ambient: <path d="M10 3v2M10 15v2M3 10h2M15 10h2M5 5l1.4 1.4M13.6 13.6 15 15M5 15l1.4-1.4M13.6 6.4 15 5M10 7.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5Z" />,
  filters: <path d="M3 4h14M6 10h8M8.5 16h3" />,
  key: (
    <>
      <circle cx="10" cy="10" r="7" />
      <path d="M10 9v5M10 6.2v.1" />
    </>
  ),
  keyboard: (
    <>
      <rect x="3" y="6" width="14" height="9" rx="1" />
      <path d="M6 9h1M9 9h1M12 9h1M6.5 12h7" />
    </>
  ),
  map: <path d="M3 5.5 7.5 4l5 1.5L17 4v10.5L12.5 16l-5-1.5L3 16Z M7.5 4v10.5M12.5 5.5V16" />,
};
