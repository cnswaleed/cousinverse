import { NativeModule, registerWebModule } from 'expo';
import { Adpcm, FRAME_BYTES, FRAME_SAMPLES, FrameMaker, levelOf, SAMPLE_RATE } from './adpcm';
import type { PhoneSetup, WalkieEvents, WalkieState } from './WalkieEngine.types';

type Talk = { id: number; name: string; replay: boolean; received: number; skip: number; ended: boolean };

const BUFFER_SECONDS = 0.25;
const MIC_KEEP_MS = 30_000;
const PLAYED_KEY = 'walkie.played';

/**
 * The walkie in a browser, for iPhones without the app. It talks and plays only while the page is open.
 * A closed page can get a notification, but no website may play sound then.
 */
class WalkieEngineModule extends NativeModule<WalkieEvents> {
  private _state: WalkieState = { phase: 'offline' };
  private _server = '';
  private _token = '';
  private _deviceId = '';
  private _enabled = false;
  private _pushReady = false;
  private _tab: string | null = null;
  private _started = false;

  private _socket: WebSocket | null = null;
  private _greeted = false;
  private _retries = 0;
  private _retryTimer?: ReturnType<typeof setTimeout>;

  private _audio: AudioContext | null = null;
  private _queue: Talk[] = [];
  private _current: Talk | null = null;
  private _decoder = new Adpcm();
  private _held: Float32Array<ArrayBuffer>[] = [];
  private _playing = false;
  private _nextAt = 0;
  private _sources = new Set<AudioBufferSourceNode>();
  private _doneTimer?: ReturnType<typeof setTimeout>;

  private _pressed = false;
  private _talking = false;
  private _asked = false;
  private _mic: { stream: MediaStream; source: MediaStreamAudioSourceNode; node: AudioWorkletNode } | null = null;
  private _micTimer?: ReturnType<typeof setTimeout>;
  private _worklet: Promise<void> | null = null;
  private _maker: FrameMaker | null = null;

  // ---- Called by the app ----

  getState = (): WalkieState => ({ ...this._state, pushReady: this._pushReady, needsTap: this.needsTap() });

  configure(server: string, token: string, deviceId: string) {
    Object.assign(this, { _server: server, _token: token, _deviceId: deviceId });
    this.start();
    this.closeSocket();
    this.connect();
    this.readSubscription().then((subscription) => this.upload(subscription));
  }

  clear() {
    this._token = '';
    this._queue = [];
    this.stopTalking();
    this.stopCurrent();
    this.closeSocket();
    this.releaseMic();
    this.readSubscription().then((subscription) => subscription?.unsubscribe());
    this._pushReady = false;
    this.tell('offline');
  }

  setEnabled(value: boolean) {
    this._enabled = value;
    if (!value) this.stopPlaying();
  }

  setLoud() {}

  async startTalking() {
    this._pressed = true;
    this.wakeAudio();
    const _playing = this._current;
    if (_playing && !_playing.ended && !_playing.replay) {
      return this.tell('receiving', _playing, `${_playing.name} is talking. Wait for the end.`);
    }
    if (!this._greeted) {
      this.connect();
      return this.tell('connecting', null, 'Still connecting. Try again in a moment.');
    }
    this.stopCurrent();
    this.tell('requesting');
    try {
      await this.openMic();
    } catch (error) {
      const _denied = (error as Error).name === 'NotAllowedError';
      this.tell('ready', null, _denied ? 'Allow the microphone for this website to talk.' : 'The microphone is busy or missing.');
      return;
    }
    // The permission question may have taken the finger off the button.
    if (!this._pressed) {
      this.keepMicBriefly();
      return this.tell('ready');
    }
    this._asked = true;
    this.send({ t: 'floor' });
  }

  stopTalking() {
    this._pressed = false;
    if (!this._talking && !this._asked) return;
    if (this._talking) this.send({ t: 'end' });
    this.finishTalk();
    this.tell(this._greeted ? 'ready' : 'connecting');
    this.pump();
  }

  replay(id: number, name: string) {
    if (this._talking || this._asked) return;
    this.wakeAudio();
    this._queue = this._queue.filter((talk) => talk.id !== id);
    this._queue.unshift({ id, name, replay: true, received: 0, skip: 0, ended: false });
    if (this._current) this.stopCurrent();
    this.connect();
    this.pump();
  }

  stopPlaying() {
    this._queue = [];
    this.stopCurrent();
  }

  takeTab() {
    const _asked = this._tab;
    this._tab = null;
    return _asked;
  }

