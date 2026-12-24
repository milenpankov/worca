import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { _testing as gitInfo, rollupChecks, latestChecks, baseChecks, ghPrChecks, prVerdictOf, findPrForBranch } from '../src/core/git-info.mjs';

const ok = (stdout = '') => ({ ok: true, code: 0, stdout, stderr: '' });
const run = (status, conclusion = '') => ({ __typename: 'CheckRun', name: 'ci', status, conclusion });
const ctx = (state) => ({ __typename: 'StatusContext', context: 'ci', state });

afterEach(() => gitInfo.reset());

test('rollupChecks: any failure wins, then anything still running, then passing; none without checks', () => {
  assert.deepEqual(rollupChecks([]), { state: 'none', total: 0, failed: 0, pending: 0, skipped: 0, inherited: 0 });
  assert.deepEqual(rollupChecks(null), { state: 'none', total: 0, failed: 0, pending: 0, skipped: 0, inherited: 0 });
  assert.equal(rollupChecks([run('COMPLETED', 'SUCCESS'), run('COMPLETED', 'SKIPPED'), run('COMPLETED', 'NEUTRAL'), ctx('SUCCESS')]).state, 'passing');
  assert.deepEqual(rollupChecks([run('COMPLETED', 'SUCCESS'), run('IN_PROGRESS'), run('QUEUED'), ctx('PENDING')]),
    { state: 'pending', total: 4, failed: 0, pending: 3, skipped: 0, inherited: 0 });
  assert.deepEqual(rollupChecks([run('IN_PROGRESS'), run('COMPLETED', 'FAILURE'), run('COMPLETED', 'TIMED_OUT'), ctx('ERROR')]),
    { state: 'failing', total: 4, failed: 3, pending: 1, skipped: 0, inherited: 0 });
  assert.equal(rollupChecks([run('COMPLETED', 'CANCELLED')]).state, 'failing');
  assert.equal(rollupChecks([ctx('EXPECTED')]).state, 'pending');
  assert.deepEqual(rollupChecks([...Array(9)].map(() => run('COMPLETED', 'SUCCESS')).concat(run('COMPLETED', 'SKIPPED'))),
    { state: 'passing', total: 9, failed: 0, pending: 0, skipped: 1, inherited: 0 });
  assert.equal(rollupChecks([run('COMPLETED', 'SKIPPED')]).state, 'none', 'only skipped: nothing ran');
});

test('ghPrChecks: one gh pr view for checks and mergeability; null on gh failure, bad JSON or a non-GitHub URL', async () => {
  const PR = 'https://github.com/acme/app/pull/7';
  const calls = [];
  gitInfo.setRunner(async (cmd, args, opts) => {
    calls.push({ cmd, args, opts });
    return ok(JSON.stringify({ mergeable: 'CONFLICTING', mergeStateStatus: 'DIRTY', reviewDecision: '', isDraft: false,
      statusCheckRollup: [run('COMPLETED', 'SUCCESS')] }));
  });
  assert.deepEqual(await ghPrChecks({ projectDir: '/p', prUrl: PR }),
    { checks: { state: 'passing', total: 1, failed: 0, pending: 0, skipped: 0, inherited: 0 }, mergeable: 'CONFLICTING', base: null,
      status: { tone: 'bad', label: 'Merge conflicts', detail: 'Check passed' } });
  const gh = calls.filter((c) => c.cmd === 'gh' && c.args[0] === 'pr');
  assert.deepEqual(gh.map((c) => c.args), [['pr', 'view', PR, '--json', 'mergeable,mergeStateStatus,reviewDecision,isDraft,statusCheckRollup']]);
  assert.equal(gh[0].opts.cwd, '/p');

  gitInfo.setRunner(async () => ({ ok: false, code: 1, stdout: '', stderr: 'boom' }));
  assert.equal(await ghPrChecks({ projectDir: '/p', prUrl: PR }), null);
  gitInfo.setRunner(async () => ok('not json'));
  assert.equal(await ghPrChecks({ projectDir: '/p', prUrl: PR }), null);
  assert.equal(await ghPrChecks({ projectDir: '/p', prUrl: 'https://gitlab.com/a/b/-/merge_requests/1' }), null);
});

test('prMergeStatus: the verdict GitHub\'s merge box would lead with, in its order', async () => {
  const { prMergeStatus } = await import('../src/core/git-info.mjs');
  const pass = { state: 'passing', total: 12, failed: 0, pending: 0 };
  const fail = { state: 'failing', total: 11, failed: 3, pending: 0 };
  const runs = { state: 'pending', total: 11, failed: 0, pending: 4 };
  const rows = [
    [{ checks: pass, mergeState: 'CLEAN' }, 'ok', 'Ready to merge', 'All 12 checks passed'],
    [{ checks: { state: 'passing', total: 9, failed: 0, pending: 0, skipped: 1, inherited: 0 }, mergeState: 'CLEAN' }, 'ok', 'Ready to merge', 'All 9 checks passed, 1 skipped'],
    [{ checks: { state: 'failing', total: 10, failed: 2, pending: 0, skipped: 1, inherited: 0 } }, 'bad', '2 of 10 checks failed, 1 skipped', ''],
    [{ checks: pass, mergeState: 'UNSTABLE' }, 'ok', 'Ready to merge', 'All 12 checks passed'],
    [{ checks: pass, draft: true, mergeState: 'DIRTY' }, 'none', 'Draft', 'All 12 checks passed'],
    [{ checks: fail, mergeable: 'CONFLICTING' }, 'bad', 'Merge conflicts', '3 of 11 checks failed'],
    [{ checks: pass, mergeState: 'DIRTY' }, 'bad', 'Merge conflicts', 'All 12 checks passed'],
    [{ checks: pass, reviewDecision: 'CHANGES_REQUESTED', mergeState: 'BLOCKED' }, 'bad', 'Changes requested', 'All 12 checks passed'],
    [{ checks: fail, mergeState: 'BLOCKED', reviewDecision: 'REVIEW_REQUIRED' }, 'bad', '3 of 11 checks failed', ''],
    [{ checks: runs, mergeState: 'BLOCKED' }, 'run', 'Checks running · 7 of 11 done', ''],
    [{ checks: pass, mergeState: 'BLOCKED', reviewDecision: 'REVIEW_REQUIRED' }, 'wait', 'Review required', 'All 12 checks passed'],
    [{ checks: pass, mergeState: 'BEHIND' }, 'wait', 'Out of date with the base branch', 'All 12 checks passed'],
    [{ checks: pass, mergeState: 'BLOCKED' }, 'wait', 'Blocked by branch rules', 'All 12 checks passed'],
    [{ checks: pass, mergeState: 'UNKNOWN' }, 'ok', 'All 12 checks passed', ''],
    [{ mergeState: 'UNKNOWN' }, 'none', '', ''],
  ];
  for (const [input, tone, label, detail] of rows) {
    assert.deepEqual(prMergeStatus(input), { tone, label, detail }, JSON.stringify(input));
  }
});

