"use client";

import { AnimatePresence, motion } from "motion/react";
import Link from "next/link";
import { useMemo, useState } from "react";

import { CitedText, sourcesOf } from "@/components/CitedText";
import { EntityGlyph } from "@/components/EntityGlyph";
import { CharacterSection, DefiningMoments, GhostEncounter } from "@/components/persona";
import { ClaimLine, ClassMark, SourceGroups, SourcesButton, useEvidence } from "@/components/evidence";
import { ShellMessage } from "@/components/shell/GhostShell";
import { Reveal, SectionHead } from "@/components/editorial";
import { Specter } from "@/components/Specter";
import { useApi } from "@/lib/api";
import { formatDate, formatNumber, year } from "@/lib/format";
import { graphHref, useRepository } from "@/lib/repository";
import type { Finding, Ghost, IdentityAttribute } from "@/lib/types";

const SHORT_TITLE: Record<string, string> = {
  original_purpose: "Purpose",
  development_philosophy: "Philosophy",
  architectural_characteristics: "Architecture",
  development_history: "History",
  technical_strengths: "Strengths",
  historical_challenges: "Challenges",
  contributor_relationships: "People",
  unfinished_ambitions: "Unfinished",
  legacy_and_impact: "Legacy",
};

export default function GhostIdentityView() {
  const repo = useRepository();
  // while the ghost's name is being composed (automatically), keep listening for it
  const ghost = useApi<Ghost>(`/repositories/${repo.id}/ghost`, { pollMs: 2500, shouldPoll: (g) => g?.persona_status === "composing" });
  const [chosen, setChosen] = useState<string | null>(null);

  if (ghost.loading) return <IdentitySkeleton />;
  if (ghost.error || !ghost.data) return <ShellMessage title="The identity could not be read" body={ghost.error?.message ?? "No profile was returned."} />;
  const g = ghost.data;
  const active = g.attributes.find((a) => a.key === chosen) ?? g.attributes[0] ?? null;

  return (
    <div className="mx-auto max-w-[1320px]">
      {/* ---------------------------------------------------------------- meeting the ghost */}
      <GhostEncounter ghost={g} onChange={ghost.reload} />
      {g.persona && <CharacterSection persona={g.persona} citations={g.citations} />}
      {g.persona && <DefiningMoments persona={g.persona} citations={g.citations} />}

      {/* ---------------------------------------------------------------- turning points */}
      {g.turning_points.length > 0 && <TurningPoints ghost={g} start={repo.created_at} end={repo.last_commit_at} />}

      {/* ---------------------------------------------------------------- the historical identity */}
      <Reveal as="section" className="mt-24">
        <div className="grid gap-10 lg:grid-cols-[15rem_minmax(0,1fr)]">
          <SectionHead
            index="IV"
            title="The record behind the character"
            note="The validated historical identity the persona is drawn from. Choose a dimension to read it with its sources."
          />
          <div className="grid items-center gap-10 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
            <Constellation ghost={g} active={active?.key ?? null} onChoose={setChosen} />
            <div>
              {g.development_personality && (
                <CitedText text={g.development_personality} sources={g.citations} className="max-w-xl text-[15px] leading-relaxed text-parchment" />
              )}
              <MethodLine ghost={g} />
              <AnimatePresence mode="wait">
                {active && <ReadingPane key={active.key} attribute={active} repoId={repo.id} />}
              </AnimatePresence>
            </div>
          </div>
        </div>
      </Reveal>

      {/* ---------------------------------------------------------------- biography */}
      {g.biography && (
        <Reveal as="section" className="mt-24 grid gap-10 lg:grid-cols-[15rem_minmax(0,1fr)]">
          <SectionHead index="V" title="Its story" note="Told only from the record. Every marked source opens the record behind the sentence; citations that matched no stored record were removed before this was saved." />
          <CitedText text={g.biography} sources={g.citations} className="prose-body dropcap max-w-[68ch] text-[17px] leading-[1.85] text-parchment" />
        </Reveal>
      )}

      {/* ---------------------------------------------------------------- architecture */}
      {g.architecture.summary && (
        <Reveal as="section" className="mt-24 grid gap-10 lg:grid-cols-[15rem_minmax(0,1fr)]">
          <SectionHead index="VI" title="How it was built" note={g.architecture.summary} />
          <div className="space-y-12">
            {(g.architecture.modules?.length ?? 0) > 0 && (
              <div>
                <div className="mb-4 flex items-baseline justify-between gap-4">
                  <p className="meta text-mist">Structural plan</p>
                  <Link href={`/ghost/${repo.id}/graph?region=architecture`} className="meta text-teal hover:text-cyan">
                    Walk the structure in the Living Memory →
                  </Link>
                </div>
                <div className="grid grid-cols-[repeat(auto-fill,minmax(15rem,1fr))] gap-px border border-line bg-line">
                  {g.architecture.modules!.map((module, i) => (
                    <ModuleBlock key={`${module.path}-${i}`} module={module} />
                  ))}
                </div>
              </div>
            )}
            <div className="grid gap-12 md:grid-cols-2">
              <Ledger title="Structure and conventions" items={g.architecture.patterns} />
              <Ledger title="How it changed" items={g.architecture.evolution} dated />
            </div>
            <Ledger title="Dependencies between directories" items={g.architecture.coupling} />
          </div>
        </Reveal>
      )}

      {/* ---------------------------------------------------------------- people */}
      {g.contributors.summary && (
        <Reveal as="section" className="mt-24 grid gap-10 lg:grid-cols-[15rem_minmax(0,1fr)]">
          <SectionHead index="VII" title="Who did the work" note="Recorded activity only. Aftercode never infers anyone's motives, feelings or circumstances." />
          <div className="space-y-12">
            <CitedText text={g.contributors.summary} sources={g.citations} className="statement max-w-3xl text-[1.4rem] text-ivory" />
            <div className="grid gap-12 md:grid-cols-2">
              <Ledger
                title="People in the record"
                items={(g.contributors.contributors ?? []).map((c) => ({
                  ...c,
                  title: c.contributor,
                  description: `${c.role_summary}${c.focus_areas?.length ? ` Mostly in ${c.focus_areas.join(", ")}.` : ""}`,
                }))}
              />
              <Ledger title="Patterns in the record" items={[...(g.contributors.concentration ?? []), ...(g.contributors.collaboration_patterns ?? []), ...(g.contributors.activity_shifts ?? [])]} />
            </div>
          </div>
        </Reveal>
      )}

      {/* ---------------------------------------------------------------- the other rooms */}
      <Reveal as="section" className="mt-24 grid gap-10 lg:grid-cols-[15rem_minmax(0,1fr)]">
        <SectionHead index="VIII" title="Meet it three ways" note="Who it was is above. Two more rooms ask what happened at the end, and what could have happened instead." />
        <ul className="grid gap-px border border-line bg-line md:grid-cols-3">
          {[
            { href: `/ghost/${repo.id}/seance`, eyebrow: "The ghost · identity", title: "Speak with it", body: "Ask, challenge it, let it tell its story or roast its own architecture. Every fact it states cites a record.", tone: "text-teal" },
            { href: `/ghost/${repo.id}/transmission`, eyebrow: "The Last Transmission · history", title: "Its final chapter", body: "What was happening when its development stopped appearing in the records, what was left open, and what nobody can know.", tone: "text-cyan" },
            { href: `/ghost/${repo.id}/whatif`, eyebrow: "The What If Engine · possibility", title: "The futures it never reached", body: "Alternative paths branching from its real decisions and unfinished work, always marked as hypothetical.", tone: "text-violet" },
          ].map((room) => (
            <li key={room.href}>
              <Link href={room.href} className="group block h-full bg-abyss p-6 transition hover:bg-graphite">
                <span className={`meta ${room.tone}`}>{room.eyebrow}</span>
                <span className="display mt-3 block text-[1.8rem] text-ivory">{room.title}</span>
                <span className="mt-2 block text-[13.5px] leading-relaxed text-mist">{room.body}</span>
                <span className={`meta mt-4 inline-flex items-center gap-2 ${room.tone}`}><span className="h-px w-6 bg-current transition-all group-hover:w-10" /> enter</span>
              </Link>
            </li>
          ))}
        </ul>
      </Reveal>

      {/* ---------------------------------------------------------------- method */}
      <Reveal as="section" className="mt-24 grid gap-10 border-t border-line pt-12 lg:grid-cols-[15rem_minmax(0,1fr)]">
        <SectionHead index="IX" title="How this was reconstructed" />
        <Method ghost={g} />
      </Reveal>
    </div>
  );
}

