// Fully automatic KR types: no human input, recomputed on every run.
//   ai_disclosure:   % of merged pull requests that disclose AI assistance (KR3.1)
//   review_findings: % of merged AI-assisted pull requests with ≥1 written human finding (KR3.3)
//   junit:           number of test groups that all pass in a JUnit XML report (KR2.1)

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { weekOf } from '../../shared/calendar';
import type { AiDisclosureKR, Evidence, JunitGroup, JunitKR, ReviewFindingsKR } from '../../shared/types';
import { hasAiTrailer, listPullComments, listPullCommitMessages, listPulls, listReviews, type PullSummary } from '../github';
import { requireGitHub, type CollectContext, type Collector } from './types';

const AI_TOOL = /\b(claude|anthropic|copilot|chatgpt|openai|gpt-?\d|gemini|cursor|codex|llm|ai[- ]assist(ed|ance)?|generated (by|with) ai)\b/i;
const NO_AI = /\b(no|not|without|none)\b[^.\n]{0,20}\b(ai|llm)\b|\bai\b[^.\n]{0,20}\b(not used|none)\b/i;

/** Pull requests merged into `base` (if given) from `fromWeek` on. */
async function mergedSince(ctx: CollectContext, fromWeek: number, base?: string): Promise<PullSummary[]> {
  const gh = requireGitHub(ctx);
  const start = ctx.config.semester.start_date;
  return (await listPulls(gh, ctx.ref, ctx.cache)).filter(
    (p) => p.mergedAt && (!base || p.base === base) && weekOf(p.mergedAt.slice(0, 10), start) >= fromWeek,
  );
}

const pct = (n: number, d: number) => Math.round((n / d) * 1000) / 10;
const prEvidence = (p: { number: number; title: string; url: string }, meta: string): Evidence => ({
  kind: 'pr',
  title: `#${p.number} ${p.title}`,
  url: p.url,
  meta,
});

// ---------------- ai_disclosure ----------------

export interface DisclosurePull {
  number: number;
  title: string;
  url: string;
  trailer: boolean;
  body: string;
}

/** Pure: a PR discloses when a commit has an AI co-author trailer or the description names the tool (or says no AI was used). */
export function disclosureOf(p: DisclosurePull): 'trailer' | 'description' | 'declared-none' | null {
  if (p.trailer) return 'trailer';
  if (AI_TOOL.test(p.body)) return 'description';
  if (NO_AI.test(p.body)) return 'declared-none';
  return null;
}

export function disclosureRate(pulls: DisclosurePull[]) {
  const undisclosed = pulls.filter((p) => disclosureOf(p) === null);
  return {
    rate: pulls.length ? pct(pulls.length - undisclosed.length, pulls.length) : null,
    undisclosed,
  };
}

export const collectAiDisclosure: Collector<AiDisclosureKR> = async (kr, ctx) => {
  const gh = requireGitHub(ctx);
  const fromWeek = kr.start_week ?? 1;
  const pulls: DisclosurePull[] = [];
  for (const p of await mergedSince(ctx, fromWeek, kr.base)) {
    const trailer = (await listPullCommitMessages(gh, ctx.ref, ctx.cache, p.number)).some(hasAiTrailer);
    pulls.push({ number: p.number, title: p.title, url: p.url, trailer, body: p.body });
  }
  const { rate, undisclosed } = disclosureRate(pulls);
  return {
    current: rate,
    source: 'auto',
    updated: ctx.today,
    evidence: undisclosed.map((p) => prEvidence(p, 'no AI trailer and no AI statement in the description')),
    note:
      rate === null
        ? `No pull requests merged since week ${fromWeek}.`
        : `${pulls.length - undisclosed.length} of ${pulls.length} pull requests merged since week ${fromWeek} disclose AI use ` +
          '(AI co-author trailer, or the description names the tool or says none was used).',
  };
};

// ---------------- review_findings ----------------

export interface WrittenFinding {
  login: string;
  bot: boolean;
  body: string;
}

const NOT_A_FINDING = /^\s*(lgtm|looks good( to me)?|approved?|ok|👍|:\+1:|ship it)[.!]?\s*$/i;

/** Pure: a written finding is a non-empty, non-bot comment or review body from someone other than the author. */
export function isFinding(c: WrittenFinding, author: string): boolean {
  const text = c.body.trim();
  return !c.bot && !c.login.endsWith('[bot]') && c.login !== author && text.length >= 8 && !NOT_A_FINDING.test(text);
}

