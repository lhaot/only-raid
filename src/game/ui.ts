import type { Upgrade } from './upgrades';
import type { Raid } from './raid';
import type { CombatAction } from './input';
import { roman } from './util';
import { actions as jobActions, jobIds, jobs, skillEffects, targeted, type Job } from './jobs';

export interface HudSnapshot {
  hp: number;
  maxHp: number;
  limit: number;
  potions: number;
  potionMax: number;
  dashReady: number;
  dashMax: number;
  dashRechargeRatio: number;
  skillCd: number;
  skillCdMax: number;
  targetSelected: boolean;
  bossHp: number;
  enemyName?:string;
  party?:{label:string;ratio:number;enemy?:boolean}[];
  bossMax: number;
  bossPhase: number;
  cast: { name: string; cn: string; progress: number; remaining: number } | null;
  concurrent?: import('./boss').BossCast[];
  playerCast: { name: string; progress: number; remaining: number; mobile: boolean } | null;
  nextImpact: number | null;
  fightTime: number;
  job: Job;
  invulnerable: boolean;
  distance: number;
  attackCd: number;
  attackCdMax: number;
  mana:number;
  limitCd:number;
  potionCd: number;
  dashSeconds: number;
  tier: number;
  modifier: string | null;
  marker: { kind: 'sever' | 'bind'; progress: number } | null;
  markerX: number;
  markerY: number;
  hint: string | null;
  muted: boolean;
}

export interface ClearStats {
  tier: number;
  time: number;
  hp: number;
  maxHp: number;
}

export interface DeathStats {
  tier: number;
  time: number;
  bossPct: number;
}

export interface UICallbacks {
  onJob: (job: Job) => void;
  onHome: () => void;
  onRestart: () => void;
  onPause: () => void;
  onMute: () => boolean;
  onStart: () => void;
  onRetry: () => void;
  onContinue: () => void;
  onAction: (action: CombatAction) => void;
}

function el<T extends Element>(root: ParentNode, selector: string): T {
  const found = root.querySelector(selector);
  if (!found) throw new Error(`UI element missing: ${selector}`);
  return found as T;
}

export class UI {
  selectedRaid: Raid | null = null;
  private readonly nodes = new Map<string, HTMLElement>();

  private node(selector: string) {
    let node = this.nodes.get(selector);
    if (!node) {
      node = el<HTMLElement>(this.hud, selector);
      this.nodes.set(selector, node);
    }
    return node;
  }

  private text(selector: string, value: string) {
    const node = this.node(selector);
    if (node.textContent !== value) node.textContent = value;
  }

  private readonly hud: HTMLDivElement;
  private readonly screens: HTMLDivElement;
  private readonly callbacks: UICallbacks;

  private readonly bossFill: HTMLDivElement;
  private readonly targetStatus: HTMLElement;
  private bossPhaseDots: HTMLElement[];
  private readonly castWrap: HTMLDivElement;
  private readonly castName: HTMLDivElement;
  private readonly castEn: HTMLElement;
  private readonly castCn: HTMLElement;
  private readonly castFill: HTMLDivElement;
  private readonly hpFill: HTMLDivElement;
  private readonly hpText: HTMLElement;
  private readonly limitWrap: HTMLDivElement;
  private readonly limitFill: HTMLDivElement;
  private readonly pots: HTMLDivElement;
  private readonly dashSkill: HTMLElement;
  private readonly dashCd: HTMLDivElement;
  private readonly dashCharge: HTMLElement;
  private readonly pulseSkill: HTMLElement;
  private readonly pulseCd: HTMLDivElement;
  private readonly limitSkill: HTMLElement;
  private readonly limitCd: HTMLDivElement;
  private readonly trialTitle: HTMLElement;
  private readonly trialMod: HTMLElement;
  private readonly bannerEl: HTMLDivElement;
  private readonly bannerEn: HTMLDivElement;
  private readonly bannerCn: HTMLDivElement;
  private readonly hintEl: HTMLDivElement;
  private readonly markerEl: HTMLDivElement;
  private readonly markerCn: HTMLDivElement;
  private readonly markerFill: HTMLElement;
  private readonly flashEl: HTMLDivElement;

