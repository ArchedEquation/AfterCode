/**
 * One visual vocabulary for every kind of thing Aftercode recovers.
 * The graph, lists, drawers and legends all read from here, so a commit looks like a commit
 * and a decision looks like a decision wherever it appears.
 */
import type { GraphNode } from "@/lib/types";

export type Shape =
  | "dot" // a point event
  | "ring" // an open question
  | "merge" // two streams joining
  | "diamond" // a published marker
  | "hex" // a deliberate choice
  | "partial" // something started, not finished
  | "beacon" // a moment that mattered
  | "identity" // a person
  | "block" // a structural component
  | "sheet" // a written document
  | "tick" // a mark left in code
  | "origin"; // the repository itself

export interface EntityStyle {
  label: string;
  plural: string;
  shape: Shape;
  color: string;
  region: Region;
  /** base radius in world units before weighting */
  size: number;
}

export type Region = "origins" | "evolution" | "discussions" | "architecture" | "contributors" | "decisions" | "unfinished" | "milestones";

export const COLORS = {
  teal: "#34d6c2",
  cyan: "#74e2f4",
  amber: "#f0b45c",
  violet: "#ab9de3",
  rust: "#e08c5e",
  ivory: "#ede7d9",
  mist: "#8d97a3",
  fog: "#5a6470",
  parchment: "#cbc5b6",
  tealDeep: "#1f8f86",
} as const;

export const ENTITIES: Record<string, EntityStyle> = {
  commit: { label: "Commit", plural: "Commits", shape: "dot", color: COLORS.cyan, region: "evolution", size: 3.2 },
  release: { label: "Release", plural: "Releases", shape: "diamond", color: COLORS.amber, region: "milestones", size: 6 },
  dependency_change: { label: "Dependency change", plural: "Dependency changes", shape: "hex", color: COLORS.mist, region: "architecture", size: 4 },
  architecture_change: { label: "Structure change", plural: "Structure changes", shape: "block", color: COLORS.amber, region: "architecture", size: 5.5 },
  issue: { label: "Issue", plural: "Issues", shape: "ring", color: COLORS.ivory, region: "discussions", size: 4.4 },
  pull_request: { label: "Pull request", plural: "Pull requests", shape: "merge", color: COLORS.ivory, region: "discussions", size: 4.6 },
  module: { label: "Directory", plural: "Architecture components", shape: "block", color: COLORS.teal, region: "architecture", size: 6.5 },
  manifest: { label: "Manifest", plural: "Manifests", shape: "sheet", color: COLORS.teal, region: "architecture", size: 5 },
  document: { label: "Document", plural: "Documents", shape: "sheet", color: COLORS.parchment, region: "origins", size: 4.6 },
  todo: { label: "Code marker", plural: "Code markers", shape: "tick", color: COLORS.violet, region: "unfinished", size: 3.2 },
  milestone_record: { label: "GitHub milestone", plural: "GitHub milestones", shape: "diamond", color: COLORS.violet, region: "unfinished", size: 5 },
  repository: { label: "Repository record", plural: "Repository record", shape: "origin", color: COLORS.ivory, region: "origins", size: 11 },
  decision: { label: "Decision", plural: "Decisions", shape: "hex", color: COLORS.amber, region: "decisions", size: 7.5 },
  ambition: { label: "Ambition", plural: "Ambitions", shape: "partial", color: COLORS.violet, region: "unfinished", size: 7 },
  milestone: { label: "Milestone", plural: "Milestones", shape: "beacon", color: COLORS.amber, region: "milestones", size: 7.5 },
  contributor: { label: "Contributor", plural: "Contributors", shape: "identity", color: COLORS.teal, region: "contributors", size: 7 },
};

const FALLBACK: EntityStyle = { label: "Record", plural: "Records", shape: "dot", color: COLORS.mist, region: "evolution", size: 3.5 };

/** The entity key of a graph node: findings and contributors by kind, records by source type. */
export function entityKey(node: Pick<GraphNode, "kind" | "type">): string {
  if (node.kind !== "evidence") return node.kind;
  return node.type === "milestone" ? "milestone_record" : node.type;
}

export function entityOf(node: Pick<GraphNode, "kind" | "type">): EntityStyle {
  return ENTITIES[entityKey(node)] ?? FALLBACK;
}

export function entityOfSource(sourceType: string): EntityStyle {
  return ENTITIES[sourceType === "milestone" ? "milestone_record" : sourceType] ?? FALLBACK;
}

export const REGIONS: Record<Region, { label: string; note: string }> = {
  origins: { label: "Origins", note: "the repository record and its founding documents" },
  evolution: { label: "Evolution", note: "the commit record" },
  milestones: { label: "Releases & milestones", note: "published releases and the moments the investigation judged to matter" },
  decisions: { label: "Decisions", note: "reconstructed engineering choices, grouped by kind" },
  discussions: { label: "Discussions", note: "issues and pull requests" },
  contributors: { label: "Contributors", note: "the people in the record, grouped by how much they committed" },
  architecture: { label: "Architecture & dependencies", note: "directories, manifests, structural and dependency changes" },
  unfinished: { label: "Unfinished work", note: "ambitions, plans and markers left in code" },
};

