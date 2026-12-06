import { aggregateSessionCandles, mergeProviderHistory } from './candle-clock.js?v=20261201g';
import { parseCandles } from './indicator.js';
import { fetchOandaCandles, fetchOandaQuotes } from './oanda.js';

const BIQUOTE_INTERVALS = {
  '1min': '1m', '5min': '5m', '15min': '15m', '30min': '30m',
  '1h': '1h', '4h': '4h', '1day': '1d',
};

export function parseBiquoteCandles(payload, symbol, timeframe) {
  if (!payload || payload.symbol !== symbol || payload.interval !== BIQUOTE_INTERVALS[timeframe] || !Array.isArray(payload.bars)) {
    throw new Error('biquote returned an unexpected symbol, timeframe, or response.');
  }
  return parseCandles(payload.bars.map(bar => {
    if (typeof bar.openTime !== 'string' || !/Z$/.test(bar.openTime)) throw new Error('biquote returned an invalid UTC timestamp.');
    if (bar.tickVolume !== undefined && bar.tickVolume !== null &&
        (typeof bar.tickVolume !== 'number' || !Number.isFinite(bar.tickVolume) || bar.tickVolume < 0)) {
      throw new Error('biquote returned an invalid tick volume.');
    }
    return {
      datetime: bar.openTime.slice(0, -1), open: bar.open, high: bar.high, low: bar.low, close: bar.close,
      volume: bar.tickVolume > 0 ? bar.tickVolume : undefined,
    };
  }));
}

async function fetchBiquoteCandles(symbol, timeframe, size, signal) {
  const params = new URLSearchParams({ interval: BIQUOTE_INTERVALS[timeframe], limit: String(Math.min(size, 1000)) });
  const response = await fetch(`https://biquote.io/api/${encodeURIComponent(symbol)}/ohlc?${params}`, { signal });
  if (!response.ok) throw new Error(`biquote returned HTTP ${response.status}.`);
  const json = await response.json();
  if (json.status === 'error' || json.code) throw new Error(json.message || 'The data provider rejected the request.');
  return parseBiquoteCandles(json, symbol, timeframe);
}

async function fetchReaServerCandles(symbol, timeframe, signal, size) {
  const params = new URLSearchParams({ symbol, interval: timeframe, limit: String(Math.max(1, Math.min(5000, size))) });
  let response;
  try { response = await fetch(`/api/rea/candles?${params}`, { signal }); }
  catch (error) {
    if (error.name === 'AbortError') throw error;
    throw new Error('REA_TV feeds require the local server. Run npm start and open http://127.0.0.1:8765/.');
  }
  if (!response.ok) {
    if (response.status === 404) throw new Error('REA_TV feeds require the local server. Run npm start and open http://127.0.0.1:8765/.');
    let message = `Local data server returned HTTP ${response.status}.`;
    if (response.headers.get('content-type')?.includes('application/json')) {
      const body = await response.json();
      if (body.error) message = body.error;
    }
    throw new Error(message);
  }
  const body = await response.json();
  if (body.symbol !== symbol || body.timeframe !== timeframe || typeof body.source !== 'string' || !Array.isArray(body.candles)) throw new Error('Local data server returned an invalid response.');
  const candles = body.candles.slice(-size).map(c => {
    if (!Number.isInteger(c.time) || ![c.open, c.high, c.low, c.close].every(n => Number.isFinite(n) && n > 0) || c.high < Math.max(c.open, c.close, c.low) || c.low > Math.min(c.open, c.close, c.high) ||
      (c.volume !== undefined && (!Number.isFinite(c.volume) || c.volume < 0))) throw new Error('Local data server returned invalid candles.');
    return c;
  });
  if (!candles.length || candles.some((c, i) => i && c.time <= candles[i - 1].time)) throw new Error('Local data server returned empty or unordered candles.');
  candles.sourceInfo = { source: body.source, errors: Array.isArray(body.errors) ? body.errors : [] };
  return candles;
}

