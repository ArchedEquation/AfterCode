"use client";

import { AnimatePresence, motion } from "motion/react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useMemo, useState } from "react";

import { CitedText, sourcesOf } from "@/components/CitedText";
import { PageOpening } from "@/components/editorial";
import { EntityGlyph } from "@/components/EntityGlyph";
import { ClassMark, ConfidenceNote, SourceRow, basisText } from "@/components/evidence";
import { ShellMessage } from "@/components/shell/GhostShell";
import { useApi } from "@/lib/api";
import { COLORS } from "@/lib/entities";
import { formatDate, humanize } from "@/lib/format";
import { graphHref, useRepository } from "@/lib/repository";
import type { Decision, Decisions, Evidence } from "@/lib/types";

const NO_OUTCOME = "No record of the outcome was recovered.";
const NO_CONTEXT_PREFIX = "No discussion of this change was recovered";

export default function DecisionChamberView() {
  const repo = useRepository();
  const params = useSearchParams();
  const decisions = useApi<Decisions>(`/repositories/${repo.id}/decisions?limit=200`);
  const [query, setQuery] = useState("");
  const [classification, setClassification] = useState<"all" | "explicit" | "inferred">("all");
  const [type, setType] = useState<string | null>(null);
  const [chosen, setChosen] = useState<string | null>(params.get("select"));

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (decisions.data?.items ?? []).filter(
      (d) =>
        (classification === "all" || d.explicit_or_inferred === classification) &&
        (!type || d.decision_type === type) &&
        (!q || `${d.title} ${d.decision_summary} ${d.problem_context}`.toLowerCase().includes(q)),
    );
  }, [decisions.data, query, classification, type]);

  if (decisions.loading) return <ChamberSkeleton />;
  if (decisions.error || !decisions.data) return <ShellMessage title="The case files could not be opened" body={decisions.error?.message ?? "No decisions were returned."} />;
  const all = decisions.data.items;
  if (all.length === 0) {
    return <ShellMessage title="No decisions could be reconstructed" body="The recovered records hold no dependency changes, restructurings or design discussions to work from." />;
  }
  const active = all.find((d) => d.id === chosen) ?? filtered[0] ?? all[0];
  const explicitCount = all.filter((d) => d.explicit_or_inferred === "explicit").length;

  return (
    <div className="mx-auto max-w-[1400px]">
      <PageOpening eyebrow="Decision Chamber" title={<>Why the code <span className="italic text-parchment">looks the way it does</span></>}>
        {all.length} engineering decisions recovered. {explicitCount} have a discussion on file; the other {all.length - explicitCount} survive only as the change itself and are marked as inferred. An outcome is stated only where a later record shows it.
      </PageOpening>

      <div className="grid gap-10 lg:grid-cols-[22rem_minmax(0,1fr)] lg:gap-14">
        {/* ------------------------------------------------------------- index */}
        <aside className="lg:sticky lg:top-[92px] lg:max-h-[calc(100vh-110px)] lg:self-start lg:overflow-hidden">
          <div className="flex flex-col gap-3 lg:h-full">
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search the case files…"
              aria-label="Search decisions"
              className="border-b border-linehi bg-transparent py-2 text-[14px] text-ivory placeholder:text-fog focus:border-cyan focus:outline-none"
            />
            <div className="flex border border-line" role="group" aria-label="Classification">
              {(["all", "explicit", "inferred"] as const).map((value) => (
                <button key={value} type="button" aria-pressed={classification === value} onClick={() => setClassification(value)} className={`meta flex-1 py-2 transition ${classification === value ? "bg-slate text-ivory" : "text-fog hover:text-ivory"}`}>
                  {value === "all" ? "all" : value === "explicit" ? "documented" : "inferred"}
                </button>
              ))}
            </div>
            <div className="flex flex-wrap gap-x-3 gap-y-1">
              {Object.entries(decisions.data.by_type).map(([name, count]) => (
                <button key={name} type="button" aria-pressed={type === name} onClick={() => setType(type === name ? null : name)} className={`meta py-1 transition ${type === name ? "text-amber" : "text-fog hover:text-ivory"}`}>
                  {humanize(name)} · {count}
                </button>
              ))}
            </div>
            <ol className="quiet-scroll -mr-2 mt-2 overflow-y-auto pr-2 lg:flex-1">
              {filtered.map((d) => {
                const on = d.id === active.id;
                return (
                  <li key={d.id}>
                    <button
                      type="button"
                      onClick={() => setChosen(d.id)}
                      aria-current={on ? "true" : undefined}
                      className={`group grid w-full grid-cols-[1.25rem_minmax(0,1fr)] gap-3 border-l-2 py-3 pl-3 pr-1 text-left transition ${on ? "border-amber bg-amber/[0.06]" : "border-transparent hover:border-linehi"}`}
                    >
                      <EntityGlyph shape="hex" color={COLORS.amber} size={16} className={d.explicit_or_inferred === "explicit" ? "" : "opacity-70"} />
                      <span className="min-w-0">
                        <span className={`block text-[13.5px] leading-snug ${on ? "text-ivory" : "text-parchment group-hover:text-ivory"}`}>{d.title}</span>
                        <span className="meta mt-1 block text-fog">
                          {d.decided_at ? d.decided_at.slice(0, 4) : "undated"} · {humanize(d.decision_type)} · {d.explicit_or_inferred === "explicit" ? "documented" : "inferred"}
                        </span>
                      </span>
                    </button>
                  </li>
                );
              })}
              {filtered.length === 0 && <li className="py-6 text-[13px] text-mist">No decision matches.</li>}
            </ol>
          </div>
        </aside>

        {/* ------------------------------------------------------------- dossier */}
        <AnimatePresence mode="wait">
          <Dossier key={active.id} decision={active} repoId={repo.id} />
        </AnimatePresence>
      </div>
    </div>
  );
}

