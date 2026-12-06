import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDrawings, validPosition, clippedLine } from '../src/drawings.js';

test('long and short drawings require correctly placed stop and target', () => {
  const points = prices => prices.map(price => ({ price }));
  assert.equal(validPosition('long', points([10, 9, 12])), true);
  assert.equal(validPosition('long', points([10, 10, 12])), false);
  assert.equal(validPosition('short', points([10, 11, 8])), true);
  assert.equal(validPosition('short', points([10, 9, 8])), false);
});

function harness(initial = [], replay = null) {
  class Target {
    constructor() { this.listeners = {}; this.style = {}; }
    addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
    dispatchEvent(event) { for (const fn of this.listeners[event.type] || []) fn(event); }
    fire(type, x = 0, y = 0, modifiers = {}) {
      const event = { type, clientX: x, clientY: y, button: 0, pointerId: 1,
        preventDefault() { this.prevented = true; }, stopPropagation() {}, ...modifiers };
      this.dispatchEvent(event); return event;
    }
    setPointerCapture(id) { this.capture = id; }
    hasPointerCapture(id) { return this.capture === id; }
    releasePointerCapture() { this.capture = null; }
  }
  const saved = new Map([['pivot-drawings-v1:feed:pair', JSON.stringify(initial)]]);
  globalThis.localStorage = { getItem: key => saved.get(key), setItem: (key, value) => saved.set(key, value) };
  globalThis.window = { devicePixelRatio: 1 };
  globalThis.document = new Target();
  const surface = new Target(), canvas = new Target(), tool = new Target(), undo = new Target(), remove = new Target(), magnet = new Target(), opacity = new Target(), opacityControl = {}, opacityValue = {}, status = {};
  magnet.setAttribute = (name, value) => { magnet[name] = value; };
  const labels = [];
  let clears = 0;
  const ctx = { setTransform() {}, clearRect() { clears++; }, beginPath() {}, moveTo() {}, lineTo() {}, stroke() {}, fill() {}, arc() {},
    fillRect() {}, strokeRect() {}, setLineDash() {}, measureText(text) { return { width: text.length * 6 }; }, fillText(text) { labels.push(text); } };
  canvas.parentElement = surface; canvas.classList = { toggle() {} };
  canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: 400, height: 300 });
  canvas.getContext = () => ctx;
  tool.value = 'cursor';
  const bars = Array.from({ length: 20 }, (_, i) => ({ time: i * 60, open: 10, high: 12, low: 8, close: 11 }));
  const chart = { timeScale: () => ({ coordinateToLogical: x => x / 10, logicalToCoordinate: x => x * 10 }) };
  const series = { coordinateToPrice: y => (200 - y) / 10, priceToCoordinate: price => 200 - price * 10 };
  const api = createDrawings({ chart, series, canvas, tool, undo, remove, magnet, opacity, opacityControl, opacityValue, status, getData: () => bars,
    getInterval: () => '1min', getReplayTime: () => replay });
  api.setContext('feed', 'pair');
  return { api, surface, canvas, tool, remove, magnet, opacity, opacityControl, opacityValue, status, labels, clears: () => clears, saved: () => JSON.parse(saved.get('pivot-drawings-v1:feed:pair')),
    replay: value => { replay = value; } };
}

const long = () => ({ type: 'long', points: [{ time: 120, price: 10 }, { time: 360, price: 9 }, { time: 360, price: 12 }] });

test('rays and extended lines clip to the chart in either direction', () => {
  assert.deepEqual(clippedLine({ x: 20, y: 50 }, { x: 40, y: 50 }, 100, 100, true), [{ x: 20, y: 50 }, { x: 100, y: 50 }]);
  assert.deepEqual(clippedLine({ x: 40, y: 50 }, { x: 20, y: 50 }, 100, 100, true), [{ x: 40, y: 50 }, { x: 0, y: 50 }]);
  assert.deepEqual(clippedLine({ x: 20, y: 50 }, { x: 40, y: 50 }, 100, 100), [{ x: 0, y: 50 }, { x: 100, y: 50 }]);
  assert.deepEqual(clippedLine({ x: 20, y: 20 }, { x: 20, y: 40 }, 100, 100, true), [{ x: 20, y: 20 }, { x: 20, y: 100 }]);
  assert.equal(clippedLine({ x: -20, y: 20 }, { x: -40, y: 20 }, 100, 100, true), null);
  assert.equal(clippedLine({ x: 20, y: 20 }, { x: 20, y: 20 }, 100, 100), null);
});

