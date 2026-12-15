import type { CombatApi } from './types';
import type { Boss } from './boss';
import { randRange, shuffle } from './util';

export interface Mechanic {
  id: string;
  name: string;
  cn: string;
  castTime: number;
  minPhase: 1 | 2;
  start(api: CombatApi, boss: Boss): void;
}

function angleToPlayer(api: CombatApi, boss: Boss): number {
  return Math.atan2(
    api.player.position.x - boss.position.x,
    api.player.position.z - boss.position.z,
  );
}

const MECHANICS: Mechanic[] = [
  {
    id: 'rend',
    name: 'RENDING ARC',
    cn: '裂空斩',
    castTime: 1,
    minPhase: 1,
    start(api, boss) {
      const angle = angleToPlayer(api, boss);
      api.zones.add({
        shape: 'rect',
        x: boss.position.x,
        z: boss.position.z,
        angle,
        length: 24,
        width: 2.7,
        windup: this.castTime,
        damage: 22,
        label: 'rend',
      });
    },
  },
  {
    id: 'well',
    name: 'GRAVITY WELL',
    cn: '重力井',
    castTime: 1.15,
    minPhase: 1,
    start(api) {
      api.audio.playSfx('mark');
      for (let i = 0; i < 4; i++) {
        api.schedule(i * 0.34, () => {
          const p = api.player.position;
          api.zones.add({
            shape: 'circle',
            x: p.x,
            z: p.z,
            radius: 2.35,
            windup: this.castTime,
            damage: 17,
            label: 'well',
          });
        });
      }
    },
  },
  {
    id: 'hollow',
    name: 'HOLLOW RING',
    cn: '空心环',
    castTime: 1.35,
    minPhase: 1,
    start(api, boss) {
      api.zones.add({
        shape: 'donut',
        x: boss.position.x,
        z: boss.position.z,
        inner: 4.6,
        outer: 14.5,
        windup: this.castTime,
        damage: 26,
        label: 'hollow',
      });
    },
  },
  {
    id: 'crush',
    name: 'CRUSHING VERDICT',
    cn: '裁决重击',
    castTime: 0.9,
    minPhase: 1,
    start(api) {
      const p = api.player.position;
      api.zones.add({
        shape: 'circle',
        x: p.x,
        z: p.z,
        radius: 3.5,
        windup: this.castTime,
        damage: 38,
        color: 'doom',
        label: 'crush',
      });
    },
  },
  {
    id: 'sever',
    name: 'SEVER',
    cn: '斥离',
    castTime: 2.5,
    minPhase: 1,
    start(api) {
      api.startMark('sever', this.castTime);
    },
  },
  {
    id: 'bind',
    name: 'BIND',
    cn: '牵引',
    castTime: 2.5,
    minPhase: 1,
    start(api) {
      api.startMark('bind', this.castTime);
    },
  },
  {
    id: 'orbit',
    name: 'ORBIT LANCE',
    cn: '环轨射线',
    castTime: 0.95,
    minPhase: 1,
    start(api, boss) {
      const start = angleToPlayer(api, boss) + 1.55;
      const dir = Math.random() < 0.5 ? 1 : -1;
      for (let i = 0; i < 2; i++) {
        const from = start + i * Math.PI;
        api.zones.add({
          shape: 'rect',
          x: boss.position.x,
          z: boss.position.z,
          angle: from,
          length: 22,
          width: 1.55,
          windup: this.castTime,
          damage: 26,
          sweep: { duration: 2.35, toAngle: from + dir * 2.6 },
          label: 'orbit',
        });
      }
    },
  },
  {
    id: 'rain',
    name: 'SHARD RAIN',
    cn: '碎晶雨',
    castTime: 1.15,
    minPhase: 2,
    start(api) {
      const p = api.player.position;
      for (let i = 0; i < 12; i++) {
        let x: number;
        let z: number;
        if (i < 4) {
          const a = Math.random() * Math.PI * 2;
          const r = randRange(1.2, 5.2);
          x = p.x + Math.sin(a) * r;
          z = p.z + Math.cos(a) * r;
        } else {
          const a = Math.random() * Math.PI * 2;
          const r = Math.sqrt(Math.random()) * (api.arenaRadius - 2.2);
          x = Math.sin(a) * r;
          z = Math.cos(a) * r;
        }
        api.zones.add({
          shape: 'circle',
          x,
          z,
          radius: 1.95,
          delay: i * 0.085,
          windup: this.castTime,
          damage: 15,
          label: 'rain',
        });
      }
    },
  },
  {
    id: 'cross',
    name: 'CROSS JUDGEMENT',
    cn: '十字裁决',
    castTime: 1.15,
    minPhase: 2,
    start(api, boss) {
      const base = angleToPlayer(api, boss);
      for (let i = 0; i < 4; i++) {
        api.zones.add({
          shape: 'rect',
          x: boss.position.x,
          z: boss.position.z,
          angle: base + (i * Math.PI) / 2,
          length: 24,
          width: 2.2,
          windup: this.castTime,
          damage: 23,
          label: 'cross',
        });
      }
    },
  },
  {
    id: 'collapse',
    name: 'COLLAPSE',
    cn: '坍缩',
    castTime: 1.5,
    minPhase: 2,
    start(api, boss) {
      api.zones.add({
        shape: 'circle',
        x: boss.position.x,
        z: boss.position.z,
        radius: 8.2,
        windup: this.castTime,
        damage: 30,
        color: 'doom',
        label: 'collapse',
      });
    },
  },
  {
    id: 'pursuit',
    name: 'PURSUIT',
    cn: '追猎',
    castTime: 0.55,
    minPhase: 2,
    start(api, boss) {
      for (let i = 0; i < 3; i++) {
        api.schedule(i * 0.62, () => {
          const angle = angleToPlayer(api, boss);
          api.zones.add({
            shape: 'rect',
            x: boss.position.x,
            z: boss.position.z,
            angle,
            length: 24,
            width: 2.0,
            windup: this.castTime,
            damage: 19,
            label: 'pursuit',
          });
        });
      }
    },
  },
];

export function buildMechanicQueue(phase: 1 | 2): Mechanic[] {
  const pool = MECHANICS.filter((m) => m.minPhase <= phase);
  const queue = shuffle(pool);
  const extra = shuffle(pool);
  return queue.concat(extra);
}

export function allMechanics(): readonly Mechanic[] {
  return MECHANICS;
}
