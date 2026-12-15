import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const { outputFiles } = await build({
  stdin: { contents: `export * from './src/game/raid.ts';
    export { ZoneManager } from './src/game/telegraph.ts';
    export { Boss } from './src/game/boss.ts';
    export { Scene, Vector3 } from 'three';`, resolveDir: process.cwd() },
  bundle: true, platform: 'node', format: 'esm', write: false,
});
const { example, validate, constrain, zonesFor, readRaid, meteorExample, partyExample, twinExample, sequence, phaseArena, drawSkill, ZoneManager, Scene, Boss, Vector3 } = await import(
  'data:text/javascript;base64,' + Buffer.from(outputFiles[0].text).toString('base64')
);

test('raid JSON preserves custom timing and rejects broken steps and geometry', () => {
  const raid = example();
  raid.phases[0].steps[0].wait = 3.2;
  const copy = JSON.parse(JSON.stringify(raid));
  validate(copy);
  assert.deepEqual(copy, raid);
  copy.phases[0].steps[0].skill = 80;
  assert.throws(() => validate(copy), /技能/);
  raid.skills[1].layers[0].inner = 26;
  assert.throws(() => validate(raid), /半径/);
});

test('event ordering is stable, preserves random step attachments and never mutates the draft',()=>{
  const raid = twinExample();
  const step = raid.phases[0].steps[0];
  step.events.reverse();
  step.alternatives = [3];
  const picked = drawSkill(raid.phases[0],0,-1,()=>0.9);
  assert.deepEqual(sequence(picked).map(event=>event.skill),[3,1,2]);
  assert.equal(step.events[0].at,4.5);
  assert.deepEqual(readRaid(JSON.parse(JSON.stringify(raid))),raid);
  assert.equal(sequence(example().phases[0].steps[0]).length,1);
  assert.throws(()=>validate({...raid,echo:undefined}),/协战/);
  step.events[0].skill = 22;
  assert.throws(()=>validate(raid),/事件技能/);
  step.events[0].skill = 1;
  step.events[0].at = -1;
  assert.throws(()=>validate(raid));
});

test('simultaneous casts use different origins and delayed casts sample current receiver or player',()=>{
  for (const passed of [true,false]) {
    const raid = twinExample();
    const boss = Object.assign(Object.create(Boss.prototype),{position:new Vector3(0,0,-3),phase:1,casts:[],pendingSkill:-1,previousSkill:-1,cursor:0,hp:3600,maxHp:3600});
    const added = [];
    const api = {fightTime:1,player:{position:new Vector3(0,0,9)},zones:{add:zone=>added.push(zone),receiver:-1},audio:{playSfx(){}}};
    boss.runPhase(api,raid,1);
    assert.deepEqual(boss.casts.map(cast=>cast.cn),['日冕','月弦']);
    assert.deepEqual([added[1].x,added[1].z],[7,1]);
    boss.advanceEvents(api,raid,4.1);
    assert.equal(boss.cast,null);
    assert.equal(added.length,2);
    api.player.position.z = 12;
    if (passed) api.zones.receiver = 1;
    boss.advanceEvents(api,raid,0.4);
    assert.equal(added.length,3);
    assert.deepEqual([added[2].x,added[2].z],passed ? [-6,4] : [0,12]);
    boss.advanceEvents(api,raid,2.5);
    assert.equal(boss.pendingSkill,-1);
  }
});

test('relay transfers on contact, expires, clears on restart and penalizes timeout',()=>{
  const raid = twinExample();
  const zones = new ZoneManager(new Scene());
  const hits = [];
  const api = {raid,player:{position:{...raid.player}},damagePlayer:damage=>hits.push(damage)};
  const [spec] = zonesFor(raid.skills[0],raid.boss,raid.player,raid);
  zones.add(spec);
  zones.update(4,api);
  assert.deepEqual(hits,[50]);
  assert.equal(zones.receiver,-1);
  api.player.position = {...raid.allies[1]};
  zones.add(spec);
  zones.update(0.1,api);
  assert.equal(zones.receiver,1);
  zones.update(10,api);
  assert.equal(zones.receiver,-1);
  zones.add(spec);
  zones.update(0.1,api);
  zones.clear();
  assert.equal(zones.receiver,-1);
  assert.deepEqual(hits,[50]);
  zones.dispose();
});

