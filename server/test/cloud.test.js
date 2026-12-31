import test from 'node:test';
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import { startServer } from '../src/index.js';
import { FRAME_BYTES } from '../src/adpcm.js';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Stands in for Firestore and Cloud Storage. It outlives the server, as the real ones do. */
function fakeCloud() {
  const _tables = {};
  const _files = new Map();
  const table = (name) => (_tables[name] ??= new Map());
  const _state = { fail: false, tables: _tables, files: _files };
  return {
    state: _state,
    remote: {
      async load(name, { newest, from } = {}) {
        let _rows = [...table(name).values()];
        if (from) _rows = _rows.filter((row) => row[from[0]] >= from[1]);
        if (newest) _rows = _rows.sort((a, b) => b.id - a.id).slice(0, newest);
        return structuredClone(_rows);
      },
      async commit(writes) {
        await sleep(5);
        if (_state.fail) throw new Error('Firestore is away');
        for (const { table: _name, id, row } of writes) row ? table(_name).set(id, structuredClone(row)) : table(_name).delete(id);
      },
      async removeWhere(name, field, value) {
        const _ids = [...table(name)].filter(([, row]) => row[field] === value).map(([id]) => id);
        _ids.forEach((id) => table(name).delete(id));
        return _ids;
      },
    },
    files: {
      save: async (name, data) => void _files.set(name, Buffer.from(data)),
      load: async (name) => _files.get(name) ?? null,
      remove: async (name) => void _files.delete(name),
    },
  };
}

const _push = { status: {}, sent: [], walkie: async () => true, notify: async (...a) => _push.sent.push(a) };
const _config = { cloud: { projectId: 'p' }, port: 0, host: '127.0.0.1', familyName: 'X', publicUrl: 'https://p.web.app', webOrigins: ['https://p.web.app'] };

test('data survives restarts, removals reach the cloud, and numbers are never used twice', async () => {
  const _cloud = fakeCloud();
  const { tables: _t, files: _f } = _cloud.state;
  const _start = async () => {
    const _server = await startServer(_config, { cloud: _cloud, push: _push });
    const _base = `http://127.0.0.1:${_server.port}`;
    const api = async (method, url, token, body, headers = {}) => {
      const _res = await fetch(_base + url, {
        method, headers: { ...(token && { authorization: `Bearer ${token}` }), ...headers },
        body: body && (Buffer.isBuffer(body) ? body : JSON.stringify(body)),
      });
      return { status: _res.status, headers: _res.headers, body: (_res.headers.get('content-type') || '').includes('json') ? await _res.json() : null };
    };
    return { server: _server, base: _base, api };
  };
  const talk = (base, token, frames) => new Promise((resolve) => {
    const _ws = new WebSocket(`${base.replace('http', 'ws')}/ws/walkie`);
    _ws.on('open', () => _ws.send(JSON.stringify({ t: 'hello', token, deviceId: 'x' })));
    _ws.on('message', async (data) => {
      const _m = JSON.parse(data);
      if (_m.t === 'ready') _ws.send('{"t":"floor"}');
      if (_m.t !== 'granted') return;
      for (let _i = 0; _i < frames; _i++) _ws.send(Buffer.alloc(FRAME_BYTES));
      _ws.send('{"t":"end"}');
      await sleep(120);
      _ws.close();
      resolve(_m.talkId);
    });
  });

  let _s = await _start();
  const _code = [..._t.settings.values()].find((row) => row.key === 'invite_code').value;
  const _join = async (name, phone) => (await _s.api('POST', '/api/register', null, { inviteCode: _code, name, phone, password: 'secret1' })).body;
  const _ali = await _join('Ali', '03001111111');
  const _sara = await _join('Sara', '03002222222');
  assert.equal(_t.users.size, 2, 'stored before the answer is sent');
  const _photo = (await _s.api('POST', '/api/photos', _sara.token, Buffer.from([0xff, 0xd8, 0xff, 1]))).body.photo;
  const _first = await talk(_s.base, _sara.token, 20);
  assert.ok(_first > 1.7e9 && _first < 2 ** 32, 'fits the voice packet');
  assert.ok(_f.has(`talks/${_first}.adpcm`) && _f.has(`photos/${_photo.id}`));
  await _s.api('POST', '/api/messages', _sara.token, { body: 'salam' });
  await _s.server.close();

  await sleep(1100);
  _s = await _start();
  assert.equal((await _s.api('GET', '/api/me', _ali.token)).body.me.name, 'Ali', 'still signed in');
  assert.equal((await _s.api('GET', '/api/messages', _ali.token)).body.messages[0].body, 'salam');
  assert.equal((await _s.api('GET', `/api/talks/${_first}/audio.mp3`, _ali.token)).status, 200);
  assert.equal([..._t.settings.values()].find((row) => row.key === 'invite_code').value, _code);
  assert.ok((await talk(_s.base, _ali.token, 20)) > _first);

  // An old row that the server did not load must go too.
  _t.messages.set('5', { id: 5, user_id: _sara.me.id, body: 'old', at: 1 });
  assert.equal((await _s.api('DELETE', `/api/members/${_sara.me.id}`, _ali.token)).status, 200);
  for (const _name of ['users', 'messages', 'photos', 'talks', 'sessions']) {
    assert.ok(![..._t[_name].values()].some((row) => (row.user_id ?? row.id) === _sara.me.id), `${_name} still has her`);
  }
  assert.equal(_f.has(`photos/${_photo.id}`), false);
  assert.equal(_f.has(`talks/${_first}.adpcm`), false);

  // Firestore away: the person is told, and the change is written later.
  _cloud.state.fail = true;
  assert.equal((await _s.api('POST', '/api/messages', _ali.token, { body: 'later' })).status, 500);
  _cloud.state.fail = false;
  await _s.server.close();
  assert.ok([..._t.messages.values()].some((row) => row.body === 'later'));
});

test('only the admin website may call from a browser, and guessing is counted per caller', async () => {
  const _server = await startServer(_config, { cloud: fakeCloud(), push: _push });
  const _url = `http://127.0.0.1:${_server.port}`;
  const ask = (origin) => fetch(`${_url}/api/login`, { method: 'OPTIONS', headers: { origin } });
  assert.equal((await ask('https://p.web.app')).headers.get('access-control-allow-origin'), 'https://p.web.app');
  assert.equal((await ask('https://evil.example')).headers.get('access-control-allow-origin'), null);
  const login = async (ip, phone) =>
    (await fetch(`${_url}/api/login`, { method: 'POST', headers: { 'x-forwarded-for': `9.9.9.9, ${ip}` }, body: JSON.stringify({ phone, password: 'x' }) })).status;
  for (let _i = 0; _i < 8; _i++) assert.equal(await login('1.1.1.1', `0300111111${_i}`), 401);
  assert.equal(await login('1.1.1.1', '03005555555'), 429);
  assert.equal(await login('2.2.2.2', '03005555555'), 401);
  assert.equal((await fetch(`${_url}/tasks/reminders`, { method: 'POST' })).status, 200);
  await _server.close();
});
