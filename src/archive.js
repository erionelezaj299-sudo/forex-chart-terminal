const DATASET = 'https://huggingface.co/datasets/Yllvar/fx-historical-data/resolve/4e694887c7f63d7e2c15a66aeebc4f45450cb381';
const DECODER = 'https://cdn.jsdelivr.net/npm/hyparquet@1.34.0/src/index.js';
const TIMEFRAMES = { '1min': 'M1', '5min': 'M5', '15min': 'M15', '30min': 'M30', '1h': 'H1', '4h': 'H4', '1day': 'D1' };

export function parseArchiveRows(rows) {
  if (!Array.isArray(rows) || !rows.length) throw new Error('The archive contains no candles.');
  const candles = rows.map(row => {
    if (!row || ['timestamp_ms', 'Open', 'High', 'Low', 'Close'].some(key => row[key] == null || row[key] === '')) {
      throw new Error('The archive contains an invalid candle.');
    }
    const time = Number(row.timestamp_ms) / 1000;
    const candle = { time, open: Number(row.Open), high: Number(row.High), low: Number(row.Low), close: Number(row.Close) };
    if (!Object.values(candle).every(Number.isFinite) || !Number.isInteger(time) ||
        candle.low <= 0 || candle.high < Math.max(candle.open, candle.close, candle.low) ||
        candle.low > Math.min(candle.open, candle.close, candle.high)) {
      throw new Error('The archive contains an invalid candle.');
    }
    return candle;
  });
  if (candles.some((c, i) => i > 0 && c.time <= candles[i - 1].time)) throw new Error('The archive contains unordered or duplicate candles.');
  return candles;
}

export async function fetchArchive(symbol, interval, signal) {
  if (!/^[A-Z]{6}$/.test(symbol) || !TIMEFRAMES[interval]) throw new Error('Unsupported archive symbol or timeframe.');
  const [response, decoder] = await Promise.all([
    fetch(`${DATASET}/${symbol}/${symbol}_${TIMEFRAMES[interval]}.parquet`, { signal }),
    import(DECODER),
  ]);
  if (!response.ok) throw new Error(`The archive returned HTTP ${response.status} for ${symbol} ${TIMEFRAMES[interval]}.`);
  const file = await response.arrayBuffer();
  if (signal?.aborted) throw new DOMException('Archive loading cancelled.', 'AbortError');
  const rows = await decoder.parquetReadObjects({ file, columns: ['timestamp_ms', 'Open', 'High', 'Low', 'Close'] });
  return parseArchiveRows(rows);
}
