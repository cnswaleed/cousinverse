export type WalkiePhase = 'offline' | 'connecting' | 'ready' | 'requesting' | 'talking' | 'receiving' | 'signedOut';

export type WalkieState = {
  phase: WalkiePhase;
  /** Who is talking, while receiving. */
  name?: string | null;
  talkId?: number | null;
  error?: string | null;
  /** True when a push can wake this phone with the app closed. */
  pushReady?: boolean;
  /** Browser only: sound starts after the first touch. */
  needsTap?: boolean;
};

export type WalkieChange = Partial<WalkieState> & { level?: number };

export type PhoneSetup = { batteryFree: boolean; maker: string; needsAutostart: boolean };

export type WalkieEvents = { onChange: (change: WalkieChange) => void };