test('rays can be created, selected on their extended portion, adjusted and persisted', () => {
  for (const type of ['ray', 'extended', 'horizontalRay']) {
    const h = harness();
    h.tool.value = type; h.tool.dispatchEvent(new Event('change'));
    h.canvas.fire('pointerdown', 20, 100);
    if (type !== 'horizontalRay') h.canvas.fire('pointerdown', 50, 100);
    assert.equal(h.saved()[0].type, type);
    h.surface.fire('pointerdown', 100, 100);
    h.surface.fire('pointerup', 110, 90);
    assert.equal(h.saved()[0].points[0].price, 11);
    assert.equal(h.saved()[0].points[0].time, 180);
    const reloaded = harness(h.saved());
    assert.equal(reloaded.surface.fire('pointerdown', 100, 90).prevented, true);
  }
});

test('temporary modifier snaps without changing the persistent magnet', () => {
  const h = harness();
  h.tool.value = 'trend'; h.tool.dispatchEvent(new Event('change'));
  h.canvas.fire('pointerdown', 20, 105, { ctrlKey: true });
  h.canvas.fire('pointerdown', 50, 105);
  assert.equal(h.saved()[0].points[0].price, 10);
  assert.equal(h.saved()[0].points[1].price, 9.5);
  assert.equal(h.magnet['aria-pressed'], 'false');
});

test('selected positions and other drawings can be deleted without removing others', () => {
  const trend = { type: 'trend', points: [{ time: 120, price: 15 }, { time: 360, price: 14 }] };
  const h = harness([long(), trend]);
  assert.equal(h.remove.disabled, true);
  h.surface.fire('pointerdown', 40, 55);
  assert.equal(h.remove.disabled, false);
  h.remove.fire('click');
  assert.deepEqual(h.saved().map(d => d.type), ['long']);
  h.surface.fire('pointerdown', 30, 95); h.surface.fire('pointerup', 30, 95);
  let prevented = false;
  document.dispatchEvent({ type: 'keydown', key: 'Delete', preventDefault() { prevented = true; } });
  assert.equal(prevented, true);
  assert.deepEqual(h.saved(), []);
  assert.equal(h.remove.disabled, true);
});

test('magnet snaps creation and anchor adjustments near OHLC only when enabled', () => {
  const h = harness();
  h.magnet.fire('click');
  assert.equal(h.magnet['aria-pressed'], 'true');
  h.tool.value = 'trend'; h.tool.dispatchEvent(new Event('change'));
  h.canvas.fire('pointerdown', 20, 96);
  h.canvas.fire('pointerdown', 50, 84);
  assert.deepEqual(h.saved()[0].points.map(p => p.price), [10, 12]);
  h.surface.fire('pointerdown', 20, 100); h.surface.fire('pointerup', 30, 94);
  assert.equal(h.saved()[0].points[0].price, 11);
  h.magnet.fire('click');
  h.surface.fire('pointerdown', 30, 90); h.surface.fire('pointerup', 40, 94);
  assert.equal(h.saved()[0].points[0].price, 10.6);
});

