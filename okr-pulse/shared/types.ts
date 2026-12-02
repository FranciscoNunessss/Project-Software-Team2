// Types shared by the collector (writes the JSON) and the dashboard (reads it).
// Keep this file free of Node-only imports so Vite can bundle it.

// ---------- okrs.yml (after validation) ----------

export type KRType =
  | 'issues'
  | 'milestone'
  | 'prs'
  | 'pr_reviews'
  | 'docs'
  | 'ci'
  | 'manual'
  | 'ai_disclosure'
  | 'review_findings'
  | 'junit'
  | 'json_file'
  | 'reported'
  | 'clickup';
export type Direction = 'higher' | 'lower';
export type Pace = 'linear' | 'constant';

export interface MilestoneDef {
  name: string;
  week: number;
}

export interface CheckpointDef {
  milestone: string;
  target: number;
}

export interface EvidenceDef {
  title: string;
  url?: string;
}

/** A real measurement that points at the KR without being its official measure. */
export interface ProvisionalDef {
  kind: 'quality_eval_savings' | 'quality_eval_agreement' | 'educator_specificity';
}

export interface Provisional {
  value: number;
  unit: string;
  label: string;
  note: string;
  url?: string;
  updated: string;
}

interface KRBase {
  id: string;
  objective_id: string;
  title: string;
  owner?: string;
  proposed?: boolean;
  unit?: string;
  direction?: Direction;
  baseline?: number;
  start_week?: number;
  pace?: Pace;
  /** Shorthand for a single checkpoint: target + due. */
  target?: number;
  due?: string;
  checkpoints?: CheckpointDef[];
  evidence?: EvidenceDef[];
  provisional?: ProvisionalDef;
}

export interface IssuesKR extends KRBase {
  type: 'issues';
  label: string;
}
export interface MilestoneKR extends KRBase {
  type: 'milestone';
  name: string;
}
export interface PrsKR extends KRBase {
  type: 'prs';
  label?: string;
  paths?: string[];
  base?: string;
  require_review_by?: string;
}
export interface PrMatch {
  label?: string;
  ai_trailer?: boolean;
}
export interface PrReviewsKR extends KRBase {
  type: 'pr_reviews';
  base?: string;
  match?: PrMatch;
  baseline_weeks: [number, number];
  window_weeks?: number;
}
export interface DocsKR extends KRBase {
  type: 'docs';
  files: string[];
}
export interface CiKR extends KRBase {
  type: 'ci';
  workflow: string;
  artifact: string;
  file: string;
  json_path: string;
  branch?: string;
}
export interface ManualKR extends KRBase {
  type: 'manual';
  value: number | null;
  confidence?: number;
  note?: string;
  updated?: string;
}

/** Fallback typed into okrs.yml, used until the automatic source has a value. */
interface Fallback {
  value?: number | null;
  confidence?: number;
  note?: string;
  updated?: string;
}

/** % of merged pull requests (since start_week) that disclose AI assistance (KR3.1). */
export interface AiDisclosureKR extends KRBase {
  type: 'ai_disclosure';
  base?: string;
}
/** % of merged AI-assisted pull requests (since start_week) with ≥1 written human review finding (KR3.3). */
export interface ReviewFindingsKR extends KRBase {
  type: 'review_findings';
  base?: string;
}
export interface JunitGroup {
  name: string;
  /** Regular expression matched against "classname.name" of each test case. */
  pattern: string;
}
/** Number of test groups that all pass in a JUnit XML report; gated by control tests (KR2.1). */
export interface JunitKR extends KRBase {
  type: 'junit';
  file: string;
  groups: JunitGroup[];
  controls?: string;
}
export interface JsonCondition {
  path: string;
  equals: string | number | boolean;
}
/**
 * A number from committed JSON result files matching a glob (KR1.1, KR1.2), or with
 * `count: true` the number of matching files that meet `require` (KR1.3: one file per session).
 */
export interface JsonFileKR extends KRBase, Fallback {
  type: 'json_file';
  glob: string;
  json_path?: string;
  count?: boolean;
  /** Only files where every condition holds count (e.g. result.status = measured). */
  require?: JsonCondition | JsonCondition[];
}
/** Value reported by the KR owner through the "OKR measurement" issue form (label okr-measurement). */
export interface ReportedKR extends KRBase, Fallback {
  type: 'reported';
}