  private readonly titleScreen: HTMLDivElement;
  private readonly deathScreen: HTMLDivElement;
  private readonly clearScreen: HTMLDivElement;
  private readonly upgradeScreen: HTMLDivElement;
  private readonly pauseScreen: HTMLDivElement;
  private readonly upgradeCards: HTMLDivElement;

  private bannerTimer: number | null = null;
  private hintTimer: number | null = null;
  private upgradeKeyHandler: ((e: KeyboardEvent) => void) | null = null;
  private shownPots = -1;
  private shownPotMax = -1;

  constructor(callbacks: UICallbacks) {
    this.callbacks = callbacks;

    this.hud = document.createElement('div');
    this.hud.className = 'hud';
    this.hud.innerHTML = `
      <div class="hud__flash"></div>
      <div class="trial"><b>TRIAL I</b><time>00:00</time><span class="mod"></span></div>
      <div class="utilities"><button class="battle-menu">Ⅱ　菜单 · P</button><button class="mute-state">声音开 · M</button></div>

      <div class="boss">
        <div class="boss__name">
          THE WARDEN <span>守望者</span>
          <div class="boss__phases"><i class="on"></i><i></i></div>
          <strong class="boss-pct"></strong>
        </div>
        <div class="bar"><div class="bar__fill"></div></div>
        <div class="target-row"><span class="target-status">未选中 · 左键 / TAB / 1</span><span class="boss-detail"></span></div>
        <div class="cast">
          <div class="cast__name"><span class="cast__en"></span><span class="cast__cn"></span><b class="cast-time"></b></div>
          <div class="bar"><div class="bar__fill"></div></div>
        </div>
        <div class="concurrent"></div><div class="wave-time"></div>
      </div>

      <div class="banner"><div class="banner__en"></div><div class="banner__cn"></div></div>

      <div class="marker"><span class="marker__glyph">散</span><div class="marker__cn"></div></div>

      <div class="self-cast"><div><strong></strong><span></span><b></b></div><div class="bar"><div class="bar__fill"></div></div></div>
      <div class="player">
        <div class="player__row"><span class="job-name">剑士</span><b class="hp-text">100 / 100</b></div>
        <div class="bar player__hp"><div class="bar__fill"></div></div>
        <div class="mp-row"><div class="bar"><div class="bar__fill"></div></div><span></span></div>
        <div class="player__meta">
          <div class="pots"></div>
          <div class="limit"><div class="limit__fill"></div></div>
          <span class="limit-value"></span>
        </div>
      </div>

      <div class="skills" aria-label="技能快捷栏">
        <button class="skill is-ready" data-skill="basic" title="三段斩 · 1"><div class="skill__glyph">斩</div><div class="skill__key">1</div><div class="skill__cd"></div></button>
        <button class="skill" data-skill="pulse" title="以太爆发 · 2"><div class="skill__glyph">环</div><div class="skill__key">2</div><div class="skill__cd"></div></button>
        <button class="skill" data-skill="dash" title="无敌闪避 · 3 / 空格"><span class="skill__charge">2</span><div class="skill__glyph">步</div><div class="skill__key">3</div><div class="skill__cd"></div></button>
        <button class="skill is-big" data-skill="limit" title="极限技 · 4"><div class="skill__glyph">耀</div><div class="skill__key">4</div><div class="skill__cd"></div></button>
        <button class="skill" data-skill="potion" title="药水 · Shift+1"><span class="skill__charge"></span><div class="skill__glyph">药</div><div class="skill__key">SHIFT+1</div></button>
      </div>

      <div class="party-panel"></div><div class="hint"></div>
    `;
    document.body.appendChild(this.hud);

    this.screens = document.createElement('div');
    this.screens.className = 'screens';
    this.screens.innerHTML = `
      <div class="screen" data-screen="title">
        <div class="screen__inner">
          <div class="title__mark">◈ ◈ ◈</div>
          <h1 class="title__en">ONLY RAID</h1>
          <div class="title__cn">孤 影 试 炼</div>
          <div class="job-picker">
            <button data-job="blade"><small>01　/　MELEE</small><b>剑士</b><span>近战连斩 · 移动蓄力</span></button>
            <button data-job="star"><small>02　/　RANGED</small><b>星术师</b><span>远程读条 · 瞬发陨星</span></button>
            <button data-job="tank"><small>03　/　TANK</small><b>誓卫</b><span>群体嘲讽 · 团队减伤</span></button>
            <button data-job="healer"><small>04　/　HEALER</small><b>灵愈师</b><span>群体治疗 · 全队复苏</span></button>
          </div>
          <div class="job-tools"><select aria-label="职业库"></select><button>✧　职业编辑器 · J</button></div>
          <div class="raid-picker">
            <button aria-label="上一个副本">‹</button>
            <label><small>选择副本</small><select aria-label="选择副本"></select><span></span></label>
            <button aria-label="下一个副本">›</button>
          </div>
          <div class="play-modes"><button class="title__start">单人挑战　↵</button><button class="online-open">联机组队　·　L</button></div>
          <div class="title__controls">
            <span><b>W/S</b>前进 / 后退</span>
            <span><b>A/D · Q/E</b>左右平移</span>
            <span><b>左键 / TAB</b>选择目标</span>
            <span><b>右键拖动</b>旋转视角</span>
            <span><b>1 / 2</b>攻击 / 职业技</span>
            <span><b>3 / 4</b>闪避 / 极限技</span>
            <span><b>SHIFT+1</b>药水</span>
            <span><b>ESC / P</b>战斗菜单</span>
          </div>
          <div class="title__foot">← → 切换副本　·　F8 快速挑战双星前线</div>
        </div>
      </div>

      <div class="screen" data-screen="death">
        <div class="screen__inner"></div>
      </div>

      <div class="screen" data-screen="clear">
        <div class="screen__inner"></div>
      </div>

      <div class="screen" data-screen="upgrade">
        <div class="screen__inner">
          <div class="upgrade__label">TRIAL CLEARED · 精选强化</div>
          <div class="upgrade__title">选择你的祝福</div>
          <div class="cards"></div>
          <button class="home-action">返回主界面 · H</button>
        </div>
      </div>

      <div class="screen" data-screen="pause">
        <div class="screen__inner">
          <div class="pause__en">PAUSED</div>
          <div class="pause__sub">战斗暂停</div>
          <button class="resume-action">继续战斗　 ESC / P</button>
          <button class="restart-action">重新挑战本层　 R</button>
          <button class="sound-action">声音开 · M</button>
          <button class="home-action">返回主界面　 H</button>
          <small>返回主界面会结束本次试炼</small>
        </div>
      </div>
    `;
    document.body.appendChild(this.screens);

    this.flashEl = el(this.hud, '.hud__flash');
    this.bossFill = el(this.hud, '.boss .bar__fill');
    this.targetStatus = el(this.hud, '.target-status');
    this.bossPhaseDots = Array.from(this.hud.querySelectorAll('.boss__phases i'));
    this.castWrap = el(this.hud, '.cast');
    this.castName = el(this.hud, '.cast__name');
    this.castEn = el(this.castName, '.cast__en');
    this.castCn = el(this.castName, '.cast__cn');
    this.castFill = el(this.hud, '.cast .bar__fill');
    this.hpFill = el(this.hud, '.player__hp .bar__fill');
    this.hpText = el(this.hud, '.hp-text');
    this.limitWrap = el(this.hud, '.limit');
    this.limitFill = el(this.hud, '.limit__fill');
    this.pots = el(this.hud, '.pots');
    this.dashSkill = el(this.hud, '[data-skill="dash"]');
    this.dashCd = el(this.dashSkill, '.skill__cd');
    this.dashCharge = el(this.dashSkill, '.skill__charge');
    this.pulseSkill = el(this.hud, '[data-skill="pulse"]');
    this.pulseCd = el(this.pulseSkill, '.skill__cd');
    this.limitSkill = el(this.hud, '[data-skill="limit"]');
    this.limitCd = el(this.limitSkill, '.skill__cd');
    this.trialTitle = el(this.hud, '.trial b');
    this.trialMod = el(this.hud, '.trial .mod');
    this.bannerEl = el(this.hud, '.banner');
    this.bannerEn = el(this.hud, '.banner__en');
    this.bannerCn = el(this.hud, '.banner__cn');
    this.hintEl = el(this.hud, '.hint');
    this.markerEl = el(this.hud, '.marker');
    this.markerCn = el(this.hud, '.marker__cn');
    this.markerFill = this.markerEl;

    this.titleScreen = el(this.screens, '[data-screen="title"]');
    this.deathScreen = el(this.screens, '[data-screen="death"]');
    this.clearScreen = el(this.screens, '[data-screen="clear"]');
    this.upgradeScreen = el(this.screens, '[data-screen="upgrade"]');
    this.pauseScreen = el(this.screens, '[data-screen="pause"]');
    this.upgradeCards = el(this.upgradeScreen, '.cards');
    this.node('.battle-menu').addEventListener('click', callbacks.onPause);
    this.node('.mute-state').addEventListener('click', () => this.setSound(callbacks.onMute()));
    el(this.pauseScreen, '.resume-action').addEventListener('click', callbacks.onPause);
    el(this.pauseScreen, '.restart-action').addEventListener('click', callbacks.onRestart);
    el(this.pauseScreen, '.sound-action').addEventListener('click', () => this.setSound(callbacks.onMute()));
    this.screens.addEventListener('click', event => {
      if ((event.target as HTMLElement).closest('.home-action')) callbacks.onHome();
    });
    this.titleScreen.querySelectorAll<HTMLButtonElement>('[data-job]').forEach(button => {
      button.addEventListener('click', () => callbacks.onJob(button.dataset.job as Job));
    });
    this.hud.querySelectorAll<HTMLButtonElement>('.skill[data-skill]').forEach((button) => {
      button.addEventListener('click', () => {
        if (this.hud.classList.contains('is-live')) this.callbacks.onAction(button.dataset.skill as CombatAction);
      });
    });

    el(this.titleScreen, '.title__start').addEventListener('click', callbacks.onStart);
    const library = el<HTMLSelectElement>(this.titleScreen,'.job-tools select');
    library.onchange = () => { callbacks.onJob(library.value as Job); library.blur(); };
  }

