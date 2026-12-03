"use client";

import { AnimatePresence, motion } from "motion/react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type FormEvent, type ReactNode } from "react";

import { CitationChip, CitedText } from "@/components/CitedText";
import { useEvidence } from "@/components/evidence";
import { BranchCanvas, type CanvasApi } from "@/components/whatif/BranchCanvas";
import { ApiError, apiPost, useApi } from "@/lib/api";
import { formatDate } from "@/lib/format";
import { useNarrator } from "@/lib/narration";
import { graphHref, useRepository } from "@/lib/repository";
import type { Anchor, ChatResponse, Comparison, Confidence, Evidence, Ghost, Scenario, WhatIf } from "@/lib/types";
import { layout as buildLayout, lineage, type LNode } from "@/lib/whatif/layout";

const TYPE_ORDER = ["complete_feature", "change_decision", "continue", "modernize", "prevent_decline", "custom"];
const HORIZONS = [6, 12, 18, 24];

const CONFIDENCE_TONE: Record<Confidence, string> = { high: "text-teal", moderate: "text-cyan", low: "text-violet" };

function sourcesOf(evidence: Evidence[]): Record<string, Evidence> {
  return Object.fromEntries(evidence.map((e) => [e.key, e]));
}

interface Draft {
  scenario_type: string;
  anchor_id: string | null;
  question: string;
  horizon_months: number;
  assumptions: string[];
  parent_id: string | null;
  parent_title?: string;
}

const EMPTY: Draft = { scenario_type: "complete_feature", anchor_id: null, question: "", horizon_months: 12, assumptions: [], parent_id: null };

