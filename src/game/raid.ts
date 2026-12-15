import type { ZoneSpec } from './telegraph';

export type Point = { x: number; z: number };
export const effects = {damage:'范围伤害',stack:'集合分摊',spread:'点名分散',tower:'踩塔',tether:'拉断连线',push:'径向击退',mark:'易伤印记',relay:'接触传印'};
export const predicates = {marked:'有易伤印记',clean:'无易伤印记',passed:'队友持印',unpassed:'队友未持印',near:'距施法者 ≤ 米',far:'距施法者 ≥ 米',hp:'首领血量 ≤ %',time:'开战时间 ≥ 秒'};
export type Condition = {kind:keyof typeof predicates; value:number};
export type CastState = {marked:boolean; distance:number; hp:number; time:number; receiver?:Point; aggro?:Point};
export function enabled(part: Layer, state: CastState) {
  const test = ({kind,value}: Condition) => {
    switch (kind) {
      case 'marked': return state.marked;
      case 'clean': return !state.marked;
      case 'passed': return !!state.receiver;
      case 'unpassed': return !state.receiver;
      case 'near': return state.distance <= value;
      case 'far': return state.distance >= value;
      case 'hp': return state.hp <= value;
      case 'time': return state.time >= value;
    }
  };
  return !part.conditions.length || (part.any ? part.conditions.some(test) : part.conditions.every(test));
}
export interface Layer extends Point {
  effect: keyof typeof effects; people:number; push:number; seconds:number;
  conditions:Condition[]; any:boolean;
  shape: ZoneSpec['shape'];
  anchor: 'boss' | 'player' | 'fixed' | 'random' | 'nearPlayer' | 'nearBoss' | 'receiver' | 'aggro';
  warning: NonNullable<ZoneSpec['warning']>;
  drops: number; interval: number; spread: number;
  radius: number; inner: number; width: number; length: number;
  angle: number; aim: boolean; count: number; delay: number; damage: number;
}
export interface Skill { name: string; cast: number; layers: Layer[] }
export interface CastEvent { at:number; source:'boss'|'echo'; skill:number }
export interface Step { skill: number; wait: number; alternatives?: number[]; events?:CastEvent[] }
export interface Phase {
  trigger: 'hp' | 'time'; threshold: number; random: boolean; speed: number;
  noRepeat?: boolean;
  scale?: number;
  steps: Step[];
}
export interface BattleRules { interval:number; damage:number; allyHp:number; allyPower:number; patrol:number }
export interface Trap extends Point {radius:number; interval:number; windup:number; damage:number}
export function battleRules():BattleRules { return {interval:3,damage:10,allyHp:180,allyPower:12,patrol:2}; }
export interface Raid {
  version: 1; name: string; bossName: string; hp: number; playerHp: number;
  shape: 'round' | 'box'; width: number; depth: number; color: string;
  boss: Point; player: Point; skills: Skill[]; phases: Phase[];
  allies?: Point[];
  echo?: Point & {name:string; hp?:number};
  battle?:BattleRules;
  traps?:Trap[];
}

export function layer(overrides: Partial<Layer> = {}): Layer {
  return { shape: 'circle', anchor: 'boss', x: 0, z: 0, radius: 5, inner: 3,
    effect:'damage',people:2,push:6,seconds:10,conditions:[],any:false,
    warning: 'always', drops: 1, interval: 0, spread: 6,
    width: 3, length: 22, angle: 0, count: 1, aim: false, delay: 0, damage: 30, ...overrides };
}

export function readRaid(data: Raid) {
  for (const skill of data.skills) {
    skill.layers = skill.layers.map(part => layer(part));
  }
  validate(data);
  return data;
}

export function choices(step: Step) { return [step.skill, ...(step.alternatives ?? [])]; }

export function drawSkill(phase: Phase, cursor: number, last: number, random = Math.random) {
  const available = phase.steps.filter(step => !phase.noRepeat || choices(step).some(index => index !== last));
  const pool = available.length ? available : phase.steps;
  const step = phase.random ? pool[Math.floor(random() * pool.length)] : phase.steps[cursor % phase.steps.length];
  const skills = choices(step);
  const eligible = phase.noRepeat && skills.length > 1 ? skills.filter(index => index !== last) : skills;
  return { wait: step.wait, skill: eligible[Math.floor(random() * eligible.length)], events:step.events };
}