test('position opacity changes selected position and becomes the default for its type', () => {
  const h = harness([long()]);
  assert.equal(h.opacityControl.hidden, true);
  h.surface.fire('pointerdown', 30, 95); h.surface.fire('pointerup', 30, 95);
  assert.equal(h.opacityControl.hidden, false);
  h.opacity.value = '35'; h.opacity.fire('input');
  assert.equal(h.opacityValue.textContent, '35%');
  assert.equal(h.saved()[0].opacity, 35);
  h.tool.value = 'long'; h.tool.dispatchEvent(new Event('change'));
  h.canvas.fire('pointerdown', 30, 100); h.canvas.fire('pointerdown', 70, 100);
  assert.equal(h.saved()[1].opacity, 35);
  h.tool.value = 'short'; h.tool.dispatchEvent(new Event('change'));
  h.canvas.fire('pointerdown', 30, 100); h.canvas.fire('pointerdown', 70, 100);
  assert.equal(h.saved()[2].opacity, 80);
});

test('delete key leaves text inputs and replay-hidden drawings untouched', () => {
  const h = harness([long()]);
  h.surface.fire('pointerdown', 30, 95); h.surface.fire('pointerup', 30, 95);
  let prevented = false;
  document.dispatchEvent({ type: 'keydown', key: 'Backspace', target: { closest: () => ({}) }, preventDefault() { prevented = true; } });
  assert.equal(prevented, false);
  assert.equal(h.saved().length, 1);
  h.replay(60); h.api.draw();
  assert.equal(h.remove.disabled, true);
  document.dispatchEvent({ type: 'keydown', key: 'Delete', preventDefault() { prevented = true; } });
  assert.equal(prevented, false);
  assert.equal(h.saved().length, 1);
});

test('trend, rectangle and Fibonacci drawings can be moved and their anchors adjusted', () => {
  for (const type of ['trend', 'rectangle', 'fib']) {
    const h = harness([{ type, points: [{ time: 120, price: 10 }, { time: 360, price: 12 }] }]);
    h.surface.fire('pointerdown', 40, 90); h.surface.fire('pointerup', 40, 90);
    h.surface.fire('pointerdown', 20, 100); h.surface.fire('pointerup', 30, 110);
    assert.deepEqual(h.saved()[0].points[0], { time: 180, price: 9 }, type);
    h.surface.fire('pointerdown', 40, 95); h.surface.fire('pointerup', 50, 85);
    assert.deepEqual(h.saved()[0].points, [{ time: 240, price: 10 }, { time: 420, price: 13 }], type);
  }
});

test('horizontal and vertical line moves affect only their meaningful axis and Esc cancels', () => {
  const horizontal = harness([{ type: 'horizontal', points: [{ time: 120, price: 10 }] }]);
  horizontal.surface.fire('pointerdown', 40, 100); horizontal.surface.fire('pointerup', 60, 90);
  assert.deepEqual(horizontal.saved()[0].points[0], { time: 120, price: 11 });
  const vertical = harness([{ type: 'vertical', points: [{ time: 120, price: 10 }] }]);
  vertical.surface.fire('pointerdown', 20, 50); vertical.surface.fire('pointerup', 40, 70);
  assert.deepEqual(vertical.saved()[0].points[0], { time: 240, price: 10 });
  vertical.surface.fire('pointerdown', 40, 50); vertical.surface.fire('pointermove', 60, 50);
  document.dispatchEvent({ type: 'keydown', key: 'Escape' });
  vertical.surface.fire('pointerup', 60, 50);
  assert.equal(vertical.saved()[0].points[0].time, 240);
});

test('positions can be selected and adjusted without accepting invalid levels', () => {
  const h = harness([long()]);
  assert.equal(h.surface.fire('pointerdown', 30, 95).prevented, true);
  h.surface.fire('pointerup', 30, 95);
  h.surface.fire('pointerdown', 20, 110);
  h.surface.fire('pointermove', 20, 90);
  h.surface.fire('pointerup', 20, 90);
  assert.equal(h.saved()[0].points[1].price, 9);
  h.surface.fire('pointerdown', 20, 110);
  h.surface.fire('pointermove', 20, 120);
  h.surface.fire('pointerup', 20, 120);
  assert.equal(h.saved()[0].points[1].price, 8);
  h.surface.fire('pointerdown', 20, 80);
  h.surface.fire('pointerup', 20, 70);
  assert.equal(h.saved()[0].points[2].price, 13);
  h.surface.fire('pointerdown', 20, 100);
  h.surface.fire('pointerup', 20, 95);
  assert.equal(h.saved()[0].points[0].price, 10.5);
  assert.ok(h.labels.some(label => label.includes('Risk/reward ratio')));
  assert.ok(h.labels.some(label => label.includes('Target')));
});

