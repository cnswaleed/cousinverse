import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { AppState } from 'react-native';
import WalkieEngine, { type WalkieState } from '../modules/walkie-engine';
import { type Api, type Family, type Me, type Member, type Message, makeApi } from './api';
import { load, save } from './storage';

type LiveMessage =
  | { type: 'message'; message: Message }
  | { type: 'message_deleted'; id: number }
  | { type: 'members' | 'family' | 'events' | 'photos' | 'talk' | 'talk_live' | 'heard' | 'ready' };

type Session = {
  api: Api;
  me: Me;
  family: Family;
  members: Member[];
  walkie: WalkieState;
  loud: boolean;
  setMe: (me: Me) => void;
  setFamily: (family: Family) => void;
  setLoud: (value: boolean) => void;
  member: (id: number) => Member | undefined;
  signOut: (options?: { tellServer?: boolean }) => Promise<void>;
  onLive: (listener: (message: LiveMessage) => void) => () => void;
  toast: (text: string) => void;
};

const SessionContext = createContext<Session | null>(null);
export const useSession = () => {
  const _session = useContext(SessionContext);
  if (!_session) throw new Error('useSession needs a signed-in user');
  return _session;
};

/** Runs again whenever the server says that this kind of data changed. */
export function useLive(types: LiveMessage['type'][], run: () => void) {
  const { onLive } = useSession();
  const _run = useRef(run);
  _run.current = run;
  const _key = types.join();
  useEffect(() => {
    _run.current();
    return onLive((message) => {
      if (message.type === 'ready' || _key.split(',').includes(message.type)) _run.current();
    });
  }, [onLive, _key]);
}

export type SavedLogin = { server: string; token: string };

async function deviceId() {
  const _saved = await load('deviceId');
  if (_saved) return _saved;
  const _new = Array.from({ length: 24 }, () => Math.floor(Math.random() * 16).toString(16)).join('');
  await save('deviceId', _new);
  return _new;
}

type ProviderProps = {
  login: SavedLogin;
  toast: (text: string) => void;
  onSignedOut: () => void;
  waiting: (error: string | null, retry: () => void) => React.ReactNode;
  children: React.ReactNode;
};

export function SessionProvider({ login, toast, onSignedOut, waiting, children }: ProviderProps) {
  const [me, setMe] = useState<Me | null>(null);
  const [family, setFamily] = useState<Family | null>(null);
  const [members, setMembers] = useState<Member[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [walkie, setWalkie] = useState<WalkieState>({ phase: 'connecting' });
  const [loud, setLoudState] = useState(false);
  const _listeners = useRef(new Set<(message: LiveMessage) => void>());
  const _leaving = useRef(false);

  const leave = useCallback(async () => {
    if (_leaving.current) return;
    _leaving.current = true;
    WalkieEngine.clear();
    await save('login', null);
    onSignedOut();
  }, [onSignedOut]);

  const api = useMemo(() => makeApi(login.server, login.token, leave), [login, leave]);

  const refresh = useCallback(async () => {
    try {
      const [_mine, _all] = await Promise.all([
        api.get<{ me: Me; family: Family }>('/api/me'),
        api.get<{ members: Member[] }>('/api/members'),
      ]);
      setMe(_mine.me);
      setFamily(_mine.family);
      setMembers(_all.members);
      setError(null);
    } catch (reason) {
      setError((reason as Error).message);
    }
  }, [api]);

  // The walkie engine, which also lives on while the app is closed.
  useEffect(() => {
    const _subscription = WalkieEngine.addListener('onChange', (change) => {
      if (!change.phase) return;
      if (change.phase === 'signedOut') return void leave();
      setWalkie(change as WalkieState);
      if (change.error && change.phase !== 'connecting') toast(change.error);
    });
    (async () => {
      WalkieEngine.configure(login.server, login.token, await deviceId());
      const _loud = (await load('loud')) === '1';
      setLoudState(_loud);
      WalkieEngine.setLoud(_loud);
      setWalkie(WalkieEngine.getState());
    })();
    return () => _subscription.remove();
  }, [login, leave, toast]);

  const _walkieOn = me?.walkieOn;
  useEffect(() => {
    if (_walkieOn !== undefined) WalkieEngine.setEnabled(_walkieOn);
  }, [_walkieOn]);

  // Live updates for chat, events and photos while the app is open.
  useEffect(() => {
    let _socket: WebSocket | null = null;
    let _timer: ReturnType<typeof setTimeout> | undefined;
    let _open = true;
    let _tries = 0;

    const connect = () => {
      clearTimeout(_timer);
      if (!_open || AppState.currentState === 'background' || _socket) return;
      const _mine = new WebSocket(`${login.server.replace(/^http/, 'ws')}/ws/app`);
      _socket = _mine;
      _mine.onopen = () => _mine.send(JSON.stringify({ token: login.token }));
      _mine.onmessage = (event) => {
        const _message = JSON.parse(String(event.data)) as LiveMessage;
        if (_message.type === 'ready') _tries = 0;
        if (['ready', 'members', 'family'].includes(_message.type)) refresh();
        _listeners.current.forEach((listener) => listener(_message));
      };
      _mine.onclose = (event) => {
        if (_socket !== _mine) return;
        _socket = null;
        if (event.code === 4001) return void leave();
        _timer = setTimeout(connect, Math.min(1000 * 2 ** _tries++, 15_000));
      };
    };
    const disconnect = () => {
      clearTimeout(_timer);
      const _old = _socket;
      _socket = null;
      _old?.close();
    };
    refresh();
    connect();
    const _watch = AppState.addEventListener('change', (state) => {
      if (state === 'active') connect();
      if (state === 'background') disconnect();
    });
    return () => {
      _open = false;
      _watch.remove();
      disconnect();
    };
  }, [login, refresh, leave]);

  // Quiet hours follow the clock of this phone.
  useEffect(() => {
    api.patch('/api/me', { tzOffset: -new Date().getTimezoneOffset() }).catch(() => {});
  }, [api]);

  const onLive = useCallback((listener: (message: LiveMessage) => void) => {
    _listeners.current.add(listener);
    return () => void _listeners.current.delete(listener);
  }, []);

  const _value = useMemo<Session | null>(() => {
    if (!me || !family) return null;
    return {
      api, me, family, members, walkie, loud, setMe, setFamily, onLive, toast,
      member: (id) => members.find((one) => one.id === id),
      setLoud: (value) => {
        setLoudState(value);
        WalkieEngine.setLoud(value);
        save('loud', value ? '1' : '0');
      },
      signOut: async ({ tellServer = true } = {}) => {
        if (tellServer) await api.post('/api/logout').catch(() => {});
        await leave();
      },
    };
  }, [api, me, family, members, walkie, loud, onLive, toast, leave]);

  if (!_value) return <>{waiting(error, refresh)}</>;
  return <SessionContext.Provider value={_value}>{children}</SessionContext.Provider>;
}