export default function WhatIfView() {
  const repo = useRepository();
  const params = useSearchParams();
  const overview = useApi<WhatIf>(`/repositories/${repo.id}/whatif`);
  const ghost = useApi<Ghost>(`/repositories/${repo.id}/ghost`);
  const name = ghost.data?.persona?.ghost_name ?? repo.name;

  const [selectedNode, setSelectedNode] = useState<LNode | null>(null);
  const [selectedScenario, setSelectedScenario] = useState<string | null>(params.get("scenario"));
  const [compare, setCompare] = useState<string[]>([]);
  const [offsets, setOffsets] = useState<Record<string, number>>({});
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  // ambient motion starts paused for visitors who ask for reduced motion
  const [paused, setPaused] = useState(() => typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  const [composerOpen, setComposerOpen] = useState(true);
  const [draft, setDraft] = useState<Draft>(EMPTY);
  const [simulating, setSimulating] = useState(false);
  const [simError, setSimError] = useState<string | null>(null);
  const [comparison, setComparison] = useState<{ loading: boolean; data: Comparison | null; error: string | null } | null>(null);
  const api = useRef<CanvasApi | null>(null);
  const viewport = useViewport();
  const initialAnchor = useRef(params.get("anchor"));

  const data = overview.data;
  const anchors = useMemo(() => data?.anchors ?? [], [data]);
  const scenarios = useMemo(() => data?.scenarios ?? [], [data]);
  const map = useMemo(
    () => buildLayout(anchors, scenarios, data?.suggestions ?? [], data?.history ?? { created: null, last_commit: null }, { offsets, collapsed }),
    [anchors, scenarios, data, offsets, collapsed],
  );
  const lit = useMemo(() => {
    if (compare.length === 2) return new Set(compare);
    return lineage(scenarios, selectedScenario);
  }, [compare, scenarios, selectedScenario]);

  // arriving from the Decision Chamber, Lost Ambitions or Living Memory with a starting point
  useEffect(() => {
    const anchorId = initialAnchor.current;
    if (!anchorId || !anchors.length) return;
    initialAnchor.current = null;
    const anchor = anchors.find((a) => a.id === anchorId);
    if (!anchor) return;
    const suggestion = data?.suggestions.find((s) => s.anchor_id === anchorId);
    setDraft({ ...EMPTY, scenario_type: anchor.scenario_type, anchor_id: anchor.id, question: suggestion?.question ?? questionFor(anchor) });
    setSelectedNode(map.nodes.find((n) => n.id === `anchor:${anchor.id}`) ?? null);
    setComposerOpen(true);
  }, [anchors, data, map.nodes]);

  const onSelect = useCallback((node: LNode | null) => {
    setSelectedNode(node);
    if (!node) {
      setSelectedScenario(null);
      return;
    }
    if (node.scenarioId) setSelectedScenario(node.scenarioId);
    else setSelectedScenario(null);
    if (node.kind === "potential" && node.suggestion) {
      setDraft({ ...EMPTY, scenario_type: node.suggestion.scenario_type, anchor_id: node.suggestion.anchor_id, question: node.suggestion.question });
      setComposerOpen(true);
    }
  }, []);

  const onDragScenario = useCallback((id: string, offset: number) => setOffsets((o) => ({ ...o, [id]: offset })), []);

  const simulate = async (event?: FormEvent) => {
    event?.preventDefault();
    if (!draft.question.trim() || simulating) return;
    setSimulating(true);
    setSimError(null);
    try {
      const created = await apiPost<Scenario>(`/repositories/${repo.id}/whatif/scenarios`, {
        question: draft.question.trim(), scenario_type: draft.scenario_type, anchor_id: draft.parent_id ? null : draft.anchor_id,
        horizon_months: draft.horizon_months, assumptions: draft.assumptions, parent_id: draft.parent_id,
      });
      overview.reload();
      setSelectedScenario(created.id);
      setCompare([]);
      setDraft((d) => ({ ...d, question: "", parent_id: null, parent_title: undefined }));
      setTimeout(() => api.current?.focus([created.id]), 900);
    } catch (err) {
      setSimError(err instanceof ApiError ? err.message : "The simulation failed.");
    } finally {
      setSimulating(false);
    }
  };

  const runCompare = async (ids: string[]) => {
    setComparison({ loading: true, data: null, error: null });
    try {
      const result = await apiPost<Comparison>(`/repositories/${repo.id}/whatif/compare`, { first_id: ids[0], second_id: ids[1] });
      setComparison({ loading: false, data: result, error: null });
    } catch (err) {
      setComparison({ loading: false, data: null, error: err instanceof ApiError ? err.message : "The comparison failed." });
    }
  };

  const toggleCompare = (id: string) => {
    setComparison(null);
    setCompare((c) => (c.includes(id) ? c.filter((x) => x !== id) : [...c, id].slice(-2)));
  };

  if (overview.loading) {
    return (
      <div role="status" className="absolute inset-0 grid place-items-center">
        <div className="text-center">
          <div className="mx-auto h-px w-64 overflow-hidden bg-line">
            <div className="h-px w-1/3 animate-sweep bg-cyan" />
          </div>
          <p className="meta mt-4 text-mist">tracing the branches of {repo.name}</p>
        </div>
      </div>
    );
  }
  if (overview.error || !data) {
    return (
      <div className="absolute inset-0 grid place-items-center px-6">
        <div className="max-w-md">
          <p className="meta text-amber">The What If Engine could not open</p>
          <p className="mt-3 text-[15px] leading-relaxed text-parchment">{overview.error?.message ?? "No data."}</p>
          <button type="button" onClick={overview.reload} className="meta mt-5 border border-teal/60 px-4 py-2 text-teal hover:bg-teal/10">
            try again
          </button>
        </div>
      </div>
    );
  }

  const selectedAnchor = selectedNode?.kind === "anchor" ? anchors.find((a) => a.id === selectedNode.anchorId) ?? null : null;

  return (
    <div className="absolute inset-0 overflow-hidden">
      <BranchCanvas
        layout={map}
        active={lit}
        second={compare.length === 2 ? compare[1] : null}
        selectedNode={selectedNode?.id ?? null}
        paused={paused}
        onSelect={onSelect}
        onDragScenario={onDragScenario}
        onTogglePause={() => setPaused((p) => !p)}
        apiRef={api}
        offsets={offsets}
        inset={viewport.wide
          ? { left: composerOpen ? 512 : 140, right: selectedScenario || selectedAnchor || comparison ? 470 : 40, top: 120, bottom: 96 }
          : { left: 16, right: 16, top: 250, bottom: composerOpen ? Math.round(viewport.height * 0.5) : 150 }}
      />

      {/* title and legend */}
      <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.3, duration: 0.8 }} className="pointer-events-none absolute left-4 top-[84px] max-w-md sm:left-6 lg:left-[112px]">
        <p className="meta text-cyan">What If Engine</p>
        <h1 className="display mt-2 text-[clamp(1.9rem,3vw,2.8rem)] text-ivory">The futures {name} never reached</h1>
        <p className="mt-2 text-[13.5px] leading-relaxed text-mist">
          The bright line is what really happened. Every branch leaves it at a real decision point and is <span className="text-violet">hypothetical</span>: a reasoned alternative, never history.
        </p>
        <ul className="mt-3 flex flex-wrap gap-x-4 gap-y-1.5 text-[11.5px] text-mist">
          <Legend swatch={<span className="h-[2px] w-5 bg-ivory shadow-[0_0_8px_rgba(240,180,92,0.8)]" />}>real history</Legend>
          <Legend swatch={<span className="h-2 w-2 rotate-45 bg-amber" />}>decision point</Legend>
          <Legend swatch={<span className="h-2 w-2 rotate-45 bg-violet" />}>unfinished ambition</Legend>
          <Legend swatch={<span className="h-[2px] w-5 bg-cyan shadow-[0_0_8px_rgba(116,226,244,0.8)]" />}>simulated future</Legend>
          <Legend swatch={<span className="h-0 w-5 border-t border-dashed border-violet" />}>suggested, not simulated</Legend>
        </ul>
      </motion.div>

      {/* composer and saved futures */}
      <aside className="absolute bottom-[136px] left-4 top-auto w-[min(23rem,calc(100%-2rem))] sm:left-6 lg:bottom-6 lg:left-[112px] lg:top-[300px]" aria-label="Imagine a future">
        <div className="instrument flex max-h-[calc(100vh-330px)] min-h-0 flex-col">
          <button type="button" onClick={() => setComposerOpen((o) => !o)} aria-expanded={composerOpen} className="flex items-center justify-between px-4 py-3 text-left">
            <span className="meta text-ivory">Imagine a future</span>
            <span className="meta text-fog">{composerOpen ? "hide" : "open"}</span>
          </button>
          {composerOpen && (
            <div className="quiet-scroll min-h-0 overflow-y-auto border-t border-line px-4 pb-4">
              <Composer
                data={data}
                draft={draft}
                setDraft={setDraft}
                simulating={simulating}
                error={simError}
                onSubmit={simulate}
                llm={data.llm}
              />
              <SavedFutures
                data={data}
                selected={selectedScenario}
                compare={compare}
                onSelect={(id) => {
                  setSelectedScenario(id);
                  setSelectedNode(map.nodes.find((n) => n.scenarioId === id) ?? null);
                  // after the details panel opens, so the branch is centred in the space left beside it
                  requestAnimationFrame(() => requestAnimationFrame(() => api.current?.focus([id])));
                }}
                onToggleCompare={toggleCompare}
                onCompare={() => {
                  if (compare.length === 2) {
                    void runCompare(compare);
                    api.current?.focus(compare);
                  }
                }}
              />
            </div>
          )}
        </div>
      </aside>

      {/* details */}
      <AnimatePresence>
        {(selectedScenario || selectedAnchor) && !comparison && (
          <motion.aside
            key={selectedScenario ?? selectedAnchor?.id}
            initial={{ opacity: 0, x: 24 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: 24 }}
            transition={{ duration: 0.35 }}
            className="absolute bottom-24 right-4 top-[84px] w-[min(27rem,calc(100%-2rem))] lg:bottom-6 lg:right-6"
          >
            <div className="instrument quiet-scroll h-full overflow-y-auto">
              {selectedScenario ? (
                <ScenarioDetail
                  repoId={repo.id}
                  scenarioId={selectedScenario}
                  stageIndex={selectedNode?.scenarioId === selectedScenario ? selectedNode.stageIndex ?? null : null}
                  name={name}
                  collapsed={collapsed.has(selectedScenario)}
                  onCollapse={() => setCollapsed((c) => { const n = new Set(c); if (n.has(selectedScenario)) n.delete(selectedScenario); else n.add(selectedScenario); return n; })}
                  onFocus={() => api.current?.focus([selectedScenario])}
                  onBranch={(question, title) => {
                    setDraft({ ...EMPTY, scenario_type: "custom", question, parent_id: selectedScenario, parent_title: title });
                    setComposerOpen(true);
                  }}
                  onCompareWith={() => toggleCompare(selectedScenario)}
                  inCompare={compare.includes(selectedScenario)}
                  onClose={() => onSelect(null)}
                />
              ) : selectedAnchor ? (
                <AnchorDetail
                  repoId={repo.id}
                  anchor={selectedAnchor}
                  suggestions={data.suggestions.filter((s) => s.anchor_id === selectedAnchor.id).map((s) => s.question)}
                  onImagine={(question) => {
                    setDraft({ ...EMPTY, scenario_type: selectedAnchor.scenario_type, anchor_id: selectedAnchor.id, question });
                    setComposerOpen(true);
                  }}
                  onClose={() => onSelect(null)}
                />
              ) : null}
            </div>
          </motion.aside>
        )}
      </AnimatePresence>

      {/* comparison */}
      <AnimatePresence>
        {comparison && compare.length === 2 && (
          <motion.section
            initial={{ opacity: 0, y: 24 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 24 }}
            className="absolute bottom-24 right-4 top-[84px] w-[min(38rem,calc(100%-2rem))] lg:bottom-6 lg:right-6"
            aria-label="Two futures compared"
          >
            <div className="instrument quiet-scroll h-full overflow-y-auto p-5">
              <ComparisonView
                comparison={comparison}
                first={scenarios.find((s) => s.id === compare[0])?.title ?? "first"}
                second={scenarios.find((s) => s.id === compare[1])?.title ?? "second"}
                name={name}
                onRetry={() => void runCompare(compare)}
                onClose={() => setComparison(null)}
              />
            </div>
          </motion.section>
        )}
      </AnimatePresence>

      {/* controls */}
      <div className="absolute bottom-20 left-1/2 flex -translate-x-1/2 items-center gap-1 lg:bottom-6">
        <div className="instrument flex items-center gap-1 px-2 py-1.5">
          <Control label="Zoom out (−)" onClick={() => api.current?.zoom(0.8)}>−</Control>
          <Control label="Zoom in (+)" onClick={() => api.current?.zoom(1.25)}>+</Control>
          <Control label="Reset the view (0)" onClick={() => { setOffsets({}); setCollapsed(new Set()); onSelect(null); setCompare([]); setComparison(null); api.current?.reset(); }}>reset</Control>
          {selectedScenario && <Control label="Focus on the selected future" onClick={() => api.current?.focus([selectedScenario])}>focus</Control>}
          <Control label={paused ? "Resume the ambient motion (space)" : "Pause the ambient motion (space)"} onClick={() => setPaused((p) => !p)}>{paused ? "resume" : "pause"}</Control>
        </div>
      </div>
    </div>
  );
}