/* ================================================================== constellation */

function Constellation({ ghost, active, onChoose }: { ghost: Ghost; active: string | null; onChoose: (key: string) => void }) {
  const attributes = ghost.attributes;
  const n = Math.max(1, attributes.length);
  const positions = attributes.map((_, i) => {
    const angle = -Math.PI / 2 + (i / n) * Math.PI * 2;
    return { x: 50 + Math.cos(angle) * 41, y: 50 + Math.sin(angle) * 40, angle };
  });
  return (
    <div className="px-3 sm:px-16 lg:px-6">
    <div className="relative mx-auto aspect-square w-full max-w-[600px]">
      <svg aria-hidden viewBox="0 0 100 100" className="absolute inset-0 h-full w-full overflow-visible">
        <ellipse cx="50" cy="50" rx="41" ry="40" fill="none" stroke="rgba(116,226,244,0.12)" strokeWidth="0.15" />
        <ellipse cx="50" cy="50" rx="47" ry="46" fill="none" stroke="rgba(237,231,217,0.06)" strokeWidth="0.12" strokeDasharray="0.4 1.2" />
        <ellipse cx="50" cy="50" rx="28" ry="27" fill="none" stroke="rgba(52,214,194,0.07)" strokeWidth="0.12" />
        {positions.map((p, i) => {
          const attribute = attributes[i];
          const on = attribute.key === active;
          const faded = attribute.key === "unfinished_ambitions";
          return (
            <line
              key={attribute.key}
              x1={50 + Math.cos(p.angle) * 15}
              y1={50 + Math.sin(p.angle) * 17}
              x2={p.x}
              y2={p.y}
              stroke={on ? "rgba(116,226,244,0.65)" : "rgba(141,151,163,0.18)"}
              strokeWidth={on ? 0.22 : 0.12}
              strokeDasharray={faded ? "0.6 0.8" : undefined}
            />
          );
        })}
      </svg>
      <div className="absolute inset-0 grid place-items-center">
        <Specter size={190} presence={0.85} className="max-w-[40%]" />
      </div>
      {attributes.map((attribute, i) => {
        const p = positions[i];
        const on = attribute.key === active;
        const right = Math.cos(p.angle) > 0.2;
        const left = Math.cos(p.angle) < -0.2;
        const faded = attribute.key === "unfinished_ambitions";
        return (
          <motion.button
            key={attribute.key}
            type="button"
            onClick={() => onChoose(attribute.key)}
            aria-pressed={on}
            initial={{ opacity: 0, scale: 0.6 }}
            animate={{ opacity: 1, scale: 1 }}
            transition={{ delay: 0.5 + i * 0.07, type: "spring", stiffness: 200, damping: 20 }}
            className="group absolute -translate-x-1/2 -translate-y-1/2"
            style={{ left: `${p.x}%`, top: `${p.y}%` }}
          >
            <span className={`relative grid h-7 w-7 place-items-center ${on ? "text-cyan" : faded ? "text-violet" : "text-teal"}`}>
              <span className={`absolute inset-0 rotate-45 border transition ${on ? "border-cyan bg-cyan/15 shadow-[0_0_18px_rgba(116,226,244,0.55)]" : faded ? "border-dashed border-violet/60" : "border-teal/50 bg-ink group-hover:border-cyan"}`} />
              <span className={`relative h-1.5 w-1.5 rotate-45 ${attribute.classification === "EXPLICIT" ? "bg-current" : "border border-current"}`} />
            </span>
            <span
              className={`meta absolute left-1/2 -translate-x-1/2 whitespace-nowrap text-[10px] transition sm:text-[11px] ${on ? "text-ivory" : "text-mist group-hover:text-ivory"} ${
                p.y < 50 ? "bottom-full mb-1.5" : "top-full mt-1.5"
              } ${
                // beside the node on wider screens; above or below it on phones, so nothing runs off-screen
                right
                  ? "sm:bottom-auto sm:left-full sm:top-1/2 sm:mb-0 sm:ml-3 sm:mt-0 sm:translate-x-0 sm:-translate-y-1/2"
                  : left
                    ? "sm:bottom-auto sm:left-auto sm:right-full sm:top-1/2 sm:mb-0 sm:mr-3 sm:mt-0 sm:translate-x-0 sm:-translate-y-1/2"
                    : ""
              }`}
            >
              {SHORT_TITLE[attribute.key] ?? attribute.title}
            </span>
          </motion.button>
        );
      })}
      <p className="meta absolute -bottom-10 left-1/2 w-full -translate-x-1/2 text-center text-[9.5px] text-fog sm:-bottom-2">
        an index of the reconstruction · positions are not relationships
      </p>
    </div>
    </div>
  );
}

