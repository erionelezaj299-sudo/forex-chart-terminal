import { test } from 'node:test';
import assert from 'node:assert/strict';
import { aggregateSessionCandles, candleCountdown, candleEnd, currentCandleCountdown, nextTradingViewClose, tradingViewCandleOpen, updateSessionCandle } from '../src/candle-clock.js';

test('price-scale countdown tracks the actual displayed candle, including stale data', () => {
  assert.equal(currentCandleCountdown(1000, '5min', 'biquote', 1038), '00:04:22');
  assert.equal(currentCandleCountdown(1000, '5min', 'biquote', 1300), 'Closed');
  assert.equal(currentCandleCountdown(NaN, '5min', 'biquote', 1300), 'Unavailable');
});

test('candle countdown matches TradingView forex session closes', () => {
  const now = Date.parse('2026-12-01T20:34:15Z') / 1000;
  assert.equal(nextTradingViewClose(now, '4h'), Date.parse('2026-12-01T22:00:00Z') / 1000);
  assert.equal(candleCountdown('4h', now), '01:25:45');
  assert.equal(nextTradingViewClose(Date.parse('2024-07-15T19:00:00Z') / 1000, '4h'), Date.parse('2024-07-15T21:00:00Z') / 1000);
  assert.equal(nextTradingViewClose(Date.parse('2026-12-01T20:34:15Z') / 1000, '1day'), Date.parse('2026-12-01T22:00:00Z') / 1000);
  assert.equal(candleCountdown('5min', 1038), '00:02:42');
  assert.equal(candleCountdown('4h', Date.parse('2026-12-04T22:30:00Z') / 1000), 'Market closed');
});

test('4h and daily bars use the 17:00 New York session, including daylight saving', () => {
  const hourly = [
    { time: Date.parse('2026-12-01T18:00:00Z') / 1000, open: 1.08591, high: 1.08668, low: 1.0859, close: 1.08632, volume: 10 },
    { time: Date.parse('2026-12-01T19:00:00Z') / 1000, open: 1.08632, high: 1.08643, low: 1.08576, close: 1.08605, volume: 20 },
    { time: Date.parse('2026-12-01T20:00:00Z') / 1000, open: 1.08604, high: 1.08658, low: 1.086, close: 1.08653, volume: 4 },
  ];
  const [bar] = aggregateSessionCandles(hourly, '4h');
  assert.equal(bar.time, Date.parse('2026-12-01T18:00:00Z') / 1000);
  assert.equal(bar.open, 1.08591);
  assert.equal(bar.high, 1.08668);
  assert.equal(bar.low, 1.08576);
  assert.equal(bar.close, 1.08653);
  assert.equal(bar.volume, 34);
  assert.equal(tradingViewCandleOpen(Date.parse('2026-12-06T22:30:00Z') / 1000, '4h'), Date.parse('2026-12-06T22:00:00Z') / 1000);
  assert.equal(tradingViewCandleOpen(Date.parse('2026-12-01T20:34:15Z') / 1000, '1day'), Date.parse('2026-11-30T22:00:00Z') / 1000);
  const candles = [{ time: bar.time, open: bar.open, high: bar.high, low: bar.low, close: bar.close }];
  assert.equal(updateSessionCandle(candles, { time: bar.time + 60, price: 1.087 }, '4h').close, 1.087);
  assert.equal(updateSessionCandle(candles, { time: Date.parse('2026-12-04T23:00:00Z') / 1000, price: 1.08 }, '4h'), null);
});

test('OANDA daily close respects New York daylight-saving changes', () => {
  for (const [start, end] of [['2024-03-09T22:00:00Z', '2024-03-10T21:00:00Z'], ['2024-11-02T21:00:00Z', '2024-11-03T22:00:00Z']]) {
    assert.equal(candleEnd(Date.parse(start) / 1000, '1day', 'oanda'), Date.parse(end) / 1000);
  }
});

test('complete archive sessions follow New York hours through daylight saving and omit missing hours', () => {
  for (const [start, expected] of [['2024-03-10T21:00:00Z', '2024-03-10T21:00:00Z'], ['2024-11-03T22:00:00Z', '2024-11-03T22:00:00Z']]) {
    const time = Date.parse(start) / 1000;
    const hourly = Array.from({ length: 24 }, (_, i) => ({ time: time + i * 3600, open: 1 + i, high: 2 + i, low: 0.5 + i, close: 1.5 + i }));
    const fourHour = aggregateSessionCandles(hourly, '4h', { requireComplete: true });
    const daily = aggregateSessionCandles(hourly, '1day', { requireComplete: true });
    assert.equal(fourHour.length, 6);
    assert.equal(daily.length, 1);
    assert.equal(daily[0].time, Date.parse(expected) / 1000);
    assert.equal(daily[0].close, hourly[23].close);
    assert.equal(candleEnd(daily[0].time, '1day', 'archive'), time + 86400);
    assert.equal(aggregateSessionCandles(hourly.filter((_, i) => i !== 5), '4h', { requireComplete: true }).length, 5);
    assert.equal(aggregateSessionCandles(hourly.slice(0, 23), '1day', { requireComplete: true }).length, 0);
  }
});