test('rollupChecks: a failure that also fails on the base branch head is inherited, not the PR\'s', () => {
  const named = (name, conclusion) => ({ __typename: 'CheckRun', name, status: 'COMPLETED', conclusion });
  const items = [...Array(8)].map((_, i) => named(`ok${i}`, 'SUCCESS'))
    .concat(named('mine', 'FAILURE'), named('ui proofs', 'FAILURE'), { __typename: 'StatusContext', context: 'ci/legacy', state: 'ERROR' });
  assert.deepEqual(rollupChecks(items, { baseFailing: ['ui proofs', 'ci/legacy', 'not here'] }),
    { state: 'failing', total: 11, failed: 1, pending: 0, skipped: 0, inherited: 2 });
  assert.equal(rollupChecks(items.filter((c) => c.name !== 'mine'), { baseFailing: ['ui proofs', 'ci/legacy'] }).state, 'passing');
});

test('prMergeStatus: inherited failures are named apart, with the real base branch', async () => {
  const { prMergeStatus } = await import('../src/core/git-info.mjs');
  assert.deepEqual(prMergeStatus({ checks: { state: 'failing', total: 11, failed: 1, pending: 0, skipped: 0, inherited: 2 }, base: 'dev' }),
    { tone: 'bad', label: '1 of 11 checks failed · 2 also failing on dev', detail: '' });
  assert.deepEqual(prMergeStatus({ checks: { state: 'passing', total: 11, failed: 0, pending: 0, skipped: 1, inherited: 2 }, base: 'dev', mergeState: 'BLOCKED' }),
    { tone: 'wait', label: 'Blocked by branch rules', detail: '9 of 11 checks passed, 1 skipped · 2 also failing on dev' });
  assert.equal(prMergeStatus({ checks: { state: 'pending', total: 11, failed: 0, pending: 4, skipped: 0, inherited: 1 }, base: 'main' }).label,
    'Checks running · 7 of 11 done · 1 also failing on main');
  assert.equal(prMergeStatus({ checks: { state: 'failing', total: 3, failed: 1, pending: 0, skipped: 0, inherited: 1 } }).label,
    '1 of 3 checks failed · 1 also failing on the base branch');
});

