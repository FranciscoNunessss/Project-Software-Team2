import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { displayWeek } from '../shared/calendar';
import { loadConfig } from '../collector/config';
import { disclosureOf, disclosureRate, evaluateGroups, isFinding, parseJunit } from '../collector/collectors/automatic';
import { latestReports, parseIssueForm } from '../collector/collectors/reported';
import type { IssueSummary } from '../collector/github';
import { lastDateByWeek } from '../dashboard/src/data';

const pr = (n: number, body: string, trailer = false) => ({ number: n, title: `PR ${n}`, url: `u/${n}`, trailer, body });

describe('calendar in okrs.yml', () => {
  it('puts Wed 2 Dec 2026 in week 13 and Mon 30 Nov in week 13 too', () => {
    const { config } = loadConfig(resolve(__dirname, '../../okrs.yml'));
    const { start_date, weeks } = config.semester;
    expect(displayWeek('2026-12-02', start_date, weeks)).toBe(13);
    expect(displayWeek('2026-11-30', start_date, weeks)).toBe(13);
    expect(displayWeek('2026-11-29', start_date, weeks)).toBe(12);
  });
});

describe('ai_disclosure', () => {
  it('accepts a trailer, a named tool or an explicit "no AI" statement', () => {
    expect(disclosureOf(pr(1, '', true))).toBe('trailer');
    expect(disclosureOf(pr(2, '## AI\nClaude wrote the first draft of the tests.'))).toBe('description');
    expect(disclosureOf(pr(3, '## AI\nNo AI was used in this change.'))).toBe('declared-none');
    expect(disclosureOf(pr(4, 'Fix the footer.'))).toBeNull();
  });
  it('computes the share and lists the undisclosed pull requests', () => {
    const r = disclosureRate([pr(1, '', true), pr(2, 'copilot'), pr(3, ''), pr(4, '')]);
    expect(r.rate).toBe(50);
    expect(r.undisclosed.map((p) => p.number)).toEqual([3, 4]);
    expect(disclosureRate([]).rate).toBeNull();
  });
});

describe('review_findings', () => {
  const c = (login: string, body: string, bot = false) => ({ login, body, bot });
  it('counts written comments by someone other than the author', () => {
    expect(isFinding(c('ana', 'checked: the migration rolls back cleanly'), 'joe')).toBe(true);
    expect(isFinding(c('joe', 'I also fixed the typo in the README'), 'joe')).toBe(false); // the author
    expect(isFinding(c('github-actions[bot]', 'Coverage 82% on this change'), 'joe')).toBe(false);
    expect(isFinding(c('netlify', 'Deploy preview ready at …', true), 'joe')).toBe(false);
    expect(isFinding(c('ana', 'LGTM'), 'joe')).toBe(false);
    expect(isFinding(c('ana', ''), 'joe')).toBe(false);
  });
});

describe('junit', () => {
  const xml = (cases: [string, boolean][]) =>
    `<testsuite>${cases
      .map(([name, ok]) => `<testcase classname="test_usage_histories" name="${name}">${ok ? '' : '<failure message="x"/>'}</testcase>`)
      .join('')}</testsuite>`;
  const groups = [
    { name: 'Over', pattern: '\\[over_provisioning' },
    { name: 'Under', pattern: '\\[under_provisioning' },
    { name: 'Inflated', pattern: '\\[inflated_prompting' },
  ];
  const verdict = 'test_the_rule_gives_the_expected_verdict_for_each_history';

  it('counts the patterns whose histories all pass when the controls pass', () => {
    const cases = parseJunit(
      xml([
        [`${verdict}[over_provisioning]`, true],
        [`${verdict}[over_provisioning_just_above_half]`, true],
        [`${verdict}[under_provisioning]`, true],
        [`${verdict}[control_exactly_half]`, true],
      ]),
    );
    const r = evaluateGroups(cases, groups, '\\[control_');
    expect(r.value).toBe(2);
    expect(r.groups.find((g) => g.name === 'Inflated')?.total).toBe(0);
  });

  it('counts nothing when a control history fails', () => {
    const cases = parseJunit(xml([[`${verdict}[over_provisioning]`, true], [`${verdict}[control_split_both_ways]`, false]]));
    expect(evaluateGroups(cases, groups, '\\[control_').value).toBe(0);
  });
});