function Dossier({ decision, repoId }: { decision: Decision; repoId: string }) {
  const evidence = decision.claim?.evidence ?? [];
  const by = (relation: string) => evidence.filter((e) => e.relationship === relation);
  const discussed = by("discussed_in");
  const implemented = by("implements");
  const against = by("contradicts");
  const supports = by("supports");
  const noContext = decision.problem_context.startsWith(NO_CONTEXT_PREFIX);
  const noOutcome = decision.outcome.trim() === NO_OUTCOME;
  const question = encodeURIComponent(`Tell me about the decision "${decision.title}". What do the records say about why it was made?`);

  return (
    <motion.article initial={{ opacity: 0, x: 18 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -10 }} transition={{ duration: 0.35 }} className="min-w-0">
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
        <p className="meta text-amber">{humanize(decision.decision_type)}</p>
        <p className="code text-fog">{decision.decided_at ? formatDate(decision.decided_at) : "undated"}</p>
        {decision.claim && <ClassMark value={decision.claim.classification} />}
      </div>
      <h2 className="display mt-3 text-[clamp(2rem,3.6vw,3.2rem)] text-ivory">{decision.title}</h2>
      <CitedText text={decision.decision_summary} sources={sourcesOf(decision.claim)} className="mt-4 max-w-3xl text-[16px] leading-relaxed text-parchment" />

      {/* the question */}
      <section className="mt-10 grid grid-cols-1 gap-6 border-t border-line pt-8 md:grid-cols-[10rem_minmax(0,1fr)]">
        <p className="meta text-mist">The problem</p>
        {noContext ? (
          <p className="hatch max-w-3xl p-4 text-[14px] leading-relaxed text-mist">
            No discussion of this change was recovered, so the problem it addressed is not documented. The change itself is all that remains, and nothing here guesses at a reason.
          </p>
        ) : (
          <CitedText text={decision.problem_context} sources={sourcesOf(decision.claim)} className="statement max-w-3xl text-[1.3rem] text-ivory" />
        )}
      </section>

      {/* chain of evidence */}
      <section className="mt-10">
        <p className="meta mb-5 text-mist">From discussion to outcome</p>
        <div className="grid grid-cols-1 gap-px bg-line md:grid-cols-3">
          <Stage step="1" title="Discussed" empty="No discussion of this decision was recovered." items={discussed} color={COLORS.amber} />
          <Stage step="2" title="Carried out" note={decision.observed_implementation} empty="No implementing record was linked." items={[...implemented, ...supports]} color={COLORS.cyan} />
          <div className="bg-abyss p-5">
            <StageHead step="3" title="What followed" color={COLORS.teal} />
            {noOutcome ? (
              <p className="hatch mt-3 p-3 text-[13px] leading-relaxed text-mist">No later record shows how this turned out. Nothing is claimed about whether it worked.</p>
            ) : (
              <CitedText text={decision.outcome} sources={sourcesOf(decision.claim)} className="mt-3 text-[14px] leading-relaxed text-ivory" />
            )}
          </div>
        </div>
        {against.length > 0 && (
          <div className="mt-px border-l-2 border-rust bg-rust/[0.05] p-5">
            <p className="meta text-rust">Records that disagree · {against.length}</p>
            <ul className="mt-3 space-y-3">
              {against.map((item) => (
                <SourceRow key={item.id} item={item} />
              ))}
            </ul>
          </div>
        )}
      </section>

      {/* alternatives */}
      {decision.alternatives.length > 0 && (
        <section className="mt-12 grid grid-cols-1 gap-6 md:grid-cols-[10rem_minmax(0,1fr)]">
          <p className="meta text-mist">Alternatives on record</p>
          <Fork alternatives={decision.alternatives} />
        </section>
      )}

      {/* judgement */}
      <section className="mt-12 grid grid-cols-1 gap-6 border-t border-line pt-8 md:grid-cols-[10rem_minmax(0,1fr)]">
        <p className="meta text-mist">How far the record goes</p>
        <div className="space-y-3 text-[14px] leading-relaxed text-parchment">
          {decision.claim && (
            <>
              <ClassMark value={decision.claim.classification} withMeaning />
              <p className={`meta ${decision.claim.contested ? "text-rust" : "text-mist"}`}>{basisText(decision.claim)}</p>
              {decision.claim.reasoning && <p>Reasoning — {decision.claim.reasoning}</p>}
              <ConfidenceNote value={decision.claim.confidence} />
            </>
          )}
          <div className="flex flex-wrap gap-x-6 gap-y-2 pt-3">
            <Link href={graphHref(repoId, `d:${decision.id}`)} className="meta inline-flex items-center gap-2 text-teal hover:text-cyan">
              <span className="h-px w-6 bg-current" /> Explore its connections in the Living Memory
            </Link>
            <Link href={`/ghost/${repoId}/seance?q=${question}`} className="meta inline-flex items-center gap-2 text-mist hover:text-cyan">
              <span className="h-px w-6 bg-current" /> Ask the ghost
            </Link>
            <Link href={`/ghost/${repoId}/whatif?anchor=${encodeURIComponent(`decision:${decision.id}`)}`} className="meta inline-flex items-center gap-2 text-violet hover:text-cyan">
              <span className="h-px w-6 bg-current" /> Imagine the road not taken
            </Link>
          </div>
        </div>
      </section>
    </motion.article>
  );
}

