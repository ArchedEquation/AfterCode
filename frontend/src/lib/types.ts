/** Response shapes of the Aftercode REST API (see backend/app/schemas.py). */

export type Classification = "EXPLICIT" | "INFERRED" | "SPECULATIVE";
export type ClaimStatus = "verified" | "unverified" | "speculative";

export interface Evidence {
  id: string;
  key: string;
  source_type: string;
  title: string;
  url: string;
  excerpt: string;
  occurred_at: string | null;
  actor: string | null;
  relationship: string | null;
  classification: string | null;
  note: string | null;
}

export interface Claim {
  id: string;
  claim_type: string;
  claim_text: string;
  classification: Classification;
  status: ClaimStatus;
  confidence: number;
  reasoning: string;
  agent_name: string | null;
  contested: boolean;
  validation: {
    deterministic?: {
      citations_resolved: number;
      citations_dropped: string[];
      supporting: number;
      contradicting: number;
      issues: string[];
    };
    semantic?: { method: string; score: number; weak: boolean };
  };
  evidence: Evidence[];
}

export interface Repository {
  id: string;
  owner: string;
  name: string;
  full_name: string;
  description: string | null;
  repository_url: string;
  primary_language: string | null;
  default_branch: string | null;
  created_at: string | null;
  last_commit_at: string | null;
  ingested_at: string | null;
  status: "registered" | "queued" | "ingesting" | "analyzing" | "ready" | "failed";
  error: string | null;
  github: {
    stargazers_count?: number;
    forks_count?: number;
    open_issues_count?: number;
    archived?: boolean;
    topics?: string[];
    license?: string | null;
    owner_avatar?: string | null;
  };
  stats: Record<string, number>;
  ghost_identity: string | null;
  /** the ghost's generated name, once its persona exists */
  ghost_name?: string | null;
  ghost_alias?: string | null;
  already_registered: boolean;
}

export interface Stage {
  key: string;
  label: string;
  status: "pending" | "running" | "completed" | "failed";
  detail: string;
  started_at: string | null;
  finished_at: string | null;
}

export interface AgentRun {
  agent_name: string;
  status: "running" | "completed" | "degraded" | "failed";
  mode: string;
  model: string | null;
  started_at: string;
  finished_at: string | null;
  error: string | null;
}

export interface Analysis {
  mode?: "llm" | "deterministic" | "mixed";
  provider?: string | null;
  model?: string | null;
  agents?: Record<string, { mode: string; error: string | null }>;
  conflicts?: Array<{
    type: string;
    subject: string;
    agent_value?: string;
    evidence_value?: string;
    resolution: string;
  }>;
  excluded_findings?: number;
}

export interface Status {
  id: string;
  status: Repository["status"];
  error: string | null;
  stages: Stage[];
  warnings: string[];
  agents: AgentRun[];
  analysis: Analysis;
  started?: boolean | null;
  message?: string | null;
}

export interface TimelineEvent {
  id: string;
  event_type: string;
  timestamp: string;
  title: string;
  description: string;
  source_url: string;
  significance: number;
  interpretation: string | null;
  actor: string | null;
  actor_login: string | null;
  evidence: Evidence | null;
}

export interface Milestone {
  id: string;
  title: string;
  description: string;
  interpretation: string | null;
  kind: string;
  date: string | null;
  end_date: string | null;
  confidence: number;
  claim: Claim | null;
}

export interface Page<T> {
  items: T[];
  total: number;
  limit: number;
  offset: number;
}

export interface Timeline extends Page<TimelineEvent> {
  milestones: Milestone[];
  activity: Array<{ month: string; commits: number; authors: number }>;
  density: Array<{ month: string; event_type: string; count: number }>;
  gaps: Array<{ days: number; start: string; end: string; before: string; after: string }>;
  event_types: Record<string, number>;
  span: { first: string | null; last: string | null };
}

export interface Decision {
  id: string;
  title: string;
  decision_type: string;
  problem_context: string;
  decision_summary: string;
  alternatives: Array<{ name: string; description: string; status: string }>;
  observed_implementation: string;
  outcome: string;
  explicit_or_inferred: "explicit" | "inferred";
  decided_at: string | null;
  confidence: number;
  claim: Claim | null;
}

export interface Decisions extends Page<Decision> {
  by_type: Record<string, number>;
}

export interface Ambition {
  id: string;
  title: string;
  description: string;
  status: string;
  origin: string;
  related_code: string[];
  confidence: number;
  claim: Claim | null;
}

export interface Ambitions extends Page<Ambition> {
  summary: string;
  by_status: Record<string, number>;
}

export interface IdentityAttribute {
  key: string;
  title: string;
  text: string;
  classification: Classification;
  status: ClaimStatus;
  confidence: number;
  claim: Claim | null;
}

export interface Finding {
  title?: string;
  description?: string;
  date?: string | null;
  path?: string;
  responsibility?: string;
  contributor?: string;
  role_summary?: string;
  focus_areas?: string[];
  active_from?: string | null;
  active_to?: string | null;
  classification: Classification;
  status: ClaimStatus;
  confidence: number;
  claim?: Claim;
}

