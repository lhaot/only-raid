import { constrain, drawSkill, phaseArena, sequence, zonesFor, type CastEvent, type Point, type Raid } from '../src/game/raid.ts';
import { jobHealth, targeted, type OffensiveAction, type Profession } from '../src/game/jobs.ts';
import type { ZoneSpec } from '../src/game/telegraph.ts';
import type { BossCast } from '../src/game/boss.ts';

export type Member = {name:string; job:Profession};
export type Controls = {x:number; z:number; facing:number|null; target:number; action?:OffensiveAction; dash?:boolean; potion?:boolean};
export type Hazard = ZoneSpec & {id:number; age:number; victim:number};
const dt = 0.05;
const distance = (first:Point,second:Point)=>Math.hypot(first.x-second.x,first.z-second.z);
const idle = ():Controls=>({x:0,z:0,facing:null,target:-1});
function spawn(raid:Raid,job:Profession,index:number,count:number) {
  const hp = jobHealth(job,raid.playerHp);
  const position = {x:raid.player.x+(index-(count-1)/2)*1.6,z:raid.player.z};
  constrain(raid,position,0.55);
  return {...position,hp,maxHp:hp,mana:job.mana,limit:0,attackCd:0,skillCd:0,limitCd:0,potionCd:0,
    potions:job.potions,dashReady:job.dashes,dashRecharge:0,immune:0,guard:0,guardUntil:0,mark:0,
    facing:Math.atan2(raid.boss.x-position.x,raid.boss.z-position.z),threat:[1,1],combo:0,lastHit:-5,
    cast:null as null|{action:OffensiveAction;duration:number;elapsed:number;target:number},
    effect:'',serial:0,hint:'',hintUntil:0};
}
type Actor = ReturnType<typeof spawn>;

function inside(zone:Hazard,player:Point) {
  const radius = zone.radius ?? 0;
  if (zone.shape==='circle') return distance(zone,player)<=radius+0.35;
  if (zone.shape==='donut') return distance(zone,player)>=(zone.inner ?? 0)-0.3 && distance(zone,player)<=radius+0.3;
  const angle = zone.angle ?? 0, dx=player.x-zone.x, dz=player.z-zone.z;
  const along = dx*Math.sin(angle)+dz*Math.cos(angle);
  return along>=-0.3 && along<=(zone.length ?? 0) && Math.abs(dx*Math.cos(angle)-dz*Math.sin(angle))<=(zone.width ?? 0)/2+0.35;
}

export class Match {
  base:Raid;
  arena:Raid;
  members:Member[];
  players:Actor[];
  inputs:Controls[];
  lastInput:number[];
  bosses:{x:number;z:number;hp:number;maxHp:number;next:number;leader:number}[];
  clock=0;
  phase=1;
  result='';
  zones:Hazard[]=[];
  casts:BossCast[]=[];
  private events:CastEvent[]=[];
  private cursor=0;
  private last=-1;
  private id=0;
  private trapTimes:number[];
  private forced=-1;
  private forcedUntil=0;
  private partyGuard=0;
  private guardUntil=0;
  private receiver=-1;
  private relayUntil=0;

  constructor(raid:Raid,members:Member[]) {
    this.base=raid; this.members=members;
    this.arena=phaseArena(raid,raid.phases[0]);
    this.players=members.map(({job},index)=>spawn(this.arena,job,index,members.length));
    this.inputs=members.map(idle);this.lastInput=members.map(()=>0);
    this.bosses=[raid.boss,this.arena.echo ?? raid.boss].map((point,index)=>{
      const hp=index ? raid.echo?.hp ?? 0 : raid.hp;
      return {x:point.x,z:point.z,hp,maxHp:hp,next:(raid.battle?.interval ?? 4)+index*0.8,leader:0};
    });
    this.trapTimes=raid.traps?.map(trap=>trap.interval-trap.windup) ?? [];
    this.place();
  }

  input(index:number,command:Controls) {
    if (!Number.isFinite(command.x)||!Number.isFinite(command.z)||!(command.facing===null||Number.isFinite(command.facing))) return;
    const old=this.inputs[index];
    this.inputs[index]={x:Math.min(1,Math.max(-1,command.x)),z:Math.min(1,Math.max(-1,command.z)),facing:command.facing,
      target:command.target===0||command.target===1?command.target:-1,
      action:['basic','pulse','limit'].includes(command.action ?? '') ? command.action : old.action,
      dash:command.dash===true||old.dash,potion:command.potion===true||old.potion};
    this.lastInput[index]=this.clock;
  }

