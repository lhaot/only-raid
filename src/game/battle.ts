import { Vector3 } from 'three';
import { constrain, type Point, type Raid } from './raid';
import type { Game } from './game';

export class Threat {
  scores:number[];
  forced = 0;
  constructor(count:number) {
    this.scores = [1,...Array<number>(count).fill(0)];
  }
  target(hp:number[]) {
    let best = 0;
    if (this.forced <= 0) hp.forEach((health,index)=>{
      if (health > 0 && this.scores[index+1] > this.scores[best]) best = index+1;
    });
    return best;
  }
  provoke(duration = 5) {
    this.scores[0] = Math.max(...this.scores)+100;
    this.forced = duration;
  }
}

export class Battle {
  readonly echo = {position:new Vector3(),radius:1.9,hp:0,maxHp:0,alive:false,invulnerable:false};
  readonly hp:number[];
  readonly threat:Threat[];
  readonly starts:Point[] = [];
  private readonly auto:number[];
  private readonly traps:number[];
  private volley = 0.8;
  guard = 0;
  partyGuard = 0;
  guardDuration = 0;
  partyDuration = 0;
  reduction = 0.5;
  partyReduction = 0.75;

  constructor(raid:Raid|null) {
    const count = raid?.battle ? raid.allies?.length ?? 0 : 0;
    this.hp = Array<number>(count).fill(raid?.battle?.allyHp ?? 0);
    this.echo.maxHp = this.echo.hp = raid?.echo?.hp ?? 0;
    this.echo.alive = this.echo.hp>0;
    this.threat = [new Threat(count),new Threat(count)];
    this.auto = [raid?.battle?.interval ?? 4,(raid?.battle?.interval ?? 4)+0.8];
    this.traps = raid?.traps?.map(trap=>trap.interval-trap.windup) ?? [];
    if (raid) this.place(raid);
  }

  place(raid:Raid) {
    this.starts.length = 0;
    for (const ally of raid.allies ?? []) this.starts.push({...ally});
    if (raid.echo) this.echo.position.set(raid.echo.x,0,raid.echo.z);
  }

  leader(source:number) { return this.threat[source].target(this.hp); }
  aggro(game:Game,source:number):Point {
    return game.raid?.allies?.[this.leader(source)-1] ?? game.player.position;
  }
  healing(amount:number) {
    for (const table of this.threat) table.scores[0] += amount*0.6;
  }

  update(game:Game,dt:number) {
    const raid = game.raid;
    const rules = raid?.battle;
    this.guard = Math.max(0,this.guard-dt);
    this.partyGuard = Math.max(0,this.partyGuard-dt);
    for (const table of this.threat) table.forced = Math.max(0,table.forced-dt);
    raid?.traps?.forEach((trap,index)=>{
      this.traps[index] -= dt;
      if (this.traps[index] > 0) return;
      this.traps[index] += trap.interval;
      game.zones.add({...trap,shape:'circle',color:'doom',label:'场地机关'});
    });
    if (raid && !rules) return;
    this.volley -= dt;
    const strike = this.volley <= 0;
    if (strike) this.volley += 1.8;
    if (rules && raid) raid.allies?.forEach((ally,index)=>{
      if (this.hp[index]<=0) return;
      ally.x = this.starts[index].x+rules.patrol*Math.sin(game.fightTime*0.75)*(index%2 ? -1 : 1);
      constrain(raid,ally,0.55);
      if (!strike || !rules.allyPower) return;
      const source = this.echo.alive && (game.boss.hp<=0 || index%2===1) ? 1 : 0;
      const enemy = source ? this.echo : game.boss;
      if (enemy.hp<=0) return;
      this.threat[source].scores[index+1] += rules.allyPower;
      this.beam(game,ally,enemy.position,0x78edcc);
      game.hitEnemy(source,rules.allyPower);
    });
    for (const source of [0,1]) {
      if (!game.player.alive) return;
      const enemy = source ? this.echo : game.boss;
      if (!enemy.alive || enemy.hp<=0 || enemy.invulnerable) continue;
      this.auto[source] -= dt;
      if (this.auto[source]>0 || (raid ? game.boss.casts.some(cast=>cast.source===source) : game.boss.cast)) continue;
      this.auto[source] = rules?.interval ?? 4;
      const damage = rules?.damage ?? 4;
      if (!damage) continue;
      this.beam(game,enemy.position,this.aggro(game,source),source ? 0xc69aff : 0xffbc71);
      const target = this.leader(source);
      if (target) game.damageAlly(target-1,damage);
      else game.damagePlayer(damage,'普通攻击');
    }
  }

  private beam(game:Game,from:Point,to:Point,color:number) {
    for (let index=0;index<16;index++) {
      const ratio = index/16;
      game.fx.trail(from.x+(to.x-from.x)*ratio,1.2,from.z+(to.z-from.z)*ratio,color);
    }
  }
}
