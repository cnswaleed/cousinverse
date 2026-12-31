import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { format } from 'node:util';
import { pathToFileURL } from 'node:url';
import { loadConfig } from './config.js';
import { openDb } from './db.js';
import { createPush } from './push.js';
import { createWalkie } from './walkie.js';
import { createApi } from './api.js';
import { startReminders } from './reminders.js';
import { cachedFiles, diskFiles } from './files.js';

export async function startServer(config, overrides = {}) {
  // Loaded only when used: the Google libraries are not needed on an own server.
  const _cloud = overrides.cloud || (config.cloud && (await import('./cloud.js')).connectCloud(config.cloud));
  const _files = cachedFiles(_cloud?.files || diskFiles(config.dataDir));
  const _db = await openDb({ dataDir: config.dataDir, remote: _cloud?.remote });
  const _push = overrides.push || createPush(config, _db);
  const _walkieRef = { current: null };
  const _remindersRef = { current: async () => {} };
  const _api = createApi({ config, db: _db, push: _push, files: _files, walkieRef: _walkieRef, remindersRef: _remindersRef });
  _walkieRef.current = createWalkie({ db: _db, push: _push, files: _files, onChange: _api.broadcast });
  const _reminders = startReminders(_db, _push);
  _remindersRef.current = _reminders.check;

  const _server = http.createServer(_api.handle);
  _server.on('upgrade', (req, socket, head) => {
    socket.on('error', () => {});
    const _path = req.url.split('?')[0];
    if (_path === '/ws/walkie') _walkieRef.current.upgrade(req, socket, head);
    else if (_path === '/ws/app') _api.upgrade(req, socket, head);
    else socket.destroy();
  });
  await new Promise((resolve, reject) => {
    _server.once('error', reject);
    _server.listen(config.port, config.host, resolve);
  });
  return {
    port: _server.address().port,
    db: _db,
    push: _push,
    async close() {
      _reminders.stop();
      _walkieRef.current.close();
      _api.close();
      _push.close?.();
      _server.closeAllConnections();
      await new Promise((resolve) => _server.close(resolve));
      await _db.close();
    },
  };
}

/** Windows starts the server without a window, so everything it says goes to a file. */
function logToFile(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (fs.existsSync(file) && fs.statSync(file).size > 5 * 1024 * 1024) fs.renameSync(file, `${file}.old`);
  const write = (...parts) => fs.appendFileSync(file, `${new Date().toLocaleString('sv')} ${format(...parts)}\n`);
  Object.assign(console, { log: write, warn: write, error: write });
  process.on('uncaughtException', (error) => {
    write('Stopped:', error);
    process.exit(1);
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const _config = loadConfig();
  if (process.argv.includes('--log')) logToFile(path.join(_config.dataDir, 'server.log'));
  const _running = await startServer(_config);
  const _yes = (ok) => (ok ? 'ready' : 'NOT SET UP (closed phones will not wake)');
  console.log(`The Cousinverse server is running on http://${_config.host}:${_running.port}
  Invite code   : ${_running.db.getSetting('invite_code')}   (the first person to join becomes admin)
  Android push  : ${_yes(_running.push.status.android)}
  iPhone push   : ${_yes(_running.push.status.iphone)}`);
  const _stop = () => _running.close().then(() => process.exit(0));
  process.on('SIGINT', _stop);
  process.on('SIGTERM', _stop);
}
