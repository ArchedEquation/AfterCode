"use client";

import { AnimatePresence, motion } from "motion/react";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { CitationChip, CitedText } from "@/components/CitedText";
import { EntityGlyph } from "@/components/EntityGlyph";
import { useEvidence } from "@/components/evidence";
import { Specter } from "@/components/Specter";
import { entityOfSource } from "@/lib/entities";
import { ApiError, apiPost, useApi } from "@/lib/api";
import { formatDate } from "@/lib/format";
import { useNarrator } from "@/lib/narration";
import { graphHref, useRepository } from "@/lib/repository";
import type { Evidence, Transmission, TransmissionChapter } from "@/lib/types";

const ENDING: Record<string, { word: string; tone: string }> = {
  archived: { word: "Archived on GitHub", tone: "text-amber" },
  retired: { word: "Retired by its own records", tone: "text-amber" },
  silent: { word: "Silent, not confirmed ended", tone: "text-violet" },
  recent: { word: "Recently active: possibly not an ending", tone: "text-teal" },
};

const QUESTIONS = [
  "What was the last unfinished feature?",
  "Which problems remained unresolved?",
  "Was there evidence of an upcoming release?",
  "What happened to the final pull request?",
  "What do we actually know about the project's final period?",
];

const RECOVERY = ["locating the last commit", "reading the final phase of work", "listing what was left open", "finding who was still there", "the ghost is composing its last transmission"];

function day(value: string | null | undefined): string {
  return value ? formatDate(value) : "unknown";
}

/** Tokens for a word-by-word reveal; a citation marker is one token, so it never breaks. */
function tokens(text: string): string[] {
  return text.split(/(\[[^\]]+\]|\s+)/).filter((t) => t !== "");
}

export default function TransmissionView() {
  const repo = useRepository();
  const transmission = useApi<Transmission>(`/repositories/${repo.id}/transmission`);
  const [entered, setEntered] = useState(false);
  const [rebuilding, setRebuilding] = useState(false);
  const [rebuildError, setRebuildError] = useState<string | null>(null);
  const [override, setOverride] = useState<Transmission | null>(null);
  const t = override ?? transmission.data;

  const rebuild = async () => {
    setRebuilding(true);
    setRebuildError(null);
    try {
      setOverride(await apiPost<Transmission>(`/repositories/${repo.id}/transmission/rebuild`));
    } catch (err) {
      setRebuildError(err instanceof ApiError ? err.message : "The records could not be read again.");
    } finally {
      setRebuilding(false);
    }
  };

  return (
    <div className="absolute inset-0 overflow-hidden bg-ink">
      <ArchiveAtmosphere fragments={t?.evidence.map((e) => e.title) ?? []} />
      <AnimatePresence mode="wait">
        {transmission.loading && !t ? (
          <Recovering key="recovering" name={repo.full_name} />
        ) : transmission.error && !t ? (
          <motion.div key="error" initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="absolute inset-0 grid place-items-center px-6">
            <div className="max-w-md">
              <p className="meta text-amber">The transmission could not be recovered</p>
              <p className="mt-3 text-[15px] leading-relaxed text-parchment">{transmission.error.message}</p>
              <button type="button" onClick={transmission.reload} className="meta mt-5 border border-teal/60 px-4 py-2 text-teal hover:bg-teal/10">try again</button>
            </div>
          </motion.div>
        ) : t && !t.data.available ? (
          <motion.div key="empty" initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="absolute inset-0 grid place-items-center px-6">
            <div className="max-w-md">
              <p className="meta text-violet">No final chapter to recover</p>
              <p className="mt-3 text-[15px] leading-relaxed text-parchment">{t.data.reason}</p>
            </div>
          </motion.div>
        ) : t && !entered ? (
          <TitleCard key="title" t={t} name={repo.full_name} onEnter={() => setEntered(true)} />
        ) : t ? (
          <Chapters key={`chapters-${t.version}`} t={t} repoId={repo.id} onRebuild={rebuild} rebuilding={rebuilding} rebuildError={rebuildError} />
        ) : null}
      </AnimatePresence>
    </div>
  );
}

