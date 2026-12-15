import type * as THREE from 'three';
import type { Fx } from './fx';
import type { InputSnapshot } from './input';
import type { UI } from './ui';
import type { AudioEngine } from './audio';
import type { ZoneManager } from './telegraph';
import type { Player } from './player';
import type { Boss } from './boss';
import type { Game } from './game';

export interface PlayerStats {
  maxHp: number;
  moveMult: number;
  basicMult: number;
  skillMult: number;
  attackSpeed: number;
  dashMax: number;
  dashRecharge: number;
  skillCdMult: number;
  limitGainMult: number;
  potionMax: number;
  potionHeal: number;
  guard: number;
  lifesteal: number;
  executeBonus: number;
  pulseIframes: number;
}

export function baseStats(): PlayerStats {
  return {
    maxHp: 120,
    moveMult: 1,
    basicMult: 1,
    skillMult: 1,
    attackSpeed: 1,
    dashMax: 2,
    dashRecharge: 1.55,
    skillCdMult: 1,
    limitGainMult: 1,
    potionMax: 2,
    potionHeal: 40,
    guard: 0,
    lifesteal: 0,
    executeBonus: 0,
    pulseIframes: 0,
  };
}

export interface TrialModifier {
  id: 'overclock' | 'frenzy' | 'glass';
  name: string;
  cn: string;
  desc: string;
}

export interface CombatApi {
  readonly enemy: Pick<Boss,'position'|'radius'|'alive'|'invulnerable'>;
  readonly battle: import('./battle').Battle;
  aggro(source:number): import('./raid').Point;
  damageAlly(index:number,amount:number):void;
  healParty(amount:number,revive:boolean):void;
  vulnerability:number;
  resizeArena(phase:number):void;
  raid: import('./raid').Raid | null;
  readonly fx: Fx;
  readonly ui: UI;
  readonly audio: AudioEngine;
  readonly zones: ZoneManager;
  readonly player: Player;
  readonly boss: Boss;
  readonly targetSelected: boolean;
  readonly stats: PlayerStats;
  readonly scene: THREE.Scene;
  readonly camera: THREE.PerspectiveCamera;
  /** Multiplier applied to all boss telegraph windups (>1 = faster). */
  readonly pace: number;
  /** Global simulation clock (seconds since fight start). */
  readonly fightTime: number;
  arenaRadius: number;
  addShake(amount: number): void;
  damageBoss(amount: number, kind: 'basic' | 'skill' | 'limit'): void;
  damagePlayer(amount: number, label: string): void;
  gainLimit(amount: number): void;
  healPlayer(amount: number): void;
  toast(title: string, cn?: string, duration?: number): void;
  schedule(delay: number, fn: () => void): void;
  startMark(kind: 'sever' | 'bind', duration: number): void;
  slowmo(scale: number, duration: number): void;
  playerDied(): void;
}

export type { InputSnapshot, Game };
