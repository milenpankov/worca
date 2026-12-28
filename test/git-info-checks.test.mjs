import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { _testing as gitInfo, rollupChecks, ghPrChecks } from '../src/core/git-info.mjs';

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
  rollup = [...PAIR, ghRun('Linked issue', 'FAILURE', { startedAt: '2026-12-22T09:00:00Z', detailsUrl: JOB(51000000000, 158000000000) })];
  const r = await ghPrChecks({ projectDir: '/p', prUrl: PR2032 });
  assert.equal(provReads(), 2, 'the new job was asked for');
  assert.deepEqual([r.checks.state, r.checks.failed, r.checks.total], ['failing', 1, 21], 'the unproven new failure counts; the old one stays dropped');
});
