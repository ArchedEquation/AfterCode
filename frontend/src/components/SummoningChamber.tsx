"use client";

import { AnimatePresence, motion } from "motion/react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useState, type FormEvent } from "react";

import { Specter } from "@/components/Specter";
import { ApiError, apiPost, useApi } from "@/lib/api";
import { formatNumber, humanize, since, year } from "@/lib/format";
import type { Ghost, Health, Repository, Stage, Status } from "@/lib/types";

const ACTIVE = new Set(["queued", "ingesting", "analyzing"]);
const EXAMPLES = ["defunkt/dotjs", "mojombo/grit", "request/request"];
const AGENT_LABEL: Record<string, string> = {
  historian: "Historian",
  architect: "Architect",
  contributor_analyst: "Contributor Analyst",
  ambition_detector: "Ambition Detector",
  decision_archaeologist: "Decision Archaeologist",
  narrative_curator: "Narrative Curator",
  evidence_validator: "Evidence Validator",
  persona_curator: "Persona Curator",
};

export function SummoningChamber() {
  const router = useRouter();
  const repoId = useSearchParams().get("repo");
  const [url, setUrl] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [found, setFound] = useState<Repository | null>(null);

  const status = useApi<Status>(repoId ? `/repositories/${repoId}/status` : null, { pollMs: 1200, shouldPoll: (s) => s !== null && ACTIVE.has(s.status) });
  const repo = useApi<Repository>(repoId ? `/repositories/${repoId}` : null);
  // once it has manifested, the ghost introduces itself
  const manifested = useApi<Ghost>(repoId && status.data?.status === "ready" ? `/repositories/${repoId}/ghost` : null, {
    pollMs: 2500,
    shouldPoll: (g) => g?.persona_status === "composing",
  });
  const archive = useApi<Repository[]>("/repositories");
  const health = useApi<Health>("/health");

  async function begin(id: string, body: { force?: boolean } = {}) {
    await apiPost<Status>(`/repositories/${id}/ingest`, body);
    router.replace(`/?repo=${id}`);
    status.reload();
    repo.reload();
  }

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (!url.trim() || submitting) return;
    setSubmitting(true);
    setFormError(null);
    setFound(null);
    try {
      const registered = await apiPost<Repository>("/repositories", { url: url.trim() });
      if (registered.status === "ready") setFound(registered);
      else if (ACTIVE.has(registered.status)) router.replace(`/?repo=${registered.id}`);
      else await begin(registered.id);
    } catch (error) {
      setFormError(error instanceof ApiError ? error.message : "The summoning could not begin.");
    } finally {
      setSubmitting(false);
    }
  }

  const current = status.data;
  const stages = current?.stages ?? [];
  const done = stages.filter((s) => s.status === "completed").length;
  const running = stages.some((s) => s.status === "running");
  const presence = current ? (current.status === "ready" ? 1 : Math.min(0.95, 0.08 + (done + (running ? 0.5 : 0)) / 6.4)) : 0.42;
  const busy = Boolean(current && ACTIVE.has(current.status));
  const llm = health.data?.analysis.mode === "llm";

  return (
    <main className="relative mx-auto w-full max-w-[1440px] px-5 pb-24 sm:px-10">
      <header className="flex items-center justify-between py-7">
        <Link href="/" className="display text-[1.6rem] text-ivory">
          After<span className="italic text-teal">code</span>
        </Link>
        <p className="meta hidden text-fog sm:block">digital archaeology for abandoned software</p>
      </header>

      <section className="grid min-h-[min(calc(100vh-110px),62rem)] items-center gap-10 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]">
        <div className="relative z-10">
          <motion.p initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="meta text-teal">
            The Summoning Chamber
          </motion.p>
          <motion.h1 initial={{ opacity: 0, y: 18 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.9, delay: 0.1 }} className="display mt-5 text-[clamp(3rem,7.4vw,6.6rem)] text-ivory">
            Some software disappears.
            <span className="block italic text-teal">Its history shouldn’t.</span>
          </motion.h1>
          <motion.p initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay: 0.45 }} className="mt-7 max-w-xl text-[16px] leading-relaxed text-parchment">
            Name an abandoned repository. Aftercode exhumes its commits, discussions, releases and half-finished plans, reconstructs what it was and what it tried to become — and lets you question what remains, with every answer traced to its source.
          </motion.p>

          <motion.form initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.6 }} onSubmit={onSubmit} className="mt-12 max-w-2xl" noValidate>
            <label htmlFor="repo-url" className="meta text-mist">
              Repository to excavate
            </label>
            <div className="group mt-3 flex items-end gap-4 border-b border-linehi pb-2 transition focus-within:border-teal">
              <span className="code pb-2 text-[15px] text-teal">github.com /</span>
              <input
                id="repo-url"
                type="text"
                inputMode="url"
                autoComplete="off"
                spellCheck={false}
                maxLength={300}
                placeholder="owner/repository"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                aria-invalid={Boolean(formError)}
                aria-describedby={formError ? "form-error" : undefined}
                className="code min-w-0 flex-1 bg-transparent py-1.5 text-[clamp(1.1rem,2vw,1.45rem)] text-ivory placeholder:text-fog focus:outline-none"
              />
              <button type="submit" disabled={submitting || !url.trim()} className="display mb-0.5 text-[1.7rem] italic text-teal transition hover:text-cyan disabled:opacity-30">
                {submitting ? "calling…" : "summon →"}
              </button>
            </div>
            {formError && (
              <p id="form-error" role="alert" className="mt-3 text-[13.5px] text-rust">
                {formError}
              </p>
            )}
            <p className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2 text-[13px] text-fog">
              <span className="meta">or exhume</span>
              {EXAMPLES.map((name) => (
                <button key={name} type="button" onClick={() => setUrl(`https://github.com/${name}`)} className="code text-mist underline decoration-line underline-offset-4 hover:text-cyan hover:decoration-cyan">
                  {name}
                </button>
              ))}
            </p>
            <p className="meta mt-6 text-fog">
              {health.data ? (llm ? <span>investigators write with <span className="text-teal normal-case tracking-normal">{health.data.analysis.model}</span></span> : <span className="text-amber">no language model configured · evidence-only reconstruction</span>) : " "}
            </p>
          </motion.form>

          <AnimatePresence>
            {found && (
              <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} className="record mt-8 max-w-2xl p-6">
                <p className="meta text-teal">Already in the archive</p>
                <p className="display mt-2 text-[1.6rem] text-ivory">{found.ghost_name ?? found.full_name}</p>
                {found.ghost_name && <p className="code mt-1 text-[13px] text-mist">{found.full_name}</p>}
                {found.ghost_identity && <p className="mt-1 text-[14px] italic text-parchment">{found.ghost_identity}</p>}
                <div className="mt-5 flex flex-wrap gap-x-6 gap-y-2">
                  <Link href={`/ghost/${found.id}`} className="meta inline-flex items-center gap-2 text-teal hover:text-cyan">
                    <span className="h-px w-6 bg-current" /> Enter its archive
                  </Link>
                  <button type="button" onClick={() => begin(found.id, { force: true }).then(() => setFound(null))} className="meta text-mist hover:text-amber">
                    exhume it again
                  </button>
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </div>

        <div className="relative mx-auto grid aspect-square w-full max-w-[560px] place-items-center">
          <Strata busy={busy} />
          <Specter size={320} presence={presence} active={busy} className="relative max-w-[64%]" />
          {repo.data && repoId && (
            <p className="meta absolute bottom-6 left-1/2 -translate-x-1/2 whitespace-nowrap text-mist">
              {current?.status === "ready" ? "manifested" : busy ? "manifesting" : humanize(current?.status ?? "")} · {repo.data.full_name}
            </p>
          )}
        </div>
      </section>

      {repoId && (
        <section aria-live="polite" className="mt-6 grid gap-10 border-t border-line pt-12 lg:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)]">
          <div>
            <p className="meta text-teal">Excavation log</p>
            <h2 className="display mt-2 text-[2.2rem] text-ivory">{repo.data?.full_name ?? "…"}</h2>
            {status.error && !current ? (
              <p className="mt-6 text-[14px] text-rust">{status.error.message}</p>
            ) : !current ? (
              <p className="meta mt-6 text-fog">listening<span className="animate-caret">_</span></p>
            ) : (
              <ol className="mt-8">
                {current.stages.map((stage, index) => (
                  <Layer key={stage.key} stage={stage} depth={index} />
                ))}
              </ol>
            )}
          </div>
          {current && (
            <aside className="space-y-8">
              <div>
                <p className="meta text-mist">Investigators</p>
                {current.agents.length === 0 ? (
                  <p className="mt-3 text-[13px] text-fog">They begin once the evidence is gathered.</p>
                ) : (
                  <ul className="mt-3 divide-y divide-line border-y border-line">
                    {current.agents.map((agent) => (
                      <li key={agent.agent_name} className="flex items-center gap-3 py-2.5 text-[13.5px]">
                        <span className={`h-1.5 w-1.5 rotate-45 ${agent.status === "running" ? "animate-breathe bg-cyan" : agent.status === "completed" ? "bg-teal" : "bg-amber"}`} />
                        <span className="text-ivory">{AGENT_LABEL[agent.agent_name] ?? agent.agent_name}</span>
                        <span className="code ml-auto text-fog">{agent.status === "degraded" ? "fell back to evidence-only" : agent.mode === "llm" ? agent.model : "deterministic"}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
              {current.warnings.length > 0 && (
                <div>
                  <p className="meta text-amber">Incomplete records</p>
                  <ul className="mt-3 space-y-1.5 text-[13px] leading-relaxed text-parchment">
                    {current.warnings.map((w) => <li key={w}>{w}</li>)}
                  </ul>
                </div>
              )}
              {current.status === "ready" && (
                <div className="border border-teal/60 p-6">
                  <span className="meta text-teal">The ghost has manifested</span>
                  {manifested.data?.persona ? (
                    <>
                      <p className="display mt-2 text-[2.1rem] leading-tight text-ivory">{manifested.data.persona.ghost_name}</p>
                      <p className="mt-1 text-[14px] italic text-parchment">{manifested.data.persona.archetype}</p>
                      <blockquote className="mt-4 border-l-2 border-teal/50 pl-4">
                        <p className="statement text-[1.2rem] italic leading-snug text-ivory">“{manifested.data.persona.introduction}”</p>
                      </blockquote>
                    </>
                  ) : (
                    manifested.loading && <div className="skeleton mt-3 h-8 w-64" />
                  )}
                  <div className="mt-5 flex flex-wrap items-center gap-x-6 gap-y-2">
                    <Link href={`/ghost/${repoId}`} className="group meta inline-flex items-center gap-2 text-teal hover:text-cyan">
                      Meet {manifested.data?.persona?.ghost_name ?? "the ghost"} <span className="inline-block transition group-hover:translate-x-1">→</span>
                    </Link>
                    <Link href={`/ghost/${repoId}/seance`} className="meta text-parchment hover:text-cyan">
                      speak with it
                    </Link>
                    <Link href={`/ghost/${repoId}/archive`} className="meta text-parchment hover:text-cyan">
                      explore its history
                    </Link>
                  </div>
                </div>
              )}
              {current.status === "failed" && (
                <div className="border-l-2 border-rust bg-rust/[0.05] p-4">
                  <p className="text-[14px] text-ivory">{current.error}</p>
                  <button type="button" onClick={() => begin(repoId).catch((e) => setFormError(e instanceof ApiError ? e.message : "The summoning could not begin."))} className="meta mt-3 text-rust hover:text-ivory">
                    attempt the summoning again
                  </button>
                </div>
              )}
            </aside>
          )}
        </section>
      )}

      <Archive repositories={archive.data} failed={Boolean(archive.error)} />

      <footer className="meta mt-24 text-center text-fog">we don’t just read dead code — we uncover the lives behind it</footer>
    </main>
  );
}

function Layer({ stage, depth }: { stage: Stage; depth: number }) {
  const tone = stage.status === "completed" ? "border-teal/50" : stage.status === "running" ? "border-cyan" : stage.status === "failed" ? "border-rust" : "border-line";
  const seconds = stage.started_at && stage.finished_at ? ((Date.parse(stage.finished_at) - Date.parse(stage.started_at)) / 1000).toFixed(1) : null;
  return (
    <li className={`relative border-l-2 py-4 pl-6 ${tone}`} style={{ marginLeft: depth * 6 }}>
      {stage.status === "running" && (
        <span className="absolute inset-x-0 bottom-0 h-px overflow-hidden">
          <span className="absolute inset-y-0 w-1/4 animate-sweep bg-cyan/70" />
        </span>
      )}
      <div className="flex items-baseline gap-4">
        <span className={`code w-6 ${stage.status === "pending" ? "text-fog" : stage.status === "failed" ? "text-rust" : "text-teal"}`}>{String(depth + 1).padStart(2, "0")}</span>
        <span className={`flex-1 text-[15px] ${stage.status === "pending" ? "text-fog" : "text-ivory"}`}>
          {stage.label}
          {stage.status === "running" && <span className="animate-caret text-cyan">_</span>}
        </span>
        {seconds && <span className="code text-fog">{seconds}s</span>}
      </div>
      {stage.detail && <p className={`code mt-1.5 pl-10 leading-relaxed ${stage.status === "failed" ? "text-rust" : "text-mist"}`}>{stage.detail}</p>}
    </li>
  );
}

/** Sediment rings behind the ghost; they turn slowly while it is being recovered. */
function Strata({ busy }: { busy: boolean }) {
  return (
    <motion.svg aria-hidden viewBox="0 0 400 400" className="absolute inset-0 h-full w-full" animate={{ rotate: busy ? 360 : 0 }} transition={busy ? { duration: 140, repeat: Infinity, ease: "linear" } : { duration: 1 }}>
      {[188, 160, 132, 104].map((r, i) => (
        <circle key={r} cx="200" cy="200" r={r} fill="none" stroke={i === 0 ? "rgba(116,226,244,0.16)" : "rgba(237,231,217,0.06)"} strokeWidth="0.7" strokeDasharray={i % 2 ? "1 7" : "2 3"} />
      ))}
      {Array.from({ length: 60 }, (_, i) => {
        const a = (i / 60) * Math.PI * 2;
        const inner = i % 5 === 0 ? 180 : 184;
        return <line key={i} x1={(200 + Math.cos(a) * inner).toFixed(2)} y1={(200 + Math.sin(a) * inner).toFixed(2)} x2={(200 + Math.cos(a) * 188).toFixed(2)} y2={(200 + Math.sin(a) * 188).toFixed(2)} stroke="rgba(116,226,244,0.25)" strokeWidth="0.6" />;
      })}
    </motion.svg>
  );
}

function Archive({ repositories, failed }: { repositories: Repository[] | null; failed: boolean }) {
  if (failed) return <p className="mt-20 text-[13.5px] text-rust">The archive is not answering. Start the Aftercode API and reload this page.</p>;
  if (!repositories || repositories.length === 0) return null;
  return (
    <section className="mt-28">
      <div className="flex items-baseline justify-between gap-6 border-b border-line pb-4">
        <h2 className="display text-[2.6rem] text-ivory">The archive</h2>
        <p className="meta text-fog">{repositories.length} summoned</p>
      </div>
      <ol>
        {repositories.map((r, i) => {
          const ready = r.status === "ready";
          return (
            <motion.li key={r.id} initial={{ opacity: 0, y: 10 }} whileInView={{ opacity: 1, y: 0 }} viewport={{ once: true }} transition={{ delay: i * 0.05 }}>
              <Link href={ready ? `/ghost/${r.id}` : `/?repo=${r.id}`} className="group grid gap-x-8 gap-y-1 border-b border-line py-6 transition hover:bg-graphite/50 md:grid-cols-[4rem_minmax(0,1.1fr)_minmax(0,1.4fr)_auto]">
                <span className="code pt-2 text-fog">{String(i + 1).padStart(2, "0")}</span>
                <span>
                  {r.ghost_name ? (
                    <>
                      <span className="display block text-[1.8rem] leading-tight text-ivory transition group-hover:text-cyan">{r.ghost_name}</span>
                      <span className="code text-[12.5px] text-mist">{r.owner} / {r.name}</span>
                    </>
                  ) : (
                    <>
                      <span className="text-[13px] text-mist">{r.owner} / </span>
                      <span className="display text-[1.8rem] text-ivory transition group-hover:text-cyan">{r.name}</span>
                    </>
                  )}
                </span>
                <span className="self-center text-[14px] italic leading-snug text-parchment">{r.ghost_identity ?? r.description ?? "No description was left behind."}</span>
                <span className="meta self-center text-right text-fog">
                  <span className={ready ? "text-teal" : r.status === "failed" ? "text-rust" : "text-amber"}>{ready ? "at rest" : humanize(r.status)}</span>
                  <br />
                  {year(r.created_at)}–{year(r.last_commit_at)} · {formatNumber(r.stats.commits)} commits
                  {r.last_commit_at ? <><br />last commit {since(r.last_commit_at)}</> : null}
                </span>
              </Link>
            </motion.li>
          );
        })}
      </ol>
    </section>
  );
}
