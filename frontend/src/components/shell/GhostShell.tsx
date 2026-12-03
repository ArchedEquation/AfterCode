"use client";

import { motion } from "motion/react";
import Link from "next/link";
import { useParams, usePathname, useRouter } from "next/navigation";
import { useEffect, type ReactNode } from "react";

import { EvidenceProvider } from "@/components/evidence";
import { Specter } from "@/components/Specter";
import { useApi } from "@/lib/api";
import { formatNumber, humanize, since, year } from "@/lib/format";
import { RepositoryContext } from "@/lib/repository";
import type { Repository } from "@/lib/types";

type SectionKey = "identity" | "archive" | "decisions" | "ambitions" | "seance" | "graph" | "transmission" | "whatif" | "report";

interface Section {
  key: Exclude<SectionKey, "report">;
  slug: string;
  label: string;
  hint: string;
  icon: ReactNode;
}

/* Each glyph says what the room is for: a figure, strata, a fork, an arc left open, a flame, a constellation. */
const SECTIONS: Section[] = [
  {
    key: "identity",
    slug: "",
    label: "Ghost Identity",
    hint: "who it was",
    icon: <path d="M10 2.8c-3.6 0-5.8 2.7-5.8 6.2v8.2l1.9-1.5 1.95 1.5 1.95-1.5 1.95 1.5 1.95-1.5 1.9 1.5V9c0-3.5-2.2-6.2-5.8-6.2ZM8 8.6v1.4M12 8.6v1.4" />,
  },
  {
    key: "archive",
    slug: "/archive",
    label: "Memory Archive",
    hint: "what happened, when",
    icon: <path d="M2.5 6c2.5-1.6 5-1.6 7.5 0s5 1.6 7.5 0M2.5 10.5c2.5-1.6 5-1.6 7.5 0s5 1.6 7.5 0M2.5 15c2.5-1.6 5-1.6 7.5 0s5 1.6 7.5 0" />,
  },
  {
    key: "decisions",
    slug: "/decisions",
    label: "Decision Chamber",
    hint: "why it looks this way",
    icon: <path d="M10 17.5v-7M10 10.5 5 4.5M10 10.5l5-6M3.6 3.2h2.8M13.6 3.2h2.8" />,
  },
  {
    key: "ambitions",
    slug: "/ambitions",
    label: "Lost Ambitions",
    hint: "what it meant to become",
    icon: <path d="M15.6 6.2A6.5 6.5 0 1 0 16.5 10M16.5 10l.01.01M16.1 7.6l.01.01" />,
  },
  {
    key: "seance",
    slug: "/seance",
    label: "Séance",
    hint: "ask it, with sources",
    icon: <path d="M10 2.5c2 2.6 2.7 4.5 1.6 6.3-.7 1.2-2.5 1.2-3.2 0C7.3 7 8 5.1 10 2.5ZM7 11.5h6v6H7z" />,
  },
  {
    key: "graph",
    slug: "/graph",
    label: "Living Memory",
    hint: "the whole record, connected",
    icon: <path d="M4.5 5.5a1.5 1.5 0 1 0 0-.01M15.5 4.5a1.5 1.5 0 1 0 0-.01M10.5 11a1.6 1.6 0 1 0 0-.01M5 16a1.4 1.4 0 1 0 0-.01M15.5 15.5a1.5 1.5 0 1 0 0-.01M5.7 6.5l3.8 3.4M14.4 5.6l-3 4M9.4 12.3 6 15M11.7 12.2l2.7 2.4" />,
  },
  {
    key: "transmission",
    slug: "/transmission",
    label: "The Last Transmission",
    hint: "its final chapter",
    // a signal source whose waves fade on one side: the last thing it sent
    icon: <path d="M10 11.2a1.2 1.2 0 1 0 0-.01M10 12.4v5.1M7.2 8.4a4 4 0 0 0 0 5.6M12.8 8.4a4 4 0 0 1 0 5.6M4.7 5.9a7.5 7.5 0 0 0 0 10.6M15.3 5.9a7.5 7.5 0 0 1 1.2 1.6" />,
  },
  {
    key: "whatif",
    slug: "/whatif",
    label: "What If Engine",
    hint: "the futures it never reached",
    // one line of history, splitting into futures
    icon: <path d="M2.5 10h5.5M8 10c2.5 0 3.5-5 7-5.5M8 10c2.5 0 3.5 5 7 5.5M8 10h9.5M15 4.5h2.5M15 15.5h2.5M8 10a.9.9 0 1 0 0-.01" />,
  },
];

function sectionOf(pathname: string, base: string): SectionKey {
  const rest = pathname.slice(base.length);
  if (rest.startsWith("/report")) return "report";
  return SECTIONS.find((s) => s.slug && rest.startsWith(s.slug))?.key ?? "identity";
}