/* ---------------------------------------------------------------- atmosphere */

/** Faint titles of the real final records drifting in the dark, and a slow scan across it all. */
function ArchiveAtmosphere({ fragments }: { fragments: string[] }) {
  const picks = useMemo(() => fragments.slice(0, 14), [fragments]);
  return (
    <div aria-hidden className="pointer-events-none absolute inset-0">
      <div className="strata absolute inset-0 opacity-60" />
      <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_50%_40%,rgba(52,214,194,0.07),transparent_60%)]" />
      {picks.map((text, i) => (
        <motion.p
          key={`${i}-${text}`}
          className="code absolute hidden max-w-[22rem] truncate text-[11px] text-cyan/[0.05] blur-[0.3px] lg:block"
          style={{ left: `${(i * 37) % 86 + 4}%`, top: `${(i * 23) % 80 + 8}%` }}
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: [0, 1, 1, 0], y: [8, -6] }}
          transition={{ duration: 16 + (i % 5) * 3, delay: i * 1.3, repeat: Infinity, ease: "linear" }}
        >
          {text}
        </motion.p>
      ))}
      <div className="absolute inset-x-0 h-[30vh] bg-gradient-to-b from-transparent via-cyan/[0.025] to-transparent motion-reduce:hidden" style={{ animation: "transmission-scan 11s linear infinite" }} />
      <style>{`@keyframes transmission-scan { from { transform: translateY(-30vh); } to { transform: translateY(130vh); } }`}</style>
    </div>
  );
}

function Recovering({ name }: { name: string }) {
  const [step, setStep] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setStep((s) => Math.min(RECOVERY.length - 1, s + 1)), 2600);
    return () => clearInterval(timer);
  }, []);
  return (
    <motion.div role="status" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="absolute inset-0 grid place-items-center px-6">
      <div className="w-full max-w-lg">
        <p className="meta text-cyan">recovering the last transmission</p>
        <p className="code mt-3 text-[13px] text-parchment">{name}</p>
        <div className="mt-6 h-px w-full overflow-hidden bg-line">
          <div className="h-px w-1/4 animate-sweep bg-cyan" />
        </div>
        <ol className="mt-5 space-y-1.5">
          {RECOVERY.slice(0, step + 1).map((line, i) => (
            <motion.li key={line} initial={{ opacity: 0, x: -6 }} animate={{ opacity: i === step ? 1 : 0.45, x: 0 }} className="code text-[12px] text-mist">
              {i === step ? "› " : "  "}
              {line}
              {i === step && <span className="animate-caret">_</span>}
            </motion.li>
          ))}
        </ol>
        <p className="mt-6 text-[12px] text-fog">The first visit reads the final records and asks the ghost to narrate them; afterwards it is kept.</p>
      </div>
    </motion.div>
  );
}

