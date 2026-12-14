import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

// Bundle the actual TypeScript controller so these tests run without a browser.
const { outputFiles } = await build({
  stdin: {
    contents: `export { Input } from './src/game/input.ts';
      export { Player } from './src/game/player.ts';
      export { Game } from './src/game/game.ts';
      export { baseStats } from './src/game/types.ts';
      export * as THREE from 'three';`,
    resolveDir: process.cwd(),
  },
  bundle: true, platform: 'node', format: 'esm', write: false,
});
const { Input, Player, Game, baseStats, THREE } = await import(
  'data:text/javascript;base64,' + Buffer.from(outputFiles[0].text).toString('base64')
);

class FakeWindow extends EventTarget {}
class FakeDocument extends EventTarget {
  pointerLockElement = null;
  exitPointerLock() {
    this.pointerLockElement = null;
    this.dispatchEvent(new Event('pointerlockchange'));
  }
}
class FakeCanvas extends EventTarget {
  constructor(ownerDocument) {
    super();
    this.ownerDocument = ownerDocument;
    this.style = { cursor: '' };
  }
  focus() {}
  getBoundingClientRect() { return { left: 0, top: 0, width: 800, height: 600 }; }
}
function event(type, props) {
  const e = new Event(type, { cancelable: true });
  for (const [key, value] of Object.entries(props)) Object.defineProperty(e, key, { value });
  return e;
}
function fixture() {
  const win = new FakeWindow();
  globalThis.window = win;
  const doc = new FakeDocument();
  const canvas = new FakeCanvas(doc);
  const input = new Input(canvas);
  const key = (kind, code, more = {}) => win.dispatchEvent(event(kind, { code, key: code, repeat: false, ...more }));
  const pointer = (target, kind, x, y, buttons, button = 0, more = {}) =>
    target.dispatchEvent(event(kind, { clientX: x, clientY: y, buttons, button, ...more }));
  return { win, doc, canvas, input, key, pointer };
}
function playerFixture() {
  globalThis.document = { createElement: () => ({ getContext: () => null }) };
  const player = new Player(new THREE.Scene());
  const boss = { position: new THREE.Vector3(0, 0, 0), radius: 2.15, alive: true, invulnerable: false };
  const fx = { trail() {}, burst() {}, shockwave() {}, number() {} };
  const audio = { playSfx() {} };
  const hints = [];
  const api = { player, boss, fx, audio, ui: { hint: (text) => hints.push(text) }, stats: baseStats(),
    targetSelected: false, arenaRadius: 14.4, damage: 0,
    damageBoss(amount) { this.damage += amount; }, addShake() {}, healPlayer() {}, slowmo() {}, toast() {} };
  return { player, api, hints };
}

test('number and exact modifier chords do not trigger each other', () => {
  const f = fixture();
  f.key('keydown', 'ShiftLeft'); f.key('keydown', 'Digit1', { shiftKey: true });
  let s = f.input.sample();
  assert.equal(s.potion, true); assert.equal(s.basic, false);
  f.key('keyup', 'Digit1'); f.key('keyup', 'ShiftLeft');
  f.key('keydown', 'Digit1'); s = f.input.sample();
  assert.equal(s.basic, true); assert.equal(s.potion, false);
  f.input.dispose();
});

test('click selects only on release, dragging or both-button running does not select', () => {
  const f = fixture();
  f.pointer(f.canvas, 'pointerdown', 400, 250, 1);
  assert.equal(f.input.sample().selectAt, null);
  f.pointer(f.win, 'pointerup', 400, 250, 0);
  assert.deepEqual(f.input.sample().selectAt, { x: 400, y: 250 });
  f.pointer(f.canvas, 'pointerdown', 400, 250, 1);
  f.pointer(f.win, 'pointermove', 430, 250, 1);
  let s = f.input.sample(); assert.equal(s.cameraDx, 30);
  f.pointer(f.win, 'pointerup', 430, 250, 0);
  assert.equal(f.input.sample().selectAt, null);
  f.pointer(f.canvas, 'pointerdown', 400, 250, 1);
  f.pointer(f.win, 'pointermove', 400, 250, 3, 2);
  s = f.input.sample(); assert.equal(s.moveZ, -1); assert.equal(s.cameraDrag, true);
  f.pointer(f.win, 'pointerup', 400, 250, 2);
  assert.equal(f.input.sample().selectAt, null);
  f.pointer(f.win, 'pointerup', 400, 250, 0, 2);
  f.input.dispose();
});