export interface Ghost {
  repository: Repository;
  identity: string;
  biography: string;
  original_vision: string;
  engineering_philosophy: string;
  development_personality: string;
  legacy_summary: string;
  attributes: IdentityAttribute[];
  turning_points: Array<{ title: string; date: string | null; description: string; evidence_ids: string[] }>;
  architecture: {
    summary?: string;
    patterns?: Finding[];
    evolution?: Finding[];
    coupling?: Finding[];
    modules?: Finding[];
  };
  contributors: {
    summary?: string;
    contributors?: Finding[];
    collaboration_patterns?: Finding[];
    activity_shifts?: Finding[];
    concentration?: Finding[];
  };
  chronology_summary: string;
  ambitions_summary: string;
  analysis: Analysis;
  citations: Record<string, Evidence>;
  generated_at: string;
  persona: Persona | null;
  /** a ghost without a persona is named automatically: ready | composing | failed */
  persona_status?: "ready" | "composing" | "failed";
  persona_error?: string | null;
}

/** documented: a record states it · inferred: it follows from records · interpretation: a creative reading */
export type TraitBasis = "documented" | "inferred" | "interpretation";

export interface PersonaTrait {
  label: string;
  explanation: string;
  evidence_ids: string[];
  basis: TraitBasis;
}

/** A defining fact; `text` is null when the record cannot support one. */
export interface PersonaFact {
  title: string | null;
  text: string | null;
  evidence_ids: string[];
  basis: TraitBasis;
}

export interface PersonaRevision {
  version: number;
  ghost_name: string;
  alias: string;
  reason: string;
  created_at: string;
  current: boolean;
}

/** The conversational persona: a creative interpretation of the validated identity, never a source of facts. */
export interface Persona {
  /** the names it considered before choosing, each from a different angle */
  name_candidates?: Array<{ name: string; reason: string }>;
  ghost_name: string;
  alias: string;
  name_meaning: string;
  name_rationale: string;
  name_evidence_ids: string[];
  introduction: string;
  archetype: string;
  temperament: PersonaTrait[];
  communication_style: string;
  humour_style: string;
  signature_expression: string;
  obsessions: PersonaTrait[];
  strengths: PersonaTrait[];
  weaknesses: PersonaTrait[];
  greatest_achievement: PersonaFact;
  significant_challenge: PersonaFact;
  surprising_discovery: PersonaFact;
  turning_point: PersonaFact;
  unfinished_ambition: PersonaFact;
  defining_characteristic: PersonaFact;
  self_introduction: string;
  personality_summary: string;
  uncertainties: string[];
  version: number;
  mode: string;
  model: string | null;
  reason: string;
  created_at: string;
  validation_notes: string[];
  revisions: PersonaRevision[];
}

export interface SeancePrompts {
  ghost_name: string | null;
  categories: Array<{ key: string; title: string; questions: string[] }>;
}

export interface GraphNode {
  id: string;
  kind: "evidence" | "decision" | "ambition" | "milestone" | "contributor";
  type: string;
  label: string;
  key: string | null;
  url: string | null;
  date: string | null;
  /** milestones that span a period (phases, silences) end here */
  end_date?: string | null;
  degree: number;
  actor: string | null;
  /** 0..1 prominence measured at ingestion (commit significance, discussion size, share of commits). */
  weight: number;
  classification: string | null;
  status: string | null;
  summary: string | null;
}

export interface GraphEdge {
  id: string;
  source: string;
  target: string;
  type: string;
  origin: "documented" | "inferred";
  basis: string;
}

export interface Graph {
  nodes: GraphNode[];
  edges: GraphEdge[];
  totals: { nodes: number; edges: number };
  truncated: boolean;
}

export interface EvidenceDetail extends Evidence {
  content: string;
  metadata: Record<string, unknown>;
  linked: Array<{ direction: "incoming" | "outgoing"; type: string; origin: string; basis: string; evidence: Evidence }>;
  claims: Array<{ id: string; claim_type: string; claim_text: string; classification: string; status: string; relationship: string }>;
}

export interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  evidence: Evidence[];
  metadata: {
    mode?: "llm" | "extractive";
    model?: string | null;
    grounded?: boolean;
    /** "conversational": in-character talk stating no history, so it needs no records. */
    register?: "conversational" | "factual";
    /** Sentences stating figures without a citation, after one repair attempt. */
    uncited_claims?: string[];
    citation_repair?: boolean;
    uncertainty?: string | null;
    retrieved?: number;
    llm_error?: string;
    intent?: string;
    follow_up?: boolean;
    ghost_name?: string | null;
    focus?: { subject: string; intent: string; keys: string[]; mode?: ConversationMode; components?: string[] };
    conversation_mode?: ConversationMode;
    /** each factual sentence with its records and how far they carry it */
    claims?: Array<{ text: string; keys: string[]; classification: EvidenceClass }>;
    /** how the ghost should look while it says this */
    ghost_state?: GhostState;
    context?: { kind: "scenario" | "transmission"; id?: string; title: string };
    core_records?: number;
    support?: { sentences: number; cited_sentences: number; weakly_supported: number; flagged: string[] };
  };
  created_at: string;
}

