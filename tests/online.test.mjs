import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { WebSocket } from 'ws';
import { attachRooms } from '../server/rooms.ts';
import { Match } from '../server/match.ts';
import { jobs } from '../src/game/jobs.ts';
import { example, siegeExample } from '../src/game/raid.ts';

function enter(client,type,extra,job=jobs.star) {
  client.send(JSON.stringify({type,...extra,member:{name:job.name,job}}));
}
function next(client,type) {
  return new Promise((resolve,reject)=>{
    const timeout=setTimeout(()=>{client.off('message',read);reject(Error(`Missing ${type}`));},2200);
    function read(raw) {
      const data=JSON.parse(raw.toString());
      if(data.type!==type) return;
      clearTimeout(timeout);client.off('message',read);resolve(data);
    }
    client.on('message',read);
  });
}

test('four browser sockets share the same fight, return, restart and transfer leadership',async context=>{
  const server=createServer();attachRooms(server);server.listen(0,'127.0.0.1');await once(server,'listening');
  const clients=Array.from({length:5},()=>new WebSocket(`ws://127.0.0.1:${server.address().port}/raid-ws`));
  context.after(()=>{for(const client of clients) client.terminate();server.close();});
  await Promise.all(clients.map(client=>once(client,'open')));
  const [host,guest]=clients;
  enter(host,'create',{raid:siegeExample()},jobs.tank);
  const {code}=await next(host,'lobby');assert.match(code,/^\d{6}$/);
  for(const [index,client] of clients.slice(1,4).entries()) {
    enter(client,'join',{code});const lobby=await next(client,'lobby');
    assert.equal(lobby.index,index+1);assert.equal(lobby.roster.length,index+2);
  }
  enter(clients[4],'join',{code});assert.match((await next(clients[4],'error')).message,/已满/);
  host.send('{"type":"start"}');
  const frames=await Promise.all(clients.slice(0,4).map(client=>next(client,'frame')));
  assert.deepEqual(frames[0],frames[3]);assert.equal(frames[0].players[0].hp,336);
  guest.send('{"type":"back"}');guest.send('{"type":"input","target":0,"x":0,"z":0,"facing":null,"action":"pulse","hp":99999}');
  let state=await next(host,'frame');
  if(state.bosses[0].hp===1800) state=await next(host,'frame');
  assert.ok(state.bosses[0].hp<1800);assert.equal(state.players[1].hp,240);
  host.send('{"type":"back"}');await next(guest,'lobby');
  host.send('{"type":"start"}');assert.equal((await next(guest,'frame')).bosses[0].hp,1800);
  host.close();const lobby=await next(guest,'lobby');assert.equal(lobby.index,0);assert.equal(lobby.roster.length,3);
});

test('co-op resolves movement, cooldown, provoke, healing and revival for real players',()=>{
  const match=new Match(siegeExample(),[{name:'A',job:jobs.tank},{name:'B',job:jobs.healer}]);
  const input={x:0,z:0,facing:Math.PI,target:0,action:'pulse'};
  match.players[1].threat=[800,700];
  match.input(0,input);match.tick();assert.deepEqual(match.bosses.map(boss=>boss.leader),[0,0]);
  assert.equal(match.players[0].mana,80);match.input(0,input);match.tick();assert.equal(match.players[0].mana,80.25);
  match.players[0].hp=90;match.input(1,input);
  for(let tick=0;tick<26;tick++) match.tick();
  assert.equal(match.players[0].hp,140);
  match.players[0].hp=0;match.players[1].limit=100;match.input(1,{...input,action:'limit'});
  for(let tick=0;tick<32;tick++) match.tick();
  assert.equal(match.players[0].hp,336);
  const before=match.players[1].z;
  match.input(1,{...input,action:undefined,z:-1});match.tick();assert.ok(match.players[1].z<before);
  for(let tick=0;tick<20;tick++) match.tick();
  const stopped=match.players[1].z;match.tick();assert.equal(match.players[1].z,stopped);
});

test('simultaneous raid hazards can wipe the party, and boss defeat stops the clock',()=>{
  const raid=example();const members=[jobs.star,jobs.blade].map(job=>({job,name:job.name}));
  const wipe=new Match(raid,members);
  wipe.zones.push({shape:'circle',x:0,z:0,radius:30,id:1,age:0,windup:0.05,victim:0,damage:9999,warning:'hidden'});
  assert.deepEqual(wipe.frame().zones,[]);wipe.tick();assert.equal(wipe.result,'全队倒下');
  raid.hp=1;const win=new Match(raid,members);
  win.input(0,{x:0,z:0,facing:null,action:'pulse',target:0});win.tick();win.tick();
  assert.equal(win.result,'挑战成功');assert.equal(win.clock,0.05);
});