  setRaidLibrary(builtins: Raid[], saved: Raid[], selected: Raid | null = null) {
    const picker = el(this.titleScreen, '.raid-picker');
    const menu = el<HTMLSelectElement>(picker, 'select');
    const detail = el(picker, 'span');
    const raids = [null, ...builtins, ...saved];
    menu.replaceChildren(new Option('单人试炼', '0'));
    for (const group of [builtins, saved]) {
      if (!group.length) continue;
      const section = document.createElement('optgroup');
      section.label = group === saved ? '我的副本' : '内置副本';
      for (const raid of group) section.append(new Option(raid.name));
      menu.append(section);
    }
    const choose = (index: number) => {
      menu.selectedIndex = (index + raids.length) % raids.length;
      const raid = this.selectedRaid = raids[menu.selectedIndex];
      const size = 1 + (raid?.allies?.length ?? 0);
      detail.textContent = raid ? `${saved.includes(raid) ? '自制' : '内置'}　·　${size} 人　·　${raid.phases.length} 阶段　·　${raid.bossName}${raid.echo ? ' / ' + raid.echo.name : ''}` : '单人　·　随机机制　·　逐层挑战';
      menu.title = menu.selectedOptions[0].text;
      detail.setAttribute('title', detail.textContent);
    };
    menu.onchange = () => { choose(menu.selectedIndex); menu.blur(); };
    picker.querySelectorAll('button').forEach((button, index) => {
      button.onclick = () => { this.cycleRaid(index ? 1 : -1); button.blur(); };
    });
    this.cycleRaid = direction => choose(menu.selectedIndex + direction);
    choose(Math.max(0, raids.indexOf(selected)));
  }