function Icon({ children, className = "h-5 w-5" }: { children: ReactNode; className?: string }) {
  return (
    <svg viewBox="0 0 20 20" className={className} fill="none" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round">
      {children}
    </svg>
  );
}

/** Statistics that matter for the room you are in. */
function contextStats(section: SectionKey, repo: Repository): Array<[string, string]> {
  const s = repo.stats;
  switch (section) {
    case "identity":
      return [["commits", formatNumber(s.commits)], ["contributors", formatNumber(s.contributors)], ["releases", formatNumber(s.releases)], ["stars", formatNumber(repo.github.stargazers_count)]];
    case "archive":
      return [["events", formatNumber(s.events)], ["commits", formatNumber(s.total_commits ?? s.commits)], ["last commit", since(repo.last_commit_at)]];
    case "decisions":
      return [["issues + PRs", formatNumber((s.issues ?? 0) + (s.pull_requests ?? 0))], ["links", formatNumber(s.relationships)]];
    case "ambitions":
      return [["issues", formatNumber(s.issues)], ["pull requests", formatNumber(s.pull_requests)], ["code markers", formatNumber(s.todo_markers)]];
    case "seance":
      return [["records to draw on", formatNumber(s.evidence)]];
    case "transmission":
      return [["last commit", since(repo.last_commit_at)], ["pull requests", formatNumber(s.pull_requests)]];
    default:
      return [];
  }
}