test('width, movement, cancellation and persistence retain legacy position format', () => {
  const h = harness([long()]);
  h.surface.fire('pointerdown', 30, 95); h.surface.fire('pointerup', 30, 95);
  h.surface.fire('pointerdown', 60, 100); h.surface.fire('pointerup', 80, 100);
  assert.equal(h.saved()[0].points[1].time, 480);
  h.surface.fire('pointerdown', 30, 95); h.surface.fire('pointerup', 40, 85);
  assert.deepEqual(h.saved()[0].points, [{ time: 180, price: 11 }, { time: 540, price: 10 }, { time: 420, price: 13 }]);
  h.surface.fire('pointerdown', 50, 90); h.surface.fire('pointermove', 50, 80);
  document.dispatchEvent({ type: 'keydown', key: 'Escape' });
  h.surface.fire('pointerup', 50, 80);
  assert.equal(h.saved()[0].points[0].price, 11);
  const reloaded = harness(h.saved());
  assert.equal(reloaded.surface.fire('pointerdown', 25, 85).prevented, true);
});

test('replay hides future positions and cursor clicks outside drawings pass through', () => {
  const h = harness([long(), { ...long(), replayCreatedAt: 180 }], 120);
  h.labels.length = 0; h.api.draw();
  assert.equal(h.labels.length, 0);
  assert.notEqual(h.surface.fire('pointerdown', 30, 95).prevented, true);
  h.replay(180); h.api.draw();
  assert.equal(h.surface.fire('pointerdown', 30, 95).prevented, true);
  h.surface.fire('pointermove', 40, 85);
  h.replay(120); h.surface.fire('pointerup', 40, 85);
  assert.equal(h.saved()[1].points[0].price, 10);
});

test('creation validates long and short and leaves other drawing tools functional', () => {
  const h = harness();
  function click(x, y) { h.canvas.fire('pointerdown', x, y); }
  h.tool.value = 'short'; h.tool.dispatchEvent(new Event('change'));
  click(20, 100); click(20, 100);
  assert.equal(h.saved().length, 0);
  click(60, 90);
  assert.equal(h.saved()[0].type, 'short');
  assert.deepEqual(h.saved()[0].points.map(p => p.price), [10, 14, 6]);
  h.surface.fire('pointerdown', 20, 60); h.surface.fire('pointerup', 20, 80);
  assert.equal(h.saved()[0].points[1].price, 12);
  h.surface.fire('pointerdown', 60, 100); h.surface.fire('pointerup', 10, 100);
  assert.equal(h.saved()[0].points[1].time, 360);
  h.tool.value = 'trend'; h.tool.dispatchEvent(new Event('change'));
  click(20, 100); click(50, 90);
  assert.equal(h.saved()[1].type, 'trend');
});

test('drawing preview coalesces pointer moves into one animation frame', () => {
  const previous = globalThis.requestAnimationFrame, frames = [];
  globalThis.requestAnimationFrame = callback => { frames.push(callback); };
  try {
    const h = harness();
    h.tool.value = 'long'; h.tool.dispatchEvent(new Event('change'));
    h.canvas.fire('pointerdown', 20, 100);
    const before = h.clears();
    h.canvas.fire('pointermove', 40, 100);
    h.canvas.fire('pointermove', 50, 100);
    assert.equal(frames.length, 1);
    assert.equal(h.clears(), before);
    frames[0]();
    assert.equal(h.clears(), before + 1);
  } finally {
    if (previous === undefined) delete globalThis.requestAnimationFrame;
    else globalThis.requestAnimationFrame = previous;
  }
});
