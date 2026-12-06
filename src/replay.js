import { candleEnd } from './candle-clock.js?v=20261201g';

export function replayPickIndex(logical, visibleLength) {
  if (!Number.isFinite(logical) || !Number.isInteger(visibleLength) || visibleLength < 1) return null;
  const index = Math.round(logical);
  return index >= 0 && index < visibleLength ? index : null;
}

export function replayViewport(range, previousLength, nextLength) {
  if (!range) return null;
  const shift = nextLength - previousLength;
  return { from: range.from + shift, to: range.to + shift };
}

export function replayIndexAt(candles, time) {
  if (!candles.length || !Number.isFinite(time)) throw new RangeError('Invalid replay date.');
  let low = 0, high = candles.length;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (candles[mid].time <= time) low = mid + 1;
    else high = mid;
  }
  return Math.max(0, low - 1);
}

export function replayIndexClosedAt(candles, time, interval, provider) {
  if (!candles.length || !Number.isFinite(time)) throw new RangeError('Invalid replay date.');
  let low = 0, high = candles.length;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    const end = candleEnd(candles[mid].time, interval, provider);
    if (end === null) throw new Error('Unable to determine replay candle close.');
    if (end <= time) low = mid + 1;
    else high = mid;
  }
  return low - 1;
}

export function replayableCandles(candles, interval, provider, now = Date.now() / 1000) {
  return candles.filter(candle => {
    const end = candleEnd(candle.time, interval, provider);
    return end !== null && end <= now;
  }).map(candle => ({ ...candle }));
}

export function replaySnapshot(candles, index, higher, minute, interval, provider) {
  if (!Number.isInteger(index) || index < 0 || index >= candles.length) throw new RangeError('Invalid replay position.');
  const visible = candles.slice(0, index + 1);
  const cutoff = candleEnd(visible[visible.length - 1].time, interval, provider);
  if (cutoff === null) throw new Error('Unable to determine replay candle close.');
  const closed = (bars, timeframe) => bars?.length ? bars.slice(0, replayIndexClosedAt(bars, cutoff, timeframe, provider) + 1) : bars ?? null;
  return { visible, cutoff, higher: higher.map((bars, i) => closed(bars, i === 0 ? '4h' : '1day')), minute: closed(minute, '1min') };
}
