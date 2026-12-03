"use client";

import { motion } from "motion/react";
import Link from "next/link";
import { useState, type ReactNode } from "react";

import { CitedText } from "@/components/CitedText";
import { Reveal, SectionHead } from "@/components/editorial";
import { useEvidence } from "@/components/evidence";
import { Specter } from "@/components/Specter";
import { apiPost } from "@/lib/api";
import { year } from "@/lib/format";
import type { Evidence, Ghost, Persona, PersonaFact, PersonaTrait, TraitBasis } from "@/lib/types";

const BASIS: Record<TraitBasis, { label: string; tone: string; meaning: string }> = {
  documented: { label: "documented", tone: "text-teal", meaning: "A cited record states this directly." },
  inferred: { label: "inferred", tone: "text-amber", meaning: "This follows from several cited records." },
  interpretation: { label: "interpretation", tone: "text-violet", meaning: "A creative reading of the record, not a recorded fact." },
};

export function BasisMark({ basis }: { basis: TraitBasis }) {
  const entry = BASIS[basis];
  return (
    <span className={`meta inline-flex items-center gap-1.5 ${entry.tone}`} title={entry.meaning}>
      <span
        aria-hidden
        className={`inline-block h-[7px] w-[7px] rotate-45 ${basis === "documented" ? "bg-current" : basis === "inferred" ? "border border-current" : "border border-dashed border-current"}`}
      />
      {entry.label}
    </span>
  );
}

function evidenceFor(ids: string[], citations: Record<string, Evidence>): Evidence[] {
  return ids.map((key) => citations[key]).filter((e): e is Evidence => Boolean(e));
}

function Sources({ ids, citations, title, subtitle }: { ids: string[]; citations: Record<string, Evidence>; title: string; subtitle: string }) {
  const { open } = useEvidence();
  const evidence = evidenceFor(ids, citations);
  if (evidence.length === 0) return null;
  return (
    <button type="button" onClick={() => open({ title, subtitle, evidence })} className="meta inline-flex items-center gap-2 text-teal hover:text-cyan">
      <span className="h-px w-4 bg-current" />
      {evidence.length} {evidence.length === 1 ? "source" : "sources"}
    </button>
  );
}

/* ================================================================== the encounter */

