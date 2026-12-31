import fs from 'node:fs';
import path from 'node:path';
import http2 from 'node:http2';
import { createPrivateKey, sign } from 'node:crypto';
import * as webPush from 'web-push';
import { ROOT } from './config.js';

const APNS_HOSTS = ['https://api.push.apple.com', 'https://api.sandbox.push.apple.com'];
const b64 = (value) => Buffer.from(typeof value === 'string' ? value : JSON.stringify(value)).toString('base64url');

// Browsers tell us where to send. Only the real push services are allowed, so nobody can aim the server elsewhere.
const WEB_PUSH_HOSTS = /^(web\.push\.apple\.com|fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|[\w-]+\.notify\.windows\.com)$/;

/** Returns the clean subscription of a browser, or null. */
export function readSubscription(text) {
  try {
    const { endpoint: _endpoint, keys: _keys } = JSON.parse(text);
    const _url = new URL(_endpoint);
    const _ok = _url.protocol === 'https:' && !_url.port && WEB_PUSH_HOSTS.test(_url.hostname) && _endpoint.length < 1024;
    if (!_ok || !/^[\w-]{80,100}={0,2}$/.test(_keys.p256dh) || !/^[\w-]{16,32}={0,2}$/.test(_keys.auth)) return null;
    return { endpoint: _endpoint, keys: { p256dh: _keys.p256dh, auth: _keys.auth } };
  } catch {
    return null;
  }
}

