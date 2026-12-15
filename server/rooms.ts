import type { Server } from 'node:http';
import { randomInt } from 'node:crypto';
import { WebSocket, WebSocketServer } from 'ws';
import { randomAnchor, readRaid, type Raid } from '../src/game/raid.ts';
import { validateJob } from '../src/game/jobs.ts';
import { Match, type Member } from './match.ts';

type Seat = {socket:WebSocket; member:Member};
type Room = {code:string; raid:Raid; seats:Seat[]; match?:Match; message:string};
function send(socket:WebSocket,data:unknown) {
  if(socket.readyState===WebSocket.OPEN) socket.send(JSON.stringify(data));
}
function broadcast(room:Room,data:unknown) {
  const payload=JSON.stringify(data);
  for(const {socket} of room.seats) {
    if(socket.bufferedAmount>1024*1024) {socket.terminate(); continue;}
    if(socket.readyState===WebSocket.OPEN) socket.send(payload);
  }
}
function lobby(room:Room) {
  room.match=undefined;
  const roster=room.seats.map(({member})=>({name:member.name,job:member.job.name}));
  room.seats.forEach(({socket},index)=>send(socket,{type:'lobby',index,code:room.code,raid:room.raid.name,roster,message:room.message}));
}

export function attachRooms(server:Server) {
  const rooms=new Map<string,Room>();
  const sockets=new WebSocketServer({noServer:true,maxPayload:512*1024});
  server.on('upgrade',(request,stream,head)=>{
    if(request.url!=='/raid-ws') return;
    const origin=request.headers.origin;
    if(origin && origin!==`http://${request.headers.host}` && origin!==`https://${request.headers.host}`) return stream.destroy();
    if(sockets.clients.size>=128) return stream.destroy();
    sockets.handleUpgrade(request,stream,head,socket=>sockets.emit('connection',socket,request));
  });
  sockets.on('connection',socket=>{
    let room:Room|undefined;
    let since=Date.now(),count=0;
    const timeout=setTimeout(()=>{if(!room) socket.close(1000,'idle');},15000);
    socket.on('error',()=>socket.terminate());
    socket.on('message',raw=>{
      if(Date.now()-since>1000) {since=Date.now();count=0;}
      if(++count>90 || !Buffer.isBuffer(raw) || (room && raw.length>1024)) return socket.terminate();
      try {
        const command=JSON.parse(raw.toString());
        if(!room) {
          const member:Member=command.member;
          if(typeof member.name!=='string' || !member.name.trim() || member.name.length>12) throw Error('昵称需为 1–12 字');
          validateJob(member.job);
          if(command.type==='create') {
            const raid=readRaid(command.raid);
            if(raid.skills.some(skill=>skill.layers.reduce((sum,layer)=>sum+(randomAnchor(layer)?layer.drops:1)*(layer.shape==='rect'?layer.count:1),0)>80)) throw Error('联机技能范围过多，请减少落点或射线');
            let code:string;
            do {code=String(randomInt(100000,1000000));} while(rooms.has(code));
            room={code,raid,seats:[],message:''};rooms.set(code,room);
          } else if(command.type==='join') {
            const found=rooms.get(command.code);
            if(!found) throw Error('找不到房间，请核对房间码和服务器');
            if(found.match) throw Error('战斗进行中，请等待队伍返回房间');
            if(found.seats.length>=4) throw Error('房间已满');
            room=found;
          } else throw Error('请先加入房间');
          room.seats.push({socket,member});room.message='';lobby(room);return;
        }
        const index=room.seats.findIndex(seat=>seat.socket===socket);
        if(command.type==='input' && room.match && !room.match.result) room.match.input(index,command);
        if(index!==0) return;
        if(command.type==='start' && !room.match && room.seats.length>=2) {
          room.match=new Match(room.raid,room.seats.map(seat=>seat.member));
          broadcast(room,{type:'start',raid:room.raid});
          broadcast(room,room.match.frame());
        } else if(command.type==='back' && room.match) {
          room.message=room.match.result||'房主结束了本次挑战';lobby(room);
        }
      } catch(error) {
        send(socket,{type:'error',message:error instanceof TypeError || error instanceof SyntaxError ? '角色或副本数据无效' : String(error)});
      }
    });
    socket.on('close',()=>{
      clearTimeout(timeout);
      if(!room) return;
      const index=room.seats.findIndex(seat=>seat.socket===socket);
      room.seats.splice(index,1);
      if(!room.seats.length) {rooms.delete(room.code);return;}
      room.message=index===0?'房主离开，已转交房主':'队员离开，请重新集结';lobby(room);
    });
  });
  const alive=new WeakSet<WebSocket>();
  sockets.on('connection',socket=>{alive.add(socket);socket.on('pong',()=>alive.add(socket));});
  const heartbeat=setInterval(()=>{
    for(const socket of sockets.clients) {
      if(!alive.has(socket)) socket.terminate();
      else {alive.delete(socket);socket.ping();}
    }
  },10000);
  const timer=setInterval(()=>{
    for(const room of rooms.values()) {
      if(!room.match||room.match.result) continue;
      try {room.match.tick();broadcast(room,room.match.frame());}
      catch {room.message='副本运行异常，已返回房间';lobby(room);}
    }
  },50);
  server.once('close',()=>{
    clearInterval(timer);clearInterval(heartbeat);
    for(const client of sockets.clients) client.terminate();
    sockets.close();
  });
}