export function sequence(step: Pick<Step,'skill'|'events'>):CastEvent[] {
  return [{at:0,source:'boss',skill:step.skill}, ...[...step.events ?? []].sort((left,right)=>left.at-right.at)];
}

export function twinExample():Raid {
  const raid = example();
  raid.name = '双星交响'; raid.bossName = '日冕'; raid.playerHp = 360;
  raid.boss = {x:0,z:-3}; raid.echo = {name:'月弦',x:7,z:1};
  raid.allies = [{x:0,z:5},{x:-6,z:4}];
  raid.skills = [
    {name:'星火交接',cast:4,layers:[layer({effect:'relay',anchor:'player',radius:1.8,seconds:10,damage:50})]},
    {name:'月轮',cast:3,layers:[layer({radius:5.5})]},
    {name:'循印坠星',cast:2.4,layers:[layer({anchor:'receiver',radius:4}),layer({anchor:'player',radius:5,conditions:[{kind:'unpassed',value:0}]})]},
    {name:'日冕裂光',cast:2.8,layers:[layer({shape:'rect',count:4,width:3,aim:true})]},
    {name:'弦月回响',cast:2,layers:[layer({shape:'rect',width:3,aim:true})]},
  ];
  raid.phases = [{trigger:'hp',threshold:100,random:false,speed:0,steps:[
    {skill:0,wait:1,events:[{source:'echo',skill:1,at:0},{source:'echo',skill:2,at:4.5}]},
    {skill:3,wait:1,events:[{source:'echo',skill:4,at:0.6},{source:'echo',skill:4,at:2.9},{source:'boss',skill:3,at:4}]},
  ]}];
  return raid;
}

export function siegeExample():Raid {
  const raid = twinExample();
  raid.name = '双星前线'; raid.hp = 1800; raid.playerHp = 240;
  raid.echo!.hp = 1100;
  raid.battle = battleRules();
  raid.traps = [-1,1].map(sign=>({x:sign*5,z:4,radius:2.8,interval:8,windup:2,damage:16}));
  raid.allies = [{x:-3,z:1},{x:4,z:5}];
  raid.skills[0] = {name:'破阵 · 仇恨点名',cast:2.6,layers:[layer({anchor:'aggro',radius:3.6,damage:24})]};
  raid.skills[2] = {name:'追月 · 仇恨点名',cast:2,layers:[layer({anchor:'aggro',radius:3.4,damage:18})]};
  raid.phases[0].speed = 2;
  raid.phases[0].steps[0].events![0].at = 3;
  return raid;
}

export function example(): Raid {
  return { version: 1, name: '星环回廊', bossName: '星轨守望者', hp: 3600, playerHp: 150,
    shape: 'round', width: 30, depth: 26, color: '#66d9d0', boss: { x: 0, z: 0 }, player: { x: 0, z: 9 },
    skills: [
      { name: '星芒十字', cast: 2.6, layers: [layer({ shape: 'rect', count: 4, width: 3.5 }), layer({ radius: 4 })] },
      { name: '月蚀', cast: 2.2, layers: [layer({ shape: 'donut', inner: 6, radius: 24, damage: 45 })] },
      { name: '追星', cast: 1.6, layers: [layer({ anchor: 'player', radius: 4 }), layer({ shape: 'rect', aim: true, delay: 0.6 })] },
      { name: '八方裂隙', cast: 2, layers: [layer({ shape: 'rect', count: 8, angle: 22.5 })] },
    ], phases: [
      { trigger: 'hp', threshold: 100, random: false, speed: 0, steps: [0, 2, 1].map(skill => ({ skill, wait: 1 })) },
      { trigger: 'hp', threshold: 50, random: false, speed: 2, steps: [3, 2, 0, 1].map(skill => ({ skill, wait: 0.6 })) },
    ] };
}

