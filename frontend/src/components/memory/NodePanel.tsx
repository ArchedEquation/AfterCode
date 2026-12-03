"use client";

import Link from "next/link";
import { useMemo, useState, type ReactNode } from "react";

import { EntityGlyph } from "@/components/EntityGlyph";
import { ClassMark, ConfidenceNote } from "@/components/evidence";
import { AMBITION_STATUS, ENTITIES, REGIONS, relationOf } from "@/lib/entities";
import { useApi } from "@/lib/api";
import { formatDate } from "@/lib/format";
import type { Model } from "@/lib/memory/model";
import type { Mode } from "@/lib/memory/render";
import type { EvidenceDetail } from "@/lib/types";

const GROUPS: Array<{ title: string; entities: string[] }> = [
  { title: "Decisions", entities: ["decision"] },
  { title: "Ambitions", entities: ["ambition"] },
  { title: "Milestones", entities: ["milestone"] },
  { title: "Issues and pull requests", entities: ["issue", "pull_request"] },
  { title: "Commits", entities: ["commit"] },
  { title: "Releases", entities: ["release"] },
  { title: "Structure and dependencies", entities: ["module", "manifest", "architecture_change", "dependency_change"] },
  { title: "Contributors", entities: ["contributor"] },
  { title: "Documents and markers", entities: ["document", "todo", "milestone_record", "repository"] },
];

/** Where the full record of a node lives elsewhere in the product. */
export function sectionLink(repoId: string, model: Model, index: number): { href: string; label: string } | null {
  const node = model.nodes[index];
  const uuid = node.id.slice(2);
  switch (node.data.kind) {
    case "decision":
      return { href: `/ghost/${repoId}/decisions?select=${uuid}`, label: "Explore in the Decision Chamber" };
    case "ambition":
      return { href: `/ghost/${repoId}/ambitions?select=${uuid}`, label: "Explore in Lost Ambitions" };
    case "milestone":
      return { href: `/ghost/${repoId}/archive?milestone=${uuid}`, label: "View in the Memory Archive" };
    case "contributor":
      return { href: `/ghost/${repoId}/archive?contributor=${uuid}`, label: "Follow their activity in the Memory Archive" };
    default:
      if (node.time === null) return null;
      return {
        href: `/ghost/${repoId}/archive?at=${new Date(node.time).toISOString().slice(0, 7)}${node.data.key ? `&key=${encodeURIComponent(node.data.key)}` : ""}`,
        label: "View its moment in the Memory Archive",
      };
  }
}

interface Connection {
  other: number;
  edge: number;
  type: string;
  outgoing: boolean;
  basis: string;
  origin: string;
}

interface NodePanelProps {
  model: Model;
  index: number;
  repoId: string;
  visible: Uint8Array;
  mode: Mode;
  isolated: { depth: number } | null;
  pinned: boolean;
  onSelect: (index: number) => void;
  onPreview: (index: number) => void;
  onFocus: () => void;
  onInvestigate: () => void;
  onIsolate: () => void;
  onExpand: () => void;
  onCollapse: () => void;
  onExitIsolate: () => void;
  onTrace: () => void;
  onTogglePin: () => void;
  onResetPosition: () => void;
  onClose: () => void;
  stories: Array<{ key: string; question: string }>;
  onStory: (key: string) => void;
}

