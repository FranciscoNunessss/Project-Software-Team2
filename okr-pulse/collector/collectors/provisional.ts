// Provisional indicators: real measurements that point at a KR without being its official
// measure. They are shown next to the KR, labelled "Provisório", and never change its status.
//   quality_eval_savings    KR1.2: cost of the recommended models vs the top model, priced
//                           from the catalogue on the token counts of the latest Quality
//                           evaluation run (production model, real API calls).
//   quality_eval_agreement  KR1.1: exact agreement of the production model's task levels with
//                           the team-labelled levels in that same run (not an outside review).
//   educator_specificity    KR2.3: share of detected-pattern explanations in the committed
//                           Educator evaluation reports that quote the user's own numbers.

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { strFromU8, unzipSync } from 'fflate';
import type { KRDef, Provisional, ProvisionalDef } from '../../shared/types';
import type { CollectContext } from './types';

const PER_MTOK = 1_000_000;
const r1 = (x: number) => Math.round(x * 10) / 10;

// ---------------- the Quality evaluation report ----------------

export interface EvalRow {
  task: string;
  repeat?: number;
  recommended?: string;
  tokens?: { input_tokens?: number; output_tokens?: number };
}
export interface EvalReport {
  date: string;
  model: string;
  mode: string;
  task_set: number;
  catalogue: string;
  status?: string;
  metrics: { analyses: number; overall: { n: number; agreement: number | null } };
  rows: EvalRow[];
}
export interface Price {
  in: number;
  out: number;
}

/** Pure (KR1.2): Σ cost of the recommended model / Σ cost of the top model, on the same token counts. */
export function savingsRatio(rows: EvalRow[], prices: Map<string, Price>, top: Price) {
  let own = 0;
  let ref = 0;
  let priced = 0;
  const unpriced: string[] = [];
  for (const row of rows) {
    if ((row.repeat ?? 0) !== 0 || !row.recommended) continue;
    const tin = row.tokens?.input_tokens;
    const tout = row.tokens?.output_tokens;
    const p = prices.get(row.recommended);
    if (typeof tin !== 'number' || typeof tout !== 'number' || !p) {
      unpriced.push(row.task);
      continue;
    }
    own += (tin * p.in + tout * p.out) / PER_MTOK;
    ref += (tin * top.in + tout * top.out) / PER_MTOK;
    priced++;
  }
  return { ratio: ref > 0 ? r1((own / ref) * 100) : null, priced, unpriced };
}

/** Real catalogue cards: id → USD per million tokens (local models cost 0). */
export function cataloguePrices(catalogue: { cards: { id: string; illustrative?: boolean; facts: Record<string, unknown> }[] }) {
  const out = new Map<string, Price>();
  for (const c of catalogue.cards) {
    if (c.illustrative) continue;
    const f = c.facts;
    if (f.local === true) out.set(c.id, { in: 0, out: 0 });
    else if (typeof f.price_in_per_mtok === 'number' && typeof f.price_out_per_mtok === 'number') {
      out.set(c.id, { in: f.price_in_per_mtok, out: f.price_out_per_mtok });
    }
  }
  return out;
}

async function latestEvalReport(ctx: CollectContext): Promise<{ report: EvalReport; runUrl: string } | null> {
  if (!ctx.gh) return null;
  const gh = ctx.gh;
  return ctx.cache.get('quality-eval-report', async () => {
    const { data } = await gh.rest.actions.listWorkflowRuns({ ...ctx.ref, workflow_id: 'quality-eval.yml', status: 'success', per_page: 20 });
    for (const run of data.workflow_runs) {
      const { data: arts } = await gh.rest.actions.listWorkflowRunArtifacts({ ...ctx.ref, run_id: run.id, per_page: 20 });
      const art = arts.artifacts.find((a) => a.name === 'quality-eval-report' && !a.expired);
      if (!art) continue; // a run without the key uploads nothing
      const zip = await gh.rest.actions.downloadArtifact({ ...ctx.ref, artifact_id: art.id, archive_format: 'zip' });
      const files = unzipSync(new Uint8Array(zip.data as ArrayBuffer));
      for (const [name, bytes] of Object.entries(files)) {
        if (!name.endsWith('.json')) continue;
        const report = JSON.parse(strFromU8(bytes)) as EvalReport;
        if (report.status === 'not_run' || !report.rows?.length) continue;
        return { report, runUrl: run.html_url };
      }
    }
    return null;
  });
}

