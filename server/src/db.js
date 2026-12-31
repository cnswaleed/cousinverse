import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { randomInt } from 'node:crypto';
import { attachMirror } from './mirror.js';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  phone TEXT NOT NULL UNIQUE,
  password TEXT NOT NULL,
  is_admin INTEGER NOT NULL DEFAULT 0,
  color INTEGER NOT NULL DEFAULT 0,
  birthday TEXT,
  walkie_on INTEGER NOT NULL DEFAULT 1,
  quiet_from INTEGER,
  quiet_to INTEGER,
  tz_offset INTEGER NOT NULL DEFAULT 300,
  last_seen INTEGER,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS devices (
  device_id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL REFERENCES sessions(token_hash) ON DELETE CASCADE,
  platform TEXT NOT NULL,
  push_token TEXT,
  ptt_token TEXT,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS talks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  started_at INTEGER NOT NULL,
  ms INTEGER
);
CREATE TABLE IF NOT EXISTS talk_heard (
  talk_id INTEGER NOT NULL REFERENCES talks(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  at INTEGER NOT NULL,
  PRIMARY KEY (talk_id, user_id)
);
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body TEXT NOT NULL,
  at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  date TEXT NOT NULL,
  time TEXT,
  place TEXT
);
CREATE TABLE IF NOT EXISTS photos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  caption TEXT,
  type TEXT NOT NULL,
  at INTEGER NOT NULL
);
`;

const CODE_LETTERS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

export function makeInviteCode() {
  return Array.from({ length: 8 }, () => CODE_LETTERS[randomInt(CODE_LETTERS.length)]).join('');
}

/** With `remote` (Firestore) the database lives in memory and is mirrored there; without it, in a file. */
export async function openDb({ dataDir, remote }) {
  if (!remote) fs.mkdirSync(path.join(dataDir, 'downloads'), { recursive: true });
  const _db = new DatabaseSync(remote ? ':memory:' : path.join(dataDir, 'cousinverse.db'));
  _db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 3000;');
  _db.exec(SCHEMA);
  const _mirror = remote && (await attachMirror(_db, remote));

  const _cache = new Map();
  const _prepare = (sql) => {
    if (!_cache.has(sql)) _cache.set(sql, _db.prepare(sql));
    return _cache.get(sql);
  };
  const _store = {
    raw: _db,
    get: (sql, ...args) => _prepare(sql).get(...args),
    all: (sql, ...args) => _prepare(sql).all(...args),
    run: (sql, ...args) => {
      const _result = _prepare(sql).run(...args);
      _mirror?.changed();
      return _result;
    },
    /** Resolves once every change so far is stored for good. */
    flush: async () => _mirror?.flush(),
    purgeUser: async (id) => (await _mirror?.purgeUser(id)) ?? {},
    getSetting: (key) => _prepare('SELECT value FROM settings WHERE key = ?').get(key)?.value ?? null,
    setSetting: (key, value) =>
      _store.run('INSERT INTO settings VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, value),
    close: async () => {
      _mirror?.stop();
      await _mirror?.flush();
      _db.close();
    },
  };
  if (!_store.getSetting('invite_code')) _store.setSetting('invite_code', makeInviteCode());
  // A talk with no length was cut off by a server restart.
  _store.run('DELETE FROM talks WHERE ms IS NULL');
  await _store.flush();
  return _store;
}