  phoneSetup = (): PhoneSetup => ({ batteryFree: true, maker: 'Web', needsAutostart: false });
  openBatterySettings = () => false;
  openAutostartSettings = () => false;
  askMicrophone = async () => true;

  /** Must be called straight from a tap; browsers ignore the question otherwise. */
  async askNotifications() {
    if (!('Notification' in window) || !('serviceWorker' in navigator) || !('PushManager' in window)) return false;
    if ((await Notification.requestPermission()) !== 'granted') return false;
    const _registration = await navigator.serviceWorker.ready;
    const _answer = await fetch(`${this._server}/api/push-key`, { headers: { authorization: `Bearer ${this._token}` } });
    const { key: _key } = await _answer.json();
    const _subscription =
      (await _registration.pushManager.getSubscription()) ??
      (await _registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: _key }));
    await this.upload(_subscription);
    return this._pushReady;
  }

  // ---- Start ----

  private start() {
    if (this._started) return;
    this._started = true;
    for (const _event of ['pointerdown', 'touchend', 'keydown']) {
      document.addEventListener(_event, () => this.wakeAudio(), { capture: true, passive: true });
    }
    document.addEventListener('contextmenu', (event) => {
      if ((event.target as Element).closest?.('[data-testid="talk"]')) event.preventDefault();
    });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        this.connect();
        this.announce();
      } else {
        this.stopTalking();
        this.releaseMic();
        // Without an open line the server knows to send a notification instead.
        if (!this._current) this.closeSocket();
      }
    });
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('/app/sw.js', { scope: '/app/' }).catch(() => {});
      navigator.serviceWorker.addEventListener('message', (event) => this.openedFrom(event.data));
    }
    const _query = new URLSearchParams(location.search);
    if (_query.has('tab')) {
      this.openedFrom({ tab: _query.get('tab')!, talkId: Number(_query.get('talk')), name: _query.get('name') ?? '' });
      history.replaceState(null, '', location.pathname);
    }
  }

  /** A tapped notification asks for its screen and, for a talk, for the voice. */
  private openedFrom({ tab, talkId, name }: { tab: string; talkId: number; name: string }) {
    this._tab = tab;
    if (talkId > 0) this.enqueue(talkId, name || 'A cousin');
    this.announce();
  }

  private async readSubscription() {
    if (!('serviceWorker' in navigator) || !('PushManager' in window)) return null;
    const _registration = await navigator.serviceWorker.getRegistration('/app/');
    return (await _registration?.pushManager.getSubscription()) ?? null;
  }

  private async upload(subscription: PushSubscription | null) {
    if (!this._token) return;
    const _response = await fetch(`${this._server}/api/devices`, {
      method: 'PUT',
      headers: { authorization: `Bearer ${this._token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ deviceId: this._deviceId, platform: 'web', pushToken: subscription && JSON.stringify(subscription) }),
    }).catch(() => null);
    this._pushReady = !!subscription && !!_response?.ok;
    this.announce();
  }

  // ---- Sound ----

  private needsTap = () => this._audio?.state !== 'running';

  /** Browsers allow sound only after a touch, and iPhones may take it back after a call. */
  private wakeAudio() {
    if (!this._audio) {
      this._audio = new AudioContext();
      this._audio.onstatechange = () => {
        this.announce();
        this.pump();
      };
      this.setSession('playback');
    }
    if (this._audio.state !== 'running') this._audio.resume().catch(() => {});
  }

  /** On iPhones this plays through the silent switch, as a walkie should. */
  private setSession(type: 'playback' | 'play-and-record') {
    const _session = (navigator as unknown as { audioSession?: { type: string } }).audioSession;
    if (_session) _session.type = type;
  }

  private pump() {
    if (this._current || this._asked || this._talking || !this._greeted || this.needsTap()) return;
    const _talk = this._queue.shift();
    if (!_talk) {
      if (document.visibilityState === 'hidden') this.closeSocket();
      return;
    }
    this._current = _talk;
    if (!_talk.replay) this.markPlayed(_talk.id);
    this._held = [];
    this._playing = false;
    this.chirp();
    this.tell('receiving', _talk);
    this.send({ t: 'play', talkId: _talk.id });
    this.watchForSilence(_talk);
  }

  private watchForSilence(talk: Talk) {
    clearTimeout(this._doneTimer);
    this._doneTimer = setTimeout(() => this._current === talk && this.finishCurrent(false), 15_000);
  }

  /** Two short notes: a voice is coming. They also hide the network buffer. */
  private chirp() {
    const _audio = this._audio!;
    const _from = _audio.currentTime + 0.02;
    [880, 1320].forEach((frequency, i) => {
      const _tone = _audio.createOscillator();
      const _volume = _audio.createGain();
      const _at = _from + i * 0.08;
      _tone.frequency.value = frequency;
      _volume.gain.setValueAtTime(0, _at);
      _volume.gain.linearRampToValueAtTime(0.2, _at + 0.01);
      _volume.gain.linearRampToValueAtTime(0, _at + 0.075);
      _tone.connect(_volume).connect(_audio.destination);
      _tone.start(_at);
      _tone.stop(_at + 0.08);
    });
    this._nextAt = _from + 0.2;
  }

  private feed(samples: Float32Array<ArrayBuffer>) {
    if (this._playing) return this.schedule(samples);
    this._held.push(samples);
    if (this._held.length >= 4) this.startPlaying();
  }

  private startPlaying() {
    this._playing = true;
    this._held.splice(0).forEach((samples) => this.schedule(samples));
  }

  private schedule(samples: Float32Array<ArrayBuffer>) {
    const _audio = this._audio!;
    const _buffer = _audio.createBuffer(1, FRAME_SAMPLES, SAMPLE_RATE);
    _buffer.copyToChannel(samples, 0);
    const _source = _audio.createBufferSource();
    _source.buffer = _buffer;
    _source.connect(_audio.destination);
    // After a gap in the network, build up a little reserve again.
    if (this._nextAt < _audio.currentTime) this._nextAt = _audio.currentTime + BUFFER_SECONDS;
    _source.start(this._nextAt);
    const _level = levelOf(samples);
    setTimeout(() => this._current && this.emit('onChange', { level: _level }), Math.max(0, (this._nextAt - _audio.currentTime) * 1000));
    this._nextAt += _buffer.duration;
    this._sources.add(_source);
    _source.onended = () => {
      this._sources.delete(_source);
      this.checkDone();
    };
  }

  private checkDone() {
    if (this._current?.ended && !this._sources.size) this.finishCurrent(true);
  }

  private finishCurrent(ok: boolean) {
    const _talk = this._current;
    if (!_talk) return;
    clearTimeout(this._doneTimer);
    if (ok && _talk.received > 0) this.send({ t: 'heard', talkId: _talk.id });
    this._current = null;
    this.emit('onChange', { level: 0 });
    if (!this._asked && !this._talking) this.tell(this._greeted ? 'ready' : 'connecting');
    this.pump();
  }

  private stopCurrent() {
    for (const _source of this._sources) {
      _source.onended = null;
      _source.stop();
    }
    this._sources.clear();
    this._held = [];
    const _waiting = this._queue;
    this._queue = [];
    this.finishCurrent(false);
    this._queue = _waiting;
  }

  private enqueue(id: number, name: string) {
    if (this._current?.id === id || this._queue.some((talk) => talk.id === id) || this.played().includes(id)) return;
    this._queue.push({ id, name, replay: false, received: 0, skip: 0, ended: false });
    this.pump();
  }

  private played(): number[] {
    try {
      return JSON.parse(localStorage.getItem(PLAYED_KEY) ?? '[]');
    } catch {
      return [];
    }
  }

  private markPlayed(id: number) {
    try {
      localStorage.setItem(PLAYED_KEY, JSON.stringify([...this.played(), id].slice(-60)));
    } catch {}
  }

  // ---- Microphone ----

  private async openMic() {
    clearTimeout(this._micTimer);
    if (this._mic?.stream.active) return;
    this.setSession('play-and-record');
    const _audio = this._audio!;
    const _stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
    });
    this._worklet ??= _audio.audioWorklet.addModule('/app/voice-worklet.js');
    await this._worklet;
    if (_audio.state !== 'running') await _audio.resume();
    const _source = _audio.createMediaStreamSource(_stream);
    const _node = new AudioWorkletNode(_audio, 'voice-input', { numberOfOutputs: 1 });
    _node.port.onmessage = (event) => this._maker?.push(event.data);
    // It must be connected to run, but it puts out silence.
    _source.connect(_node).connect(_audio.destination);
    this._mic = { stream: _stream, source: _source, node: _node };
  }

  /** Kept for quick answers, so an iPhone does not ask for permission at every press. */
  private keepMicBriefly() {
    clearTimeout(this._micTimer);
    this._micTimer = setTimeout(() => this.releaseMic(), MIC_KEEP_MS);
  }

  private releaseMic() {
    clearTimeout(this._micTimer);
    if (!this._mic) return;
    this._mic.stream.getTracks().forEach((track) => track.stop());
    this._mic.source.disconnect();
    this._mic.node.disconnect();
    this._mic = null;
    this.setSession('playback');
  }

  private beginTalk() {
    const _codec = new Adpcm();
    this._asked = false;
    this._talking = true;
    this._maker = new FrameMaker(this._audio!.sampleRate, (samples) => {
      if (this._socket?.readyState === WebSocket.OPEN) this._socket.send(_codec.encode(samples));
      this.emit('onChange', { level: levelOf(samples) });
    });
    this.tell('talking');
  }

  private finishTalk() {
    this._talking = false;
    this._asked = false;
    this._maker = null;
    this.emit('onChange', { level: 0 });
    this.keepMicBriefly();
  }

  // ---- Connection ----

  private connect() {
    clearTimeout(this._retryTimer);
    if (this._socket || !this._token || document.visibilityState === 'hidden') return;
    if (!this._current) this.tell('connecting');
    const _socket = new WebSocket(`${this._server.replace(/^http/, 'ws')}/ws/walkie`);
    _socket.binaryType = 'arraybuffer';
    this._socket = _socket;
    _socket.onopen = () => this.send({ t: 'hello', token: this._token, deviceId: this._deviceId });
    _socket.onmessage = (event) => {
      if (this._socket !== _socket) return;
      if (typeof event.data === 'string') this.onControl(JSON.parse(event.data));
      else this.onVoice(event.data);
    };
    _socket.onclose = (event) => {
      if (this._socket !== _socket) return;
      this._socket = null;
      this._greeted = false;
      if (this._talking || this._asked) this.finishTalk();
      if (event.code === 4001) {
        this.clear();
        return this.tell('signedOut');
      }
      if (!this._current) this.tell('connecting', null, 'No connection to the family server.');
      this._retryTimer = setTimeout(() => this.connect(), Math.min(500 * 2 ** this._retries++, 12_000));
    };
  }

  private closeSocket() {
    clearTimeout(this._retryTimer);
    const _old = this._socket;
    this._socket = null;
    this._greeted = false;
    _old?.close();
  }

  private send(message: object) {
    if (this._socket?.readyState === WebSocket.OPEN) this._socket.send(JSON.stringify(message));
  }

  private onControl(message: { t: string; talkId?: number; name?: string; reason?: string }) {
    const _id = message.talkId ?? 0;
    const _name = message.name ?? 'A cousin';
    switch (message.t) {
      case 'ready':
        this._greeted = true;
        this._retries = 0;
        if (this._current && !this._current.ended) {
          // The line dropped mid-talk. The server starts over, so skip what was already played.
          this._current.skip = Math.max(this._current.skip, this._current.received);
          this._current.received = 0;
          this.send({ t: 'play', talkId: this._current.id });
        } else if (!this._current) {
          this.tell('ready');
          this.pump();
        }
        return;
      case 'talk':
        if (document.visibilityState === 'hidden') return;
        this.send({ t: 'ack', talkId: _id });
        if (this._enabled) this.enqueue(_id, _name);
        return this.announce();
      case 'talk_end':
      case 'gone':
        if (this._current?.id !== _id) return;
        this._current.ended = true;
        if (!this._playing) this.startPlaying();
        return this.checkDone();
      case 'granted':
        if (!this._asked) return this.send({ t: 'end' }); // Released before the answer came.
        return this.beginTalk();
      case 'busy':
        this.finishTalk();
        return this.tell('ready', null, `${_name} is talking. Wait for the end.`);
      case 'cut':
        this.finishTalk();
        return this.tell('ready', null, message.reason === 'limit' ? 'One minute is the limit. Press again to go on.' : null);
    }
  }

  private onVoice(data: ArrayBuffer) {
    const _talk = this._current;
    if (!_talk || data.byteLength !== 4 + FRAME_BYTES || new DataView(data).getUint32(0) !== _talk.id) return;
    this.watchForSilence(_talk);
    if (++_talk.received > _talk.skip) this.feed(this._decoder.decode(new Uint8Array(data, 4)));
  }

  // ---- Telling the app ----

  private tell(phase: WalkieState['phase'], talk: Talk | null = null, error: string | null = null) {
    this._state = { phase, name: talk?.name ?? null, talkId: talk?.id ?? null, error };
    this.emit('onChange', this.getState());
  }

  private announce() {
    this._state = { ...this._state, error: null };
    this.emit('onChange', this.getState());
  }
}

export default registerWebModule(WalkieEngineModule, 'WalkieEngine');
