import Constants from 'expo-constants';
import { Platform } from 'react-native';

export type Member = {
  id: number; name: string; color: number; birthday: string | null; isAdmin: boolean; walkieOn: boolean; online: boolean;
};
export type Me = Member & { phone: string; quietFrom: number | null; quietTo: number | null };
export type Family = { name: string; whatsappLink: string; inviteCode: string; inviteLink: string };
export type Talk = { id: number; userId: number; startedAt: number; ms: number; heardBy: number[]; heard: boolean };
export type Message = { id: number; userId: number; body: string; at: number };
export type FamilyEvent = { id: number; userId: number; title: string; date: string; time: string | null; place: string | null };
export type Photo = { id: number; userId: number; caption: string | null; at: number };

/** The web version always belongs to the server it came from. */
export const DEFAULT_SERVER: string = Platform.OS === 'web' ? window.location.origin : Constants.expoConfig?.extra?.server ?? '';

export class ApiError extends Error {
  constructor(message: string, public status: number) {
    super(message);
  }
}

export function cleanServer(value: string) {
  const _text = value.trim().replace(/\/+$/, '');
  return /^https?:\/\//.test(_text) ? _text : `https://${_text}`;
}

export type Api = ReturnType<typeof makeApi>;

export function makeApi(server: string, token: string | null, onSignedOut: () => void) {
  const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};

  async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const _abort = new AbortController();
    const _timer = setTimeout(() => _abort.abort(), body instanceof Blob ? 90_000 : 15_000);
    let _response: Response;
    try {
      _response = await fetch(server + path, {
        method,
        headers: body === undefined || body instanceof Blob ? headers : { ...headers, 'content-type': 'application/json' },
        body: body === undefined ? undefined : body instanceof Blob ? body : JSON.stringify(body),
        signal: _abort.signal,
      });
    } catch {
      throw new ApiError('Could not reach the family server. Check your internet.', 0);
    } finally {
      clearTimeout(_timer);
    }
    const _result = await _response.json().catch(() => ({}));
    if (_response.status === 401 && token) onSignedOut();
    if (!_response.ok) throw new ApiError(_result.error || 'The server had a problem. Try again.', _response.status);
    return _result as T;
  }

  return {
    server,
    token,
    headers,
    get: <T,>(path: string) => call<T>('GET', path),
    post: <T,>(path: string, body: unknown = {}) => call<T>('POST', path, body),
    patch: <T,>(path: string, body: unknown) => call<T>('PATCH', path, body),
    remove: (path: string) => call<unknown>('DELETE', path),
  };
}