export function meteorExample(): Raid {
  const raid = example();
  raid.name = '流星试验场';
  raid.skills.unshift({name:'错时星雨',cast:1.8,layers:[
    layer({anchor:'random', radius:2.7, drops:7, interval:0.2, damage:18}),
    layer({anchor:'player', radius:3, warning:'impact', damage:25}),
    layer({anchor:'boss', radius:4, warning:'hidden', damage:20}),
  ]});
  raid.phases = [{trigger:'hp',threshold:100,speed:0,random:false,noRepeat:true,steps:[
    {skill:0, wait:1}, {skill:1, alternatives:[2,4], wait:1.2}, {skill:3, wait:0.8},
  ]}];
  return raid;
}

export function partyExample(): Raid {
  const raid = example();
  raid.name = '共鸣演习场'; raid.playerHp = 300;
  raid.allies = [{x:-2,z:7},{x:2,z:7},{x:0,z:5.5}];
  raid.skills = [
    {name:'同辉 · 四人分摊',cast:3,layers:[layer({effect:'stack',anchor:'player',radius:4,people:4,damage:60})]},
    {name:'离星 · 分散',cast:3,layers:[layer({effect:'spread',anchor:'player',radius:4})]},
    {name:'牵星 · 拉断',cast:3,layers:[layer({effect:'tether',radius:11})]},
    {name:'落星 · 踩塔',cast:3,layers:[layer({effect:'tower',anchor:'fixed',x:5,z:6,people:1,radius:2.4})]},
    {name:'潮涌 · 击退',cast:2,layers:[layer({effect:'push',radius:16,push:5,damage:0})]},
    {name:'蚀痕 · 易伤',cast:2,layers:[layer({effect:'mark',radius:16,damage:0,seconds:9})]},
    {name:'蚀痕 · 追击',cast:2,layers:[layer({anchor:'player',radius:3,conditions:[{kind:'marked',value:0},{kind:'time',value:10}]})]},
  ];
  const steps = (indices:number[]) => indices.map(skill => ({skill,wait:0.8}));
  raid.phases = [{trigger:'hp',threshold:100,speed:0,random:false,steps:steps([0,1,2,3,4])},
    {trigger:'time',threshold:17,speed:0,random:false,scale:80,steps:steps([5,6,3,0,1,4])}];
  return raid;
}

export function phaseArena(base:Raid, phase:Phase) {
  const factor = (phase.scale ?? 100) / 100;
  const arena = {...base,width:base.width * factor,depth:base.depth * factor};
  arena.allies = base.allies?.map(pos => ({x:pos.x * factor,z:pos.z * factor}));
  if (base.echo) arena.echo = {...base.echo,x:base.echo.x*factor,z:base.echo.z*factor};
  arena.traps = base.traps?.map(trap=>({...trap,x:trap.x*factor,z:trap.z*factor}));
  return arena;
}

export function constrain(raid: Raid, point: Point, margin: number) {
  const half = raid.width / 2 - margin;
  if (raid.shape === 'round') {
    const scale = half / Math.max(half, Math.hypot(point.x, point.z));
    point.x *= scale;
    point.z *= scale;
  } else {
    const depth = raid.depth / 2 - margin;
    point.x = Math.max(-half, Math.min(half, point.x));
    point.z = Math.max(-depth, Math.min(depth, point.z));
  }
}

export function randomAnchor(part: Layer) {
  return part.anchor === 'random' || part.anchor === 'nearPlayer' || part.anchor === 'nearBoss';
}

function landing(part: Layer, boss: Point, player: Point, arena: Raid, random: () => number) {
  if (part.anchor === 'fixed') return part;
  if (part.anchor === 'boss') return boss;
  if (part.anchor === 'player') return player;
  const whole = part.anchor === 'random';
  if (whole && arena.shape === 'box') return {x:(random() - 0.5) * arena.width, z:(random() - 0.5) * arena.depth};
  const center = whole ? {x:0,z:0} : part.anchor === 'nearBoss' ? boss : player;
  const half = arena.width / 2;
  for (let attempt = 0; attempt < 64; attempt++) {
    const angle = random() * Math.PI * 2;
    const radius = Math.sqrt(random()) * (whole ? half : Math.min(part.spread, Math.hypot(arena.width, arena.depth)));
    const x = center.x + Math.sin(angle) * radius, z = center.z + Math.cos(angle) * radius;
    if (arena.shape === 'round' ? Math.hypot(x, z) <= half : Math.abs(x) <= half && Math.abs(z) <= arena.depth / 2) return {x,z};
  }
  return center;
}

