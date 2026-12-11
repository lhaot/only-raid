import type { PlayerStats, TrialModifier } from './types';
import { shuffle } from './util';

export type UpgradeRarity = 'common' | 'rare' | 'epic';

export interface Upgrade {
  id: string;
  name: string;
  cn: string;
  desc: string;
  glyph: string;
  rarity: UpgradeRarity;
  apply(stats: PlayerStats): void;
}

export const UPGRADES: Upgrade[] = [
  {
    id: 'keen_edge',
    name: 'KEEN EDGE',
    cn: '锋锐',
    desc: '普通攻击伤害 +22%',
    glyph: '刃',
    rarity: 'common',
    apply: (s) => {
      s.basicMult += 0.22;
    },
  },
  {
    id: 'overcharge',
    name: 'OVERCHARGE',
    cn: '超载',
    desc: '技能与极限技伤害 +30%',
    glyph: '雷',
    rarity: 'common',
    apply: (s) => {
      s.skillMult += 0.3;
    },
  },
  {
    id: 'swift_blade',
    name: 'SWIFT BLADE',
    cn: '疾刃',
    desc: '攻击速度 +18%',
    glyph: '迅',
    rarity: 'common',
    apply: (s) => {
      s.attackSpeed += 0.18;
    },
  },
  {
    id: 'fleetfoot',
    name: 'FLEETFOOT',
    cn: '疾步',
    desc: '移动速度 +9%',
    glyph: '步',
    rarity: 'common',
    apply: (s) => {
      s.moveMult += 0.09;
    },
  },
  {
    id: 'vitality',
    name: 'VITALITY',
    cn: '生机',
    desc: '最大生命 +30，并立即回满',
    glyph: '命',
    rarity: 'rare',
    apply: (s) => {
      s.maxHp += 30;
    },
  },
  {
    id: 'blink_step',
    name: 'BLINK STEP',
    cn: '瞬步',
    desc: '闪避次数 +1',
    glyph: '影',
    rarity: 'rare',
    apply: (s) => {
      s.dashMax += 1;
    },
  },
  {
    id: 'aether_flow',
    name: 'AETHER FLOW',
    cn: '以太回流',
    desc: 'E 技能冷却 -22%',
    glyph: '环',
    rarity: 'rare',
    apply: (s) => {
      s.skillCdMult *= 0.78;
    },
  },
  {
    id: 'limit_spark',
    name: 'LIMIT SPARK',
    cn: '极限火花',
    desc: '极限技积累 +45%',
    glyph: '耀',
    rarity: 'rare',
    apply: (s) => {
      s.limitGainMult += 0.45;
    },
  },
  {
    id: 'siphon',
    name: 'SIPHON',
    cn: '汲血',
    desc: '造成伤害的 3.5% 转化为生命',
    glyph: '噬',
    rarity: 'rare',
    apply: (s) => {
      s.lifesteal += 0.035;
    },
  },
  {
    id: 'quickstep',
    name: 'QUICKSTEP',
    cn: '轻身',
    desc: '闪避充能速度 +25%',
    glyph: '风',
    rarity: 'common',
    apply: (s) => {
      s.dashRecharge *= 0.75;
    },
  },
  {
    id: 'bulwark',
    name: 'BULWARK',
    cn: '壁垒',
    desc: '受到伤害 -18%',
    glyph: '壁',
    rarity: 'rare',
    apply: (s) => {
      s.guard += 0.18;
    },
  },
  {
    id: 'mend',
    name: 'MEND',
    cn: '修补',
    desc: '药水 +1，治疗量 +10',
    glyph: '药',
    rarity: 'common',
    apply: (s) => {
      s.potionMax += 1;
      s.potionHeal += 10;
    },
  },
  {
    id: 'executioner',
    name: 'EXECUTIONER',
    cn: '处刑',
    desc: '对生命低于 30% 的守望者伤害 +35%',
    glyph: '斩',
    rarity: 'epic',
    apply: (s) => {
      s.executeBonus += 0.35;
    },
  },
  {
    id: 'pulse_guard',
    name: 'PULSE GUARD',
    cn: '脉冲护体',
    desc: 'E 技能命中后获得 0.6 秒无敌',
    glyph: '盾',
    rarity: 'epic',
    apply: (s) => {
      s.pulseIframes += 0.6;
    },
  },
];

export function rollUpgrades(count = 3): Upgrade[] {
  return shuffle(UPGRADES).slice(0, Math.min(count, UPGRADES.length));
}

export function rollModifier(tier: number): TrialModifier | null {
  if (tier <= 1) return null;
  const pool: TrialModifier[] = [
    { id: 'overclock', name: 'OVERCLOCK', cn: '过载', desc: '双方伤害 +15%' },
    { id: 'frenzy', name: 'FRENZY', cn: '狂乱', desc: '守望者生命 -15%，出招 +10%' },
    { id: 'glass', name: 'GLASS', cn: '琉璃', desc: '你的生命 -20，移速 +12%' },
  ];
  return shuffle(pool)[0] ?? null;
}