  private place() {
    constrain(this.arena,this.bosses[0],2.2);
    if(this.arena.echo) {this.bosses[1].x=this.arena.echo.x;this.bosses[1].z=this.arena.echo.z;}
    for(const actor of this.players) {
      for(const [index,boss] of this.bosses.entries()) {
        const gap=distance(boss,actor), minimum=index?2.4:2.65;
        if(!boss.hp||gap>=minimum) continue;
        const angle=Math.atan2(actor.x-boss.x,actor.z-boss.z);
        actor.x=boss.x+minimum*Math.sin(angle);actor.z=boss.z+minimum*Math.cos(angle);
      }
      constrain(this.arena,actor,0.55);
    }
  }

  private hint(actor:Actor,text:string) {actor.hint=text;actor.hintUntil=this.clock+1;}
  private gain(index:number,amount:number) {
    const actor=this.players[index];
    actor.limit=Math.min(100,actor.limit+amount*this.members[index].job.gain/100);
  }
  private harm(index:number,amount:number) {
    const actor=this.players[index];
    if (!actor.hp||actor.immune>this.clock||!amount) return;
    const guard=Math.max(this.guardUntil>this.clock?this.partyGuard:0,actor.guardUntil>this.clock?actor.guard:0);
    const damage=amount*(actor.mark>this.clock?1.5:1)*(1-guard)*100/(100+this.members[index].job.defense);
    actor.hp=Math.max(0,actor.hp-Math.max(1,damage));
    actor.immune=this.clock+0.18;this.gain(index,6);
    if(!actor.hp) {actor.cast=null;actor.threat=[0,0];}
  }

