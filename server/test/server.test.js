import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';
import { startServer } from '../src/index.js';
import { decodeFrames, encodeFrame, FRAME_BYTES, FRAME_SAMPLES } from '../src/adpcm.js';
import { wantsLiveVoice } from '../src/walkie.js';
import { remindersFor } from '../src/reminders.js';
import { normalizePhone } from '../src/auth.js';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const _pushes = [];
const _fakePush = {
  status: { android: true, iphone: true },
  walkie: (device, talk) => _pushes.push({ kind: 'walkie', device: device.device_id, talkId: talk.id }),
  notify: (device, title, body, tab) => _pushes.push({ kind: 'notify', device: device.device_id, title, body, tab }),
};
const _dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cv-'));
const _server = await startServer({ dataDir: _dataDir, port: 0, host: '127.0.0.1', familyName: 'Test', publicUrl: 'https://x.test' }, { push: _fakePush });
const _base = `http://127.0.0.1:${_server.port}`;
test.after(() => _server.close());

async function api(method, url, token, body) {
  const _raw = Buffer.isBuffer(body);
  const _res = await fetch(_base + url, {
    method,
    headers: { ...(token && { authorization: `Bearer ${token}` }) },
    body: body === undefined ? undefined : _raw ? body : JSON.stringify(body),
  });
  const _json = (_res.headers.get('content-type') || '').includes('json');
  return { status: _res.status, body: _json ? await _res.json() : Buffer.from(await _res.arrayBuffer()) };
}

function phone(token, deviceId, { ack = true } = {}) {
  const _ws = new WebSocket(`${_base.replace('http', 'ws')}/ws/walkie`);
  const _state = { ws: _ws, messages: [], frames: [], send: (m) => _ws.send(typeof m === 'object' && !Buffer.isBuffer(m) ? JSON.stringify(m) : m) };
  _ws.on('open', () => _state.send({ t: 'hello', token, deviceId }));
  _ws.on('message', (data, binary) => {
    if (binary) return _state.frames.push({ id: data.readUInt32BE(0), data: Buffer.from(data.subarray(4)) });
    const _m = JSON.parse(data);
    _state.messages.push(_m);
    if (_m.t === 'talk' && ack) _state.send({ t: 'ack', talkId: _m.talkId });
  });
  _ws.on('close', (code) => (_state.closed = code));
  _state.wait = async (t, ms = 3000) => {
    const _until = Date.now() + ms;
    while (Date.now() < _until) {
      const _found = _state.messages.find((m) => m.t === t);
      if (_found) {
        _state.messages.splice(_state.messages.indexOf(_found), 1);
        return _found;
      }
      await sleep(5);
    }
    throw new Error(`no "${t}"`);
  };
  return _state;
}

const _tone = Array.from({ length: 40 }, (_, f) =>
  Int16Array.from({ length: FRAME_SAMPLES }, (_, i) => 9000 * Math.sin((2 * Math.PI * 440 * (f * FRAME_SAMPLES + i)) / 16000)),
);
const _codec = { value: 0, index: 0 };
const _frames = _tone.map((samples) => encodeFrame(samples, _codec));
let _ali, _sara, _omar;

test('voice codec keeps the sound close to the original', () => {
  const _out = decodeFrames(Buffer.concat(_frames));
  let _signal = 0;
  let _noise = 0;
  _tone.flatMap((f) => [...f]).forEach((v, i) => {
    _signal += v * v;
    _noise += (v - _out[i]) ** 2;
  });
  const _snr = 10 * Math.log10(_signal / _noise);
  assert.ok(_snr > 25, `SNR ${_snr}`);
});

test('phone numbers written differently match', () => {
  assert.equal(normalizePhone('0300 1234567'), '923001234567');
  assert.equal(normalizePhone('+92 300-1234567'), '923001234567');
  assert.equal(normalizePhone('0092 300 1234567'), '923001234567');
  assert.equal(normalizePhone('12'), null);
});

