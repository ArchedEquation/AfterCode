"use client";

import { motion } from "motion/react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from "react";

import { CitationChip, CitedText } from "@/components/CitedText";
import { ClassMark, SourceRow, useEvidence } from "@/components/evidence";
import { GHOST_STATE_LABEL, Specter } from "@/components/Specter";
import { ApiError, apiGet, apiPost, useApi } from "@/lib/api";
import { graphHref, useRepository } from "@/lib/repository";
import type { ChatMessage, ChatResponse, Conversation, ConversationMode, Evidence, Ghost, GhostState, Health, SeancePrompts } from "@/lib/types";

/* The five ways to speak with the ghost. Each changes what it retrieves and how it answers. */
const MODES: Array<{ key: ConversationMode; label: string; hint: string; starter?: string; placeholder: string }> = [
  { key: "ask", label: "Ask Me Anything", hint: "open questions, answered from the record", placeholder: "Ask {name} anything about its history…" },
  { key: "challenge", label: "Challenge Me", hint: "dispute a decision; it answers with evidence and concedes real mistakes", placeholder: "Challenge one of {name}'s decisions…" },
  { key: "story", label: "Tell Me My Story", hint: "its history, narrated in its own character", starter: "Tell me your story.", placeholder: "Ask for a chapter of its story…" },
  { key: "roast", label: "Roast My Architecture", hint: "it mocks its own code, every jab cited", starter: "Go on, roast your architecture.", placeholder: "Point it at a part of its code to roast…" },
  { key: "unfinished", label: "What Did I Never Finish?", hint: "its unfinished ambitions and the records behind them", starter: "What did you never finish?", placeholder: "Ask about a plan it never completed…" },
];

type SeanceContext = { kind: "scenario" | "transmission"; id?: string } | null;

function parseContext(value: string | null): SeanceContext {
  if (!value) return null;
  if (value === "transmission") return { kind: "transmission" };
  if (value.startsWith("scenario:")) return { kind: "scenario", id: value.slice("scenario:".length) };
  return null;
}

const FALLBACK: SeancePrompts = { ghost_name: null, categories: [{ key: "origins", title: "Begin", questions: ["Who created you?", "What were you originally built for?", "Were you successful?"] }] };