export function NodePanel(props: NodePanelProps) {
  const { model, index, repoId, visible, mode, isolated, pinned, onSelect, onPreview, onClose } = props;
  const node = model.nodes[index];
  const isRecord = node.data.kind === "evidence";
  const detail = useApi<EvidenceDetail>(isRecord ? `/repositories/${repoId}/evidence/${node.id.slice(2)}` : null);
  const [direction, setDirection] = useState<"all" | "out" | "in">("all");
  const [expanded, setExpanded] = useState<Set<string>>(new Set());

  const links = useMemo<Connection[]>(
    () =>
      node.edges.map((edgeIndex) => {
        const edge = model.edges[edgeIndex];
        const outgoing = edge.s === index;
        return { other: outgoing ? edge.t : edge.s, edge: edgeIndex, type: edge.type, outgoing, basis: edge.data.basis, origin: edge.data.origin };
      }),
    [model, index, node.edges],
  );
  const outgoingCount = links.filter((l) => l.outgoing).length;
  const groups = useMemo(() => {
    const chosen = links.filter((l) => direction === "all" || (direction === "out" ? l.outgoing : !l.outgoing));
    return GROUPS.map((group) => ({
      ...group,
      items: chosen.filter((l) => group.entities.includes(model.nodes[l.other].entity)).sort((a, b) => model.nodes[b.other].importance - model.nodes[a.other].importance),
    })).filter((g) => g.items.length > 0);
  }, [links, direction, model]);

  const section = sectionLink(repoId, model, index);
  const status = node.data.kind === "ambition" ? AMBITION_STATUS[node.data.status ?? ""] : null;
  const question = encodeURIComponent(`What do the records say about "${node.data.label}"?`);
  const finding = node.data.kind === "decision" || node.data.kind === "ambition" || node.data.kind === "milestone";
  const when =
    node.time === null
      ? isRecord
        ? "state at the last commit"
        : "undated"
      : node.end !== null
        ? `${formatDate(new Date(node.time).toISOString())} – ${formatDate(new Date(node.end).toISOString())}`
        : formatDate(new Date(node.time).toISOString());
  const originalUrl = isRecord ? detail.data?.url ?? node.data.url : node.data.url;

  return (
    <aside aria-label={`Record: ${node.data.label}`} className="instrument flex h-full flex-col">
      <header className="px-6 pb-4 pt-5">
        <div className="flex items-center gap-2.5">
          <EntityGlyph shape={node.style.shape} color={node.style.color} size={15} fill={node.fill} />
          <p className="meta min-w-0 flex-1 truncate" style={{ color: node.style.color }}>
            {ENTITIES[node.entity]?.label ?? node.style.label}
            <span className="text-fog"> · {REGIONS[node.region].label} › {node.facet}</span>
          </p>
          <button type="button" onClick={onClose} className="meta text-fog hover:text-cyan" aria-label="Close record">
            esc
          </button>
        </div>
        <h2 className="statement mt-3 text-[1.5rem] text-ivory">{node.data.label}</h2>
        <p className="meta mt-2.5 flex flex-wrap gap-x-3 gap-y-1 text-fog">
          <span>{when}</span>
          {node.data.actor && <span className="text-parchment">by {node.data.actor}</span>}
          {node.data.key && <span className="normal-case tracking-normal">{node.data.key}</span>}
        </p>
        {(node.data.classification || finding) && (
          <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1.5">
            {node.data.classification && <ClassMark value={node.data.classification} withMeaning={!finding} />}
            {finding && <ConfidenceNote value={node.data.weight ?? 0} />}
          </div>
        )}
        {status && (
          <p className="mt-2 text-[12.5px] text-mist">
            <span className="text-violet">{status.label}</span> — {status.note}
          </p>
        )}
        {pinned && (
          <p className="mt-3 flex items-start gap-2 border-l-2 border-ivory/40 pl-3 text-[12.5px] text-mist">
            <span>You placed this record by hand, so its position no longer follows its date and kind.</span>
            <button type="button" onClick={props.onResetPosition} className="meta shrink-0 text-teal hover:text-cyan">
              reset
            </button>
          </p>
        )}
      </header>
      <div className="rule" />

      <div className="quiet-scroll flex-1 space-y-6 overflow-y-auto px-6 py-5">
        {node.data.summary && <p className="text-[14px] leading-relaxed text-parchment">{node.data.summary}</p>}

        {isRecord && (
          <section>
            {detail.loading ? (
              <div className="space-y-2">
                <div className="skeleton h-3 w-11/12" />
                <div className="skeleton h-3 w-9/12" />
                <div className="skeleton h-3 w-10/12" />
              </div>
            ) : detail.data ? (
              <>
                <blockquote className="code quiet-scroll max-h-56 overflow-y-auto whitespace-pre-wrap break-words border-l-2 border-linehi bg-ink/50 p-3 leading-relaxed text-parchment">
                  {detail.data.content.slice(0, 1600)}
                  {detail.data.content.length > 1600 ? "…" : ""}
                </blockquote>
                {detail.data.claims.length > 0 && (
                  <div className="mt-5">
                    <p className="meta mb-2.5 text-mist">Findings that cite this record</p>
                    <ul className="space-y-2.5">
                      {detail.data.claims.slice(0, 6).map((claim) => (
                        <li key={`${claim.id}-${claim.relationship}`} className={`border-l-2 pl-3 text-[13px] leading-snug text-parchment ${claim.relationship === "contradicts" ? "border-rust/70" : "border-line"}`}>
                          <ClassMark value={claim.classification} />
                          <span className="mt-1 block">{claim.claim_text.length > 170 ? `${claim.claim_text.slice(0, 169)}…` : claim.claim_text}</span>
                          {claim.relationship === "contradicts" && <span className="meta mt-1 block text-rust">this record disagrees</span>}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </>
            ) : (
              <p className="text-[13px] text-rust">{detail.error?.message ?? "The record could not be loaded."}</p>
            )}
          </section>
        )}

        <section>
          <div className="mb-3 flex items-center gap-3">
            <p className="meta flex-1 text-mist">Connections</p>
            <div role="tablist" aria-label="Direction" className="flex border border-line">
              {(
                [
                  ["all", `all ${links.length}`],
                  ["out", `out ${outgoingCount}`],
                  ["in", `in ${links.length - outgoingCount}`],
                ] as const
              ).map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  role="tab"
                  aria-selected={direction === value}
                  onClick={() => setDirection(value)}
                  className={`meta px-2.5 py-1 transition ${direction === value ? "bg-slate text-ivory" : "text-fog hover:text-cyan"}`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
          {groups.length === 0 && <p className="text-[13px] text-mist">{links.length === 0 ? "No recorded link connects this to anything else in view." : "None in this direction."}</p>}
          <div className="space-y-5">
            {groups.map((group) => {
              const open = expanded.has(group.title);
              const shown = open ? group.items : group.items.slice(0, 6);
              return (
                <div key={group.title}>
                  <p className="meta mb-2 text-fog">
                    {group.title} · {group.items.length}
                  </p>
                  <ul className="space-y-1" onMouseLeave={() => onPreview(-1)}>
                    {shown.map((item) => {
                      const other = model.nodes[item.other];
                      const relation = relationOf(item.type);
                      const reachable = visible[item.other] === 1;
                      return (
                        <li key={`${item.edge}`}>
                          <button
                            type="button"
                            disabled={!reachable}
                            onClick={() => onSelect(item.other)}
                            onMouseEnter={() => onPreview(item.other)}
                            onFocus={() => onPreview(item.other)}
                            title={`${item.origin === "inferred" ? "Inferred" : "Documented"} · ${item.basis}`}
                            className="group flex w-full items-start gap-2.5 py-1 text-left disabled:opacity-40"
                          >
                            <EntityGlyph shape={other.style.shape} color={other.style.color} size={12} fill={other.fill} className="mt-[3px] shrink-0" />
                            <span className="min-w-0 flex-1">
                              <span className="block truncate text-[13px] text-parchment group-hover:text-cyan">{other.data.label}</span>
                              <span className="code block truncate text-fog">
                                <span style={{ color: relation.color }}>{item.outgoing ? `→ ${relation.label}` : `← ${relation.label}`}</span>
                                {item.origin === "inferred" ? " · inferred" : ""}
                                {other.time !== null ? ` · ${new Date(other.time).getUTCFullYear()}` : ""}
                              </span>
                            </span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                  {group.items.length > 6 && (
                    <button
                      type="button"
                      onClick={() => setExpanded((current) => new Set(open ? [...current].filter((t) => t !== group.title) : [...current, group.title]))}
                      className="meta mt-1 text-fog hover:text-cyan"
                    >
                      {open ? "show fewer" : `+ ${group.items.length - 6} more`}
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </section>

        {props.stories.length > 0 && (
          <section>
            <p className="meta mb-2.5 text-mist">Investigate a question</p>
            <ul className="space-y-1">
              {props.stories.map((story) => (
                <li key={story.key}>
                  <button type="button" onClick={() => props.onStory(story.key)} className="group flex w-full items-start gap-2.5 py-1 text-left">
                    <span className="mt-[7px] h-px w-4 shrink-0 bg-amber/70 transition group-hover:w-6" />
                    <span className="text-[13.5px] leading-snug text-parchment group-hover:text-amber">{story.question}</span>
                  </button>
                </li>
              ))}
            </ul>
            <p className="mt-2 text-[12px] text-fog">Each answer walks only the links this record has, in date order.</p>
          </section>
        )}

        <section className="space-y-1.5">
          {originalUrl && (
            <a href={originalUrl} target="_blank" rel="noopener noreferrer" className="meta block text-teal hover:text-cyan">
              {node.data.kind === "contributor" ? "Profile on GitHub ↗" : "Open the original source ↗"}
            </a>
          )}
          {section && (
            <Link href={section.href} className="meta block text-parchment hover:text-cyan">
              {section.label} →
            </Link>
          )}
          <Link href={`/ghost/${repoId}/seance?q=${question}`} className="meta block text-mist hover:text-cyan">
            Ask the ghost about this →
          </Link>
          {finding && (
            <Link href={`/ghost/${repoId}/whatif?anchor=${encodeURIComponent(`${({ d: "decision", a: "ambition", m: "milestone" } as Record<string, string>)[node.data.id.slice(0, 1)]}:${node.data.id.slice(2)}`)}`}
              className="meta block text-violet hover:text-cyan">
              Imagine an alternative future from here →
            </Link>
          )}
          {(node.data.type === "last_activity" || node.data.type === "inactivity") && (
            <Link href={`/ghost/${repoId}/transmission`} className="meta block text-cyan hover:text-ivory">
              Open the Last Transmission →
            </Link>
          )}
        </section>
      </div>

      <div className="rule" />
      <footer className="grid grid-cols-3 gap-px bg-line">
        <Action onClick={props.onFocus} tone="teal">focus</Action>
        <Action onClick={props.onInvestigate} tone="teal" active={mode === "investigate"}>
          investigate
        </Action>
        <Action onClick={props.onTrace} tone="amber">trace path</Action>
        {isolated ? (
          <>
            <Action onClick={props.onExpand}>expand · {isolated.depth + 1}</Action>
            <Action onClick={isolated.depth > 1 ? props.onCollapse : props.onExitIsolate}>{isolated.depth > 1 ? `collapse · ${isolated.depth - 1}` : "show all"}</Action>
          </>
        ) : (
          <>
            <Action onClick={props.onIsolate}>connections only</Action>
            <Action onClick={() => {
              props.onIsolate();
              props.onExpand();
            }}>
              expand · 2 hops
            </Action>
          </>
        )}
        <Action onClick={props.onTogglePin} active={pinned}>{pinned ? "unpin" : "pin here"}</Action>
      </footer>
    </aside>
  );
}

function Action({ onClick, children, tone = "default", active = false }: { onClick: () => void; children: ReactNode; tone?: "default" | "teal" | "amber"; active?: boolean }) {
  const color = tone === "teal" ? "text-teal" : tone === "amber" ? "text-amber" : "text-parchment";
  return (
    <button type="button" onClick={onClick} aria-pressed={active} className={`meta bg-abyss px-2 py-3 hover:bg-graphite hover:text-cyan ${active ? "bg-slate text-ivory" : color}`}>
      {children}
    </button>
  );
}