test('right drag locks and hides the pointer, uses relative motion, then restores it', () => {
  const f = fixture();
  f.canvas.style.cursor = 'crosshair';
  f.canvas.requestPointerLock = () => {
    f.doc.pointerLockElement = f.canvas;
    f.doc.dispatchEvent(new Event('pointerlockchange'));
    return Promise.resolve();
  };
  f.pointer(f.canvas, 'pointerdown', 400, 250, 2, 2);
  assert.equal(f.doc.pointerLockElement, f.canvas);
  assert.equal(f.canvas.style.cursor, 'none');
  f.pointer(f.win, 'pointermove', 400, 250, 2, 0, { movementX: 28, movementY: -12 });
  const snapshot = f.input.sample();
  assert.equal(snapshot.cameraDx, 28); assert.equal(snapshot.cameraDy, -12);
  assert.equal(snapshot.cameraDrag, true);
  f.pointer(f.win, 'pointerup', 400, 250, 0, 2);
  assert.equal(f.doc.pointerLockElement, null);
  assert.equal(f.canvas.style.cursor, 'crosshair');
  assert.equal(f.input.sample().cameraDrag, false);
  f.input.dispose();
});

test('pressing right after left locks the pointer and preserves both-button movement', () => {
  const f = fixture();
  f.canvas.requestPointerLock = () => {
    f.doc.pointerLockElement = f.canvas;
    f.doc.dispatchEvent(new Event('pointerlockchange'));
    return Promise.resolve();
  };
  f.pointer(f.canvas, 'pointerdown', 400, 250, 1);
  f.pointer(f.win, 'pointermove', 400, 250, 3, 2);
  f.pointer(f.win, 'mousedown', 400, 250, 3, 2);
  assert.equal(f.doc.pointerLockElement, f.canvas);
  f.pointer(f.win, 'pointermove', 400, 250, 3, 0, { movementX: 15, movementY: 3 });
  const snapshot = f.input.sample();
  assert.equal(snapshot.moveZ, -1); assert.equal(snapshot.cameraDx, 15);
  f.pointer(f.win, 'pointermove', 400, 250, 1, 2);
  assert.equal(f.doc.pointerLockElement, null);
  assert.equal(f.canvas.style.cursor, '');
  f.pointer(f.win, 'pointerup', 400, 250, 0);
  assert.equal(f.input.sample().selectAt, null);
  f.input.dispose();
});

test('unexpected pointer unlock clears drag until the right button is released', () => {
  const f = fixture();
  f.canvas.requestPointerLock = () => {
    f.doc.pointerLockElement = f.canvas;
    f.doc.dispatchEvent(new Event('pointerlockchange'));
    return Promise.resolve();
  };
  f.pointer(f.canvas, 'pointerdown', 400, 250, 2, 2);
  f.doc.exitPointerLock();
  assert.equal(f.canvas.style.cursor, '');
  f.pointer(f.canvas, 'pointermove', 410, 250, 2);
  assert.equal(f.input.sample().cameraDrag, false);
  f.pointer(f.win, 'pointerup', 410, 250, 0, 2);
  f.pointer(f.canvas, 'pointerdown', 410, 250, 2, 2);
  assert.equal(f.doc.pointerLockElement, f.canvas);
  f.input.clear();
  assert.equal(f.doc.pointerLockElement, null);
  assert.equal(f.canvas.style.cursor, '');
  f.input.dispose();
});

