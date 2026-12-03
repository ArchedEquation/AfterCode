"use client";

import { AnimatePresence, motion } from "motion/react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useMemo, useState } from "react";

import { DISCUSSION_TYPES, Landscape, buildMonths, monthLabel, type MonthDatum, type MonthRange } from "@/components/archive/Landscape";
import { PageOpening, Reveal } from "@/components/editorial";
import { EntityGlyph } from "@/components/EntityGlyph";
import { CitedText, sourcesOf } from "@/components/CitedText";
import { ClaimLine, SourceRow, SourcesButton } from "@/components/evidence";
import { ShellMessage } from "@/components/shell/GhostShell";
import { useApi } from "@/lib/api";
import { COLORS, type Shape } from "@/lib/entities";
import { EVENT_LABEL, formatDate, formatNumber, humanize } from "@/lib/format";
import { graphHref, useRepository } from "@/lib/repository";
import type { Contributor, Milestone, Status, Timeline, TimelineEvent } from "@/lib/types";

const PAGE = 40;

const EVENT_GLYPH: Record<string, { shape: Shape; color: string }> = {
  commit: { shape: "dot", color: COLORS.cyan },
  issue_opened: { shape: "ring", color: COLORS.ivory },
  issue_closed: { shape: "ring", color: COLORS.mist },
  pull_request_created: { shape: "merge", color: COLORS.ivory },
  pull_request_merged: { shape: "merge", color: COLORS.teal },
  release_published: { shape: "diamond", color: COLORS.amber },
  file_created: { shape: "sheet", color: COLORS.parchment },
  file_deleted: { shape: "sheet", color: COLORS.fog },
  dependency_changed: { shape: "hex", color: COLORS.mist },
  architecture_changed: { shape: "block", color: COLORS.amber },
  roadmap_updated: { shape: "sheet", color: COLORS.violet },
};

const CATEGORIES: Array<{ key: string; label: string; types: string[] }> = [
  { key: "commits", label: "Commits", types: ["commit"] },
  { key: "discussion", label: "Discussion", types: DISCUSSION_TYPES },
  { key: "releases", label: "Releases", types: ["release_published"] },
  { key: "structure", label: "Structure & dependencies", types: ["architecture_changed", "dependency_changed", "file_created", "file_deleted", "roadmap_updated"] },
];

function monthStart(key: string): string {
  return `${key}-01T00:00:00Z`;
}
function monthAfter(key: string): string {
  let y = Number(key.slice(0, 4));
  let m = Number(key.slice(5, 7)) + 1;
  if (m > 12) {
    m = 1;
    y++;
  }
  return `${y}-${String(m).padStart(2, "0")}-01T00:00:00Z`;
}

