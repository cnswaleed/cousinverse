import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http2 from 'node:http2';
import os from 'node:os';
import path from 'node:path';
import { generateKeyPairSync, verify } from 'node:crypto';
import { createPush, readSubscription } from '../src/push.js';

const _dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cvp-'));
const _quiet = { warn() {} };
const _part = (jwt, i) => JSON.parse(Buffer.from(jwt.split('.')[i], 'base64url'));
const _signed = (jwt) => Buffer.from(jwt.split('.').slice(0, 2).join('.'));
const _signature = (jwt) => Buffer.from(jwt.split('.')[2], 'base64url');

test('Android push is signed and high priority; a dead token is forgotten', async () => {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const _file = path.join(_dir, 'fb.json');
  fs.writeFileSync(_file, JSON.stringify({ project_id: 'p1', client_email: 'a@b', private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }) }));
  const _calls = [];
  const _sql = [];
  const _real = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    _calls.push({ url, init });
    if (url.includes('oauth2')) {
      const _jwt = init.body.get('assertion');
      assert.ok(verify('RSA-SHA256', _signed(_jwt), publicKey, _signature(_jwt)));
      return Response.json({ access_token: 'T', expires_in: 3600 });
    }
    return init.body.includes('dead') ? new Response('UNREGISTERED', { status: 404 }) : Response.json({});
  };
  const _push = createPush({ firebaseServiceAccount: _file }, { run: (...a) => _sql.push(a) }, _quiet);
  const _talk = { id: 7, name: 'Ali' };
  assert.equal(await _push.walkie({ device_id: 'd', platform: 'android', push_token: 'good' }, _talk), true);
  assert.equal(await _push.walkie({ device_id: 'x', platform: 'android', push_token: 'dead' }, _talk), false);
  globalThis.fetch = _real;
  const _message = JSON.parse(_calls[1].init.body).message;
  assert.equal(_message.android.priority, 'HIGH');
  assert.deepEqual(_message.data, { type: 'walkie', talkId: '7', name: 'Ali' });
  assert.equal(_calls.filter((c) => c.url.includes('oauth2')).length, 1, 'the Google token is reused');
  assert.equal(_sql[0][1], 'x');
});

test('iPhone push uses the pushtotalk type and tries the test host on a mismatch', async () => {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const _file = path.join(_dir, 'k.p8');
  fs.writeFileSync(_file, privateKey.export({ type: 'pkcs8', format: 'pem' }));
  const _seen = [];
  const _servers = await Promise.all([400, 200].map(async (status) => {
    const _server = http2.createServer();
    _server.on('stream', (stream, headers) => {
      _seen.push({ status, headers });
      stream.respond({ ':status': status });
      stream.end(status === 400 ? '{"reason":"BadDeviceToken"}' : '');
    });
    await new Promise((resolve) => _server.listen(0, '127.0.0.1', resolve));
    return _server;
  }));
  const _push = createPush(
    { apns: { keyFile: _file, keyId: 'K', teamId: 'TEAM', bundleId: 'com.x', hosts: _servers.map((s) => `http://127.0.0.1:${s.address().port}`) } },
    { run() {} }, _quiet,
  );
  const _device = { device_id: 'd', platform: 'ios', ptt_token: 'ab12' };
  assert.equal(await _push.walkie(_device, { id: 9, name: 'Sara' }), true);
  assert.equal(await _push.walkie(_device, { id: 10, name: 'Sara' }), true);
  assert.deepEqual(_seen.map((s) => s.status), [400, 200, 200], 'the right host is remembered');
  const _headers = _seen[1].headers;
  assert.equal(_headers['apns-push-type'], 'pushtotalk');
  assert.equal(_headers['apns-topic'], 'com.x.voip-ptt');
  const _jwt = _headers.authorization.slice(7);
  assert.equal(_part(_jwt, 1).iss, 'TEAM');
  assert.ok(verify('SHA256', _signed(_jwt), { key: publicKey, dsaEncoding: 'ieee-p1363' }, _signature(_jwt)));
  _push.close();
  _servers.forEach((s) => s.close());
});

test('browser notifications go only to real push services', () => {
  const _keys = { p256dh: 'B'.repeat(87), auth: 'a'.repeat(22) };
  const make = (endpoint, keys = _keys) => JSON.stringify({ endpoint, keys, expirationTime: null });
  assert.ok(readSubscription(make('https://web.push.apple.com/QGuQ')));
  assert.ok(readSubscription(make('https://fcm.googleapis.com/fcm/send/abc')));
  for (const _bad of ['http://web.push.apple.com/x', 'https://127.0.0.1/x', 'https://web.push.apple.com.evil.pk/x', 'https://web.push.apple.com:8443/x', 'https://a@evil.pk/web.push.apple.com']) {
    assert.equal(readSubscription(make(_bad)), null, _bad);
  }
  assert.equal(readSubscription(make('https://web.push.apple.com/x', { p256dh: 'x', auth: 'y' })), null);
  assert.equal(readSubscription('nonsense'), null);
  const _settings = new Map();
  const _push = createPush({}, { getSetting: (k) => _settings.get(k), setSetting: (k, v) => _settings.set(k, v) }, _quiet);
  assert.equal(_push.webKey(), _push.webKey(), 'the key pair is made once');
});
