"use client";

import type { ReactNode } from "react";

import { CitedText, sourcesOf } from "@/components/CitedText";
import { ShellMessage } from "@/components/shell/GhostShell";
import { useApi } from "@/lib/api";
import { AMBITION_ORDER, AMBITION_STATUS } from "@/lib/entities";
import { formatDate, formatNumber, humanize, year } from "@/lib/format";
import { useRepository } from "@/lib/repository";
import type { Ambitions, Claim, Contributor, Decisions, Ghost, Timeline } from "@/lib/types";

const CLASS_LABEL: Record<string, string> = { EXPLICIT: "Documented", INFERRED: "Inferred", SPECULATIVE: "Speculative" };

/**
 * The reconstruction as a dossier: everything the investigation established, with each finding's
 * classification and sources, laid out to be read on screen or printed. Sections without
 * findings are left out rather than filled.
 */
export default function ReportView() {
  const repo = useRepository();
  const ghost = useApi<Ghost>(`/repositories/${repo.id}/ghost`);
  const decisions = useApi<Decisions>(`/repositories/${repo.id}/decisions?limit=200`);
  const ambitions = useApi<Ambitions>(`/repositories/${repo.id}/ambitions?limit=200`);
  const timeline = useApi<Timeline>(`/repositories/${repo.id}/timeline?limit=1`);
  const people = useApi<Contributor[]>(`/repositories/${repo.id}/contributors?limit=25`);

  if (ghost.loading || decisions.loading || ambitions.loading || timeline.loading) {
    return (
      <div className="mx-auto max-w-4xl space-y-4" role="status" aria-label="Assembling the report">
        <div className="skeleton h-4 w-48" />
        <div className="skeleton h-16 w-3/4" />
        <div className="skeleton mt-10 h-72" />
      </div>
    );
  }
  if (!ghost.data) return <ShellMessage title="The report could not be assembled" body={ghost.error?.message ?? "The ghost profile is missing."} />;
  const g = ghost.data;
  const a = g.analysis;
  const stats = repo.stats;
  const contested = [
    ...(decisions.data?.items ?? []).filter((d) => d.claim?.contested).map((d) => ({ kind: "Decision", title: d.title, claim: d.claim! })),
    ...(ambitions.data?.items ?? []).filter((x) => x.claim?.contested).map((x) => ({ kind: "Ambition", title: x.title, claim: x.claim! })),
    ...g.attributes.filter((x) => x.claim?.contested).map((x) => ({ kind: "Identity", title: x.title, claim: x.claim! })),
  ];
  let section = 0;
  const next = () => String(++section).padStart(2, "0");

  return (
    <article className="mx-auto max-w-4xl text-parchment print:max-w-none">
      {/* cover */}
      <header className="border-b border-line pb-10">
        <div className="no-print mb-10 flex flex-wrap gap-x-6 gap-y-2">
          <button type="button" onClick={() => window.print()} className="meta inline-flex items-center gap-2 border border-teal/60 px-4 py-2.5 text-teal hover:bg-teal/10">
            Print or save as PDF
          </button>
          <a href={`/api/repositories/${repo.id}/report`} download className="meta inline-flex items-center gap-2 border border-line px-4 py-2.5 text-mist hover:border-cyan hover:text-cyan">
            Download as Markdown
          </a>
        </div>
        <p className="meta text-teal">Aftercode · Digital Legacy Report</p>
        <h1 className="display mt-4 text-[clamp(2.6rem,6vw,4.6rem)] text-ivory">{g.persona ? g.persona.ghost_name : repo.full_name}</h1>
        {g.persona && <p className="code mt-2 text-[14px] text-mist">the ghost of {repo.full_name}</p>}
        <p className="statement mt-4 text-[1.5rem] italic text-parchment">{g.identity}</p>
        <dl className="mt-8 grid grid-cols-2 gap-x-8 gap-y-3 text-[13px] sm:grid-cols-4">
          <Fact label="period">{year(repo.created_at)} – {year(repo.last_commit_at)}</Fact>
          <Fact label="investigated">{formatDate(repo.ingested_at)}</Fact>
          <Fact label="method">{a.mode === "llm" ? `language model (${a.model})` : a.mode === "mixed" ? `mixed (${a.model})` : "evidence-only"}</Fact>
          <Fact label="source">{repo.repository_url.replace("https://", "")}</Fact>
        </dl>
        <p className="mt-8 max-w-3xl text-[13.5px] leading-relaxed">
          <span className="text-ivory">How to read this report.</span> Documented findings are stated directly by a cited record. Inferred findings are derived from several records, with the reasoning given. Speculative items are hypotheses and are never presented as fact. Every citation was checked to resolve to a stored record of this repository — which confirms the source exists, not that it proves the claim. {formatNumber(a.excluded_findings ?? 0)} findings with no resolvable source were excluded.
        </p>
      </header>

      {g.persona && (
        <Section number={next()} title="The ghost">
          <div className="space-y-6 text-[14px] leading-relaxed">
            <p>
              <span className="statement text-[1.3rem] text-ivory">{g.persona.ghost_name}</span>
              {g.persona.alias && <span className="code ml-2 text-mist">“{g.persona.alias}”</span>}
              <span className="ml-2 italic text-parchment">— {g.persona.archetype}</span>
            </p>
            <blockquote className="border-l-2 border-linehi pl-4 italic text-ivory">“{g.persona.introduction}”</blockquote>
            <p className="text-mist">
              {g.persona.name_meaning} The character is a creative interpretation of the record, not a portrait of anyone who worked on the project; each trait is marked documented, inferred or interpretation.
            </p>
            <CitedText text={g.persona.self_introduction} sources={g.citations} />
            <div className="grid gap-6 sm:grid-cols-2">
              {(
                [
                  ["Temperament", g.persona.temperament],
                  ["Recurring obsessions", g.persona.obsessions],
                  ["Technical strengths", g.persona.strengths],
                  ["Historical weaknesses", g.persona.weaknesses],
                ] as const
              ).map(([title, traits]) =>
                traits.length > 0 ? (
                  <div key={title}>
                    <p className="meta mb-2 text-mist">{title}</p>
                    <ul className="space-y-1.5">
                      {traits.map((t) => (
                        <li key={t.label}>
                          <span className="text-ivory">{t.label}</span> <span className="meta text-fog">· {t.basis}</span> — <CitedText as="span" text={t.explanation} sources={g.citations} />
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null,
              )}
            </div>
            <p>
              <span className="text-ivory">How it speaks.</span> {g.persona.communication_style} <span className="text-ivory">Signature:</span> <span className="italic">“{g.persona.signature_expression}”</span>
            </p>
            <div>
              <p className="meta mb-2 text-mist">Defining moments</p>
              <ul className="space-y-2">
                {(
                  [
                    ["Greatest achievement", g.persona.greatest_achievement],
                    ["Most significant challenge", g.persona.significant_challenge],
                    ["Most interesting turning point", g.persona.turning_point],
                    ["Most surprising discovery", g.persona.surprising_discovery],
                    ["Unfinished ambition", g.persona.unfinished_ambition],
                    ["Defining characteristic", g.persona.defining_characteristic],
                  ] as const
                ).map(([title, fact]) => (
                  <li key={title}>
                    <span className="text-ivory">{title}:</span>{" "}
                    {fact.text ? (
                      <>
                        <span className="italic">{fact.title}</span> — <CitedText as="span" text={fact.text} sources={g.citations} />
                      </>
                    ) : (
                      <span className="text-fog">not established by the record.</span>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </Section>
      )}

      <Section number={next()} title="Overview">
        <table className="w-full border-collapse text-[13.5px]">
          <tbody>
            {[
              ["Commits examined", stats.commits],
              ["Issues", stats.issues],
              ["Pull requests", stats.pull_requests],
              ["Releases and tags", stats.releases],
              ["Contributors", stats.contributors],
              ["Evidence records", stats.evidence],
              ["Documented links between records", stats.relationships],
              ["Stars / forks on GitHub", `${formatNumber(repo.github.stargazers_count)} / ${formatNumber(repo.github.forks_count)}`],
            ].map(([label, value]) => (
              <tr key={String(label)} className="border-b border-line/70">
                <td className="py-2 pr-6 text-mist">{label}</td>
                <td className="code py-2 text-ivory">{typeof value === "number" ? formatNumber(value) : value ?? "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Section>

      {g.attributes.length > 0 && (
        <Section number={next()} title="Identity">
          <div className="space-y-7">
            {g.attributes.map((attribute) => (
              <Finding key={attribute.key} title={attribute.title} claim={attribute.claim}>
                <CitedText text={attribute.text} sources={sourcesOf(attribute.claim)} />
              </Finding>
            ))}
          </div>
        </Section>
      )}

      {g.biography && (
        <Section number={next()} title="Biography">
          <CitedText text={g.biography} sources={g.citations} className="prose-body text-[15px] leading-[1.8]" />
        </Section>
      )}

      {(timeline.data?.milestones.length ?? 0) > 0 && (
        <Section number={next()} title="Timeline of milestones">
          <div className="space-y-5">
            {timeline.data!.milestones.map((m) => (
              <Finding key={m.id} title={`${formatDate(m.date)}${m.end_date ? ` → ${formatDate(m.end_date)}` : ""} · ${m.title}`} claim={m.claim}>
                <CitedText text={m.description} sources={sourcesOf(m.claim)} />
                {m.interpretation && <p className="mt-1 italic text-mist">Interpretation: {m.interpretation}</p>}
              </Finding>
            ))}
          </div>
        </Section>
      )}

      {g.architecture.summary && (
        <Section number={next()} title="Architecture and its evolution">
          <p className="text-[14.5px] leading-relaxed">{g.architecture.summary}</p>
          {[...(g.architecture.patterns ?? []), ...(g.architecture.evolution ?? []), ...(g.architecture.coupling ?? [])].length > 0 && (
            <div className="mt-5 space-y-4">
              {[...(g.architecture.patterns ?? []), ...(g.architecture.evolution ?? []), ...(g.architecture.coupling ?? [])].map((item, i) => (
                <Finding key={i} title={`${item.date ? `${item.date} · ` : ""}${item.title}`} claim={item.claim ?? null}>
                  <CitedText text={item.description ?? ""} sources={sourcesOf(item.claim)} />
                </Finding>
              ))}
            </div>
          )}
        </Section>
      )}

      {(decisions.data?.items.length ?? 0) > 0 && (
        <Section number={next()} title="Engineering decisions">
          <div className="space-y-9">
            {decisions.data!.items.map((d) => (
              <Finding key={d.id} title={d.title} claim={d.claim} meta={`${humanize(d.decision_type)} · ${d.explicit_or_inferred} · ${d.decided_at ? formatDate(d.decided_at) : "undated"}`}>
                <dl className="grid gap-x-6 gap-y-2 text-[13.5px] sm:grid-cols-[9rem_1fr]">
                  <dt className="text-mist">Context</dt>
                  <dd><CitedText text={d.problem_context} sources={sourcesOf(d.claim)} /></dd>
                  <dt className="text-mist">Decision</dt>
                  <dd><CitedText text={d.decision_summary} sources={sourcesOf(d.claim)} /></dd>
                  {d.alternatives.length > 0 && (
                    <>
                      <dt className="text-mist">Alternatives</dt>
                      <dd>{d.alternatives.map((alt) => `${alt.name} (${alt.status})`).join("; ")}</dd>
                    </>
                  )}
                  <dt className="text-mist">Implementation</dt>
                  <dd>{d.observed_implementation}</dd>
                  <dt className="text-mist">Known outcome</dt>
                  <dd><CitedText text={d.outcome} sources={sourcesOf(d.claim)} /></dd>
                </dl>
              </Finding>
            ))}
          </div>
        </Section>
      )}

      {g.contributors.summary && (
        <Section number={next()} title="Contributors">
          <p className="text-[14.5px] leading-relaxed">{g.contributors.summary}</p>
          {(people.data?.length ?? 0) > 0 && (
            <table className="mt-5 w-full border-collapse text-[13px]">
              <thead>
                <tr className="border-b border-line text-left">
                  <th className="meta py-2 font-normal text-fog">contributor</th>
                  <th className="meta py-2 text-right font-normal text-fog">commits</th>
                  <th className="meta py-2 pl-6 font-normal text-fog">active</th>
                </tr>
              </thead>
              <tbody>
                {people.data!.filter((p) => p.commit_count > 0).slice(0, 20).map((p) => (
                  <tr key={p.id} className="border-b border-line/60">
                    <td className="py-1.5 text-ivory">{p.display_name}{p.github_login ? <span className="text-fog"> @{p.github_login}</span> : null}</td>
                    <td className="code py-1.5 text-right">{p.commit_count}</td>
                    <td className="code py-1.5 pl-6 text-mist">{formatDate(p.first_activity_at)} – {formatDate(p.last_activity_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <p className="mt-3 text-[12.5px] text-mist">Recorded activity only. No motives or circumstances are inferred.</p>
        </Section>
      )}

      {(ambitions.data?.items.length ?? 0) > 0 && (
        <Section number={next()} title="Lost ambitions">
          {ambitions.data!.summary && <p className="mb-6 text-[14.5px] leading-relaxed">{ambitions.data!.summary}</p>}
          {AMBITION_ORDER.map((status) => {
            const items = ambitions.data!.items.filter((x) => x.status === status);
            if (items.length === 0) return null;
            return (
              <div key={status} className="mb-7">
                <h3 className="statement text-[1.2rem] text-ivory">{AMBITION_STATUS[status].label} <span className="code text-[12px] text-fog">· {items.length}</span></h3>
                <p className="mb-3 text-[12.5px] text-mist">{AMBITION_STATUS[status].note}</p>
                <div className="space-y-4">
                  {items.map((x) => (
                    <Finding key={x.id} title={x.title} claim={x.claim}>
                      <CitedText text={x.description} sources={sourcesOf(x.claim)} />
                    </Finding>
                  ))}
                </div>
              </div>
            );
          })}
        </Section>
      )}

      <Section number={next()} title="Contradictions and uncertainties">
        <div className="space-y-6 text-[14px] leading-relaxed">
          <div>
            <h3 className="statement text-[1.15rem] text-ivory">Settled by the record</h3>
            {(a.conflicts ?? []).length === 0 ? (
              <p className="text-mist">No agent reading disagreed with the stored evidence.</p>
            ) : (
              <ul className="mt-2 list-disc space-y-1 pl-5">
                {(a.conflicts ?? []).map((c, i) => (
                  <li key={i}>
                    <span className="text-ivory">{c.subject}</span>: the agent said “{c.agent_value}”, the records show “{c.evidence_value}” — {c.resolution}.
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div>
            <h3 className="statement text-[1.15rem] text-ivory">Findings with disagreeing records</h3>
            {contested.length === 0 ? (
              <p className="text-mist">No stored finding has a record that contradicts it.</p>
            ) : (
              <ul className="mt-2 list-disc space-y-1 pl-5">
                {contested.map((c, i) => (
                  <li key={i}>
                    {c.kind}: <span className="text-ivory">{c.title}</span> — {c.claim.evidence.filter((e) => e.relationship === "contradicts").map((e) => e.key).join(", ")}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </Section>

      <footer className="mt-16 border-t border-line pt-6 text-center">
        <p className="meta text-fog">Generated by Aftercode · some software disappears; its history shouldn’t</p>
      </footer>
    </article>
  );
}

function Section({ number, title, children }: { number: string; title: string; children: ReactNode }) {
  return (
    <section className="mt-14 break-inside-avoid-page">
      <p className="code text-teal">{number}</p>
      <h2 className="display mt-1 border-b border-line pb-3 text-[2rem] text-ivory">{title}</h2>
      <div className="mt-6">{children}</div>
    </section>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <dt className="meta text-fog">{label}</dt>
      <dd className="mt-1 text-ivory">{children}</dd>
    </div>
  );
}

/** A finding with its classification and numbered sources (URLs printed for paper readers). */
function Finding({ title, claim, meta, children }: { title: string; claim: Claim | null | undefined; meta?: string; children: ReactNode }) {
  return (
    <div className="break-inside-avoid">
      <h3 className="text-[15px] font-medium text-ivory">{title}</h3>
      {meta && <p className="meta mt-1 text-fog">{meta}</p>}
      <div className="mt-1.5 text-[14px] leading-relaxed">{children}</div>
      {claim && (
        <div className="mt-2 text-[12px] text-mist">
          <span className={claim.classification === "EXPLICIT" ? "text-teal" : claim.classification === "INFERRED" ? "text-amber" : "text-violet"}>{CLASS_LABEL[claim.classification] ?? claim.classification}</span>
          {claim.contested && <span className="text-rust"> · contested</span>}
          {claim.reasoning && <span> · {claim.reasoning}</span>}
          {claim.evidence.length > 0 && (
            <ol className="mt-1 space-y-0.5">
              {claim.evidence.slice(0, 6).map((e, i) => (
                <li key={`${e.id}-${e.relationship}`} className="code text-[11px]">
                  [{i + 1}] {e.relationship === "contradicts" ? "contradicts · " : ""}
                  <a href={e.url} className="text-parchment underline decoration-line underline-offset-2 hover:text-cyan">{e.key}</a>
                  <span className="hidden print:inline"> — {e.url}</span>
                </li>
              ))}
              {claim.evidence.length > 6 && <li className="code text-[11px]">+ {claim.evidence.length - 6} more</li>}
            </ol>
          )}
        </div>
      )}
    </div>
  );
}