test('circle and rectangle clamp spawns at the same margins as combat', () => {
  const raid = example();
  const point = { x: 30, z: 40 };
  constrain(raid, point, 0.55);
  assert.ok(Math.abs(Math.hypot(point.x, point.z) - 14.45) < 1e-6);
  raid.shape = 'box';
  raid.player = { x: 20, z: -18 };
  assert.throws(() => validate(raid), /出生点/);
  constrain(raid, raid.player, 0.55);
  assert.deepEqual(raid.player, { x: 14.45, z: -12.45 });
  validate(raid);
});

test('cross pattern, delayed aim and snapshot targeting use editable layer data', () => {
  const raid = example();
  const cross = zonesFor(raid.skills[0], raid.boss, raid.player, raid);
  assert.deepEqual(cross.slice(0, 4).map(zone => zone.angle), [0, Math.PI / 2, Math.PI, 1.5 * Math.PI]);
  assert.equal(cross[4].radius, 4);
  raid.player = {x: 5, z: 0};
  const [circle, line] = zonesFor(raid.skills[2], raid.boss, raid.player, raid);
  raid.player.x = 10;
  assert.equal(circle.x, 5);
  assert.equal(line.delay, 0.6);
  assert.equal(line.angle, Math.PI / 2);
});

test('legacy saves retain their original warning and one landing; invalid pools fail', () => {
  const raid = example();
  for (const skill of raid.skills) for (const part of skill.layers) {
    for (const key of ['warning','drops','spread','interval','effect','push','seconds','people','conditions','any']) delete part[key];
  }
  const restored = readRaid(JSON.parse(JSON.stringify(raid)));
  assert.deepEqual(restored, example());
  const step = restored.phases[0].steps[0];
  step.alternatives = [0];
  assert.throws(() => validate(restored), /候选/);
  step.alternatives = [123];
  assert.throws(() => validate(restored), /候选/);
  step.alternatives = [1];
  restored.skills[0].layers[0].warning = 'invalid';
  assert.throws(() => validate(restored), /提示/);
});

function exercise(index,warning='always') {
  const raid = partyExample();
  const zones = new ZoneManager(new Scene());
  const skill = raid.skills[index];
  const hits = [];
  const api = {raid,player:{position:{...raid.player}},vulnerability:0,damagePlayer:amount=>hits.push(amount)};
  const [zone] = zonesFor(skill,raid.boss,raid.player,raid);
  zones.add({...zone,warning,windup:1});
  zones.update(0.5,api);
  return {api,zones,hits,position:api.player.position,resolve:()=>zones.update(0.5,api)};
}

test('stack and spread follow the target through resolution and count allies',()=>{
  for (const [index,move,expected] of [[0,false,[15]],[0,true,[60]],[1,false,[30]],[1,true,[]]]) {
    const trial = exercise(index);
    if (move) trial.position.x = 7;
    trial.resolve();
    assert.deepEqual(trial.hits,expected);
    trial.zones.dispose();
  }
});

test('tower counts player or ally, failures apply even outside the zone',()=>{
  for (const occupant of ['none','player','ally']) {
    const trial = exercise(3,'hidden');
    assert.equal(trial.zones.cue,'');
    if (occupant === 'player') Object.assign(trial.position,{x:5,z:6});
    if (occupant === 'ally') trial.api.raid.allies.push({x:5,z:6});
    trial.resolve();
    assert.deepEqual(trial.hits,occupant === 'none' ? [30] : []);
    trial.zones.dispose();
  }
});

test('tether stays broken on reentry, unbroken impact still damages',()=>{
  const trial = exercise(2);
  trial.position.z = 11;
  trial.zones.update(0.1,trial.api);
  assert.equal(trial.zones.activeCount,0);
  trial.position.z = 5;
  trial.resolve();
  assert.deepEqual(trial.hits,[]);
  trial.zones.dispose();
  const failed = exercise(2,'impact');
  assert.equal(failed.zones.cue,'');
  failed.resolve();
  assert.deepEqual(failed.hits,[30]);
  failed.zones.dispose();
});