  private move(actor:Actor,index:number) {
    if(!actor.hp) return;
    const job=this.members[index].job;
    if(this.clock-this.lastInput[index]>0.45) this.inputs[index]=idle();
    const input=this.inputs[index];
    const {action,dash,potion,target}=input;
    input.action=undefined;input.dash=input.potion=false;
    actor.mana=Math.min(job.mana,actor.mana+job.regen*dt);
    for(const key of ['attackCd','skillCd','limitCd','potionCd','dashRecharge'] as const) actor[key]=Math.max(0,actor[key]-dt-1e-10);
    if(actor.dashReady<job.dashes && !actor.dashRecharge) {
      actor.dashReady++;
      if(actor.dashReady<job.dashes) actor.dashRecharge=job.recharge;
    }
    if(potion && actor.potions && !actor.potionCd && actor.hp<actor.maxHp) {
      actor.hp=Math.min(actor.maxHp,actor.hp+job.healing);actor.potions--;actor.potionCd=0.6;
    }
    if(input.facing!==null) actor.facing=input.facing;
    const moving=!!(input.x||input.z), angle=actor.facing+Math.atan2(-input.x,-input.z);
    const evade=dash && actor.dashReady>0;
    const heading=moving?angle:actor.facing;
    const stride=evade?job.dashDistance:moving?7.1*dt*job.speed/100:0;
    actor.x+=Math.sin(heading)*stride;actor.z+=Math.cos(heading)*stride;
    constrain(this.arena,actor,0.55);
    if(evade) {
      if(actor.dashReady===job.dashes) actor.dashRecharge=job.recharge;
      actor.dashReady--;actor.cast=null;actor.immune=Math.max(actor.immune,this.clock+job.immunity);return;
    }
    const slot=actor.cast?.action ?? action;
    if(!slot) return;
    const skill=job.actions[slot], enemy=this.bosses[target];
    if(!actor.cast && (slot==='basic'?actor.attackCd:slot==='pulse'?actor.skillCd:actor.limitCd)) return this.hint(actor,'技能冷却中');
    if(slot==='limit' && actor.limit<100) return this.hint(actor,'极限值不足');
    if(actor.mana<skill.cost) return this.hint(actor,'魔法不足');
    const invalid=targeted(skill) && (!enemy?.hp || distance(actor,enemy)>skill.range+(target?1.9:2.15) || (actor.cast && actor.cast.target!==target));
    if(invalid || (moving&&!skill.mobile)) {
      actor.cast=null;return this.hint(actor,invalid?'目标无效或超出射程':'需要静止施法');
    }
    if(!actor.cast && skill.cast) {
      actor.cast={action:slot,duration:skill.cast/(slot==='basic'?job.haste/100:1),elapsed:0,target};return;
    }
    if(actor.cast && (actor.cast.elapsed+=dt)+1e-8<actor.cast.duration) return;
    actor.cast=null;actor.mana-=skill.cost;actor.effect=skill.effect;actor.serial++;
    if(slot==='basic') actor.attackCd=skill.cooldown*100/job.haste;
    else if(slot==='pulse') actor.skillCd=skill.cooldown;
    else {actor.limit=0;actor.limitCd=skill.cooldown;}
    const power=skill.power*job.attack/100;
    if(skill.effect==='heal'||skill.effect==='revive') {
      for(const ally of this.players) {
        if(!ally.hp && skill.effect!=='revive') continue;
        const amount=Math.min(power,ally.maxHp-ally.hp);ally.hp+=amount;
        for(const source of [0,1]) actor.threat[source]+=amount*0.6;
        if(slot!=='limit') this.gain(index,amount*0.15);
      }
    } else if(skill.effect==='taunt') {
      this.forced=index;this.forcedUntil=actor.guardUntil=this.clock+skill.duration;actor.guard=skill.power/100;
      for(const source of [0,1]) actor.threat[source]=Math.max(...this.players.map(player=>player.threat[source]))+100;
    } else if(skill.effect==='guard') {
      this.partyGuard=skill.power/100;this.guardUntil=this.clock+skill.duration;
    } else {
      if(slot==='limit') actor.immune=Math.max(actor.immune,this.clock+0.85);
      if(skill.effect==='strike') {actor.combo=this.clock-actor.lastHit<1.15?(actor.combo+1)%3:1;actor.lastHit=this.clock;}
      if(targeted(skill)) actor.facing=Math.atan2(enemy.x-actor.x,enemy.z-actor.z);
      for(const [source,boss] of this.bosses.entries()) {
        if(!boss.hp || (skill.effect==='burst'?distance(actor,boss)>skill.range+(source?1.9:2.15):source!==target)) continue;
        const damage=power*(skill.effect==='strike'&&!actor.combo?1.656:1)*(slot!=='limit'&&Math.random()*100<job.crit?1.6:1);
        boss.hp=Math.max(0,boss.hp-damage);actor.threat[source]+=damage*job.threat/100;
        if(slot!=='limit') this.gain(index,damage*0.045);
        if(!boss.hp) {
          this.casts=this.casts.filter(cast=>cast.source!==source);
          this.zones=this.zones.filter(zone=>zone.source!==source);
        }
      }
    }
  }

