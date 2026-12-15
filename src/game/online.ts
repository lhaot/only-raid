import { Vector3 } from 'three';
import type { Frame } from '../../server/match';
import type { Game } from './game';
import type { InputSnapshot } from './input';
import { jobIds, jobs, type Job } from './jobs';
import { siegeExample, type Raid } from './raid';
import './online.css';

type Lobby = {type:'lobby';code:string;index:number;raid:string;message:string;roster:{name:string;job:string}[]};
const mechanics={stack:'集合分摊',spread:'分散',relay:'接触传印',tower:'踩塔',tether:'拉断连线',push:'击退',mark:'易伤印记',damage:''};

export function mountOnline(game:Game) {
  const launcher=document.querySelector<HTMLButtonElement>('.online-open')!;
  const dialog=document.createElement('dialog');
  dialog.className='raid-dialog online-room';dialog.setAttribute('aria-label','联机组队');
  dialog.innerHTML=`<form><h2>◈　联机组队</h2><div class="room-meta"></div>
    <section class="room-setup"><label>你的昵称<input name="nickname" maxlength="12" autocomplete="off"></label><label>出战职业<select name="job"></select></label>
    <button type="button" data-create>创建房间</button><div class="room-split">或加入好友的队伍</div>
    <div class="room-join"><input aria-label="房间码" name="code" inputmode="numeric" maxlength="6" placeholder="六位房间码"><button type="button" data-join>加入房间</button></div></section>
    <section class="room-team" hidden><div class="room-code"><strong></strong><button type="button" data-copy>复制邀请链接</button></div><div class="roster"></div></section>
    <output role="status"></output><div class="commands"><button type="button" data-leave>返回</button><button type="button" data-back>全队返回房间</button><button type="submit">开始挑战</button></div></form>`;
  document.body.append(dialog);
  const find=<ElementType extends HTMLElement=HTMLElement>(selector:string)=>dialog.querySelector<ElementType>(selector)!;
  const form=find<HTMLFormElement>('form'),nickname=find<HTMLInputElement>('[name=nickname]'),code=find<HTMLInputElement>('[name=code]');
  const create=find<HTMLButtonElement>('[data-create]'),join=find<HTMLButtonElement>('[data-join]'),start=find<HTMLButtonElement>('[type=submit]');
  const leave=find('[data-leave]'),back=find('[data-back]'),notice=find('output');
  const profession=find<HTMLSelectElement>('[name=job]');
  profession.onchange=()=>game.selectJob(profession.value as Job);
  nickname.value=`冒险者${Math.floor(100+Math.random()*900)}`;
  let socket:WebSocket|undefined,room:Lobby|undefined,frame:Frame|undefined,base:Raid|undefined;
  let sent=0,serials:number[]=[],lastClock=-1;
  const tags:HTMLElement[]=[];
  const send=(data:object)=>{if(socket?.readyState===WebSocket.OPEN) socket.send(JSON.stringify(data));};
  const status=(text:string,error=false)=>{notice.textContent=text;notice.classList.toggle('error',error);};
  function show() {
    game.input.clear();
    if(!dialog.open) dialog.showModal();
  }
  function setup(message='') {
    if(game.state!=='title') return;
    game.editing=true;
    find('h2').textContent='◈　联机组队　·　2–4 人';
    find('.room-meta').textContent=`建房副本　/　${game.ui.selectedRaid?.name ?? '双星前线'}`;
    profession.replaceChildren(...jobIds().map(id=>new Option(jobs[id].name,id)));
    profession.value=game.player.job;profession.disabled=false;
    find('.room-setup').hidden=false;find('.room-team').hidden=true;
    start.hidden=back.hidden=true;leave.textContent='返回';create.disabled=join.disabled=false;
    status(message||'单人试炼建房时改打双星前线，加入时使用房主的副本。',!!message);
    show();nickname.focus();nickname.select();
  }
  function stopFight() {
    for(const tag of tags) tag.remove();tags.length=0;
    frame=undefined;base=undefined;
    if(game.online) {game.online=undefined;game.returnToTitle();}
  }
  function exit(message='') {
    const connection=socket;socket=undefined;room=undefined;connection?.close();
    stopFight();dialog.close();game.editing=false;game.input.clear();
    if(message) setup(message);
  }
  function lobby(data:Lobby) {
    stopFight();game.editing=true;room=data;
    find('h2').textContent=`◈　组队大厅　·　${data.roster.length} / 4`;
    find('.room-meta').textContent=`挑战副本　/　${data.raid}`;
    find('.room-setup').hidden=true;find('.room-team').hidden=false;
    find('strong').textContent=data.code;
    find('.roster').replaceChildren(...data.roster.map((member,index)=>{
      const line=document.createElement('div'),job=document.createElement('span');
      line.textContent=`${index===0?'♛':'◇'}　${member.name}${index===data.index?'（你）':''}`;
      job.textContent=member.job;line.append(job);return line;
    }));
    leave.textContent='退出房间';back.hidden=true;start.hidden=data.index!==0;start.disabled=data.roster.length<2;start.textContent='开始挑战';
    status(data.message || (data.index?'等待房主开始挑战。':start.disabled?'把房间码发给好友，至少两人即可开始。':'队伍已集结，可以开始挑战。'));
    show();
  }
  function menu() {
    if(!room) return;
    if(dialog.open && !frame?.result) {dialog.close();return;}
    find('h2').textContent=frame?.result || '小队菜单';
    find('.room-meta').textContent=`${room.raid}　/　${Math.floor(game.fightTime)} 秒`;
    find('.room-team').hidden=true;
    start.hidden=!!frame?.result;start.disabled=false;start.textContent='继续战斗';back.hidden=room.index!==0;
    status(frame?.result ? (room.index?'等待房主带队返回房间。':'可带队回房间再次挑战。') : '联机战斗不会暂停，退出会让全队返回房间。');
    show();
  }
  function fight(raid:Raid) {
    if(!room) return;
    dialog.close();game.editing=false;sent=0;lastClock=-1;
    raid.allies=[];
    room.roster.forEach((member,index)=>{
      if(index===room!.index) return;
      raid.allies!.push({...raid.player});
      const tag=document.createElement('div');tag.className='peer-tag';tag.textContent=member.name;tag.hidden=true;
      document.body.append(tag);tags.push(tag);
    });
    base=raid;serials=room.roster.map(()=>0);
    game.online={update,menu,party:[],focus:[]};game.startRun(raid);
  }
  function connect(make:boolean) {
    if(socket) return;
    if(!nickname.value.trim()) return status('请输入昵称。',true);
    if(!make && !/^\d{6}$/.test(code.value)) return status('房间码为六位数字。',true);
    const command={type:make?'create':'join',member:{name:nickname.value.trim(),job:game.player.profession},code:code.value,raid:make?game.ui.selectedRaid??siegeExample():undefined};
    const payload=JSON.stringify(command);
    if(new Blob([payload]).size>512*1024) return status('副本过大，联机数据需在 512 KB 内。',true);
    create.disabled=join.disabled=profession.disabled=true;status('正在连接房间服务…');
    let connection:WebSocket;
    try {connection=new WebSocket(`${location.protocol==='https:'?'wss':'ws'}://${location.host}/raid-ws`);}
    catch {setup('请从联机服务器提供的网址进入游戏。');return;}
    socket=connection;
    const timeout=setTimeout(()=>{if(socket===connection&&!room) exit('连接超时，请确认已启动联机服务。');},8000);
    connection.onopen=()=>{if(socket===connection) connection.send(payload);};
    connection.onmessage=event=>{
      if(socket!==connection) return;
      const data=JSON.parse(event.data);
      if(data.type==='error') {if(room) status(data.message,true);else exit(data.message);}
      if(data.type==='lobby') {clearTimeout(timeout);lobby(data);}
      if(data.type==='start') fight(data.raid);
      if(data.type==='frame' && game.online) {
        frame=data;
        if(data.result) menu();
      }
    };
    connection.onclose=()=>{
      clearTimeout(timeout);
      if(socket===connection) exit(room?'与房间断开连接，请重新加入。':'连接失败，请从 npm run online 启动的地址进入。');
    };
  }
  function update(input:InputSnapshot,dt:number) {
    if(!frame||!room||!game.raid||!base||!game.online) return;
    const {players,bosses,clock,casts,phase,zones}=frame;
    const self=players[room.index],player=game.player;
    const action=input.limit?'limit':input.skill?'pulse':input.basic?'basic':undefined;
    sent+=dt;
    if(!frame.result && (sent>=0.05 || action || input.dash || input.potion)) {
      sent=0;
      send(dialog.open?{type:'input',x:0,z:0,facing:null,target:-1}:{type:'input',x:input.moveX,z:input.moveZ,facing:input.cameraDrag?input.cameraFacing:null,
        target:game.targetSelected?game.targetIndex:-1,action,dash:input.dash,potion:input.potion});
    }
    const fresh=lastClock!==clock;lastClock=clock;game.fightTime=clock;
    if(phase!==game.boss.phase) {
      game.boss.phase=phase;game.resizeArena(phase);game.toast(`PHASE ${phase}`,base.bossName);
    }
    for(const [index,boss] of bosses.entries()) {
      const model=index?game.battle.echo:game.boss;
      if(fresh && boss.hp<model.hp) game.fx.number(boss.x,3,boss.z,String(Math.ceil(model.hp-boss.hp)),'out');
      model.position.set(boss.x,0,boss.z);model.hp=boss.hp;model.alive=boss.hp>0;
    }
    game.boss.group.visible=game.boss.alive;
    if(!game.enemy.alive) game.targetIndex=game.boss.alive?0:1;
    game.boss.cast=casts[0]??null;game.boss.casts.splice(0,game.boss.casts.length,...casts);
    game.boss.update(game,dt,false);
    if(fresh) {
      game.zones.syncOnline(zones,players);
      const mechanic=zones.find(zone=>zone.effect && zone.effect!=='damage' && zone.age<zone.windup);
      game.zones.cue=!self.hp?'倒地 · 等待队友复苏':self.hintUntil>clock?self.hint:mechanic?.effect?`${mechanics[mechanic.effect]} · ${room.roster[mechanic.victim].name}`:frame.receiver>=0?`${room.roster[frame.receiver].name} 持印`:'';
      game.vulnerability=Math.max(0,self.mark-clock);
      const roster=room.roster;
      game.online.party=[...bosses.filter(boss=>boss.maxHp).map((boss,index)=>({label:`${index?base!.echo!.name:base!.bossName} → ${boss.hp?roster[boss.leader].name:'已击败'}`,ratio:boss.hp/boss.maxHp,enemy:true})),
        ...players.map((actor,index)=>({label:`${index===room!.index?'你':roster[index].name} · ${roster[index].job}　${actor.hp?Math.ceil(actor.hp):'倒地'}`,ratio:actor.hp/actor.maxHp}))];
      const defense=Math.max(self.guardUntil>clock?self.guard:0,frame.guard);
      if(defense) game.online.party.push({label:`减伤 ${Math.round(defense*100)}%`,ratio:defense});
      for(const [source,table] of game.battle.threat.entries()) {
        const order=[room.index,...players.map((_,index)=>index).filter(index=>index!==room!.index)];
        table.scores=order.map(index=>players[index].threat[source]);
        game.online.focus[source]=players[bosses[source].leader];
      }
      if(player.hp!==self.hp) {
        const loss=player.hp>self.hp;
        game.fx.number(self.x,2,self.z,`${loss?'-':'+'}${Math.ceil(Math.abs(self.hp-player.hp))}`,loss?'in':'heal');
        if(loss) game.ui.flash('hit');
      }
    }
    const swung=serials[room.index]!==self.serial;
    let peer=0;
    const smooth=1-Math.exp(-dt*32);
    for(const [index,actor] of players.entries()) {
      if(serials[index]!==actor.serial) {
        serials[index]=actor.serial;
        const heal=actor.effect==='heal'||actor.effect==='revive';
        game.fx.shockwave(actor.x,0,actor.z,heal?0x63ffad:0x8cdeff,0.4,heal?9:3,0.35);
        game.audio.playSfx(heal?'potion':actor.effect==='strike'?'slash':'pulse');
      }
      if(index===room.index) continue;
      const ally=game.raid.allies![peer];
      ally.x+=(actor.x-ally.x)*smooth;ally.z+=(actor.z-ally.z)*smooth;
      game.battle.hp[peer]=actor.hp;
      const point=new Vector3(ally.x,2.7,ally.z).project(game.camera),tag=tags[peer++];
      tag.hidden=point.z>1;tag.style.left=`${50+point.x*50}%`;tag.style.top=`${50-point.y*50}%`;
      tag.classList.toggle('fallen',!actor.hp);
    }
    player.moving=Math.hypot(player.position.x-self.x,player.position.z-self.z)>0.08;
    player.position.x+=(self.x-player.position.x)*smooth;player.position.z+=(self.z-player.position.z)*smooth;
    for(const key of ['hp','maxHp','mana','attackCd','skillCd','limitCd','limit','dashReady','dashRecharge','potions','potionCd','facing'] as const) player[key]=self[key];
    player.dashRechargeTotal=player.profession.recharge;player.cast=self.cast;player.alive=!!self.hp;
    player.onlineVisuals(game,dt,swung);
  }
  create.onclick=()=>connect(true);join.onclick=()=>connect(false);
  leave.onclick=()=>exit();back.onclick=()=>send({type:'back'});
  form.onsubmit=event=>{
    event.preventDefault();
    if(game.online) {if(!frame?.result) dialog.close();}
    else if(room) send({type:'start'});
    else connect(!code.value);
  };
  find('[data-copy]').onclick=async()=>{
    if(!room) return;
    const url=new URL(location.pathname,location.origin);url.searchParams.set('room',room.code);
    const local=['localhost','127.0.0.1','[::1]'].includes(location.hostname);
    try {await navigator.clipboard.writeText(url.href);status(local?'已复制本机链接。跨设备请使用联机服务的局域网地址和房间码。':'已复制邀请链接。');}
    catch {status(url.href);}
  };
  dialog.oncancel=event=>{event.preventDefault();if(game.online){if(!frame?.result)dialog.close();}else exit();};
  dialog.onkeydown=event=>{
    event.stopPropagation();
    if(game.online && event.code==='KeyP' && !event.repeat && !frame?.result) dialog.close();
  };
  launcher.onclick=()=>setup();
  const shortcut=(event:KeyboardEvent)=>{
    if(game.state==='title'&&!game.editing&&!event.repeat&&event.code==='KeyL'&&!event.ctrlKey&&!event.metaKey) {
      event.preventDefault();event.stopImmediatePropagation();setup();
    }
  };
  window.addEventListener('keydown',shortcut,true);
  const invite=new URLSearchParams(location.search).get('room');
  if(invite && /^\d{6}$/.test(invite)) {code.value=invite;setup();}
  return {get state(){return room?{code:room.code,size:room.roster.length,index:room.index,time:frame?.clock}:dialog.open?'setup':null;},
    dispose(){window.removeEventListener('keydown',shortcut,true);exit();dialog.remove();launcher.onclick=null;}};
}
