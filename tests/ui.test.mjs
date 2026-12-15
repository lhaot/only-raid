import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const { outputFiles } = await build({
  entryPoints: ['src/game/ui.ts'],
  bundle: true, platform: 'node', format: 'esm', write: false,
});
const { UI } = await import(
  'data:text/javascript;base64,' + Buffer.from(outputFiles[0].text).toString('base64')
);

class FakeElement extends EventTarget {
  innerHTML = '';
  textContent = '';
  style = { setProperty() {} };
  classes = new Set();
  classList = {
    add: (name) => this.classes.add(name),
    remove: (name) => this.classes.delete(name),
    toggle: (name, force) => {
      const enabled = force ?? !this.classes.has(name);
      if (enabled) this.classes.add(name);
      else this.classes.delete(name);
      return enabled;
    },
    contains: (name) => this.classes.has(name),
  };
  childrenBySelector = new Map();

  querySelector(selector) {
    if (selector === '.target-status' &&
        !Array.from(this.innerHTML.matchAll(/class="([^"]*)"/g))
          .some((match) => match[1].split(/\s+/).includes('target-status'))) return null;
    if (!this.childrenBySelector.has(selector)) this.childrenBySelector.set(selector, new FakeElement());
    return this.childrenBySelector.get(selector);
  }

  querySelectorAll() { return []; }
  appendChild() {}
}

test('HUD initializes and updates the target selection indicator', () => {
  const previousDocument = globalThis.document;
  const body = new FakeElement();
  const created = [];
  globalThis.document = {
    body,
    createElement: () => {
      const element = new FakeElement();
      created.push(element);
      return element;
    },
  };
  try {
    const ui = new UI({ onStart() {}, onFrontline() {}, onRetry() {}, onContinue() {}, onAction() {}, onRestart() {}, onPause() {} });
    const targetStatus = created[0].querySelector('.target-status');
    const snapshot = {
      hp: 100, maxHp: 100, limit: 0, potions: 0, potionMax: 0,
      dashReady: 2, dashMax: 2, dashRechargeRatio: 0, skillCd: 0, skillCdMax: 1,
      targetSelected: false, bossHp: 100, bossMax: 100, bossPhase: 1, cast: null,
      marker: null, muted: false, hint: null,
    };
    ui.update(snapshot);
    assert.match(targetStatus.textContent, /未选中/);
    assert.equal(targetStatus.classList.contains('is-selected'), false);
    ui.update({ ...snapshot, targetSelected: true });
    assert.match(targetStatus.textContent, /已选中/);
    assert.equal(targetStatus.classList.contains('is-selected'), true);
    ui.update({ ...snapshot, cast: {name:'REND', cn:'裂空', remaining:0.4, progress:0.6},
      playerCast:{name:'星辉箭', remaining:0.9, progress:0.33, mobile:false}, nextImpact:0.2 });
    assert.equal(created[0].querySelector('.cast-time').textContent, '0.4s');
    assert.equal(created[0].querySelector('.self-cast b').textContent, '0.9s');
    assert.equal(created[0].querySelector('.self-cast .bar__fill').style.transform, 'scaleX(0.33)');
    assert.match(created[0].querySelector('.wave-time').textContent, /0.2s/);
    ui.update(snapshot);
    assert.equal(created[0].querySelector('.self-cast').classList.contains('on'), false);
    assert.equal(created[0].querySelector('.cast').classList.contains('on'), false);
  } finally {
    globalThis.document = previousDocument;
  }
});