export const collectReviewFindings: Collector<ReviewFindingsKR> = async (kr, ctx) => {
  const gh = requireGitHub(ctx);
  const fromWeek = kr.start_week ?? 1;
  const ai: { p: PullSummary; findings: number }[] = [];
  for (const p of await mergedSince(ctx, fromWeek, kr.base)) {
    const trailer = (await listPullCommitMessages(gh, ctx.ref, ctx.cache, p.number)).some(hasAiTrailer);
    if (!trailer && !AI_TOOL.test(p.body)) continue;
    const [reviews, comments] = await Promise.all([
      listReviews(gh, ctx.ref, ctx.cache, p.number),
      listPullComments(gh, ctx.ref, ctx.cache, p.number),
    ]);
    const written = [...reviews, ...comments].filter((c) => isFinding(c, p.author));
    ai.push({ p, findings: written.length });
  }
  if (ai.length === 0) {
    return { current: null, source: 'auto', updated: ctx.today, evidence: [], note: `No AI-assisted pull requests merged since week ${fromWeek}.` };
  }
  const without = ai.filter((x) => x.findings === 0);
  const total = ai.reduce((s, x) => s + x.findings, 0);
  return {
    current: pct(ai.length - without.length, ai.length),
    source: 'auto',
    updated: ctx.today,
    evidence: without.map((x) => prEvidence(x.p, 'no written finding by a reviewer')),
    note:
      `${ai.length - without.length} of ${ai.length} AI-assisted pull requests merged since week ${fromWeek} have at least one ` +
      `written finding by someone other than the author (${total} findings in all; bots and "LGTM" do not count).`,
  };
};

// ---------------- junit ----------------

export interface TestCase {
  id: string; // "classname.name"
  outcome: 'passed' | 'failed' | 'skipped';
}

const decode = (s: string) => s.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

function attr(tag: string, name: string): string {
  const m = new RegExp(`\\b${name}="([^"]*)"`).exec(tag);
  return m ? decode(m[1]) : '';
}

/** Minimal JUnit XML reader (pytest --junitxml and most other runners). */
export function parseJunit(xml: string): TestCase[] {
  const cases: TestCase[] = [];
  const re = /<testcase\b([^>]*?)(\/>|>([\s\S]*?)<\/testcase>)/g;
  for (const m of xml.matchAll(re)) {
    const head = m[1];
    const inner = m[3] ?? '';
    const outcome: TestCase['outcome'] = /<(failure|error)\b/.test(inner) ? 'failed' : /<skipped\b/.test(inner) ? 'skipped' : 'passed';
    const classname = attr(head, 'classname');
    cases.push({ id: classname ? `${classname}.${attr(head, 'name')}` : attr(head, 'name'), outcome });
  }
  return cases;
}

export interface GroupResult {
  name: string;
  total: number;
  passed: number;
  ok: boolean;
}

/** Pure: a group counts when it has ≥1 test and all pass; nothing counts unless the controls pass too. */
export function evaluateGroups(cases: TestCase[], groups: JunitGroup[], controls?: string) {
  const res = (pattern: string, name: string): GroupResult => {
    const re = new RegExp(pattern);
    const mine = cases.filter((c) => re.test(c.id));
    const passed = mine.filter((c) => c.outcome === 'passed').length;
    return { name, total: mine.length, passed, ok: mine.length > 0 && passed === mine.length };
  };
  const groupResults = groups.map((g) => res(g.pattern, g.name));
  const control = controls ? res(controls, 'controls') : null;
  const gate = control ? control.ok : true;
  return { value: gate ? groupResults.filter((g) => g.ok).length : 0, groups: groupResults, control };
}

export const collectJunit: Collector<JunitKR> = async (kr, ctx) => {
  const path = join(ctx.repoRoot, kr.file);
  if (!existsSync(path)) {
    throw new Error(`Test report ${kr.file} not found; the OKR Pulse workflow produces it before collecting.`);
  }
  const { value, groups, control } = evaluateGroups(parseJunit(readFileSync(path, 'utf8')), kr.groups, kr.controls);
  const line = (g: GroupResult) => `${g.name}: ${g.total === 0 ? 'no tests' : `${g.passed}/${g.total} passing`}`;
  const notes = groups.map(line);
  if (control) notes.push(line(control) + (control.ok ? '' : ' (patterns only count when the control tests exist and pass)'));
  return {
    current: value,
    source: 'auto',
    updated: ctx.today,
    evidence: [...groups, ...(control ? [control] : [])].map((g) => ({
      kind: 'ci' as const,
      title: g.name,
      meta: g.total === 0 ? 'no tests yet' : `${g.passed}/${g.total} passing${g.ok ? '' : ' ✗'}`,
    })),
    note: notes.join('; '),
  };
};