  cycleRaid: (direction: number) => void = () => {};

  setJob(job: Job) {
    const library = el<HTMLSelectElement>(this.titleScreen,'.job-tools select');
    library.replaceChildren(...jobIds().map(id=>new Option(`${id.startsWith('custom-')?'自制':'职业'} · ${jobs[id].name}`,id)));
    library.value = job;
    this.titleScreen.querySelectorAll<HTMLButtonElement>('[data-job]').forEach(button => {
      button.setAttribute('aria-pressed', String(job === button.dataset.job));
      const profile = jobs[button.dataset.job as Job];
      el(button,'b').textContent = profile.name;
      el(button,'span').textContent = `${skillEffects[profile.actions.basic.effect]} · ${skillEffects[profile.actions.pulse.effect]}`;
    });
    this.text('.job-name', `${jobs[job].name}　/　生命`);
    for (const action of jobActions) {
      const skill = jobs[job].actions[action];
      const selector = `[data-skill="${action}"]`;
      this.text(`${selector} .skill__glyph`, skill.glyph);
      this.node(selector).title = `${skill.name} · ${skillEffects[skill.effect]} · ${targeted(skill)||skill.effect==='burst' ? skill.range+' m' : '全场'} · ${skill.cast ? `${skill.cast}s ${skill.mobile ? '可移动' : '静止读条'}` : '瞬发'} · ${skill.cost} MP · 冷却 ${skill.cooldown}s`;
    }
  }

