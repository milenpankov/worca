import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { smokeCommand } from '../tools/smoke-env.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const WRAPPER = fileURLToPath(new URL('../tools/smoke-env.mjs', import.meta.url));
const PRELOAD = new URL('../tools/isolated-home-preload.mjs', import.meta.url).href;

test('a smoke always runs mocked in the throwaway home, whatever is exported; each argument stays whole', () => {
  const env = { PATH: '/bin', WORCA_MOCK: '0', WORCA_HOME: '/home/me/.worca-cc' };
  assert.deepEqual(smokeCommand(['src/cli/worca-cc.mjs', '--prompt', 'demo task'], env), {
    file: process.execPath,
    args: ['--import', PRELOAD, '--disable-warning=ExperimentalWarning', 'src/cli/worca-cc.mjs', '--prompt', 'demo task'],
    env: { PATH: '/bin', WORCA_MOCK: '1', WORCA_HOME: '.worca-cc-smoke' },
  });
  assert.equal(env.WORCA_MOCK, '0', "the caller's environment is not changed");
});

test('--no-home is not passed on and leaves WORCA_HOME as inherited, still mocked', () => {
  const bare = smokeCommand(['--no-home', 'tools/smoke-plugin.mjs'], { PATH: '/bin' });
  assert.deepEqual(bare.args, ['--import', PRELOAD, '--disable-warning=ExperimentalWarning', 'tools/smoke-plugin.mjs']);
  assert.deepEqual(bare.env, { PATH: '/bin', WORCA_MOCK: '1' });
  assert.equal(smokeCommand(['--no-home', 'x.mjs'], { WORCA_HOME: '/h' }).env.WORCA_HOME, '/h');
});

test("the wrapper exits with the script's own code and the preload isolated the home", () => {
  const script = join(tmpDir('smoke-env-'), 'exit.mjs');
  writeFileSync(script, 'process.stdout.write(JSON.stringify([process.env.WORCA_MOCK, process.argv[2], process.env.HOME, process.env.WORCA_HOME])); process.exitCode = 3;\n');
  const r = spawnSync(process.execPath, [WRAPPER, script, 'demo task'], { encoding: 'utf8' });
  const [mock, task, home, worcaHome] = JSON.parse(r.stdout);
  assert.equal(r.status, 3);
  assert.deepEqual([mock, task], ['1', 'demo task']);
  assert.ok(isAbsolute(home) && isAbsolute(worcaHome), r.stdout);
  assert.equal(home, worcaHome);
});

test('no package.json script sets a variable with a shell prefix; the four smoke scripts go through the wrapper', () => {
  const { scripts } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  for (const [name, line] of Object.entries(scripts)) {
    for (const command of line.split(/&&|\|\||;/)) assert.doesNotMatch(command.trim(), /^[A-Za-z_]\w*=/, name);
  }
  for (const name of ['smoke', 'smoke:auto', 'smoke:workspace', 'smoke:plugin']) {
    assert.match(scripts[name], /^node tools\/smoke-env\.mjs /, name);
  }
});