const subscribeResize = (onChange: () => void) => {
  window.addEventListener("resize", onChange);
  return () => window.removeEventListener("resize", onChange);
};

/** The window's size, for fitting the timeline into the space the panels leave. */
function useViewport() {
  const width = useSyncExternalStore(subscribeResize, () => window.innerWidth, () => 1440);
  const height = useSyncExternalStore(subscribeResize, () => window.innerHeight, () => 900);
  return { width, height, wide: width >= 1024 };
}

function questionFor(anchor: Anchor): string {
  if (anchor.kind === "ambition") return `What if “${anchor.title}” had shipped?`;
  if (anchor.kind === "decision" && anchor.alternatives[0]) return `What if it had chosen “${anchor.alternatives[0].name}” instead?`;
  if (anchor.kind === "inactivity") return `What could have kept the project going through “${anchor.title}”?`;
  if (anchor.kind === "last_activity") return "What if development had continued for another year?";
  return `What if “${anchor.title}” had gone differently?`;
}

function Legend({ swatch, children }: { swatch: ReactNode; children: ReactNode }) {
  return (
    <li className="inline-flex items-center gap-2">
      {swatch}
      {children}
    </li>
  );
}

function Control({ label, onClick, children }: { label: string; onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" onClick={onClick} title={label} aria-label={label} className="meta grid h-8 min-w-8 place-items-center px-2.5 text-mist transition hover:bg-slate hover:text-ivory">
      {children}
    </button>
  );
}

