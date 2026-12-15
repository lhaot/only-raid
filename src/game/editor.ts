import { battleRules, choices, constrain, effects, example, layer, meteorExample, partyExample, phaseArena, predicates, randomAnchor, readRaid, sequence, siegeExample, twinExample, validate, zonesFor, type Raid } from './raid';
import { jobIds, jobs, type Job } from './jobs';
import type { Game } from './game';
import { raidDialogs } from './raidDialogs';
import './editor.css';

const escape = (value: unknown) => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;');
const shapes = { circle: '圆形', donut: '环形', rect: '直线' };
const storageKey = 'only-raid:library:1';

export function mountEditor(game: Game, setStage: (raid: Raid | null) => void) {
  let testingDraft = false;
  game.onExitRaid = () => { testingDraft = false; setStage(null); };
  game.onResizeArena = setStage;
  const frontline = siegeExample();
  const builtins = [example(), meteorExample(), partyExample(), twinExample(), frontline];
  const root = document.createElement('div');
  root.className = 'forge';
  root.hidden = true;
  const toggle = document.createElement('button');
  toggle.className = 'forge-toggle';
  document.body.append(root, toggle);
  const dialogs = raidDialogs();
  let raid = example();
  let library: Raid[] = [];
  try {
    const stored: Raid[] = JSON.parse(localStorage.getItem(storageKey) ?? '[]');
    for (const item of stored) {
      try { library.push(readRaid(item)); } catch { continue; }
    }
    if (library.length) raid = structuredClone(library[0]);
  } catch { library = []; }
  game.ui.setRaidLibrary(builtins, library);
  let tab = 'skill', skillIndex = 0, layerIndex = 0, phaseIndex = 0, stepIndex = 0;
  let status = '本地草稿';
  let sampleSeed = 38;
  let previewTime: number | null = null;
  let previewReceiver = -2;
  let actions: (() => void)[] = [];
  let fields: ((value: string) => void)[] = [];
  const button = (text: string, action: () => void, style = '') => `<button class="${style}" data-action="${actions.push(action) - 1}">${text}</button>`;
  function field<T extends object>(label: string, obj: T, key: keyof T, options?: Record<string, string>) {
    const value = key === 'noRepeat' ? obj[key] ?? false : key === 'scale' ? obj[key] ?? 100 : key === 'hp' ? obj[key] ?? 0 : obj[key];
    const index = fields.push(raw => {
      obj[key] = (typeof value === 'number' ? Number(raw) : typeof value === 'boolean' ? raw === 'true' : raw) as T[keyof T];
      if (key === 'effect') {
        const part = raid.skills[skillIndex].layers[layerIndex];
        if (raw !== 'damage' && raw !== 'mark') part.shape = 'circle';
        if (raw === 'stack' || raw === 'spread' || raw === 'relay') part.anchor = 'player';
        if (raw === 'tether') part.anchor = 'boss';
        if (raw === 'tower') { part.anchor = 'fixed'; part.people = 1; }
      }
    }) - 1;
    const control = options ? `<select data-id="${index}">${Object.entries(options).map(([option, text]) =>
      `<option value="${option}" ${String(value) === option ? 'selected' : ''}>${escape(text)}</option>`).join('')}</select>`
      : `<input data-id="${index}" type="${typeof value === 'number' ? 'number' : key === 'color' ? 'color' : 'text'}" step="any" maxlength="32" value="${escape(value)}">`;
    return `<label>${label}${control}</label>`;
  }
  function message(text: string) {
    status = text;
    const output = root.querySelector('output');
    if (output) output.textContent = text;
  }
  function load(data: Raid, after?: () => void) {
    readRaid(data);
    if (dirty) {
      dialogs.discard(() => {
        replaceDraft(data);
        if (after) after();
        else render();
      });
    } else {
      replaceDraft(data);
      after?.();
    }
  }
  function replaceDraft(data: Raid) {
    dirty = false;
    raid = structuredClone(data);
    previewReceiver = -2;
    skillIndex = layerIndex = phaseIndex = stepIndex = 0;
    tab = raid.echo ? 'phase' : 'skill';
    if (raid.echo) selectStep(0);
    previewTime = null;
    status = '已载入 · ' + raid.name;
  }
  function save() {
    dialogs.save(raid.name, library, name => {
      const copy = structuredClone({...raid, name});
      validate(copy);
      const next = [copy, ...library.filter(item => item.name !== name)];
      try { localStorage.setItem(storageKey, JSON.stringify(next)); }
      catch { throw Error('本地存储不可用或空间不足，请先导出备份。'); }
      library = next;
      game.ui.setRaidLibrary(builtins, library, copy);
      raid.name = name;
      dirty = false;
      status = '已保存到副本库 · ' + name;
      render();
    });
  }
  function exportFile() {
    dialogs.exportRaid(raid);
  }
  function importFile() {
    dialogs.importRaid(dirty, data => {
      replaceDraft(data);
      dirty = true;
      status = '已导入 · ' + raid.name + ' · 点击保存加入副本库';
      render();
    });
  }
  function edit() {
    if (game.raid && !testingDraft && game.ui.selectedRaid) {
      load(game.ui.selectedRaid, openEditor);
      return;
    }
    openEditor();
  }
  function openEditor() {
    if (game.raid) game.returnToTitle();
    game.input.clear();
    game.editing = true;
    root.hidden = false;
    toggle.hidden = true;
    render();
  }
  function close() {
    game.input.clear();
    game.editing = false;
    root.hidden = true;
    toggle.hidden = false;
  }
  function play() {
    validate(raid);
    close();
    testingDraft = true;
    game.startRun(raid);
  }
  function selectStep(index: number) {
    stepIndex = index;
    skillIndex = raid.phases[phaseIndex].steps[index].skill;
    layerIndex = 0;
    tab = 'phase';
  }
  function preview() {
    const svg = root.querySelector('svg')!;
    const arena = tab === 'phase' ? phaseArena(raid,raid.phases[phaseIndex]) : raid;
    const boss = {...raid.boss}, player = {...raid.player};
    constrain(arena,boss,2.2); constrain(arena,player,0.55);
    const depth = raid.shape === 'round' ? raid.width : raid.depth;
    const scale = Math.max(16, raid.width, depth);
    const size = scale * 1.25;
    svg.setAttribute('viewBox', `${-size / 2} ${-size / 2} ${size} ${size}`);
    const shape = raid.shape === 'round' ? `<circle r="${raid.width / 2}"/>` : `<rect x="${-raid.width / 2}" y="${-depth / 2}" width="${raid.width}" height="${depth}"/>`;
    const skill = raid.skills[skillIndex];
    let seed = sampleSeed;
    const events = tab === 'phase' ? sequence(raid.phases[phaseIndex].steps[stepIndex]) : sequence({skill:skillIndex});
    const sample = events.flatMap(event=>{
      const source = raid.skills[event.skill];
      const receiver = arena.allies?.[previewReceiver];
      const layers = tab !== 'phase' || previewReceiver === -2 ? source.layers : source.layers.filter(part=>{
        if (part.anchor === 'receiver' && !receiver) return false;
        const matches = (rule:typeof part.conditions[number])=>rule.kind === 'passed' ? !!receiver : rule.kind === 'unpassed' ? !receiver : true;
        return !part.conditions.length || (part.any ? part.conditions.some(matches) : part.conditions.every(matches));
      }).map(part=>part.anchor === 'receiver' && receiver ? {...part,anchor:'fixed' as const,x:receiver.x,z:receiver.z} : part);
      return zonesFor({...source,layers}, event.source === 'echo' && arena.echo ? arena.echo : boss, player, arena, () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 4294967296;
      }).map(zone=>({...zone,delay:(zone.delay ?? 0)+event.at}));
    });
    const scrub = root.querySelector<HTMLInputElement>('#preview-time');
    if (scrub) {
      const duration = Math.max(...sample.map(zone => zone.windup+zone.delay),...events.map(event=>event.at+raid.skills[event.skill].cast),skill.cast);
      const score = root.querySelector<HTMLElement>('.score');
      if (score) {
        score.innerHTML = events.map(event=>{
          const action = raid.skills[event.skill];
          const name = `${event.source === 'echo' ? '协' : '主'} · ${escape(action.name)}　${event.at}s`;
          return `<div><button class="${event.source}" title="${name}" data-seek="${event.at+action.cast}" style="margin-left:${100*event.at/duration}%;width:${100*action.cast/duration}%">${name}</button></div>`;
        }).join('');
        score.style.setProperty('--cursor',previewTime === null ? '-1%' : `${Math.min(100,100*previewTime/duration)}%`);
      }
      root.querySelectorAll<HTMLInputElement>('[data-event]').forEach(track=>{
        const event = raid.phases[phaseIndex].steps[stepIndex].events![Number(track.dataset.event)];
        track.value = String(event.at);
        track.style.setProperty('--start',`${100*event.at/Number(track.max)}%`);
        track.style.setProperty('--end',`${100*(event.at+raid.skills[event.skill].cast)/Number(track.max)}%`);
      });
      scrub.max = String(duration + 0.3);
      if (previewTime !== null) previewTime = Math.min(previewTime, duration + 0.3);
      scrub.value = String(previewTime ?? 0);
      root.querySelector('.preview-label')!.textContent = previewTime === null ? '全部判定' : `${previewTime.toFixed(2)} s`;
    }
    const zones = tab === 'arena' ? '' : sample.map(zone => {
      const elapsed = (previewTime ?? 0) - (zone.delay ?? 0);
      const impact = elapsed + 1e-8 >= zone.windup;
      if (previewTime !== null && (elapsed < 0 || elapsed >= zone.windup + 0.3 || zone.warning === 'hidden' || (zone.warning === 'impact' && !impact))) return '';
      const style = previewTime !== null ? (impact ? 'fill="#fff3d2" stroke="#ffffff" fill-opacity=".55"' : '')
        : zone.warning === 'hidden' ? 'fill="#c599ff" stroke="#ceafff" stroke-dasharray=".4 .25"' : zone.warning === 'impact' ? 'fill="#ff687a" stroke="#ff95a3"' : '';
      const radius = zone.radius!, inner = zone.inner!;
      const path = zone.shape === 'rect' ? `<rect x="${-zone.width! / 2}" width="${zone.width}" height="${zone.length}" transform="rotate(${-zone.angle! * 180 / Math.PI})"/>`
        : zone.shape === 'circle' ? `<circle r="${radius}"/>` : `<path fill-rule="evenodd" d="M${radius} 0a${radius} ${radius} 0 1 0 ${-2 * radius} 0a${radius} ${radius} 0 1 0 ${2 * radius} 0 M${inner} 0a${inner} ${inner} 0 1 0 ${-2 * inner} 0a${inner} ${inner} 0 1 0 ${2 * inner} 0"/>`;
      const line = zone.effect === 'tether' ? `<path d="M0 0L${player.x-zone.x} ${player.z-zone.z}" stroke-width=".22"/>` : '';
      const friendly = zone.effect === 'stack' || zone.effect === 'tower';
      return `<g ${style || (friendly ? 'fill="#399dff" stroke="#9ad8ff"' : '')} transform="translate(${zone.x} ${zone.z})">${path}${line}</g>`;
    }).join('');
    svg.innerHTML = `<defs><pattern id="grid" width="2" height="2" patternUnits="userSpaceOnUse"><path d="M0 2V0H2" stroke="#446373" fill="none" stroke-width=".055"/></pattern><clipPath id="bounds">${shape}</clipPath></defs>
      <g fill="#142733" stroke="${raid.color}" stroke-width=".13">${shape}</g><g fill="url(#grid)">${shape}</g>
      <g fill="none" stroke="${raid.color}" stroke-width=".055" opacity=".65" transform="scale(.95)">${shape}</g>
      <g clip-path="url(#bounds)" fill="#ff854e" fill-opacity=".32" stroke="#ffab66" stroke-width=".1">${zones}</g>
      ${Array.from({length: 72}, (_, index) => raid.shape === 'round' ? `<path transform="rotate(${index * 5})" d="M0 ${-raid.width / 2}v${index % 3 ? 0.28 : 0.6}" stroke="${raid.color}" stroke-width=".09"/>` : '').join('')}
      ${arena.width < raid.width ? `<g fill="none" stroke="#ffdf9b" stroke-width=".2" transform="scale(${arena.width/raid.width})">${shape}</g>` : ''}
      ${(arena.traps ?? []).map((trap,index)=>`<g transform="translate(${trap.x} ${trap.z})" data-drag="trap${index}"><circle r="${trap.radius}" fill="#fa3950" fill-opacity=".08" stroke="#ff6377" stroke-dasharray=".35 .2" stroke-width=".1" pointer-events="none"/><path d="M-.8 0L-.4 -.7H.4L.8 0 .4 .7H-.4Z" fill="#fe7284"/></g>`).join('')}
      ${arena.echo ? `<g transform="translate(${arena.echo.x} ${arena.echo.z})" data-drag="echo"><circle r="1.9" fill="#271d43" stroke="#c5a1ff" stroke-width=".12"/><path d="M0 -1.45L1 0 0 1.45 -1 0Z" fill="#ccaaff"/></g>` : ''}
      <g transform="translate(${boss.x} ${boss.z})" data-drag="boss"><circle r="2.15" fill="#321e22" stroke="#ffc086" stroke-width=".12"/><path d="M0 -1.4L1.1 0 0 1.4 -1.1 0Z" fill="#ffac69"/><path d="M0 -.7L.5 0 0 .7 -.5 0Z" fill="#422d35"/></g>
      ${(arena.allies ?? []).map((pos,index) => `<g transform="translate(${pos.x} ${pos.z})" data-drag="${index}"><circle r=".85" fill="#133d39" stroke="#66ffce" stroke-width=".12"/><text font-size="1.1" fill="#aaffde" text-anchor="middle" y=".38">${index+1}</text></g>`).join('')}
      <g transform="translate(${player.x} ${player.z})" data-drag="player"><circle r="1.06" fill="#102535" stroke="#9ce8ff" stroke-width=".12"/><path d="M0 -.8L.62 .55 0 .29 -.62 .55Z" fill="#96eaff"/></g>`;
  }
  function render() {
    const scroll = root.querySelector('aside')?.scrollTop ?? 0;
    const trackScroll = root.querySelector('.steps')?.scrollLeft ?? 0;
    const navScroll = root.querySelector('nav')?.scrollTop ?? 0;
    actions = []; fields = [];
    const skill = raid.skills[skillIndex], part = skill.layers[layerIndex];
    const phase = raid.phases[phaseIndex], step = phase.steps[stepIndex];
    const row = (...items: string[]) => `<div class="pair">${items.join('')}</div>`;
    const point = (pos: Raid['boss']) => row(field('X', pos, 'x'), field('Z', pos, 'z'));
    const active = (yes: boolean) => yes ? 'selected' : '';
    let inspector = '';
    if (tab === 'arena') {
      inspector = `<h3>场地设置</h3>` + field('副本名称', raid, 'name') + row(field('形状', raid, 'shape', {round:'圆形',box:'矩形'}), field('边界色', raid, 'color')) +
        row(field(raid.shape === 'round' ? '直径 · m' : '宽度 · m', raid, 'width'), raid.shape === 'box' ? field('纵深 · m', raid, 'depth') : '') +
        `<small>尺寸 16–60 米 · 可拖动出生点</small><h3>首领</h3>` + field('名称', raid, 'bossName') + field('生命值', raid, 'hp') + point(raid.boss) +
        `<h3>协战首领 ${raid.echo ? button('移除',()=>{
          if (raid.phases.some(item=>item.steps.some(entry=>entry.events?.some(event=>event.source === 'echo')))) throw Error('请先移除协战首领的事件');
          delete raid.echo;
        },'remove') : button('＋ 添加',()=>raid.echo={name:'月弦',x:5,z:0})}</h3>` +
        (raid.echo ? field('名称',raid.echo,'name')+point(raid.echo)+field('独立生命值 · 0 为不可选中',raid.echo,'hp')+'<small>大于 0 时需击败两名首领</small>' : '') +
        `<h3>玩家</h3><label>试打职业<select id="test-job">${jobIds().map(job=>`<option value="${job}" ${game.player.job===job?'selected':''}>${escape(jobs[job].name)}</option>`).join('')}</select></label>` + field('基准生命 · 职业生命按比例缩放', raid, 'playerHp') + point(raid.player) +
        `<h3>仇恨与平 A ${button(raid.battle?'关闭':'开启',()=>{if(raid.battle) delete raid.battle;else raid.battle=battleRules();})}</h3>`+
        (raid.battle ? row(field('间隔 · 秒',raid.battle,'interval'),field('平 A 伤害',raid.battle,'damage'))+row(field('队友生命',raid.battle,'allyHp'),field('队友攻击',raid.battle,'allyPower'))+field('队友横向巡逻 · 米',raid.battle,'patrol')+'<small>每名首领独立记仇恨 · 队友每 1.8 秒攻击</small>' : '<small>开启后队友可移动、参战、受伤与治疗</small>')+
        `<h3>模拟队友 ${raid.allies?.length ?? 0}/7 ${button('＋ 添加',()=>{
          const team = raid.allies ??= [];
          if (team.length >= 7) return;
          const angle = team.length * Math.PI * 2 / 7;
          const pos = {x:Math.round(Math.cos(angle)*4),z:Math.round(Math.sin(angle)*4)};
          team.push(pos);
        })}</h3><small>拖动绿色编号布置站位，参与人数判定</small>` + (raid.allies ?? []).map((pos,index)=>`<h3>队友 ${index+1}${button('移除',()=>raid.allies!.splice(index,1),'remove')}</h3>`+point(pos)).join('')+
        `<h3>周期机关 ${button('＋ 添加',()=>{
          const traps = raid.traps ??= [];
          if (traps.length<12) traps.push({x:3,z:3,radius:2.5,interval:8,windup:2,damage:20});
        })}</h3><small>拖动红色六边形 · 周期末结算</small>`+(raid.traps ?? []).map((trap,index)=>`<h3>机关 ${index+1} ${button('移除',()=>raid.traps!.splice(index,1),'remove')}</h3>`+point(trap)+row(field('半径',trap,'radius'),field('伤害',trap,'damage'))+row(field('周期 · 秒',trap,'interval'),field('预警 · 秒',trap,'windup'))).join('');
    } else if (tab === 'skill') {
      inspector = '<h3>技能属性</h3>' + field('技能名称', skill, 'name') + field('基础读条 · 秒', skill, 'cast') +
        `<h3>范围层 ${button('＋ 添加', () => { if (skill.layers.length < 12) layerIndex = skill.layers.push(layer()) - 1; })}</h3>` +
        `<div class="layers">${skill.layers.map((item, index) => button(`${index + 1} ${shapes[item.shape]}`, () => layerIndex = index, active(index === layerIndex))).join('')}</div>` +
        field('结算机制',part,'effect',effects) +
        (part.effect === 'relay' ? field('队友持印 · 秒',part,'seconds')+'<small>读条内接触队友转交印记，超时受伤。仅保留最新持印者。</small>' : part.effect === 'stack' || part.effect === 'spread' ? '<small>跟随玩家，结算时按圈内站位计数</small>' :
        row(part.effect === 'damage' || part.effect === 'mark' ? field('形状', part, 'shape', shapes) : '', field('定位', part, 'anchor', {boss:'施法者',...(part.effect !== 'tether' ? {player:'玩家',aggro:'第一仇恨'} : {}),receiver:'持印队友',fixed:'固定点',random:'全场随机',nearPlayer:'玩家周围',nearBoss:'施法者周围'}))) +
        (part.anchor==='aggro'?'<small>读条开始时锁定最高仇恨位置，预览以玩家示意</small>':'')+
        (part.anchor === 'receiver' ? '<small>无人持印时跳过此层 · 预览以队友 1 示意</small>' : '') +
        (part.effect === 'stack' || part.effect === 'tower' ? field('最低人数 · 含自己',part,'people') + `<small>${part.effect === 'stack' ? '达标平分伤害，不足承受全额' : '人数不足时玩家承受全额伤害'}</small>` : '') +
        (part.effect === 'push' ? field('击退距离 · m',part,'push') : '') +
        (part.effect === 'mark' ? field('易伤 +50% · 持续秒数',part,'seconds') : '') +
        field('范围提示', part, 'warning', {always:'提前预警', impact:'仅结算时显示',hidden:'始终隐藏'}) +
        (randomAnchor(part) ? row(field('落点数 · 1–16', part, 'drops'),field('间隔 · 秒', part, 'interval')) +
          (part.anchor === 'random' ? '' : field('散布半径 · m', part, 'spread')) + '<small>施法时锁定，每次重新抽取</small>' : '') +
        (part.anchor === 'fixed' ? point(part) + '<small>点击场地设置落点</small>' : '') +
        (part.shape === 'rect' ? row(field('宽 · m', part, 'width'), field('长 · m', part, 'length')) + row(field('旋转 · °', part, 'angle'), field('射线数', part, 'count')) + field('方向', part, 'aim', {false:'固定朝向',true:'瞄准第一仇恨'})
          : row(field(part.effect === 'tether' ? '拉断距离 · m' : '半径 · m', part, 'radius'), part.shape === 'donut' ? field('内半径', part, 'inner') : '')) +
        row(field('伤害', part, 'damage'), field('延迟 · 秒', part, 'delay')) +
        `<h3>触发条件 ${button('＋ 添加',()=>{ if (part.conditions.length < 8) part.conditions.push({kind:'marked',value:10}); })}</h3>` +
        (part.conditions.length ? field('开始读条时检查',part,'any',{false:'全部满足',true:'任一满足'}) : '<small>无条件 · 每次都触发</small>') +
        part.conditions.map((rule,index)=>row(field('条件 '+(index+1),rule,'kind',predicates),...(['marked','clean','passed','unpassed'].includes(rule.kind) ? [] : [field('阈值',rule,'value')])) +button('移除条件 '+(index+1),()=>part.conditions.splice(index,1),'remove')).join('') +
        (skill.layers.length > 1 ? button('删除此层', () => { skill.layers.splice(layerIndex, 1); layerIndex = 0; }, 'remove') : '') +
        '<h3>技能管理</h3>' + row(button('复制技能', () => { if (raid.skills.length < 64) { skillIndex = raid.skills.push(structuredClone(skill)) - 1; raid.skills[skillIndex].name = skill.name.slice(0, 28) + ' 副本'; } }), button('删除技能', () => {
          if (raid.phases.some(item => item.steps.some(entry => choices(entry).includes(skillIndex) || entry.events?.some(event=>event.skill===skillIndex)))) throw Error('请先移除时间轴或候选池中的该技能');
          raid.skills.splice(skillIndex, 1);
          raid.phases.forEach(item => item.steps.forEach(entry => {
            if (entry.skill > skillIndex) entry.skill--;
            entry.events?.forEach(event=>{if (event.skill > skillIndex) event.skill--;});
            if (entry.alternatives) entry.alternatives = entry.alternatives.map(index => index > skillIndex ? index - 1 : index);
          }));
          skillIndex = layerIndex = 0;
        }, 'remove'));
    } else {
      const span = Math.max(10,...sequence(step).map(event=>event.at+raid.skills[event.skill].cast+1));
      const timeline = `<h3>联动事件 ${button('＋ 追加',()=>{
        const entries = step.events ??= [];
        if (entries.length >= 8) throw Error('每步最多追加 8 个事件');
        entries.push({at:0,source:raid.echo ? 'echo' : 'boss',skill:step.skill});
      })}</h3><small>以基础技能开读为 0 秒 · 拖动色条调起点，输入框可设 0–120 秒</small>` +
        (step.events ?? []).map((event,index)=>`<div class="event ${event.source}">`+
          row(field('施法者',event,'source',raid.echo ? {boss:raid.bossName,echo:raid.echo.name} : {boss:raid.bossName}),field('起点 · 秒',event,'at'))+
          field(`事件 ${index+1}`,event,'skill',Object.fromEntries(raid.skills.map((item,number)=>[number,item.name])))+
          `<input type="range" aria-label="事件 ${index+1} 起点" data-event="${index}" min="0" max="${Math.min(120,span)}" step="0.1" value="${event.at}">`+
          row(button('看落点',()=>previewTime=event.at+raid.skills[event.skill].cast),button('移除',()=>step.events!.splice(index,1),'remove'))+'</div>').join('');
      inspector = `<h3>阶段 P${phaseIndex + 1}</h3>` + (phaseIndex ? field('进入条件', phase, 'trigger', {hp:'首领血量 ≤ %',time:'开战时间 ≥ 秒'}) + field('触发值', phase, 'threshold') : '<small>战斗开始时进入</small>') +
        field('场地比例 · 50–100%',phase,'scale') + '<small>相对原场地 · 队友同步缩放站位</small>' +
        field('出招方式', phase, 'random', {false:'顺序循环',true:'随机抽取步骤'}) + field('随机抽取规则',phase,'noRepeat',{false:'允许连续相同',true:'有其他选择时不连放'}) + field('等待时追击速度 · m/s', phase, 'speed') + '<small>0 为原地施法 · 读条结束后检查转阶段</small>' +
        `<h3>步骤 ${stepIndex + 1} · ${choices(step).length > 1 ? '随机选一' : '固定释放'}</h3>` +
        field('基础技能', step, 'skill', Object.fromEntries(raid.skills.map((item, index) => [index, item.name]).filter((_,index) => !step.alternatives?.includes(index)))) +
        timeline +
        '<small>添加候选，与基础技能等概率抽取</small><div class="layers pool">' + raid.skills.map((item,index) => {
          if (index === step.skill) return '';
          const chosen = step.alternatives?.includes(index) ?? false;
          return button(`${chosen ? '✓' : '＋'} ${escape(item.name)}`, () => {
            const pool = step.alternatives ?? [];
            step.alternatives = chosen ? pool.filter(value => value !== index) : [...pool,index];
          },active(chosen));
        }).join('') + '</div>' + field('释放前等待 · 秒', step, 'wait') +
        row(...[-1, 1].map(delta => button(delta < 0 ? '← 前移' : '后移 →', () => {
          const index = stepIndex + delta;
          if (phase.steps[index]) { phase.steps.splice(stepIndex, 1); phase.steps.splice(index, 0, step); selectStep(index); }
        }))) + button('编辑基础技能', () => { skillIndex = step.skill; layerIndex = 0; tab = 'skill'; }) +
        (phase.steps.length > 1 ? button('删除步骤', () => { phase.steps.splice(stepIndex, 1); selectStep(0); }, 'remove') : '') +
        (phaseIndex ? button('删除阶段', () => { raid.phases.splice(phaseIndex, 1); phaseIndex--; selectStep(0); }, 'remove') : '');
    }
    const linked = tab === 'phase' && step.events?.length;
    const branch = tab === 'phase' && raid.allies?.length && sequence(step).some(event=>raid.skills[event.skill].layers.some(part=>part.effect === 'relay' || part.anchor === 'receiver' || part.conditions.some(rule=>rule.kind === 'passed' || rule.kind === 'unpassed')));
    const receiverSelect = branch ? `<select id="holder" aria-label="模拟持印状态">${['全部分支','未传印',...raid.allies!.map((_,index)=>`队友 ${index+1} 持印`)].map((label,index)=>`<option value="${index-2}" ${previewReceiver===index-2?'selected':''}>${label}</option>`).join('')}</select>` : '';
    root.innerHTML = `<header><strong>◈　副本编辑器</strong>${button('新建', () => { const data = example(); data.name = '新副本 ' + (library.length + 1); data.skills = [{ name:'技能 1', cast:2, layers:[layer()] }]; data.phases = [{...data.phases[0],steps:[{skill:0,wait:1}]}]; load(data); })}
      <select id="library"><option value="">副本库</option><option value="-5">示例 · 双星前线 · F8</option><option value="-4">示例 · 双星交响 · F7</option><option value="-3">示例 · 共鸣演习场 · F6</option><option value="-2">示例 · 流星试验场 · F4</option><option value="-1">示例 · 星环回廊</option>${library.map((item,index) => `<option value="${index}">${escape(item.name)}</option>`).join('')}</select>
      ${button('导入', importFile)}${button('导出', exportFile)}<i></i>${button('保存', save)}${button('▶ 试打 · F2', play, 'primary')}${button('退出', close)}</header>
      <nav><h4>ENCOUNTER</h4>${button('◎　场地与角色', () => tab = 'arena', active(tab === 'arena'))}
      <h4>技能库　${raid.skills.length}</h4>${raid.skills.map((item,index) => button(`<b>◇</b> ${escape(item.name)}`, () => { skillIndex = index; layerIndex = 0; tab = 'skill'; }, active(tab === 'skill' && skillIndex === index))).join('')}
      ${button('＋ 新增技能', () => { if (raid.skills.length < 64) { skillIndex = raid.skills.push({name:`技能 ${raid.skills.length + 1}`, cast:2, layers:[layer()]}) - 1; layerIndex = 0; tab = 'skill'; } }, 'add')}
      <h4>BOSS 行为</h4>${raid.phases.map((item,index) => button(`P${index + 1}　${!index ? '开战' : item.trigger === 'time' ? `${item.threshold} 秒` : `HP ≤ ${item.threshold}%`}`, () => { phaseIndex = index; selectStep(0); }, active(tab === 'phase' && index === phaseIndex))).join('')}
      ${button('＋ 新增阶段', () => { if (raid.phases.length < 16) { phaseIndex = raid.phases.push({...structuredClone(phase), threshold:Math.floor(phase.threshold / 2)}) - 1; selectStep(0); } }, 'add')}</nav>
      <main><div class="caption">${escape(raid.name)}　/　${tab === 'arena' ? '出生点' : escape(skill.name)}</div><svg></svg><div class="legend">${tab === 'arena' ? '◆ 首领　<span>▲ 玩家</span>　·　每格 2 m' : '<em>● 预警</em>　<b>● 结算</b>　<i>◌ 隐藏</i>'}</div>
      ${tab === 'arena' ? '' : `<div class="preview-tools">${linked ? '<div class="score"></div>' : ''}${button('全览', () => previewTime = null, active(previewTime === null))}${button('读条', () => previewTime = 0)}${button('命中', () => previewTime = skill.cast + skill.layers[layerIndex].delay)}${receiverSelect}${skill.layers.some(randomAnchor) ? button('↻ 重抽', () => sampleSeed++) : ''}<span class="preview-label"></span><input id="preview-time" aria-label="模拟战斗时间" type="range" min="0" step="0.01"></div>`}</main>
      <aside>${inspector}</aside><footer><div class="track">P${phaseIndex + 1}　${phase.random ? '随机池' : '循环时间轴'} ${button('＋ 加入当前技能', () => { if (phase.steps.length < 64) selectStep(phase.steps.push({skill:skillIndex,wait:1}) - 1); })}</div>
      <div class="steps">${phase.steps.map((entry, index) => button(`<small>${String(index + 1).padStart(2,'0')}　+${entry.wait}s ${entry.events?.length ? ` · 联动 ×${entry.events.length}` : ''}</small>${choices(entry).length > 1 ? `随机 ${choices(entry).length} 选 1` : escape(raid.skills[entry.skill].name)}`, () => selectStep(index), active(tab === 'phase' && stepIndex === index))).join('')}</div></footer><output>${escape(status)}</output>`;
    root.querySelector('aside')!.scrollTop = scroll;
    root.querySelector('nav')!.scrollTop = navScroll;
    root.querySelector('.steps')!.scrollLeft = trackScroll;
    preview();
  }
  let dirty = false;
  function changed() {
    dirty = true;
    message('未保存 · 点击保存可自定义名称');
  }
  root.onclick = event => {
    const target = (event.target as Element).closest('button');
    if (!target) return;
    if (target.dataset.seek) { previewTime = Number(target.dataset.seek); render(); return; }
    const before = JSON.stringify(raid);
    const previous = raid;
    const previousSkill = skillIndex, previousTab = tab;
    try {
      actions[Number(target.dataset.action)]();
      if (previousSkill !== skillIndex || previousTab !== tab || previous !== raid) {
        previewTime = null;
        root.querySelector('aside')!.scrollTop = 0;
      }
      if (previous === raid && before !== JSON.stringify(raid)) changed();
      if (!root.hidden && !dialogs.open) render();
    }
    catch (error) { message(String(error)); }
  };
  root.onkeydown = event => event.stopPropagation();
  root.oninput = event => {
    const input = event.target as HTMLInputElement;
    if (input.id==='test-job') { game.selectJob(input.value as Job); return; }
    if (input.id === 'holder') { previewReceiver = Number(input.value); preview(); return; }
    if (input.dataset.event !== undefined) {
      const eventData = raid.phases[phaseIndex].steps[stepIndex].events![Number(input.dataset.event)];
      eventData.at = Number(input.value);
      input.closest('.event')!.querySelector<HTMLInputElement>('input[type=number]')!.value = input.value;
      previewTime = eventData.at;
      changed(); preview(); return;
    }
    if (input.id === 'preview-time') {
      previewTime = Number(input.value);
      root.querySelector('.preview-tools > button')?.classList.remove('selected');
      preview();
      return;
    }
    if (input.id === 'library') {
      if (input.value) { load(input.value === '-5' ? siegeExample() : input.value === '-4' ? twinExample() : input.value === '-3' ? partyExample() : input.value === '-2' ? meteorExample() : library[Number(input.value)] ?? example()); render(); }
      return;
    }
    fields[Number(input.dataset.id)](input.value);
    changed();
    if (input.tagName === 'SELECT') {
      if (tab === 'phase') selectStep(stepIndex);
      render();
    } else {
      try { validate(raid); preview(); } catch (error) { message(String(error)); }
    }
  };
  let drag: string | undefined;
  function move(event: PointerEvent) {
    if (!drag) return;
    const svg = root.querySelector('svg')!;
    const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(svg.getScreenCTM()!.inverse());
    const pos = drag.startsWith('trap') ? raid.traps![Number(drag.slice(4))] : drag === 'fixed' ? raid.skills[skillIndex].layers[layerIndex] : drag === 'echo' ? raid.echo! : drag === 'boss' || drag === 'player' ? raid[drag] : raid.allies![Number(drag)];
    pos.x = Math.round(point.x * 10) / 10; pos.z = Math.round(point.y * 10) / 10;
    constrain(raid, pos, drag === 'boss' || drag === 'echo' ? 2.2 : drag === 'fixed' ? 0 : 0.55);
    changed();
    preview();
  }
  root.onpointerdown = event => {
    const target = event.target as Element;
    if (!target.closest('svg') || tab === 'phase') return;
    drag = target.closest<SVGGElement>('[data-drag]')?.dataset.drag as typeof drag;
    if (!drag && tab === 'skill' && raid.skills[skillIndex].layers[layerIndex].anchor === 'fixed') drag = 'fixed';
    if (drag) { root.setPointerCapture(event.pointerId); move(event); }
  };
  root.onpointermove = move;
  root.onlostpointercapture = () => { if (drag) { drag = undefined; render(); } };
  toggle.onclick = edit;
  function shortcut(event: KeyboardEvent) {
    if (game.online || dialogs.open || document.querySelector('dialog[open]')) return;
    if (game.editing && (event.metaKey || event.ctrlKey) && event.code === 'KeyS') {
      event.preventDefault(); event.stopImmediatePropagation(); save(); return;
    }
    if (!game.editing && game.state==='title' && !event.repeat) {
      if (event.code==='F8') {
        event.preventDefault(); event.stopImmediatePropagation();
        game.ui.setRaidLibrary(builtins, library, frontline);
        game.startRun(); return;
      }
      if ((event.code==='ArrowLeft' || event.code==='ArrowRight') && !(event.target instanceof HTMLSelectElement)) {
        event.preventDefault(); event.stopImmediatePropagation();
        game.ui.cycleRaid(event.code==='ArrowLeft' ? -1 : 1); return;
      }
    }
    if (game.editing && ['F4','F6','F7','F8'].includes(event.code) && !event.repeat && !event.altKey) {
      event.preventDefault(); event.stopImmediatePropagation();
      load(event.code === 'F8' ? siegeExample() : event.code === 'F7' ? twinExample() : event.code === 'F6' ? partyExample() : meteorExample()); render();
      return;
    }
    if (game.editing && event.code === 'F2' && !event.repeat) {
      event.preventDefault(); event.stopImmediatePropagation();
      try { play(); } catch (error) { message(String(error)); }
      return;
    }
    if (!event.repeat && root.hidden && ((game.state === 'title' && event.code === 'KeyE') || (game.raid && event.code === 'F2'))) {
      event.preventDefault(); event.stopImmediatePropagation(); edit();
    }
  }
  window.addEventListener('keydown', shortcut, true);
  return {
    update() {
      toggle.hidden = !!game.online || game.editing || (!game.raid && game.state !== 'title');
      toggle.classList.toggle('in-raid', !!game.raid);
      const text = game.raid ? '← 返回编辑器 · F2' : '◇　副本编辑器 · E';
      if (toggle.textContent !== text) toggle.textContent = text;
    },
    dispose() { dialogs.dispose(); root.remove(); toggle.remove(); window.removeEventListener('keydown', shortcut, true); },
  };
}