test('a rejected or late pointer lock never leaves the cursor trapped', async () => {
  const f = fixture();
  f.canvas.requestPointerLock = () => Promise.reject(new Error('blocked'));
  f.pointer(f.canvas, 'pointerdown', 400, 250, 2, 2);
  await Promise.resolve();
  f.pointer(f.win, 'pointermove', 425, 245, 2);
  let snapshot = f.input.sample();
  assert.equal(snapshot.cameraDx, 25); assert.equal(snapshot.cameraDy, -5);
  f.pointer(f.win, 'pointerup', 425, 245, 0, 2);
  assert.equal(f.canvas.style.cursor, '');

  let finishRequest;
  f.canvas.requestPointerLock = () => new Promise((resolve) => { finishRequest = resolve; });
  f.pointer(f.canvas, 'pointerdown', 400, 250, 2, 2);
  f.pointer(f.win, 'pointerup', 400, 250, 0, 2);
  f.doc.pointerLockElement = f.canvas;
  f.doc.dispatchEvent(new Event('pointerlockchange'));
  finishRequest();
  await Promise.resolve();
  assert.equal(f.doc.pointerLockElement, null);
  assert.equal(f.canvas.style.cursor, '');
  snapshot = f.input.sample(); assert.equal(snapshot.cameraDrag, false);
  f.input.dispose();
});

test('selection ray, tab, escape, camera orbit and zoom use actual combat input', () => {
  const f = fixture();
  const camera = new THREE.PerspectiveCamera(46, 800 / 600, 0.1, 160);
  camera.position.set(0, 15, 20); camera.lookAt(0, 2.7, 0); camera.updateMatrixWorld();
  const g = { camera, renderer: { domElement: f.canvas }, boss: { alive: true, position: new THREE.Vector3() },
    cameraYaw: 0, cameraPitch: 0.9, cameraDistance: 20, raycaster: new THREE.Raycaster(), ndc: new THREE.Vector2(),
    targetSphere: new THREE.Sphere(), targetSelected: false };
  f.pointer(f.canvas, 'pointerdown', 400, 300, 1); f.pointer(f.win, 'pointerup', 400, 300, 0);
  Game.prototype.updateCombatInput.call(g, f.input.sample());
  assert.equal(g.targetSelected, true);
  f.pointer(f.canvas, 'pointerdown', 30, 30, 1); f.pointer(f.win, 'pointerup', 30, 30, 0);
  Game.prototype.updateCombatInput.call(g, f.input.sample()); assert.equal(g.targetSelected, false);
  f.key('keydown', 'Tab'); Game.prototype.updateCombatInput.call(g, f.input.sample()); assert.equal(g.targetSelected, true);
  f.key('keydown', 'Escape'); Game.prototype.updateCombatInput.call(g, f.input.sample()); assert.equal(g.targetSelected, false);
  f.pointer(f.canvas, 'pointerdown', 400, 300, 2, 2);
  f.pointer(f.win, 'pointermove', 500, 330, 2, 2);
  f.canvas.dispatchEvent(event('wheel', { deltaY: -1 }));
  const s = f.input.sample(); Game.prototype.updateCombatInput.call(g, s);
  assert.ok(g.cameraYaw < -0.5); assert.ok(g.cameraPitch > 0.9); assert.ok(g.cameraDistance < 20);
  assert.equal(s.cameraFacing, g.cameraYaw + Math.PI);
  f.input.dispose();
});

test('melee requires selected in-range target and faces it only when used', () => {
  const f = fixture(); const { player, api, hints } = playerFixture();
  player.position.set(0, 0, 3.5); player.facing = 0;
  let s = f.input.sample(); s.basic = true;
  player.update(api, s, 0.016, true);
  assert.equal(api.damage, 0); assert.ok(hints.length);
  api.targetSelected = true; player.facing = 0;
  s = f.input.sample(); s.basic = true;
  player.update(api, s, 0.016, true);
  assert.ok(api.damage > 0); assert.ok(Math.abs(Math.abs(player.facing) - Math.PI) < 0.001);
  player.position.set(0, 0, 9); player.attackCd = 0; const damage = api.damage;
  s = f.input.sample(); s.basic = true; player.update(api, s, 0.016, true);
  assert.equal(api.damage, damage); assert.match(hints.at(-1), /范围/);
  f.input.dispose();
});