  private encounter() {
    const main=this.bosses[0];
    for(const [source,boss] of this.bosses.entries()) {
      let best=-1;
      this.players.forEach((actor,index)=>{if(actor.hp && actor.threat[source]>best){best=actor.threat[source];boss.leader=index;}});
      if(this.forcedUntil>this.clock && this.players[this.forced]?.hp) boss.leader=this.forced;
      if(boss.hp && this.clock>=boss.next && !this.casts.some(cast=>cast.source===source)) {
        this.harm(boss.leader,this.base.battle?.damage ?? 4);boss.next=this.clock+(this.base.battle?.interval ?? 4);
      }
    }
    this.casts=this.casts.filter(cast=>(cast.elapsed+=dt)<cast.duration);
    if(this.receiver>=0 && (this.clock>=this.relayUntil || !this.players[this.receiver].hp)) this.receiver=-1;
    if(!this.events.length && !this.casts.length) {
      const next=this.base.phases[this.phase];
      if(next && (next.trigger==='hp'?main.hp/main.maxHp*100<=next.threshold:this.clock>=next.threshold)) {
        this.phase++;this.cursor=0;this.last=-1;this.arena=phaseArena(this.base,next);this.place();
      }
      const step=drawSkill(this.base.phases[this.phase-1],this.cursor++,this.last);this.last=step.skill;
      this.events=sequence(step).map(event=>({...event,at:this.clock+step.wait+event.at}));
    }
    if(main.hp && !this.casts.length) {
      const focus=this.players[main.leader],gap=distance(main,focus);
      const factor=Math.min(Math.max(0,gap-3),this.base.phases[this.phase-1].speed*dt)/Math.max(0.01,gap);
      main.x+=(focus.x-main.x)*factor;main.z+=(focus.z-main.z)*factor;
    }
    while(this.events.length && this.events[0].at<=this.clock) {
      const event=this.events.shift()!,source=event.source==='echo'?1:0,boss=this.bosses[source];
      if(boss.maxHp && !boss.hp) continue;
      const victim=boss.leader,focus=this.players[victim],skill=this.base.skills[event.skill];
      const zones=zonesFor(skill,boss,focus,this.arena,Math.random,{time:this.clock,hp:100*main.hp/main.maxHp,marked:focus.mark>this.clock,distance:distance(boss,focus),aggro:focus,receiver:this.players[this.receiver]});
      if(!zones.length) continue;
      this.casts.push({source,name:skill.name,cn:source?this.base.echo!.name:this.base.bossName,duration:skill.cast+Math.max(...zones.map(zone=>zone.delay??0)),elapsed:0});
      for(const zone of zones) this.zones.push({...zone,id:++this.id,source,victim,age:-(zone.delay??0)});
    }
    this.arena.traps?.forEach((trap,index)=>{
      if(this.clock<this.trapTimes[index]) return;
      this.trapTimes[index]+=trap.interval;
      this.zones.push({...trap,id:++this.id,shape:'circle',victim:0,age:0,color:'doom'});
    });
  }

  private process(zone:Hazard) {
    const previous=zone.age;zone.age+=dt;
    if(previous>=zone.windup) return zone.age<zone.windup+0.3;
    if(zone.age<0) return true;
    const focus=this.players[zone.victim],effect=zone.effect,radius=zone.radius??0;
    if(effect==='stack'||effect==='relay'||effect==='spread') {zone.x=focus.x;zone.z=focus.z;}
    if(effect==='tether' && distance(focus,zone)>=radius) return false;
    if(effect==='relay') {
      const recipient=this.players.findIndex(actor=>actor!==focus && actor.hp && distance(actor,focus)<=radius);
      if(recipient>=0) {this.receiver=recipient;this.relayUntil=this.clock+(zone.seconds??10);return false;}
    }
    if(zone.age<zone.windup) return true;
    const people=this.players.filter(actor=>actor.hp&&inside(zone,actor)).length;
    this.players.forEach((actor,index)=>{
      if(!actor.hp) return;
      if(effect==='tower') {if(people<(zone.people??1)) this.harm(index,zone.damage);return;}
      if(effect==='relay'||effect==='tether') {if(actor===focus) this.harm(index,zone.damage);return;}
      if(!inside(zone,actor) || (effect==='spread' && people<=1)) return;
      const immune=actor.immune>this.clock;
      this.harm(index,effect==='stack' && people>=(zone.people??1)?zone.damage/people:zone.damage);
      if(!immune && effect==='mark') actor.mark=this.clock+(zone.seconds??10);
      if(!immune && effect==='push') {
        const angle=Math.atan2(actor.x-zone.x,actor.z-zone.z);
        actor.x+=Math.sin(angle)*(zone.push??0);actor.z+=Math.cos(angle)*(zone.push??0);
      }
    });
    return true;
  }

  tick() {
    if(this.result) return;
    this.clock+=dt;
    this.players.forEach((actor,index)=>this.move(actor,index));
    if(!this.bosses.some(boss=>boss.hp)) {this.result='挑战成功';return;}
    this.zones=this.zones.filter(zone=>this.process(zone));
    this.encounter();this.place();
    if(!this.players.some(actor=>actor.hp)) this.result='全队倒下';
  }
  frame() {
    return {type:'frame',clock:this.clock,players:this.players,bosses:this.bosses,phase:this.phase,casts:this.casts,guard:this.clock<this.guardUntil?this.partyGuard:0,
      receiver:this.receiver,zones:this.zones.filter(zone=>zone.age>=0 && zone.warning!=='hidden' && (zone.warning!=='impact'||zone.age>=zone.windup)),result:this.result};
  }
}
export type Frame = ReturnType<Match['frame']>;