export function GhostShell({ children }: { children: ReactNode }) {
  const { id } = useParams<{ id: string }>();
  const pathname = usePathname();
  const router = useRouter();
  const repo = useApi<Repository>(`/repositories/${id}`);
  const base = `/ghost/${id}`;
  const section = sectionOf(pathname, base);
  const immersive = section === "graph" || section === "whatif" || section === "transmission";

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const el = event.target as HTMLElement | null;
      if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable)) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const n = Number(event.key);
      if (n >= 1 && n <= SECTIONS.length) router.push(`${base}${SECTIONS[n - 1].slug}`);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [base, router]);

  const archived = repo.data?.github.archived;
  return (
    <RepositoryContext.Provider value={repo.data}>
      <EvidenceProvider>
        {/* navigation rail */}
        <nav aria-label="Investigation" className="no-print fixed left-4 top-1/2 z-50 hidden -translate-y-1/2 lg:block">
          <div className="instrument flex flex-col items-center gap-1 px-1.5 py-3">
            <Link href="/" className="mb-2 grid h-10 w-10 place-items-center text-ivory" aria-label="Aftercode — back to the Summoning Chamber" title="Summoning Chamber">
              <span className="display text-[1.35rem] leading-none">A<span className="text-teal">c</span></span>
            </Link>
            {SECTIONS.map((item, index) => {
              const active = section === item.key;
              return (
                <Link key={item.key} href={`${base}${item.slug}`} aria-current={active ? "page" : undefined} className={`group relative grid h-11 w-11 place-items-center transition ${active ? "text-teal" : "text-mist hover:text-ivory"}`}>
                  {active && <motion.span layoutId="rail-active" className="absolute -left-1.5 top-2 h-7 w-[2px] bg-teal shadow-[0_0_10px_var(--color-teal)]" />}
                  <Icon>{item.icon}</Icon>
                  <span className="pointer-events-none absolute left-full top-1/2 ml-3 -translate-y-1/2 translate-x-[-6px] whitespace-nowrap opacity-0 transition duration-200 group-hover:translate-x-0 group-hover:opacity-100 group-focus-visible:translate-x-0 group-focus-visible:opacity-100">
                    <span className="instrument block px-3 py-2">
                      <span className="block text-[13px] text-ivory">{item.label}</span>
                      <span className="meta text-fog">
                        {index + 1} · {item.hint}
                      </span>
                    </span>
                  </span>
                </Link>
              );
            })}
            <span className="my-1.5 h-px w-6 bg-line" />
            <Link href={`${base}/report`} aria-current={section === "report" ? "page" : undefined} title="Archaeological report" className={`grid h-10 w-10 place-items-center ${section === "report" ? "text-teal" : "text-fog hover:text-ivory"}`}>
              <Icon className="h-[18px] w-[18px]">
                <path d="M5 2.5h7l3 3v12H5Z M12 2.5v3h3M7.5 9h5M7.5 12h5M7.5 15h3" />
              </Icon>
            </Link>
          </div>
        </nav>

        {/* repository context */}
        <header className={`no-print fixed inset-x-0 top-0 z-40 ${immersive ? "" : "scrim-top"} lg:pl-[92px]`}>
          <div className="flex h-[68px] items-center gap-5 px-4 sm:px-6">
            <Link href="/" className="display text-[1.3rem] text-ivory lg:hidden" aria-label="Aftercode home">
              A<span className="text-teal">c</span>
            </Link>
            {repo.data ? (
              <div className="flex min-w-0 flex-1 items-baseline gap-x-4">
                {repo.data.ghost_name && (
                  <Link href={`/ghost/${repo.data.id}`} className="hidden min-w-0 shrink-0 truncate sm:block" title="Meet the ghost">
                    <span className="display text-[1.45rem] text-ivory">{repo.data.ghost_name}</span>
                  </Link>
                )}
                <a href={repo.data.repository_url} target="_blank" rel="noopener noreferrer" className="min-w-0 truncate" title="Open on GitHub">
                  <span className="text-[13px] text-mist">{repo.data.owner} / </span>
                  <span className={repo.data.ghost_name ? "code text-[13px] text-parchment" : "display text-[1.45rem] text-ivory"}>{repo.data.name}</span>
                </a>
                <span className="meta hidden shrink-0 text-parchment sm:inline">
                  {year(repo.data.created_at)} — {year(repo.data.last_commit_at)}
                </span>
                <span className={`meta hidden shrink-0 md:inline ${archived ? "text-amber" : "text-fog"}`}>
                  {archived ? "archived on GitHub" : repo.data.last_commit_at ? `last commit ${since(repo.data.last_commit_at)}` : ""}
                </span>
              </div>
            ) : (
              <div className="skeleton h-5 w-56" />
            )}
            {repo.data && (
              <dl className="hidden items-baseline gap-5 xl:flex">
                {contextStats(section, repo.data).map(([label, value]) => (
                  <div key={label} className="text-right">
                    <dd className="code text-[13px] text-ivory">{value}</dd>
                    <dt className="meta text-[9.5px] text-fog">{label}</dt>
                  </div>
                ))}
              </dl>
            )}
          </div>
        </header>

        {/* mobile navigation */}
        <nav aria-label="Investigation" className="no-print instrument fixed inset-x-0 bottom-0 z-50 flex justify-around border-x-0 border-b-0 lg:hidden">
          {SECTIONS.map((item) => {
            const active = section === item.key;
            return (
              <Link key={item.key} href={`${base}${item.slug}`} aria-label={item.label} aria-current={active ? "page" : undefined} className={`grid h-14 flex-1 place-items-center ${active ? "text-teal" : "text-mist"}`}>
                <Icon>{item.icon}</Icon>
              </Link>
            );
          })}
        </nav>

        <main className={immersive ? "fixed inset-0" : "overflow-x-clip px-4 pb-28 pt-[92px] sm:px-6 lg:pb-20 lg:pl-[112px] lg:pr-10 print:p-0"}>
          {repo.loading ? (
            <ShellLoading />
          ) : repo.error ? (
            <ShellMessage title="The archive could not be opened" body={repo.error.message} />
          ) : repo.data && repo.data.status !== "ready" ? (
            <ShellMessage
              title={repo.data.status === "failed" ? "The summoning failed" : "The ghost has not manifested yet"}
              body={repo.data.error ?? `This repository is ${humanize(repo.data.status)}. Its history is still being recovered.`}
              action={{ href: `/?repo=${id}`, label: "Return to the Summoning Chamber" }}
            />
          ) : repo.data ? (
            <motion.div
              key={section}
              initial={immersive ? { opacity: 0, scale: 1.015 } : { opacity: 0, y: 12 }}
              animate={immersive ? { opacity: 1, scale: 1 } : { opacity: 1, y: 0 }}
              transition={{ duration: immersive ? 0.9 : 0.55, ease: [0.2, 0.7, 0.2, 1] }}
              className={immersive ? "absolute inset-0" : ""}
            >
              {children}
            </motion.div>
          ) : null}
        </main>
      </EvidenceProvider>
    </RepositoryContext.Provider>
  );
}

function ShellLoading() {
  return (
    <div role="status" className="flex min-h-[70vh] flex-col items-center justify-center gap-5">
      <Specter size={150} presence={0.55} active />
      <p className="meta text-mist">
        Opening the archive<span className="animate-caret">_</span>
      </p>
    </div>
  );
}

export function ShellMessage({ title, body, action }: { title: string; body: string; action?: { href: string; label: string } }) {
  return (
    <div className="mx-auto flex min-h-[60vh] max-w-xl flex-col justify-center">
      <p className="meta text-amber">Notice</p>
      <h1 className="display mt-3 text-4xl text-ivory">{title}</h1>
      <p className="mt-4 text-[15px] leading-relaxed text-parchment">{body}</p>
      {action && (
        <Link href={action.href} className="meta mt-7 inline-flex w-fit items-center gap-3 text-teal hover:text-cyan">
          <span className="h-px w-8 bg-current" /> {action.label}
        </Link>
      )}
    </div>
  );
}