describe('reported (issue form)', () => {
  const body = (kr: string, value: string, date = '_No response_') =>
    `### Key result\n\n${kr}\n\n### Value\n\n${value}\n\n### Date measured\n\n${date}\n\n### How it was measured\n\n1 session (AA-015)\n\n### Evidence\n\n_No response_`;
  const issue = (n: number, b: string, extra: Partial<IssueSummary> = {}): IssueSummary => ({
    number: n,
    title: `[OKR] ${n}`,
    url: `i/${n}`,
    body: b,
    author: 'ricardo',
    createdAt: `2026-12-0${n}T10:00:00Z`,
    state: 'open',
    stateReason: null,
    association: 'COLLABORATOR',
    ...extra,
  });

  it('reads the fields GitHub writes for a form', () => {
    const f = parseIssueForm(body('KR1.3 — non-developers …', '1'));
    expect(f['key result']).toMatch(/^KR1\.3/);
    expect(f['value']).toBe('1');
    expect(f['date measured']).toBe('');
  });

  it('keeps the newest trusted report per KR and ignores outsiders and withdrawn reports', () => {
    const reports = latestReports([
      issue(1, body('KR1.3 — x', '0')),
      issue(2, body('KR1.3 — x', '1')),
      issue(3, body('KR1.3 — x', '9'), { association: 'NONE' }),
      issue(4, body('KR1.3 — x', '7'), { state: 'closed', stateReason: 'not_planned' }),
      issue(5, body('KR3.2 — x', '75,5', '2026-11-30')),
      issue(6, body('KR2.3 — x', 'many')),
    ]);
    expect(reports.get('KR1.3')?.value).toBe(1);
    expect(reports.get('KR3.2')).toMatchObject({ value: 75.5, date: '2026-11-30' });
    expect(reports.has('KR2.3')).toBe(false);
  });
});

describe('past weeks', () => {
  it('keeps the last snapshot of each week, recomputed with the current start date', () => {
    const point = (date: string, week: number) => ({ date, week, kr: {}, objectives: {} });
    const m = lastDateByWeek([point('2026-11-29', 11), point('2026-11-30', 12), point('2026-12-02', 12), point('2026-11-23', 11)], '2026-09-07');
    expect(m.get(12)).toBe('2026-11-29');
    expect(m.get(13)).toBe('2026-12-02');
  });
});

import { closedWithin, shareWithTag, toTask, type ClickUpTask } from '../collector/collectors/clickup';
import { meets } from '../collector/collectors/reported';

describe('clickup', () => {
  const task = (name: string, start: string, closedOn: string | null, tags: string[] = []): ClickUpTask => ({
    name,
    url: `c/${name}`,
    tags,
    closed: closedOn !== null,
    start,
    closedOn,
  });

  it('KR3.2: counts changes closed within 14 days; open ones only once their 14 days are up', () => {
    const r = closedWithin(
      [
        task('PD-43', '2026-11-10', '2026-11-18'), // 8 days: in time
        task('PD-44', '2026-11-18', null), // 14 days on 2 Dec: not due yet
        task('PD-45', '2026-11-10', null), // 22 days open: late
        task('PD-46', '2026-11-01', '2026-11-25'), // closed after 24 days: late
      ],
      14,
      '2026-12-02',
    );
    expect(r.value).toBe(33.3);
    expect(r.waiting).toBe(1);
  });

  it('KR2.3: share of judged tasks tagged specific; unjudged tasks are not counted', () => {
    const r = shareWithTag(
      [task('over', '2026-11-01', null, ['client-review', 'specific']), task('under', '2026-11-01', null, ['client-review', 'generic']), task('x', '2026-11-01', null, ['client-review'])],
      'specific',
      ['specific', 'generic'],
    );
    expect(r.value).toBe(50);
    expect(r.decided).toHaveLength(2);
  });

  it('reads ClickUp dates and statuses', () => {
    const t = toTask({ name: 'PD-43', url: 'u', tags: [{ name: 'Process-Change' }], status: { type: 'closed' }, date_created: String(Date.UTC(2026, 10, 10)), date_closed: String(Date.UTC(2026, 10, 18)) });
    expect(t).toMatchObject({ start: '2026-11-10', closedOn: '2026-11-18', closed: true, tags: ['process-change'] });
  });
});