export interface ChatResponse {
  conversation_id: string;
  message: ChatMessage;
}

export interface Contributor {
  id: string;
  display_name: string;
  github_login: string | null;
  commit_count: number;
  first_activity_at: string | null;
  last_activity_at: string | null;
  metadata: { is_bot?: boolean; top_modules?: Array<{ module: string; commits: number }>; prs_opened?: number; reviews?: number };
}

export interface Health {
  status: string;
  analysis: { mode: "llm" | "deterministic"; provider: string | null; model: string | null };
  github_authenticated: boolean;
}

export interface Conversation {
  id: string;
  repository_id: string;
  messages: ChatMessage[];
}

/* ---------------------------------------------------------------- Ghost Intelligence 2.0 */

export type ConversationMode = "ask" | "challenge" | "story" | "roast" | "unfinished";
export type EvidenceClass = "EXPLICIT" | "INFERRED" | "SPECULATIVE" | "UNVERIFIED" | "CONTRADICTED";
export type GhostState = "idle" | "speaking" | "recalling" | "investigating" | "storytelling" | "uncertain" | "challenged";

/* ---------------------------------------------------------------- the What If Engine */

export type Confidence = "low" | "moderate" | "high";

export interface Anchor {
  id: string;
  kind: string;
  scenario_type: string;
  title: string;
  date: string | null;
  summary: string;
  keys: string[];
  alternatives: Array<{ name: string; status: string }>;
  status: string | null;
  graph: string | null;
  evidence: Evidence[];
}

export interface WhatIfSuggestion {
  question: string;
  scenario_type: string;
  anchor_id: string | null;
  context?: string | null;
}

export interface ScenarioSummary {
  id: string;
  parent_id: string | null;
  scenario_type: string;
  title: string;
  question: string;
  anchor_id: string | null;
  anchor_title: string | null;
  anchor_date: string | null;
  horizon_months: number;
  confidence: Confidence;
  stages: number;
  stage_titles: string[];
  created_at: string;
}

export interface WhatIf {
  anchors: Anchor[];
  suggestions: WhatIfSuggestion[];
  scenarios: ScenarioSummary[];
  types: Record<string, string>;
  llm: boolean;
  history: { created: string | null; last_commit: string | null };
}

export interface ScenarioStage {
  title: string;
  horizon: string;
  summary: string;
  changes: string[];
  components: Array<{ name: string; status: "existing" | "new" }>;
  dependencies: string[];
  grounded_in: string[];
  confidence: Confidence;
}

export interface ScenarioResult {
  title: string;
  premise: string;
  historical_basis: Array<{ statement: string; evidence_ids: string[]; kind: "fact" | "inference" }>;
  assumptions: string[];
  stages: ScenarioStage[];
  benefits: Array<{ text: string; confidence: Confidence }>;
  tradeoffs: string[];
  risks: Array<{ text: string; confidence: Confidence }>;
  branch_points: Array<{ title: string; question: string }>;
  confidence: Confidence;
  confidence_reason: string;
  evidence_gaps: string[];
  narration: string;
  ghost_view: string;
  validation_notes: string[];
}

export interface Scenario extends ScenarioSummary {
  anchor: Partial<Anchor> & { id?: string };
  assumptions: string[];
  result: ScenarioResult;
  evidence: Evidence[];
  mode: string;
  model: string | null;
}

export interface Comparison {
  id: string;
  first_id: string;
  second_id: string;
  result: {
    summary: string;
    rows: Array<{ dimension: string; first: string; second: string; leans: "first" | "second" | "even" | "unclear"; evidence_ids: string[] }>;
    insufficient_evidence: string[];
    ghost_take: string;
  };
  evidence: Evidence[];
  model: string | null;
  created_at: string;
}

/* ---------------------------------------------------------------- the Last Transmission */

export interface TransmissionChapter {
  key: string;
  title: string;
  subtitle?: string;
  available: boolean;
  reason?: string;
  facts: Array<{ label: string; value: string; keys: string[] }>;
  artifacts: Array<{ key: string; role: string }>;
  narration?: string;
  questions?: string[];
  people?: Array<{ name: string; commits: number; last: string | null; key: string | null }>;
}

export interface TransmissionData {
  available: boolean;
  reason?: string;
  period: { start: string; end: string; last_observed: string; commits: number; events_after: number };
  ending: { status: "archived" | "retired" | "silent" | "recent"; confidence: Confidence; keys: string[]; basis: string };
  last_event: { title: string; date: string; key: string } | null;
  final_contributors: string[];
  open_work: { pull_requests: number; issues: number; github_open: number | null };
  chapters: TransmissionChapter[];
  final_transmission: string;
  narration_error?: string;
}

export interface Transmission {
  version: number;
  mode: "llm" | "records";
  model: string | null;
  created_at: string;
  ghost_name: string | null;
  data: TransmissionData;
  evidence: Evidence[];
}