  setSound(muted: boolean) {
    const text = muted ? '声音关 · M' : '声音开 · M';
    this.text('.mute-state', text);
    el(this.pauseScreen, '.sound-action').textContent = text;
  }

  /** Title screen is the only thing visible before the run. */
  showTitle(): void {
    if (this.upgradeKeyHandler) window.removeEventListener('keydown', this.upgradeKeyHandler);
    this.upgradeKeyHandler = null;
    if (this.hintTimer !== null) window.clearTimeout(this.hintTimer);
    this.hintTimer = null;
    this.hintEl.classList.remove('on');
    this.bannerEl.classList.remove('on');
    this.hud.classList.remove('is-live');
    this.screen('title', true);
    this.screen('death', false);
    this.screen('clear', false);
    this.screen('upgrade', false);
    this.screen('pause', false);
  }

  setEncounter(name = '守望者', phases = 2, custom = false) {
    const header = el<HTMLElement>(this.hud, '.boss__name');
    header.firstChild!.textContent = custom ? 'BOSS ' : 'THE WARDEN ';
    el(header, 'span').textContent = name;
    el(header, '.boss__phases').innerHTML = '<i></i>'.repeat(phases);
    this.bossPhaseDots = Array.from(header.querySelectorAll('i'));
  }

  hideTitle(): void {
    this.screen('title', false);
  }

  setTrial(tier: number, modifier: string | null): void {
    this.trialTitle.textContent = `TRIAL ${roman(tier)} · 试炼 ${roman(tier)}`;
    this.trialMod.textContent = modifier ?? '';
    this.trialMod.style.display = modifier ? 'block' : 'none';
  }

  setHudLive(live: boolean): void {
    this.hud.classList.toggle('is-live', live);
  }

