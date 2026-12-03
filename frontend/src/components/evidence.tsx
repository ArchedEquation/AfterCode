"use client";

import { AnimatePresence, motion } from "motion/react";
import Link from "next/link";
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";

import { EntityGlyph } from "@/components/EntityGlyph";
import { entityOfSource } from "@/lib/entities";
import { formatDate } from "@/lib/format";
import { RepositoryContext, graphHref } from "@/lib/repository";
import type { Claim, Evidence } from "@/lib/types";

/* ------------------------------------------------------------------ vocabulary */

const CLASS: Record<string, { label: string; tone: string; mark: ReactNode; meaning: string }> = {
  EXPLICIT: {
    label: "Documented",
    tone: "text-teal",
    mark: <span className="inline-block h-[7px] w-[7px] rotate-45 bg-current" />,
    meaning: "A cited record states this directly.",
  },
  INFERRED: {
    label: "Inferred",
    tone: "text-amber",
    mark: <span className="inline-block h-[7px] w-[7px] rotate-45 border border-current" />,
    meaning: "Derived from several records; the reasoning is given.",
  },
  SPECULATIVE: {
    label: "Speculative",
    tone: "text-violet",
    mark: <span className="inline-block h-[7px] w-[7px] rounded-full border border-dashed border-current" />,
    meaning: "A hypothesis the records do not establish.",
  },
  UNVERIFIED: {
    label: "Unverified",
    tone: "text-fog",
    mark: <span className="inline-block h-[7px] w-[7px] border border-dotted border-current" />,
    meaning: "States a detail that no cited record backs.",
  },
  CONTRADICTED: {
    label: "Contradicted",
    tone: "text-rust",
    mark: <span className="relative inline-block h-[7px] w-[7px] rotate-45 border border-current"><span className="absolute inset-x-[-2px] top-1/2 h-px -rotate-90 bg-current" /></span>,
    meaning: "A cited record disagrees with a finding behind this.",
  },
};

const RELATION_HEADING: Record<string, string> = {
  supports: "Records that support it",
  discussed_in: "Where it was discussed",
  implements: "Where it was carried out",
  proposes: "Where it was stated",
  contradicts: "Records that disagree",
};
const RELATION_ORDER = ["proposes", "discussed_in", "implements", "supports", "contradicts"];

/** Fact, inference or hypothesis - shown by shape as well as colour. */
export function ClassMark({ value, withMeaning = false }: { value: string; withMeaning?: boolean }) {
  const entry = CLASS[value.toUpperCase()] ?? CLASS.SPECULATIVE;
  return (
    <span className={`inline-flex items-center gap-2 ${entry.tone}`} title={entry.meaning}>
      {entry.mark}
      <span className="meta">{entry.label}</span>
      {withMeaning && <span className="text-[12px] normal-case tracking-normal text-mist">— {entry.meaning}</span>}
    </span>
  );
}

/**
 * What the deterministic check actually established. It never says "verified":
 * a citation resolving to a stored record is not the same as the record proving the claim.
 */
export function basisText(claim: Claim): string {
  const supporting = claim.evidence.filter((e) => e.relationship !== "contradicts").length;
  const against = claim.evidence.length - supporting;
  const parts = [`${supporting} ${supporting === 1 ? "record" : "records"} cited`];
  if (against) parts.push(`${against} ${against === 1 ? "disagrees" : "disagree"}`);
  if (claim.status === "unverified") parts.push("classification rule not met");
  return parts.join(" · ");
}

/** The investigator's own estimate, stated in words. It is not a measured probability. */
export function ConfidenceNote({ value }: { value: number }) {
  const word = value >= 0.8 ? "high" : value >= 0.55 ? "moderate" : "low";
  return (
    <span className="meta text-fog" title={`The investigating agent rated its own confidence ${value.toFixed(2)} on a 0–1 scale. This is an estimate, not a measurement.`}>
      investigator confidence · <span className="text-parchment">{word}</span>
    </span>
  );
}

export function ClaimLine({ claim }: { claim: Claim }) {
  return (
    <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5">
      <ClassMark value={claim.classification} />
      <span className={`meta ${claim.contested ? "text-rust" : "text-mist"}`}>{basisText(claim)}</span>
      <ConfidenceNote value={claim.confidence} />
    </div>
  );
}

/* ---------------------------------------------------------------------- sources */