test('zero damage push respects boundaries and phase scaling leaves the draft intact',()=>{
  const trial = exercise(4);
  trial.position.z = 13;
  trial.resolve();
  assert.equal(trial.position.z,14.45);
  const raid = trial.api.raid;
  const reduced = phaseArena(raid,raid.phases[1]);
  assert.equal(reduced.width,24);
  assert.equal(reduced.allies[0].x,-1.6);
  assert.equal(raid.width,30);
  assert.equal(raid.allies[0].x,-2);
  trial.zones.dispose();
});

test('mark and time conditions combine at cast start; invalid rules and allies fail import',()=>{
  const trial = exercise(5);
  trial.resolve();
  assert.equal(trial.api.vulnerability,9);
  const raid = readRaid(structuredClone(trial.api.raid));
  const skill = raid.skills[6];
  const count = (marked,time)=>zonesFor(skill,raid.boss,raid.player,raid,Math.random,{marked,time,hp:100,distance:9}).length;
  assert.equal(count(false,20),0);
  assert.equal(count(true,5),0);
  assert.equal(count(true,10),1);
  skill.layers[0].any = true;
  assert.equal(count(false,20),1);
  assert.equal(count(false,5),0);
  skill.layers[0].conditions.push({kind:'other',value:1});
  assert.throws(()=>readRaid(raid),/条件/);
  raid.allies[0].x = 50;
  assert.throws(()=>readRaid(raid),/出生点/);
  trial.zones.dispose();
});

test('random branches preserve scripted steps and can exclude the last cast', () => {
  const raid = meteorExample();
  validate(raid);
  const phase = raid.phases[0];
  for (const [roll, expected] of [[0,1], [0.5,2], [0.99,4]]) {
    const result = [0,1,2,3].map(index => drawSkill(phase, index, -1, () => roll).skill);
    assert.deepEqual(result, [0,expected,3,0]);
  }
  assert.equal(drawSkill(phase,1,1,() => 0).skill, 2);
  phase.random = true;
  assert.equal(drawSkill(phase,0,0,() => 0).skill, 1);
  phase.steps.length = 1;
  assert.equal(drawSkill(phase,0,0,() => 0).skill, 0);
});

test('staggered random drops remain in the arena and respect the spread radius', () => {
  const raid = meteorExample();
  const skill = raid.skills[0];
  const part = skill.layers[0];
  let seed = 1;
  const roll = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  for (const shape of ['box','round']) for (const anchor of ['random','nearPlayer','nearBoss']) {
    raid.shape = shape;
    part.anchor = anchor;
    const drops = zonesFor(skill, raid.boss, raid.player, raid, roll).slice(0, 7);
    assert.equal(new Set(drops.map(drop => drop.x)).size, 7);
    drops.forEach(({x,z,delay}, index) => {
      assert.equal(delay, index * 0.2);
      assert.ok(shape === 'round' ? Math.hypot(x,z) <= 15 : Math.abs(x) <= 15 && Math.abs(z) <= 13);
      if (anchor !== 'random') assert.ok(Math.hypot(x,z - (anchor === 'nearBoss' ? 0 : 9)) <= part.spread);
    });
  }
});

test('warning visibility never changes hit timing, damage or cleanup', () => {
  for (const warning of ['always','impact','hidden']) {
    const scene = new Scene();
    const zones = new ZoneManager(scene);
    const hits = [];
    const api = {player:{position:{x:0,z:0}}, damagePlayer: damage => hits.push(damage)};
    zones.add({shape:'circle', x:0, z:0, damage:25, warning, delay:0.5, windup:1});
    assert.equal(scene.children[0].visible, false);
    zones.update(1,api);
    assert.equal(scene.children[0].visible, warning === 'always');
    assert.equal(!!zones.nextImpact, warning === 'always');
    assert.deepEqual(hits, []);
    zones.update(0.5,api);
    assert.equal(scene.children[0].visible, warning !== 'hidden');
    zones.update(0.4,api);
    assert.deepEqual(hits, [25]);
    assert.equal(scene.children.length, 0);
    zones.dispose();
  }
});
