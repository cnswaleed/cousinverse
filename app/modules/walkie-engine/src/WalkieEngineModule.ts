import { NativeModule, requireNativeModule } from 'expo';
import type { PhoneSetup, WalkieEvents, WalkieState } from './WalkieEngine.types';

declare class WalkieEngineModule extends NativeModule<WalkieEvents> {
  getState(): WalkieState;
  configure(server: string, token: string, deviceId: string): void;
  clear(): void;
  setEnabled(value: boolean): void;
  setLoud(value: boolean): void;
  startTalking(): void;
  stopTalking(): void;
  replay(talkId: number, name: string): void;
  stopPlaying(): void;
  takeTab(): string | null;
  phoneSetup(): PhoneSetup;
  openBatterySettings(): boolean;
  openAutostartSettings(): boolean;
  askMicrophone(): Promise<boolean>;
  askNotifications(): Promise<boolean>;
}

export default requireNativeModule<WalkieEngineModule>('WalkieEngine');