  update(s: HudSnapshot): void {
    const distance = s.distance ?? 0;
    const actions = jobs[s.job ?? 'blade'].actions;
    if (s.enemyName) this.text('.boss__name span',s.enemyName);
    if (s.party) {
      const panel = this.node('.party-panel');
      while (panel.childElementCount>s.party.length) panel.lastElementChild!.remove();
      s.party.forEach((row,index)=>{
        const line = panel.children[index] as HTMLElement ?? panel.appendChild(document.createElement('div'));
        if (line.textContent!==row.label) line.textContent=row.label;
        line.classList.toggle('hostile',!!row.enemy);
        line.style.setProperty('--fill',`${100*row.ratio}%`);
      });
    }
    const far = targeted(actions.basic) && distance > actions.basic.range;
    const seconds = Math.floor(s.fightTime ?? 0);
    this.text('.trial time', `${String(Math.floor(seconds / 60)).padStart(2,'0')}:${String(seconds % 60).padStart(2,'0')}`);
    this.text('.boss-pct', `${Math.ceil(s.bossHp * 100 / Math.max(1, s.bossMax))}%`);
    this.text('.boss-detail', `P${s.bossPhase}　${Math.ceil(s.bossHp)} / ${s.bossMax}`);
    this.text('.target-status', s.invulnerable ? '转阶段 · 无敌' : s.targetSelected ? `${far ? '超出射程' : '已选中'} · ${distance.toFixed(1)} m` : '未选中 · 左键 / TAB / 1');
    this.targetStatus.classList.toggle('out', s.targetSelected && far);
    this.targetStatus.classList.toggle('is-selected', s.targetSelected);
    this.bossFill.style.transform = `scaleX(${Math.max(0, s.bossHp / Math.max(1, s.bossMax))})`;
    this.bossPhaseDots.forEach((dot, i) => {
      dot.classList.toggle('on', i < s.bossPhase);
    });

    this.text('.wave-time', s.nextImpact != null ? `下一波命中　${s.nextImpact.toFixed(1)}s` : '');
    if (s.cast) {
      this.castWrap.classList.add('on');
      this.text('.cast-time', `${s.cast.remaining.toFixed(1)}s`);
      this.castWrap.classList.toggle('urgent', s.cast.remaining <= 0.5);
      if (this.castEn.textContent !== s.cast.name) this.castEn.textContent = s.cast.name;
      const cnText = ` · ${s.cast.cn}`;
      if (this.castCn.textContent !== cnText) this.castCn.textContent = cnText;
      this.castFill.style.transform = `scaleX(${Math.max(0, Math.min(1, s.cast.progress))})`;
    } else {
      this.castWrap.classList.remove('on');
    }

    if (s.concurrent) {
      const group = this.node('.concurrent');
      while (group.childElementCount > s.concurrent.length) group.lastElementChild!.remove();
      s.concurrent.forEach((cast,index)=>{
        const line = group.children[index] as HTMLElement ?? group.appendChild(document.createElement('div'));
        line.textContent = `${cast.name} · ${cast.cn}　${(cast.duration-cast.elapsed).toFixed(1)}s`;
        line.style.setProperty('--progress',`${cast.elapsed/cast.duration*100}%`);
      });
    }
    this.node('.self-cast').classList.toggle('on', !!s.playerCast);
    if (s.playerCast) {
      this.text('.self-cast strong', s.playerCast.name);
      this.text('.self-cast span', s.playerCast.mobile ? '可移动' : '静止施法');
      this.text('.self-cast b', `${s.playerCast.remaining.toFixed(1)}s`);
      this.node('.self-cast .bar__fill').style.transform = `scaleX(${s.playerCast.progress})`;
    }

    const hpRatio = Math.max(0, s.hp / Math.max(1, s.maxHp));
    this.hpFill.style.transform = `scaleX(${hpRatio})`;
    this.hud.classList.toggle('is-low', hpRatio < 0.3 && s.hp > 0);
    const hpLabel = `${Math.ceil(s.hp)} / ${Math.round(s.maxHp)}`;
    if (this.hpText.textContent !== hpLabel) this.hpText.textContent = hpLabel;
    this.hpFill.style.background =
      hpRatio < 0.3
        ? 'linear-gradient(90deg, #ff5a63, #ffb0a4)'
        : 'linear-gradient(90deg, #d8d3c9, #ffffff)';

    const limitPct = Math.max(0, Math.min(100, s.limit));
    const maximum = jobs[s.job ?? 'blade'].mana;
    const mana = s.mana ?? maximum;
    this.text('.mp-row span',`MP ${Math.floor(mana)} / ${maximum}`);
    this.node('.mp-row .bar__fill').style.transform = `scaleX(${mana/Math.max(1,maximum)})`;
    this.text('.limit-value', `极限 ${Math.floor(limitPct)}%`);
    this.limitFill.style.transform = `scaleX(${limitPct / 100})`;
    this.limitWrap.classList.toggle('is-full', limitPct >= 100);

    if (this.shownPots !== s.potions || this.shownPotMax !== s.potionMax) {
      this.shownPots = s.potions;
      this.shownPotMax = s.potionMax;
      this.pots.innerHTML = '';
      for (let i = 0; i < s.potionMax; i++) {
        const pip = document.createElement('i');
        pip.className = `pot${i < s.potions ? ' on' : ''}`;
        this.pots.appendChild(pip);
      }
    }

    const dashRatio =
      s.dashReady >= s.dashMax ? 0 : Math.max(0, Math.min(1, s.dashRechargeRatio));
    this.dashCd.style.height = `${Math.round(dashRatio * 100)}%`;
    this.dashCharge.textContent = String(s.dashReady);
    this.dashSkill.classList.toggle('is-ready', s.dashReady > 0);

    const pulseRatio = s.skillCdMax > 0 ? Math.max(0, Math.min(1, s.skillCd / s.skillCdMax)) : 0;
    this.pulseCd.style.height = `${Math.round(pulseRatio * 100)}%`;
    this.pulseSkill.classList.toggle('is-ready', s.skillCd <= 0.001 && mana>=actions.pulse.cost);

    this.limitCd.style.height = `${Math.round((1 - limitPct / 100) * 100)}%`;
    this.limitSkill.classList.toggle('is-ready', limitPct >= 100 && !s.limitCd && mana>=actions.limit.cost);
    this.text('[data-skill="limit"] .skill__glyph', s.limitCd>0 ? s.limitCd.toFixed(1) : actions.limit.glyph);

    this.text('.mute-state', s.muted ? '声音关 · M' : '声音开 · M');
    for (const action of jobActions) {
      const skill = actions[action];
      this.node(`[data-skill="${action}"]`).classList.toggle('out',mana<skill.cost || (targeted(skill) && distance>skill.range));
    }
    this.node('[data-skill="basic"] .skill__cd').style.height = `${Math.min(100, (s.attackCd ?? 0) / (s.attackCdMax || 1) * 100)}%`;
    this.text('[data-skill="pulse"] .skill__glyph', s.skillCd > 0 ? s.skillCd.toFixed(1) : actions.pulse.glyph);
    this.text('[data-skill="dash"] .skill__glyph', !s.dashReady && s.dashSeconds > 0 ? s.dashSeconds.toFixed(1) : '步');
    this.text('[data-skill="potion"] .skill__charge', String(s.potions));
    this.node('[data-skill="potion"]').classList.toggle('is-ready', s.potions > 0 && s.hp < s.maxHp && s.potionCd <= 0);

    if (s.marker) {
      this.markerEl.classList.add('on');
      this.markerEl.style.left = `${s.markerX}px`;
      this.markerEl.style.top = `${s.markerY}px`;
      this.markerEl.classList.toggle('marker--sever', s.marker.kind === 'sever');
      this.markerEl.classList.toggle('marker--bind', s.marker.kind === 'bind');
      this.markerCn.textContent = s.marker.kind === 'sever' ? '斥离 · 远离' : '牵引 · 靠近';
      const glyph = el<HTMLElement>(this.markerEl, '.marker__glyph');
      glyph.textContent = s.marker.kind === 'sever' ? '散' : '聚';
      this.markerFill.style.setProperty('--p', String(1 - s.marker.progress));
    } else {
      this.markerEl.classList.remove('on');
    }

    if (this.hintTimer !== null) return;
    if (s.hint) {
      if (this.hintEl.textContent !== s.hint) this.hintEl.textContent = s.hint;
      this.hintEl.classList.add('on');
    } else {
      this.hintEl.classList.remove('on');
    }
  }

