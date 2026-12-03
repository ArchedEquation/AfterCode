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
import { AMBITION_ORDER, AMBITION_STATUS, COLORS } from "@/lib/entities";
import { formatDate, humanize } from "@/lib/format";
import { graphHref, useRepository } from "@/lib/repository";
import type { Ambition, Ambitions, Decisions, Evidence } from "@/lib/types";

const ORIGIN: Record<string, string> = {
  readme_roadmap: "README roadmap",
  documentation: "documentation",
  todo_comment: "TODO comment in code",
  issue: "feature request",
  unmerged_pull_request: "unmerged pull request",
  milestone: "GitHub milestone",
  partial_implementation: "unfinished code",
};

/** The earliest record that states an ambition: its date of record. */
function statedOn(ambition: Ambition): string | null {
  const dates = (ambition.claim?.evidence ?? [])
    .filter((e) => e.relationship !== "contradicts" && e.occurred_at)
    .map((e) => e.occurred_at as string)
    .sort();
  return dates[0] ?? null;
}

export default function LostAmbitionsView() {
  const repo = useRepository();
  const params = useSearchParams();
  const ambitions = useApi<Ambitions>(`/repositories/${repo.id}/ambitions?limit=200`);
  const decisions = useApi<Decisions>(`/repositories/${repo.id}/decisions?limit=200`);
  const [status, setStatus] = useState<string | null>(null);
  const [chosen, setChosen] = useState<string | null>(params.get("select"));

  const grouped = useMemo(() => {
    const items = ambitions.data?.items ?? [];
    return AMBITION_ORDER.map((key) => ({ key, items: items.filter((a) => a.status === key).sort((a, b) => (statedOn(a) ?? "9").localeCompare(statedOn(b) ?? "9")) })).filter((g) => g.items.length > 0);
  }, [ambitions.data]);

  if (ambitions.loading) return <AmbitionsSkeleton />;
  if (ambitions.error || !ambitions.data) return <ShellMessage title="The plans could not be read" body={ambitions.error?.message ?? "No ambitions were returned."} />;
  const data = ambitions.data;
  if (data.items.length === 0) {
    return <ShellMessage title="No unfinished plans were found" body="No roadmap, feature request, unmerged pull request, milestone or code marker was recovered for this repository." />;
  }
  const total = data.items.length;
  const visibleGroups = grouped.filter((g) => !status || g.key === status);
  const active = data.items.find((a) => a.id === chosen) ?? visibleGroups[0]?.items[0] ?? data.items[0];
  const unfinished = data.items.filter((a) => a.status !== "completed").length;

  return (
    <div className="mx-auto max-w-[1400px]">
      <PageOpening eyebrow="Lost Ambitions" title={<>What it meant <span className="italic text-parchment">to become</span></>}>
        {data.summary || `${total} plans recovered from roadmaps, requests, unmerged work and the code itself.`} {unfinished} of them are not recorded as finished. These are plans as the records state them — not guesses at what anyone intended, and not predictions.
      </PageOpening>

      {/* status distribution */}
      <section aria-label="Plans by recorded status" className="mb-14">
        <div className="flex h-16 w-full gap-px overflow-hidden border border-line bg-line">
          {AMBITION_ORDER.map((key) => {
            const count = data.by_status[key] ?? 0;
            if (!count) return null;
            const meta = AMBITION_STATUS[key];
            const on = status === key;
            return (
              <button
                key={key}
                type="button"
                aria-pressed={on}
                onClick={() => setStatus(on ? null : key)}
                className={`group relative flex min-w-[5.5rem] items-end justify-between gap-2 overflow-hidden px-3 pb-2.5 text-left transition ${on ? "bg-slate" : status ? "bg-abyss opacity-55 hover:opacity-100" : "bg-abyss hover:bg-graphite"}`}
                style={{ flexGrow: count }}
              >
                <span className="absolute inset-x-0 top-0 h-[3px]" style={{ background: COLORS.violet, opacity: meta.fill < 0 ? 0.25 : 0.25 + meta.fill * 0.75 }} />
                <span>
                  <span className="meta block text-[10px] text-fog">{meta.label}</span>
                  <span className="statement text-[1.35rem] leading-none text-ivory">{count}</span>
                </span>
                <EntityGlyph shape="partial" color={COLORS.violet} size={18} fill={meta.fill} />
              </button>
            );
          })}
        </div>
        <p className="meta mt-2 text-fog">select a status to filter · the arc fills as far as the record shows the work got</p>
      </section>

      <div className="grid gap-12 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
        {/* archive */}
        <div className="space-y-12">
          {visibleGroups.map((group) => {
            const meta = AMBITION_STATUS[group.key];
            return (
              <section key={group.key}>
                <header className="flex items-baseline gap-3 border-b border-line pb-3">
                  <EntityGlyph shape="partial" color={COLORS.violet} size={14} fill={meta.fill} />
                  <h2 className="statement text-[1.35rem] text-ivory">{meta.label}</h2>
                  <span className="code text-fog">{group.items.length}</span>
                  <span className="ml-auto hidden text-[12.5px] text-mist sm:block">{meta.note}</span>
                </header>
                <ol>
                  {group.items.map((ambition) => {
                    const on = ambition.id === active.id;
                    const date = statedOn(ambition);
                    return (
                      <li key={ambition.id}>
                        <button
                          type="button"
                          onClick={() => setChosen(ambition.id)}
                          aria-current={on ? "true" : undefined}
                          className={`group grid w-full grid-cols-[4.2rem_minmax(0,1fr)] gap-4 border-b border-line/50 py-3.5 text-left transition ${on ? "bg-violet/[0.07]" : "hover:bg-graphite/60"}`}
                        >
                          <span className="code pl-2 pt-0.5 text-fog">{date ? date.slice(0, 7) : "—"}</span>
                          <span className="min-w-0 pr-2">
                            <span className={`block text-[14px] leading-snug ${on ? "text-ivory" : "text-parchment group-hover:text-ivory"}`}>{ambition.title}</span>
                            <span className="meta mt-1 block text-fog">
                              {ORIGIN[ambition.origin] ?? humanize(ambition.origin)}
                              {ambition.related_code.length ? ` · ${ambition.related_code.length} file${ambition.related_code.length > 1 ? "s" : ""}` : ""}
                            </span>
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ol>
              </section>
            );
          })}
        </div>

        {/* detail */}
        <div className="lg:sticky lg:top-[92px] lg:max-h-[calc(100vh-110px)] lg:self-start lg:overflow-y-auto quiet-scroll">
          <AnimatePresence mode="wait">
            <Detail key={active.id} ambition={active} repoId={repo.id} repositoryUrl={repo.repository_url} branch={repo.default_branch} decisions={decisions.data} />
          </AnimatePresence>
        </div>
      </div>
    </div>
  );
}

function Detail({ ambition, repoId, repositoryUrl, branch, decisions }: { ambition: Ambition; repoId: string; repositoryUrl: string; branch: string | null; decisions: Decisions | null }) {
  const meta = AMBITION_STATUS[ambition.status] ?? AMBITION_STATUS.unverified;
  const evidence = ambition.claim?.evidence ?? [];
  const stated = evidence.filter((e) => e.relationship === "proposes" || e.relationship === "supports");
  const work = evidence.filter((e) => e.relationship === "implements");
  const against = evidence.filter((e) => e.relationship === "contradicts");
  const origin = stated[0];
  const keys = new Set(evidence.map((e) => e.key));
  const related = (decisions?.items ?? []).filter((d) => d.claim?.evidence.some((e) => keys.has(e.key)));
  const question = encodeURIComponent(`What do the records say about the plan "${ambition.title}"? Was it ever finished?`);

  return (
    <motion.article initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -8 }} transition={{ duration: 0.3 }} className="record p-7">
      <div className="flex items-center gap-4">
        <EntityGlyph shape="partial" color={COLORS.violet} size={44} fill={meta.fill} />
        <div>
          <p className="meta text-violet">{meta.label}</p>
          <p className="text-[12.5px] text-mist">{meta.note}</p>
        </div>
      </div>
      <h2 className="display mt-5 text-[clamp(1.8rem,3vw,2.6rem)] text-ivory">{ambition.title}</h2>
      <CitedText text={ambition.description} sources={sourcesOf(ambition.claim)} className="mt-3 text-[15px] leading-relaxed text-parchment" />
      <p className="meta mt-3 text-fog">
        first stated in {ORIGIN[ambition.origin] ?? humanize(ambition.origin)}
        {statedOn(ambition) ? ` · ${formatDate(statedOn(ambition))}` : ""}
      </p>

      <section className="mt-7 border-t border-line pt-5">
        <p className="meta mb-3 text-mist">Why it is classified this way</p>
        <div className="space-y-2.5 text-[13.5px] leading-relaxed text-parchment">
          <p>
            Marked <span className="text-violet">{meta.label.toLowerCase()}</span>: {meta.note}.
            {ambition.status === "unverified" ? " A closed request is not assumed to be done: only a resolving commit or merged pull request counts." : ""}
          </p>
          {ambition.claim?.reasoning && <p className="text-mist">Reasoning — {ambition.claim.reasoning}</p>}
          {ambition.claim && (
            <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5">
              <ClassMark value={ambition.claim.classification} />
              <span className={`meta ${ambition.claim.contested ? "text-rust" : "text-mist"}`}>{basisText(ambition.claim)}</span>
              <ConfidenceNote value={ambition.confidence} />
            </div>
          )}
        </div>
      </section>

      <Group title="Where it was stated" items={stated} empty="No stating record was linked." />
      {work.length > 0 && <Group title="Work on it" items={work} />}
      {against.length > 0 && <Group title="Records that disagree" items={against} tone="rust" />}

      {ambition.related_code.length > 0 && (
        <section className="mt-7">
          <p className="meta mb-3 text-mist">Code it touches</p>
          <ul className="space-y-1">
            {ambition.related_code.map((path) => (
              <li key={path}>
                {branch ? (
                  <a href={`${repositoryUrl}/blob/${branch}/${path}`} target="_blank" rel="noopener noreferrer" className="code text-parchment hover:text-cyan">
                    {path} ↗
                  </a>
                ) : (
                  <span className="code text-parchment">{path}</span>
                )}
              </li>
            ))}
          </ul>
          <p className="mt-2 text-[12px] text-fog">Paths as they stand at the last commit.</p>
        </section>
      )}

      {related.length > 0 && (
        <section className="mt-7">
          <p className="meta mb-3 text-mist">Decisions that share a cited record</p>
          <ul className="space-y-2">
            {related.map((d) => (
              <li key={d.id}>
                <Link href={`/ghost/${repoId}/decisions?select=${d.id}`} className="flex items-center gap-2.5 text-[13.5px] text-parchment hover:text-cyan">
                  <EntityGlyph shape="hex" color={COLORS.amber} size={13} />
                  {d.title}
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      <div className="mt-8 flex flex-wrap gap-x-6 gap-y-2 border-t border-line pt-5">
        {origin && (
          <a href={origin.url} target="_blank" rel="noopener noreferrer" className="meta inline-flex items-center gap-2 text-teal hover:text-cyan">
            <span className="h-px w-6 bg-current" /> Open the original source ↗
          </a>
        )}
        <Link href={graphHref(repoId, `a:${ambition.id}`)} className="meta inline-flex items-center gap-2 text-teal hover:text-cyan">
          <span className="h-px w-6 bg-current" /> Explore it in the Living Memory
        </Link>
        <Link href={`/ghost/${repoId}/seance?q=${question}`} className="meta inline-flex items-center gap-2 text-mist hover:text-cyan">
          <span className="h-px w-6 bg-current" /> Ask the ghost
        </Link>
        {ambition.status !== "completed" && (
          <Link href={`/ghost/${repoId}/whatif?anchor=${encodeURIComponent(`ambition:${ambition.id}`)}`} className="meta inline-flex items-center gap-2 text-violet hover:text-cyan">
            <span className="h-px w-6 bg-current" /> What if it had shipped?
          </Link>
        )}
      </div>
    </motion.article>
  );
}

function Group({ title, items, empty, tone }: { title: string; items: Evidence[]; empty?: string; tone?: "rust" }) {
  return (
    <section className="mt-7">
      <p className={`meta mb-3 ${tone === "rust" ? "text-rust" : "text-mist"}`}>
        {title} {items.length > 0 && <span className="text-fog">· {items.length}</span>}
      </p>
      {items.length === 0 ? (
        <p className="text-[13px] text-fog">{empty}</p>
      ) : (
        <ul className="space-y-3">
          {items.map((item) => (
            <SourceRow key={`${item.id}-${item.relationship}`} item={item} />
          ))}
        </ul>
      )}
    </section>
  );
}

function AmbitionsSkeleton() {
  return (
    <div className="mx-auto max-w-[1400px] space-y-8" role="status" aria-label="Loading ambitions">
      <div className="skeleton h-16 w-2/3" />
      <div className="skeleton h-16" />
      <div className="grid gap-12 lg:grid-cols-2">
        <div className="space-y-3">{Array.from({ length: 8 }, (_, i) => <div key={i} className="skeleton h-12" />)}</div>
        <div className="skeleton h-[28rem]" />
      </div>
    </div>
  );
}