export default function SeanceView() {
  const repo = useRepository();
  const storageKey = `aftercode:seance:${repo.id}`;
  const params = useSearchParams();
  const router = useRouter();
  const prefill = params.get("q") ?? "";
  const requestedMode = params.get("mode") as ConversationMode | null;
  const [mode, setMode] = useState<ConversationMode>(MODES.some((m) => m.key === requestedMode) ? (requestedMode as ConversationMode) : "ask");
  const [context, setContext] = useState<SeanceContext>(() => parseContext(params.get("context")));
  const [ghostState, setGhostState] = useState<GhostState>("idle");
  const stateTimers = useRef<ReturnType<typeof setTimeout>[]>([]);
  const autoAsked = useRef(false);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [input, setInput] = useState(prefill);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [restoring, setRestoring] = useState(true);
  const [highlight, setHighlight] = useState<string | null>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const { open } = useEvidence();

  const ghost = useApi<Ghost>(`/repositories/${repo.id}/ghost`, { pollMs: 2500, shouldPoll: (g) => g?.persona_status === "composing" });
  const health = useApi<Health>("/health");
  const prompts = useApi<SeancePrompts>(`/repositories/${repo.id}/seance-prompts`);

  useEffect(() => {
    let cancelled = false;
    const saved = window.sessionStorage.getItem(storageKey);
    const restore = async () => {
      if (saved) {
        try {
          const conversation = await apiGet<Conversation>(`/conversations/${saved}`);
          if (!cancelled && conversation.repository_id === repo.id) {
            setConversationId(conversation.id);
            setMessages(conversation.messages);
          }
        } catch {
          window.sessionStorage.removeItem(storageKey);
        }
      }
      if (!cancelled) setRestoring(false);
    };
    void restore();
    return () => {
      cancelled = true;
    };
  }, [repo.id, storageKey]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages.length, pending]);

  const ask = useCallback(
    async (text: string) => {
      const question = text.trim();
      if (!question || pending) return;
      setError(null);
      setPending(true);
      setInput("");
      const optimistic: ChatMessage = { id: `local-${Date.now()}`, role: "user", content: question, evidence: [], metadata: {}, created_at: new Date().toISOString() };
      setMessages((current) => [...current, optimistic]);
      // the ghost searches its records, then recalls; it speaks (in the state the answer calls for), then settles
      stateTimers.current.forEach(clearTimeout);
      setGhostState("investigating");
      stateTimers.current = [setTimeout(() => setGhostState("recalling"), 1400)];
      try {
        const response = await apiPost<ChatResponse>(`/repositories/${repo.id}/chat`, { message: question, conversation_id: conversationId, mode, context });
        setConversationId(response.conversation_id);
        window.sessionStorage.setItem(storageKey, response.conversation_id);
        setMessages((current) => [...current, response.message]);
        stateTimers.current.forEach(clearTimeout);
        const speaking = response.message.metadata.ghost_state ?? "speaking";
        setGhostState(speaking);
        const words = response.message.content.split(/\s+/).length;
        stateTimers.current = [setTimeout(() => setGhostState(speaking === "uncertain" ? "uncertain" : "idle"), Math.min(9000, 1800 + words * 55))];
        if (speaking === "uncertain") stateTimers.current.push(setTimeout(() => setGhostState("idle"), 14000));
      } catch (err) {
        stateTimers.current.forEach(clearTimeout);
        setGhostState("uncertain");
        stateTimers.current = [setTimeout(() => setGhostState("idle"), 4000)];
        setMessages((current) => current.filter((m) => m.id !== optimistic.id));
        setInput(question);
        setError(err instanceof ApiError ? err.message : "The ghost did not answer.");
      } finally {
        setPending(false);
        inputRef.current?.focus();
      }
    },
    [conversationId, pending, repo.id, storageKey, mode, context],
  );

  useEffect(() => () => stateTimers.current.forEach(clearTimeout), []);

  // arriving from the Last Transmission or the What If Engine with a question to ask: ask it once
  useEffect(() => {
    if (restoring || autoAsked.current || params.get("ask") !== "1" || !prefill) return;
    autoAsked.current = true;
    void ask(prefill);
    const next = new URLSearchParams(params.toString());
    next.delete("ask");
    next.delete("q");
    router.replace(`?${next.toString()}`, { scroll: false });
  }, [restoring, params, prefill, ask, router]);

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    void ask(input);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      void ask(input);
    }
  };
  const reset = () => {
    window.sessionStorage.removeItem(storageKey);
    setConversationId(null);
    setMessages([]);
    setError(null);
  };

  // every record cited so far, latest answer first
  const records = useMemo(() => {
    const seen = new Map<string, Evidence>();
    for (let i = messages.length - 1; i >= 0; i--) for (const item of messages[i].evidence) if (!seen.has(item.key)) seen.set(item.key, item);
    return [...seen.values()];
  }, [messages]);
  const lastKeys = useMemo(() => new Set(messages.filter((m) => m.role === "assistant").at(-1)?.evidence.map((e) => e.key) ?? []), [messages]);
  const asked = new Set(messages.filter((m) => m.role === "user").map((m) => m.content));
  const categories = (prompts.data ?? FALLBACK).categories.map((c) => ({ ...c, questions: c.questions.filter((q) => !asked.has(q)) })).filter((c) => c.questions.length > 0);
  const questions = categories.flatMap((c) => c.questions);
  const llm = health.data?.analysis.mode === "llm";
  const persona = ghost.data?.persona ?? null;
  const name = persona?.ghost_name ?? repo.name;
  const activeMode = MODES.find((m) => m.key === mode) ?? MODES[0];
  const placeholder = activeMode.placeholder.replace("{name}", name);
  const contextTitle = messages.filter((m) => m.role === "assistant").at(-1)?.metadata.context?.title
    ?? (context?.kind === "transmission" ? "The Last Transmission" : context?.kind === "scenario" ? "a What If scenario" : null);

  return (
    <div className="mx-auto grid max-w-[1500px] gap-8 lg:h-[calc(100vh-120px)] lg:grid-cols-[17rem_minmax(0,1fr)_20rem]">
      {/* ---------------------------------------------------------------- the presence */}
      <aside className="hidden flex-col lg:flex">
        <div className="relative">
          <Specter size={190} presence={1} state={ghostState} />
          <p className="meta absolute bottom-1 left-0 text-fog" aria-live="polite">
            <span className={ghostState === "idle" ? "" : "text-cyan"}>{GHOST_STATE_LABEL[ghostState]}</span>
          </p>
        </div>
        <p className="meta mt-2 text-teal">The ghost of {repo.full_name}</p>
        <p className="display text-[1.9rem] leading-tight text-ivory">{name}</p>
        {persona && (
          <p className="mt-1 flex flex-wrap items-baseline gap-x-2">
            {persona.alias && <span className="code text-cyan">“{persona.alias}”</span>}
            <span className="text-[13px] italic text-parchment">{persona.archetype}</span>
          </p>
        )}
        {persona ? (
          <p className="statement mt-4 text-[1.05rem] italic leading-snug text-cyan">“{persona.signature_expression}”</p>
        ) : (
          ghost.data && <p className="mt-2 text-[13px] italic leading-relaxed text-mist">{ghost.data.identity}</p>
        )}
        <div className="mt-6 border-t border-line pt-4">
          <p className="meta text-mist">Voice</p>
          {health.data ? (
            llm ? (
              <p className="mt-1.5 text-[13px] leading-relaxed text-parchment">
                Speaking through <span className="code text-teal">{health.data.analysis.model}</span>. It answers only from records retrieved for each question, and cites them.
                {persona && <span className="mt-2 block text-mist">{persona.communication_style}</span>}
              </p>
            ) : (
              <p className="mt-1.5 text-[13px] leading-relaxed text-amber">No language model is configured. Replies are quoted from the archive, not composed.</p>
            )
          ) : (
            <div className="skeleton mt-2 h-8" />
          )}
        </div>
        <p className="mt-4 text-[12px] leading-relaxed text-fog">It speaks as the repository, never as its contributors. Its character is an interpretation of the record; its facts come only from the record, and it says when the record falls silent.</p>
        {messages.length > 0 && (
          <button type="button" onClick={reset} className="meta mt-auto self-start text-fog hover:text-rust">
            end the séance
          </button>
        )}
      </aside>

      {/* ---------------------------------------------------------------- conversation */}
      <section className="flex min-h-[70vh] flex-col lg:min-h-0">
        <div className="mb-3">
          <div role="tablist" aria-label="Conversation mode" className="flex flex-wrap gap-x-5 gap-y-1 border-b border-line">
            {MODES.map((m) => (
              <button
                key={m.key}
                type="button"
                role="tab"
                aria-selected={mode === m.key}
                title={m.hint}
                onClick={() => setMode(m.key)}
                className={`meta -mb-px shrink-0 border-b pb-2.5 transition ${mode === m.key ? "border-teal text-ivory" : "border-transparent text-fog hover:text-cyan"}`}
              >
                {m.label}
              </button>
            ))}
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1">
            <p className="text-[12.5px] text-mist">{activeMode.hint}</p>
            {context && contextTitle && (
              <p className="inline-flex items-center gap-2 border border-violet/40 px-2.5 py-1 text-[12px] text-violet">
                <span className="meta">{context.kind === "scenario" ? "discussing a hypothetical future" : "from the final chapter"}</span>
                <span className="text-parchment">{contextTitle}</span>
                <button type="button" onClick={() => setContext(null)} aria-label="Stop discussing it" className="text-fog hover:text-ivory">
                  ×
                </button>
              </p>
            )}
          </div>
        </div>
        <div className="quiet-scroll flex-1 overflow-y-auto pr-1" aria-live="polite">
          {restoring ? (
            <p className="meta pt-10 text-fog">listening<span className="animate-caret">_</span></p>
          ) : messages.length === 0 && activeMode.starter ? (
            <ModeStart name={name} mode={activeMode} onAsk={(q) => void ask(q)} />
          ) : messages.length === 0 ? (
            <Opening name={name} persona={persona} categories={categories} onAsk={(q) => void ask(q)} llm={llm} />
          ) : (
            <ol className="space-y-12 pb-6 pt-4">
              {messages.map((message) => (
                <li key={message.id}>
                  {message.role === "user" ? (
                    <div className="max-w-3xl">
                      <p className="meta text-fog">You asked</p>
                      <p className="statement mt-1.5 text-[1.55rem] text-ivory">{message.content}</p>
                    </div>
                  ) : (
                    <Reply message={message} repoId={repo.id} name={name} onCite={setHighlight} />
                  )}
                </li>
              ))}
              {pending && (
                <li className="flex items-center gap-4">
                  <span className="relative h-2 w-28 overflow-hidden bg-line">
                    <span className="absolute inset-y-0 w-1/3 animate-sweep bg-teal/70" />
                  </span>
                  <span className="meta text-mist">
                    {name} is {GHOST_STATE_LABEL[ghostState === "idle" ? "investigating" : ghostState]}
                  </span>
                </li>
              )}
            </ol>
          )}
          <div ref={endRef} />
        </div>

        {messages.length > 0 && !pending && questions.length > 0 && (
          <div className="mt-3 flex gap-2 overflow-x-auto pb-1">
            {questions.slice(0, 4).map((q) => (
              <button key={q} type="button" onClick={() => void ask(q)} className="shrink-0 border border-line px-3 py-1.5 text-[12.5px] text-mist transition hover:border-teal/60 hover:text-ivory">
                {q}
              </button>
            ))}
          </div>
        )}

        <form onSubmit={onSubmit} className="mt-3">
          {error && (
            <p role="alert" className="mb-2 text-[13px] text-rust">
              {error}
            </p>
          )}
          <div className="flex items-end gap-3 border-b border-linehi pb-2 focus-within:border-teal">
            <textarea
              ref={inputRef}
              rows={1}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={onKeyDown}
              maxLength={2000}
              placeholder={placeholder}
              aria-label="Your question"
              className="statement max-h-36 min-h-[2.6rem] flex-1 resize-none bg-transparent py-2 text-[1.3rem] text-ivory placeholder:text-fog focus:outline-none"
            />
            <button type="submit" disabled={pending || !input.trim()} className="meta mb-2 border border-teal/60 px-4 py-2 text-teal transition hover:bg-teal/10 disabled:opacity-30">
              ask
            </button>
          </div>
          <p className="meta mt-2 text-fog">enter to ask · shift + enter for a new line</p>
        </form>
      </section>

      {/* ---------------------------------------------------------------- records in play */}
      <aside className="flex min-h-0 flex-col border-t border-line pt-6 lg:border-l lg:border-t-0 lg:pl-6 lg:pt-0">
        <p className="meta text-mist">Records in play {records.length > 0 && <span className="text-fog">· {records.length}</span>}</p>
        <p className="mt-1 text-[12px] text-fog">Every record the ghost has cited in this séance.</p>
        <div className="quiet-scroll mt-5 flex-1 overflow-y-auto pr-1">
          {records.length === 0 ? (
            <p className="text-[13px] leading-relaxed text-mist">Nothing cited yet. Small talk needs no records; when the ghost speaks of its history, the records behind it appear here.</p>
          ) : (
            <ul className="space-y-3.5">
              {records.map((item) => (
                <SourceRow
                  key={`${item.key}-${highlight === item.key}`}
                  item={item}
                  defaultOpen={highlight === item.key}
                  className={`transition ${highlight === item.key ? "bg-teal/[0.07]" : lastKeys.has(item.key) ? "" : "opacity-70"}`}
                />
              ))}
            </ul>
          )}
        </div>
        {records.length > 0 && (
          <button type="button" onClick={() => open({ title: "Every record cited in this séance", subtitle: `${records.length} records`, evidence: records })} className="meta mt-4 self-start text-teal hover:text-cyan">
            open them all
          </button>
        )}
      </aside>
    </div>
  );
}