/** One source record: what it is, when, who, the excerpt, and the way to the original. */
export function SourceRow({ item, defaultOpen = false, onNavigate, className = "" }: { item: Evidence; defaultOpen?: boolean; onNavigate?: () => void; className?: string }) {
  const repo = useContext(RepositoryContext);
  const [open, setOpen] = useState(defaultOpen);
  const style = entityOfSource(item.source_type);
  const against = item.relationship === "contradicts";
  return (
    <li className={`border-l-2 pl-3.5 ${against ? "border-rust/70" : "border-line"} ${className}`}>
      <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} className="group flex w-full items-start gap-3 text-left">
        <EntityGlyph shape={style.shape} color={against ? "#e08c5e" : style.color} size={14} className="mt-[3px] shrink-0" />
        <span className="min-w-0 flex-1">
          <span className="block text-[13.5px] leading-snug text-ivory group-hover:text-cyan">{item.title || item.key}</span>
          <span className="meta mt-1 block text-fog">
            {style.label} · {formatDate(item.occurred_at)}
            {item.actor ? ` · ${item.actor}` : ""}
          </span>
        </span>
        <span className={`code mt-0.5 text-fog transition-transform ${open ? "rotate-90" : ""}`}>›</span>
      </button>
      <AnimatePresence initial={false}>
        {open && (
          <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: "auto", opacity: 1 }} exit={{ height: 0, opacity: 0 }} className="overflow-hidden">
            {item.note && <p className="mt-2 text-[12.5px] italic text-mist">{item.note}</p>}
            {item.excerpt && (
              <blockquote className="code quiet-scroll mt-2.5 max-h-52 overflow-y-auto whitespace-pre-wrap break-words bg-ink/60 p-3 leading-relaxed text-parchment">
                {item.excerpt}
              </blockquote>
            )}
            <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-1">
              <a href={item.url} target="_blank" rel="noopener noreferrer" className="meta text-teal hover:text-cyan">
                Original source ↗
              </a>
              {repo && (
                <Link href={graphHref(repo.id, `key:${item.key}`)} onClick={onNavigate} className="meta text-mist hover:text-cyan">
                  Locate in the Living Memory →
                </Link>
              )}
              <span className="code truncate text-fog" title={item.key}>{item.key}</span>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </li>
  );
}

