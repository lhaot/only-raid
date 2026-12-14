import type { Upgrade } from './upgrades';
import type { CombatAction } from './input';
import { roman } from './util';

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
  bossMax: number;
  bossPhase: 1 | 2;
  cast: { name: string; cn: string; progress: number } | null;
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
  private readonly hud: HTMLDivElement;
  private readonly screens: HTMLDivElement;
  private readonly callbacks: UICallbacks;

  private readonly bossFill: HTMLDivElement;
  private readonly targetStatus: HTMLElement;
  private readonly bossPhaseDots: HTMLElement[];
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
  private readonly muteState: HTMLElement;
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
      <div class="trial"><b>TRIAL I</b><span class="mod"></span></div>
      <div class="mute-state">SOUND ON · M</div>

      <div class="boss">
        <div class="boss__name">
          THE WARDEN <span>守望者</span>
          <div class="boss__phases"><i class="on"></i><i></i></div>
        </div>
        <div class="bar"><div class="bar__fill"></div></div>
        <div class="target-status">未选中 · 左键 / TAB / 1</div>
        <div class="cast">
          <div class="cast__name"><span class="cast__en"></span><span class="cast__cn"></span></div>
          <div class="bar"><div class="bar__fill"></div></div>
        </div>
      </div>

      <div class="banner"><div class="banner__en"></div><div class="banner__cn"></div></div>

      <div class="marker"><span class="marker__glyph">散</span><div class="marker__cn"></div></div>

      <div class="player">
        <div class="player__row"><span>VITALITY · 生命</span><b class="hp-text">100 / 100</b></div>
        <div class="bar player__hp"><div class="bar__fill"></div></div>
        <div class="player__meta">
          <div class="pots"></div>
          <div class="limit"><div class="limit__fill"></div></div>
        </div>
      </div>

      <div class="skills" aria-label="技能快捷栏">
        <button class="skill is-ready" data-skill="basic" title="三段斩 · 1"><div class="skill__glyph">斩</div><div class="skill__key">1</div></button>
        <button class="skill" data-skill="pulse" title="以太爆发 · 2"><div class="skill__glyph">环</div><div class="skill__key">2</div><div class="skill__cd"></div></button>
        <button class="skill" data-skill="dash" title="无敌闪避 · 3 / 空格"><span class="skill__charge">2</span><div class="skill__glyph">步</div><div class="skill__key">3</div><div class="skill__cd"></div></button>
        <button class="skill is-big" data-skill="limit" title="极限技 · 4"><div class="skill__glyph">耀</div><div class="skill__key">4</div><div class="skill__cd"></div></button>
        <button class="skill" data-skill="potion" title="药水 · Shift+1"><div class="skill__glyph">药</div><div class="skill__key">SHIFT+1</div></button>
      </div>

      <div class="hint"></div>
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
          <p class="title__tag">一人 · 一剑 · 与守望者共舞</p>
          <div class="title__start" role="button" tabindex="0">点击或按任意键开始</div>
          <div class="title__controls">
            <span><b>W/S</b>前进 / 后退</span>
            <span><b>A/D · Q/E</b>左右平移</span>
            <span><b>左键 / TAB</b>选择目标</span>
            <span><b>右键拖动</b>旋转视角</span>
            <span><b>1 / 2</b>攻击 / 爆发</span>
            <span><b>3 / 4</b>闪避 / 极限技</span>
            <span><b>SHIFT+1</b>药水</span>
            <span><b>P / M</b>暂停 / 静音</span>
          </div>
          <div class="title__foot">SOLO TRIAL · 程序化动态配乐 · 每次进本机制随机</div>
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
        </div>
      </div>

      <div class="screen" data-screen="pause">
        <div class="screen__inner">
          <div class="pause__en">PAUSED</div>
          <div class="pause__sub">按 P / ESC 继续</div>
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
    this.muteState = el(this.hud, '.mute-state');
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
    this.hud.querySelectorAll<HTMLButtonElement>('.skill[data-skill]').forEach((button) => {
      button.addEventListener('click', () => {
        if (this.hud.classList.contains('is-live')) this.callbacks.onAction(button.dataset.skill as CombatAction);
      });
    });

    const start = el<HTMLDivElement>(this.titleScreen, '.title__start');
    start.addEventListener('click', () => this.callbacks.onStart());
    start.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') this.callbacks.onStart();
    });
    // Clicking anywhere on the title starts the run.
    this.titleScreen.addEventListener('click', (e) => {
      if (e.target !== start) this.callbacks.onStart();
    });
  }

  /** Title screen is the only thing visible before the run. */
  showTitle(): void {
    this.hud.classList.remove('is-live');
    this.screen('title', true);
    this.screen('death', false);
    this.screen('clear', false);
    this.screen('upgrade', false);
    this.screen('pause', false);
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
    this.targetStatus.textContent = s.targetSelected ? '已选中 · TARGET LOCKED' : '未选中 · 左键 / TAB / 1';
    this.targetStatus.classList.toggle('is-selected', s.targetSelected);
    this.bossFill.style.transform = `scaleX(${Math.max(0, s.bossHp / Math.max(1, s.bossMax))})`;
    this.bossPhaseDots.forEach((dot, i) => {
      dot.classList.toggle('on', i === 0 || s.bossPhase === 2);
    });

    if (s.cast) {
      this.castWrap.classList.add('on');
      if (this.castEn.textContent !== s.cast.name) this.castEn.textContent = s.cast.name;
      const cnText = ` · ${s.cast.cn}`;
      if (this.castCn.textContent !== cnText) this.castCn.textContent = cnText;
      this.castFill.style.transform = `scaleX(${Math.max(0, Math.min(1, s.cast.progress))})`;
    } else {
      this.castWrap.classList.remove('on');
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
    this.pulseSkill.classList.toggle('is-ready', s.skillCd <= 0.001);

    this.limitCd.style.height = `${Math.round((1 - limitPct / 100) * 100)}%`;
    this.limitSkill.classList.toggle('is-ready', limitPct >= 100);

    this.muteState.textContent = s.muted ? 'SOUND OFF · M' : 'SOUND ON · M';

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
      <div class="result__sub">你的意志消散在守望者的光里</div>
      <div class="result__stats">
        <div class="stat"><span>SURVIVED · 存活</span><b>${stats.time.toFixed(1)}s</b></div>
        <div class="stat"><span>WARDEN · 剩余</span><b>${Math.ceil(stats.bossPct)}%</b></div>
      </div>
      <div class="result__action" role="button" tabindex="0">按 R 或点击重试</div>
    `;
    const action = el<HTMLDivElement>(inner, '.result__action');
    action.addEventListener('click', () => this.callbacks.onRetry());
    this.deathScreen.onclick = (e) => {
      if (e.target !== action) this.callbacks.onRetry();
    };
    this.screen('death', true);
  }

  hideDeath(): void {
    this.screen('death', false);
  }

  showClear(stats: ClearStats): void {
    const inner = el<HTMLDivElement>(this.clearScreen, '.screen__inner');
    inner.innerHTML = `
      <div class="result__label">TRIAL ${roman(stats.tier)} · 试炼完成</div>
      <div class="result__en">TRIAL CLEARED</div>
      <div class="result__sub">守望者的核心归于沉寂</div>
      <div class="result__stats">
        <div class="stat"><span>CLEAR TIME · 用时</span><b>${stats.time.toFixed(1)}s</b></div>
        <div class="stat"><span>VITALITY · 剩余生命</span><b>${Math.ceil(stats.hp)}</b></div>
        <div class="stat"><span>NEXT · 下一试炼</span><b>${roman(stats.tier + 1)}</b></div>
      </div>
      <div class="result__action" role="button" tabindex="0">抽取强化</div>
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
