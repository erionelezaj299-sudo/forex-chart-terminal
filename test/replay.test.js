import { test } from 'node:test';
import assert from 'node:assert/strict';
import { replayableCandles, replaySnapshot, replayViewport, replayIndexAt, replayIndexClosedAt, replayPickIndex } from '../src/replay.js';

const time = value => Date.parse(value) / 1000;
const bar = value => ({ time: time(value), open: 1, high: 2, low: 0.5, close: 1.5 });

test('replay bar picker accepts only visible candle indices', () => {
  assert.equal(replayPickIndex(5.2, 10), 5);
  assert.equal(replayPickIndex(9.49, 10), 9);
  assert.equal(replayPickIndex(9.5, 10), null);
  assert.equal(replayPickIndex(-0.6, 10), null);
  assert.equal(replayPickIndex(null, 10), null);
  assert.equal(replayPickIndex(0, 0), null);
});

test('replay keeps the viewport width and offset when the replay position changes', () => {
  const range = { from: 100.5, to: 150.5 };
  assert.deepEqual(replayViewport(range, 140, 80), { from: 40.5, to: 90.5 });
  assert.deepEqual(replayViewport(range, 140, 141), { from: 101.5, to: 151.5 });
  assert.equal(replayViewport(null, 10, 5), null);
});

test('jumping to a replay date picks the latest available bar without looking ahead', () => {
  const candles = [bar('2023-01-02T00:00:00Z'), bar('2023-01-03T00:00:00Z'), bar('2023-01-06T00:00:00Z')];
  assert.equal(replayIndexAt(candles, time('2023-01-01T00:00:00Z')), 0);
  assert.equal(replayIndexAt(candles, time('2023-01-05T00:00:00Z')), 1);
  assert.equal(replayIndexAt(candles, time('2023-01-06T00:00:00Z')), 2);
  assert.throws(() => replayIndexAt([], 1));
});

test('switching replay timeframes selects a candle closed by the previous replay cutoff', () => {
  const candles = [bar('2021-05-31T17:00:00Z'), bar('2021-05-31T21:00:00Z'), bar('2021-06-01T01:00:00Z')];
  assert.equal(replayIndexClosedAt(candles, time('2021-06-01T00:15:00Z'), '4h', 'archive'), 0);
  assert.equal(replayIndexClosedAt(candles, time('2021-06-01T01:00:00Z'), '4h', 'archive'), 1);
  assert.equal(replayIndexClosedAt(candles, time('2021-05-31T17:00:00Z'), '4h', 'archive'), -1);
});

test('replay excludes the still-forming candle and takes a snapshot', () => {
  const candles = [bar('2026-11-26T08:00:00Z'), bar('2026-11-26T12:00:00Z'), bar('2026-11-26T16:00:00Z')];
  const result = replayableCandles(candles, '4h', 'biquote', time('2026-11-26T18:00:00Z'));
  assert.equal(result.length, 2);
  candles[0].close = 99;
  assert.equal(result[0].close, 1.5);
});

test('replay limits chart, higher-timeframe and minute inputs to completed bars', () => {
  const candles = [bar('2026-11-26T08:00:00Z'), bar('2026-11-26T12:00:00Z'), bar('2026-11-26T16:00:00Z')];
  const higher = [candles, [bar('2026-11-25T00:00:00Z'), bar('2026-11-26T00:00:00Z')]];
  const minutes = [bar('2026-11-26T11:59:00Z'), bar('2026-11-26T12:00:00Z')];
  const result = replaySnapshot(candles, 0, higher, minutes, '4h', 'biquote');
  assert.equal(result.cutoff, time('2026-11-26T12:00:00Z'));
  assert.equal(result.visible.length, 1);
  assert.deepEqual(result.higher.map(bars => bars.length), [1, 1]);
  assert.deepEqual(result.minute.map(b => b.time), [minutes[0].time]);
  assert.throws(() => replaySnapshot(candles, 3, higher, minutes, '4h', 'biquote'), /position/);
});

test('large replay snapshots keep only closed higher-timeframe bars, including empty ranges', () => {
  const hourly = Array.from({ length: 10000 }, (_, i) => ({ time: i * 3600, open: 1, high: 2, low: 0.5, close: 1.5 }));
  const higher = Array.from({ length: 2500 }, (_, i) => ({ ...hourly[i * 4] }));
  const result = replaySnapshot(hourly, 100, [higher, null], null, '1h', 'archive');
  assert.equal(result.higher[0].length, 25);
  assert.equal(result.higher[1], null);
  assert.equal(replaySnapshot(hourly, 0, [higher, []], null, '1h', 'archive').higher[0].length, 0);
});

test('replay respects the OANDA daily DST boundary', () => {
  const daily = [bar('2024-03-08T22:00:00Z'), bar('2024-03-09T22:00:00Z')];
  const result = replaySnapshot(daily, 1, [null, daily], null, '1day', 'oanda');
  assert.equal(result.cutoff, time('2024-03-10T21:00:00Z'));
  assert.equal(result.higher[1].length, 2);
});
