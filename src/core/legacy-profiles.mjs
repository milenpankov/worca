import { WORCA_LEGACY_PROFILE_API } from './plugin-api.mjs';
import { adoptDefaultBucket, createProfile, listProfileIds, pluginSecretRefs, readPluginMarks, writePluginMark } from './plugin-config.mjs';
import { pluginManifest } from './plugin-manifest-read.mjs';
import { negotiatedApi } from './plugin-manifest.mjs';

const MARK = 'legacyProfile';

export const LEGACY_PROFILE_SOURCES = Object.freeze({
  'github-source': Object.freeze({ sourceId: 'github', profile: 'github-com', label: 'github.com' }),
});

export class LegacyProfileGone extends Error {
  constructor(message) {
    super(message);
    this.name = 'LegacyProfileGone';
    this.kind = 'plugin';
  }
}

function applicable(plugin, sourceId) {
  const row = LEGACY_PROFILE_SOURCES[plugin];
  if (!row || (sourceId != null && sourceId !== row.sourceId)) return null;
  const { manifest } = pluginManifest(plugin);
  if (!manifest) return null;
  const source = manifest.taskSources.find((s) => s.id === row.sourceId);
  if (!source || source.multiProfile !== true) return null;
  const api = negotiatedApi(manifest.engines?.worcaApi);
  if (api === null || api < WORCA_LEGACY_PROFILE_API) return null;
  return { row, displayName: source.displayName || plugin };
}

const running = new Map();

export function ensureLegacyProfile(plugin, { log } = {}) {
  const prev = running.get(plugin) || Promise.resolve();
  const next = prev.catch(() => {}).then(() => migrate(plugin, log));
  running.set(plugin, next);
  const clear = () => { if (running.get(plugin) === next) running.delete(plugin); };
  next.then(clear, clear);
  return next;
}

async function migrate(plugin, log) {
  const hit = applicable(plugin);
  if (!hit) return { state: 'not-applicable' };
  const { row } = hit;
  if (readPluginMarks(plugin)[MARK]) return { state: 'done', profile: row.profile };
  if (pluginSecretRefs(plugin).length) await (await import('./settings.mjs')).primeSettingsVaultIfEnabled();
  const marked = () => !!readPluginMarks(plugin)[MARK];
  if (marked()) return { state: 'done', profile: row.profile };
  const adopted = await adoptDefaultBucket(plugin, row.profile, {
    log: (line) => { if (typeof log === 'function') log('warn', line); },
    stillNeeded: () => !marked(),
  });
  if (adopted.stale || marked()) return { state: 'done', profile: row.profile };
  if (!listProfileIds(plugin).includes(row.profile)) createProfile(plugin, row.profile, row.label);
  writePluginMark(plugin, MARK, { sourceId: row.sourceId, profile: row.profile, label: row.label, at: new Date().toISOString() });
  return { state: 'migrated', profile: row.profile };
}

export async function ensureLegacyProfiles({ log } = {}) {
  for (const plugin of Object.keys(LEGACY_PROFILE_SOURCES)) {
    try {
      await ensureLegacyProfile(plugin, { log });
    } catch (err) {
      const line = `legacy profile for ${plugin} not created yet: ${err?.message || err}; will retry`;
      if (typeof log === 'function') log('warn', line);
      else console.warn(`[worca] ${line}`);
    }
  }
}

export function legacyProfileOf(plugin, sourceId) {
  const row = LEGACY_PROFILE_SOURCES[plugin];
  if (!row || (sourceId != null && sourceId !== row.sourceId)) return null;
  const mark = readPluginMarks(plugin)[MARK];
  if (!mark || typeof mark.profile !== 'string') return null;
  return { profile: mark.profile, label: row.label, exists: listProfileIds(plugin).includes(mark.profile) };
}

export async function profileForSaved({ plugin, sourceId, profile } = {}) {
  if (profile) return profile;
  const hit = applicable(plugin, sourceId);
  if (!hit) return undefined;
  await ensureLegacyProfile(plugin);
  const found = legacyProfileOf(plugin, sourceId);
  if (!found) return undefined;
  if (found.exists) return found.profile;
  throw new LegacyProfileGone(
    `This was saved for the ${found.label} connection of ${hit.displayName}, which has been deleted. `
    + `Add a connection with the id ${found.profile} on the Marketplace page (Installed › ${plugin} › Profiles) `
    + 'or start it again with another connection.');
}
