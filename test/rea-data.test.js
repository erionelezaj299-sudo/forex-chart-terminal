import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fetchReaCandles } from '../src/rea-data.js';
import { fetchCandles, fetchWatchlistQuotes } from '../src/market-data.js';

const response = body => ({ ok: true, json: async () => body });
const failed = { ok: false, status: 429 };
const yahoo = { chart: { result: [{ timestamp: [0, 3600, 7200, 10800], indicators: { quote: [{
  open: [10, 11, 12, 13], high: [12, 13, 14, 15], low: [9, 10, 11, 12], close: [11, 12, 13, 14], volume: [0, 0, 0, 0],
}] } }] } };

test('Yahoo forex uses real candles, leaves absent volume absent and aggregates 4H', async () => {
  const calls = [];
  const result = await fetchReaCandles('EURUSD', '4h', { request: async url => { calls.push(url); return response(yahoo); } });
  assert.equal(result.source, 'Yahoo Finance');
  assert.match(calls[0], /EURUSD%3DX/);
  assert.deepEqual(result.candles, [{ time: 0, open: 10, high: 15, low: 9, close: 14 }]);
  assert.deepEqual(result.errors, []);
});

test('forex falls back to Kraken without inventing volume and reports failure', async () => {
  const result = await fetchReaCandles('EURUSD', '1h', { request: async url => url.includes('yahoo.com') ? failed : response({
    error: [], result: { ZEURZUSD: [[3600, '1.1', '1.3', '1.0', '1.2', '1.2', '42']], last: 3600 },
  }) });
  assert.equal(result.source, 'Kraken');
  assert.deepEqual(result.candles, [{ time: 3600, open: 1.1, high: 1.3, low: 1, close: 1.2, volume: 42 }]);
  assert.match(result.errors[0], /Yahoo Finance: HTTP 429/);
});

test('gold fallback identifies PAXG and reports the failure of every unavailable feed', async () => {
  const result = await fetchReaCandles('XAUUSD', '1h', { request: async url => url.includes('yahoo.com') ? failed : response([
    [3600000, '100', '110', '90', '105', '4'],
  ]) });
  assert.equal(result.source, 'Binance · PAXG/USDT token');
  assert.equal(result.candles[0].volume, 4);
  await assert.rejects(fetchReaCandles('XAUUSD', '1h', { request: async () => failed }), /Yahoo.*Binance.*Coinbase/);
  await assert.rejects(fetchReaCandles('INVALID', '1h'), /Unsupported/);
});

test('Coinbase fallback sorts and aggregates its real gold token candles', async () => {
  const result = await fetchReaCandles('XAUUSD', '30min', { request: async url => url.includes('coinbase.com') ? response([
    [900, 10, 14, 11, 13, 3], [0, 9, 12, 10, 11, 2],
  ]) : failed });
  assert.equal(result.source, 'Coinbase · PAXG/USD token');
  assert.deepEqual(result.candles, [{ time: 0, open: 10, high: 14, low: 9, close: 13, volume: 5 }]);
});

test('local REA client preserves actual source and rejects malformed server candles', async () => {
  const original = globalThis.fetch;
  try {
    globalThis.fetch = async () => response({ symbol: 'EURUSD', timeframe: '1h', source: 'Kraken', errors: ['Yahoo failed'], candles: [
      { time: 3600, open: 1, high: 2, low: 0.5, close: 1.5 },
    ] });
    const data = await fetchCandles('rea', 'EURUSD', '1h', '', undefined);
    assert.equal(data.sourceInfo.source, 'Kraken');
    const quotes = await fetchWatchlistQuotes('rea', ['EURUSD'], '', undefined);
    assert.equal(quotes.EURUSD.source, 'Kraken');
    globalThis.fetch = async () => response({ symbol: 'EURUSD', timeframe: '1h', source: 'Kraken', candles: [{ time: 1, open: 1, high: 0, low: 1, close: 1 }] });
    await assert.rejects(fetchCandles('rea', 'EURUSD', '1h', '', undefined), /invalid candles/);
  } finally { globalThis.fetch = original; }
});
