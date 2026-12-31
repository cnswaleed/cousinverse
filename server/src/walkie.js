import { WebSocketServer } from 'ws';
import { userForToken } from './auth.js';
import { FRAME_BYTES, FRAME_MS } from './adpcm.js';

const MAX_TALK_MS = 60_000;
const MIN_TALK_MS = 300;
const SILENT_SPEAKER_MS = 5_000;
const ACK_WAIT_MS = 800;

/** True when the user wants talks played out loud right now. */
export function wantsLiveVoice(user, now = Date.now()) {
  if (!user.walkie_on) return false;
  if (user.quiet_from == null || user.quiet_to == null || user.quiet_from === user.quiet_to) return true;
  const _local = new Date(now + user.tz_offset * 60_000);
  const _minute = _local.getUTCHours() * 60 + _local.getUTCMinutes();
  const _quiet =
    user.quiet_from < user.quiet_to
      ? _minute >= user.quiet_from && _minute < user.quiet_to
      : _minute >= user.quiet_from || _minute < user.quiet_to;
  return !_quiet;
}

/**
 * One speaker at a time. Frames are kept from the first word, so a phone that needed
 * two seconds to wake up still hears the talk from its start.
 */
export function createWalkie({ db, push, files, onChange = () => {}, log = console }) {
  const _wss = new WebSocketServer({ noServer: true, maxPayload: 4096 });
  const _clients = new Set();
  let _live = null;

  const talkFile = (id) => `talks/${Number(id)}.adpcm`;
  const sendJson = (client, value) => client.ws.readyState === 1 && client.ws.send(JSON.stringify(value));

  function sendFrame(client, talkId, frame) {
    if (client.ws.readyState !== 1) return;
    const _packet = Buffer.allocUnsafe(4 + frame.length);
    _packet.writeUInt32BE(talkId, 0);
    frame.copy(_packet, 4);
    client.ws.send(_packet);
  }

  function startTalk(client) {
    if (_live) {
      sendJson(client, { t: 'busy', name: _live.name });
      return;
    }
    const _user = db.get('SELECT id, name FROM users WHERE id = ?', client.userId);
    if (!_user) return client.ws.close(4001);
    const _now = Date.now();
    const _id = Number(db.run('INSERT INTO talks (user_id, started_at) VALUES (?, ?)', _user.id, _now).lastInsertRowid);
    _live = { id: _id, userId: _user.id, name: _user.name, client, frames: [], listeners: new Set(), lastFrame: _now };
    _live.watch = setInterval(() => {
      if (Date.now() - _live.lastFrame > SILENT_SPEAKER_MS) endTalk('silent');
    }, 1000);
    sendJson(client, { t: 'granted', talkId: _id });
    announce(_live);
    onChange({ type: 'talk_live', talkId: _id, userId: _user.id });
  }

  function announce(talk) {
    const _users = new Map(db.all('SELECT * FROM users WHERE id != ?', talk.userId).map((user) => [user.id, user]));
    const _message = { t: 'talk', talkId: talk.id, userId: talk.userId, name: talk.name };
    const _waiting = new Map();
    for (const _client of _clients) {
      const _user = _users.get(_client.userId);
      if (!_user || !wantsLiveVoice(_user)) continue;
      _waiting.set(_client.deviceId, _client);
      sendJson(_client, _message);
    }
    const _devices = db.all('SELECT * FROM devices').filter((device) => {
      const _user = _users.get(device.user_id);
      return _user && wantsLiveVoice(_user);
    });
    for (const _device of _devices) {
      const _client = _waiting.get(_device.device_id);
      if (!_client) {
        push.walkie(_device, talk);
        continue;
      }
      // A frozen app keeps its socket open but answers nothing. Push if it stays silent.
      setTimeout(() => {
        if (_client.acked < talk.id) push.walkie(_device, talk);
      }, ACK_WAIT_MS).unref();
    }
  }

  function endTalk(reason) {
    const _talk = _live;
    if (!_talk) return;
    _live = null;
    clearInterval(_talk.watch);
    const _ms = _talk.frames.length * FRAME_MS;
    const _keep = _ms >= MIN_TALK_MS;
    if (_keep) {
      files.save(talkFile(_talk.id), Buffer.concat(_talk.frames), 'application/octet-stream').catch((error) => log.error(`[walkie] Talk not stored: ${error.message}`));
      db.run('UPDATE talks SET ms = ? WHERE id = ?', _ms, _talk.id);
    } else {
      db.run('DELETE FROM talks WHERE id = ?', _talk.id);
    }
    for (const _listener of _talk.listeners) sendJson(_listener, { t: 'talk_end', talkId: _talk.id, ms: _ms });
    if (reason !== 'released') sendJson(_talk.client, { t: 'cut', reason });
    for (const _client of _clients) sendJson(_client, { t: 'free' });
    onChange({ type: 'talk', talkId: _talk.id, kept: _keep });
  }

  async function play(client, talkId) {
    if (_live?.id === talkId) {
      for (const _frame of _live.frames) sendFrame(client, talkId, _frame);
      _live.listeners.add(client);
      return;
    }
    const _row = db.get('SELECT ms FROM talks WHERE id = ?', talkId);
    const _data = _row && (await files.load(talkFile(talkId)));
    if (!_data) return sendJson(client, { t: 'gone', talkId });
    for (let _at = 0; _at + FRAME_BYTES <= _data.length; _at += FRAME_BYTES) {
      sendFrame(client, talkId, _data.subarray(_at, _at + FRAME_BYTES));
    }
    sendJson(client, { t: 'talk_end', talkId, ms: _row.ms });
  }

  function heard(client, talkId) {
    const _talk = db.get('SELECT user_id FROM talks WHERE id = ?', talkId);
    if (!_talk || _talk.user_id === client.userId) return;
    const _done = db.run('INSERT OR IGNORE INTO talk_heard VALUES (?, ?, ?)', talkId, client.userId, Date.now());
    if (_done.changes) onChange({ type: 'heard', talkId, userId: client.userId });
  }

  function onText(client, message) {
    const _talkId = Number.isSafeInteger(message.talkId) ? message.talkId : 0;
    switch (message.t) {
      case 'floor':
        return startTalk(client);
      case 'end':
        return _live?.client === client && endTalk('released');
      case 'ack':
        client.acked = Math.max(client.acked, _talkId);
        return;
      case 'play':
        client.acked = Math.max(client.acked, _talkId);
        return play(client, _talkId).catch((error) => {
          log.warn(`[walkie] ${error.message}`);
          sendJson(client, { t: 'gone', talkId: _talkId });
        });
      case 'heard':
        return heard(client, _talkId);
    }
  }

  function onFrame(client, data) {
    if (_live?.client !== client || data.length !== FRAME_BYTES) return;
    const _frame = Buffer.from(data);
    _live.frames.push(_frame);
    _live.lastFrame = Date.now();
    for (const _listener of _live.listeners) sendFrame(_listener, _live.id, _frame);
    if (_live.frames.length * FRAME_MS >= MAX_TALK_MS) endTalk('limit');
  }

  _wss.on('connection', (ws) => {
    const _client = { ws, userId: 0, deviceId: '', tokenHash: '', acked: 0, alive: true };
    const _greeting = setTimeout(() => ws.close(4001), 8000);
    ws.on('pong', () => (_client.alive = true));
    ws.on('error', () => {});
    ws.on('message', (data, isBinary) => {
      try {
        if (isBinary) return _client.userId ? onFrame(_client, data) : undefined;
        const _message = JSON.parse(data.toString());
        if (_client.userId) return onText(_client, _message);
        const _user = _message.t === 'hello' && userForToken(db, _message.token);
        if (!_user) return ws.close(4001);
        clearTimeout(_greeting);
        Object.assign(_client, {
          userId: _user.id,
          tokenHash: _user.tokenHash,
          deviceId: String(_message.deviceId || '').slice(0, 64),
        });
        for (const _old of _clients) if (_old.deviceId === _client.deviceId) _old.ws.close(4002);
        _clients.add(_client);
        sendJson(_client, { t: 'ready' });
        if (_live && _live.userId !== _user.id && wantsLiveVoice(_user)) {
          sendJson(_client, { t: 'talk', talkId: _live.id, userId: _live.userId, name: _live.name });
        }
      } catch (error) {
        log.warn(`[walkie] ${error.message}`);
      }
    });
    ws.on('close', () => {
      clearTimeout(_greeting);
      _clients.delete(_client);
      _live?.listeners.delete(_client);
      if (_live?.client === _client) endTalk('dropped');
    });
  });

  const _heartbeat = setInterval(() => {
    for (const _client of _clients) {
      if (!_client.alive) _client.ws.terminate();
      else {
        _client.alive = false;
        _client.ws.ping();
      }
    }
  }, 20_000);
  _heartbeat.unref();

  return {
    talkFile,
    upgrade: (req, socket, head) => _wss.handleUpgrade(req, socket, head, (ws) => _wss.emit('connection', ws)),
    liveTalk: () => _live && { id: _live.id, userId: _live.userId, name: _live.name },
    drop(match) {
      for (const _client of _clients) if (match(_client)) _client.ws.close(4001);
    },
    close() {
      clearInterval(_heartbeat);
      endTalk('server');
      for (const _client of _clients) _client.ws.terminate();
    },
  };
}