const DECISION_FACETS: Record<string, string> = {
  security: "Security",
  rejected_alternative: "Rejected alternatives",
  architecture: "Architecture",
  infrastructure: "Infrastructure",
  api_design: "API design",
  dependency: "Dependencies",
  dependencies: "Dependencies",
  tooling: "Tooling",
  testing: "Testing",
  performance: "Performance",
  process: "Process",
  deprecation: "Deprecation",
};

const MILESTONE_FACETS: Record<string, string> = {
  origin: "Beginnings & endings",
  last_activity: "Beginnings & endings",
  phase: "Periods",
  inactivity: "Silences",
  turning_point: "Turning points",
  release: "Releases",
  milestone: "Milestones",
};

function titleCase(text: string): string {
  const words = text.replace(/_/g, " ").trim();
  return words ? words[0].toUpperCase() + words.slice(1) : "Other";
}

/**
 * The sub-cluster a node belongs to inside its region. Every facet is read from the record
 * itself (a decision's recorded type, a milestone's kind, an ambition's status, a person's
 * commit count), so the clusters on the map are the repository's, not invented groupings.
 */
export function facetOf(node: Pick<GraphNode, "kind" | "type" | "status" | "summary">): string {
  switch (node.kind) {
    case "decision":
      return DECISION_FACETS[node.type] ?? titleCase(node.type);
    case "milestone":
      return MILESTONE_FACETS[node.type] ?? titleCase(node.type);
    case "ambition": {
      const status = node.status ?? node.type;
      if (status === "completed") return "Completed";
      if (status === "partially_implemented") return "Partly built";
      if (status === "unverified") return "Fate unrecorded";
      return "Open plans";
    }
    case "contributor": {
      const commits = Number((node.summary ?? "").match(/(\d+)/)?.[1] ?? 0);
      return commits >= 3 ? "Regular committers" : commits >= 1 ? "Occasional committers" : "Discussion only";
    }
    default:
      break;
  }
  switch (node.type) {
    case "release":
      return "Releases";
    case "issue":
      return "Issues";
    case "pull_request":
      return "Pull requests";
    case "module":
      return "Directories";
    case "manifest":
      return "Manifests";
    case "architecture_change":
      return "Structural changes";
    case "dependency_change":
      return "Dependency changes";
    case "todo":
      return "Markers in code";
    case "milestone":
      return "GitHub milestones";
    case "commit":
      return "Commits";
    default:
      return ENTITIES[node.type]?.plural ?? "Records";
  }
}

export interface RelationStyle {
  label: string;
  meaning: string;
  color: string;
  width: number;
  dash: number[];
  /** particles per second along the edge; 0 = none unless highlighted */
  flow: number;
}

export const RELATIONS: Record<string, RelationStyle> = {
  RESOLVES: { label: "resolves", meaning: "closes an issue or request", color: COLORS.teal, width: 1.3, dash: [], flow: 0.5 },
  IMPLEMENTS: { label: "implements", meaning: "carries out a pull request or finding", color: COLORS.cyan, width: 1.1, dash: [], flow: 0.45 },
  INTRODUCED_BY: { label: "introduced by", meaning: "a change first made by this commit", color: COLORS.mist, width: 0.9, dash: [], flow: 0.25 },
  MODIFIES: { label: "modifies", meaning: "edits a dependency manifest", color: COLORS.mist, width: 0.8, dash: [2, 3], flow: 0.2 },
  REFERENCES: { label: "references", meaning: "mentions or cites", color: COLORS.fog, width: 0.7, dash: [], flow: 0.15 },
  DEPENDS_ON: { label: "depends on", meaning: "code in one directory imports another", color: COLORS.teal, width: 1.2, dash: [6, 3], flow: 0.35 },
  DISCUSSED_IN: { label: "discussed in", meaning: "a decision's discussion thread", color: COLORS.amber, width: 1.1, dash: [], flow: 0.4 },
  PROPOSES: { label: "proposes", meaning: "where an ambition was stated", color: COLORS.violet, width: 1.1, dash: [], flow: 0.35 },
  CONTRADICTS: { label: "contradicts", meaning: "a record that conflicts with a finding", color: COLORS.rust, width: 1.4, dash: [3, 3], flow: 0.5 },
  AUTHORED_BY: { label: "authored by", meaning: "the recorded author of a record", color: COLORS.tealDeep, width: 0.6, dash: [1, 4], flow: 0 },
};

export function relationOf(type: string): RelationStyle {
  return RELATIONS[type] ?? { label: type.toLowerCase().replace(/_/g, " "), meaning: "related", color: COLORS.fog, width: 0.8, dash: [], flow: 0.1 };
}

export const AMBITION_STATUS: Record<string, { label: string; fill: number; note: string }> = {
  proposed: { label: "Proposed", fill: 0, note: "suggested; no commitment is on record" },
  planned: { label: "Planned", fill: 0.12, note: "on a roadmap, milestone or stated plan" },
  in_progress: { label: "In progress", fill: 0.4, note: "open work exists in the record" },
  partially_implemented: { label: "Partially implemented", fill: 0.65, note: "some code exists; markers show it is incomplete" },
  completed: { label: "Completed", fill: 1, note: "a commit or merged pull request resolves it" },
  unverified: { label: "Unverified", fill: -1, note: "the record is too thin to tell" },
};
export const AMBITION_ORDER = ["proposed", "planned", "in_progress", "partially_implemented", "completed", "unverified"];
