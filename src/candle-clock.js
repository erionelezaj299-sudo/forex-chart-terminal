const seconds = { '1min': 60, '5min': 300, '15min': 900, '30min': 1800, '1h': 3600, '4h': 14400, '1day': 86400 };
const weekdays = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
const nyFormat = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York', hourCycle: 'h23', weekday: 'short',
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
});

function nyFields(utcMs) {
  const parts = Object.fromEntries(nyFormat.formatToParts(new Date(utcMs)).filter(part => part.type !== 'literal').map(part => [part.type, part.value]));
  const hour = Number(parts.hour);
  return {
    year: Number(parts.year), month: Number(parts.month), day: Number(parts.day),
    hour: hour === 24 ? 0 : hour, minute: Number(parts.minute), second: Number(parts.second),
    weekday: weekdays[parts.weekday],
  };
}

function nyLocalToUtc(year, month, day, hour, minute = 0, second = 0) {
  const wall = Date.UTC(year, month - 1, day, hour, minute, second);
  const matches = [];
  for (const offsetHours of [-4, -5]) {
    const utcMs = wall - offsetHours * 3600000;
    const fields = nyFields(utcMs);
    if (fields.year === year && fields.month === month && fields.day === day && fields.hour === hour && fields.minute === minute && fields.second === second) {
      matches.push(utcMs / 1000);
    }
  }
  if (matches.length) return Math.min(...matches);
  const fields = nyFields(wall);
  const offset = Date.UTC(fields.year, fields.month - 1, fields.day, fields.hour, fields.minute, fields.second) - wall;
  return (wall - offset) / 1000;
}

export function forexMarketOpen(utcSeconds) {
  const fields = nyFields(utcSeconds * 1000);
  const minuteOfDay = fields.hour * 60 + fields.minute + fields.second / 60;
  if (fields.weekday === 6) return false;
  if (fields.weekday === 0 && minuteOfDay < 17 * 60) return false;
  if (fields.weekday === 5 && minuteOfDay >= 17 * 60) return false;
  return true;
}

function isSessionClose(utcSeconds, interval) {
  const fields = nyFields(utcSeconds * 1000);
  if (fields.minute !== 0 || fields.second !== 0) return false;
  if (interval === '1day') return fields.hour === 17 && fields.weekday >= 1 && fields.weekday <= 5;
  if (interval !== '4h' || ![1, 5, 9, 13, 17, 21].includes(fields.hour)) return false;
  if (fields.weekday === 6) return false;
  if (fields.weekday === 0) return fields.hour === 21;
  if (fields.weekday === 5) return fields.hour <= 17;
  return true;
}

function isSessionOpen(utcSeconds, interval) {
  const fields = nyFields(utcSeconds * 1000);
  if (fields.minute !== 0 || fields.second !== 0) return false;
  if (interval === '1day') return fields.hour === 17 && (fields.weekday === 0 || (fields.weekday >= 1 && fields.weekday <= 4));
  if (interval !== '4h' || ![1, 5, 9, 13, 17, 21].includes(fields.hour)) return false;
  if (fields.weekday === 6) return false;
  if (fields.weekday === 0) return fields.hour === 17 || fields.hour === 21;
  if (fields.weekday === 5) return fields.hour < 17;
  return true;
}

export function nextTradingViewClose(utcSeconds, interval) {
  if (!Number.isFinite(utcSeconds) || !seconds[interval]) return null;
  if (seconds[interval] <= 3600) return Math.floor(utcSeconds / seconds[interval]) * seconds[interval] + seconds[interval];
  if (!forexMarketOpen(utcSeconds)) return null;
  const fields = nyFields(utcSeconds * 1000);
  const hours = interval === '1day' ? [17] : [1, 5, 9, 13, 17, 21];
  for (let day = 0; day < 6; day++) {
    for (const hour of hours) {
      const close = nyLocalToUtc(fields.year, fields.month, fields.day + day, hour);
      if (close > utcSeconds && isSessionClose(close, interval)) return close;
    }
  }
  return null;
}