function TitleCard({ t, name, onEnter }: { t: Transmission; name: string; onEnter: () => void }) {
  const d = t.data;
  const ending = ENDING[d.ending.status] ?? ENDING.silent;
  const sources = Object.fromEntries(t.evidence.map((e) => [e.key, e]));
  const { open } = useEvidence();
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Enter" || e.key === "ArrowRight") onEnter();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onEnter]);
  const item = (i: number, children: ReactNode) => (
    <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.5 + i * 0.18, duration: 0.7 }}>{children}</motion.div>
  );
  return (
    <motion.section initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0, scale: 1.02 }} transition={{ duration: 0.8 }}
      className="absolute inset-0 overflow-y-auto px-6 pb-28 pt-[100px] lg:pl-[140px]">
      <div className="mx-auto max-w-5xl">
        {item(0, <p className="meta text-cyan">The Last Transmission · {name}</p>)}
        {item(1, <h1 className="display mt-4 text-[clamp(2.8rem,6vw,5.4rem)] text-ivory">{t.ghost_name ?? name}</h1>)}
        {item(2, (
          <p className="statement mt-3 max-w-2xl text-[1.3rem] italic text-parchment">
            Its final observed chapter, recovered from the records: {day(d.period.start)} to {day(d.period.end)}.
          </p>
        ))}
        {item(3, (
          <dl className="mt-10 grid gap-x-10 gap-y-6 border-t border-line pt-6 sm:grid-cols-2 lg:grid-cols-3">
            <Reading label="last commit" value={day(d.period.end)} />
            <Reading label="last observed activity" value={day(d.period.last_observed)} note={d.period.events_after ? `${d.period.events_after} events after the last commit` : "nothing after the last commit"} />
            {d.last_event && (
              <Reading label="last significant event" value={d.last_event.title}
                action={sources[d.last_event.key] ? () => open({ title: d.last_event!.title, subtitle: "the last significant event", evidence: [sources[d.last_event!.key]] }) : undefined} />
            )}
            <Reading label="final contributors" value={d.final_contributors.join(", ") || "none recorded"} />
            <Reading label="work left open" value={`${d.open_work.pull_requests} pull requests · ${d.open_work.issues} issues recovered`} note={d.open_work.github_open !== null ? `${d.open_work.github_open} open on GitHub` : undefined} />
            <Reading label="how the end can be stated" value={ending.word} tone={ending.tone} note={`${d.ending.confidence} confidence · ${d.ending.basis}`} />
          </dl>
        ))}
        {item(4, (
          <button type="button" onClick={onEnter} autoFocus className="group mt-12 inline-flex items-center gap-4 border border-cyan/60 px-6 py-3.5 text-cyan transition hover:bg-cyan/10">
            <span className="meta">enter the final chapter</span>
            <span className="h-px w-10 bg-current transition-all group-hover:w-16" />
          </button>
        ))}
      </div>
    </motion.section>
  );
}

function Reading({ label, value, note, tone = "text-ivory", action }: { label: string; value: string; note?: string; tone?: string; action?: () => void }) {
  return (
    <div>
      <dt className="meta text-fog">{label}</dt>
      <dd className={`statement mt-1.5 text-[1.15rem] leading-snug ${tone}`}>
        {action ? <button type="button" onClick={action} className="text-left underline decoration-line underline-offset-4 hover:decoration-cyan">{value}</button> : value}
      </dd>
      {note && <dd className="mt-1 text-[12px] leading-relaxed text-mist">{note}</dd>}
    </div>
  );
}

/* ---------------------------------------------------------------- the chapters */

interface Stop {
  key: string;
  title: string;
  chapter?: TransmissionChapter;
}