test('ghPrChecks reads the base head\'s failing checks with the watch snapshot\'s fields and counts them apart', async () => {
  const PR = 'https://github.com/acme/app/pull/7';
  const calls = [];
  gitInfo.setRunner(async (cmd, args, opts) => {
    calls.push({ cmd, args, opts });
    if (args[0] === 'api') {
      return ok(JSON.stringify({ data: { repository: { pullRequest: { baseRefName: 'dev', baseRef: { target: { statusCheckRollup: { contexts: { nodes: [
        { __typename: 'CheckRun', name: 'ui proofs', status: 'COMPLETED', conclusion: 'FAILURE' },
        { __typename: 'CheckRun', name: 'unit', status: 'COMPLETED', conclusion: 'SUCCESS' },
      ] } } } } } } } }));
    }
    if (args[0] === 'pr') {
      return ok(JSON.stringify({ mergeable: 'MERGEABLE', mergeStateStatus: 'UNSTABLE', reviewDecision: '', isDraft: false,
        statusCheckRollup: [run('COMPLETED', 'SUCCESS'), { __typename: 'CheckRun', name: 'ui proofs', status: 'COMPLETED', conclusion: 'FAILURE' },
          { __typename: 'CheckRun', name: 'unit', status: 'COMPLETED', conclusion: 'FAILURE' }] }));
    }
    return ok('');
  });
  const r = await ghPrChecks({ projectDir: '/p', prUrl: PR });
  assert.deepEqual([r.base, r.checks.failed, r.checks.inherited, r.status.label], ['dev', 1, 1, '1 of 3 checks failed · 1 also failing on dev']);
  const q = calls.find((c) => c.args[0] === 'api').args.join(' ');
  assert.match(q, /baseRefName baseRef\{target\{oid \.\.\. on Commit\{statusCheckRollup/);
  assert.ok(q.includes('completedAt checkSuite{databaseId workflowRun{event createdAt workflow{databaseId name}}}'), 'the base read carries provenance');

  gitInfo.setRunner(async (cmd, args) => (args[0] === 'api' ? { ok: false, code: 1, stdout: '', stderr: 'boom' }
    : ok(JSON.stringify({ mergeable: 'MERGEABLE', statusCheckRollup: [{ __typename: 'CheckRun', name: 'ui proofs', status: 'COMPLETED', conclusion: 'FAILURE' }] }))));
  const r2 = await ghPrChecks({ projectDir: '/p', prUrl: PR });
  assert.deepEqual([r2.base, r2.checks.failed, r2.checks.inherited], [null, 1, 0]);
});

test('prVerdictOf: gh pr view JSON → draft, review decision, mergeable and the checks rollup (D31)', () => {
  const failed = (n) => ({ __typename: 'CheckRun', name: `c${n}`, status: 'COMPLETED', conclusion: 'FAILURE' });
  const ok = (n) => ({ __typename: 'CheckRun', name: `k${n}`, status: 'COMPLETED', conclusion: 'SUCCESS' });
  const v = prVerdictOf({ isDraft: false, reviewDecision: 'APPROVED', mergeable: 'CONFLICTING',
    statusCheckRollup: [failed(1), failed(2), failed(3), ...Array.from({ length: 9 }, (_, i) => ok(i))] });
  assert.deepEqual(v, { draft: false, reviewDecision: 'APPROVED', mergeable: 'CONFLICTING',
    checks: { state: 'failing', total: 12, failed: 3, pending: 0 } });
  assert.equal(prVerdictOf(null), null);
  assert.equal(prVerdictOf([{ number: 1 }]), null, 'list JSON is not a verdict');
  assert.equal(prVerdictOf({ isDraft: true }).checks.state, 'none');
});

test('findPrForBranch: the verdict is opt-in (withVerdict), read only for an OPEN PR', async () => {
  const URL = 'https://github.com/acme/app/pull/781';
  let state = 'OPEN';
  const calls = [];
  gitInfo.setRunner(async (cmd, args) => {
    calls.push([cmd, ...args]);
    if (cmd === 'gh' && args[0] === '--version') return ok('gh 2.x');
    if (cmd === 'gh' && args[0] === 'pr' && args[1] === 'view' && args[4] === 'number,state,url,isDraft,mergeable') return ok(JSON.stringify({ number: 781, state, url: URL }));
    if (cmd === 'gh' && args[0] === 'pr' && args[1] === 'view' && args[4] === 'number,state,url,isDraft,mergeable,reviewDecision,statusCheckRollup') {
      return ok(JSON.stringify({ number: 781, state, url: URL, isDraft: false, reviewDecision: null, mergeable: 'MERGEABLE',
        statusCheckRollup: [run('COMPLETED', 'FAILURE'), run('COMPLETED', 'FAILURE'), run('COMPLETED', 'FAILURE'), run('COMPLETED', 'SUCCESS')] }));
    }
    return ok('');
  });
  const views = () => calls.filter((c) => c[0] === 'gh' && c[2] === 'view').length;
  const withV = await findPrForBranch({ projectDir: '/p', head: 'feat/x', prUrl: URL, withVerdict: true });
  assert.equal(withV.verdict.checks.failed, 3);
  assert.equal(views(), 1, 'the PR and its verdict in one view');
  calls.length = 0;
  assert.deepEqual(await findPrForBranch({ projectDir: '/p', head: 'feat/x', prUrl: URL }), { state: 'OPEN', url: URL, number: 781, isDraft: false, mergeable: 'UNKNOWN' });
  assert.equal(views(), 1, 'no verdict call without withVerdict');
  calls.length = 0;
  state = 'MERGED';
  const merged = await findPrForBranch({ projectDir: '/p', head: 'feat/x', prUrl: URL, withVerdict: true });
  assert.equal(merged.verdict, undefined);
  assert.equal(views(), 1, 'a merged PR needs no verdict call');
});

const named = (name, conclusion, extra = {}) => ({ __typename: 'CheckRun', name, status: 'COMPLETED', conclusion, ...extra });
const superseded = (stamped) => [
  ...Array.from({ length: 11 }, (_, i) => named(`ok${i}`, 'SUCCESS')),
  ...Array.from({ length: 5 }, (_, i) => named(`skip${i}`, 'SKIPPED')),
  named('Linked issue', 'CANCELLED', stamped ? { startedAt: '2026-12-05T14:05:04Z' } : {}),
  named('Linked issue', 'SUCCESS', stamped ? { startedAt: '2026-12-05T14:06:00Z' } : {}),
  named('Firefox e2e', 'CANCELLED', stamped ? { startedAt: '2026-12-05T14:05:06Z' } : {}),
  named('Firefox e2e', 'SUCCESS', stamped ? { startedAt: '2026-12-05T14:06:01Z' } : {}),
];

test('rollupChecks: a cancelled run superseded by a newer run of the same check is not counted', () => {
  for (const stamped of [true, false]) {
    const c = rollupChecks(superseded(stamped));
    assert.deepEqual(c, { state: 'passing', total: 13, failed: 0, pending: 0, skipped: 5, inherited: 0 });
    assert.equal(prVerdictOf({ isDraft: false, reviewDecision: 'APPROVED', mergeable: 'MERGEABLE', statusCheckRollup: superseded(stamped) }).checks.state, 'passing');
  }
});

test('latestChecks: only a superseded CANCELLED is dropped, a lone CANCELLED stays, statuses key by context', () => {
  assert.equal(rollupChecks([named('a', 'CANCELLED')]).failed, 1);
  const older = named('a', 'SUCCESS', { startedAt: '2026-12-05T14:00:00Z' });
  const newer = named('a', 'CANCELLED', { startedAt: '2026-12-05T14:09:00Z' });
  assert.deepEqual(latestChecks([older, newer]), [older, newer], 'a CANCELLED run newer than the pass is not superseded');
  const failed = named('a', 'FAILURE', { startedAt: '2026-12-05T14:00:00Z' });
  const queued = { __typename: 'CheckRun', name: 'a', status: 'QUEUED', conclusion: null };
  assert.deepEqual(latestChecks([newer, queued]), [queued], 'a queued rerun with no stamp supersedes a CANCELLED run');
  assert.deepEqual(latestChecks([failed, queued]), [failed, queued], 'a FAILURE without provenance is never dropped');
  assert.equal(latestChecks([named('a', 'CANCELLED'), named('a', 'CANCELLED')]).length, 2);
  assert.equal(latestChecks([{ __typename: 'StatusContext', context: 'a', state: 'SUCCESS' }, named('a', 'CANCELLED')]).length, 2);
});

test('baseChecks: a superseded cancelled run on the base head is not failing', () => {
  const nodes = [named('x', 'CANCELLED'), named('x', 'SUCCESS')];
  const b = baseChecks({ target: { statusCheckRollup: { contexts: { nodes } } } });
  assert.deepEqual([b.failing, b.passing], [[], ['x']]);
});

test('latestChecks: same job name in two workflows stays two checks; a stamp tie prefers the non-cancelled run', () => {
  const ci = named('build', 'FAILURE', { workflowName: 'CI', startedAt: '2026-12-05T14:00:00Z' });
  const rel = named('build', 'SUCCESS', { workflowName: 'Release', startedAt: '2026-12-05T14:00:05Z' });
  assert.equal(latestChecks([ci, rel]).length, 2);
  assert.equal(rollupChecks([ci, rel]).state, 'failing');
  const b = baseChecks({ target: { statusCheckRollup: { contexts: { nodes: [ci, rel] } } } });
  assert.deepEqual(b.failing, ['build']);
  const t = '2026-12-05T14:00:00Z';
  const ok = named('a', 'SUCCESS', { startedAt: t });
  const bad = named('a', 'CANCELLED', { startedAt: t });
  assert.deepEqual(latestChecks([ok, bad]), [ok]);
  assert.deepEqual(latestChecks([bad, ok]), [ok]);
});

test('latestChecks: a failure stays when another run of the same name passed later (push + pull_request, or two apps)', () => {
  const pr = named('build', 'FAILURE', { workflowName: 'CI', startedAt: '2026-12-05T14:00:00Z' });
  const push = named('build', 'SUCCESS', { workflowName: 'CI', startedAt: '2026-12-05T14:00:05Z' });
  assert.deepEqual(latestChecks([pr, push]), [pr, push]);
  assert.equal(rollupChecks([pr, push]).state, 'failing');
  const pushCancelled = named('build', 'CANCELLED', { workflowName: 'CI', startedAt: '2026-12-05T14:00:00Z' });
  assert.deepEqual(rollupChecks([pushCancelled, push]), { state: 'passing', total: 1, failed: 0, pending: 0, skipped: 0, inherited: 0 }, 'push + pull_request runs of one workflow job are one check');
  const appA = named('lint', 'FAILURE', { startedAt: '2026-12-05T14:00:00Z' });
  const appB = named('lint', 'SUCCESS', { startedAt: '2026-12-05T14:01:00Z' });
  assert.equal(rollupChecks([appA, appB]).state, 'failing');
  const b = baseChecks({ target: { statusCheckRollup: { contexts: { nodes: [pr, push] } } } });
  assert.deepEqual(b.failing, ['build']);
});

test('prBaseOf: one gh pr view names the branch a GitHub PR merges into; a failure is told apart from an answer', async () => {
  const { prBaseOf } = await import('../src/core/git-info.mjs');
  const PR = 'https://github.com/acme/app/pull/1899';
  const calls = [];
  gitInfo.setRunner(async (cmd, args, opts) => { calls.push({ cmd, args, opts }); return ok('feat/chat-flow\n'); });
  assert.deepEqual(await prBaseOf({ projectDir: '/p', prUrl: PR }), { ok: true, base: 'feat/chat-flow' });
  const gh = calls.filter((c) => c.cmd === 'gh' && c.args[0] === 'pr');
  assert.deepEqual(gh.map((c) => c.args), [['pr', 'view', PR, '--json', 'baseRefName', '-q', '.baseRefName']]);
  assert.equal(gh[0].opts.cwd, '/p');
  calls.length = 0;
  assert.deepEqual(await prBaseOf({ prUrl: PR }), { ok: true, base: 'feat/chat-flow' });
  assert.equal(calls.filter((c) => c.cmd === 'gh' && c.args[0] === 'pr')[0].opts.cwd, undefined);
  gitInfo.setRunner(async () => ({ ok: false, code: 1, stdout: '', stderr: 'boom' }));
  assert.deepEqual(await prBaseOf({ projectDir: '/p', prUrl: PR }), { ok: false, reason: 'failed' });
  gitInfo.setRunner(async () => ok('\n'));
  assert.deepEqual(await prBaseOf({ projectDir: '/p', prUrl: PR }), { ok: false, reason: 'failed' }, 'an empty answer names no branch');
  assert.deepEqual(await prBaseOf({}), { ok: false, reason: 'failed' });
});

// Supersession by provenance (D1–D4): an Actions check run's (workflow id, event, name) identity, in a newer suite.
const LIVE = { wf: 430088458, event: 'pull_request_target' };
// An option given as `undefined` stays missing (a default would hide it).
const act = (name, conclusion, opts = {}) => {
  const { suite, createdAt, status = 'COMPLETED', nested = true, workflowName = 'PR context', id } = opts;
  const wf = 'wf' in opts ? opts.wf : LIVE.wf;
  const event = 'event' in opts ? opts.event : LIVE.event;
  const base = { __typename: 'CheckRun', name, status, conclusion: status === 'COMPLETED' ? conclusion : null, workflowName,
    ...(id != null ? { databaseId: id } : {}) };
  if (nested) {
    const run = {};
    if (event !== undefined) run.event = event;
    if (createdAt !== undefined) run.createdAt = createdAt;
    if (wf !== undefined) run.workflow = { databaseId: wf, name: workflowName };
    const checkSuite = { workflowRun: run };
    if (suite !== undefined) checkSuite.databaseId = suite;
    return { ...base, checkSuite };
  }
  return { ...base, ...(suite !== undefined ? { suiteId: suite } : {}), ...(wf !== undefined ? { workflowId: wf } : {}),
    ...(event !== undefined ? { runEvent: event } : {}), ...(createdAt !== undefined ? { runCreatedAt: createdAt } : {}) };
};
const fillers = (n) => Array.from({ length: n }, (_, i) => named(`ok${i}`, 'SUCCESS'));
const T = (h) => `2026-12-21T${h}Z`;

test('latestChecks: a newer execution of the same workflow, event and job replaces an older FAILURE (PR #2032)', () => {
  for (const nested of [true, false]) {
    const failed = act('Linked issue', 'FAILURE', { suite: 137155543995, createdAt: T('08:40:22'), nested });
    const passed = act('Linked issue', 'SUCCESS', { suite: 137564526584, createdAt: T('22:34:43'), nested });
    const items = [failed, ...fillers(19), passed];
    assert.deepEqual(rollupChecks(items), { state: 'passing', total: 20, failed: 0, pending: 0, skipped: 0, inherited: 0 }, `nested=${nested}`);
    assert.equal(prVerdictOf({ isDraft: false, statusCheckRollup: items }).checks.state, 'passing');
    assert.ok(!latestChecks(items).includes(failed));
  }
});

test('latestChecks: two new executions on one SHA: only the newest counts', () => {
  const at = (c, s, h) => act('Linked issue', c, { suite: s, createdAt: T(h) });
  assert.equal(rollupChecks([at('FAILURE', 1, '01:00:00'), at('FAILURE', 2, '02:00:00'), at('SUCCESS', 3, '03:00:00')]).state, 'passing');
  assert.deepEqual(rollupChecks([at('FAILURE', 1, '01:00:00'), at('SUCCESS', 2, '02:00:00'), at('FAILURE', 3, '03:00:00')]),
    { state: 'failing', total: 1, failed: 1, pending: 0, skipped: 0, inherited: 0 });
  assert.deepEqual(rollupChecks([at('FAILURE', 1, '01:00:00'), at('SKIPPED', 2, '02:00:00')]),
    { state: 'none', total: 0, failed: 0, pending: 0, skipped: 1, inherited: 0 });
});

test('latestChecks: a pending replacement keeps the PR pending', () => {
  for (const status of ['QUEUED', 'IN_PROGRESS']) {
    const old = act('Linked issue', 'FAILURE', { suite: 1, createdAt: T('01:00:00') });
    const next = act('Linked issue', null, { suite: 2, createdAt: T('02:00:00'), status });
    assert.equal(next.startedAt, undefined);
    assert.deepEqual(rollupChecks([old, next]), { state: 'pending', total: 1, failed: 0, pending: 1, skipped: 0, inherited: 0 }, status);
  }
});

test('latestChecks: a newer genuine failure stays failing; the older pass stops counting', () => {
  const old = act('Linked issue', 'SUCCESS', { suite: 1, createdAt: T('01:00:00') });
  const now = act('Linked issue', 'FAILURE', { suite: 2, createdAt: T('02:00:00') });
  assert.deepEqual(rollupChecks([old, now]), { state: 'failing', total: 1, failed: 1, pending: 0, skipped: 0, inherited: 0 });
  assert.deepEqual(latestChecks([old, now]), [now]);
});

test('latestChecks: a re-run of the OLDER workflow run that ran after the newer one was created is not superseded', () => {
  // GitHub keeps a run's suite and createdAt across attempts: Re-run on R1 puts a new check run into S1.
  for (const nested of [true, false]) {
    const rerun = (o) => ({ ...act('Linked issue', 'FAILURE', { suite: 1, createdAt: T('08:40:00'), nested }), ...o });
    const newer = act('Linked issue', 'SUCCESS', { suite: 2, createdAt: T('22:34:00'), nested });
    for (const [label, e] of [['started after', rerun({ startedAt: T('23:00:00'), completedAt: T('23:01:00') })],
      ['completed after, no start', rerun({ completedAt: T('23:01:00') })]]) {
      assert.deepEqual(latestChecks([e, newer]), [e, newer], `${label} (nested=${nested})`);
      assert.equal(rollupChecks([e, newer]).state, 'failing', `${label} (nested=${nested})`);
    }
    const running = { ...act('Linked issue', null, { suite: 1, createdAt: T('08:40:00'), nested, status: 'IN_PROGRESS' }), startedAt: T('23:00:00') };
    assert.equal(rollupChecks([running, newer]).state, 'pending', `a running re-run, start only (nested=${nested})`);
    // Ran before the newer run was created: still superseded.
    const before = rerun({ startedAt: T('08:40:30'), completedAt: T('08:41:00') });
    assert.deepEqual(latestChecks([before, newer]), [newer], `ran before (nested=${nested})`);
    const queued = act('Linked issue', null, { suite: 2, createdAt: T('22:34:00'), nested, status: 'QUEUED' });
    assert.equal(rollupChecks([before, queued]).state, 'pending', `queued newer run, no startedAt (nested=${nested})`);
  }
});

test('latestChecks: overlapping runs: an older run that started before the newer one was created is replaced, even when it finished after', () => {
  for (const nested of [true, false]) {
    const old = { ...act('Linked issue', 'FAILURE', { suite: 1, createdAt: T('01:00:00'), nested }), startedAt: T('01:05:00'), completedAt: T('03:00:00') };
    const newer = { ...act('Linked issue', 'SUCCESS', { suite: 2, createdAt: T('02:00:00'), nested }), startedAt: T('02:01:00'), completedAt: T('02:10:00') };
    assert.deepEqual(latestChecks([old, newer]), [newer], `nested=${nested}`);
    assert.equal(rollupChecks([old, newer]).state, 'passing', `nested=${nested}`);
    // Queued until after the newer run was created: no proof it is not a re-run, so the failure still counts.
    const late = { ...old, startedAt: T('02:30:00') };
    assert.equal(rollupChecks([late, newer]).state, 'failing', `started late (nested=${nested})`);
  }
});

test('latestChecks: a queued re-run of the OLDER workflow run is pending, never superseded', () => {
  for (const nested of [true, false]) {
    const newer = act('Linked issue', 'SUCCESS', { suite: 2, createdAt: T('22:34:00'), nested });
    for (const [label, extra] of [['no start', {}], ['gh zero time', { startedAt: '0001-01-01T00:00:00Z' }]]) {
      const queued = { ...act('Linked issue', null, { suite: 1, createdAt: T('08:40:00'), nested, status: 'QUEUED' }), ...extra };
      assert.deepEqual(latestChecks([queued, newer]), [queued, newer], `${label} (nested=${nested})`);
      assert.equal(rollupChecks([queued, newer]).state, 'pending', `${label} (nested=${nested})`);
    }
  }
});

test('latestChecks: a lone FAILURE or CANCELLED with provenance stays; two same-suite entries of one name both count', () => {
  const f = act('Linked issue', 'FAILURE', { suite: 1, createdAt: T('01:00:00') });
  assert.deepEqual(latestChecks([f]), [f]);
  const c = act('Linked issue', 'CANCELLED', { suite: 1, createdAt: T('01:00:00') });
  assert.deepEqual(latestChecks([c]), [c]);
  const a = act('build', 'FAILURE', { suite: 5, createdAt: T('01:00:00') });
  const b = act('build', 'SUCCESS', { suite: 5, createdAt: T('01:00:00') });
  assert.deepEqual(latestChecks([a, b]), [a, b]);
  assert.equal(rollupChecks([a, b]).state, 'failing');
});

test('latestChecks: independent identities never replace each other', () => {
  const old = (o = {}) => act('build', 'FAILURE', { suite: 1, createdAt: T('01:00:00'), ...o });
  const neu = (o = {}) => act('build', 'SUCCESS', { suite: 2, createdAt: T('02:00:00'), ...o });
  const cases = [
    ['push vs pull_request', old({ event: 'push' }), neu({ event: 'pull_request' })],
    ['two workflow ids, one workflow name', old({ wf: 11 }), neu({ wf: 12 })],
    ['another job name', old(), act('test', 'SUCCESS', { suite: 2, createdAt: T('02:00:00') })],
    ['a StatusContext of the same name', { __typename: 'StatusContext', context: 'build', state: 'FAILURE' }, neu()],
    ['a check run of another app', { __typename: 'CheckRun', name: 'build', status: 'COMPLETED', conclusion: 'FAILURE', workflowName: 'PR context', checkSuite: { databaseId: 1, workflowRun: null } }, neu()],
  ];
  for (const [label, a, b] of cases) {
    assert.deepEqual(latestChecks([a, b]), [a, b], label);
    assert.equal(rollupChecks([a, b]).state, 'failing', label);
  }
});

test('latestChecks: ambiguous provenance keeps the failure', () => {
  const pair = (oldO, newO) => [act('build', 'FAILURE', { suite: 1, createdAt: T('01:00:00'), ...oldO }),
    act('build', 'SUCCESS', { suite: 2, createdAt: T('02:00:00'), ...newO })];
  const cases = [];
  for (const k of ['event', 'wf', 'suite', 'createdAt']) {
    for (const nested of [true, false]) {
      cases.push([`old lacks ${k} (nested=${nested})`, pair({ [k]: undefined, nested }, { nested })]);
      cases.push([`new lacks ${k} (nested=${nested})`, pair({ nested }, { [k]: undefined, nested })]);
      cases.push([`empty ${k} (nested=${nested})`, pair({ nested }, { [k]: '', nested })]);
    }
  }
  for (const nested of [true, false]) cases.push([`both lack event (nested=${nested})`, pair({ event: undefined, nested }, { event: undefined, nested })]);
  cases.push(['zero time', pair({}, { createdAt: '0001-01-01T00:00:00Z' })]);
  cases.push(['old zero time', pair({ createdAt: '0001-01-01T00:00:00Z' }, {})]);
  cases.push(['unparseable', pair({}, { createdAt: 'yesterday' })]);
  cases.push(['equal createdAt, two suites', pair({}, { createdAt: T('01:00:00') })]);
  cases.push(['same suite, later createdAt', pair({}, { suite: 1 })]);
  for (const [label, items] of cases) {
    assert.deepEqual(latestChecks(items), items, label);
    assert.equal(rollupChecks(items).state, 'failing', label);
  }
});

test('latestChecks: the result does not depend on input order', () => {
  const sup = act('Linked issue', 'FAILURE', { suite: 1, createdAt: T('01:00:00') });
  const rep = act('Linked issue', 'SUCCESS', { suite: 2, createdAt: T('02:00:00') });
  const other = act('build', 'FAILURE', { suite: 3, createdAt: T('01:00:00'), event: 'push' });
  const pend = act('build', null, { suite: 4, createdAt: T('03:00:00'), event: 'push', status: 'QUEUED' });
  const all = [sup, rep, other, pend];
  const perms = (xs) => (xs.length <= 1 ? [xs] : xs.flatMap((x, i) => perms([...xs.slice(0, i), ...xs.slice(i + 1)]).map((p) => [x, ...p])));
  const want = new Set([rep, pend]);
  for (const p of perms(all)) {
    const out = latestChecks(p);
    assert.deepEqual(new Set(out), want);
    assert.deepEqual(out, p.filter((c) => want.has(c)));
  }
});

test('latestChecks: items with no provenance behave as before (REST-forge shapes)', () => {
  const items = [{ __typename: 'CheckRun', name: 'ci', status: 'COMPLETED', conclusion: 'FAILURE' },
    { __typename: 'CheckRun', name: 'ci', status: 'COMPLETED', conclusion: 'SUCCESS' }];
  assert.deepEqual(latestChecks(items), items);
  assert.equal(rollupChecks(items).state, 'failing');
});

test('baseChecks: a superseded base failure is not failing; push and pull_request twins on the base still are', () => {
  const base = (nodes) => baseChecks({ target: { statusCheckRollup: { contexts: { nodes } } } });
  const old = act('Linked issue', 'FAILURE', { suite: 1, createdAt: T('01:00:00') });
  const neu = act('Linked issue', 'SUCCESS', { suite: 2, createdAt: T('02:00:00') });
  assert.deepEqual([base([old, neu]).failing, base([old, neu]).passing], [[], ['Linked issue']]);
  const push = act('build', 'FAILURE', { suite: 3, createdAt: T('01:00:00'), event: 'push' });
  const pr = act('build', 'SUCCESS', { suite: 4, createdAt: T('02:00:00'), event: 'pull_request' });
  assert.deepEqual(base([push, pr]).failing, ['build']);
});

test('checkProvenance: reads the flattened or nested shape, null on anything partial or odd', async () => {
  const { checkProvenance } = await import('../src/core/git-info.mjs');
  const want = { workflowId: '430088458', event: 'pull_request_target', suiteId: '9', createdAtMs: Date.parse(T('01:00:00')) };
  assert.deepEqual(checkProvenance(act('x', 'SUCCESS', { suite: 9, createdAt: T('01:00:00') })), want);
  assert.deepEqual(checkProvenance(act('x', 'SUCCESS', { suite: 9, createdAt: T('01:00:00'), nested: false })), want);
  assert.deepEqual(checkProvenance({ ...act('x', 'SUCCESS', { suite: 9, createdAt: T('01:00:00'), nested: false }), __typename: undefined, type: 'check' }), want);
  for (const odd of [null, undefined, 'x', [], 3, { __typename: 'StatusContext', context: 'x' },
    { ...act('x', 'SUCCESS', { suite: 9, createdAt: T('01:00:00'), nested: false }), __typename: undefined, type: 'status' }]) {
    assert.equal(checkProvenance(odd), null);
  }
});

// The gh pr view paths (D5, D6): the #2032 pair as gh prints it, and the provenance read that annotates it.
const JOB = (run, job) => `https://github.com/acme/app/actions/runs/${run}/job/${job}`;
const ghRun = (name, conclusion, extra = {}) => ({ __typename: 'CheckRun', name, workflowName: 'PR context', status: 'COMPLETED', conclusion,
  startedAt: '2026-12-21T08:40:39Z', completedAt: '2026-12-21T08:41:00Z', ...extra });
const PAIR = [
  ghRun('Linked issue', 'FAILURE', { detailsUrl: JOB(50762227640, 156644188714) }),
  ...Array.from({ length: 19 }, (_, i) => ghRun(`ok${i}`, 'SUCCESS', { workflowName: 'CI', detailsUrl: JOB(1, 100 + i) })),
  ghRun('Linked issue', 'SUCCESS', { startedAt: '2026-12-21T22:34:50Z', detailsUrl: JOB(50915777779, 157171711206) }),
];
const provNode = (id, suite, createdAt) => ({ __typename: 'CheckRun', databaseId: id,
  checkSuite: { databaseId: suite, workflowRun: { event: 'pull_request_target', createdAt, workflow: { databaseId: 430088458, name: 'PR context' } } } });
const PROV_NODES = [provNode(156644188714, 137155543995, '2026-12-21T08:40:22Z'), provNode(157171711206, 137564526584, '2026-12-21T22:34:43Z'), {}];
const provAnswer = (nodes = PROV_NODES, pageInfo = { hasNextPage: false, endCursor: null }) => ok(JSON.stringify({ data: { repository: { pullRequest: {
  commits: { nodes: [{ commit: { statusCheckRollup: { contexts: { nodes, pageInfo } } } }] } } } } }));
const queryOf = (args) => String(args[3] || '').replace(/^query=/, '');
/** A gh stub: `pr view` answers `view` (a function of the fields), the base read answers no failing checks, the provenance read `prov()`. */
const ghStub = ({ view, prov = () => provAnswer() }) => {
  const calls = [];
  gitInfo.setRunner(async (cmd, args) => {
    calls.push([cmd, ...args]);
    if (cmd === 'gh' && args[0] === '--version') return ok('gh 2.96');
    if (cmd === 'gh' && args[0] === 'api') {
      const q = queryOf(args);
      if (q.startsWith('query PrCheckProvenance(')) return prov(args);
      if (q.startsWith('query PrBaseChecks(')) return ok(JSON.stringify({ data: { repository: { pullRequest: { baseRefName: 'dev', baseRef: { target: { statusCheckRollup: { contexts: { nodes: [] } } } } } } } }));
      return { ok: false, code: 1, stdout: '', stderr: 'unexpected query' };
    }
    if (cmd === 'gh' && args[0] === 'pr' && args[1] === 'view') return view(args[4]);
    if (cmd === 'gh' && args[0] === 'pr' && args[1] === 'list') return ok('[]');
    return ok('');
  });
  return { calls, apis: () => calls.filter((c) => c[1] === 'api').map((c) => queryOf(c.slice(1)).split('(')[0]),
    views: () => calls.filter((c) => c[1] === 'pr' && c[2] === 'view').length };
};
const PR2032 = 'https://github.com/acme/app/pull/2032';
const viewOf = (rollup) => () => ok(JSON.stringify({ number: 2032, state: 'OPEN', url: PR2032, isDraft: false, mergeable: 'MERGEABLE',
  mergeStateStatus: 'CLEAN', reviewDecision: null, statusCheckRollup: rollup }));

test('ghPrChecks: one gh pr view and the base read; no provenance read without a candidate', async () => {
  // Same name, both passing (a push + pull_request pair): one class, no candidate.
  const twins = [ghRun('build', 'SUCCESS', { detailsUrl: JOB(1, 1) }), ghRun('build', 'SUCCESS', { detailsUrl: JOB(2, 2) }), ghRun('lint', 'FAILURE', { detailsUrl: JOB(3, 3) })];
  const s = ghStub({ view: viewOf(twins) });
  const r = await ghPrChecks({ projectDir: '/p', prUrl: PR2032 });
  assert.equal(r.checks.state, 'failing');
  assert.deepEqual(s.apis(), ['query PrBaseChecks']);
  assert.equal(s.views(), 1);
});

test('ghPrChecks: the #2032 pair, provenance read once, the line says all 20 checks passed', async () => {
  const s = ghStub({ view: viewOf(PAIR) });
  const r = await ghPrChecks({ projectDir: '/p', prUrl: PR2032 });
  assert.deepEqual(r.checks, { state: 'passing', total: 20, failed: 0, pending: 0, skipped: 0, inherited: 0 });
  assert.deepEqual(r.status, { tone: 'ok', label: 'Ready to merge', detail: 'All 20 checks passed' });
  assert.deepEqual(s.apis().sort(), ['query PrBaseChecks', 'query PrCheckProvenance']);
  const prov = s.calls.find((c) => c[1] === 'api' && queryOf(c.slice(1)).startsWith('query PrCheckProvenance('));
  const q = queryOf(prov.slice(1));
  assert.ok(q.includes('... on CheckRun{databaseId checkSuite{databaseId workflowRun{event createdAt workflow{databaseId name}}}}'));
  assert.doesNotMatch(q, /workflowRun\{databaseId/);
  assert.equal((q.match(/{/g) || []).length, (q.match(/}/g) || []).length, 'balanced braces');
  assert.ok(prov.includes('owner=acme') && prov.includes('repo=app') && prov.includes('number=2032'));
});

test('ghPrChecks: a failed, rate-limited or malformed provenance read keeps today\'s failing verdict', async () => {
  const kinds = [
    ['failed', () => ({ ok: false, code: 1, stdout: '', stderr: 'boom' })],
    ['rate limit', () => ({ ok: false, code: 1, stdout: '', stderr: 'API rate limit exceeded for user' })],
    ['auth', () => ({ ok: false, code: 1, stdout: '', stderr: 'HTTP 401: Bad credentials' })],
    ['bad JSON', () => ok('not json')],
    ['GraphQL errors', () => ok(JSON.stringify({ errors: [{ message: 'nope' }] }))],
    ['malformed', () => ok(JSON.stringify({ data: { repository: { pullRequest: null } } }))],
    ['ids do not match (the head moved)', () => provAnswer([provNode(1, 137155543995, '2026-12-21T08:40:22Z'), provNode(2, 137564526584, '2026-12-21T22:34:43Z')])],
  ];
  for (const [label, prov] of kinds) {
    gitInfo.reset();
    const s = ghStub({ view: viewOf(PAIR), prov });
    const r = await ghPrChecks({ projectDir: '/p', prUrl: PR2032 });
    assert.deepEqual(r && [r.checks.state, r.checks.failed, r.checks.total], ['failing', 1, 21], label);
    assert.ok(s.apis().includes('query PrCheckProvenance'), label);
  }
});

test('ghPrChecks: provenance pages on its cursor; a failed later page keeps what was read (conservative)', async () => {
  const cursors = [];
  const paged = (failSecond) => (args) => {
    const c = args.find((x) => x.startsWith('cursor='));
    cursors.push(c || null);
    if (!c) return provAnswer([PROV_NODES[0]], { hasNextPage: true, endCursor: 'p2' });
    return failSecond ? { ok: false, code: 1, stdout: '', stderr: 'boom' } : provAnswer([PROV_NODES[1]]);
  };
  ghStub({ view: viewOf(PAIR), prov: paged(false) });
  assert.equal((await ghPrChecks({ projectDir: '/p', prUrl: PR2032 })).checks.state, 'passing', 'the newer run is on page 2');
  assert.deepEqual(cursors, [null, 'cursor=p2']);
  gitInfo.reset(); cursors.length = 0;
  ghStub({ view: viewOf(PAIR), prov: paged(true) });
  assert.deepEqual((await ghPrChecks({ projectDir: '/p', prUrl: PR2032 })).checks.failed, 1, 'only the older run is annotated: no proof');
  assert.deepEqual(cursors, [null, 'cursor=p2']);
});

test('ghPrChecks: provenance read once per job; a later failed read keeps the earlier answer; a new job is read', async () => {
  let fail = false;
  let rollup = PAIR;
  const s = ghStub({ view: () => viewOf(rollup)(), prov: () => (fail ? { ok: false, code: 1, stdout: '', stderr: 'boom' } : provAnswer()) });
  const provReads = () => s.apis().filter((q) => q === 'query PrCheckProvenance').length;
  assert.equal((await ghPrChecks({ projectDir: '/p', prUrl: PR2032 })).checks.state, 'passing');
  assert.equal((await ghPrChecks({ projectDir: '/p', prUrl: PR2032 })).checks.state, 'passing', 'second scan');
  assert.equal(provReads(), 1, 'the pair is read once');
  fail = true;
  assert.equal((await ghPrChecks({ projectDir: '/p', prUrl: PR2032 })).checks.state, 'passing', 'a failing read is never needed for known jobs');
  assert.equal(provReads(), 1);
  // A third execution (a new job id) needs a read; when it fails, the cached pair still settles the older failure.
  rollup = [...PAIR, ghRun('Linked issue', 'FAILURE', { startedAt: '2026-12-22T09:00:00Z', detailsUrl: JOB(51000000000, 158000000000) })];
  const r = await ghPrChecks({ projectDir: '/p', prUrl: PR2032 });
  assert.equal(provReads(), 2, 'the new job was asked for');
  assert.deepEqual([r.checks.state, r.checks.failed, r.checks.total], ['failing', 1, 21], 'the unproven new failure counts; the old one stays dropped');
});

test('findPrForBranch withVerdict, recorded URL: the #2032 pair reads passing; one view plus one provenance read', async () => {
  const s = ghStub({ view: viewOf(PAIR) });
  const pr = await findPrForBranch({ projectDir: '/p', head: 'feat/x', prUrl: PR2032, withVerdict: true });
  assert.deepEqual(pr.verdict.checks, { state: 'passing', total: 20, failed: 0, pending: 0 });
  assert.equal(s.views(), 1);
  assert.deepEqual(s.apis(), ['query PrCheckProvenance']);
  // A failed provenance read: today's verdict.
  gitInfo.reset();
  ghStub({ view: viewOf(PAIR), prov: () => ({ ok: false, code: 1, stdout: '', stderr: 'boom' }) });
  assert.equal((await findPrForBranch({ projectDir: '/p', head: 'feat/x', prUrl: PR2032, withVerdict: true })).verdict.checks.state, 'failing');
});

test('findPrForBranch withVerdict, branch-list path (ghPrVerdict): the #2032 pair reads passing', async () => {
  const calls = [];
  gitInfo.setRunner(async (cmd, args) => {
    calls.push([cmd, ...args]);
    if (cmd === 'gh' && args[0] === 'pr' && args[1] === 'list') return ok(JSON.stringify([{ number: 2032, state: 'OPEN', url: PR2032 }]));
    if (cmd === 'gh' && args[0] === 'pr' && args[1] === 'view') return viewOf(PAIR)();
    if (cmd === 'gh' && args[0] === 'api' && queryOf(args).startsWith('query PrCheckProvenance(')) return provAnswer();
    return ok('');
  });
  const pr = await findPrForBranch({ projectDir: '/p', head: 'feat/x', withVerdict: true });
  assert.deepEqual(pr.verdict.checks, { state: 'passing', total: 20, failed: 0, pending: 0 });
  assert.equal(calls.filter((c) => c[1] === 'api').length, 1);
});

test('needsCheckProvenance / withCheckProvenance', async () => {
  const { needsCheckProvenance, withCheckProvenance } = await import('../src/core/git-info.mjs');
  assert.equal(needsCheckProvenance(PAIR), true);
  assert.equal(needsCheckProvenance(PAIR.slice(1)), false, 'no pair');
  const pair = (a, b, extra = {}) => [ghRun('x', a, { detailsUrl: JOB(1, 11), ...extra }), ghRun('x', b, { detailsUrl: JOB(2, 22), ...extra })];
  assert.equal(needsCheckProvenance(pair('FAILURE', 'SUCCESS')), true);
  assert.equal(needsCheckProvenance(pair('FAILURE', 'TIMED_OUT')), false, 'both failed: one class');
  assert.equal(needsCheckProvenance(pair('SUCCESS', 'NEUTRAL')), false, 'both passed');
  assert.equal(needsCheckProvenance(pair('FAILURE', 'SKIPPED')), true);
  assert.equal(needsCheckProvenance([ghRun('x', 'FAILURE', { detailsUrl: JOB(1, 11) }), ghRun('x', null, { status: 'QUEUED', detailsUrl: JOB(2, 22) })]), true);
  assert.equal(needsCheckProvenance(pair('FAILURE', 'SUCCESS', { workflowName: '' })), false, 'no workflow name');
  assert.equal(needsCheckProvenance([ghRun('x', 'FAILURE', { detailsUrl: JOB(1, 11) }), ghRun('x', 'SUCCESS', { detailsUrl: 'https://ci.example/x/22' })]), false, 'not an Actions job');
  assert.equal(needsCheckProvenance([ghRun('x', 'FAILURE', { detailsUrl: `${JOB(1, 11)}?pr=7` }), ghRun('x', 'SUCCESS', { detailsUrl: `${JOB(2, 22)}#step:1` })]), true, 'a trailing ?pr= or #');
  assert.equal(needsCheckProvenance([ghRun('x', 'FAILURE', { detailsUrl: `${JOB(1, 11)}0x` }), ghRun('x', 'SUCCESS', { detailsUrl: JOB(2, 22) })]), false, 'a job id must end the segment');
  assert.equal(needsCheckProvenance([{ __typename: 'StatusContext', context: 'x', state: 'FAILURE', workflowName: 'W', name: 'x', detailsUrl: JOB(1, 11) }, ghRun('x', 'SUCCESS', { workflowName: 'W', detailsUrl: JOB(2, 22) })]), false, 'a StatusContext is no candidate');
  for (const odd of [null, undefined, 'x', [null, 3, 'y']]) assert.equal(needsCheckProvenance(odd), false);

  const items = [ghRun('x', 'FAILURE', { detailsUrl: `${JOB(1, 11)}?pr=7` }), ghRun('y', 'SUCCESS', { detailsUrl: JOB(2, 22), workflowName: undefined }),
    ghRun('z', 'SUCCESS', { detailsUrl: JOB(3, 33) }), { __typename: 'StatusContext', context: 'legacy', state: 'SUCCESS' }];
  const node = (id, wf, name) => ({ databaseId: id, checkSuite: { databaseId: 900 + id, workflowRun: { event: 'pull_request', createdAt: '2026-12-21T01:00:00Z', workflow: { databaseId: wf, name } } } });
  const out = withCheckProvenance(items, new Map([['11', node(11, 5, 'Other name')], ['22', node(22, 6, 'Named by the node')]]));
  assert.notEqual(out, items);
  assert.deepEqual([out[0].suiteId, out[0].workflowId, out[0].runEvent, out[0].runCreatedAt, out[0].workflowName], [911, 5, 'pull_request', '2026-12-21T01:00:00Z', 'PR context']);
  assert.equal(out[1].workflowName, 'Named by the node', 'a missing workflow name is taken from the node');
  assert.notEqual(out[0], items[0]);
  assert.equal(items[0].suiteId, undefined, 'the input is not changed');
  assert.equal(out[2], items[2]);
  assert.equal(out[3], items[3]);
  assert.deepEqual(withCheckProvenance(items, null), items);
});
