#!/usr/bin/env node
// Usage: node tools/smoke-env.mjs [--no-home] <script> [args…]
import { spawnSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const PRELOAD = new URL('./isolated-home-preload.mjs', import.meta.url).href;

export function smokeCommand(argv, env) {
  const noHome = argv[0] === '--no-home';
  return {
    file: process.execPath,
    args: ['--import', PRELOAD, '--disable-warning=ExperimentalWarning', ...(noHome ? argv.slice(1) : argv)],
    env: { ...env, WORCA_MOCK: '1', ...(noHome ? {} : { WORCA_HOME: '.worca-cc-smoke' }) },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const { file, args, env } = smokeCommand(process.argv.slice(2), process.env);
  const child = spawnSync(file, args, { env, stdio: 'inherit' });
  if (child.error) console.error(`smoke-env: ${child.error.message}`);
  process.exitCode = child.status ?? 1;
}