export function tradingViewCandleOpen(utcSeconds, interval) {
  if (!Number.isFinite(utcSeconds) || !seconds[interval]) return null;
  if (seconds[interval] <= 3600) return Math.floor(utcSeconds / seconds[interval]) * seconds[interval];
  if (!forexMarketOpen(utcSeconds)) return null;
  const fields = nyFields(utcSeconds * 1000);
  const hours = interval === '1day' ? [17] : [1, 5, 9, 13, 17, 21];
  for (let day = 0; day < 5; day++) {
    for (const hour of [...hours].reverse()) {
      const open = nyLocalToUtc(fields.year, fields.month, fields.day - day, hour);
      if (open <= utcSeconds && isSessionOpen(open, interval)) {
        const close = nextTradingViewClose(open, interval);
        if (close && utcSeconds < close) return open;
      }
    }
  }
  return null;
}

const sessionSeconds = { '4h': 14400, '1day': 86400 };

export function mergeProviderHistory(nativeCandles, sessionCandles, interval) {
  if (!sessionCandles.length) return nativeCandles;
  const duration = sessionSeconds[interval];
  const first = sessionCandles[0].time;
  return [...nativeCandles.filter(candle => candle.time + duration <= first), ...sessionCandles];
}

export function aggregateSessionCandles(candles, interval, { requireComplete = false } = {}) {
  const duration = sessionSeconds[interval];
  if (!duration) throw new Error('Unsupported session timeframe.');
  const buckets = new Map();
  for (const candle of [...candles].sort((a, b) => a.time - b.time)) {
    const fields = nyFields(candle.time * 1000);
    const minuteOfDay = fields.hour * 60 + fields.minute + fields.second / 60;
    if (fields.weekday === 6 || (fields.weekday === 0 && minuteOfDay < 1020) || (fields.weekday === 5 && minuteOfDay >= 1020)) continue;
    const wall = Date.UTC(fields.year, fields.month - 1, fields.day, fields.hour, fields.minute, fields.second) / 1000;
    const open = Math.floor((wall - 17 * 3600) / duration) * duration + 17 * 3600 - (wall - candle.time);
    let bucket = buckets.get(open);
    if (!bucket) {
      bucket = { candle: { time: open, open: candle.open, high: candle.high, low: candle.low, close: candle.close, volume: candle.volume }, count: 1, contiguous: candle.time === open };
      buckets.set(open, bucket);
      continue;
    }
    const existing = bucket.candle;
    bucket.contiguous &&= candle.time === open + bucket.count * 3600;
    bucket.count++;
    existing.high = Math.max(existing.high, candle.high);
    existing.low = Math.min(existing.low, candle.low);
    existing.close = candle.close;
    existing.volume = existing.volume === undefined || candle.volume === undefined ? undefined : existing.volume + candle.volume;
  }
  return [...buckets.values()].filter(bucket => !requireComplete || (bucket.contiguous && bucket.count === duration / 3600)).map(bucket => bucket.candle);
}

export function updateSessionCandle(candles, tick, interval) {
  const last = candles[candles.length - 1];
  if (!last || tick.time < last.time) return null;
  const end = nextTradingViewClose(last.time, interval);
  if (end && tick.time < end) {
    return { ...last, high: Math.max(last.high, tick.price), low: Math.min(last.low, tick.price), close: tick.price };
  }
  const open = tradingViewCandleOpen(tick.time, interval);
  if (open === null || open <= last.time) return null;
  return { time: open, open: tick.price, high: tick.price, low: tick.price, close: tick.price };
}

export function candleEnd(time, interval, provider) {
  if (!Number.isFinite(time) || !seconds[interval]) return null;
  if ((provider === 'oanda' || provider === 'archive') && interval === '1day') {
    for (let hours = 22; hours <= 26; hours++) {
      const candidate = time + hours * 3600;
      const fields = nyFields(candidate * 1000);
      if (fields.hour === 17 && fields.minute === 0) return candidate;
    }
    return null;
  }
  return time + seconds[interval];
}

export function candleCountdown(interval, now = Date.now() / 1000) {
  const end = nextTradingViewClose(now, interval);
  if (end === null) return 'Market closed';
  const left = Math.max(0, Math.ceil(end - now));
  const hours = Math.floor(left / 3600);
  const minutes = Math.floor(left % 3600 / 60);
  const secs = left % 60;
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function currentCandleCountdown(time, interval, provider, now = Date.now() / 1000) {
  const end = candleEnd(time, interval, provider);
  if (end === null) return 'Unavailable';
  const left = Math.ceil(end - now);
  if (left <= 0) return 'Closed';
  const hours = Math.floor(left / 3600), minutes = Math.floor(left % 3600 / 60), secs = left % 60;
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}
