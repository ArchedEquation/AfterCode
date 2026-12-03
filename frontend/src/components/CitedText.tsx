"use client";

import { Fragment } from "react";

import { EntityGlyph } from "@/components/EntityGlyph";
import { useEvidence } from "@/components/evidence";
import { entityOfSource } from "@/lib/entities";
import type { Claim, Evidence } from "@/lib/types";

const KEY_SHAPE = /^[a-z_]+:\S+$/;

/** The sources a claim cites, keyed by citation key, for rendering its text. */
export function sourcesOf(claim: Claim | null | undefined): Record<string, Evidence> {
  const map: Record<string, Evidence> = {};
  for (const item of claim?.evidence ?? []) map[item.key] = item;
  return map;
}

const MARKER = /\[([^\[\]\n]{3,400})\]/g;

const SHORT: Record<string, string> = {
  commit: "commit",
  issue: "issue",
  pr: "PR",
  release: "release",
  doc: "doc",
  todo: "code",
  dep: "deps",
  arch: "structure",
  module: "dir",
  manifest: "manifest",
  milestone: "milestone",
  repo: "repo",
};

export function chipLabel(key: string): string {
  const colon = key.indexOf(":");
  const prefix = colon < 0 ? key : key.slice(0, colon);
  const rest = colon < 0 ? "" : key.slice(colon + 1);
  const kind = SHORT[prefix] ?? prefix;
  if (prefix === "commit") return `${kind} ${rest.slice(0, 7)}`;
  if (prefix === "issue" || prefix === "pr") return `${kind} #${rest}`;
  if (prefix === "repo") return "repo record";
  if (prefix === "dep" || prefix === "arch") return `${kind} ${rest.slice(0, 7)}`;
  const tail = rest.split("/").pop() ?? rest;
  return `${kind} ${tail.length > 22 ? `${tail.slice(0, 21)}…` : tail}`;
}

/** An inline citation: the kind of record by shape, its short key, and a way into it. */
export function CitationChip({ item, onActivate }: { item: Evidence; onActivate?: (key: string) => void }) {
  const { open } = useEvidence();
  const style = entityOfSource(item.source_type);
  return (
    <button
      type="button"
      title={item.title}
      onClick={() => {
        onActivate?.(item.key);
        open({ title: item.title || item.key, subtitle: "Cited record", evidence: [item] });
      }}
      className="code mx-[1px] inline-flex translate-y-[-1px] items-center gap-1 border-b border-teal/30 px-0.5 text-[0.72em] leading-none text-teal transition hover:border-cyan hover:text-cyan"
    >
      <EntityGlyph shape={style.shape} color="currentColor" size={9} />
      {chipLabel(item.key)}
    </button>
  );
}

/**
 * Renders prose containing inline citation markers like [commit:1a2b3c] or [issue:4, pr:9].
 * A marker becomes a citation only if its key resolves in `sources`; anything else stays plain text.
 */
export function CitedText({ text, sources, className, as = "div" }: { text: string; sources: Record<string, Evidence>; className?: string; as?: "div" | "span" }) {
  const Wrapper = as;
  const Para = as === "span" ? "span" : "p";
  const paragraphs = text.split(/\n{2,}/).filter((p) => p.trim());
  return (
    <Wrapper className={className}>
      {paragraphs.map((paragraph, pi) => {
        const parts: Array<string | { keys: string[] }> = [];
        let last = 0;
        for (const match of paragraph.matchAll(MARKER)) {
          const keys = match[1].split(/[,;]\s*/).map((k) => k.trim());
          // ordinary bracketed prose stays as written; citation keys become sources
          if (!keys.every((k) => KEY_SHAPE.test(k))) continue;
          parts.push(paragraph.slice(last, match.index));
          parts.push({ keys });
          last = (match.index ?? 0) + match[0].length;
        }
        parts.push(paragraph.slice(last));
        return (
          <Para key={pi} className={as === "span" ? "" : "whitespace-pre-wrap"}>
            {parts.map((part, i) =>
              typeof part === "string" ? (
                <Fragment key={i}>{part}</Fragment>
              ) : (
                <Fragment key={i}>
                  {part.keys.map((key) =>
                    sources[key] ? (
                      <CitationChip key={key} item={sources[key]} />
                    ) : (
                      <span key={key} title={`${key}: a stored record not attached to this statement`} className="code mx-[1px] text-[0.72em] text-fog">
                        {chipLabel(key)}
                      </span>
                    ),
                  )}
                </Fragment>
              ),
            )}
          </Para>
        );
      })}
    </Wrapper>
  );
}