export function zonesFor(skill: Skill, boss: Point, player: Point, arena: Raid, random = Math.random, state?:CastState): ZoneSpec[] {
  return skill.layers.filter(part => !state || (enabled(part,state) && (part.anchor !== 'receiver' || state.receiver))).flatMap(part => Array.from({length: randomAnchor(part) ? Math.min(16, part.drops) : 1}, (_, drop) => {
    const target = state?.aggro ?? player;
    const origin = part.anchor === 'aggro' ? target : part.anchor === 'receiver' ? state?.receiver ?? arena.allies?.[0] ?? player : landing(part, boss, player, arena, random);
    const heading = part.aim ? Math.atan2(target.x - origin.x, target.z - origin.z) : 0;
    return Array.from({ length: part.shape === 'rect' ? Math.min(16, part.count) : 1 }, (_, index) => ({
      shape: part.shape, x: origin.x, z: origin.z, radius: part.radius, inner: part.inner, outer: part.radius,
      effect:part.effect,people:part.people,push:part.push,seconds:part.seconds,
      width: part.width, length: part.length, angle: heading + (part.angle + index * 360 / part.count) * Math.PI / 180,
      windup: skill.cast, delay: part.delay + drop * part.interval, damage: part.damage, label: skill.name, warning: part.warning,
    }));
  }).flat());
}

