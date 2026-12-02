// KR values that need a person (an outside review, a client judgement, a usability session).
//   reported:  the newest "OKR measurement" issue for the KR (issue form, label okr-measurement),
//              opened by a collaborator; falls back to `value` in okrs.yml.
//   json_file: a number read from the newest committed result file matching a glob (e.g. the
//              blind-review score.json or the savings report); falls back to `value` in okrs.yml.

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import type { JsonFileKR, ReportedKR } from '../../shared/types';
import { getJsonPath } from './ci-manual';
import { globToRegExp, listIssuesWithLabel, type IssueSummary } from '../github';
import type { CollectContext, Measurement } from './types';

export const MEASUREMENT_LABEL = 'okr-measurement';
const TRUSTED = new Set(['OWNER', 'MEMBER', 'COLLABORATOR']);

function fallback(kr: ReportedKR | JsonFileKR, why: string): Measurement {
  const has = kr.value !== undefined && kr.value !== null;
  return {
    current: kr.value ?? null,
    source: 'manual',
    evidence: [],
    note: [has ? kr.note : undefined, why].filter(Boolean).join(' · '),
    confidence: kr.confidence,
    updated: kr.updated,
  };
}

/** Pure: reads the fields GitHub writes for an issue form ("### Heading\n\nanswer"). */
export function parseIssueForm(body: string): Record<string, string> {
  const out: Record<string, string> = {};
  const parts = body.replace(/\r\n/g, '\n').split(/^###\s+/m).slice(1);
  for (const part of parts) {
    const nl = part.indexOf('\n');
    const key = (nl < 0 ? part : part.slice(0, nl)).trim().toLowerCase();
    const value = nl < 0 ? '' : part.slice(nl + 1).trim();
    out[key] = value === '_No response_' ? '' : value;
  }
  return out;
}

export interface Report {
  kr: string;
  value: number;
  date: string;
  note: string;
  issue: IssueSummary;
}

/** Pure: newest trusted, well-formed report per KR. */
export function latestReports(issues: IssueSummary[]): Map<string, Report> {
  const out = new Map<string, Report>();
  for (const issue of issues) {
    if (!TRUSTED.has(issue.association) || issue.stateReason === 'not_planned') continue;
    const f = parseIssueForm(issue.body);
    const kr = (f['key result'] ?? '').split(/\s/)[0].trim();
    const value = Number((f['value'] ?? '').replace(',', '.'));
    if (!kr || !(f['value'] ?? '').trim() || !Number.isFinite(value)) continue;
    const date = /^\d{4}-\d{2}-\d{2}$/.test(f['date measured'] ?? '') ? f['date measured'] : issue.createdAt.slice(0, 10);
    const note = [f['how it was measured'], f['evidence']].filter(Boolean).join(' · ');
    const prev = out.get(kr);
    if (!prev || date > prev.date || (date === prev.date && issue.createdAt > prev.issue.createdAt)) {
      out.set(kr, { kr, value, date, note, issue });
    }
  }
  return out;
}

export async function collectReported(kr: ReportedKR, ctx: CollectContext): Promise<Measurement> {
  if (!ctx.gh) return fallback(kr, 'offline run: issue reports not read');
  const reports = await ctx.cache.get('reports', async () => latestReports(await listIssuesWithLabel(ctx.gh!, ctx.ref, ctx.cache, MEASUREMENT_LABEL)));
  const r = reports.get(kr.id);
  // A value in okrs.yml that is newer than the last report wins (owners may still edit the file).
  if (!r || (kr.updated && kr.value !== null && kr.value !== undefined && kr.updated > r.date)) {
    return fallback(kr, r ? '' : `No "${MEASUREMENT_LABEL}" issue for ${kr.id} yet`);
  }
  return {
    current: r.value,
    source: 'reported',
    updated: r.date,
    note: r.note || undefined,
    evidence: [{ kind: 'issue', title: `#${r.issue.number} ${r.issue.title}`, url: r.issue.url, meta: `reported by ${r.issue.author} · ${r.date}` }],
  };
}

function walk(dir: string, root: string, out: string[] = []): string[] {
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return out;
  }
  for (const name of entries) {
    if (name === 'node_modules' || name === '.git') continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, root, out);
    else out.push(relative(root, full).split(sep).join('/'));
  }
  return out;
}

export async function collectJsonFile(kr: JsonFileKR, ctx: CollectContext): Promise<Measurement> {
  const re = globToRegExp(kr.glob);
  const fixed = kr.glob.split(/[*?]/)[0].replace(/[^/]*$/, '');
  const files = walk(join(ctx.repoRoot, fixed), ctx.repoRoot).filter((f) => re.test(f)).sort();
  for (const file of files.reverse()) {
    let data: unknown;
    try {
      data = JSON.parse(readFileSync(join(ctx.repoRoot, file), 'utf8'));
    } catch {
      continue;
    }
    if (kr.require && getJsonPath(data, kr.require.path) !== kr.require.equals) continue;
    const value = Number(getJsonPath(data, kr.json_path));
    if (getJsonPath(data, kr.json_path) === null || !Number.isFinite(value)) continue;
    const date = /\d{4}-\d{2}-\d{2}/.exec(file)?.[0] ?? ctx.today;
    return {
      current: Math.round(value * 10) / 10,
      source: 'auto',
      updated: date,
      evidence: [{ kind: 'file', title: file, url: `https://github.com/${ctx.repoFull}/blob/${ctx.branch}/${file}` }],
      note: `Read from ${file}.`,
    };
  }
  return fallback(kr, `No measured result file matching ${kr.glob} yet`);
}