function Opening({ name, persona, categories, onAsk, llm }: { name: string; persona: Ghost["persona"]; categories: SeancePrompts["categories"]; onAsk: (q: string) => void; llm: boolean }) {
  const [chosen, setChosen] = useState(categories[0]?.key ?? "");
  const active = categories.find((c) => c.key === chosen) ?? categories[0];
  return (
    <div className="flex min-h-[60vh] flex-col justify-center py-6">
      <div className="lg:hidden">
        <Specter size={120} presence={0.9} />
      </div>
      <p className="meta text-teal">The Séance</p>
      <h1 className="display mt-3 text-[clamp(2.4rem,4.5vw,4rem)] text-ivory">
        The circle is open. <span className="italic text-parchment">{name} is listening.</span>
      </h1>
      {persona ? (
        <blockquote className="mt-5 max-w-2xl border-l-2 border-teal/60 pl-5">
          <p className="statement text-[1.3rem] italic leading-snug text-ivory">“{persona.introduction}”</p>
        </blockquote>
      ) : null}
      <p className="mt-4 max-w-xl text-[14.5px] leading-relaxed text-mist">
        {llm
          ? `${name} answers in its own voice. Everything it states about its history comes from the records, with every source marked; small talk and imagination are just its character talking.`
          : "No language model is configured, so the ghost cannot compose answers: it will lay out the findings and records nearest to your question."}
      </p>
      {active && (
        <div className="mt-8 max-w-3xl">
          <div role="tablist" aria-label="Kinds of question" className="flex flex-wrap gap-x-5 gap-y-2 border-b border-line">
            {categories.map((c) => (
              <button
                key={c.key}
                type="button"
                role="tab"
                aria-selected={c.key === active.key}
                onClick={() => setChosen(c.key)}
                className={`meta -mb-px border-b pb-2.5 transition ${c.key === active.key ? "border-teal text-ivory" : "border-transparent text-fog hover:text-cyan"}`}
              >
                {c.title}
              </button>
            ))}
          </div>
          <ul className="mt-4 grid gap-px border border-line bg-line sm:grid-cols-2">
            {active.questions.map((q, i) => (
              <li key={q}>
                <motion.button
                  type="button"
                  initial={{ opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ delay: 0.05 + i * 0.05 }}
                  onClick={() => onAsk(q)}
                  className="group flex h-full w-full items-start gap-3 bg-abyss p-4 text-left transition hover:bg-graphite"
                >
                  <span className="code pt-1 text-fog">{String(i + 1).padStart(2, "0")}</span>
                  <span className="statement text-[1.1rem] text-parchment group-hover:text-ivory">{q}</span>
                </motion.button>
              </li>
            ))}
            {active.questions.length % 2 === 1 && <li aria-hidden className="hidden bg-abyss sm:block" />}
          </ul>
          <p className="meta mt-3 text-fog">or ask anything below</p>
        </div>
      )}
    </div>
  );
}

