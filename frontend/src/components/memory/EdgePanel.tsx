"use client";

import { EntityGlyph } from "@/components/EntityGlyph";
import { relationOf } from "@/lib/entities";
import { useApi } from "@/lib/api";
import { formatDate } from "@/lib/format";
import type { Model } from "@/lib/memory/model";
import type { EvidenceDetail } from "@/lib/types";

interface EdgePanelProps {
  model: Model;
  index: number;
  repoId: string;
  onSelectNode: (index: number) => void;
  onFrame: () => void;
  onClose: () => void;
}

/** One recorded link: what kind it is, which way it points, and what in the record states it. */
export function EdgePanel({ model, index, repoId, onSelectNode, onFrame, onClose }: EdgePanelProps) {
  const edge = model.edges[index];
  const relation = relationOf(edge.type);
  const source = model.nodes[edge.s];
  const target = model.nodes[edge.t];
  // the record that carries the statement of the link, when it is a record
  const carrier = source.data.kind === "evidence" ? source : target.data.kind === "evidence" ? target : null;
  const detail = useApi<EvidenceDetail>(carrier ? `/repositories/${repoId}/evidence/${carrier.id.slice(2)}` : null);
  const documented = edge.data.origin === "documented";
  const established = edge.reveal ? formatDate(new Date(edge.reveal).toISOString()) : null;

  const end = (node: typeof source, i: number, role: string) => (
    <button type="button" onClick={() => onSelectNode(i)} className="group flex w-full items-start gap-3 text-left">
      <EntityGlyph shape={node.style.shape} color={node.style.color} size={15} fill={node.fill} className="mt-[3px] shrink-0" />
      <span className="min-w-0">
        <span className="meta block text-fog">{role}</span>
        <span className="block text-[14px] leading-snug text-ivory group-hover:text-cyan">{node.data.label}</span>
        <span className="code block text-fog">
          {node.style.label}
          {node.time !== null ? ` · ${formatDate(new Date(node.time).toISOString())}` : ""}
          {node.data.key && node.data.kind === "evidence" ? ` · ${node.data.key}` : ""}
        </span>
      </span>
    </button>
  );

  return (
    <aside aria-label={`Link: ${relation.label}`} className="instrument flex h-full flex-col">
      <header className="px-6 pb-4 pt-5">
        <div className="flex items-center gap-2.5">
          <span className="inline-block h-[2px] w-6" style={{ background: relation.color }} />
          <p className="meta flex-1" style={{ color: relation.color }}>
            A recorded link · {relation.label}
          </p>
          <button type="button" onClick={onClose} className="meta text-fog hover:text-cyan" aria-label="Close link">
            esc
          </button>
        </div>
        <h2 className="statement mt-3 text-[1.45rem] text-ivory">
          {source.data.label.length > 60 ? `${source.data.label.slice(0, 59)}…` : source.data.label}
          <span className="text-mist"> {relation.label} </span>
          {target.data.label.length > 60 ? `${target.data.label.slice(0, 59)}…` : target.data.label}
        </h2>
        <p className="mt-2.5 text-[13px] text-mist">{relation.meaning[0].toUpperCase() + relation.meaning.slice(1)}.</p>
      </header>
      <div className="rule" />

      <div className="quiet-scroll flex-1 space-y-6 overflow-y-auto px-6 py-5">
        <section className="space-y-3">
          {end(source, edge.s, "from")}
          <p className="code ml-[7px] border-l border-dashed py-1.5 pl-5" style={{ borderColor: relation.color, color: relation.color }}>
            ↓ {relation.label}
          </p>
          {end(target, edge.t, "to")}
        </section>

        <section>
          <p className="meta mb-2 text-mist">What states it</p>
          <p className={`border-l-2 pl-3 text-[13.5px] leading-relaxed text-parchment ${documented ? "border-teal/70" : "border-amber/70"}`}>
            <span className={`meta mb-1 block ${documented ? "text-teal" : "text-amber"}`}>{documented ? "documented in the record" : "inferred"}</span>
            {edge.data.basis}
          </p>
          {established && (
            <p className="meta mt-3 text-fog">
              Exists from <span className="text-parchment">{established}</span>, when the later of its two records appears
            </p>
          )}
        </section>

        {carrier && (
          <section>
            <p className="meta mb-2 text-mist">The record behind it</p>
            {detail.loading ? (
              <div className="space-y-2">
                <div className="skeleton h-3 w-11/12" />
                <div className="skeleton h-3 w-9/12" />
              </div>
            ) : detail.data ? (
              <>
                <blockquote className="code quiet-scroll max-h-48 overflow-y-auto whitespace-pre-wrap break-words border-l-2 border-linehi bg-ink/50 p-3 leading-relaxed text-parchment">
                  {detail.data.content.slice(0, 900)}
                  {detail.data.content.length > 900 ? "…" : ""}
                </blockquote>
                <a href={detail.data.url} target="_blank" rel="noopener noreferrer" className="meta mt-3 inline-block text-teal hover:text-cyan">
                  Original source ↗
                </a>
              </>
            ) : (
              <p className="text-[13px] text-rust">{detail.error?.message ?? "The record could not be loaded."}</p>
            )}
          </section>
        )}
      </div>

      <div className="rule" />
      <footer className="grid grid-cols-2 gap-px bg-line">
        <button type="button" onClick={onFrame} className="meta bg-abyss px-3 py-3 text-teal hover:bg-graphite">
          frame both records
        </button>
        <button type="button" onClick={() => onSelectNode(edge.t)} className="meta bg-abyss px-3 py-3 text-parchment hover:bg-graphite hover:text-cyan">
          follow the link →
        </button>
      </footer>
    </aside>
  );
}