test('join, sign in, and access rules', async () => {
  const _code = _server.db.getSetting('invite_code');
  assert.equal((await api('POST', '/api/register', null, { inviteCode: 'WRONG', name: 'X', phone: '03001111111', password: 'secret1' })).status, 403);
  const _join = async (name, number) =>
    (await api('POST', '/api/register', null, { inviteCode: _code.toLowerCase(), name, phone: number, password: 'secret1' })).body;
  _ali = await _join('Ali', '03001111111');
  _sara = await _join('Sara', '03002222222');
  _omar = await _join('Omar', '03003333333');
  assert.equal(_ali.me.isAdmin, true);
  assert.equal(_sara.me.isAdmin, false);
  assert.equal((await api('POST', '/api/register', null, { inviteCode: _code, name: 'Y', phone: '+923001111111', password: 'secret1' })).status, 409);
  assert.equal((await api('POST', '/api/login', null, { phone: '+92 300 1111111', password: 'nope!!' })).status, 401);
  assert.equal((await api('POST', '/api/login', null, { phone: '+92 300 1111111', password: 'secret1' })).status, 200);
  assert.equal((await api('GET', '/api/members')).status, 401);
  assert.equal((await api('GET', '/api/members', _sara.token)).body.members.length, 3);
  assert.equal((await api('PATCH', '/api/family', _sara.token, { whatsappLink: 'https://chat.whatsapp.com/abc' })).status, 403);
  assert.equal((await api('PATCH', '/api/family', _ali.token, { whatsappLink: 'https://evil.com/abc' })).status, 400);
  assert.equal((await api('PATCH', '/api/family', _ali.token, { whatsappLink: 'https://chat.whatsapp.com/abc' })).status, 200);
  for (const [_who, _device, _platform] of [[_ali, 'ali-phone', 'android'], [_sara, 'sara-phone', 'android'], [_omar, 'omar-phone', 'ios']]) {
    assert.equal((await api('PUT', '/api/devices', _who.token, { deviceId: _device, platform: _platform, pushToken: `${_device}-token-123` })).status, 200);
  }
});

test('walkie: a closed phone is pushed, wakes late, and still hears the whole talk', async () => {
  _pushes.length = 0;
  const _a = phone(_ali.token, 'ali-phone');
  await _a.wait('ready');
  _a.send({ t: 'floor' });
  const { talkId: _id } = await _a.wait('granted');
  await sleep(50);
  assert.deepEqual(_pushes.filter((p) => p.kind === 'walkie').map((p) => p.device).sort(), ['omar-phone', 'sara-phone']);

  for (const _frame of _frames.slice(0, 25)) _a.send(_frame);
  await sleep(100);
  const _s = phone(_sara.token, 'sara-phone'); // Sara's phone wakes 1.5 s into the talk
  await _s.wait('ready');
  assert.equal((await _s.wait('talk')).talkId, _id);
  _s.send({ t: 'play', talkId: _id });
  await sleep(80);
  assert.equal(_s.frames.length, 25, 'catch-up from the first word');
  for (const _frame of _frames.slice(25)) _a.send(_frame);
  await sleep(50);
  _a.send({ t: 'end' });
  assert.equal((await _s.wait('talk_end')).ms, 40 * 60);
  assert.ok(Buffer.concat(_s.frames.map((f) => f.data)).equals(Buffer.concat(_frames)), 'audio arrives intact');
  _s.send({ t: 'heard', talkId: _id });

  const _o = phone(_omar.token, 'omar-phone'); // Omar's phone wakes after the talk is over
  await _o.wait('ready');
  _o.send({ t: 'play', talkId: _id });
  await _o.wait('talk_end');
  assert.equal(_o.frames.length, 40);
  await sleep(50);
  const _list = (await api('GET', '/api/talks', _ali.token)).body.talks;
  assert.deepEqual(_list[0].heardBy, [_sara.me.id]);
  const _mp3 = await api('GET', `/api/talks/${_id}/audio.mp3`, _sara.token);
  assert.equal(_mp3.status, 200);
  fs.writeFileSync('/tmp/talk.mp3', _mp3.body);
  _a.ws.close(); _s.ws.close(); _o.ws.close();
  await sleep(50);
});

test('walkie: one speaker at a time, frozen app falls back to push, answering app does not', async () => {
  const _a = phone(_ali.token, 'ali-phone');
  const _s = phone(_sara.token, 'sara-phone');
  const _o = phone(_omar.token, 'omar-phone', { ack: false });
  await Promise.all([_a.wait('ready'), _s.wait('ready'), _o.wait('ready')]);
  _pushes.length = 0;
  _a.send({ t: 'floor' });
  await _a.wait('granted');
  await _s.wait('talk');
  _s.send({ t: 'floor' });
  assert.equal((await _s.wait('busy')).name, 'Ali');
  _s.send(_frames[0]); // not the speaker: ignored
  await sleep(900);
  assert.deepEqual(_pushes.map((p) => p.device), ['omar-phone']);
  _a.ws.close(); // speaker loses signal
  await _s.wait('free');
  _s.send({ t: 'floor' });
  await _s.wait('granted');
  _s.ws.close(); _o.ws.close();
  await sleep(50);
  assert.equal((await api('GET', '/api/talks', _ali.token)).body.talks.length, 1, 'accidental taps are not kept');
});

