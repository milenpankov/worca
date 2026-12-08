// test/db-migrate-v114.test.mjs — Chat reply style (#1230): ask_threads.verbosity, the chat's own override.
// A comment-only rung: the column comes from INCREMENTAL_COLUMNS, added by the hoisted repairSchemaGaps. First written as v97,
// then v102, then v113 (dev took 97–113; test/db-migrate-v113.test.mjs is dev's started_by_source rung).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { migrate, SCHEMA_VERSION } from '../src/core/db.mjs';

const cols = (db, t) => db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
const version = (db) => db.prepare('PRAGMA user_version').get().user_version;
const thread = (db) => db.prepare("INSERT INTO ask_threads (id, created_at, updated_at) VALUES ('ask_00000001', 'x', 'x')").run();
const fresh = () => { const db = new DatabaseSync(':memory:'); migrate(db); return db; };

test('a v113 DB gains ask_threads.verbosity (null for old rows), stamped current', () => {
  const db = fresh(); assert.ok(SCHEMA_VERSION >= 114);
  db.exec('ALTER TABLE ask_threads DROP COLUMN verbosity'); db.exec('PRAGMA user_version = 113');
  assert.equal(cols(db, 'ask_threads').includes('verbosity'), false);
  thread(db);
  migrate(db);
  assert.equal(version(db), SCHEMA_VERSION);
  assert.ok(cols(db, 'ask_threads').includes('verbosity'));
  assert.equal(db.prepare("SELECT verbosity FROM ask_threads WHERE id = 'ask_00000001'").get().verbosity, null);
});
test('a DB this branch stamped 102 (verbosity, none of dev\'s 102 and later) keeps the picks and gets dev\'s schema', () => {
  const db = fresh();
  thread(db);
  db.exec("UPDATE ask_threads SET verbosity = 'terse'");
  // Dev's v102 rung is the one such a DB skips; v110's column stands for the later ones.
  db.exec('DROP TABLE workflow_revisions; ALTER TABLE workflows DROP COLUMN live_version_no; '
    + 'ALTER TABLE ask_threads DROP COLUMN active_design_id; PRAGMA user_version = 102');
  migrate(db);
  assert.equal(version(db), SCHEMA_VERSION);
  assert.ok(cols(db, 'workflow_revisions').length, 'workflow_revisions (v102)');
  assert.ok(cols(db, 'workflows').includes('live_version_no'), 'workflows.live_version_no (v102)');
  assert.ok(cols(db, 'ask_threads').includes('active_design_id'), 'ask_threads.active_design_id (v110)');
  assert.equal(db.prepare("SELECT verbosity FROM ask_threads WHERE id = 'ask_00000001'").get().verbosity, 'terse');
});
test('a DB this branch stamped 113 (verbosity, no started_by_source) keeps the picks and gets dev\'s column', () => {
  const db = fresh();
  thread(db);
  db.exec("UPDATE ask_threads SET verbosity = 'terse'");
  db.exec('ALTER TABLE pipelines DROP COLUMN started_by_source; PRAGMA user_version = 113');
  migrate(db);
  assert.equal(version(db), SCHEMA_VERSION);
  assert.ok(cols(db, 'pipelines').includes('started_by_source'), 'pipelines.started_by_source (v113)');
  assert.equal(db.prepare("SELECT verbosity FROM ask_threads WHERE id = 'ask_00000001'").get().verbosity, 'terse');
});
test('stamped current without it: healed on open, the stamp untouched', () => {
  const db = fresh();
  db.exec('ALTER TABLE ask_threads DROP COLUMN verbosity');
  migrate(db);
  assert.ok(cols(db, 'ask_threads').includes('verbosity'));
  assert.equal(version(db), SCHEMA_VERSION);
});