export async function fetchCandles(source, symbol, timeframe, key, signal, size = 500) {
  if (source === 'rea') return fetchReaServerCandles(symbol, timeframe, signal, size);
  if (source === 'oanda') return fetchOandaCandles(key, symbol, timeframe, signal, size);
  if (source === 'biquote' && (timeframe === '4h' || timeframe === '1day')) {
    const native = await fetchBiquoteCandles(symbol, timeframe, 1000, signal);
    try {
      const hourly = await fetchBiquoteCandles(symbol, '1h', 1000, signal);
      return mergeProviderHistory(native, aggregateSessionCandles(hourly, timeframe), timeframe);
    } catch (error) {
      if (signal?.aborted) throw error;
      return native;
    }
  }
  let url;
  if (source === 'biquote') {
    return fetchBiquoteCandles(symbol, timeframe, size, signal);
  } else if (source === 'twelvedata') {
    const params = new URLSearchParams({ symbol: `${symbol.slice(0, 3)}/${symbol.slice(3)}`, interval: timeframe, outputsize: String(size), timezone: 'UTC', apikey: key });
    url = `https://api.twelvedata.com/time_series?${params}`;
  } else throw new Error('Unknown market data provider.');
  const response = await fetch(url, { signal });
  if (!response.ok) throw new Error(`${source === 'biquote' ? 'biquote' : 'Twelve Data'} returned HTTP ${response.status}.`);
  const json = await response.json();
  if (json.status === 'error' || json.code) throw new Error(json.message || 'The data provider rejected the request.');
  return source === 'biquote' ? parseBiquoteCandles(json, symbol, timeframe) : parseCandles(json.values);
}

export async function fetchWatchlistQuotes(source, symbols, key, signal) {
  if (source === 'oanda') return fetchOandaQuotes(key, symbols, signal);
  if (source === 'rea') {
    const quotes = {}, errors = [];
    let next = 0;
    const worker = async () => {
      while (next < symbols.length) {
        const symbol = symbols[next++];
        try {
          const bars = await fetchReaServerCandles(symbol, '1h', signal, 1);
          const last = bars[bars.length - 1];
          quotes[symbol] = { price: last.close, time: last.time, stale: true, source: bars.sourceInfo.source };
        } catch (error) {
          if (signal?.aborted) throw error;
          errors.push(`${symbol}: ${error.message}`);
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(3, symbols.length) }, worker));
    if (!Object.keys(quotes).length && errors.length) throw new Error(errors[0]);
    return quotes;
  }
  let url;
  if (source === 'biquote') {
    const params = new URLSearchParams();
    for (const symbol of symbols) params.append('symbols', symbol);
    url = `https://biquote.io/api/latest?${params}`;
  } else if (source === 'twelvedata') {
    if (!key) throw new Error('Connect a Twelve Data API key first.');
    const pairs = symbols.map(symbol => `${symbol.slice(0, 3)}/${symbol.slice(3)}`);
    const params = new URLSearchParams({ symbol: pairs.join(','), apikey: key });
    url = `https://api.twelvedata.com/price?${params}`;
  } else throw new Error('Unknown market data provider.');
  const response = await fetch(url, { signal });
  if (!response.ok) throw new Error(`${source === 'biquote' ? 'biquote' : 'Twelve Data'} returned HTTP ${response.status}.`);
  const json = await response.json();
  if (json.status === 'error' || json.code) throw new Error(json.message || 'The data provider rejected the request.');
  const quotes = {}, errors = [];
  for (const symbol of symbols) {
    const keyName = source === 'biquote' ? symbol : `${symbol.slice(0, 3)}/${symbol.slice(3)}`;
    const quote = source === 'twelvedata' && symbols.length === 1 && json.price !== undefined ? json : json[keyName];
    if (quote?.status === 'error') errors.push(quote.message || 'The data provider rejected a quote.');
    const raw = source === 'biquote' ? quote?.mid : quote?.price;
    if (raw === null || raw === undefined || raw === '') continue;
    const price = Number(raw);
    if (Number.isFinite(price) && price > 0) {
      quotes[symbol] = { price, stale: source === 'biquote' && (quote.stale === true || quote.marketState === 'closed') };
    }
  }
  if (!Object.keys(quotes).length && errors.length) throw new Error(errors[0]);
  return quotes;
}