/** Sources grouped by the part they play: stated in, discussed in, carried out by, disagrees. */
export function SourceGroups({ evidence, openFirst = false, onNavigate }: { evidence: Evidence[]; openFirst?: boolean; onNavigate?: () => void }) {
  const groups = useMemo(() => {
    const map = new Map<string, Evidence[]>();
    for (const item of evidence) {
      const key = item.relationship ?? "supports";
      map.set(key, [...(map.get(key) ?? []), item]);
    }
    return [...map.entries()].sort((a, b) => RELATION_ORDER.indexOf(a[0]) - RELATION_ORDER.indexOf(b[0]));
  }, [evidence]);
  if (evidence.length === 0) return <p className="text-[13px] text-mist">No stored record is linked to this statement.</p>;
  const single = groups.length === 1 && groups[0][0] === "supports";
  return (
    <div className="space-y-6">
      {groups.map(([relation, items], gi) => (
        <section key={relation}>
          {!single && (
            <h4 className={`meta mb-3 ${relation === "contradicts" ? "text-rust" : "text-mist"}`}>
              {RELATION_HEADING[relation] ?? relation} <span className="text-fog">· {items.length}</span>
            </h4>
          )}
          <ul className="space-y-3.5">
            {items.map((item, i) => (
              <SourceRow key={`${item.id}-${relation}`} item={item} defaultOpen={openFirst && gi === 0 && i === 0} onNavigate={onNavigate} />
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

/* ----------------------------------------------------------------------- drawer */

interface DrawerContent {
  title: string;
  subtitle?: string;
  claim?: Claim | null;
  evidence: Evidence[];
}

const EvidenceContext = createContext<{ open: (content: DrawerContent) => void; close: () => void }>({ open: () => {}, close: () => {} });

export function useEvidence() {
  return useContext(EvidenceContext);
}

const ISSUE_TEXT: Record<string, string> = {
  unresolved_citations: "Some citations matched no stored record and were removed.",
  explicit_claim_without_source: "Marked as documented, but no cited record resolved.",
  inferred_claim_without_support: "An inference with no supporting record.",
  inferred_claim_without_reasoning: "An inference without stated reasoning.",
  contested: "At least one record disagrees with this finding.",
};

export function EvidenceProvider({ children }: { children: ReactNode }) {
  const [content, setContent] = useState<DrawerContent | null>(null);
  const open = useCallback((next: DrawerContent) => setContent(next), []);
  const close = useCallback(() => setContent(null), []);
  const value = useMemo(() => ({ open, close }), [open, close]);

  useEffect(() => {
    if (!content) return;
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && close();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [content, close]);

  const det = content?.claim?.validation.deterministic;
  const sem = content?.claim?.validation.semantic;
  const issues = (det?.issues ?? []).filter((i) => ISSUE_TEXT[i]);

  return (
    <EvidenceContext.Provider value={value}>
      {children}
      <AnimatePresence>
        {content && (
          <>
            <motion.div key="scrim" className="no-print fixed inset-0 z-[70] bg-black/55 backdrop-blur-[3px]" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={close} />
            <motion.aside
              key="drawer"
              role="dialog"
              aria-modal="true"
              aria-label={`Evidence: ${content.title}`}
              className="no-print fixed inset-y-0 right-0 z-[80] flex w-full max-w-[36rem] flex-col border-l border-linehi bg-abyss"
              initial={{ x: "100%" }}
              animate={{ x: 0 }}
              exit={{ x: "100%" }}
              transition={{ type: "spring", stiffness: 300, damping: 34 }}
            >
              <header className="flex items-start gap-4 px-7 pb-5 pt-7">
                <div className="min-w-0 flex-1">
                  <p className="meta text-teal">{content.claim ? "What is claimed" : content.subtitle ?? "Source record"}</p>
                  <h2 className="statement mt-2 text-[1.45rem] text-ivory">{content.claim ? content.claim.claim_text : content.title}</h2>
                  {content.claim && content.subtitle && <p className="meta mt-2 text-fog">{content.subtitle}</p>}
                </div>
                <button type="button" onClick={close} autoFocus aria-label="Close evidence" className="meta border border-line px-2 py-1.5 text-mist hover:border-cyan hover:text-cyan">
                  esc
                </button>
              </header>
              <div className="rule" />
              <div className="quiet-scroll flex-1 space-y-7 overflow-y-auto px-7 py-6">
                {content.claim && (
                  <section className="space-y-3">
                    <p className="meta text-mist">How far the record goes</p>
                    <ClassMark value={content.claim.classification} withMeaning />
                    {content.claim.reasoning && (
                      <p className="text-[13.5px] leading-relaxed text-parchment">
                        <span className="text-mist">Reasoning — </span>
                        {content.claim.reasoning}
                      </p>
                    )}
                    <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 border-t border-line pt-3 text-[12.5px] text-parchment">
                      <dt className="meta text-fog">checked</dt>
                      <dd>
                        {det ? `${det.citations_resolved} citation${det.citations_resolved === 1 ? "" : "s"} resolve to stored records of this repository` : "not recorded"}
                        {det && det.citations_dropped.length > 0 ? `; ${det.citations_dropped.length} could not be matched and were removed` : ""}.
                        <span className="text-mist"> That confirms the sources exist, not that they prove the claim.</span>
                      </dd>
                      {sem && (
                        <>
                          <dt className="meta text-fog">similarity</dt>
                          <dd>
                            {sem.score.toFixed(2)} between claim and sources{sem.weak ? " (weak)" : ""}
                            <span className="text-mist"> — a rough signal only.</span>
                          </dd>
                        </>
                      )}
                      <dt className="meta text-fog">estimate</dt>
                      <dd>
                        <ConfidenceNote value={content.claim.confidence} />
                      </dd>
                    </dl>
                    {issues.map((issue) => (
                      <p key={issue} className="text-[12.5px] text-rust">
                        {ISSUE_TEXT[issue]}
                      </p>
                    ))}
                  </section>
                )}
                <section>
                  <p className="meta mb-4 text-mist">Where it comes from</p>
                  <SourceGroups evidence={content.evidence} openFirst onNavigate={close} />
                </section>
              </div>
            </motion.aside>
          </>
        )}
      </AnimatePresence>
    </EvidenceContext.Provider>
  );
}

/** The standard way from any statement to its sources. */
export function SourcesButton({ claim, title, subtitle, label }: { claim: Claim | null | undefined; title: string; subtitle?: string; label?: string }) {
  const { open } = useEvidence();
  if (!claim || claim.evidence.length === 0) return <span className="meta text-fog">no linked record</span>;
  return (
    <button
      type="button"
      onClick={() => open({ title, subtitle, claim, evidence: claim.evidence })}
      className="meta group inline-flex items-center gap-2 text-teal hover:text-cyan"
    >
      <span className="h-px w-5 bg-current transition-all group-hover:w-8" />
      {label ?? `${claim.evidence.length} ${claim.evidence.length === 1 ? "source" : "sources"}`}
    </button>
  );
}