/* ---------------------------------------------------------------- composer */

function Composer({ data, draft, setDraft, simulating, error, onSubmit, llm }: {
  data: WhatIf; draft: Draft; setDraft: (fn: (d: Draft) => Draft) => void; simulating: boolean; error: string | null; onSubmit: (e?: FormEvent) => void; llm: boolean;
}) {
  const [assumption, setAssumption] = useState("");
  const forType = data.anchors.filter((a) => draft.scenario_type === "custom" || a.scenario_type === draft.scenario_type);
  const anchor = data.anchors.find((a) => a.id === draft.anchor_id) ?? null;
  const suggestions = data.suggestions.filter((s) => draft.scenario_type === "custom" || s.scenario_type === draft.scenario_type);
  const set = (patch: Partial<Draft>) => setDraft((d) => ({ ...d, ...patch }));
  return (
    <form onSubmit={onSubmit} className="space-y-4 pt-3">
      {draft.parent_id ? (
        <div className="border border-violet/40 px-3 py-2 text-[12.5px] text-violet">
          <span className="meta">branching from</span> <span className="text-parchment">{draft.parent_title}</span>
          <button type="button" onClick={() => set({ parent_id: null, parent_title: undefined })} className="meta ml-2 text-fog hover:text-ivory">cancel</button>
        </div>
      ) : (
        <>
          <fieldset>
            <legend className="meta text-fog">Kind of future</legend>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {TYPE_ORDER.filter((t) => data.types[t]).map((t) => (
                <button key={t} type="button" onClick={() => set({ scenario_type: t, anchor_id: t === draft.scenario_type ? draft.anchor_id : null })}
                  aria-pressed={draft.scenario_type === t}
                  className={`border px-2.5 py-1 text-[12px] transition ${draft.scenario_type === t ? "border-cyan/70 text-ivory" : "border-line text-mist hover:border-linehi hover:text-ivory"}`}>
                  {data.types[t]}
                </button>
              ))}
            </div>
          </fieldset>
          <label className="block">
            <span className="meta text-fog">Starting point in the real history</span>
            <select value={draft.anchor_id ?? ""} onChange={(e) => set({ anchor_id: e.target.value || null })}
              className="mt-2 w-full border border-line bg-abyss px-2.5 py-2 text-[13px] text-ivory focus:border-cyan focus:outline-none">
              <option value="">{draft.scenario_type === "custom" ? "none: start from my question" : "choose one…"}</option>
              {forType.map((a) => (
                <option key={a.id} value={a.id}>{a.date ? `${a.date.slice(0, 4)} · ` : ""}{a.title.length > 70 ? `${a.title.slice(0, 69)}…` : a.title}</option>
              ))}
            </select>
            {anchor && <span className="mt-1.5 block text-[12px] leading-relaxed text-mist">{anchor.summary}</span>}
          </label>
        </>
      )}
      <label className="block">
        <span className="meta text-fog">What if…</span>
        <textarea value={draft.question} onChange={(e) => set({ question: e.target.value })} rows={2} maxLength={500}
          placeholder="Ask your own question, or choose a suggestion below"
          className="statement mt-2 w-full resize-none border-b border-linehi bg-transparent py-1.5 text-[1.08rem] text-ivory placeholder:text-fog focus:border-cyan focus:outline-none" />
      </label>
      <div className="flex flex-wrap items-center gap-2">
        <span className="meta text-fog">horizon</span>
        {HORIZONS.map((h) => (
          <button key={h} type="button" onClick={() => set({ horizon_months: h })} aria-pressed={draft.horizon_months === h}
            className={`code px-2 py-0.5 ${draft.horizon_months === h ? "bg-cyan/15 text-cyan" : "text-mist hover:text-ivory"}`}>{h} mo</button>
        ))}
      </div>
      <div>
        <span className="meta text-fog">Assumptions</span>
        <div className="mt-2 flex flex-wrap gap-1.5">
          {draft.assumptions.map((a) => (
            <span key={a} className="inline-flex items-center gap-1.5 border border-line px-2 py-0.5 text-[12px] text-parchment">
              {a}
              <button type="button" aria-label={`Remove assumption ${a}`} onClick={() => set({ assumptions: draft.assumptions.filter((x) => x !== a) })} className="text-fog hover:text-rust">×</button>
            </span>
          ))}
        </div>
        {draft.assumptions.length < 6 && (
          <div className="mt-1.5 flex gap-2">
            <input value={assumption} onChange={(e) => setAssumption(e.target.value)} maxLength={240} placeholder="e.g. the original maintainer stays"
              onKeyDown={(e) => { if (e.key === "Enter" && assumption.trim()) { e.preventDefault(); set({ assumptions: [...draft.assumptions, assumption.trim()] }); setAssumption(""); } }}
              className="min-w-0 flex-1 border-b border-line bg-transparent py-1 text-[12.5px] text-ivory placeholder:text-fog focus:border-cyan focus:outline-none" />
            <button type="button" disabled={!assumption.trim()} onClick={() => { set({ assumptions: [...draft.assumptions, assumption.trim()] }); setAssumption(""); }} className="meta text-cyan disabled:opacity-30">add</button>
          </div>
        )}
      </div>
      {error && <p role="alert" className="text-[12.5px] leading-relaxed text-rust">{error}</p>}
      {!llm && <p className="text-[12.5px] leading-relaxed text-amber">No language model is configured. The engine will not invent a future without one.</p>}
      <button type="submit" disabled={simulating || !draft.question.trim() || !llm}
        className="relative w-full overflow-hidden border border-cyan/70 px-4 py-2.5 text-cyan transition hover:bg-cyan/10 disabled:opacity-35">
        {simulating && <span className="absolute inset-y-0 left-0 w-1/3 animate-sweep bg-cyan/15" />}
        <span className="meta relative">{simulating ? "reasoning through the alternative…" : draft.parent_id ? "branch this future" : "simulate this future"}</span>
      </button>
      {!draft.parent_id && suggestions.length > 0 && (
        <div>
          <p className="meta text-fog">Suggested by this repository&apos;s own history</p>
          <ul className="mt-2 space-y-1">
            {suggestions.slice(0, 5).map((s) => (
              <li key={s.question}>
                <button type="button" onClick={() => set({ question: s.question, anchor_id: s.anchor_id, scenario_type: s.scenario_type })}
                  className="w-full text-left text-[12.5px] leading-snug text-parchment transition hover:text-cyan">
                  {s.question}
                  {s.context && <span className="block text-[11.5px] text-fog">{s.context}</span>}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </form>
  );
}

function SavedFutures({ data, selected, compare, onSelect, onToggleCompare, onCompare }: {
  data: WhatIf; selected: string | null; compare: string[]; onSelect: (id: string) => void; onToggleCompare: (id: string) => void; onCompare: () => void;
}) {
  if (!data.scenarios.length) return <p className="mt-5 border-t border-line pt-4 text-[12.5px] leading-relaxed text-fog">No futures simulated yet. Each one you create is kept, and can be reopened, branched and compared.</p>;
  return (
    <div className="mt-5 border-t border-line pt-4">
      <p className="meta text-fog">Futures you have explored · {data.scenarios.length}</p>
      <ul className="mt-2 space-y-1">
        {data.scenarios.map((s) => (
          <li key={s.id} className="flex items-start gap-2">
            <input type="checkbox" checked={compare.includes(s.id)} onChange={() => onToggleCompare(s.id)} aria-label={`Compare “${s.title}”`} className="mt-1 accent-[var(--color-cyan)]" />
            <button type="button" onClick={() => onSelect(s.id)} className={`flex-1 text-left text-[12.5px] leading-snug transition ${selected === s.id ? "text-cyan" : "text-parchment hover:text-ivory"}`}>
              {s.parent_id && <span className="text-fog">↳ </span>}
              {s.title}
              <span className={`meta ml-2 ${CONFIDENCE_TONE[s.confidence]}`}>{s.confidence}</span>
            </button>
          </li>
        ))}
      </ul>
      <button type="button" disabled={compare.length !== 2} onClick={onCompare} className="meta mt-3 border border-line px-3 py-1.5 text-mist transition enabled:hover:border-cyan enabled:hover:text-cyan disabled:opacity-35">
        {compare.length === 2 ? "compare the two" : `choose ${2 - compare.length} more to compare`}
      </button>
    </div>
  );
}

/* ---------------------------------------------------------------- details */

function Section({ title, children, tone = "text-fog" }: { title: string; children: ReactNode; tone?: string }) {
  return (
    <section className="border-t border-line px-5 py-4">
      <p className={`meta ${tone}`}>{title}</p>
      <div className="mt-2">{children}</div>
    </section>
  );
}

function Keys({ keys, sources, title }: { keys: string[]; sources: Record<string, Evidence>; title: string }) {
  const { open } = useEvidence();
  const found = keys.map((k) => sources[k]).filter(Boolean);
  if (!found.length) return null;
  return (
    <span className="mt-1 flex flex-wrap gap-1.5">
      {found.slice(0, 4).map((e) => (
        <CitationChip key={e.key} item={e} onActivate={() => open({ title, subtitle: "the record behind it", evidence: found })} />
      ))}
    </span>
  );
}

function AnchorDetail({ repoId, anchor, suggestions, onImagine, onClose }: { repoId: string; anchor: Anchor; suggestions: string[]; onImagine: (q: string) => void; onClose: () => void }) {
  const { open } = useEvidence();
  return (
    <div>
      <header className="flex items-start justify-between gap-3 px-5 pt-5">
        <div>
          <p className="meta text-amber">Real starting point · {anchor.kind.replace(/_/g, " ")}</p>
          <h2 className="statement mt-2 text-[1.35rem] text-ivory">{anchor.title}</h2>
          <p className="code mt-1 text-fog">{anchor.date ? formatDate(anchor.date) : "undated"}</p>
        </div>
        <button type="button" onClick={onClose} aria-label="Close" className="text-fog hover:text-ivory">×</button>
      </header>
      <p className="px-5 pt-3 text-[13.5px] leading-relaxed text-parchment">{anchor.summary}</p>
      {anchor.evidence.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 px-5 pt-3">
          {anchor.evidence.slice(0, 4).map((e) => (
            <CitationChip key={e.key} item={e} onActivate={() => open({ title: anchor.title, subtitle: "the records behind this starting point", evidence: anchor.evidence })} />
          ))}
        </div>
      )}
      {anchor.alternatives.length > 0 && (
        <Section title="Roads not taken">
          <ul className="space-y-1.5">
            {anchor.alternatives.map((a) => (
              <li key={a.name}>
                <button type="button" onClick={() => onImagine(`What if it had chosen “${a.name}” instead?`)} className="text-left text-[13px] text-parchment hover:text-cyan">
                  {a.name} <span className="meta text-fog">{a.status}</span>
                </button>
              </li>
            ))}
          </ul>
        </Section>
      )}
      <Section title="Imagine from here">
        <ul className="space-y-1.5">
          {[...suggestions, questionFor(anchor)].filter((q, i, all) => all.indexOf(q) === i).map((q) => (
            <li key={q}>
              <button type="button" onClick={() => onImagine(q)} className="text-left text-[13px] leading-snug text-cyan hover:text-ivory">{q}</button>
            </li>
          ))}
        </ul>
      </Section>
      <div className="flex flex-wrap gap-x-5 gap-y-2 border-t border-line px-5 py-4">
        {anchor.graph && <Link href={graphHref(repoId, anchor.graph)} className="meta text-mist hover:text-cyan">see it in the Living Memory →</Link>}
        <Link href={`/ghost/${repoId}/seance?q=${encodeURIComponent(`Tell me about “${anchor.title}”.`)}`} className="meta text-mist hover:text-cyan">ask the ghost →</Link>
      </div>
    </div>
  );
}

function ScenarioDetail({ repoId, scenarioId, stageIndex, name, collapsed, onCollapse, onFocus, onBranch, onCompareWith, inCompare, onClose }: {
  repoId: string; scenarioId: string; stageIndex: number | null; name: string; collapsed: boolean; onCollapse: () => void; onFocus: () => void;
  onBranch: (question: string, title: string) => void; onCompareWith: () => void; inCompare: boolean; onClose: () => void;
}) {
  const scenario = useApi<Scenario>(`/repositories/${repoId}/whatif/scenarios/${scenarioId}`);
  const narrator = useNarrator();
  const stageRef = useRef<HTMLLIElement | null>(null);
  useEffect(() => {
    if (stageIndex !== null && stageIndex >= 0) stageRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [stageIndex, scenario.data]);

  if (scenario.loading) return <div className="space-y-3 p-5"><div className="skeleton h-5 w-2/3" /><div className="skeleton h-20" /><div className="skeleton h-32" /></div>;
  if (scenario.error || !scenario.data) {
    return (
      <div className="p-5">
        <p className="text-[13px] text-rust">{scenario.error?.message ?? "Not found."}</p>
        <button type="button" onClick={scenario.reload} className="meta mt-3 text-teal">try again</button>
      </div>
    );
  }
  const s = scenario.data;
  const r = s.result;
  const sources = sourcesOf(s.evidence);
  return (
    <div>
      <header className="px-5 pt-5">
        <div className="flex items-start justify-between gap-3">
          <p className="meta text-violet">Hypothetical future{s.parent_id ? " · a branch of a branch" : ""}</p>
          <button type="button" onClick={onClose} aria-label="Close" className="text-fog hover:text-ivory">×</button>
        </div>
        <h2 className="display mt-2 text-[1.8rem] leading-tight text-ivory">{r.title || s.title}</h2>
        <p className="mt-1 text-[12.5px] italic text-mist">“{s.question}”</p>
        {s.anchor?.title && (
          <p className="mt-2 text-[12.5px] text-parchment">
            <span className="meta text-amber">from the real history · </span>
            {s.anchor.title} {s.anchor.date ? <span className="code text-fog">({String(s.anchor.date).slice(0, 10)})</span> : null}
          </p>
        )}
        <p className="mt-3 flex flex-wrap items-baseline gap-x-2">
          <span className={`meta ${CONFIDENCE_TONE[r.confidence]}`}>confidence · {r.confidence}</span>
          <span className="text-[12px] text-mist">{r.confidence_reason}</span>
        </p>
        <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1.5">
          <button type="button" onClick={onFocus} className="meta text-mist hover:text-cyan">focus</button>
          <button type="button" onClick={onCollapse} className="meta text-mist hover:text-cyan">{collapsed ? "expand" : "collapse"}</button>
          <button type="button" onClick={onCompareWith} className={`meta ${inCompare ? "text-cyan" : "text-mist hover:text-cyan"}`}>{inCompare ? "in comparison" : "compare…"}</button>
        </div>
      </header>

      <div className="px-5 pt-4">
        <CitedText text={r.premise} sources={sources} className="text-[14px] leading-relaxed text-parchment" />
      </div>

      {r.historical_basis.length > 0 && (
        <Section title="What the records establish" tone="text-teal">
          <ul className="space-y-2.5">
            {r.historical_basis.map((b, i) => (
              <li key={i} className="text-[13px] leading-relaxed text-parchment">
                <span className={`meta mr-2 ${b.kind === "fact" ? "text-teal" : "text-amber"}`}>{b.kind === "fact" ? "fact" : "inference"}</span>
                <CitedText as="span" text={b.statement} sources={sources} />
                <Keys keys={b.evidence_ids} sources={sources} title={b.statement} />
              </li>
            ))}
          </ul>
        </Section>
      )}

      {(r.assumptions.length > 0 || s.assumptions.length > 0) && (
        <Section title="Assumptions this future makes" tone="text-violet">
          <ul className="list-disc space-y-1 pl-4 text-[13px] leading-relaxed text-parchment">
            {[...new Set([...s.assumptions, ...r.assumptions])].map((a) => <li key={a}>{a}</li>)}
          </ul>
        </Section>
      )}

      <Section title="How it could have unfolded (hypothetical)" tone="text-cyan">
        <ol className="space-y-4">
          {r.stages.map((stage, i) => (
            <li key={i} ref={i === stageIndex ? stageRef : undefined} className={`border-l pl-3 transition ${i === stageIndex ? "border-cyan bg-cyan/[0.05]" : "border-line"}`}>
              <p className="flex items-baseline justify-between gap-2">
                <span className="text-[14px] text-ivory">{stage.title}</span>
                <span className="code shrink-0 text-fog">{stage.horizon}</span>
              </p>
              <CitedText text={stage.summary} sources={sources} className="mt-1 text-[13px] leading-relaxed text-parchment" />
              {stage.changes.length > 0 && (
                <ul className="mt-1.5 list-disc space-y-0.5 pl-4 text-[12.5px] text-mist">{stage.changes.map((c) => <li key={c}>{c}</li>)}</ul>
              )}
              {stage.components.length > 0 && (
                <p className="mt-2 flex flex-wrap gap-1.5">
                  {stage.components.map((c) => (
                    <span key={c.name} title={c.status === "existing" ? "exists in the repository" : "would be new"} className={`code border px-1.5 py-0.5 ${c.status === "existing" ? "border-teal/40 text-teal" : "border-violet/40 text-violet"}`}>
                      {c.status === "existing" ? "◆" : "◇"} {c.name}
                    </span>
                  ))}
                </p>
              )}
              {stage.dependencies.length > 0 && <p className="code mt-1.5 text-fog">needs: {stage.dependencies.join(", ")}</p>}
              <p className="mt-1.5 flex flex-wrap items-center gap-2">
                <span className={`meta ${CONFIDENCE_TONE[stage.confidence]}`}>{stage.confidence}</span>
                <Keys keys={stage.grounded_in} sources={sources} title={stage.title} />
              </p>
            </li>
          ))}
        </ol>
      </Section>

      {(r.benefits.length > 0 || r.tradeoffs.length > 0 || r.risks.length > 0) && (
        <Section title="Benefits, trade-offs and risks">
          <dl className="space-y-3 text-[13px] leading-relaxed">
            {r.benefits.length > 0 && <div><dt className="meta text-teal">could gain</dt>{r.benefits.map((b) => <dd key={b.text} className="text-parchment">{b.text} <span className={`meta ${CONFIDENCE_TONE[b.confidence]}`}>{b.confidence}</span></dd>)}</div>}
            {r.tradeoffs.length > 0 && <div><dt className="meta text-amber">would trade</dt>{r.tradeoffs.map((t) => <dd key={t} className="text-parchment">{t}</dd>)}</div>}
            {r.risks.length > 0 && <div><dt className="meta text-rust">risks</dt>{r.risks.map((x) => <dd key={x.text} className="text-parchment">{x.text} <span className={`meta ${CONFIDENCE_TONE[x.confidence]}`}>{x.confidence}</span></dd>)}</div>}
          </dl>
        </Section>
      )}

      {r.evidence_gaps.length > 0 && (
        <Section title="What the records cannot tell">
          <ul className="list-disc space-y-1 pl-4 text-[12.5px] leading-relaxed text-mist">{r.evidence_gaps.map((g) => <li key={g}>{g}</li>)}</ul>
        </Section>
      )}

      <Section title={`${name}, imagining it`} tone="text-cyan">
        <CitedText text={r.narration} sources={sources} className="statement text-[1.05rem] italic leading-snug text-ivory" />
        {narrator.supported && (
          <button type="button" onClick={() => (narrator.speaking === s.id ? narrator.stop() : narrator.speak(s.id, r.narration))} className="meta mt-3 inline-flex items-center gap-2 text-cyan hover:text-ivory">
            <span className={`inline-block h-2 w-2 rounded-full ${narrator.speaking === s.id ? "animate-breathe bg-cyan" : "border border-cyan"}`} />
            {narrator.speaking === s.id ? "stop the narration" : "hear the ghost narrate"}
          </button>
        )}
        {r.ghost_view && <p className="mt-3 text-[13px] leading-relaxed text-parchment"><span className="meta text-fog">would it have suited me? · </span>{r.ghost_view}</p>}
        <AskGhost repoId={repoId} scenarioId={s.id} name={name} />
      </Section>

      {r.branch_points.length > 0 && (
        <Section title="Where this future could split again">
          <ul className="space-y-2">
            {r.branch_points.map((b) => (
              <li key={b.question}>
                <button type="button" onClick={() => onBranch(b.question, r.title || s.title)} className="text-left text-[13px] leading-snug text-parchment hover:text-cyan">
                  <span className="meta text-violet">{b.title} · </span>{b.question}
                </button>
              </li>
            ))}
          </ul>
        </Section>
      )}

      {r.validation_notes.length > 0 && (
        <Section title="Held to the record">
          <ul className="space-y-1 text-[12px] leading-relaxed text-fog">{r.validation_notes.map((n) => <li key={n}>{n}</li>)}</ul>
        </Section>
      )}
      <p className="px-5 pb-5 pt-2 text-[11.5px] text-fog">Simulated by {s.model ?? "a language model"} on {formatDate(s.created_at)}. Kept, so reopening it does not regenerate it.</p>
    </div>
  );
}

/** A short exchange with the ghost about the selected future, without leaving the page. */
function AskGhost({ repoId, scenarioId, name }: { repoId: string; scenarioId: string; name: string }) {
  const [question, setQuestion] = useState("");
  const [answer, setAnswer] = useState<ChatResponse | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ask = async (q: string) => {
    if (!q.trim() || pending) return;
    setPending(true);
    setError(null);
    try {
      const response = await apiPost<ChatResponse>(`/repositories/${repoId}/chat`, {
        message: q.trim(), conversation_id: answer?.conversation_id ?? null, context: { kind: "scenario", id: scenarioId },
      });
      setAnswer(response);
      setQuestion("");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "The ghost did not answer.");
    } finally {
      setPending(false);
    }
  };
  const prompts = ["Would you have liked this direction?", "Why did you choose the other path?", "What would you have built next?"];
  return (
    <div className="mt-4 border-t border-line pt-3">
      <p className="meta text-fog">ask {name} about this future</p>
      {!answer && (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {prompts.map((p) => (
            <button key={p} type="button" onClick={() => void ask(p)} disabled={pending} className="border border-line px-2 py-1 text-[12px] text-mist hover:border-cyan hover:text-ivory disabled:opacity-40">{p}</button>
          ))}
        </div>
      )}
      {answer && (
        <div className="mt-2">
          <CitedText text={answer.message.content} sources={sourcesOf(answer.message.evidence)} className="text-[13px] leading-relaxed text-parchment" />
          <Link href={`/ghost/${repoId}/seance?context=scenario:${scenarioId}`} className="meta mt-2 inline-block text-mist hover:text-cyan">continue in the séance →</Link>
        </div>
      )}
      <form onSubmit={(e) => { e.preventDefault(); void ask(question); }} className="mt-2 flex gap-2">
        <input value={question} onChange={(e) => setQuestion(e.target.value)} maxLength={500} placeholder="Your question…" className="min-w-0 flex-1 border-b border-line bg-transparent py-1 text-[13px] text-ivory placeholder:text-fog focus:border-cyan focus:outline-none" />
        <button type="submit" disabled={pending || !question.trim()} className="meta text-cyan disabled:opacity-30">{pending ? "…" : "ask"}</button>
      </form>
      {error && <p role="alert" className="mt-1 text-[12px] text-rust">{error}</p>}
    </div>
  );
}

function ComparisonView({ comparison, first, second, name, onRetry, onClose }: {
  comparison: { loading: boolean; data: Comparison | null; error: string | null }; first: string; second: string; name: string; onRetry: () => void; onClose: () => void;
}) {
  const lean: Record<string, string> = { first: "◀ leans first", second: "leans second ▶", even: "even", unclear: "unclear" };
  return (
    <div>
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="meta text-cyan">Two hypothetical futures, compared</p>
          <p className="mt-2 text-[13px] text-ivory"><span className="text-cyan">{first}</span> <span className="text-fog">vs</span> <span className="text-violet">{second}</span></p>
        </div>
        <button type="button" onClick={onClose} aria-label="Close the comparison" className="text-fog hover:text-ivory">×</button>
      </div>
      {comparison.loading && <div className="mt-6 space-y-3"><div className="skeleton h-4 w-3/4" /><div className="skeleton h-24" /><div className="skeleton h-24" /></div>}
      {comparison.error && (
        <div className="mt-5">
          <p role="alert" className="text-[13px] text-rust">{comparison.error}</p>
          <button type="button" onClick={onRetry} className="meta mt-3 border border-teal/60 px-3 py-1.5 text-teal">try again</button>
        </div>
      )}
      {comparison.data && (
        <>
          <p className="mt-4 text-[14px] leading-relaxed text-parchment">{comparison.data.result.summary}</p>
          <table className="mt-4 w-full text-left text-[12.5px]">
            <thead>
              <tr className="meta text-fog">
                <th className="py-2 pr-3 font-normal">dimension</th>
                <th className="py-2 pr-3 font-normal text-cyan">first</th>
                <th className="py-2 pr-3 font-normal text-violet">second</th>
              </tr>
            </thead>
            <tbody>
              {comparison.data.result.rows.map((row) => (
                <tr key={row.dimension} className="border-t border-line align-top">
                  <td className="py-2.5 pr-3 text-ivory">{row.dimension}<span className="meta mt-1 block text-fog">{lean[row.leans]}</span></td>
                  <td className="py-2.5 pr-3 leading-relaxed text-parchment">{row.first}</td>
                  <td className="py-2.5 pr-3 leading-relaxed text-parchment">{row.second}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {comparison.data.result.insufficient_evidence.length > 0 && (
            <div className="mt-4">
              <p className="meta text-fog">The records cannot settle</p>
              <ul className="mt-1 list-disc pl-4 text-[12.5px] text-mist">{comparison.data.result.insufficient_evidence.map((x) => <li key={x}>{x}</li>)}</ul>
            </div>
          )}
          {comparison.data.result.ghost_take && <p className="statement mt-4 text-[1.02rem] italic text-cyan">{name}: “{comparison.data.result.ghost_take}”</p>}
          <p className="mt-4 text-[11.5px] text-fog">Qualitative engineering assessments, not benchmarks. Kept, so it is not recomputed.</p>
        </>
      )}
    </div>
  );
}
