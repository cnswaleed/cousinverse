/**
 * Keeps Firestore in step with the server's working database.
 *
 * Exactly one server instance runs, so it holds a family's recent data in memory and answers from
 * there. Triggers note every changed row, cascades included, and flush() writes those rows to
 * Firestore. The API answers a change only after flush() has finished.
 */
const TABLES = {
  settings: { key: 'key' },
  users: { key: 'id' },
  sessions: { key: 'token_hash' },
  devices: { key: 'device_id' },
  talks: { key: 'id', newest: 40 },
  talk_heard: { key: "talk_id || '_' || user_id" },
  messages: { key: 'id', newest: 500 },
  events: { key: 'id' },
  photos: { key: 'id', newest: 300 },
};
const NUMBERED = ['users', 'talks', 'messages', 'events', 'photos'];

const keyOf = (table, row) => String(table === 'talk_heard' ? `${row.talk_id}_${row.user_id}` : row[TABLES[table].key]);

/** Fills the empty working database from Firestore. */
async function loadAll(raw, remote) {
  const _read = (table) => remote.load(table, { newest: TABLES[table].newest });
  const _names = Object.keys(TABLES).filter((table) => table !== 'talk_heard');
  const _tables = Object.fromEntries(await Promise.all(_names.map(async (table) => [table, await _read(table)])));
  const _firstTalk = Math.min(...(_tables.talks ?? []).map((row) => row.id));
  _tables.talk_heard = Number.isFinite(_firstTalk) ? await remote.load('talk_heard', { from: ['talk_id', _firstTalk] }) : [];

  raw.exec('PRAGMA foreign_keys = OFF; BEGIN;');
  for (const _table of Object.keys(TABLES)) {
    const _columns = raw.prepare(`PRAGMA table_info(${_table})`).all().map((column) => column.name);
    const _insert = raw.prepare(`INSERT INTO ${_table} (${_columns.join()}) VALUES (${_columns.map(() => '?').join()})`);
    for (const _row of _tables[_table]) _insert.run(..._columns.map((column) => _row[column] ?? null));
  }
  raw.exec('COMMIT; PRAGMA foreign_keys = ON;');
}

export async function attachMirror(raw, remote, log = console) {
  await loadAll(raw, remote);
  raw.exec('CREATE TEMP TABLE _changes (tbl TEXT, id TEXT, PRIMARY KEY (tbl, id))');
  for (const [_table, { key: _key }] of Object.entries(TABLES)) {
    const _expression = (alias) => _key.replace(/\b(key|id|token_hash|device_id|talk_id|user_id)\b/g, `${alias}.$1`);
    for (const [_event, _alias] of [['INSERT', 'NEW'], ['UPDATE', 'NEW'], ['DELETE', 'OLD']]) {
      raw.exec(`CREATE TEMP TRIGGER _m_${_table}_${_event} AFTER ${_event} ON main.${_table}
        BEGIN INSERT OR IGNORE INTO _changes VALUES ('${_table}', CAST(${_expression(_alias)} AS TEXT)); END`);
    }
  }
  // Numbers grow with the clock, so a number is never used twice, even after a delete and a restart.
  const _now = Math.floor(Date.now() / 1000);
  for (const _table of NUMBERED) {
    const _top = Math.max(_now, raw.prepare(`SELECT MAX(id) AS top FROM ${_table}`).get().top ?? 0);
    raw.prepare('DELETE FROM sqlite_sequence WHERE name = ?').run(_table);
    raw.prepare('INSERT INTO sqlite_sequence (name, seq) VALUES (?, ?)').run(_table, _top);
  }

  let _running = Promise.resolve();
  let _timer = null;

  async function writeOut() {
    const _changes = raw.prepare('SELECT tbl, id FROM _changes').all();
    if (!_changes.length) return;
    const _writes = _changes.map(({ tbl, id }) => {
      const _row = raw.prepare(`SELECT * FROM ${tbl} WHERE CAST(${TABLES[tbl].key} AS TEXT) = ?`).get(id);
      return { table: tbl, id, row: _row ? { ..._row } : null };
    });
    raw.exec('DELETE FROM _changes');
    try {
      await remote.commit(_writes);
    } catch (error) {
      // Keep them for the next try, without losing newer changes to the same rows.
      const _again = raw.prepare('INSERT OR IGNORE INTO _changes VALUES (?, ?)');
      for (const { tbl, id } of _changes) _again.run(tbl, id);
      _later(5000);
      throw error;
    }
  }
  function flush() {
    const _mine = _running.then(writeOut);
    _running = _mine.catch((error) => log.error(`[firestore] ${error.message}`));
    return _mine;
  }
  function _later(ms) {
    clearTimeout(_timer);
    _timer = setTimeout(() => flush().catch(() => {}), ms);
  }
  return {
    flush,
    changed: () => _later(20),
    /** Also removes a person's older rows that were not loaded. Returns the ids per table. */
    async purgeUser(userId) {
      const _result = {};
      for (const _table of ['talks', 'messages', 'photos', 'events', 'talk_heard']) {
        _result[_table] = await remote.removeWhere(_table, 'user_id', userId);
      }
      return _result;
    },
    stop: () => clearTimeout(_timer),
    keyOf,
  };
}
