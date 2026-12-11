import './audio-controller.js';

export interface GameAudioState {
  muted: boolean;
  volume: number;
}

interface SummerAudioWindow extends Window {
  __summerGameAudioInstalled?: boolean;
  __summerGameAudioState?: GameAudioState;
  __summerSetGameAudio?: (muted: boolean, volume: number) => GameAudioState;
}

export function clampGameAudioVolume(volume: number): number {
  if (!Number.isFinite(volume)) {
    return 1.0;
  }
  return Math.max(0.0, Math.min(1.0, volume));
}

export function effectiveGameAudioGain(muted: boolean, volume: number): number {
  const clamped = clampGameAudioVolume(volume);
  if (muted || clamped <= 0.001) {
    return 0.0;
  }
  return clamped;
}

let localState: GameAudioState = { muted: false, volume: 1 };

export function installGameAudioController(): void {
  if (typeof window !== 'undefined') {
    const host = globalThis as typeof globalThis & {
      __summerInstallGameAudio: (win: SummerAudioWindow) => void;
    };
    host.__summerInstallGameAudio(window);
  }
}

export function setGameAudio(muted: boolean, volume: number): GameAudioState {
  const next = { muted: Boolean(muted), volume: clampGameAudioVolume(volume) };
  localState = next;
  if (typeof window === 'undefined') return { ...next };
  const win = window as SummerAudioWindow;
  if (win.__summerSetGameAudio) return win.__summerSetGameAudio(next.muted, next.volume);
  win.__summerGameAudioState = next;
  return { ...next };
}

export function getGameAudioState(): GameAudioState {
  const win = typeof window !== 'undefined' ? window as SummerAudioWindow : null;
  return { ...(win?.__summerGameAudioState ?? localState) };
}