function ReadingPane({ attribute, repoId }: { attribute: IdentityAttribute; repoId: string }) {
  const firstKey = attribute.claim?.evidence.find((e) => e.relationship !== "contradicts")?.key;
  return (
    <motion.article initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -6 }} transition={{ duration: 0.35 }} className="mt-10 border-t border-line pt-7">
      <p className="meta text-teal">{attribute.title}</p>
      <CitedText text={attribute.text} sources={sourcesOf(attribute.claim)} className="statement mt-3 text-[1.45rem] text-ivory" />
      {attribute.claim && (
        <div className="mt-4">
          <ClaimLine claim={attribute.claim} />
        </div>
      )}
      {attribute.claim?.reasoning && <p className="mt-3 text-[13.5px] leading-relaxed text-mist">Reasoning — {attribute.claim.reasoning}</p>}
      {attribute.claim && attribute.claim.evidence.length > 0 && (
        <div className="quiet-scroll mt-6 max-h-[19rem] overflow-y-auto pr-2">
          <SourceGroups evidence={attribute.claim.evidence} />
        </div>
      )}
      {firstKey && (
        <Link href={graphHref(repoId, `key:${firstKey}`)} className="meta mt-5 inline-flex items-center gap-3 text-teal hover:text-cyan">
          <span className="h-px w-6 bg-current" /> Trace it in the Living Memory
        </Link>
      )}
    </motion.article>
  );
}