  banner(en: string, cn: string, duration = 2): void {
    this.bannerEn.textContent = en;
    this.bannerCn.textContent = cn;
    this.bannerEl.classList.add('on');
    if (this.bannerTimer !== null) window.clearTimeout(this.bannerTimer);
    this.bannerTimer = window.setTimeout(() => {
      this.bannerEl.classList.remove('on');
      this.bannerTimer = null;
    }, duration * 1000);
  }

  hint(text: string, seconds: number): void {
    this.hintEl.textContent = text;
    this.hintEl.classList.add('on');
    if (this.hintTimer !== null) window.clearTimeout(this.hintTimer);
    this.hintTimer = window.setTimeout(() => {
      this.hintEl.classList.remove('on');
      this.hintTimer = null;
    }, seconds * 1000);
  }

  flash(kind: 'hit' | 'big'): void {
    this.flashEl.classList.remove('is-hit', 'is-big');
    void this.flashEl.offsetWidth;
    this.flashEl.classList.add(kind === 'big' ? 'is-big' : 'is-hit');
  }

  showDeath(stats: DeathStats): void {
    const inner = el<HTMLDivElement>(this.deathScreen, '.screen__inner');
    inner.innerHTML = `
      <div class="result__label">TRIAL ${roman(stats.tier)} · 试炼失败</div>
      <div class="result__en">TRIAL FAILED</div>
      <div class="result__sub">调整走位，再次挑战</div>
      <div class="result__stats">
        <div class="stat"><span>SURVIVED · 存活</span><b>${stats.time.toFixed(1)}s</b></div>
        <div class="stat"><span>BOSS · 剩余</span><b>${Math.ceil(stats.bossPct)}%</b></div>
      </div>
      <button class="result__action">重新挑战 · R</button>
      <button class="home-action">返回主界面 · H</button>
    `;
    const action = el<HTMLDivElement>(inner, '.result__action');
    action.addEventListener('click', () => this.callbacks.onRetry());
    this.screen('death', true);
  }

