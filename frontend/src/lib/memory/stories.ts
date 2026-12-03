/**
 * Investigation paths: answer a question about one record by walking the links the record
 * actually has. Every step is a real edge of the graph (its type, origin and basis are shown),
 * steps are ordered by date, and a question is offered only when its record has the links to
 * answer it. Nothing is inferred to fill a gap: a missing step is reported as missing.
 */
import type { Model } from "@/lib/memory/model";

export interface StoryStep {
  /** the record at this step */
  node: number;
  /** the edge that ties it into the story, and the record on its other end */
  edge: number;
  anchor: number;
  /** where it sits in the story */
  role: string;
}

export interface Story {
  key: string;
  question: string;
  subject: number;
  steps: StoryStep[];
  /** what the record does not show, said plainly */
  gaps: string[];
}

interface Spec {
  key: string;
  question: (label: string) => string;
  applies: (entity: string) => boolean;
  /** relation types to follow from the subject, with the role each plays */
  follow: Array<{ types: string[]; role: string; direction?: "in" | "out" | "any" }>;
  /** follow a second hop from these roles (e.g. a commit's author) */
  then?: Array<{ from: string; types: string[]; role: string }>;
  gap: (found: Set<string>) => string[];
}

const SPECS: Spec[] = [
  {
    key: "why-decided",
    question: (l) => `Why was “${l}” decided?`,
    applies: (e) => e === "decision",
    follow: [
      { types: ["DISCUSSED_IN"], role: "discussed in" },
      { types: ["IMPLEMENTS"], role: "carried out by" },
      { types: ["REFERENCES"], role: "cited" },
      { types: ["CONTRADICTS"], role: "contradicted by" },
    ],
    gap: (f) => [
      ...(f.has("discussed in") ? [] : ["No discussion of this decision was recovered, so its reasons are not on record."]),
      ...(f.has("carried out by") ? [] : ["No record shows it being carried out."]),
    ],
  },
  {
    key: "what-happened",
    question: (l) => `What happened to “${l}”?`,
    applies: (e) => e === "ambition" || e === "todo" || e === "milestone_record",
    follow: [
      { types: ["PROPOSES"], role: "stated in" },
      { types: ["IMPLEMENTS", "RESOLVES"], role: "worked on in" },
      { types: ["REFERENCES"], role: "cited" },
      { types: ["CONTRADICTS"], role: "contradicted by" },
    ],
    gap: (f) => (f.has("worked on in") ? [] : ["No commit or merged pull request is linked to it: the record does not show it being built."]),
  },
  {
    key: "what-led",
    question: (l) => `What led to “${l}”?`,
    applies: (e) => e === "milestone" || e === "release" || e === "architecture_change",
    follow: [
      { types: ["REFERENCES", "IMPLEMENTS", "INTRODUCED_BY", "RESOLVES", "MODIFIES", "DISCUSSED_IN"], role: "linked record" },
    ],
    then: [{ from: "linked record", types: ["RESOLVES", "IMPLEMENTS", "DISCUSSED_IN"], role: "behind it" }],
    gap: (f) => (f.size ? ["Records are linked, not causes: these preceded or accompanied it."] : ["No record is linked to it."]),
  },
  {
    key: "who-introduced",
    question: (l) => `Who introduced “${l}”?`,
    applies: (e) => e === "dependency_change" || e === "module" || e === "manifest" || e === "architecture_change",
    follow: [{ types: ["INTRODUCED_BY", "MODIFIES"], role: "introduced by" }],
    then: [{ from: "introduced by", types: ["AUTHORED_BY"], role: "authored by" }],
    gap: (f) => (f.has("authored by") ? [] : ["No authorship is linked, so the record does not say who introduced it."]),
  },
  {
    key: "how-resolved",
    question: (l) => `How was “${l}” resolved?`,
    applies: (e) => e === "issue" || e === "pull_request",
    follow: [
      { types: ["RESOLVES", "IMPLEMENTS"], role: "resolved by" },
      { types: ["DISCUSSED_IN", "PROPOSES", "REFERENCES"], role: "cited by a finding" },
    ],
    gap: (f) => (f.has("resolved by") ? [] : ["No commit or pull request is linked as resolving it."]),
  },
  {
    key: "what-built",
    question: (l) => `What did ${l} build?`,
    applies: (e) => e === "contributor",
    follow: [{ types: ["AUTHORED_BY"], role: "authored" }],
    gap: (f) => (f.size ? [] : ["None of their records is in view."]),
  },
];

const dateOf = (model: Model, i: number) => model.nodes[i].time ?? model.nodes[i].reveal;

/** The questions a record can answer from its own links. */
export function storyQuestions(model: Model, index: number): Array<{ key: string; question: string }> {
  const node = model.nodes[index];
  return SPECS.filter((spec) => spec.applies(node.entity) && node.edges.length > 0).map((spec) => ({
    key: spec.key,
    question: spec.question(node.data.label.length > 54 ? `${node.data.label.slice(0, 53)}…` : node.data.label),
  }));
}

export function buildStory(model: Model, index: number, key: string, visible: Uint8Array): Story | null {
  const spec = SPECS.find((s) => s.key === key);
  if (!spec) return null;
  const node = model.nodes[index];
  const steps: StoryStep[] = [];
  const seen = new Set([index]);
  const found = new Set<string>();

  const linksOf = (from: number, types: string[]) =>
    model.nodes[from].edges
      .filter((e) => types.includes(model.edges[e].type))
      .map((e) => ({ e, other: model.edges[e].s === from ? model.edges[e].t : model.edges[e].s }))
      .filter(({ other }) => visible[other] === 1);

  for (const rule of spec.follow) {
    for (const { e, other } of linksOf(index, rule.types)) {
      if (seen.has(other)) continue;
      seen.add(other);
      steps.push({ node: other, edge: e, anchor: index, role: rule.role });
      found.add(rule.role);
    }
  }
  for (const rule of spec.then ?? []) {
    for (const step of steps.filter((s) => s.role === rule.from)) {
      for (const { e, other } of linksOf(step.node, rule.types)) {
        if (seen.has(other)) continue;
        seen.add(other);
        steps.push({ node: other, edge: e, anchor: step.node, role: rule.role });
        found.add(rule.role);
      }
    }
  }
  // tell it in order, oldest first; keep the story readable
  steps.sort((a, b) => dateOf(model, a.node) - dateOf(model, b.node));
  return { key, question: spec.question(node.data.label), subject: index, steps: steps.slice(0, 24), gaps: spec.gap(found) };
}