test('movement and dash follow character or right-drag camera direction', () => {
  const f = fixture(); const { player, api } = playerFixture();
  player.position.set(0, 0, 8); player.facing = Math.PI / 2;
  f.key('keydown', 'KeyW'); let s = f.input.sample(); player.update(api, s, 0.05, true);
  assert.ok(player.position.x > 0); // Facing east, W goes east.
  f.pointer(f.canvas, 'pointerdown', 300, 300, 2, 2);
  s = f.input.sample(); s.cameraFacing = Math.PI; s.dash = true;
  const beforeZ = player.position.z; player.update(api, s, 0.05, true);
  assert.ok(player.position.z < beforeZ); assert.equal(player.dashReady, 1);
  f.input.dispose();
});

test('A and D strafe without turning, including while right-dragging the camera', () => {
  for (const [key, direction] of [['KeyA', -1], ['KeyD', 1]]) {
    for (const cameraDrag of [false, true]) {
      const f = fixture(); const { player, api } = playerFixture();
      player.position.set(0, 0, 8); player.facing = Math.PI;
      if (cameraDrag) f.pointer(f.canvas, 'pointerdown', 300, 300, 2, 2);
      f.key('keydown', key);
      const snapshot = f.input.sample();
      snapshot.cameraFacing = Math.PI * 1.5;
      player.update(api, snapshot, 0.05, true);
      if (cameraDrag) {
        assert.ok((player.position.z - 8) * direction < 0);
        assert.ok(Math.abs(player.position.x) < 1e-10);
        assert.equal(player.facing, Math.PI * 1.5);
      } else {
        assert.ok(player.position.x * direction > 0);
        assert.ok(Math.abs(player.position.z - 8) < 1e-10);
        assert.equal(player.facing, Math.PI);
      }
      f.input.dispose();
    }
  }
});

test('Q and E remain strafe aliases and diagonal movement is normalized', () => {
  const f = fixture();
  f.key('keydown', 'KeyQ');
  assert.equal(f.input.sample().moveX, -1);
  f.key('keyup', 'KeyQ'); f.key('keydown', 'KeyE');
  assert.equal(f.input.sample().moveX, 1);
  f.key('keyup', 'KeyE'); f.key('keydown', 'KeyA'); f.key('keydown', 'KeyW');
  const snapshot = f.input.sample();
  assert.ok(Math.abs(snapshot.moveX + Math.SQRT1_2) < 1e-10);
  assert.ok(Math.abs(snapshot.moveZ + Math.SQRT1_2) < 1e-10);
  f.input.dispose();
});

test('basic attack selects the living boss and attacks in the same frame', () => {
  for (const action of ['keyboard', 'hotbar']) {
    const f = fixture(); const { player, api } = playerFixture();
    Object.assign(api, { cameraYaw: 0, cameraPitch: 0.9, cameraDistance: 20 });
    player.position.set(0, 0, 3.5); player.facing = 0;
    if (action === 'keyboard') f.key('keydown', 'Digit1');
    else f.input.queueAction('basic');
    const snapshot = f.input.sample();
    Game.prototype.updateCombatInput.call(api, snapshot);
    player.update(api, snapshot, 0.016, true);
    assert.equal(api.targetSelected, true);
    assert.ok(api.damage > 0);
    assert.ok(Math.abs(Math.abs(player.facing) - Math.PI) < 0.001);
    f.input.dispose();
  }
});

test('basic attack keeps an out-of-range or existing target but never selects a dead boss', () => {
  for (const scenario of ['out of range', 'already selected', 'dead boss']) {
    const f = fixture(); const { player, api, hints } = playerFixture();
    Object.assign(api, { cameraYaw: 0, cameraPitch: 0.9, cameraDistance: 20 });
    player.position.set(0, 0, scenario === 'out of range' ? 9 : 3.5);
    api.targetSelected = scenario === 'already selected';
    api.boss.alive = scenario !== 'dead boss';
    f.key('keydown', 'Digit1');
    const snapshot = f.input.sample();
    Game.prototype.updateCombatInput.call(api, snapshot);
    player.update(api, snapshot, 0.016, true);
    assert.equal(api.targetSelected, scenario !== 'dead boss');
    if (scenario === 'already selected') assert.ok(api.damage > 0);
    else assert.equal(api.damage, 0);
    if (scenario === 'out of range') assert.match(hints.at(-1), /范围/);
    f.input.dispose();
  }
});