function Chapters({ t, repoId, onRebuild, rebuilding, rebuildError }: { t: Transmission; repoId: string; onRebuild: () => void; rebuilding: boolean; rebuildError: string | null }) {
  const d = t.data;
  const stops: Stop[] = useMemo(() => [
    ...d.chapters.map((c) => ({ key: c.key, title: c.title, chapter: c })),
    { key: "final", title: "The Final Transmission" },
  ], [d.chapters]);
  const readable = stops.filter((s) => !s.chapter || s.chapter.available);
  const [index, setIndex] = useState(0);
  const current = readable[Math.min(index, readable.length - 1)];
  const sources = useMemo(() => Object.fromEntries(t.evidence.map((e) => [e.key, e])), [t.evidence]);
  const narrator = useNarrator();
  const [autoplay, setAutoplay] = useState(true);
  const [revealed, setRevealed] = useState<Record<string, boolean>>({});

  const stopNarration = narrator.stop;
  const last = readable.length - 1;
  const go = useCallback((i: number) => {
    stopNarration();
    setIndex(Math.max(0, Math.min(last, i)));
  }, [stopNarration, last]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA")) return;
      if (e.key === "ArrowRight") go(index + 1);
      else if (e.key === "ArrowLeft") go(index - 1);
      else if (e.key === " ") {
        e.preventDefault();
        setAutoplay((a) => !a);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [go, index]);

  const narration = current.key === "final" ? d.final_transmission : current.chapter?.narration ?? "";
  const storytelling = narrator.speaking === current.key;

  return (
    <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="absolute inset-0 grid grid-rows-[1fr_auto] pt-[76px] lg:pl-[92px]">
      <div className="grid min-h-0 gap-6 px-4 sm:px-6 lg:grid-cols-[15rem_minmax(0,1fr)_14rem]">
        {/* the chapter rail */}
        <nav aria-label="Chapters" className="hidden min-h-0 flex-col lg:flex">
          <p className="meta text-cyan">The Last Transmission</p>
          <p className="code mt-1 text-[11px] text-fog">{day(d.period.start)} → {day(d.period.end)}</p>
          <ol className="mt-6 space-y-1">
            {stops.map((stop) => {
              const i = readable.indexOf(stop);
              const available = i >= 0;
              const isCurrent = stop === current;
              return (
                <li key={stop.key}>
                  <button type="button" disabled={!available} onClick={() => go(i)} aria-current={isCurrent ? "step" : undefined}
                    title={available ? undefined : stop.chapter?.reason}
                    className={`group flex w-full items-baseline gap-3 py-1.5 text-left transition ${isCurrent ? "text-ivory" : available ? "text-mist hover:text-ivory" : "cursor-not-allowed text-fog/60"}`}>
                    <span className={`code text-[11px] ${isCurrent ? "text-cyan" : ""}`}>{available ? String(i + 1).padStart(2, "0") : "··"}</span>
                    <span className="text-[13.5px] leading-snug">{stop.title}{!available && <span className="mt-0.5 block text-[11px] text-fog">{stop.chapter?.reason ?? "not reconstructable"}</span>}</span>
                  </button>
                </li>
              );
            })}
          </ol>
          <div className="mt-auto space-y-2 pb-2">
            <p className="text-[11.5px] leading-relaxed text-fog">
              {t.mode === "llm" ? `Narrated by ${t.model ?? "the language model"} from the chapters' records.` : "Told plainly from the records: no language model narrated it."}
              {d.narration_error ? ` (The model failed: ${d.narration_error})` : ""}
            </p>
            <button type="button" onClick={onRebuild} disabled={rebuilding} className="meta text-fog hover:text-cyan disabled:opacity-40">{rebuilding ? "reading the records again…" : "read the records again"}</button>
            {rebuildError && <p role="alert" className="text-[11.5px] text-rust">{rebuildError}</p>}
          </div>
        </nav>

        {/* the archival viewer */}
        <section className="quiet-scroll min-h-0 overflow-y-auto pb-8 pr-1" aria-live="polite">
          <AnimatePresence mode="wait">
            <motion.article key={current.key} initial={{ opacity: 0, y: 14, filter: "blur(4px)" }} animate={{ opacity: 1, y: 0, filter: "blur(0px)" }} exit={{ opacity: 0, y: -10, filter: "blur(3px)" }} transition={{ duration: 0.55 }}>
              <p className="meta text-fog">Chapter {Math.min(index, readable.length - 1) + 1} of {readable.length}</p>
              <h2 className="display mt-2 text-[clamp(2.2rem,4vw,3.6rem)] text-ivory">{current.title}</h2>
              {current.chapter?.subtitle && <p className="code mt-2 text-[12px] text-cyan">{current.chapter.subtitle}</p>}

              {narration && (
                <Narration
                  key={`${current.key}-${t.version}`}
                  text={narration}
                  sources={sources}
                  play={autoplay && !revealed[current.key]}
                  onDone={() => setRevealed((r) => ({ ...r, [current.key]: true }))}
                  large={current.key === "final"}
                />
              )}

              {current.chapter && current.chapter.facts.length > 0 && (
                <dl className="mt-8 grid gap-x-8 gap-y-4 border-t border-line pt-5 sm:grid-cols-2">
                  {current.chapter.facts.map((f) => (
                    <div key={f.label}>
                      <dt className="meta text-fog">{f.label}</dt>
                      <dd className="mt-1 text-[14.5px] text-ivory">{f.value}</dd>
                      {f.keys.filter((k) => sources[k]).length > 0 && (
                        <dd className="mt-1 flex flex-wrap gap-1.5">{f.keys.filter((k) => sources[k]).slice(0, 3).map((k) => <CitationChip key={k} item={sources[k]} />)}</dd>
                      )}
                    </div>
                  ))}
                </dl>
              )}

              {current.chapter && current.chapter.artifacts.length > 0 && (
                <Artifacts chapter={current.chapter} sources={sources} />
              )}

              {current.key === "unanswered" && current.chapter?.questions && (
                <ul className="mt-8 space-y-3">
                  {current.chapter.questions.map((q) => (
                    <li key={q} className="statement border-l-2 border-violet/50 pl-4 text-[1.2rem] italic text-parchment">{q}</li>
                  ))}
                </ul>
              )}

              {current.key === "final" && <Afterword repoId={repoId} t={t} />}
            </motion.article>
          </AnimatePresence>
        </section>

        {/* the narrator */}
        <aside className="hidden flex-col items-center lg:flex">
          <Specter size={150} presence={0.9} state={storytelling ? "storytelling" : narration && !revealed[current.key] && autoplay ? "speaking" : "idle"} />
          <p className="meta mt-2 text-center text-fog">{t.ghost_name ?? "the ghost"} narrates</p>
          {narrator.supported && narration && (
            <button type="button" onClick={() => (narrator.speaking === current.key ? narrator.stop() : narrator.speak(current.key, narration))} className="meta mt-4 inline-flex items-center gap-2 text-cyan hover:text-ivory">
              <span className={`inline-block h-2 w-2 rounded-full ${storytelling ? "animate-breathe bg-cyan" : "border border-cyan"}`} />
              {storytelling ? "stop" : "hear it"}
            </button>
          )}
          <button type="button" onClick={() => setAutoplay((a) => !a)} className="meta mt-3 text-fog hover:text-ivory">{autoplay ? "pause the reveal" : "reveal as it is read"}</button>
          <Link href={graphHref(repoId, d.last_event ? `key:${d.last_event.key}` : "")} className="meta mt-6 text-center text-mist hover:text-cyan">this period in the Living Memory →</Link>
        </aside>
      </div>

      {/* progression */}
      <footer className="no-print border-t border-line bg-ink/80 px-4 pb-20 pt-3 backdrop-blur sm:px-6 lg:pb-4">
        <div className="mx-auto flex max-w-5xl items-center gap-4">
          <button type="button" onClick={() => go(index - 1)} disabled={index === 0} aria-label="Previous chapter" className="meta text-mist hover:text-ivory disabled:opacity-30">← prev</button>
          <ol className="flex flex-1 gap-1.5" aria-label="Progress through the final chapter">
            {readable.map((stop, i) => (
              <li key={stop.key} className="flex-1">
                <button type="button" onClick={() => go(i)} aria-label={stop.title} title={stop.title} className="block w-full py-2">
                  <span className={`block h-[2px] transition ${i < index ? "bg-cyan/60" : i === index ? "bg-cyan shadow-[0_0_8px_var(--color-cyan)]" : "bg-line"}`} />
                </button>
              </li>
            ))}
          </ol>
          <button type="button" onClick={() => go(index + 1)} disabled={index >= readable.length - 1} aria-label="Next chapter" className="meta text-cyan hover:text-ivory disabled:opacity-30">next →</button>
        </div>
        <p className="meta mx-auto mt-1 max-w-5xl text-center text-[9.5px] text-fog">← → to move · space to pause the reveal · every fragment opens its record</p>
      </footer>
    </motion.div>
  );
}

/** The ghost's narration, revealed word by word (citations stay whole), or all at once. */
function Narration({ text, sources, play, onDone, large }: { text: string; sources: Record<string, Evidence>; play: boolean; onDone: () => void; large: boolean }) {
  const parts = useMemo(() => tokens(text), [text]);
  const reduced = typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const [count, setCount] = useState(play && !reduced ? 0 : parts.length);
  const done = useRef(false);
  useEffect(() => {
    if (!play || reduced) return;
    const timer = setInterval(() => setCount((c) => Math.min(parts.length, c + 1)), 38);
    return () => clearInterval(timer);
  }, [play, reduced, parts.length]);
  const shown = play && !reduced ? count : parts.length;
  useEffect(() => {
    if (shown >= parts.length && !done.current) {
      done.current = true;
      onDone();
    }
  }, [shown, parts.length, onDone]);
  return (
    <div className="relative mt-6">
      <span aria-hidden className="absolute -left-4 top-1 h-[calc(100%-0.5rem)] w-px bg-gradient-to-b from-cyan/70 via-cyan/20 to-transparent" />
      <CitedText text={parts.slice(0, shown).join("")} sources={sources}
        className={`statement ${large ? "text-[clamp(1.3rem,2vw,1.7rem)]" : "text-[1.22rem]"} leading-relaxed text-ivory`} />
      {shown < parts.length && <button type="button" onClick={() => setCount(parts.length)} className="meta mt-2 text-fog hover:text-ivory">show it all</button>}
    </div>
  );
}

/** The records of a chapter, laid out as recovered fragments; each opens its source. */
function Artifacts({ chapter, sources }: { chapter: TransmissionChapter; sources: Record<string, Evidence> }) {
  const { open } = useEvidence();
  const found = chapter.artifacts.filter((a) => sources[a.key]);
  const all = found.map((a) => sources[a.key]);
  return (
    <div className="mt-9">
      <p className="meta text-fog">Recovered fragments · {found.length}</p>
      <ul className="mt-3 grid gap-3 sm:grid-cols-2">
        {found.map((a, i) => {
          const e = sources[a.key];
          const glyph = entityOfSource(e.source_type);
          return (
            <motion.li key={a.key} initial={{ opacity: 0, y: 12, rotate: i % 2 ? 0.4 : -0.4 }} animate={{ opacity: 1, y: 0, rotate: 0 }} transition={{ delay: 0.25 + i * 0.09, duration: 0.5 }}>
              <button type="button" onClick={() => open({ title: chapter.title, subtitle: a.role, evidence: [e, ...all.filter((x) => x.key !== e.key)] })}
                className="record group block h-full w-full p-3.5 text-left transition hover:border-l-cyan">
                <span className="flex items-center gap-2">
                  <EntityGlyph shape={glyph.shape} color={glyph.color} size={14} />
                  <span className="meta text-amber">{a.role}</span>
                  <span className="code ml-auto text-[10.5px] text-fog">{e.occurred_at ? e.occurred_at.slice(0, 10) : "undated"}</span>
                </span>
                <span className="mt-2 block text-[13.5px] leading-snug text-ivory group-hover:text-cyan">{e.title}</span>
                {e.actor && <span className="mt-1 block text-[11.5px] text-mist">{e.actor}</span>}
                <span className="code mt-2 block text-[10.5px] text-fog">{e.key}</span>
              </button>
            </motion.li>
          );
        })}
      </ul>
    </div>
  );
}

function Afterword({ repoId, t }: { repoId: string; t: Transmission }) {
  const d = t.data;
  return (
    <div className="mt-10 border-t border-line pt-6">
      <p className="text-[13px] leading-relaxed text-mist">
        {d.ending.status === "archived" || d.ending.status === "retired"
          ? "The records state how this ended. They do not say why, and this page does not guess."
          : "We can reconstruct the final development activity, but the available records do not establish why development stopped, or whether it has."}
      </p>
      <p className="meta mt-7 text-cyan">Ask the ghost about its final chapter</p>
      <ul className="mt-3 grid gap-px border border-line bg-line sm:grid-cols-2">
        {QUESTIONS.map((q) => (
          <li key={q}>
            <Link href={`/ghost/${repoId}/seance?q=${encodeURIComponent(q)}&ask=1&context=transmission`} className="block h-full bg-abyss p-4 text-[14px] text-parchment transition hover:bg-graphite hover:text-ivory">
              {q}
            </Link>
          </li>
        ))}
        {QUESTIONS.length % 2 === 1 && <li aria-hidden className="hidden bg-abyss sm:block" />}
      </ul>
      <div className="mt-6 flex flex-wrap gap-x-6 gap-y-2">
        <Link href={`/ghost/${repoId}/whatif`} className="meta text-mist hover:text-cyan">imagine what came next, in the What If Engine →</Link>
        <Link href={`/ghost/${repoId}/archive`} className="meta text-mist hover:text-cyan">the whole history, in the Memory Archive →</Link>
      </div>
    </div>
  );
}
