const DATE = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const MONTH = new Intl.DateTimeFormat("en-GB", { month: "short", year: "numeric", timeZone: "UTC" });
const NUMBER = new Intl.NumberFormat("en-US");

export function formatDate(value: string | null | undefined): string {
  if (!value) return "undated";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "undated" : DATE.format(date);
}

export function formatMonth(value: string | null | undefined): string {
  if (!value) return "";
  const date = new Date(value.length === 7 ? `${value}-01T00:00:00Z` : value);
  return Number.isNaN(date.getTime()) ? value : MONTH.format(date);
}

export function year(value: string | null | undefined): string {
  return value ? value.slice(0, 4) : "?";
}

export function formatNumber(value: number | undefined | null): string {
  return NUMBER.format(value ?? 0);
}

export function humanize(value: string): string {
  return value.replace(/_/g, " ");
}

/** How long ago, in the coarse units an epitaph would use. */
export function since(value: string | null | undefined): string {
  if (!value) return "";
  const days = Math.floor((Date.now() - new Date(value).getTime()) / 86_400_000);
  if (days < 1) return "today";
  if (days < 60) return `${days} days ago`;
  if (days < 730) return `${Math.floor(days / 30)} months ago`;
  return `${Math.floor(days / 365)} years ago`;
}

export const SOURCE_LABEL: Record<string, string> = {
  commit: "Commit",
  issue: "Issue",
  pull_request: "Pull request",
  release: "Release",
  document: "Document",
  todo: "Code marker",
  manifest: "Manifest",
  module: "Directory",
  dependency_change: "Dependency change",
  architecture_change: "Structure change",
  milestone: "GitHub milestone",
  repository: "Repository record",
};

export const EVENT_LABEL: Record<string, string> = {
  commit: "Commit",
  issue_opened: "Issue opened",
  issue_closed: "Issue closed",
  pull_request_created: "Pull request opened",
  pull_request_merged: "Pull request merged",
  release_published: "Release",
  file_created: "File added",
  file_deleted: "File deleted",
  dependency_changed: "Dependencies changed",
  architecture_changed: "Structure changed",
  roadmap_updated: "Roadmap updated",
};

export const RELATION_LABEL: Record<string, string> = {
  supports: "Supports",
  discussed_in: "Discussed in",
  implements: "Implemented by",
  proposes: "Proposed in",
  contradicts: "Contradicts",
};
