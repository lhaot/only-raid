export const styles = {blade:'剑士',star:'星术师',tank:'誓卫',healer:'灵愈师'};
export type Job = keyof typeof styles | `custom-${number}`;
export const slots = {basic:'1　基础技', pulse:'2　职业技', limit:'4　极限技'};
export type OffensiveAction = keyof typeof slots;
export const skillEffects = {strike:'近战连击', bolt:'远程单体', burst:'近身爆发', heal:'全队治疗', revive:'全队复苏', taunt:'群体嘲讽＋自身减伤', guard:'全队减伤'};
export const attributes = {
  hp:['基础生命',1,99999,120], mana:['魔法上限',0,99999,100],
  regen:['每秒回魔',0,9999,5], attack:['攻击力',1,9999,100],
  defense:['防御力',0,9999,0], crit:['暴击率 %',0,100,12],
  speed:['移动速度 %',10,300,100], haste:['基础攻速 %',40,400,100],
  threat:['伤害仇恨 %',0,2000,100], gain:['极限积累 %',0,1000,100],
  dashes:['闪避充能',1,9,2], recharge:['充能秒数',0.1,60,1.55],
  dashDistance:['闪避距离 · 米',0.1,25,4.25], immunity:['闪避无敌 · 秒',0,10,0.3],
  potions:['药水数量',0,9,2], healing:['药水回复',1,99999,40],
} as const;
export type Stats = Record<keyof typeof attributes,number>;
export interface Ability {
  name:string; glyph:string; effect:keyof typeof skillEffects;
  range:number; cast:number; mobile:boolean; power:number; cost:number;
  cooldown:number; duration:number;
}
export interface Profession extends Stats {
  name:string;
  style:keyof typeof styles;
  actions:Record<OffensiveAction,Ability>;
}

export function targeted(skill: Ability) { return skill.effect === 'strike' || skill.effect === 'bolt'; }
export function jobHealth(job: Profession, base = 120) { return Math.max(1,Math.round(job.hp * base / 120)); }
const defaults = Object.fromEntries(Object.entries(attributes).map(([key,rule])=>[key,rule[3]])) as Stats;
function skill(name:string, glyph:string, effect:Ability['effect'], power:number, range:number, cooldown:number, cost=0, cast=0, mobile=true, duration=5):Ability {
  return {name,glyph,effect,power,range,cooldown,cost,cast,mobile,duration};
}

export const originals: Record<keyof typeof styles,Profession> = {
  blade:{...defaults,name:'剑士',style:'blade',actions:{
    basic:skill('三段斩','斩','strike',25,2.5,0.34),
    pulse:skill('以太爆发','环','burst',96,5.4,9,20,0.65),
    limit:skill('极限爆发','耀','burst',360,11,0),
  }},
  star:{...defaults,name:'星术师',style:'star',actions:{
    basic:skill('星辉箭','星','bolt',113,25,0,5,1.35,false),
    pulse:skill('彗星坠落','陨','bolt',96,25,9,25),
    limit:skill('天穹裂变','宙','bolt',360,25,0,0,1.8,false),
  }},
  tank:{...defaults,name:'誓卫',style:'tank',hp:168,threat:500,actions:{
    basic:skill('盾锋连击','盾','strike',20,2.5,0.34),
    pulse:skill('挑战','挑','taunt',50,0,9,20),
    limit:skill('不落壁垒','壁','guard',75,0,0,0,0,true,8),
  }},
  healer:{...defaults,name:'灵愈师',style:'healer',actions:{
    basic:skill('灵光','光','bolt',68,25,0,3,1.05,false),
    pulse:skill('春潮','愈','heal',50,0,9,25,1.2,false),
    limit:skill('万物新生','生','revive',9999,0,0,0,1.5),
  }},
};
export const jobs:Record<Job,Profession> = structuredClone(originals);
export const jobIds = () => Object.keys(jobs) as Job[];
export const actions = Object.keys(slots) as OffensiveAction[];
export const statKeys = Object.keys(attributes) as (keyof Stats)[];

export function validateJob(job:Profession) {
  function number(value:number,label:string,min:number,max:number) {
    if (!Number.isFinite(value) || value<min || value>max) throw Error(`${label}需为 ${min}–${max}`);
  }
  function name(value:string,max:number) {
    if (typeof value!=='string' || !value.trim() || value.length>max) throw Error(`名称或图标需为 1–${max} 字`);
  }
  name(job.name,12);
  if (!Object.hasOwn(styles,job.style)) throw Error('请选择职业外观');
  for (const key of statKeys) {
    const [label,min,max] = attributes[key];
    number(job[key],label,min,max);
    if (!['recharge','dashDistance','immunity'].includes(key) && !Number.isInteger(job[key])) throw Error(`${label}需为整数`);
  }
  for (const action of actions) {
    const ability = job.actions[action];
    const label = slots[action];
    name(ability.name,16); name(ability.glyph,2);
    if (!Object.hasOwn(skillEffects,ability.effect) || typeof ability.mobile!=='boolean') throw Error(`${label}效果无效`);
    const guard = ability.effect==='guard' || ability.effect==='taunt';
    number(ability.power,label+'威力',1,guard?95:99999);
    number(ability.cost,label+'耗魔',0,job.mana);
    number(ability.cast,label+'读条',0,60);
    number(ability.cooldown,label+'冷却',0,600);
    number(ability.duration,label+'持续',0.1,120);
    number(ability.range,label+'射程',targeted(ability) || ability.effect==='burst'?0.1:0,120);
    if (action==='basic' && ability.cast+ability.cooldown<0.1) throw Error('基础技读条与冷却合计至少 0.1 秒');
  }
}

const storageKey = 'only-raid:jobs:1';
export function restoreJobs() {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) ?? '{}');
    for (const [key,value] of Object.entries(saved)) {
      if (!Object.hasOwn(originals,key) && !/^custom-\d+$/.test(key)) continue;
      try { validateJob(value as Profession); jobs[key as Job] = value as Profession; } catch { continue; }
    }
  } catch { return; }
}
export function saveJob(id:Job,job:Profession) {
  validateJob(job);
  if (jobIds().some(key=>key!==id && jobs[key].name===job.name)) throw Error('已有同名职业，请更换名称');
  const copy = structuredClone(job);
  try { localStorage.setItem(storageKey,JSON.stringify({...jobs,[id]:copy})); }
  catch { throw Error('本地存储空间不足或不可用'); }
  jobs[id] = copy;
}
