// clickup: KR values read from tagged ClickUp tasks (needs the CLICKUP_TOKEN secret).
//   measure: closed_within_days  % of tagged tasks closed within `days` of their start (KR3.2:
//                                each process change is tried and closed within two weeks).
//                                Open tasks that are not yet `days` old are not counted yet.
//   measure: share_with_tag      % of tagged tasks that also carry `with_tag` (KR2.3: one task
//                                per built pattern, tagged "specific" or "generic" by the client).
// Without a token, or with no tagged task, an "OKR measurement" issue or the okrs.yml value is shown.

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { daysBetween, toISODate } from '../../shared/calendar';
import type { ClickUpKR } from '../../shared/types';
import { reportOrFallback } from './reported';
import type { CollectContext, Measurement } from './types';

export interface ClickUpTask {
  name: string;
  url: string;
  tags: string[];
  closed: boolean;
  /** YYYY-MM-DD: start date if set, otherwise creation date. */
  start: string;
  /** YYYY-MM-DD, or null while open. */
  closedOn: string | null;
}

export interface RawTask {
  name: string;
  url: string;
  tags?: { name: string }[];
  status?: { type?: string };
  start_date?: string | null;
  date_created: string;
  date_closed?: string | null;
  date_done?: string | null;
}

const day = (ms: string | null | undefined) => (ms ? toISODate(Number(ms)) : null);

export function toTask(t: RawTask): ClickUpTask {
  const closedOn = day(t.date_done) ?? day(t.date_closed);
  const type = t.status?.type ?? '';
  return {
    name: t.name,
    url: t.url,
    tags: (t.tags ?? []).map((x) => x.name.toLowerCase()),
    closed: type === 'closed' || type === 'done' || closedOn !== null,
    start: day(t.start_date) ?? (day(t.date_created) as string),
    closedOn,
  };
}

/** Pure (KR3.2). */
export function closedWithin(tasks: ClickUpTask[], days: number, today: string) {
  const due = tasks.filter((t) => t.closed || daysBetween(t.start, today) > days);
  const inTime = due.filter((t) => t.closed && t.closedOn !== null && daysBetween(t.start, t.closedOn) <= days);
  const waiting = tasks.length - due.length;
  return { value: due.length ? Math.round((inTime.length / due.length) * 1000) / 10 : null, due, inTime, waiting };
}

/** Pure (KR2.3): only tasks already judged (carrying one of `judged`) are counted. */
export function shareWithTag(tasks: ClickUpTask[], withTag: string, judged: string[]) {
  const decided = tasks.filter((t) => judged.some((j) => t.tags.includes(j.toLowerCase())));
  const yes = decided.filter((t) => t.tags.includes(withTag.toLowerCase()));
  return { value: decided.length ? Math.round((yes.length / decided.length) * 1000) / 10 : null, decided, yes };
}

async function fetchTagged(workspace: string, tag: string, token: string): Promise<ClickUpTask[]> {
  const out: ClickUpTask[] = [];
  for (let page = 0; page < 20; page++) {
    const url = `https://api.clickup.com/api/v2/team/${workspace}/task?tags[]=${encodeURIComponent(tag)}&include_closed=true&subtasks=true&page=${page}`;
    const res = await fetch(url, { headers: { Authorization: token } });
    if (!res.ok) throw new Error(`ClickUp API: HTTP ${res.status} for tag "${tag}"`);
    const body = (await res.json()) as { tasks: RawTask[]; last_page?: boolean };
    out.push(...body.tasks.map(toTask));
    if (body.last_page !== false || body.tasks.length === 0) break;
  }
  return out;
}

/** Committed copy of the tagged ClickUp tasks, used while the CLICKUP_TOKEN secret is not set. */
export const EXPORT_FILE = 'okr-pulse/clickup-export.json';

interface ClickUpExport {
  exported_at: string;
  tasks: RawTask[];
}

async function loadTasks(kr: ClickUpKR, ctx: CollectContext): Promise<{ tasks: ClickUpTask[]; from: string } | null> {
  const token = process.env.CLICKUP_TOKEN;
  const workspace = ctx.config.clickup_workspace;
  if (token && workspace) {
    return { tasks: await ctx.cache.get(`clickup:${kr.tag}`, () => fetchTagged(workspace, kr.tag, token)), from: 'ClickUp' };
  }
  const path = join(ctx.repoRoot, EXPORT_FILE);
  if (!existsSync(path)) return null;
  const data = JSON.parse(readFileSync(path, 'utf8')) as ClickUpExport;
  const tasks = data.tasks.map(toTask).filter((t) => t.tags.includes(kr.tag.toLowerCase()));
  return { tasks, from: `the ClickUp export of ${data.exported_at.slice(0, 10)}` };
}

export async function collectClickUp(kr: ClickUpKR, ctx: CollectContext): Promise<Measurement> {
  const loaded = await loadTasks(kr, ctx);
  if (!loaded) return reportOrFallback(kr, ctx, 'ClickUp not connected (CLICKUP_TOKEN secret not set) and no export committed');
  const re = kr.name_pattern ? new RegExp(kr.name_pattern) : null;
  const tasks = re ? loaded.tasks.filter((t) => re.test(t.name)) : loaded.tasks;
  if (tasks.length === 0) return reportOrFallback(kr, ctx, `No ClickUp task tagged "${kr.tag}"${re ? ' with a matching name' : ''} yet`);
  const from = ` Source: ${loaded.from}.`;

  if (kr.measure === 'closed_within_days') {
    const days = kr.days ?? 14;
    const r = closedWithin(tasks, days, ctx.today);
    return {
      current: r.value,
      source: 'auto',
      updated: ctx.today,
      evidence: tasks.map((t) => ({
        kind: 'link' as const,
        title: t.name,
        url: t.url,
        meta: t.closed ? `closed ${t.closedOn ?? '?'} (${t.closedOn ? daysBetween(t.start, t.closedOn) : '?'} days)` : `open since ${t.start}`,
      })),
      note:
        `${r.inTime.length} of ${r.due.length} process changes closed within ${days} days` +
        (r.waiting ? `; ${r.waiting} still within their ${days} days.` : '.') +
        from,
    };
  }

  const judged = kr.judged ?? [kr.with_tag as string];
  const r = shareWithTag(tasks, kr.with_tag as string, judged);
  return {
    current: r.value,
    source: 'auto',
    updated: ctx.today,
    evidence: tasks.map((t) => ({ kind: 'link' as const, title: t.name, url: t.url, meta: judged.find((j) => t.tags.includes(j)) ?? 'not judged yet' })),
    note: `${r.yes.length} of ${r.decided.length} judged tasks tagged "${kr.with_tag}"; ${tasks.length - r.decided.length} not judged yet.${from}`,
  };
}