  hideDeath(): void {
    this.screen('death', false);
  }

  showClear(stats: ClearStats, custom = false): void {
    const inner = el<HTMLDivElement>(this.clearScreen, '.screen__inner');
    inner.innerHTML = `
      <div class="result__label">TRIAL ${roman(stats.tier)} · 试炼完成</div>
      <div class="result__en">TRIAL CLEARED</div>
      <div class="result__sub">${custom ? '副本试打完成' : '守望者的核心归于沉寂'}</div>
      <div class="result__stats">
        <div class="stat"><span>CLEAR TIME · 用时</span><b>${stats.time.toFixed(1)}s</b></div>
        <div class="stat"><span>VITALITY · 剩余生命</span><b>${Math.ceil(stats.hp)}</b></div>
        ${custom ? '' : `<div class="stat"><span>NEXT · 下一试炼</span><b>${roman(stats.tier + 1)}</b></div>`}
      </div>
      <button class="result__action">${custom ? '再次试打' : '抽取强化'}　↵</button>
      <button class="home-action">返回主界面 · H</button>
    `;
    el<HTMLDivElement>(inner, '.result__action').addEventListener('click', () =>
      this.callbacks.onContinue(),
    );
    this.screen('clear', true);
  }

  hideClear(): void {
    this.screen('clear', false);
  }

  showUpgrades(upgrades: Upgrade[], onPick: (index: number) => void): void {
    this.upgradeCards.innerHTML = upgrades
      .map(
        (u, i) => `
        <button class="card" data-index="${i}">
          <div class="card__top">
            <div class="card__glyph">${u.glyph}</div>
            <div class="card__rarity card__rarity--${u.rarity}">${u.rarity.toUpperCase()}</div>
          </div>
          <div class="card__name">${u.name}</div>
          <div class="card__cn">${u.cn}</div>
          <div class="card__desc">${u.desc}</div>
          <div class="card__key">${i + 1}</div>
        </button>`,
      )
      .join('');

    if (this.upgradeKeyHandler) {
      window.removeEventListener('keydown', this.upgradeKeyHandler);
      this.upgradeKeyHandler = null;
    }

    let done = false;
    const finish = (index: number): void => {
      if (done) return;
      done = true;
      if (this.upgradeKeyHandler) {
        window.removeEventListener('keydown', this.upgradeKeyHandler);
        this.upgradeKeyHandler = null;
      }
      this.screen('upgrade', false);
      onPick(index);
    };

    this.upgradeCards.querySelectorAll<HTMLButtonElement>('.card').forEach((card, i) => {
      card.addEventListener('click', () => finish(i));
    });
    this.upgradeKeyHandler = (e: KeyboardEvent): void => {
      if (e.repeat || e.shiftKey || e.ctrlKey || e.altKey || e.metaKey) return;
      const n = Number.parseInt(e.key, 10);
      if (Number.isFinite(n) && n >= 1 && n <= upgrades.length) finish(n - 1);
    };
    window.addEventListener('keydown', this.upgradeKeyHandler);
    this.screen('upgrade', true);
  }

  showPause(on: boolean): void {
    this.screen('pause', on);
  }

  clearResultScreens(): void {
    this.hideDeath();
    this.hideClear();
    this.screen('upgrade', false);
    this.showPause(false);
  }

  private screen(name: string, on: boolean): void {
    const target =
      name === 'title'
        ? this.titleScreen
        : name === 'death'
          ? this.deathScreen
          : name === 'clear'
            ? this.clearScreen
            : name === 'upgrade'
              ? this.upgradeScreen
              : this.pauseScreen;
    target.classList.toggle('on', on);
  }

  dispose(): void {
    if (this.bannerTimer !== null) window.clearTimeout(this.bannerTimer);
    if (this.hintTimer !== null) window.clearTimeout(this.hintTimer);
    if (this.upgradeKeyHandler) window.removeEventListener('keydown', this.upgradeKeyHandler);
    this.hud.remove();
    this.screens.remove();
  }
}
