import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const scryptAsync = promisify(scrypt);

export async function hashPassword(password) {
  const _salt = randomBytes(16);
  const _key = await scryptAsync(password, _salt, 32);
  return `${_salt.toString('hex')}:${_key.toString('hex')}`;
}

export async function checkPassword(password, stored) {
  const [_salt, _key] = stored.split(':').map((part) => Buffer.from(part, 'hex'));
  return timingSafeEqual(await scryptAsync(password, _salt, 32), _key);
}

export const hashToken = (token) => createHash('sha256').update(String(token)).digest('hex');

export function createSession(db, userId) {
  const _token = randomBytes(32).toString('base64url');
  db.run('INSERT INTO sessions VALUES (?, ?, ?)', hashToken(_token), userId, Date.now());
  return _token;
}

/** Returns the user with tokenHash attached, or null when the token is not valid. */
export function userForToken(db, token) {
  if (!token) return null;
  const _hash = hashToken(token);
  const _user = db.get('SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?', _hash);
  return _user ? { ..._user, tokenHash: _hash } : null;
}

/** Pakistani local and international spellings of one number must match: 0300… = +92300… */
export function normalizePhone(value) {
  let _digits = String(value || '').replace(/[^\d+]/g, '');
  if (_digits.startsWith('+')) _digits = _digits.slice(1);
  else if (_digits.startsWith('00')) _digits = _digits.slice(2);
  else if (_digits.startsWith('0')) _digits = `92${_digits.slice(1)}`;
  _digits = _digits.replace(/\+/g, '');
  return /^\d{8,15}$/.test(_digits) ? _digits : null;
}

/** Counts failed tries per key; blocked after `limit` within `windowMs`. */
export function makeLimiter(limit, windowMs) {
  const _hits = new Map();
  setInterval(() => {
    const _now = Date.now();
    for (const [_key, _entry] of _hits) if (_entry.until < _now) _hits.delete(_key);
  }, windowMs).unref();
  return {
    blocked: (key) => {
      const _entry = _hits.get(key);
      return !!_entry && _entry.until > Date.now() && _entry.count >= limit;
    },
    fail: (key) => {
      const _entry = _hits.get(key);
      if (_entry && _entry.until > Date.now()) _entry.count++;
      else _hits.set(key, { count: 1, until: Date.now() + windowMs });
    },
    clear: (key) => _hits.delete(key),
  };
}