/** Sends wake-up pushes: Firebase for Android, APNs for iPhone. */
export function createPush(config, db, log = console) {
  // On Cloud Run the service signs in by itself; an own server needs the key file.
  const _firebase = config.cloud ? { project_id: config.cloud.projectId } : readJson(config.firebaseServiceAccount);
  const _apnsKey = readKey(config.apns);
  let _google = { token: null, until: 0 };
  let _googlePending = null;
  let _appleJwt = { token: null, at: 0 };
  const _appleHosts = config.apns?.hosts || APNS_HOSTS; // tests use a local host
  const _sessions = new Map();
  const _hostForToken = new Map();

  function readJson(file) {
    const _file = file && path.resolve(ROOT, file);
    return _file && fs.existsSync(_file) ? JSON.parse(fs.readFileSync(_file, 'utf8')) : null;
  }

  function readKey(apns) {
    if (apns?.key && apns.keyId && apns.teamId) return createPrivateKey(apns.key);
    const _file = apns?.keyFile && path.resolve(ROOT, apns.keyFile);
    if (!_file || !fs.existsSync(_file) || !apns.keyId || !apns.teamId) return null;
    return createPrivateKey(fs.readFileSync(_file));
  }

  async function metadataToken() {
    const _res = await fetch('http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token', {
      headers: { 'metadata-flavor': 'Google' },
      signal: AbortSignal.timeout(5000),
    });
    if (!_res.ok) throw new Error(`Google sign-in failed: ${_res.status}`);
    return _res.json();
  }

  function keepToken(body) {
    _google = { token: body.access_token, until: Date.now() + (body.expires_in - 120) * 1000 };
    return _google.token;
  }

  function googleToken() {
    if (_google.until > Date.now()) return Promise.resolve(_google.token);
    _googlePending ??= (async () => {
      if (config.cloud) return keepToken(await metadataToken());
      const _now = Math.floor(Date.now() / 1000);
      const _unsigned = `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64({
        iss: _firebase.client_email,
        scope: 'https://www.googleapis.com/auth/firebase.messaging',
        aud: 'https://oauth2.googleapis.com/token',
        iat: _now,
        exp: _now + 3600,
      })}`;
      const _jwt = `${_unsigned}.${sign('RSA-SHA256', Buffer.from(_unsigned), _firebase.private_key).toString('base64url')}`;
      const _res = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: _jwt }),
        signal: AbortSignal.timeout(10000),
      });
      if (!_res.ok) throw new Error(`Google sign-in failed: ${_res.status} ${await _res.text()}`);
      return keepToken(await _res.json());
    })().finally(() => (_googlePending = null));
    return _googlePending;
  }

  async function sendAndroid(device, data, ttlSeconds) {
    if (!_firebase || !device.push_token) return false;
    const _res = await fetch(`https://fcm.googleapis.com/v1/projects/${_firebase.project_id}/messages:send`, {
      method: 'POST',
      headers: { authorization: `Bearer ${await googleToken()}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        message: { token: device.push_token, data, android: { priority: 'HIGH', ttl: `${ttlSeconds}s` } },
      }),
      signal: AbortSignal.timeout(10000),
    });
    if (_res.ok) return true;
    const _text = await _res.text();
    if (_res.status === 404 || _text.includes('UNREGISTERED')) {
      db.run('UPDATE devices SET push_token = NULL WHERE device_id = ?', device.device_id);
    }
    log.warn(`[push] Android ${_res.status}: ${_text.slice(0, 300)}`);
    return false;
  }

  function appleJwt() {
    if (Date.now() - _appleJwt.at < 40 * 60 * 1000) return _appleJwt.token;
    const _unsigned = `${b64({ alg: 'ES256', kid: config.apns.keyId })}.${b64({
      iss: config.apns.teamId,
      iat: Math.floor(Date.now() / 1000),
    })}`;
    const _signature = sign('SHA256', Buffer.from(_unsigned), { key: _apnsKey, dsaEncoding: 'ieee-p1363' });
    _appleJwt = { token: `${_unsigned}.${_signature.toString('base64url')}`, at: Date.now() };
    return _appleJwt.token;
  }

  function appleSession(host) {
    const _open = _sessions.get(host);
    if (_open && !_open.closed && !_open.destroyed) return _open;
    const _session = http2.connect(host);
    _session.on('error', (error) => log.warn(`[push] Apple connection: ${error.message}`));
    _session.on('goaway', () => _session.close());
    _session.setTimeout(10 * 60 * 1000, () => _session.close());
    _session.unref();
    _sessions.set(host, _session);
    return _session;
  }

  function applePost(host, token, headers, payload) {
    return new Promise((resolve) => {
      const _request = appleSession(host).request({
        ':method': 'POST',
        ':path': `/3/device/${token}`,
        authorization: `bearer ${appleJwt()}`,
        ...headers,
      });
      let _status = 0;
      let _body = '';
      _request.setEncoding('utf8');
      _request.setTimeout(10000, () => _request.close());
      _request.on('response', (h) => (_status = h[':status']));
      _request.on('data', (chunk) => (_body += chunk));
      _request.on('error', () => {});
      _request.on('close', () => resolve({ status: _status, reason: safeReason(_body) }));
      _request.end(JSON.stringify(payload));
    });
  }

  function safeReason(body) {
    try {
      return JSON.parse(body).reason || '';
    } catch {
      return '';
    }
  }

  /** Xcode test builds and TestFlight builds use different Apple hosts, so try the other one on a mismatch. */
  async function sendApple(device, column, headers, payload) {
    const _token = device[column];
    if (!_apnsKey || !_token) return false;
    const _first = _hostForToken.get(_token) || _appleHosts[0];
    let _last;
    for (const _host of [_first, ..._appleHosts.filter((host) => host !== _first)]) {
      _last = await applePost(_host, _token, headers, payload);
      if (_last.status === 200) {
        _hostForToken.set(_token, _host);
        return true;
      }
      // A key made for only one Apple environment answers the other one with BadEnvironmentKeyInToken.
      if (!['BadDeviceToken', 'BadEnvironmentKeyInToken'].includes(_last.reason)) break;
    }
    if (_last.status === 410 || _last.reason === 'BadDeviceToken') {
      db.run(`UPDATE devices SET ${column} = NULL WHERE device_id = ? AND ${column} = ?`, device.device_id, _token);
    }
    log.warn(`[push] Apple ${_last.status} ${_last.reason}`);
    return false;
  }

  /** The key pair that tells browsers these notifications come from this server. Made once. */
  function webKeys() {
    let _keys = JSON.parse(db.getSetting('web_push_keys') || 'null');
    if (!_keys) {
      _keys = webPush.generateVAPIDKeys();
      db.setSetting('web_push_keys', JSON.stringify(_keys));
    }
    return _keys;
  }

  async function sendWeb(device, payload, ttlSeconds) {
    const _subscription = device.push_token && readSubscription(device.push_token);
    if (!_subscription) return false;
    const _host = URL.canParse(config.publicUrl) ? new URL(config.publicUrl).hostname : 'example.com';
    try {
      await webPush.sendNotification(_subscription, JSON.stringify(payload), {
        TTL: ttlSeconds,
        urgency: 'high',
        timeout: 10000,
        vapidDetails: { subject: `https://${_host}`, ...webKeys() },
      });
      return true;
    } catch (error) {
      if (error.statusCode === 404 || error.statusCode === 410) {
        db.run('UPDATE devices SET push_token = NULL WHERE device_id = ? AND push_token = ?', device.device_id, device.push_token);
      }
      throw new Error(`Browser ${error.statusCode || ''} ${String(error.body || error.message).slice(0, 200)}`);
    }
  }

  const _alertHeaders = {
    'apns-push-type': 'alert',
    'apns-topic': config.apns?.bundleId,
    'apns-priority': '10',
  };
  const _alert = (title, body, tab) => ({ aps: { alert: { title, body }, sound: 'default' }, tab });

  const _guard = (promise) =>
    promise.catch((error) => {
      log.warn(`[push] ${error.message}`);
      return false;
    });

  return {
    webKey: () => webKeys().publicKey,
    status: { android: !!_firebase, iphone: !!_apnsKey },

    /** Wakes the phone so its engine connects and plays the talk. */
    walkie(device, talk) {
      if (device.platform === 'web') {
        const _payload = { title: talk.name, body: 'Talking on the walkie. Tap to listen.', tab: 'walkie', talkId: talk.id };
        return _guard(sendWeb(device, _payload, 600));
      }
      if (device.platform === 'android') {
        return _guard(sendAndroid(device, { type: 'walkie', talkId: String(talk.id), name: talk.name }, 120));
      }
      return _guard(
        (async () => {
          const _woke = await sendApple(
            device,
            'ptt_token',
            {
              'apns-push-type': 'pushtotalk',
              'apns-topic': `${config.apns?.bundleId}.voip-ptt`,
              'apns-priority': '10',
              'apns-expiration': '0',
            },
            { talkId: talk.id, name: talk.name },
          );
          // Not joined to the walkie channel: a normal notification is the best an iPhone allows.
          return (
            _woke ||
            sendApple(device, 'push_token', _alertHeaders, _alert(talk.name, 'Talking on the walkie. Tap to listen.', 'walkie'))
          );
        })(),
      );
    },

    notify(device, title, body, tab) {
      if (device.platform === 'web') return _guard(sendWeb(device, { title, body, tab }, 24 * 3600));
      if (device.platform === 'android') {
        return _guard(sendAndroid(device, { type: 'notify', title, body, tab }, 24 * 3600));
      }
      return _guard(sendApple(device, 'push_token', _alertHeaders, _alert(title, body, tab)));
    },

    close() {
      for (const _session of _sessions.values()) _session.destroy();
    },
  };
}
