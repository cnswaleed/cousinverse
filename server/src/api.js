import { WebSocketServer } from 'ws';
import { checkPassword, createSession, hashPassword, makeLimiter, normalizePhone, userForToken } from './auth.js';
import { makeInviteCode } from './db.js';
import { toMp3 } from './mp3.js';
import { createWebsite } from './website.js';
import { readSubscription } from './push.js';

const COLORS = 8;
const JSON_LIMIT = 64 * 1024;
const PHOTO_LIMIT = 8 * 1024 * 1024;

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
const need = (ok, status, message) => {
  if (!ok) throw new HttpError(status, message);
};
const text = (value, max) => (typeof value === 'string' ? value.trim().slice(0, max) : '');

function isDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value || '')) return false;
  const _date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(_date.getTime()) && _date.toISOString().startsWith(value);
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const _parts = [];
    let _size = 0;
    req.on('data', (chunk) => {
      _size += chunk.length;
      if (_size > limit) {
        reject(new HttpError(413, 'That file is too big.'));
        req.pause();
      } else _parts.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(_parts)));
    req.on('error', reject);
  });
}

function imageType(data) {
  if (data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return 'image/jpeg';
  if (data.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'image/png';
  return null;
}

export function createApi({ config, db, push, files, walkieRef, remindersRef, log = console }) {
  const _appSockets = new WebSocketServer({ noServer: true, maxPayload: 1024 });
  const _online = new Map(); // ws -> { userId, tokenHash }
  const _loginLimit = makeLimiter(8, 10 * 60_000);
  const _routes = [];
  const route = (method, pattern, handler, options = {}) =>
    _routes.push({
      method,
      pattern: new RegExp(`^${pattern.replace(/:id/g, '(\\d+)')}$`),
      handler,
      open: false,
      ...options,
    });

  const photoFile = (id) => `photos/${Number(id)}`;
  const broadcast = (message) => {
    const _text = JSON.stringify(message);
    for (const _ws of _online.keys()) if (_ws.readyState === 1) _ws.send(_text);
  };
  const isOnline = (userId) => [..._online.values()].some((entry) => entry.userId === userId);

  /** Notifies everyone who does not have the app open. */
  function notifyOthers(userId, title, body, tab) {
    for (const _device of db.all('SELECT * FROM devices WHERE user_id != ?', userId)) {
      if (!isOnline(_device.user_id)) push.notify(_device, title, body, tab);
    }
  }

  const memberView = (user) => ({
    id: user.id,
    name: user.name,
    color: user.color,
    birthday: user.birthday,
    isAdmin: !!user.is_admin,
    walkieOn: !!user.walkie_on,
    online: isOnline(user.id),
  });
  const meView = (user) => ({
    ...memberView(user),
    phone: user.phone,
    quietFrom: user.quiet_from,
    quietTo: user.quiet_to,
  });
  const familyView = () => ({
    name: db.getSetting('family_name') || config.familyName,
    whatsappLink: db.getSetting('whatsapp_link') || '',
    inviteCode: db.getSetting('invite_code'),
    inviteLink: `${String(config.publicUrl).replace(/\/+$/, '')}/join?code=${db.getSetting('invite_code')}`,
  });
  const freshUser = (id) => db.get('SELECT * FROM users WHERE id = ?', id);

  async function removeUser(id) {
    dropSockets((entry) => entry.userId === id);
    const _idsOf = (table) => db.all(`SELECT id FROM ${table} WHERE user_id = ?`, id).map((row) => row.id);
    const _names = [..._idsOf('photos').map(photoFile), ..._idsOf('talks').map(walkieRef.current.talkFile)];
    db.run('DELETE FROM users WHERE id = ?', id);
    await db.flush();
    const _older = await db.purgeUser(id);
    _names.push(...(_older.photos ?? []).map(photoFile), ...(_older.talks ?? []).map(walkieRef.current.talkFile));
    await Promise.all(_names.map((name) => files.remove(name)));
    broadcast({ type: 'members' });
  }

  function dropSockets(match) {
    walkieRef.current.drop(match);
    for (const [_ws, _entry] of _online) if (match(_entry)) _ws.close(4001);
  }

  // ---- Accounts ----
  route(
    'POST',
    '/api/register',
    async ({ body, ip }) => {
      const _key = `join:${ip}`;
      need(!_loginLimit.blocked(_key), 429, 'Too many tries. Wait 10 minutes.');
      const _code = text(body.inviteCode, 20).toUpperCase().replace(/[^A-Z0-9]/g, '');
      if (_code !== db.getSetting('invite_code')) {
        _loginLimit.fail(_key);
        throw new HttpError(403, 'That invite code is not right. Ask a cousin for the current one.');
      }
      const _name = text(body.name, 40);
      const _phone = normalizePhone(body.phone);
      need(_name, 400, 'Enter your name.');
      need(_phone, 400, 'Enter a full phone number, like 0300 1234567.');
      need(typeof body.password === 'string' && body.password.length >= 6, 400, 'Use at least 6 characters for the password.');
      need(body.password.length <= 128, 400, 'That password is too long.');
      const _password = await hashPassword(body.password);
      need(!db.get('SELECT 1 FROM users WHERE phone = ?', _phone), 409, 'This number already has an account. Sign in instead.');
      const _count = db.get('SELECT COUNT(*) AS n FROM users').n;
      const _id = Number(
        db.run(
          'INSERT INTO users (name, phone, password, is_admin, color, created_at) VALUES (?, ?, ?, ?, ?, ?)',
          _name, _phone, _password, _count === 0 ? 1 : 0, _count % COLORS, Date.now(),
        ).lastInsertRowid,
      );
      broadcast({ type: 'members' });
      return { token: createSession(db, _id), me: meView(freshUser(_id)) };
    },
    { open: true },
  );

  route(
    'POST',
    '/api/login',
    async ({ body, ip }) => {
      const _phone = normalizePhone(body.phone);
      const _keys = [`login:${ip}`, `phone:${_phone}`];
      need(!_keys.some(_loginLimit.blocked), 429, 'Too many tries. Wait 10 minutes.');
      const _user = _phone && db.get('SELECT * FROM users WHERE phone = ?', _phone);
      const _ok = _user && typeof body.password === 'string' && (await checkPassword(body.password.slice(0, 128), _user.password));
      if (!_ok) {
        _keys.forEach(_loginLimit.fail);
        throw new HttpError(401, 'The phone number or password is not right.');
      }
      _keys.forEach(_loginLimit.clear);
      return { token: createSession(db, _user.id), me: meView(_user) };
    },
    { open: true },
  );

  route('POST', '/api/logout', ({ user }) => {
    db.run('DELETE FROM sessions WHERE token_hash = ?', user.tokenHash);
    dropSockets((entry) => entry.tokenHash === user.tokenHash);
  });

  route('GET', '/api/me', ({ user }) => ({ me: meView(user), family: familyView() }));

  route('PATCH', '/api/me', async ({ user, body }) => {
    const _next = { ...user };
    if ('name' in body) {
      _next.name = text(body.name, 40);
      need(_next.name, 400, 'Enter your name.');
    }
    if ('color' in body) {
      need(Number.isInteger(body.color) && body.color >= 0 && body.color < COLORS, 400, 'Pick one of the colours.');
      _next.color = body.color;
    }
    if ('birthday' in body) {
      need(body.birthday === null || isDate(body.birthday), 400, 'That birthday is not a real date.');
      _next.birthday = body.birthday;
    }
    if ('walkieOn' in body) _next.walkie_on = body.walkieOn ? 1 : 0;
    if ('quietFrom' in body || 'quietTo' in body) {
      const _valid = (m) => m === null || (Number.isInteger(m) && m >= 0 && m < 1440);
      need(_valid(body.quietFrom) && _valid(body.quietTo), 400, 'Those quiet hours are not valid.');
      _next.quiet_from = body.quietFrom;
      _next.quiet_to = body.quietTo;
    }
    if (Number.isInteger(body.tzOffset) && Math.abs(body.tzOffset) <= 840) _next.tz_offset = body.tzOffset;
    db.run(
      'UPDATE users SET name=?, color=?, birthday=?, walkie_on=?, quiet_from=?, quiet_to=?, tz_offset=? WHERE id=?',
      _next.name, _next.color, _next.birthday, _next.walkie_on, _next.quiet_from, _next.quiet_to, _next.tz_offset, user.id,
    );
    broadcast({ type: 'members' });
    return { me: meView(freshUser(user.id)) };
  });

  route('POST', '/api/me/password', async ({ user, body }) => {
    need(await checkPassword(String(body.current || '').slice(0, 128), user.password), 403, 'The current password is not right.');
    need(typeof body.next === 'string' && body.next.length >= 6 && body.next.length <= 128, 400, 'Use 6 to 128 characters for the password.');
    db.run('UPDATE users SET password = ? WHERE id = ?', await hashPassword(body.next), user.id);
    db.run('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?', user.id, user.tokenHash);
    dropSockets((entry) => entry.userId === user.id && entry.tokenHash !== user.tokenHash);
  });

  route('DELETE', '/api/me', async ({ user }) => {
    if (user.is_admin) {
      const _others = db.get('SELECT COUNT(*) AS n, SUM(is_admin) AS admins FROM users WHERE id != ?', user.id);
      need(!_others.n || _others.admins, 409, 'Make another cousin an admin before you delete your account.');
    }
    await removeUser(user.id);
  });

  route('PUT', '/api/devices', ({ user, body }) => {
    const _id = text(body.deviceId, 64);
    need(_id && ['android', 'ios', 'web'].includes(body.platform), 400, 'Device details are missing.');
    const _clean = (value) => (typeof value === 'string' && /^[\w:.-]{10,4096}$/.test(value) ? value : null);
    const _subscription = body.platform === 'web' && typeof body.pushToken === 'string' && readSubscription(body.pushToken);
    const _push = body.platform === 'web' ? (_subscription ? JSON.stringify(_subscription) : null) : _clean(body.pushToken);
    const _ptt = _clean(body.pttToken);
    // One phone, one owner: a token moves with whoever signed in last.
    if (_push) db.run('UPDATE devices SET push_token = NULL WHERE push_token = ? AND device_id != ?', _push, _id);
    if (_ptt) db.run('UPDATE devices SET ptt_token = NULL WHERE ptt_token = ? AND device_id != ?', _ptt, _id);
    db.run(
      `INSERT INTO devices VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(device_id) DO UPDATE SET
         user_id = excluded.user_id, token_hash = excluded.token_hash, platform = excluded.platform,
         push_token = excluded.push_token, ptt_token = excluded.ptt_token, updated_at = excluded.updated_at`,
      _id, user.id, user.tokenHash, body.platform, _push, _ptt, Date.now(),
    );
  });

  route('GET', '/api/push-key', () => ({ key: push.webKey() }));

  // ---- Family ----
  route('GET', '/api/members', () => ({ members: db.all('SELECT * FROM users ORDER BY id').map(memberView) }));

  route('PATCH', '/api/family', ({ user, body }) => {
    need(user.is_admin, 403, 'Only an admin can change this.');
    if ('name' in body) {
      need(text(body.name, 40), 400, 'Enter a family name.');
      db.setSetting('family_name', text(body.name, 40));
    }
    if ('whatsappLink' in body) {
      const _link = text(body.whatsappLink, 200);
      need(!_link || /^https:\/\/chat\.whatsapp\.com\/[\w?=&-]+$/.test(_link), 400, 'Paste the group invite link. It starts with https://chat.whatsapp.com/');
      db.setSetting('whatsapp_link', _link);
    }
    if (body.newInviteCode) db.setSetting('invite_code', makeInviteCode());
    broadcast({ type: 'family' });
    return { family: familyView() };
  });

  route('PATCH', '/api/members/:id', async ({ user, params, body }) => {
    need(user.is_admin, 403, 'Only an admin can change this.');
    const _member = freshUser(params[0]);
    need(_member, 404, 'That cousin is no longer here.');
    if ('isAdmin' in body) {
      need(_member.id !== user.id, 400, 'You cannot remove your own admin role.');
      db.run('UPDATE users SET is_admin = ? WHERE id = ?', body.isAdmin ? 1 : 0, _member.id);
    }
    if (typeof body.password === 'string') {
      need(body.password.length >= 6 && body.password.length <= 128, 400, 'Use 6 to 128 characters for the password.');
      db.run('UPDATE users SET password = ? WHERE id = ?', await hashPassword(body.password), _member.id);
      db.run('DELETE FROM sessions WHERE user_id = ?', _member.id);
      dropSockets((entry) => entry.userId === _member.id);
    }
    broadcast({ type: 'members' });
  });

  route('DELETE', '/api/members/:id', async ({ user, params }) => {
    need(user.is_admin, 403, 'Only an admin can remove a cousin.');
    need(params[0] !== user.id, 400, 'Use Delete my account instead.');
    need(freshUser(params[0]), 404, 'That cousin is no longer here.');
    await removeUser(params[0]);
  });

  // ---- Walkie history ----
  route('GET', '/api/talks', ({ user }) => {
    const _talks = db.all('SELECT * FROM talks WHERE ms IS NOT NULL ORDER BY id DESC LIMIT 40');
    return {
      live: walkieRef.current.liveTalk(),
      talks: _talks.map((talk) => {
        const _heard = db.all('SELECT user_id FROM talk_heard WHERE talk_id = ?', talk.id).map((row) => row.user_id);
        return {
          id: talk.id,
          userId: talk.user_id,
          startedAt: talk.started_at,
          ms: talk.ms,
          heardBy: _heard,
          heard: talk.user_id === user.id || _heard.includes(user.id),
        };
      }),
    };
  });

  route('GET', '/api/talks/:id/audio.mp3', async ({ params, res }) => {
    const _known = db.get('SELECT 1 FROM talks WHERE id = ? AND ms IS NOT NULL', params[0]);
    const _data = _known && (await files.load(walkieRef.current.talkFile(params[0])));
    need(_data, 404, 'That talk is gone.');
    res.writeHead(200, { 'content-type': 'audio/mpeg', 'cache-control': 'private' });
    res.end(toMp3(_data));
  });

  route('DELETE', '/api/talks/:id', async ({ user, params }) => {
    const _talk = db.get('SELECT * FROM talks WHERE id = ? AND ms IS NOT NULL', params[0]);
    need(_talk, 404, 'That talk is gone.');
    need(_talk.user_id === user.id || user.is_admin, 403, 'You can delete only your own talks.');
    db.run('DELETE FROM talks WHERE id = ?', _talk.id);
    await files.remove(walkieRef.current.talkFile(_talk.id));
    broadcast({ type: 'talk', talkId: _talk.id });
  });

  // ---- Chat ----
  const messageView = (row) => ({ id: row.id, userId: row.user_id, body: row.body, at: row.at });

  route('GET', '/api/messages', ({ query }) => {
    const _before = Number(query.get('before')) || Number.MAX_SAFE_INTEGER;
    const _rows = db.all('SELECT * FROM messages WHERE id < ? ORDER BY id DESC LIMIT 50', _before);
    return { messages: _rows.map(messageView) };
  });

  route('POST', '/api/messages', ({ user, body }) => {
    const _body = text(body.body, 2000);
    need(_body, 400, 'Write a message first.');
    const _id = Number(db.run('INSERT INTO messages (user_id, body, at) VALUES (?, ?, ?)', user.id, _body, Date.now()).lastInsertRowid);
    const _message = messageView(db.get('SELECT * FROM messages WHERE id = ?', _id));
    broadcast({ type: 'message', message: _message });
    notifyOthers(user.id, user.name, _body.slice(0, 180), 'chat');
    return { message: _message };
  });

  route('DELETE', '/api/messages/:id', ({ user, params }) => {
    const _row = db.get('SELECT * FROM messages WHERE id = ?', params[0]);
    need(_row, 404, 'That message is gone.');
    need(_row.user_id === user.id || user.is_admin, 403, 'You can delete only your own messages.');
    db.run('DELETE FROM messages WHERE id = ?', _row.id);
    broadcast({ type: 'message_deleted', id: _row.id });
  });

  // ---- Events ----
  const eventView = (row) => ({ id: row.id, userId: row.user_id, title: row.title, date: row.date, time: row.time, place: row.place });

  route('GET', '/api/events', () => ({
    events: db.all("SELECT * FROM events WHERE date >= date('now', '-1 day') ORDER BY date, time LIMIT 200").map(eventView),
  }));

  route('POST', '/api/events', ({ user, body }) => {
    const _title = text(body.title, 80);
    need(_title, 400, 'Give the event a name.');
    need(isDate(body.date), 400, 'Pick a date.');
    need(!body.time || /^([01]\d|2[0-3]):[0-5]\d$/.test(body.time), 400, 'That time is not valid.');
    const _id = Number(
      db.run(
        'INSERT INTO events (user_id, title, date, time, place) VALUES (?, ?, ?, ?, ?)',
        user.id, _title, body.date, body.time || null, text(body.place, 120) || null,
      ).lastInsertRowid,
    );
    broadcast({ type: 'events' });
    notifyOthers(user.id, `New event: ${_title}`, `${user.name} added it for ${body.date.split('-').reverse().join('/')}`, 'events');
    return { event: eventView(db.get('SELECT * FROM events WHERE id = ?', _id)) };
  });

  route('DELETE', '/api/events/:id', ({ user, params }) => {
    const _row = db.get('SELECT * FROM events WHERE id = ?', params[0]);
    need(_row, 404, 'That event is gone.');
    need(_row.user_id === user.id || user.is_admin, 403, 'You can delete only your own events.');
    db.run('DELETE FROM events WHERE id = ?', _row.id);
    broadcast({ type: 'events' });
  });

  // ---- Photos ----
  const photoView = (row) => ({ id: row.id, userId: row.user_id, caption: row.caption, at: row.at });

  route('GET', '/api/photos', ({ query }) => {
    const _before = Number(query.get('before')) || Number.MAX_SAFE_INTEGER;
    return { photos: db.all('SELECT * FROM photos WHERE id < ? ORDER BY id DESC LIMIT 60', _before).map(photoView) };
  });

  route(
    'POST',
    '/api/photos',
    async ({ user, raw, query }) => {
      const _type = imageType(raw);
      need(_type, 415, 'Only JPEG and PNG photos can be shared.');
      const _caption = text(query.get('caption') || '', 140) || null;
      const _id = Number(
        db.run('INSERT INTO photos (user_id, caption, type, at) VALUES (?, ?, ?, ?)', user.id, _caption, _type, Date.now()).lastInsertRowid,
      );
      try {
        await files.save(photoFile(_id), raw, _type);
      } catch (error) {
        db.run('DELETE FROM photos WHERE id = ?', _id);
        throw error;
      }
      broadcast({ type: 'photos' });
      notifyOthers(user.id, user.name, 'Shared a photo', 'photos');
      return { photo: photoView(db.get('SELECT * FROM photos WHERE id = ?', _id)) };
    },
    { limit: PHOTO_LIMIT, rawBody: true },
  );

  route('GET', '/api/photos/:id/file', async ({ params, res }) => {
    const _row = db.get('SELECT * FROM photos WHERE id = ?', params[0]);
    const _data = _row && (await files.load(photoFile(_row.id)));
    need(_data, 404, 'That photo is gone.');
    res.writeHead(200, {
      'content-type': _row.type,
      'cache-control': 'private, max-age=31536000, immutable',
      'x-content-type-options': 'nosniff',
    });
    res.end(_data);
  });

  route('DELETE', '/api/photos/:id', async ({ user, params }) => {
    const _row = db.get('SELECT * FROM photos WHERE id = ?', params[0]);
    need(_row, 404, 'That photo is gone.');
    need(_row.user_id === user.id || user.is_admin, 403, 'You can delete only your own photos.');
    db.run('DELETE FROM photos WHERE id = ?', _row.id);
    await files.remove(photoFile(_row.id));
    broadcast({ type: 'photos' });
  });

  // ---- Public pages ----
  // Google Cloud Scheduler calls this each morning. It is safe to call at any time: it sends only what is due, once a day.
  route('POST', '/tasks/reminders', () => remindersRef.current(), { open: true });
  route('GET', '/health', () => ({ ok: true, push: push.status }), { open: true });
  // The admin website, the invite page and the app download. On Firebase these live on Hosting instead.
  const _website = createWebsite(config);

  function clientIp(req) {
    const _address = req.socket.remoteAddress || '';
    const _local = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(_address);
    // Only the proxy on this machine, or Google's in front of Cloud Run, may tell us who the caller is. It appends the real address last.
    const _proxied = _local || !!config.cloud;
    const _forwarded = _proxied && String(req.headers['x-forwarded-for'] || '').split(',').pop().trim();
    // IIS adds the caller's port (1.2.3.4:5678). Without removing it, every try would look like a new caller.
    return (_forwarded || _address).replace(/^(\d+\.\d+\.\d+\.\d+):\d+$/, '$1').replace(/^\[(.+)\](:\d+)?$/, '$1');
  }

  async function handle(req, res) {
    const _url = new URL(req.url, 'http://server');
    // The admin page on Firebase Hosting is the only website that may call this server.
    const _origin = req.headers.origin;
    res.setHeader('vary', 'origin');
    if (_origin && (config.webOrigins || []).includes(_origin)) {
      res.setHeader('access-control-allow-origin', _origin);
      if (req.method === 'OPTIONS') {
        res.writeHead(204, {
          'access-control-allow-methods': 'GET, POST, PATCH, PUT, DELETE',
          'access-control-allow-headers': 'authorization, content-type',
          'access-control-max-age': '3600',
        });
        return res.end();
      }
    }
    try {
      if (await _website(req, res, _url.pathname)) return;
      const _match = _routes.find((r) => r.method === req.method && r.pattern.test(_url.pathname));
      need(_match, 404, 'Not found.');
      const _user = userForToken(db, (req.headers.authorization || '').replace(/^Bearer /, ''));
      need(_match.open || _user, 401, 'Please sign in again.');
      const _raw = ['GET', 'HEAD'].includes(req.method) ? Buffer.alloc(0) : await readBody(req, _match.limit || JSON_LIMIT);
      let _body = {};
      if (!_match.rawBody && _raw.length) {
        try {
          _body = JSON.parse(_raw.toString());
        } catch {
          throw new HttpError(400, 'The request was not readable.');
        }
        need(_body && typeof _body === 'object' && !Array.isArray(_body), 400, 'The request was not readable.');
      }
      const _result = await _match.handler({
        req,
        res,
        user: _user,
        body: _body,
        raw: _raw,
        query: _url.searchParams,
        params: _url.pathname.match(_match.pattern).slice(1).map(Number),
        ip: clientIp(req),
      });
      if (req.method !== 'GET') await db.flush();
      if (!res.headersSent) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(_result || { ok: true }));
      }
    } catch (error) {
      if (!error.status) log.error('[api]', error);
      if (res.headersSent) return res.destroy();
      res.writeHead(error.status || 500, { 'content-type': 'application/json', ...(error.status === 413 && { connection: 'close' }) });
      res.end(JSON.stringify({ error: error.status ? error.message : 'The server had a problem. Try again.' }));
    }
  }

  _appSockets.on('connection', (ws) => {
    const _greeting = setTimeout(() => ws.close(4001), 8000);
    ws.on('error', () => {});
    ws.on('message', (data) => {
      if (_online.has(ws)) return;
      let _hello = {};
      try {
        _hello = JSON.parse(data.toString());
      } catch {}
      const _user = userForToken(db, _hello?.token);
      if (!_user) return ws.close(4001);
      clearTimeout(_greeting);
      _online.set(ws, { userId: _user.id, tokenHash: _user.tokenHash, alive: true });
      ws.on('pong', () => _online.has(ws) && (_online.get(ws).alive = true));
      ws.send(JSON.stringify({ type: 'ready' }));
      broadcast({ type: 'members' });
    });
    ws.on('close', () => {
      clearTimeout(_greeting);
      if (_online.delete(ws)) broadcast({ type: 'members' });
    });
  });
  const _heartbeat = setInterval(() => {
    for (const [_ws, _entry] of _online) {
      if (!_entry.alive) _ws.terminate();
      _entry.alive = false;
      _ws.ping();
    }
  }, 25_000);
  _heartbeat.unref();

  return {
    handle,
    broadcast,
    upgrade: (req, socket, head) => _appSockets.handleUpgrade(req, socket, head, (ws) => _appSockets.emit('connection', ws)),
    close() {
      clearInterval(_heartbeat);
      for (const _ws of _online.keys()) _ws.terminate();
    },
  };
}