// ---------------- Educator reports (KR2.3) ----------------

interface EducatorRow {
  history: string;
  verdict: Record<string, string>;
  report?: { patterns?: Record<string, { explanation?: string }> };
}

/** Pure (KR2.3): a detected pattern's explanation is specific when it quotes a number (a count or a share). */
export function specificity(rows: EducatorRow[]) {
  let detected = 0;
  let specific = 0;
  for (const row of rows) {
    for (const [pattern, status] of Object.entries(row.verdict ?? {})) {
      if (status !== 'detected') continue;
      detected++;
      const text = row.report?.patterns?.[pattern]?.explanation ?? '';
      if (/\d+\s*%|\b\d+\s+(of|out of|in)\s+\d+\b/i.test(text)) specific++;
    }
  }
  return { value: detected ? r1((specific / detected) * 100) : null, detected, specific };
}

// ---------------- dispatcher ----------------

export async function collectProvisional(kr: KRDef, ctx: CollectContext): Promise<Provisional | undefined> {
  const def: ProvisionalDef | undefined = kr.provisional;
  if (!def) return undefined;
  try {
    if (def.kind === 'educator_specificity') {
      const dir = join(ctx.repoRoot, 'backend/eval/educator/reports');
      const files = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.json')).sort() : [];
      if (!files.length) return undefined;
      const latest = files[files.length - 1];
      const data = JSON.parse(readFileSync(join(dir, latest), 'utf8')) as { model: string; date: string; rows: EducatorRow[] };
      const s = specificity(data.rows);
      if (s.value === null) return undefined;
      return {
        value: s.value,
        unit: '%',
        label: 'Automatic specificity check (not the client)',
        note: `${s.specific} of ${s.detected} explanations of a detected pattern quote the user's own numbers (Educator evaluation, ${data.model}, ${data.date.slice(0, 10)}).`,
        url: `https://github.com/${ctx.repoFull}/blob/${ctx.branch}/backend/eval/educator/reports/${latest}`,
        updated: data.date.slice(0, 10),
      };
    }

    const found = await latestEvalReport(ctx);
    if (!found) return undefined;
    const { report, runUrl } = found;
    const where = `${report.model}, task set ${report.task_set} (${report.mode}), ${report.date.slice(0, 10)}`;

    if (def.kind === 'quality_eval_agreement') {
      const a = report.metrics?.overall?.agreement;
      if (a === null || a === undefined) return undefined;
      return {
        value: a,
        unit: '%',
        label: 'Task levels matching the team labels (not an outside review)',
        note: `${report.metrics.overall.n} labelled levels in ${report.metrics.analyses} analyses; ${where}. The outside blind review is still needed for KR1.1.`,
        url: runUrl,
        updated: report.date.slice(0, 10),
      };
    }

    // quality_eval_savings
    const catalogue = JSON.parse(readFileSync(join(ctx.repoRoot, `backend/data/catalogue/versions/${report.catalogue}.json`), 'utf8'));
    const reference = JSON.parse(readFileSync(join(ctx.repoRoot, 'backend/eval/quality/reference.json'), 'utf8'));
    const s = savingsRatio(report.rows, cataloguePrices(catalogue), { in: reference.price_in_per_mtok, out: reference.price_out_per_mtok });
    if (s.ratio === null) return undefined;
    return {
      value: s.ratio,
      unit: '% of top-tier cost',
      label: 'Recommended vs top model, priced on a real run',
      note:
        `${s.priced} tasks; ${where}; prices from ${report.catalogue}, top model ${reference.model}. ` +
        'Same token counts on both sides, taken from the analysis (the answers were not run), with no review penalty.' +
        (s.unpriced.length ? ` Not priced: ${s.unpriced.join(', ')}.` : ''),
      url: runUrl,
      updated: report.date.slice(0, 10),
    };
  } catch (e) {
    console.warn(`  ! ${kr.id} provisional: ${e instanceof Error ? e.message : e}`);
    return undefined;
  }
}