/** KR read from ClickUp tasks carrying `tag` (KR3.2, KR2.3). Needs the CLICKUP_TOKEN secret. */
export interface ClickUpKR extends KRBase, Fallback {
  type: 'clickup';
  tag: string;
  /** Only tasks whose name matches this regular expression (e.g. process changes named PD-xx or PROC-xx). */
  name_pattern?: string;
  measure: 'closed_within_days' | 'share_with_tag';
  days?: number;
  with_tag?: string;
  /** share_with_tag: the tags that mean "judged" (default: with_tag only). */
  judged?: string[];
}

export type KRDef =
  | IssuesKR
  | MilestoneKR
  | PrsKR
  | PrReviewsKR
  | DocsKR
  | CiKR
  | ManualKR
  | AiDisclosureKR
  | ReviewFindingsKR
  | JunitKR
  | JsonFileKR
  | ReportedKR
  | ClickUpKR;

export interface ObjectiveDef {
  id: string;
  title: string;
  description?: string;
  supports?: string[];
}

export interface OkrConfig {
  version: 1;
  repo: string;
  branch?: string;
  /** ClickUp workspace id, for `type: clickup` KRs. */
  clickup_workspace?: string;
  semester: {
    start_date: string;
    weeks: number;
    milestones: MilestoneDef[];
  };
  settings?: {
    at_risk_gap?: number;
    behind_gap?: number;
    docs_stale_days?: number;
  };
  docs_health?: string[];
  objectives: ObjectiveDef[];
  key_results: KRDef[];
}

// ---------- Snapshot JSON (collector output) ----------

export type KRStatus = 'done' | 'on-track' | 'at-risk' | 'behind' | 'no-data';

export type EvidenceKind = 'issue' | 'pr' | 'file' | 'ci' | 'milestone' | 'link' | 'note';

export interface Evidence {
  kind: EvidenceKind;
  title: string;
  url?: string;
  meta?: string;
}

export interface CheckpointResult {
  milestone: string;
  week: number;
  target: number;
}

export interface KRResult {
  id: string;
  objectiveId: string;
  title: string;
  type: KRType;
  owner?: string;
  proposed: boolean;
  unit?: string;
  direction: Direction;
  baseline: number;
  /** Measured value in the KR's own unit; null when nothing has been measured. */
  current: number | null;
  /** Target of the checkpoint currently being worked towards. */
  target: number;
  dueMilestone: string;
  dueWeek: number;
  checkpoints: CheckpointResult[];
  /** 0–100, or null when there is no measured value. */
  progress: number | null;
  /** 0–100: where a linear pace says progress should be today. */
  expected: number;
  status: KRStatus;
  confidence?: number;
  note?: string;
  updated?: string;
  error?: string;
  /** How the value was obtained: 'auto' (GitHub, tests, files), 'reported' (issue form), 'manual' (okrs.yml). */
  source?: 'auto' | 'reported' | 'manual';
  /** Shown next to the KR, never used for its progress or status. */
  provisional?: Provisional;
  evidence: Evidence[];
}

export interface ObjectiveResult {
  id: string;
  title: string;
  description?: string;
  supports?: string[];
  progress: number | null;
  status: KRStatus;
  keyResultIds: string[];
}

export interface DocHealth {
  path: string;
  url: string;
  exists: boolean;
  checkboxes: { total: number; checked: number };
  /** Checkbox completion 0–100; 100 for an existing file without checkboxes; null when missing. */
  completion: number | null;
  lastModified: string | null;
  stale: boolean;
}

export interface Snapshot {
  schemaVersion: 1;
  generatedAt: string;
  date: string;
  repo: string;
  branch: string;
  mock?: boolean;
  semester: {
    startDate: string;
    weeks: number;
    currentWeek: number;
    milestones: MilestoneDef[];
  };
  settings: { atRiskGap: number; behindGap: number; docsStaleDays: number };
  objectives: ObjectiveResult[];
  keyResults: KRResult[];
  docs: DocHealth[];
}

/** One row per snapshot day in data/history/index.json, used by the history chart. */
export interface HistoryPoint {
  date: string;
  week: number;
  kr: Record<string, number | null>;
  objectives: Record<string, number | null>;
}