function Reply({ message, repoId, name, onCite }: { message: ChatMessage; repoId: string; name: string; onCite: (key: string) => void }) {
  const { open } = useEvidence();
  const sources: Record<string, Evidence> = {};
  for (const item of message.evidence) sources[item.key] = item;
  const meta = message.metadata;
  // small talk and banter state no history, so an empty evidence list is expected, not a failure
  const conversational = meta.register === "conversational" && message.evidence.length === 0;
  const uncited = meta.uncited_claims ?? [];
  const grounded = meta.grounded !== false;
  const composed = meta.mode === "llm";
  return (
    <motion.article initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} className="max-w-3xl">
      <p className={`meta ${composed ? "text-teal" : "text-amber"}`}>
        {composed
          ? `${meta.ghost_name ?? name} answers`
          : meta.llm_error
            ? <span title={meta.llm_error}>Quoted from the archive · the language model could not answer{/quota/i.test(meta.llm_error) ? " (its quota is used up)" : ""}</span>
            : "Quoted from the archive · no language model"}
        {meta.follow_up && meta.focus?.subject ? (
          <span className="text-fog"> · following “{meta.focus.subject.length > 60 ? `${meta.focus.subject.slice(0, 59)}…` : meta.focus.subject}”</span>
        ) : null}
        {meta.conversation_mode && meta.conversation_mode !== "ask" ? (
          <span className="text-fog"> · {MODES.find((m) => m.key === meta.conversation_mode)?.label.toLowerCase()}</span>
        ) : null}
      </p>
      <div className={`mt-3 border-l-2 pl-5 ${grounded || conversational ? "border-teal/50" : "border-violet/60"}`}>
        <CitedText text={message.content} sources={sources} className="prose-body text-[16px] leading-[1.8] text-parchment" />
        {meta.claims && meta.claims.length > 0 && <Claims claims={meta.claims} sources={sources} onCite={onCite} />}
        {meta.uncertainty && (
          <p className="mt-4 text-[13.5px] italic leading-relaxed text-mist">
            <span className="meta mr-2 not-italic text-violet">what the records cannot say</span>
            {meta.uncertainty}
          </p>
        )}
      </div>
      <div className="mt-4 flex flex-wrap items-center gap-x-5 gap-y-2 pl-5">
        {message.evidence.length > 0 ? (
          <>
            <button type="button" onClick={() => open({ title: "Evidence for this answer", subtitle: `${message.evidence.length} cited records`, evidence: message.evidence })} className="meta inline-flex items-center gap-2 text-teal hover:text-cyan">
              <span className="h-px w-5 bg-current" /> {message.evidence.length} sources
            </button>
            <span className="flex flex-wrap gap-x-2 gap-y-1">
              {message.evidence.slice(0, 5).map((item) => (
                <CitationChip key={item.key} item={item} onActivate={onCite} />
              ))}
            </span>
            <Link href={graphHref(repoId, `key:${message.evidence[0].key}`)} className="meta text-mist hover:text-cyan">
              Living Memory →
            </Link>
          </>
        ) : conversational ? (
          <span className="meta text-fog">in character · no records needed</span>
        ) : (
          <span className="meta text-violet">no supporting record</span>
        )}
        {!grounded && !conversational && message.evidence.length > 0 && uncited.length === 0 && (
          <span className="meta text-violet">not fully grounded in the records</span>
        )}
        {uncited.length > 0 && (
          <span className="meta text-violet" title={uncited.join("\n")}>
            {uncited.length === 1 ? "1 detail" : `${uncited.length} details`} not backed by a cited record
          </span>
        )}
      </div>
    </motion.article>
  );
}