function MethodLine({ ghost }: { ghost: Ghost }) {
  const a = ghost.analysis;
  return (
    <p className="meta mt-6 flex flex-wrap gap-x-4 gap-y-1 text-fog">
      <span className={a.mode === "llm" ? "text-teal" : "text-amber"}>
        {a.mode === "llm" ? `written with ${a.model}` : a.mode === "mixed" ? `partly written with ${a.model}` : "evidence-only reconstruction"}
      </span>
      <span>{ghost.attributes.length} identity claims</span>
      <span>{a.excluded_findings ?? 0} unsupported findings excluded</span>
      <span>{a.conflicts?.length ?? 0} conflicts settled by the record</span>
    </p>
  );
}

/* ================================================================== turning points */

function TurningPoints({ ghost, start, end }: { ghost: Ghost; start: string | null; end: string | null }) {
  const { open } = useEvidence();
  const points = useMemo(() => {
    const t0 = start ? Date.parse(start) : NaN;
    const t1 = end ? Date.parse(end) : NaN;
    const dated = ghost.turning_points.map((p) => ({ ...p, t: p.date ? Date.parse(p.date) : NaN }));
    const lo = Math.min(Number.isFinite(t0) ? t0 : Infinity, ...dated.filter((p) => Number.isFinite(p.t)).map((p) => p.t));
    const hi = Math.max(Number.isFinite(t1) ? t1 : -Infinity, ...dated.filter((p) => Number.isFinite(p.t)).map((p) => p.t));
    return { lo, hi, items: dated };
  }, [ghost, start, end]);
  const span = points.hi - points.lo || 1;
  return (
    <Reveal as="section" className="mt-24">
      <div className="grid gap-10 lg:grid-cols-[15rem_minmax(0,1fr)]">
        <SectionHead index="III" title="Where its course changed" note="Turning points the investigation could support, placed on the project's own timeline." />
        <div>
          <div className="relative hidden h-24 md:block">
            <div className="absolute inset-x-0 top-12 h-px bg-gradient-to-r from-transparent via-linehi to-transparent" />
            {points.items.map((p, i) =>
              Number.isFinite(p.t) ? (
                <span key={i} className="absolute top-12 -translate-x-1/2 -translate-y-1/2" style={{ left: `${((p.t - points.lo) / span) * 100}%` }}>
                  <EntityGlyph shape="beacon" color="#f0b45c" size={16} />
                  <span className="code absolute left-1/2 top-5 -translate-x-1/2 whitespace-nowrap text-fog">{p.date?.slice(0, 4)}</span>
                </span>
              ) : null,
            )}
            <span className="code absolute left-0 top-0 text-fog">{year(start)}</span>
            <span className="code absolute right-0 top-0 text-fog">{year(end)}</span>
          </div>
          <ol className="grid gap-px border border-line bg-line md:grid-cols-2">
            {points.items.map((p, i) => {
              const sources = p.evidence_ids.map((key) => ghost.citations[key]).filter(Boolean);
              return (
                <li key={i} className="bg-abyss p-5">
                  <p className="code text-amber">{p.date ? formatDate(p.date) : "undated"}</p>
                  <h3 className="statement mt-2 text-[1.2rem] text-ivory">{p.title}</h3>
                  <CitedText text={p.description} sources={ghost.citations} className="mt-2 text-[13.5px] leading-relaxed text-parchment" />
                  {sources.length > 0 && (
                    <button type="button" onClick={() => open({ title: p.title, subtitle: "Turning point", evidence: sources })} className="meta mt-3 inline-flex items-center gap-2 text-teal hover:text-cyan">
                      <span className="h-px w-5 bg-current" />
                      {sources.length} {sources.length === 1 ? "source" : "sources"}
                    </button>
                  )}
                </li>
              );
            })}
          </ol>
        </div>
      </div>
    </Reveal>
  );
}

