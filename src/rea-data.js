const frames = {
  '1min': { yahoo: '1m', range: '7d', kraken: 1, binance: '1m', coinbase: 60 },
  '5min': { yahoo: '5m', range: '60d', kraken: 5, binance: '5m', coinbase: 300 },
  '15min': { yahoo: '15m', range: '60d', kraken: 15, binance: '15m', coinbase: 900 },
  '30min': { yahoo: '30m', range: '60d', kraken: 30, binance: '30m', coinbase: 900 },
  '1h': { yahoo: '60m', range: '730d', kraken: 60, binance: '1h', coinbase: 3600 },
  '4h': { yahoo: '60m', range: '730d', kraken: 240, binance: '4h', coinbase: 3600 },
  '1day': { yahoo: '1d', range: '20y', kraken: 1440, binance: '1d', coinbase: 86400 },
};
const durations = { '1min': 60, '5min': 300, '15min': 900, '30min': 1800, '1h': 3600, '4h': 14400, '1day': 86400 };
const allowedCurrencies = new Set(['EUR', 'GBP', 'USD', 'JPY', 'CHF', 'CAD', 'AUD', 'NZD']);

function validSymbol(symbol) {
  return symbol === 'XAUUSD' || (typeof symbol === 'string' && symbol.length === 6 &&
    allowedCurrencies.has(symbol.slice(0, 3)) && allowedCurrencies.has(symbol.slice(3)) && symbol.slice(0, 3) !== symbol.slice(3));
}

function validate(candles) {
  const result = candles.filter(c => Number.isInteger(c.time) && c.time >= 0 &&
    [c.open, c.high, c.low, c.close].every(n => Number.isFinite(n) && n > 0) &&
    c.high >= Math.max(c.open, c.close, c.low) && c.low <= Math.min(c.open, c.close, c.high))
    .sort((a, b) => a.time - b.time);
  if (!result.length || result.some((c, i) => i && c.time === result[i - 1].time)) throw new Error('No valid, uniquely timed candles returned.');
  return result;
}

function aggregate(bars, seconds) {
  const grouped = [];
  for (const bar of bars) {
    const time = Math.floor(bar.time / seconds) * seconds;
    let current = grouped[grouped.length - 1];
    if (!current || current.time !== time) {
      current = { ...bar, time };
      grouped.push(current);
    } else {
      current.high = Math.max(current.high, bar.high);
      current.low = Math.min(current.low, bar.low);
      current.close = bar.close;
      if (current.volume !== undefined && bar.volume !== undefined) current.volume += bar.volume;
      else delete current.volume;
    }
  }
  return grouped;
}

async function json(url, request) {
  const response = await request(url, { headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(12000) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

export async function fetchReaCandles(symbol, timeframe, { request = fetch, limit = 5000 } = {}) {
  if (!validSymbol(symbol) || !frames[timeframe] || !Number.isInteger(limit) || limit < 1 || limit > 5000) throw new Error('Unsupported symbol, timeframe or candle limit.');
  const frame = frames[timeframe], gold = symbol === 'XAUUSD', errors = [];
  const candidates = [
    { source: gold ? 'Yahoo · gold futures GC=F' : 'Yahoo Finance', get: async () => {
      const ticker = gold ? 'GC=F' : `${symbol}=X`;
      const query = new URLSearchParams({ interval: frame.yahoo, range: timeframe === '1h' && limit <= 2 ? '5d' : frame.range, includePrePost: 'false' });
      const payload = await json(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ticker)}?${query}`, request);
      const result = payload.chart?.result?.[0], q = result?.indicators?.quote?.[0];
      if (!result || !q || !Array.isArray(result.timestamp)) throw new Error(payload.chart?.error?.description || 'Missing candle data.');
      const bars = result.timestamp.map((time, i) => {
        const c = { time, open: q.open?.[i], high: q.high?.[i], low: q.low?.[i], close: q.close?.[i] };
        const volume = q.volume?.[i];
        if (typeof volume === 'number' && Number.isFinite(volume) && volume > 0) c.volume = volume;
        return c;
      });
      const valid = validate(bars);
      return timeframe === '4h' ? aggregate(valid, durations[timeframe]) : valid;
    } },
    ...(!gold ? [{ source: 'Kraken', get: async () => {
      const payload = await json(`https://api.kraken.com/0/public/OHLC?${new URLSearchParams({ pair: symbol, interval: String(frame.kraken) })}`, request);
      if (payload.error?.length) throw new Error(payload.error.join(', '));
      const key = Object.keys(payload.result || {}).find(k => k !== 'last');
      if (!key || !Array.isArray(payload.result[key])) throw new Error('Missing candle data.');
      return validate(payload.result[key].map(row => {
        const c = { time: Number(row[0]), open: Number(row[1]), high: Number(row[2]), low: Number(row[3]), close: Number(row[4]) };
        const volume = Number(row[6]); if (Number.isFinite(volume) && volume > 0) c.volume = volume;
        return c;
      }));
    } }] : [
      { source: 'Binance · PAXG/USDT token', get: async () => {
        const payload = await json(`https://api.binance.com/api/v3/klines?${new URLSearchParams({ symbol: 'PAXGUSDT', interval: frame.binance, limit: '1000' })}`, request);
        if (!Array.isArray(payload)) throw new Error(payload.msg || 'Missing candle data.');
        return validate(payload.map(row => {
          const c = { time: Number(row[0]) / 1000, open: Number(row[1]), high: Number(row[2]), low: Number(row[3]), close: Number(row[4]) };
          const volume = Number(row[5]); if (Number.isFinite(volume) && volume > 0) c.volume = volume;
          return c;
        }));
      } },
      { source: 'Coinbase · PAXG/USD token', get: async () => {
        const payload = await json(`https://api.exchange.coinbase.com/products/PAXG-USD/candles?${new URLSearchParams({ granularity: String(frame.coinbase) })}`, request);
        if (!Array.isArray(payload)) throw new Error(payload.message || 'Missing candle data.');
        const bars = validate(payload.map(row => {
          const c = { time: Number(row[0]), low: Number(row[1]), high: Number(row[2]), open: Number(row[3]), close: Number(row[4]) };
          const volume = Number(row[5]); if (Number.isFinite(volume) && volume > 0) c.volume = volume;
          return c;
        }));
        return ['30min', '4h'].includes(timeframe) ? aggregate(bars, durations[timeframe]) : bars;
      } },
    ]),
  ];
  for (const candidate of candidates) {
    try {
      const candles = (await candidate.get()).slice(-limit);
      return { symbol, timeframe, source: candidate.source, candles, errors };
    } catch (error) {
      errors.push(`${candidate.source}: ${error.message}`);
    }
  }
  throw new Error(`No REA_TV feed available. ${errors.join('; ')}`);
}