/** A mode that begins with the ghost speaking first: one clear way in. */
function ModeStart({ name, mode, onAsk }: { name: string; mode: (typeof MODES)[number]; onAsk: (q: string) => void }) {
  return (
    <div className="flex min-h-[50vh] flex-col justify-center py-6">
      <p className="meta text-teal">{mode.label}</p>
      <h2 className="display mt-3 max-w-2xl text-[clamp(2rem,3.6vw,3.2rem)] text-ivory">{mode.hint.charAt(0).toUpperCase() + mode.hint.slice(1)}.</h2>
      <button type="button" onClick={() => onAsk(mode.starter ?? "")} className="group mt-7 inline-flex w-fit items-center gap-3 border border-teal/60 px-5 py-3 text-teal transition hover:bg-teal/10">
        <span className="statement text-[1.2rem] text-ivory">“{mode.starter}”</span>
        <span className="meta">ask {name}</span>
      </button>
      <p className="meta mt-3 text-fog">or write your own below</p>
    </div>
  );
}

/** Each factual sentence the ghost said, with how far its records carry it. */
function Claims({ claims, sources, onCite }: { claims: NonNullable<ChatMessage["metadata"]["claims"]>; sources: Record<string, Evidence>; onCite: (key: string) => void }) {
  const [open, setOpen] = useState(false);
  const counts = claims.reduce<Record<string, number>>((acc, c) => ({ ...acc, [c.classification]: (acc[c.classification] ?? 0) + 1 }), {});
  const order = ["EXPLICIT", "INFERRED", "SPECULATIVE", "CONTRADICTED", "UNVERIFIED"].filter((k) => counts[k]);
  return (
    <div className="mt-4">
      <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} className="flex flex-wrap items-center gap-x-4 gap-y-1 text-left">
        <span className="meta text-fog">{claims.length} {claims.length === 1 ? "claim" : "claims"}</span>
        {order.map((k) => (
          <span key={k} className="inline-flex items-center gap-1.5">
            <ClassMark value={k} />
            <span className="code text-fog">{counts[k]}</span>
          </span>
        ))}
        <span className="meta text-fog">{open ? "hide" : "show each"}</span>
      </button>
      {open && (
        <ol className="mt-3 space-y-2 border-l border-line pl-4">
          {claims.map((c, i) => (
            <li key={i} className="text-[13.5px] leading-relaxed text-parchment">
              <span className="mr-2 align-middle"><ClassMark value={c.classification} /></span>
              {c.text}
              {c.keys.map((k) => (
                <button key={k} type="button" onClick={() => onCite(k)} className="code ml-2 text-teal hover:text-cyan" title={sources[k]?.title ?? k}>
                  [{k}]
                </button>
              ))}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