export function validate(raid: Raid) {
  const check = (valid: boolean, message = '副本格式或参数超出范围') => { if (!valid) throw Error(message); };
  const num = (value: number, min: number, max: number) => check(Number.isFinite(value) && value >= min && value <= max);
  const list = (items: unknown[], max: number) => check(Array.isArray(items) && items.length > 0 && items.length <= max, `列表需包含 1–${max} 项`);
  const name = (text: string) => check(typeof text === 'string' && !!text.trim() && text.length <= 32, '名称需为 1–32 个字');
  const point = (pos: Point) => { num(pos.x, -60, 60); num(pos.z, -60, 60); };
  check(raid.version === 1 && ['round', 'box'].includes(raid.shape) && typeof raid.color === 'string' && /^#[a-f\d]{6}$/i.test(raid.color));
  name(raid.name); name(raid.bossName); num(raid.hp, 1, 999999); num(raid.playerHp, 1, 99999);
  num(raid.width, 16, 60); num(raid.depth, 16, 60);
  check(raid.allies === undefined || (Array.isArray(raid.allies) && raid.allies.length <= 7),'最多 7 位模拟队友');
  if (raid.echo !== undefined) {
    name(raid.echo.name);
    if (raid.echo.hp !== undefined) num(raid.echo.hp,0,999999);
  }
  if (raid.battle !== undefined) {
    const rules = raid.battle;
    num(rules.interval,1,60); num(rules.damage,0,9999); num(rules.allyHp,1,99999); num(rules.allyPower,0,9999); num(rules.patrol,0,20);
  }
  check(raid.traps === undefined || (Array.isArray(raid.traps) && raid.traps.length<=12),'最多 12 个机关');
  for (const trap of raid.traps ?? []) {
    num(trap.radius,0.5,60); num(trap.interval,1,120); num(trap.windup,0.2,trap.interval); num(trap.damage,0,99999);
  }
  for (const pos of [raid.boss, raid.player,...raid.allies ?? [],...raid.echo ? [raid.echo] : [],...raid.traps ?? []]) {
    point(pos);
    const copy = { ...pos };
    constrain(raid, copy, pos === raid.boss || pos === raid.echo ? 2.2 : 0.55);
    check(Math.hypot(copy.x - pos.x, copy.z - pos.z) < 0.001, '出生点越界，请拖回场内');
  }
  check(Math.hypot(raid.player.x - raid.boss.x, raid.player.z - raid.boss.z) >= 2.7, '出生点相距至少 2.7 米');
  list(raid.skills, 64); list(raid.phases, 16);
  for (const skill of raid.skills) {
    name(skill.name); num(skill.cast, 0.2, 60); list(skill.layers, 12);
    let total = 0;
    for (const part of skill.layers) {
      point(part);
      check(Object.hasOwn(effects,part.effect) && typeof part.effect === 'string','无效机制');
      check(part.effect === 'damage' || part.effect === 'mark' || part.shape === 'circle','该机制仅支持圆形');
      if (part.effect === 'stack' || part.effect === 'spread') check(part.anchor === 'player','分摊和分散需定位玩家');
      if (part.effect === 'relay' || part.anchor === 'receiver') check(!!raid.allies?.length && (part.effect !== 'relay' || part.anchor === 'player'),'传印需定位玩家并放置模拟队友');
      if (part.effect === 'tether') check(part.anchor !== 'player' && part.anchor !== 'aggro','连线不能定位玩家或仇恨目标');
      check(Number.isInteger(part.people) && part.people >= 1 && part.people <= 8,'人数需为 1–8');
      num(part.push,0.1,60); num(part.seconds,0.1,600);
      check(Array.isArray(part.conditions) && part.conditions.length <= 8 && typeof part.any === 'boolean','条件最多 8 项');
      for (const rule of part.conditions) {
        check(typeof rule.kind === 'string' && Object.hasOwn(predicates,rule.kind),'未知条件');
        num(rule.value,0,rule.kind === 'time' ? 3600 : 100);
      }
      check(['circle', 'rect', 'donut'].includes(part.shape) && ['boss', 'player', 'fixed', 'random', 'nearBoss', 'nearPlayer','receiver','aggro'].includes(part.anchor) && typeof part.aim === 'boolean');
      check(['always', 'impact', 'hidden'].includes(part.warning), '无效的范围提示模式');
      check(Number.isInteger(part.drops) && part.drops >= 1 && part.drops <= 16, '随机落点数应为 1–16 的整数');
      num(part.spread, 0.1, 60); num(part.interval, 0, 10);
      total += (randomAnchor(part) ? part.drops : 1) * (part.shape === 'rect' ? part.count : 1);
      check(total <= 192, '单次技能最多展开 192 个范围');
      num(part.radius, 0.5, 100); num(part.inner, 0, 99);
      check(part.shape !== 'donut' || part.inner < part.radius, '内半径必须小于外半径');
      num(part.width, 0.2, 100); num(part.length, 0.2, 100); num(part.count, 1, 16);
      check(Number.isInteger(part.count)); num(part.angle, -360, 360); num(part.delay, 0, 30); num(part.damage, 0, 99999);
    }
  }
  for (const phase of raid.phases) {
    if (phase.scale !== undefined) num(phase.scale,50,100);
    check(phase.noRepeat === undefined || typeof phase.noRepeat === 'boolean');
    check(['hp', 'time'].includes(phase.trigger) && typeof phase.random === 'boolean');
    num(phase.threshold, 0, phase.trigger === 'hp' ? 100 : 3600); num(phase.speed, 0, 12); list(phase.steps, 64);
    for (const step of phase.steps) {
      check(step.events === undefined || (Array.isArray(step.events) && step.events.length <= 8),'每步最多追加 8 个事件');
      for (const event of step.events ?? []) {
        check(event.source === 'boss' || (event.source === 'echo' && !!raid.echo),'协战事件需要协战首领');
        check(Number.isInteger(event.skill) && !!raid.skills[event.skill],'事件技能不存在');
        num(event.at,0,120);
      }
      check(step.alternatives === undefined || (Array.isArray(step.alternatives) && step.alternatives.length < 64));
      const pool = choices(step);
      check(new Set(pool).size === pool.length && pool.every(index => Number.isInteger(index) && !!raid.skills[index]), '候选技能重复或不存在');
      num(step.wait, 0, 60);
    }
  }
}
