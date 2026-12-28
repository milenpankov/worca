import { test, before, after, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { _resetForTests, getDb } from '../src/core/db.mjs';
import { listAllPipelines, listPipelines, runInBase } from '../src/core/runs/run-history.mjs';
import { findPipelineRowById } from '../src/core/runs/run-rows.mjs';
import { _testing } from '../src/core/in-base.mjs';
import { seedPipeline, seedWorkspacePipeline } from './helpers/db-seed.mjs';
import { tmpDir } from './helpers/tmp.mjs';

let home, prevHome;
const repos = [];
before(() => {
  home = tmpDir('worca-cc-chain-home-');
  prevHome = process.env.WORCA_HOME; process.env.WORCA_HOME = home;
  _resetForTests();
});
after(async () => {
  _resetForTests();
  if (prevHome === undefined) delete process.env.WORCA_HOME; else process.env.WORCA_HOME = prevHome;
  for (const d of [home, ...repos]) await rm(d, { recursive: true, force: true });
});
afterEach(() => { _testing.reset(); mock.timers.reset(); });

function repoOf() {
  const dir = tmpDir('worca-cc-chain-');
  repos.push(dir);
  const g = (...a) => {
    const r = spawnSync('git', a, { cwd: dir, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null' } });
    assert.equal(r.status, 0, `git ${a.join(' ')}: ${r.stderr}`);
    return r.stdout.trim();
  };
  g('init', '-q', '-b', 'main'); g('config', 'user.email', 't@example.test'); g('config', 'user.name', 'Test Person');
  g('commit', '-q', '--allow-empty', '-m', 'init');
  const work = async (branch, from) => {
    const baseSha = g('rev-parse', from);
    g('checkout', '-q', '-b', branch, from);
    await writeFile(join(dir, `${branch.replace(/\W/g, '-')}.txt`), `${branch}\n`);
    g('add', '-A'); g('commit', '-qm', `work on ${branch}`);
    return { source: from, feature: branch, baseSha, commit: g('rev-parse', 'HEAD') };
  };
  const mergeInto = (target, branch) => { g('checkout', '-q', target); g('merge', '-q', '--no-ff', '-m', `merge ${branch}`, branch); };
  let day = 0;
  const run = async (branch, extra = {}) => {
    day += 1;
    return (await seedPipeline(dir, { title: 'Run', status: 'done', startedAt: `2026-06-${String(day).padStart(2, '0')}T00:00:00Z`, branch, ...extra })).id;
  };
  const inBase = async (id) => (await listPipelines(dir)).find((r) => r.id === id).inBase ?? null;
  return { dir, g, work, mergeInto, run, inBase };
}

async function roundOn(r, branch) {
  const rec = await r.work(`${branch}-round`, branch);
  r.g('checkout', '-q', branch); r.g('merge', '-q', '--ff-only', rec.feature); r.g('branch', '-D', rec.feature);
  return { ...rec, sameAsSource: true, mergeBack: { merged: true, sha: rec.commit, commits: 1, at: 't' } };
}

test('a run started from another run\'s branch is merged once its work is in the branch the first run started from', async () => {
  const r = repoOf();
  const a = await r.run(await r.work('feat/a', 'main'));
  const b = await r.run(await r.work('feat/b', 'feat/a'));
  assert.deepEqual([await r.inBase(a), await r.inBase(b)], [null, null], 'nothing is merged');
  r.mergeInto('main', 'feat/b');
  assert.deepEqual([await r.inBase(a), await r.inBase(b)], [{ base: 'main' }, { base: 'main' }]);
  const all = await listAllPipelines();
  assert.deepEqual(all.find((x) => x.id === b).inBase, { base: 'main' }, 'the list of every project reads the same');
  assert.deepEqual(await runInBase(findPipelineRowById(b), r.dir), { base: 'main' }, 'one run on its own reads the same');
});

test('a chain of four runs reaches the first one\'s branch; origin/ before a source is the same branch', async () => {
  const r = repoOf();
  await r.run(await r.work('feat/a', 'main'));
  await r.run(await r.work('feat/b', 'feat/a'));
  await r.run({ ...(await r.work('feat/c', 'feat/b')), source: 'origin/feat/b' });
  const d = await r.run(await r.work('feat/d', 'feat/c'));
  r.mergeInto('main', 'feat/d');
  assert.deepEqual(await r.inBase(d), { base: 'main' });
});

test('work that only reached a feature branch of the chain is not merged', async () => {
  const r = repoOf();
  await r.run(await r.work('feat/a', 'main'));
  const b = await r.run(await r.work('feat/b', 'feat/a'));
  r.mergeInto('feat/a', 'feat/b');
  assert.equal(await r.inBase(b), null);
  r.mergeInto('main', 'feat/a');
  assert.deepEqual(await r.inBase(b), { base: 'main' });
});

test('a round merged back into its source is merged once its own commit is in the main line', async () => {
  const r = repoOf();
  await r.run(await r.work('feat/a', 'main'));
  const b = await r.run(await r.work('feat/b', 'feat/a'));
  const c = await r.run(await roundOn(r, 'feat/b'));
  assert.equal(await r.inBase(c), null, 'only in feat/b');
  r.mergeInto('main', 'feat/b');
  assert.deepEqual([await r.inBase(b), await r.inBase(c)], [{ base: 'main' }, { base: 'main' }]);
  r.g('branch', '-D', 'feat/b');
  assert.deepEqual(await r.inBase(c), { base: 'main' }, 'its commit answers when the source branch is gone too');
});

test('a run on the main line itself keeps its merged-back words, with no mark', async () => {
  const r = repoOf();
  assert.equal(await r.inBase(await r.run(await roundOn(r, 'main'))), null);
});

test('a merge back that was refused and landed by hand is checked by the commit the run recorded', async () => {
  const r = repoOf();
  await r.run(await r.work('feat/a', 'main'));
  const rec = await roundOn(r, 'feat/a');
  const refused = { merged: false, kind: 'diverged', reason: 'x', at: 't' };
  const c = await r.run({ ...rec, mergeBack: refused });
  const agentOnly = await r.run({ ...rec, commit: undefined, tipSha: rec.commit, mergeBack: refused });
  const unknown = await r.run({ ...rec, commit: undefined, mergeBack: refused });
  r.mergeInto('main', 'feat/a');
  assert.deepEqual([await r.inBase(c), await r.inBase(agentOnly), await r.inBase(unknown)], [{ base: 'main' }, { base: 'main' }, null]);
});

test('a refused round merged straight into the main line is merged, though its source never got it', async () => {
  const r = repoOf();
  await r.run(await r.work('feat/a', 'main'));
  const rec = await r.work('feat/a-round', 'feat/a');
  const c = await r.run({ ...rec, tipSha: rec.commit, sameAsSource: true, mergeBack: { merged: false, kind: 'diverged', reason: 'x', at: 't' } });
  assert.equal(await r.inBase(c), null, 'only on its own branch');
  r.mergeInto('main', 'feat/a-round');
  assert.deepEqual(await r.inBase(c), { base: 'main' });
});

test('a run whose work was thrown away is not merged when its branch name is used again and merged', async () => {
  for (const from of ['main', 'feat/a']) {
    const r = repoOf();
    await r.run(await r.work('feat/a', 'main'));
    const lost = await r.work('feat/b', from);
    const byWorca = await r.run(lost);
    const byAgent = await r.run({ ...lost, commit: undefined, tipSha: lost.commit });
    const noWork = await r.run({ ...lost, commit: undefined });
    r.g('checkout', '-q', 'main'); r.g('branch', '-D', 'feat/b');
    await writeFile(join(r.dir, 'other.txt'), 'other\n'); r.g('add', '-A'); r.g('commit', '-qm', 'main goes on');
    r.g('checkout', '-q', '-b', 'feat/b', from); await writeFile(join(r.dir, 'again.txt'), 'again\n'); r.g('add', '-A'); r.g('commit', '-qm', 'again');
    const again = await r.run({ source: from, feature: 'feat/b', baseSha: r.g('rev-parse', from), commit: r.g('rev-parse', 'HEAD') });
    r.mergeInto('main', 'feat/b');
    assert.deepEqual([await r.inBase(byWorca), await r.inBase(byAgent), await r.inBase(noWork)], [null, null, null], from);
    assert.deepEqual(await r.inBase(again), { base: 'main' }, from);
  }
});

test('a run\'s own commit in the main line is not enough while its branch holds more', async () => {
  const r = repoOf();
  const a = await r.run(await r.work('feat/a', 'main'));
  r.mergeInto('main', 'feat/a');
  r.g('checkout', '-q', 'feat/a'); r.g('commit', '-q', '--allow-empty', '-m', 'more');
  assert.equal(await r.inBase(a), null);
});

test('a run that added no commits is never merged, also when later work moved its branch', async () => {
  const r = repoOf();
  await r.run(await r.work('feat/a', 'main'));
  const start = r.g('rev-parse', 'feat/a');
  r.g('branch', 'feat/plan', 'feat/a');
  const plan = await r.run({ source: 'feat/a', feature: 'feat/plan', baseSha: start });
  const dropped = await r.run({ source: 'feat/a', feature: 'feat/gone', baseSha: start, branchDeleted: { reason: 'unchanged', at: 't' } });
  const empty = await r.run({ source: 'feat/a', feature: 'feat/x', baseSha: start, sameAsSource: true, mergeBack: { merged: true, sha: start, commits: 0, at: 't' } });
  const oldEmpty = await r.run({ source: 'feat/a', feature: 'feat/x', baseSha: start, sameAsSource: true, mergeBack: { merged: true, sha: start, at: 't' } });
  r.mergeInto('main', 'feat/a');
  const none = async () => { for (const id of [plan, dropped, empty, oldEmpty]) assert.equal(await r.inBase(id), null); };
  await none();
  const round = await r.run(await roundOn(r, 'feat/plan'));
  r.mergeInto('main', 'feat/plan');
  await none();
  assert.deepEqual(await r.inBase(round), { base: 'main' }, 'the round that did the work is');
});

test('a missing branch, a missing commit or a git that fails gives no mark', async () => {
  const r = repoOf();
  await r.run(await r.work('feat/a', 'main'));
  const rec = await r.work('feat/b', 'feat/a');
  const b = await r.run(rec);
  const lost = await r.run({ ...rec, sameAsSource: true, source: 'feat/a', mergeBack: { merged: true, sha: '1'.repeat(40), commits: 1, at: 't' } });
  r.mergeInto('main', 'feat/b');
  assert.equal(await r.inBase(lost), null);
  _testing.reset();
  _testing.setRunner(async () => ({ ok: false, code: -1, stdout: '' }));
  assert.equal(await r.inBase(b), null);
  _testing.reset();
  r.g('branch', '-D', 'feat/b');
  assert.equal(await r.inBase(b), null, 'the branch is gone');
  r.g('branch', 'feat/b', rec.commit); r.g('checkout', '-q', 'feat/b'); r.g('branch', '-D', 'main');
  assert.equal(await r.inBase(b), null, 'the main line is gone');
});

test('a run with a closed pull request of its own keeps that, whatever git says', async () => {
  const r = repoOf();
  await r.run(await r.work('feat/a', 'main'));
  const b = await r.run(await r.work('feat/b', 'feat/a'));
  r.mergeInto('main', 'feat/b');
  const state = (v) => getDb().prepare('UPDATE pipelines SET pr_url = ?, pr_state = ? WHERE id = ?').run('https://example.test/pull/1', v, b);
  state('CLOSED');
  assert.equal(await r.inBase(b), null);
  state('OPEN');
  assert.deepEqual(await r.inBase(b), { base: 'main' });
});

test('a branch name used twice follows the run that made it last before this one; a circle gives no mark', async () => {
  const r = repoOf();
  r.g('branch', 'release', 'main');
  await r.run({ source: 'release', feature: 'feat/a', baseSha: r.g('rev-parse', 'release') });
  await r.run(await r.work('feat/a', 'main'));
  const b = await r.run(await r.work('feat/b', 'feat/a'));
  await r.run({ source: 'release', feature: 'feat/a', baseSha: r.g('rev-parse', 'release') });
  await r.run({ source: 'main', feature: 'feat/b', reusedExisting: true });
  r.mergeInto('main', 'feat/b');
  assert.deepEqual(await r.inBase(b), { base: 'main' });

  const loop = repoOf();
  const at = { startedAt: '2026-07-01T00:00:00Z' };
  const x = await loop.work('feat/x', 'main');
  await loop.run({ ...x, source: 'feat/y' }, at);
  await loop.run({ ...(await loop.work('feat/y', 'feat/x')) }, at);
  const z = await loop.run(await loop.work('feat/z', 'feat/y'), at);
  loop.mergeInto('main', 'feat/z');
  assert.equal(await loop.inBase(z), null);
});

test('a branch a run only worked on is a main line of its own', async () => {
  const r = repoOf();
  r.g('branch', 'dev', 'main');
  await r.run({ source: 'main', feature: 'dev', reusedExisting: true });
  const b = await r.run(await r.work('feat/b', 'dev'));
  r.mergeInto('dev', 'feat/b');
  assert.deepEqual(await r.inBase(b), { base: 'dev' });
});

test('a branch that a workspace run made in this project is part of the chain', async () => {
  const r = repoOf();
  const made = await r.work('feat/a', 'main');
  const { key } = await seedPipeline(r.dir, { title: 'Key', status: 'done', startedAt: '2026-05-01T00:00:00Z' });
  await seedWorkspacePipeline(r.dir, 'ws_chain', { status: 'done', startedAt: '2026-05-02T00:00:00Z', branches: { [key]: made } },
    [{ projectKey: key, projectName: 'app', projectDir: r.dir }]);
  const b = await r.run(await r.work('feat/b', 'feat/a'));
  r.mergeInto('feat/a', 'feat/b');
  assert.equal(await r.inBase(b), null);
  r.mergeInto('main', 'feat/a');
  assert.deepEqual(await r.inBase(b), { base: 'main' });
});

test('a lite list asks git nothing; a second full one asks for no ancestor again', async () => {
  const r = repoOf();
  await r.run(await r.work('feat/a', 'main'));
  await r.run(await r.work('feat/b', 'feat/a'));
  await r.run(await roundOn(r, 'feat/b'));
  r.mergeInto('main', 'feat/b');
  const calls = [];
  const real = _testing.runner();
  _testing.setRunner((args, cwd) => { calls.push(args[0]); return real(args, cwd); });
  assert.ok((await listAllPipelines({ lite: true })).every((x) => !('inBase' in x)));
  assert.deepEqual(calls, []);
  await listPipelines(r.dir);
  assert.ok(calls.length > 0 && calls.length <= 3 && calls.every((c) => c === 'merge-base'), calls.join());
  const first = calls.length;
  await listPipelines(r.dir);
  assert.equal(calls.length, first);
});
