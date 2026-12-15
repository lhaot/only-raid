import type { Game } from './game';
import { actions, attributes, jobHealth, jobs, originals, saveJob, skillEffects, slots, statKeys, styles, targeted, type Ability, type Job, type OffensiveAction } from './jobs';
import './jobEditor.css';

export function mountJobEditor(game:Game) {
  const launcher = document.querySelector<HTMLButtonElement>('.job-tools button')!;
  const dialog = document.createElement('dialog');
  dialog.className = 'job-editor';
  dialog.setAttribute('aria-label','职业编辑器');
  document.body.append(dialog);
  dialog.innerHTML = `<form novalidate>
    <header><strong>✧　职业编辑器</strong><small>JOB DESIGN</small><button type="button" data-copy>＋ 另存为新职业</button></header>
    <div class="job-body">
      <section><h3>01　职业属性</h3><div class="job-fields stats"></div></section>
      <section><h3>02　技能配置</h3><nav></nav><div class="job-fields ability"></div>
        <div class="estimate"><b></b><p></p><span></span></div>
        <p class="rules">攻击力 100 对应技能原始威力。副本生命按基准生命 × 职业生命 ÷ 120 计算。极限技需满极限值。</p>
      </section>
    </div>
    <footer><button type="button" data-reset>恢复模板</button><output role="status"></output><button type="button" data-cancel>取消</button><button type="submit">保存并使用</button></footer>
  </form>`;
  const form = dialog.querySelector('form')!;
  const left = form.querySelector<HTMLElement>('.stats')!;
  const right = form.querySelector<HTMLElement>('.ability')!;
  const tabs = form.querySelector('nav')!;
  const copy = form.querySelector<HTMLButtonElement>('[data-copy]')!;
  const output = form.querySelector('output')!;
  let id:Job = 'blade';
  let draft = structuredClone(jobs[id]);
  let active:OffensiveAction = 'basic';

  function preview() {
    const skill = draft.actions[active];
    const guard = skill.effect==='guard' || skill.effect==='taunt';
    const base = Math.round(skill.power*draft.attack/100);
    const healing = skill.effect==='heal' || skill.effect==='revive';
    const effect = guard ? `减伤 ${skill.power}% · ${skill.duration} 秒` : `${healing?'基础治疗':'基础伤害'} ${base}`;
    const cast = skill.cast/(active==='basic'?draft.haste/100:1);
    const hp = jobHealth(draft,game.ui.selectedRaid?.playerHp);
    form.querySelector('.estimate b')!.textContent = `${skill.glyph}　${skill.name}　·　${effect}`;
    form.querySelector('.estimate p')!.textContent = `${cast ? Number(cast.toFixed(2))+' 秒读条' : '瞬发'}　/　${skill.cost} MP　/　${skill.mobile?'可移动':'需静止'}`;
    form.querySelector('.estimate span')!.textContent = `所选副本 ${hp} HP　·　常驻减伤 ${(100*draft.defense/(100+draft.defense)).toFixed(1)}%`;
    output.textContent = '';
  }

  function field<Source extends object>(parent:HTMLElement, label:string, source:Source, key:keyof Source, options?:Record<string,string>, maxLength=16) {
    const wrap = document.createElement('label');
    wrap.textContent = label;
    const value = source[key];
    const control = document.createElement(options?'select':'input');
    control.name = String(key);
    if (control instanceof HTMLSelectElement) {
      for (const [code,text] of Object.entries(options!)) control.append(new Option(text,code));
    } else if (typeof value==='number') {
      control.type = 'number'; control.step = 'any';
      if (source===draft && Object.hasOwn(attributes,key)) {
        const [,min,max] = attributes[key as keyof typeof attributes];
        control.min = String(min); control.max = String(max); control.title = `${min} – ${max}`;
      }
    } else control.maxLength = maxLength;
    control.value = String(value);
    control.oninput = () => {
      source[key] = (typeof value==='number' ? (control as HTMLInputElement).valueAsNumber : typeof value==='boolean' ? control.value==='true' : control.value) as Source[keyof Source];
      if (key==='effect') {
        const ability = draft.actions[active];
        if (ability.effect==='guard'||ability.effect==='taunt') ability.power = 50;
        if (!ability.range) ability.range = ability.effect==='strike'?2.5:ability.effect==='burst'?6:25;
        renderSkill();
      }
      preview();
    };
    wrap.append(control); parent.append(wrap);
    return control;
  }

  function renderSkill() {
    tabs.replaceChildren();
    for (const action of actions) {
      const button = document.createElement('button');
      button.type = 'button'; button.textContent = slots[action];
      button.setAttribute('aria-pressed',String(action===active));
      button.onclick = () => { active = action; renderSkill(); };
      tabs.append(button);
    }
    right.replaceChildren();
    const skill:Ability = draft.actions[active];
    const guard = skill.effect==='guard' || skill.effect==='taunt';
    field(right,'技能名称',skill,'name');
    field(right,'图标文字',skill,'glyph',undefined,2);
    field(right,'效果类型',skill,'effect',skillEffects);
    field(right,guard?'减伤 % · 上限 95':'技能威力',skill,'power');
    field(right,'魔法消耗',skill,'cost');
    field(right,'冷却 · 秒',skill,'cooldown');
    field(right,'读条 · 秒',skill,'cast');
    field(right,'移动施法',skill,'mobile',{true:'允许',false:'禁止'});
    if (targeted(skill) || skill.effect==='burst') field(right,'作用距离 · 米',skill,'range');
    if (guard) field(right,'持续 · 秒',skill,'duration');
    preview();
  }

  function render() {
    left.replaceChildren();
    const name = field(left,'职业名称',draft,'name',undefined,12) as HTMLInputElement;
    field(left,'角色外观',draft,'style',styles);
    for (const key of statKeys) field(left,attributes[key][0],draft,key);
    renderSkill();
    copy.disabled = !jobs[id];
    if (!jobs[id]) { name.focus(); name.select(); }
  }
  function open() {
    if (game.editing || game.state!=='title' || document.querySelector('dialog[open]')) return;
    game.input.clear(); game.editing = true;
    id = game.player.job; draft = structuredClone(jobs[id]); active = 'basic';
    render(); dialog.showModal();
    form.querySelector('.job-body')!.scrollTop = 0;
  }
  copy.onclick = () => {
    id = `custom-${Date.now()}`;
    draft.name = `${draft.name.slice(0,8)}·新职`;
    render(); output.textContent = '新职业 · 不覆盖原职业';
  };
  form.querySelector<HTMLButtonElement>('[data-reset]')!.onclick = () => {
    const originalName = draft.name;
    draft = structuredClone(originals[id.startsWith('custom-') ? draft.style : id as keyof typeof styles]);
    if (id.startsWith('custom-')) draft.name = originalName;
    render(); output.textContent = '已重置草稿，保存后生效';
  };
  form.querySelector<HTMLButtonElement>('[data-cancel]')!.onclick = () => dialog.close();
  form.onsubmit = event => {
    event.preventDefault();
    try {
      draft.name = draft.name.trim();
      saveJob(id,draft);
      game.selectJob(id);
      dialog.close();
    } catch (error) { output.textContent = error instanceof Error ? error.message : String(error); }
  };
  dialog.onkeydown = event => event.stopPropagation();
  dialog.onclose = () => { game.editing = false; game.input.clear(); };
  launcher.onclick = open;
  function shortcut(event:KeyboardEvent) {
    if (event.code==='KeyJ' && !event.repeat && !event.metaKey && !event.ctrlKey && !game.editing && game.state==='title') {
      event.preventDefault(); event.stopImmediatePropagation(); open();
    }
  }
  window.addEventListener('keydown',shortcut,true);
  return () => { window.removeEventListener('keydown',shortcut,true); dialog.remove(); launcher.onclick = null; };
}