export default function MemoryArchiveView() {
  const repo = useRepository();
  const params = useSearchParams();
  const [contributor, setContributor] = useState<string | null>(params.get("contributor"));
  const [selection, setSelection] = useState<MonthRange | null>(null);
  const [compare, setCompare] = useState<MonthRange | null>(null);
  const [categories, setCategories] = useState<Set<string>>(new Set());
  const [notable, setNotable] = useState(true);
  const [order, setOrder] = useState<"asc" | "desc">("asc");
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [offset, setOffset] = useState(0);
  const [activeMilestone, setActiveMilestone] = useState<string | null>(params.get("milestone"));
  const [openEvent, setOpenEvent] = useState<string | null>(null);
  const highlightKey = params.get("key");

  const overview = useApi<Timeline>(`/repositories/${repo.id}/timeline?limit=1${contributor ? `&contributor_id=${contributor}` : ""}`, { keepPrevious: true });
  const people = useApi<Contributor[]>(`/repositories/${repo.id}/contributors?limit=80`);
  const status = useApi<Status>(`/repositories/${repo.id}/status`);
  const months = useMemo(() => (overview.data ? buildMonths(overview.data) : []), [overview.data]);

  useEffect(() => {
    const timer = setTimeout(() => {
      setQuery(search.trim());
      setOffset(0);
    }, 300);
    return () => clearTimeout(timer);
  }, [search]);

  // arrive at a moment or a milestone when linked from elsewhere
  const at = params.get("at");
  const [arrived, setArrived] = useState(false);
  if (!arrived && months.length > 0) {
    setArrived(true);
    const index = new Map(months.map((m, i) => [m.key, i]));
    const milestone = overview.data?.milestones.find((m) => m.id === params.get("milestone"));
    const key = at ?? milestone?.date?.slice(0, 7) ?? null;
    if (key && index.has(key)) {
      const i = index.get(key)!;
      setSelection([Math.max(0, i - 1), Math.min(months.length - 1, i + 1)]);
      if (at) setNotable(false);
    }
  }

  const recordsPath = useMemo(() => {
    const q = new URLSearchParams({ limit: String(PAGE), offset: String(offset), order });
    if (notable) q.set("min_significance", "0.4");
    if (query) q.set("q", query);
    if (contributor) q.set("contributor_id", contributor);
    if (selection && months[selection[0]] && months[selection[1]]) {
      q.set("start", monthStart(months[selection[0]].key));
      q.set("end", monthAfter(months[selection[1]].key));
    }
    for (const category of CATEGORIES) if (categories.has(category.key)) category.types.forEach((t) => q.append("event_type", t));
    return `/repositories/${repo.id}/timeline?${q}`;
  }, [repo.id, offset, order, notable, query, contributor, selection, months, categories]);
  const records = useApi<Timeline>(recordsPath, { keepPrevious: true });

  if (!overview.data && overview.loading) return <ArchiveSkeleton />;
  if (!overview.data) return <ShellMessage title="The archive could not be read" body={overview.error?.message ?? "No timeline was returned."} />;
  const timeline = overview.data;
  const person = people.data?.find((p) => p.id === contributor) ?? null;
  const capped = (status.data?.warnings ?? []).filter((w) => /capped|not fully collected/i.test(w));
  const total = Object.values(timeline.event_types).reduce((a, b) => a + b, 0);

  return (
    <div className="mx-auto max-w-[1400px]">
      <PageOpening
        eyebrow="Memory Archive"
        title={<>The life of {repo.name}, <span className="italic text-parchment">month by month</span></>}
        aside={
          <dl className="grid grid-cols-3 gap-6 text-right">
            <Stat value={formatNumber(total)} label="recorded events" />
            <Stat value={formatDate(timeline.span.first)} label="first record" />
            <Stat value={formatDate(timeline.span.last)} label="last record" />
          </dl>
        }
      >
        Every event the investigation recovered, set out across time. Hatched stretches are <em>observed</em> silences — months with no commits on record. The record does not say why.
        <span className="mt-3 block">
          <Link href={`/ghost/${repo.id}/transmission`} className="meta inline-flex items-center gap-2 text-cyan hover:text-ivory">
            <span className="h-px w-6 bg-current" /> Read its final chapter, in the Last Transmission
          </Link>
        </span>
      </PageOpening>

      {/* the landscape */}
      <section className="border-y border-line py-6">
        <Landscape
          key={months.length}
          months={months}
          gaps={contributor ? [] : timeline.gaps ?? []}
          milestones={timeline.milestones}
          archived={Boolean(repo.github.archived)}
          focusLabel={person ? `activity by ${person.display_name}` : null}
          selection={selection}
          compare={compare}
          activeMilestone={activeMilestone}
          onSelect={(range, mode) => {
            if (mode === "compare") setCompare(range);
            else {
              setSelection(range);
              if (!range) setCompare(null);
            }
            setOffset(0);
          }}
          onMilestone={(id) => {
            setActiveMilestone(id);
            document.getElementById(`milestone-${id}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
          }}
        />
        {capped.length > 0 && (
          <p className="mt-4 text-[12.5px] text-amber">
            Part of this history was sampled, not collected in full: {capped.join(" ")} Quiet stretches in discussion may reflect the sample rather than the project.
          </p>
        )}
      </section>

      {/* selection / comparison */}
      <AnimatePresence>
        {selection && (
          <motion.section initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: "auto" }} exit={{ opacity: 0, height: 0 }} className="overflow-hidden">
            <PeriodSummary months={months} a={selection} b={compare} onClear={() => { setSelection(null); setCompare(null); }} />
          </motion.section>
        )}
      </AnimatePresence>

      <div className="mt-14 grid gap-14 xl:grid-cols-[minmax(0,1fr)_22rem]">
        {/* the record */}
        <section>
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div>
              <p className="meta text-teal">The record</p>
              <h2 className="display mt-2 text-[2.1rem] text-ivory">
                {formatNumber(records.data?.total ?? 0)} {notable ? "notable " : ""}events
                {selection && months[selection[0]] ? <span className="text-parchment"> · {monthLabel(months[selection[0]].key)} – {monthLabel(months[selection[1]].key)}</span> : null}
              </h2>
            </div>
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search the record…"
              aria-label="Search events"
              className="w-64 border-b border-linehi bg-transparent py-2 text-[14px] text-ivory placeholder:text-fog focus:border-cyan focus:outline-none"
            />
          </div>

          <div className="mt-5 flex flex-wrap items-center gap-x-1 gap-y-2">
            {CATEGORIES.map((category) => {
              const on = categories.has(category.key);
              const count = category.types.reduce((sum, t) => sum + (timeline.event_types[t] ?? 0), 0);
              const glyph = EVENT_GLYPH[category.types[0]];
              return (
                <button
                  key={category.key}
                  type="button"
                  aria-pressed={on}
                  onClick={() => {
                    setCategories((s) => {
                      const next = new Set(s);
                      if (next.has(category.key)) next.delete(category.key);
                      else next.add(category.key);
                      return next;
                    });
                    setOffset(0);
                  }}
                  className={`flex items-center gap-2 border px-3 py-1.5 text-[12.5px] transition ${on ? "border-teal/70 bg-teal/10 text-ivory" : "border-line text-mist hover:border-linehi hover:text-ivory"}`}
                >
                  <EntityGlyph shape={glyph.shape} color={glyph.color} size={11} />
                  {category.label}
                  <span className="code text-fog">{formatNumber(count)}</span>
                </button>
              );
            })}
            <span className="mx-2 h-5 w-px bg-line" />
            <TextToggle on={notable} onClick={() => { setNotable(!notable); setOffset(0); }}>notable only</TextToggle>
            <TextToggle on={order === "desc"} onClick={() => { setOrder(order === "asc" ? "desc" : "asc"); setOffset(0); }}>{order === "asc" ? "oldest first" : "newest first"}</TextToggle>
            <select
              value={contributor ?? ""}
              onChange={(e) => { setContributor(e.target.value || null); setOffset(0); }}
              aria-label="Focus on a contributor"
              className="ml-auto border-b border-linehi bg-transparent py-1.5 text-[12.5px] text-parchment focus:border-cyan focus:outline-none"
            >
              <option value="">Everyone</option>
              {(people.data ?? []).filter((p) => p.commit_count > 0 || p.metadata.prs_opened).map((p) => (
                <option key={p.id} value={p.id}>{p.display_name} · {p.commit_count} commits</option>
              ))}
            </select>
          </div>

          <RecordList
            data={records.data}
            loading={records.loading}
            repoId={repo.id}
            openEvent={openEvent}
            highlightKey={highlightKey}
            onToggle={(id) => setOpenEvent(openEvent === id ? null : id)}
          />

          {records.data && records.data.total > PAGE && (
            <div className="meta mt-6 flex items-center justify-between text-mist">
              <button type="button" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE))} className="hover:text-cyan disabled:opacity-30">← earlier</button>
              <span>{offset + 1}–{Math.min(offset + PAGE, records.data.total)} of {formatNumber(records.data.total)}</span>
              <button type="button" disabled={offset + PAGE >= records.data.total} onClick={() => setOffset(offset + PAGE)} className="hover:text-cyan disabled:opacity-30">later →</button>
            </div>
          )}
        </section>

        {/* chapters */}
        <aside>
          <p className="meta text-amber">Chapters</p>
          <h2 className="display mt-2 text-[2.1rem] text-ivory">Milestones</h2>
          <p className="mt-2 text-[13px] leading-relaxed text-mist">The moments the investigation judged to matter, each tied to its sources.</p>
          <ol className="mt-6 space-y-px">
            {timeline.milestones.map((m) => (
              <MilestoneItem key={m.id} milestone={m} repoId={repo.id} active={m.id === activeMilestone} onActivate={() => setActiveMilestone(m.id)} />
            ))}
            {timeline.milestones.length === 0 && <li className="text-[13px] text-mist">No milestone could be supported by the evidence.</li>}
          </ol>
        </aside>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ pieces */

function Stat({ value, label }: { value: string; label: string }) {
  return (
    <div>
      <dd className="statement text-[1.45rem] text-ivory">{value}</dd>
      <dt className="meta text-fog">{label}</dt>
    </div>
  );
}

function TextToggle({ on, onClick, children }: { on: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button type="button" aria-pressed={on} onClick={onClick} className={`meta px-2 py-1.5 transition ${on ? "text-teal" : "text-fog hover:text-ivory"}`}>
      {children}
    </button>
  );
}

function summarise(months: MonthDatum[], range: MonthRange) {
  const slice = months.slice(range[0], range[1] + 1);
  return {
    label: `${monthLabel(months[range[0]].key)} – ${monthLabel(months[range[1]].key)}`,
    months: slice.length,
    commits: slice.reduce((s, m) => s + m.commits, 0),
    discussion: slice.reduce((s, m) => s + m.discussions, 0),
    changes: slice.reduce((s, m) => s + m.changes, 0),
    releases: slice.reduce((s, m) => s + m.releases, 0),
    active: slice.filter((m) => m.commits > 0).length,
    peakAuthors: Math.max(0, ...slice.map((m) => m.authors)),
  };
}

function PeriodSummary({ months, a, b, onClear }: { months: MonthDatum[]; a: MonthRange; b: MonthRange | null; onClear: () => void }) {
  const A = summarise(months, a);
  const B = b ? summarise(months, b) : null;
  const rows: Array<[string, keyof typeof A]> = [
    ["commits", "commits"],
    ["months with commits", "active"],
    ["issue and PR events", "discussion"],
    ["releases", "releases"],
    ["structural changes", "changes"],
    ["most authors in a month", "peakAuthors"],
  ];
  return (
    <div className="mt-8 grid gap-8 lg:grid-cols-[15rem_minmax(0,1fr)]">
      <div>
        <p className="meta text-teal">{B ? "Comparing two periods" : "Selected period"}</p>
        <p className="mt-2 text-[13px] leading-relaxed text-mist">{B ? "Counts come from the recorded events in each window." : "Shift-drag on the landscape to compare it with another period."}</p>
        <button type="button" onClick={onClear} className="meta mt-3 text-fog hover:text-cyan">clear selection</button>
      </div>
      <table className="w-full max-w-3xl border-collapse text-left">
        <thead>
          <tr className="border-b border-line">
            <th className="meta py-2 font-normal text-fog">measure</th>
            <th className="statement py-2 text-[1.05rem] font-normal text-teal">A · {A.label}</th>
            {B && <th className="statement py-2 text-[1.05rem] font-normal text-violet">B · {B.label}</th>}
          </tr>
        </thead>
        <tbody>
          {rows.map(([label, key]) => (
            <tr key={key} className="border-b border-line/60">
              <td className="py-2 text-[13px] text-mist">{label}</td>
              <td className="code py-2 text-[13px] text-ivory">{formatNumber(A[key] as number)}</td>
              {B && <td className="code py-2 text-[13px] text-ivory">{formatNumber(B[key] as number)}</td>}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function RecordList({ data, loading, repoId, openEvent, highlightKey, onToggle }: { data: Timeline | null; loading: boolean; repoId: string; openEvent: string | null; highlightKey: string | null; onToggle: (id: string) => void }) {
  const groups = useMemo(() => {
    const out: Array<{ month: string; items: TimelineEvent[] }> = [];
    for (const event of data?.items ?? []) {
      const month = event.timestamp.slice(0, 7);
      if (out[out.length - 1]?.month !== month) out.push({ month, items: [] });
      out[out.length - 1].items.push(event);
    }
    return out;
  }, [data]);

  if (!data && loading) {
    return (
      <div className="mt-8 space-y-3" role="status">
        {Array.from({ length: 8 }, (_, i) => (
          <div key={i} className="skeleton h-10" style={{ opacity: 1 - i * 0.1 }} />
        ))}
      </div>
    );
  }
  if (!data || data.items.length === 0) {
    return <p className="mt-10 text-[14px] text-mist">Nothing in the record matches. Loosen the filters, widen the period, or turn off “notable only”.</p>;
  }
  return (
    <div className={`mt-8 transition-opacity ${loading ? "opacity-50" : ""}`}>
      {groups.map((group) => (
        <section key={group.month} className="grid gap-x-6 sm:grid-cols-[7.5rem_minmax(0,1fr)]">
          <h3 className="statement pt-3 text-[1.15rem] text-parchment sm:sticky sm:top-[84px] sm:self-start">{monthLabel(group.month)}</h3>
          <ol className="border-l border-line">
            {group.items.map((event) => (
              <EventRow
                key={event.id}
                event={event}
                repoId={repoId}
                open={openEvent === event.id || (!!highlightKey && event.evidence?.key === highlightKey && openEvent === null)}
                highlighted={!!highlightKey && event.evidence?.key === highlightKey}
                onToggle={() => onToggle(event.id)}
              />
            ))}
          </ol>
        </section>
      ))}
    </div>
  );
}

function EventRow({ event, repoId, open, highlighted, onToggle }: { event: TimelineEvent; repoId: string; open: boolean; highlighted: boolean; onToggle: () => void }) {
  const glyph = EVENT_GLYPH[event.event_type] ?? { shape: "dot" as Shape, color: COLORS.mist };
  const strong = event.significance >= 0.7;
  return (
    <li className={`relative ${highlighted ? "bg-amber/[0.06]" : ""}`}>
      <span className="absolute -left-[6px] top-[18px]">
        <EntityGlyph shape={glyph.shape} color={glyph.color} size={11} />
      </span>
      <button type="button" onClick={onToggle} aria-expanded={open} className="group grid w-full grid-cols-[3.2rem_minmax(0,1fr)] gap-3 py-3 pl-6 pr-2 text-left">
        <span className="code pt-0.5 text-fog">{event.timestamp.slice(8, 10)}</span>
        <span className="min-w-0">
          <span className={`block text-[14px] leading-snug ${strong ? "text-ivory" : "text-parchment"} group-hover:text-cyan`}>{event.title}</span>
          <span className="meta mt-1 block text-fog">
            {EVENT_LABEL[event.event_type] ?? humanize(event.event_type)}
            {event.actor ? ` · ${event.actor}` : ""}
          </span>
          {event.interpretation && <span className="mt-1.5 block text-[13px] italic text-mist">{event.interpretation}</span>}
        </span>
      </button>
      <AnimatePresence initial={false}>
        {open && event.evidence && (
          <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: "auto", opacity: 1 }} exit={{ height: 0, opacity: 0 }} className="overflow-hidden">
            <div className="pb-4 pl-[4.7rem] pr-2">
              <ul>
                <SourceRow item={event.evidence} defaultOpen />
              </ul>
              <Link href={graphHref(repoId, `key:${event.evidence.key}`)} className="meta mt-3 inline-flex items-center gap-2 text-teal hover:text-cyan">
                <span className="h-px w-5 bg-current" /> Open its connections in the Living Memory
              </Link>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </li>
  );
}

function MilestoneItem({ milestone, repoId, active, onActivate }: { milestone: Milestone; repoId: string; active: boolean; onActivate: () => void }) {
  return (
    <Reveal as="li">
      <article id={`milestone-${milestone.id}`} onClick={onActivate} className={`cursor-pointer border-l-2 py-4 pl-4 transition ${active ? "border-amber bg-amber/[0.05]" : "border-line hover:border-linehi"}`}>
        <p className="code text-amber">
          {formatDate(milestone.date)}
          {milestone.end_date ? ` → ${formatDate(milestone.end_date)}` : ""}
          <span className="ml-2 text-fog">{humanize(milestone.kind)}</span>
        </p>
        <h3 className="statement mt-1.5 text-[1.12rem] text-ivory">{milestone.title}</h3>
        <CitedText text={milestone.description} sources={sourcesOf(milestone.claim)} className="mt-1.5 text-[13px] leading-relaxed text-parchment" />
        {milestone.interpretation && (
          <p className="mt-2 border-l border-amber/40 pl-3 text-[12.5px] italic text-mist">
            Interpretation — <CitedText as="span" text={milestone.interpretation} sources={sourcesOf(milestone.claim)} />
          </p>
        )}
        {milestone.claim && (
          <div className="mt-3 space-y-2">
            <ClaimLine claim={milestone.claim} />
            <div className="flex flex-wrap gap-x-5">
              <SourcesButton claim={milestone.claim} title={milestone.title} subtitle="Milestone" />
              <Link href={graphHref(repoId, `m:${milestone.id}`)} onClick={(e) => e.stopPropagation()} className="meta text-mist hover:text-cyan">
                Living Memory →
              </Link>
            </div>
          </div>
        )}
      </article>
    </Reveal>
  );
}

function ArchiveSkeleton() {
  return (
    <div className="mx-auto max-w-[1400px] space-y-6" role="status" aria-label="Loading the archive">
      <div className="skeleton h-3 w-40" />
      <div className="skeleton h-16 w-2/3" />
      <div className="skeleton mt-10 h-[300px]" />
    </div>
  );
}
