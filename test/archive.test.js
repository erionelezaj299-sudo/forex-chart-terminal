import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseArchiveRows } from '../src/archive.js';

const row = { timestamp_ms: 1700000000000n, Open: 1.1, High: 1.2, Low: 1.0, Close: 1.15, Volume: 42n };

test('archive preserves actual UTC OHLC values but does not expose altered volume', () => {
  assert.deepEqual(parseArchiveRows([row]), [{ time: 1700000000, open: 1.1, high: 1.2, low: 1, close: 1.15 }]);
});

test('archive rejects missing, malformed, duplicate or out-of-order data', () => {
  assert.throws(() => parseArchiveRows([]));
  assert.throws(() => parseArchiveRows([{ ...row, timestamp_ms: null }]));
  assert.throws(() => parseArchiveRows([{ ...row, Low: 1.3 }]));
  assert.throws(() => parseArchiveRows([row, row]));
  assert.throws(() => parseArchiveRows([{ ...row, timestamp_ms: 1700000001000n }, row]));
});