export function GhostEncounter({ ghost, onChange }: { ghost: Ghost; onChange: () => void }) {
  const repo = ghost.repository;
  const persona = ghost.persona;
  const [why, setWhy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [working, setWorking] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const previous = persona?.revisions.filter((r) => !r.current) ?? [];

  const act = async (regenerate: boolean) => {
    setWorking(true);
    setFailed(null);
    try {
      await apiPost(`/repositories/${repo.id}/ghost/persona`, { regenerate });
      setConfirming(false);
      onChange();
    } catch (error) {
      setFailed(error instanceof Error ? error.message : "The identity could not be revised.");
    } finally {
      setWorking(false);
    }
  };

  return (
    <section className="grid min-h-[min(calc(100vh-120px),52rem)] items-center gap-10 lg:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)] lg:gap-16">
      <div className="relative mx-auto grid aspect-square w-full max-w-[520px] place-items-center">
        <svg aria-hidden viewBox="0 0 100 100" className="absolute inset-0 h-full w-full">
          <ellipse cx="50" cy="50" rx="46" ry="44" fill="none" stroke="rgba(237,231,217,0.06)" strokeWidth="0.15" strokeDasharray="0.4 1.4" />
          <ellipse cx="50" cy="50" rx="36" ry="34" fill="none" stroke="rgba(116,226,244,0.1)" strokeWidth="0.15" />
          <ellipse cx="50" cy="50" rx="24" ry="23" fill="none" stroke="rgba(52,214,194,0.08)" strokeWidth="0.15" />
        </svg>
        <Specter size={280} presence={1} className="max-w-[56%]" />
        {persona && (
          <p className="meta absolute bottom-3 left-1/2 w-full -translate-x-1/2 text-center text-fog">
            {persona.archetype}
          </p>
        )}
      </div>

      <div>
        <motion.p initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay: 0.15 }} className="meta text-teal">
          The ghost of {repo.full_name} · {year(repo.created_at)}–{year(repo.last_commit_at)}
        </motion.p>
        <motion.h1
          initial={{ opacity: 0, y: 14 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.25, duration: 0.8 }}
          className="display mt-4 text-[clamp(2.6rem,5.4vw,4.6rem)] leading-[1.02] text-ivory"
        >
          {persona ? persona.ghost_name : ghost.identity}
        </motion.h1>
        {persona && (
          <motion.p initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay: 0.45 }} className="mt-3 flex flex-wrap items-baseline gap-x-3 gap-y-1">
            {persona.alias && <span className="code text-cyan">“{persona.alias}”</span>}
            <span className="statement text-[1.2rem] italic text-parchment">{persona.archetype}</span>
          </motion.p>
        )}

        {persona ? (
          <motion.blockquote initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.65, duration: 0.7 }} className="mt-8 border-l-2 border-teal/60 pl-5">
            <p className="statement text-[clamp(1.25rem,2vw,1.6rem)] italic leading-snug text-ivory">“{persona.introduction}”</p>
            <footer className="meta mt-3 text-fog">— {persona.ghost_name}, on meeting you</footer>
          </motion.blockquote>
        ) : (
          <div className={`mt-8 border-l-2 pl-5 ${ghost.persona_status === "failed" ? "border-rust/60" : "border-teal/60"}`} aria-live="polite">
            {ghost.persona_status === "failed" ? (
              <>
                <p className="text-[15px] leading-relaxed text-parchment">The ghost could not be named this time: {ghost.persona_error ?? "the language model did not answer"}.</p>
                <button type="button" disabled={working} onClick={() => act(false)} className="meta mt-4 border border-teal/60 px-4 py-2.5 text-teal transition hover:bg-teal/10 disabled:opacity-50">
                  {working ? "composing…" : "try again"}
                </button>
              </>
            ) : (
              <>
                <p className="statement text-[1.3rem] italic text-ivory">
                  Reading the repository first-hand<span className="animate-caret">_</span>
                </p>
                <p className="mt-2 max-w-lg text-[14px] leading-relaxed text-mist">
                  Its README, its commit messages in its own words, its loudest threads and the shape of its code. A name and a character are being composed from them; no new facts are added.
                </p>
              </>
            )}
          </div>
        )}

        <p className="mt-7 max-w-xl text-[15px] leading-relaxed text-mist">{ghost.identity}</p>

        {persona && (
          <div className="mt-4 max-w-xl">
            <button type="button" onClick={() => setWhy((v) => !v)} aria-expanded={why} className="meta text-fog hover:text-cyan">
              {why ? "− why this name" : "+ why this name"}
            </button>
            {why && (
              <div className="mt-3 space-y-2 border-l border-line pl-4 text-[14px] leading-relaxed text-parchment">
                <p>{persona.name_meaning}</p>
                {persona.name_candidates && persona.name_candidates.length > 1 && (
                  <div>
                    <p className="meta mb-1.5 text-fog">names it considered</p>
                    <ul className="space-y-1">
                      {persona.name_candidates.map((c) => (
                        <li key={c.name} className={c.name === persona.ghost_name ? "text-ivory" : "text-mist"}>
                          <span className="statement">{c.name}</span>
                          {c.name === persona.ghost_name && <span className="meta ml-2 text-teal">chosen</span>}
                          <CitedText as="span" text={` — ${c.reason}`} sources={ghost.citations} className="text-[13px]" />
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                <CitedText text={persona.name_rationale} sources={ghost.citations} className="text-mist" />
                <Sources ids={persona.name_evidence_ids} citations={ghost.citations} title={`Why “${persona.ghost_name}”`} subtitle="The records the name draws on" />
              </div>
            )}
          </div>
        )}

        <div className="mt-9 flex flex-wrap items-center gap-3">
          <Link href={`/ghost/${repo.id}/seance`} className="meta inline-flex items-center gap-3 border border-teal/70 bg-teal/10 px-5 py-3 text-teal transition hover:bg-teal/20 hover:text-ivory">
            Speak with {persona ? persona.ghost_name : "the ghost"} →
          </Link>
          <Link href={`/ghost/${repo.id}/archive`} className="meta px-3 py-3 text-parchment hover:text-cyan">
            Explore its history
          </Link>
          <Link href={`/ghost/${repo.id}/graph`} className="meta px-3 py-3 text-parchment hover:text-cyan">
            Walk its memory
          </Link>
        </div>

        {persona && (
          <div className="meta mt-8 flex flex-wrap items-center gap-x-4 gap-y-2 text-fog">
            <span className={persona.mode === "llm" ? "text-teal" : "text-amber"}>
              {persona.mode === "llm" ? `named with ${persona.model}` : "named by rule · evidence only"}
            </span>
            {previous.length > 0 && <span>formerly {previous.map((r) => `“${r.ghost_name}”`).join(", ")}</span>}
            {confirming ? (
              <span className="flex flex-wrap items-center gap-3 normal-case tracking-normal">
                <span className="text-[12.5px] text-parchment">Compose a new name and character? The current one stays in the record.</span>
                <button type="button" disabled={working} onClick={() => act(true)} className="meta text-amber hover:text-ivory disabled:opacity-50">
                  {working ? "composing…" : "revise"}
                </button>
                <button type="button" onClick={() => setConfirming(false)} className="meta hover:text-cyan">
                  cancel
                </button>
              </span>
            ) : (
              <button type="button" onClick={() => setConfirming(true)} className="meta hover:text-cyan">
                revise identity
              </button>
            )}
          </div>
        )}
        {failed && <p className="mt-3 text-[13px] text-rust">{failed}</p>}
      </div>
    </section>
  );
}

/* ================================================================== character */

function TraitList({ traits, citations, group }: { traits: PersonaTrait[]; citations: Record<string, Evidence>; group: string }) {
  if (traits.length === 0) return <p className="text-[13.5px] text-fog">Not established by the record.</p>;
  return (
    <ul className="space-y-4">
      {traits.map((trait) => (
        <li key={trait.label}>
          <p className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <span className="statement text-[1.15rem] text-ivory">{trait.label}</span>
            <BasisMark basis={trait.basis} />
          </p>
          <CitedText text={trait.explanation} sources={citations} className="mt-1 text-[13.5px] leading-relaxed text-mist" />
          <div className="mt-1.5">
            <Sources ids={trait.evidence_ids} citations={citations} title={trait.label} subtitle={group} />
          </div>
        </li>
      ))}
    </ul>
  );
}

function Facet({ title, children, wide = false }: { title: string; children: ReactNode; wide?: boolean }) {
  return (
    <div className={`bg-abyss p-6 ${wide ? "md:col-span-2" : ""}`}>
      <p className="meta mb-4 text-mist">{title}</p>
      {children}
    </div>
  );
}

export function CharacterSection({ persona, citations }: { persona: Persona; citations: Record<string, Evidence> }) {
  return (
    <Reveal as="section" className="mt-20 grid gap-10 lg:grid-cols-[15rem_minmax(0,1fr)]">
      <SectionHead
        index="I"
        title="Its character"
        note="A creative interpretation of the record, not a portrait of anyone who worked on the project. Each trait says whether a record states it, it follows from records, or it is interpretation."
      />
      <div className="space-y-10">
        <CitedText text={persona.self_introduction} sources={citations} className="statement max-w-3xl text-[1.45rem] leading-snug text-ivory" />

        <div className="grid gap-px border border-line bg-line md:grid-cols-2">
          <Facet title="Temperament">
            <TraitList traits={persona.temperament} citations={citations} group="Temperament" />
          </Facet>
          <Facet title="Recurring obsessions">
            <TraitList traits={persona.obsessions} citations={citations} group="Recurring obsession" />
          </Facet>
          <Facet title="How it speaks">
            <CitedText text={persona.communication_style} sources={citations} className="text-[14px] leading-relaxed text-parchment" />
            <p className="meta mb-2 mt-5 text-mist">Its humour</p>
            <CitedText text={persona.humour_style} sources={citations} className="text-[14px] leading-relaxed text-parchment" />
          </Facet>
          <Facet title="Signature expression">
            <p className="statement text-[1.5rem] italic leading-snug text-cyan">“{persona.signature_expression}”</p>
            <p className="mt-3 text-[12.5px] text-fog">A line it may use once in a conversation, where it fits.</p>
          </Facet>
          <Facet title="Technical strengths">
            <TraitList traits={persona.strengths} citations={citations} group="Technical strength" />
          </Facet>
          <Facet title="Historical weaknesses">
            <TraitList traits={persona.weaknesses} citations={citations} group="Historical weakness" />
          </Facet>
        </div>

        <div className="grid gap-10 md:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
          <div>
            <p className="meta mb-3 text-mist">The character, in one reading</p>
            <CitedText text={persona.personality_summary} sources={citations} className="text-[15px] leading-[1.8] text-parchment" />
          </div>
          {persona.uncertainties.length > 0 && (
            <div>
              <p className="meta mb-3 text-mist">What the record cannot tell</p>
              <ul className="space-y-2.5 border-l border-violet/40 pl-4">
                {persona.uncertainties.map((u) => (
                  <li key={u}>
                    <CitedText text={u} sources={citations} className="text-[13.5px] leading-relaxed text-mist" />
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      </div>
    </Reveal>
  );
}

/* ================================================================== defining moments */

const MOMENTS: Array<{ key: keyof Persona; title: string; tone: string }> = [
  { key: "greatest_achievement", title: "Greatest achievement", tone: "text-teal" },
  { key: "significant_challenge", title: "Most significant challenge", tone: "text-amber" },
  { key: "turning_point", title: "Most interesting turning point", tone: "text-amber" },
  { key: "surprising_discovery", title: "Most surprising discovery", tone: "text-cyan" },
  { key: "unfinished_ambition", title: "Unfinished ambition", tone: "text-violet" },
  { key: "defining_characteristic", title: "Defining characteristic", tone: "text-ivory" },
];

export function DefiningMoments({ persona, citations }: { persona: Persona; citations: Record<string, Evidence> }) {
  return (
    <Reveal as="section" className="mt-20 grid gap-10 lg:grid-cols-[15rem_minmax(0,1fr)]">
      <SectionHead index="II" title="Defining moments" note="The records that most shaped this character. Where the record cannot support one, it says so rather than invent it." />
      <ol className="grid gap-px border border-line bg-line md:grid-cols-2 xl:grid-cols-3">
        {MOMENTS.map(({ key, title, tone }) => {
          const fact = persona[key] as PersonaFact;
          return (
            <li key={key} className="flex flex-col bg-abyss p-6">
              <p className={`meta ${tone}`}>{title}</p>
              {fact.text ? (
                <>
                  <h3 className="statement mt-3 text-[1.25rem] leading-snug text-ivory">{fact.title}</h3>
                  <CitedText text={fact.text} sources={citations} className="mt-2 flex-1 text-[13.5px] leading-relaxed text-parchment" />
                  <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2">
                    <BasisMark basis={fact.basis} />
                    <Sources ids={fact.evidence_ids} citations={citations} title={fact.title ?? title} subtitle={title} />
                  </div>
                </>
              ) : (
                <p className="mt-3 text-[13.5px] leading-relaxed text-fog">Not established by the record.</p>
              )}
            </li>
          );
        })}
      </ol>
    </Reveal>
  );
}