describe('json_file count (KR1.3 sessions)', () => {
  const require = [
    { path: 'participant.developer', equals: false },
    { path: 'result.unaided', equals: true },
    { path: 'result.setup_steps', equals: 0 },
  ];
  it('a session counts only when every condition holds', () => {
    expect(meets({ participant: { developer: false }, result: { unaided: true, setup_steps: 0 } }, require)).toBe(true);
    expect(meets({ participant: { developer: true }, result: { unaided: true, setup_steps: 0 } }, require)).toBe(false);
    expect(meets({ participant: { developer: false }, result: { unaided: true, setup_steps: 1 } }, require)).toBe(false);
    expect(meets({ participant: { developer: false } }, require)).toBe(false);
  });
});

import { cataloguePrices, savingsRatio, specificity } from '../collector/collectors/provisional';

describe('provisional indicators', () => {
  it('KR1.2: prices the recommended model against the top model on the same tokens', () => {
    const prices = cataloguePrices({
      cards: [
        { id: 'cheap', facts: { price_in_per_mtok: 0.1, price_out_per_mtok: 0.2 } },
        { id: 'top', facts: { price_in_per_mtok: 2, price_out_per_mtok: 10 } },
        { id: 'local', facts: { local: true } },
        { id: 'demo', illustrative: true, facts: { price_in_per_mtok: 1, price_out_per_mtok: 1 } },
      ],
    });
    const top = { in: 2, out: 10 };
    const tokens = { input_tokens: 1_000_000, output_tokens: 1_000_000 };
    const r = savingsRatio(
      [
        { task: 'a', recommended: 'top', tokens },
        { task: 'b', recommended: 'local', tokens },
        { task: 'c', recommended: 'demo', tokens },
        { task: 'a', repeat: 1, recommended: 'cheap', tokens },
      ],
      prices,
      top,
    );
    expect(r.ratio).toBe(50); // 12 / 24
    expect(r.priced).toBe(2);
    expect(r.unpriced).toEqual(['c']);
  });

  it('KR2.3: an explanation is specific when it quotes the user\'s numbers', () => {
    const row = (explanation: string) => ({ history: 'h', verdict: { over_provisioning: 'detected', under_provisioning: 'not_detected' }, report: { patterns: { over_provisioning: { explanation } } } });
    const s = specificity([row('In 78% of your choices (7 out of 9) you chose a larger model.'), row('You often pick bigger models.')]);
    expect(s).toEqual({ value: 50, detected: 2, specific: 1 });
  });
});

describe('KR3.2 from the committed ClickUp export', () => {
  it('matches process changes by name and counts PD-43 as closed in time', async () => {
    const { readFileSync } = await import('node:fs');
    const data = JSON.parse(readFileSync(resolve(__dirname, '../clickup-export.json'), 'utf8'));
    const re = /\(PD-\d+\)|^PROC-\d+/;
    const tasks = data.tasks.map(toTask).filter((t: ClickUpTask) => re.test(t.name));
    const r = closedWithin(tasks, 14, '2026-12-02');
    expect(r.value).toBe(100); // PD-43: 11 → 16 Nov
    expect(r.waiting).toBe(2); // PROC-10 and PROC-11, opened 18 Nov
    expect(closedWithin(tasks, 14, '2026-12-03').value).toBe(33.3);
  });
});