/* ================================================================== shared pieces */

function ModuleBlock({ module }: { module: Finding }) {
  return (
    <div className="group bg-abyss p-4 transition hover:bg-graphite">
      <div className="flex items-start justify-between gap-3">
        <p className="code text-[13px] text-teal">{module.path}/</p>
        <SourcesButton claim={module.claim} title={`${module.path}/`} label={`${module.claim?.evidence.length ?? 0}`} />
      </div>
      <p className="mt-2 text-[12.5px] leading-relaxed text-mist">{module.responsibility}</p>
    </div>
  );
}

function Ledger({ title, items, dated }: { title: string; items?: Finding[]; dated?: boolean }) {
  if (!items || items.length === 0) return null;
  return (
    <div>
      <p className="meta mb-4 text-mist">{title}</p>
      <ul className="divide-y divide-line border-y border-line">
        {items.map((item, i) => (
          <li key={i} className="grid gap-x-4 py-4 sm:grid-cols-[1fr_auto]">
            <div>
              <p className="text-[14.5px] leading-snug text-ivory">
                {dated && item.date && <span className="code mr-2 text-amber">{item.date}</span>}
                {item.title}
              </p>
              <CitedText text={item.description ?? ""} sources={sourcesOf(item.claim)} className="mt-1.5 text-[13px] leading-relaxed text-mist" />
              {item.classification !== "EXPLICIT" && (
                <div className="mt-2">
                  <ClassMark value={item.classification} />
                </div>
              )}
            </div>
            <div className="mt-2 sm:mt-0.5">
              <SourcesButton claim={item.claim} title={item.title ?? title} />
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Method({ ghost }: { ghost: Ghost }) {
  const a = ghost.analysis;
  const degraded = Object.entries(a.agents ?? {}).filter(([, v]) => v.error);
  return (
    <div className="grid gap-10 text-[14px] leading-relaxed text-parchment md:grid-cols-3">
      <div>
        <p className="meta mb-3 text-mist">Investigators</p>
        <p>
          {a.mode === "llm"
            ? `Six investigating agents wrote these findings with ${a.model}. Every finding was then checked against the stored records. A seventh, the Persona Curator, composed the ghost's name and character from those checked findings.`
            : a.mode === "mixed"
              ? `Written partly with ${a.model}; ${degraded.length} agent(s) fell back to deterministic extraction from the records.`
              : "No language model was used. Every finding is a deterministic extraction from the records."}
        </p>
        <p className="meta mt-3 text-fog">generated {formatDate(ghost.generated_at)}</p>
      </div>
      <div>
        <p className="meta mb-3 text-mist">What the check establishes</p>
        <p>
          Each citation must resolve to a stored record of this repository, and each classification must follow its rule. That confirms the sources exist; it does not prove they support the claim — read them.{" "}
          <span className="text-ivory">{formatNumber(a.excluded_findings ?? 0)}</span> findings with no resolvable source were left out.
        </p>
        <div className="mt-3 flex flex-wrap gap-x-5 gap-y-1">
          <ClassMark value="EXPLICIT" />
          <ClassMark value="INFERRED" />
          <ClassMark value="SPECULATIVE" />
        </div>
      </div>
      <div>
        <p className="meta mb-3 text-mist">Conflicts settled by the record</p>
        {(a.conflicts ?? []).length === 0 ? (
          <p>None: no agent reading disagreed with the stored evidence.</p>
        ) : (
          <ul className="space-y-2">
            {(a.conflicts ?? []).slice(0, 5).map((c, i) => (
              <li key={i}>
                <span className="text-ivory">{c.subject}</span> — {c.resolution}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

function IdentitySkeleton() {
  return (
    <div className="mx-auto grid min-h-[min(calc(100vh-120px),58rem)] max-w-[1320px] items-center gap-14 lg:grid-cols-2" role="status" aria-label="Loading the identity">
      <div className="relative mx-auto grid aspect-square w-full max-w-[560px] place-items-center">
        <Specter size={220} presence={0.4} active />
      </div>
      <div className="space-y-4">
        <div className="skeleton h-3 w-48" />
        <div className="skeleton h-12 w-11/12" />
        <div className="skeleton h-12 w-8/12" />
        <div className="skeleton mt-6 h-4 w-10/12" />
        <div className="skeleton h-4 w-9/12" />
      </div>
    </div>
  );
}
