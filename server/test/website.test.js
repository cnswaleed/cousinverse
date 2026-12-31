import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { startServer } from '../src/index.js';

test('own server also serves the admin website, invite page and app, and nothing else', async () => {
  const _dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cvw-'));
  const _web = path.join(_dir, 'web');
  fs.mkdirSync(_web);
  for (const _name of ['index.html', 'join.html', 'admin.js', 'cousinverse.apk']) fs.writeFileSync(path.join(_web, _name), _name);
  fs.writeFileSync(path.join(_dir, 'secret.js'), 'secret');
  const _server = await startServer(
    { dataDir: path.join(_dir, 'data'), webDir: _web, port: 0, host: '127.0.0.1', familyName: 'X', publicUrl: 'https://x.test', testflightLink: "https://testflight.apple.com/join/Ab1" },
    { push: { status: {}, walkie() {}, notify() {} } },
  );
  const _url = `http://127.0.0.1:${_server.port}`;
  const read = async (url) => (await fetch(_url + url)).text();
  assert.equal(await read('/'), 'index.html');
  assert.equal(await read('/join?code=ABC'), 'join.html');
  assert.match(await read('/config.js'), /testflight\.apple\.com\/join\/Ab1/);
  const _apk = await fetch(`${_url}/cousinverse.apk`, { method: 'HEAD' });
  assert.equal(_apk.headers.get('content-type'), 'application/vnd.android.package-archive');
  assert.match((await fetch(_url)).headers.get('content-security-policy'), /default-src 'none'/);
  for (const _path of ['/../secret.js', '/..%2fsecret.js', '/..\\secret.js', '/missing.js']) {
    const _status = await new Promise((resolve) =>
      http.get({ host: '127.0.0.1', port: _server.port, path: _path }, (res) => resolve(res.resume().statusCode)));
    assert.equal(_status, 404, _path);
  }
  // Behind IIS the caller's port changes with each try; the limit must still hold.
  let _last;
  for (let _i = 0; _i < 9; _i++) {
    _last = await fetch(`${_url}/api/login`, { method: 'POST', headers: { 'x-forwarded-for': `5.5.5.5:${5000 + _i}` }, body: JSON.stringify({ phone: `0300222222${_i}`, password: 'x' }) });
  }
  assert.equal(_last.status, 429);
  await _server.close();
});