function StageHead({ step, title, color }: { step: string; title: string; color: string }) {
  return (
    <p className="flex items-center gap-3">
      <span className="code grid h-6 w-6 place-items-center border text-[11px]" style={{ borderColor: color, color }}>
        {step}
      </span>
      <span className="meta" style={{ color }}>
        {title}
      </span>
    </p>
  );
}

function Stage({ step, title, note, empty, items, color }: { step: string; title: string; note?: string; empty: string; items: Evidence[]; color: string }) {
  return (
    <div className="bg-abyss p-5">
      <StageHead step={step} title={title} color={color} />
      {note && <p className="mt-3 text-[13px] leading-relaxed text-parchment">{note}</p>}
      {items.length === 0 ? (
        <p className="mt-3 text-[13px] text-fog">{empty}</p>
      ) : (
        <ul className="mt-4 space-y-3">
          {items.map((item) => (
            <SourceRow key={`${item.id}-${item.relationship}`} item={item} />
          ))}
        </ul>
      )}
    </div>
  );
}

/** Alternatives as a fork: what was chosen continues, what was declined stops. */
function Fork({ alternatives }: { alternatives: Decision["alternatives"] }) {
  const n = alternatives.length;
  const rowH = 46;
  const height = Math.max(rowH, n * rowH);
  return (
    <div className="flex min-w-0 max-w-3xl gap-0">
      <svg aria-hidden width="76" height={height} className="shrink-0 overflow-visible">
        <circle cx="6" cy={height / 2} r="3.5" fill="#f0b45c" />
        {alternatives.map((alt, i) => {
          const y = rowH / 2 + i * rowH;
          const color = alt.status === "chosen" ? "#34d6c2" : alt.status === "rejected" ? "#8d97a3" : "#ab9de3";
          return (
            <path
              key={i}
              d={`M6 ${height / 2} C 40 ${height / 2}, 36 ${y}, 76 ${y}`}
              fill="none"
              stroke={color}
              strokeWidth={alt.status === "chosen" ? 1.6 : 1}
              strokeDasharray={alt.status === "chosen" ? undefined : alt.status === "rejected" ? "3 3" : "1 3"}
            />
          );
        })}
      </svg>
      <ul className="min-w-0 flex-1">
        {alternatives.map((alt, i) => (
          <li key={i} className="flex h-[46px] min-w-0 items-center gap-3 border-b border-line/60">
            <span className={`meta w-20 shrink-0 ${alt.status === "chosen" ? "text-teal" : alt.status === "rejected" ? "text-mist line-through" : "text-violet"}`}>{alt.status}</span>
            <span className="code max-w-[45%] shrink-0 truncate text-ivory" title={alt.name}>{alt.name}</span>
            <span className="min-w-0 truncate text-[13px] text-mist" title={alt.description}>{alt.description}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function ChamberSkeleton() {
  return (
    <div className="mx-auto max-w-[1400px] space-y-8" role="status" aria-label="Loading decisions">
      <div className="skeleton h-16 w-2/3" />
      <div className="grid gap-14 lg:grid-cols-[22rem_minmax(0,1fr)]">
        <div className="space-y-3">{Array.from({ length: 7 }, (_, i) => <div key={i} className="skeleton h-12" />)}</div>
        <div className="space-y-4">
          <div className="skeleton h-12 w-3/4" />
          <div className="skeleton h-5 w-full" />
          <div className="skeleton mt-8 h-56" />
        </div>
      </div>
    </div>
  );
}