test('walkie: long talks are cut at 60 seconds', async () => {
  const _a = phone(_ali.token, 'ali-phone');
  await _a.wait('ready');
  _a.send({ t: 'floor' });
  const { talkId: _id } = await _a.wait('granted');
  for (let _i = 0; _i < 1100; _i++) _a.send(_frames[_i % 40]);
  assert.equal((await _a.wait('cut')).reason, 'limit');
  assert.equal(fs.statSync(path.join(_dataDir, 'talks', `${_id}.adpcm`)).size, 1000 * FRAME_BYTES);
  _a.ws.close();
  await sleep(50);
});

test('walkie off and quiet hours are respected', async () => {
  const _at = (h, m = 0) => Date.UTC(2026, 0, 1, h - 5, m); // Pakistan time
  const _user = { walkie_on: 1, quiet_from: 23 * 60, quiet_to: 7 * 60, tz_offset: 300 };
  assert.equal(wantsLiveVoice(_user, _at(23, 30)), false);
  assert.equal(wantsLiveVoice(_user, _at(6, 59)), false);
  assert.equal(wantsLiveVoice(_user, _at(7, 0)), true);
  assert.equal(wantsLiveVoice({ ..._user, walkie_on: 0 }, _at(12)), false);
  await api('PATCH', '/api/me', _sara.token, { walkieOn: false });
  _pushes.length = 0;
  const _a = phone(_ali.token, 'ali-phone');
  await _a.wait('ready');
  _a.send({ t: 'floor' });
  await _a.wait('granted');
  _a.send({ t: 'end' });
  await sleep(50);
  assert.deepEqual(_pushes.map((p) => p.device), ['omar-phone']);
  await api('PATCH', '/api/me', _sara.token, { walkieOn: true });
  _a.ws.close();
});

test('chat, events and photos', async () => {
  _pushes.length = 0;
  const _sent = await api('POST', '/api/messages', _ali.token, { body: ' Eid lunch at Nano? ' });
  assert.equal(_sent.body.message.body, 'Eid lunch at Nano?');
  assert.equal(_pushes.length, 2);
  assert.equal((await api('DELETE', `/api/messages/${_sent.body.message.id}`, _sara.token)).status, 403);
  assert.equal((await api('POST', '/api/events', _sara.token, { title: 'Mehndi', date: '2027-02-30' })).status, 400);
  assert.equal((await api('POST', '/api/events', _sara.token, { title: 'Mehndi', date: '2099-02-20', time: '19:00' })).status, 200);
  const _png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), Buffer.alloc(50)]);
  const _photo = await api('POST', '/api/photos?caption=Hi', _omar.token, _png);
  assert.ok((await api('GET', `/api/photos/${_photo.body.photo.id}/file`, _ali.token)).body.equals(_png));
  assert.equal((await api('GET', `/api/photos/${_photo.body.photo.id}/file`)).status, 401);
  assert.equal((await api('POST', '/api/photos', _omar.token, Buffer.from('<svg onload=alert(1)>'))).status, 415);
});

test('birthday and event reminders', () => {
  _server.db.run("UPDATE users SET birthday = '2000-02-29' WHERE id = ?", _ali.me.id);
  assert.match(remindersFor(_server.db, new Date(2027, 1, 28, 9))[0].title, /Ali's birthday/);
  assert.equal(remindersFor(_server.db, new Date(2028, 1, 28, 9)).length, 0);
  assert.match(remindersFor(_server.db, new Date(2099, 1, 19, 9))[0].body, /Tomorrow at 19:00/);
});

test('a removed cousin is cut off at once', async () => {
  const _o = phone(_omar.token, 'omar-phone');
  await _o.wait('ready');
  assert.equal((await api('DELETE', `/api/members/${_omar.me.id}`, _ali.token)).status, 200);
  await sleep(80);
  assert.equal(_o.closed, 4001);
  assert.equal((await api('GET', '/api/me', _omar.token)).status, 401);
  assert.equal((await api('DELETE', '/api/me', _ali.token)).status, 409, 'the only admin cannot vanish');
});

test('password guessing is slowed down', async () => {
  let _last;
  for (let _i = 0; _i < 10; _i++) _last = await api('POST', '/api/login', null, { phone: '03002222222', password: 'guess-1' });
  assert.equal(_last.status, 429);
});
