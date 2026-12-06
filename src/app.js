import { calculateStructure, createStructureCalculator, calculateVolumeProfile, calculateHigherTimeframeRange, higherTimeframeStatus, profileCandles, DEFAULT_SETTINGS } from './indicator.js?v=20261201i';
import { fetchCandles, fetchWatchlistQuotes } from './market-data.js?v=20261206b';
import { parseLiveTick, updateCurrentCandle } from './live-data.js';
import { drawStructureLine, visibleIndexedItems } from './overlays.js?v=20261201h';
import { GROUPS } from './settings.js?v=20261201a';
import { fetchOandaInstruments, streamOandaQuotes } from './oanda.js';
import { aggregateSessionCandles, candleEnd, currentCandleCountdown, updateSessionCandle } from './candle-clock.js?v=20261201g';
import { createDrawings } from './drawings.js?v=20261206a';
import { replayableCandles, replaySnapshot, replayViewport, replayIndexAt, replayIndexClosedAt, replayPickIndex } from './replay.js?v=20261206a';
import { fetchArchive } from './archive.js?v=20261201f';

const currencies = { AUD: 'Australian Dollar', CAD: 'Canadian Dollar', CHF: 'Swiss Franc', EUR: 'Euro', GBP: 'British Pound', JPY: 'Japanese Yen', NZD: 'New Zealand Dollar', USD: 'US Dollar', XAU: 'Gold' };
const symbols = ['EURUSD','GBPUSD','USDJPY','USDCHF','USDCAD','AUDUSD','NZDUSD','EURAUD','EURCAD','EURCHF','EURGBP','EURJPY','EURNZD','GBPAUD','GBPCAD','GBPCHF','GBPJPY','GBPNZD','AUDCAD','AUDCHF','AUDJPY','AUDNZD','CADCHF','CADJPY','CHFJPY','NZDCAD','NZDCHF','NZDJPY','XAUUSD'];
const intervals = [['1m','1min','1 minute'],['5m','5min','5 minutes'],['15m','15min','15 minutes'],['30m','30min','30 minutes'],['1h','1h','1 hour'],['4h','4h','4 hours'],['1d','1day','1 day']];
const $ = id => document.getElementById(id);
let interval = '4h', data = [], structure = null, controller, chart, series, profile = null, drawings;
let watchlistController, watchlistQuotes = {};
let htfCandles = [null, null], latestTick = null, stream, streamState = 'connecting', refreshRunning = false;
let minuteCandles = null, replay = null, replayTimer = null, replayFrame = 0, archiveLoading = false;
let drawFrame = 0;
let oandaConfig = null, oandaSymbols = new Set(), quotePollRunning = false, oandaValidation, oandaStream, oandaStreamState = 'disconnected', lastCandleRollover = 0;
const intervalSeconds = { '1min': 60, '5min': 300, '15min': 900, '30min': 1800, '1h': 3600, '4h': 14400, '1day': 86400 };
const savedProvider = localStorage.getItem('pivot-data-provider');
let provider = ['rea', 'biquote', 'twelvedata', 'oanda'].includes(savedProvider) ? savedProvider : ['127.0.0.1', 'localhost'].includes(location.hostname) ? 'rea' : 'biquote';
let activeFeed = null;
const providerName = source => ({ rea: 'REA_TV feeds', biquote: 'biquote', oanda: 'OANDA', twelvedata: 'Twelve Data' })[source] || source;
let options = { ...DEFAULT_SETTINGS };
try {
  const saved = JSON.parse(localStorage.getItem('pivot-indicator-settings') || '{}');
  for (const [, fields] of GROUPS) for (const [, key, type, min, max] of fields) {
    const value = saved[key];
    if (type === 'checkbox' && typeof value === 'boolean') options[key] = value;
    else if (type === 'number' && typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max) options[key] = value;
    else if (type === 'choice' && min.includes(String(value))) options[key] = value;
    else if (type === 'color' && typeof value === 'string' && /^#[\da-f]{6}$/i.test(value)) options[key] = value;
    else if (type === 'text' && typeof value === 'string') options[key] = value;
  }
} catch (error) {
  console.error('Unable to read indicator settings:', error);
  $('data-details').textContent = 'Saved indicator settings could not be read; defaults are in use.';
}
const select = $('symbol');
for (const symbol of symbols) select.add(new Option(`${symbol} · ${currencies[symbol.slice(0, 3)]} / ${currencies[symbol.slice(3)]}`, symbol));
for (const [label, value] of intervals) {
  const button = document.createElement('button');
  button.textContent = label;
  button.dataset.interval = value;
  button.classList.toggle('active', value === interval);
  button.addEventListener('click', () => { const previousInterval = interval; interval = value; document.querySelectorAll('#timeframes button').forEach(b => b.classList.toggle('active', b === button)); changeChart(previousInterval); });
  $('timeframes').append(button);
}
for (const [label, bonus] of [['HTF Alignment', false], ['Break of Structure', false], ['Liquidity Sweep', false], ['Imbalance', false], ['POC aligned', true]]) {
  const row = document.createElement('label');
  const input = document.createElement('input'); input.type = 'checkbox'; input.dataset.bonus = String(bonus);
  input.addEventListener('change', () => {
    const score = String(document.querySelectorAll('#checklist input[data-bonus="false"]:checked').length * 25);
    $('score').textContent = score; $('score-value').textContent = score;
  });
  row.append(input, document.createTextNode(label));
  const points = document.createElement('span'); points.textContent = bonus ? 'BONUS' : '+25'; row.append(points); $('checklist').append(row);
}
const drawingTool = $('drawing-tool');
const drawingButtons = document.querySelectorAll('[data-drawing]');
function syncDrawingButtons() {
  drawingButtons.forEach(button => button.setAttribute('aria-pressed', String(button.dataset.drawing === drawingTool.value)));
}
drawingTool.addEventListener('change', syncDrawingButtons);
drawingButtons.forEach(button => button.addEventListener('click', () => {
  drawingTool.value = button.dataset.drawing;
  drawingTool.dispatchEvent(new Event('change'));
}));
function setPremiumStatus(element, value) {
  element.textContent = value;
  element.dataset.state = value.toLowerCase();
}
function setProfileStatus(value) {
  $('vp-status').textContent = value;
  $('vp-quality').textContent = `Profile: ${value.toLowerCase()}`;
}
function setHistoryStatus(candles) {
  $('history-status').textContent = candles.length
    ? `${candles.length.toLocaleString()} bars · from ${new Date(candles[0].time * 1000).toISOString().slice(0, 10)} UTC`
    : 'History unavailable';
}
function setStructureStatus(result) {
  $('structure').textContent = result?.bos ? `${result.bos.direction === 'bull' ? 'Bullish' : 'Bearish'} BOS` : 'Not found';
  $('setup-bias').textContent = result?.bos ? `${result.bos.direction === 'bull' ? 'BUY' : 'SELL'} · STRUCTURE BIAS` : 'NO STRUCTURE';
  $('setup-bias').dataset.direction = result?.bos?.direction || '';
}
function setStatus(text, state = '') { $('data-status').className = `data-status ${state}`; $('data-status').innerHTML = '<i></i>'; $('data-status').append(document.createTextNode(text)); }
function message(title, text, button = false) {
  $('chart-message').hidden = false;
  $('chart-message').querySelector('strong').textContent = title;
  $('chart-message').querySelector(':scope > span').textContent = text;
  $('connect-button').hidden = !button;
}
function symbolText() {
  const symbol = select.value, base = symbol.slice(0, 3), quote = symbol.slice(3);
  $('pair-title').textContent = symbol;
  $('fib-label').textContent = `Fib ${options.fibRatio}`;
  $('pair-description').textContent = `${currencies[base]} / ${currencies[quote]} · ${intervals.find(x => x[1] === interval)[2]} · ${providerName(provider)}`;
  document.querySelector('.pair-tag').textContent = base === 'XAU' ? 'METAL' : 'FOREX';
}
function initChart() {
  if (!window.LightweightCharts) { message('Chart library unavailable', 'Check your connection and reload the page.'); return false; }
  chart = LightweightCharts.createChart($('chart'), {
    layout: { background: { color: '#ffffff' }, textColor: '#a0a79d', fontFamily: 'DM Sans, sans-serif', fontSize: 10 },
    grid: { vertLines: { visible: false }, horzLines: { visible: false } },
    rightPriceScale: { borderVisible: false, scaleMargins: { top: 0.1, bottom: 0.12 } },
    timeScale: { borderVisible: false, timeVisible: true, rightOffset: 20 },
    crosshair: { vertLine: { color: '#d3d7d0', labelBackgroundColor: '#343a35' }, horzLine: { color: '#d3d7d0', labelBackgroundColor: '#343a35' } },
  });
  series = chart.addCandlestickSeries({ upColor: '#d7b74b', downColor: '#4a4a4a', borderUpColor: '#000000', borderDownColor: '#000000', wickUpColor: '#4a4a4a', wickDownColor: '#4a4a4a' });
  if ($('drawings') && $('drawing-tool') && $('undo-drawing') && $('drawing-status')) {
    drawings = createDrawings({ chart, series, canvas: $('drawings'), tool: $('drawing-tool'), undo: $('undo-drawing'), remove: $('delete-drawing'), magnet: $('drawing-magnet'), opacity: $('position-opacity'), opacityControl: $('position-opacity-control'), opacityValue: $('position-opacity-value'), status: $('drawing-status'), getData: () => data, getInterval: () => interval, getReplayTime: () => replay ? data[data.length - 1]?.time : null });
    drawings.setContext(provider, select.value);
  }
  new ResizeObserver(() => { chart.applyOptions({ width: $('chart').clientWidth, height: $('chart').clientHeight }); scheduleDraw(); }).observe($('chart'));
  chart.timeScale().subscribeVisibleLogicalRangeChange(scheduleDraw);
  $('chart').addEventListener('pointermove', event => { if (event.buttons) scheduleDraw(); });
  $('chart').addEventListener('wheel', scheduleDraw, { passive: true });
  return true;
}
function scheduleDraw() {
  if (!drawFrame) drawFrame = requestAnimationFrame(() => { drawFrame = 0; draw(); });
}
function draw() {
  if (!chart || !series) return;
  positionCandleClock();
  const canvas = $('overlays'), rect = canvas.getBoundingClientRect(), ratio = window.devicePixelRatio || 1;
  const width = Math.round(rect.width * ratio), height = Math.round(rect.height * ratio);
  if (canvas.width !== width || canvas.height !== height) { canvas.width = width; canvas.height = height; }
  const ctx = canvas.getContext('2d'); ctx.setTransform(ratio, 0, 0, ratio, 0, 0); ctx.clearRect(0, 0, rect.width, rect.height);
  drawings?.draw();
  if (!structure || !data.length) return;
  const x = n => chart.timeScale().logicalToCoordinate(n), y = p => series.priceToCoordinate(p);
  const line = (start, end, price, color, text, dash = [], width = 1) => {
    const x1 = x(start), x2 = x(end), py = y(price);
    if (x1 === null || x2 === null || py === null) return;
    ctx.strokeStyle = color; ctx.lineWidth = width; ctx.setLineDash(dash); ctx.beginPath(); ctx.moveTo(x1, py); ctx.lineTo(x2, py); ctx.stroke(); ctx.setLineDash([]);
    if (text) { ctx.font = '10px DM Sans'; ctx.fillStyle = color; ctx.fillText(text, Math.min(x2 + 4, rect.width - 35), py - 4); }
  };
  for (const gap of options.showFvg ? structure.gaps : []) {
    const left = x(gap.start), right = x(gap.end), top = y(gap.top), bottom = y(gap.bottom);
    if ([left, right, top, bottom].some(v => v === null)) continue;
    ctx.fillStyle = `${options.fvgColor}33`; ctx.fillRect(left, top, right - left, bottom - top);
    ctx.strokeStyle = `${options.fvgBorder}42`; ctx.lineWidth = 1; ctx.strokeRect(left, top, right - left, bottom - top);
  }
  if (structure.fib && options.showFib) {
    const f = structure.fib, end = data.length - 1 + options.fibExtension;
    const left = x(f.start), right = x(f.extremeIndex), top = y(Math.max(f.zero, f.one)), bottom = y(Math.min(f.zero, f.one));
    if ([left, right, top, bottom].every(Number.isFinite)) {
      ctx.strokeStyle = '#858585'; ctx.lineWidth = 1; ctx.setLineDash([4, 4]);
      ctx.beginPath(); ctx.moveTo(left, y(f.one)); ctx.lineTo(right, y(f.zero)); ctx.stroke(); ctx.setLineDash([]);
    }
    const label = text => options.showFibPrice ? text : '';
    if (options.showFib0) line(f.start, end, f.zero, options.fibColor, label('0.0'), [], options.fibWidth);
    if (options.showFib1) line(f.start, end, f.one, options.fibColor, label('1.0'), [], options.fibWidth);
    line(f.start, end, f.level, options.fibMainColor, label(String(options.fibRatio)), [], options.fibWidth);
    for (let i = 2; i <= 5; i++) if (options[`fib${i}Enabled`]) {
      const ratioValue = options[`fib${i}`];
      line(f.start, end, f.zero + ratioValue * (f.one - f.zero), options[`fib${i}Color`], label(String(ratioValue)), [], options.fibWidth);
    }
    if (options.showFib618) line(f.start, end, f.zero + 0.618 * (f.one - f.zero), options.fibColor, label('0.618'), [], options.fibWidth);
    if (options.showFib236) line(f.start, end, f.zero + 0.236 * (f.one - f.zero), options.fibColor, label('0.236'), [], options.fibWidth);
  }
  if (options.showVp && profile && !profile.error && structure.fib) {
    const right = x(data.length - 1 + options.vpOffset), width = Math.abs((x(data.length + options.vpOffset) ?? 0) - (right ?? 0));
    if (right !== null && width > 0) {
      profile.bins.forEach((v, i) => {
        const top = y(profile.bottom + (i + 1) * profile.rowHeight), bottom = y(profile.bottom + i * profile.rowHeight);
        if (top === null || bottom === null) return;
        const w = Math.round(v / profile.max * options.vpWidth) * width;
        ctx.fillStyle = i === profile.pocIndex ? `${options.vpPocColor}a6` : `${options.vpColor}38`;
        ctx.fillRect(right - w, top, w, Math.max(1, bottom - top));
      });
      if (options.vpPoc) line(structure.fib.start, data.length - 1 + options.vpOffset, profile.pocPrice, options.vpPocLineColor, 'POC', options.vpPocLineStyle === 'solid' ? [] : options.vpPocLineStyle === 'dotted' ? [1, 3] : [4, 3], options.vpPocLineWidth);
    }
  }
  if (options.showBos && structure.bos) drawStructureLine(ctx, x(structure.bos.start), x(structure.bos.end), y(structure.bos.price), { label: 'BOS', color: options.bosColor, width: options.bosWidth });
  if (options.showLiquidity && structure.liquidity) drawStructureLine(ctx, x(structure.liquidity.start), x(structure.liquidity.end), y(structure.liquidity.price), { label: 'LQ', color: '#434843', width: options.bosWidth });
  ctx.font = '9px DM Sans'; ctx.fillStyle = '#60675f';
  const visibleRange = chart.timeScale().getVisibleLogicalRange();
  for (const label of options.showStructure ? visibleIndexedItems(structure.labels, visibleRange) : []) {
    const px = x(label.index), py = y(label.price);
    if (px !== null && py !== null && px >= 0 && px <= rect.width) { ctx.beginPath(); ctx.arc(px, py + (label.high ? -4 : 4), 1.8, 0, Math.PI * 2); ctx.fill(); }
  }
  for (const fractal of options.showFractals && options.showStructure ? visibleIndexedItems(structure.fractals, visibleRange) : []) {
    const px = x(fractal.index), py = y(fractal.price);
    if (px === null || py === null) continue;
    const offset = fractal.high ? -8 : 8, tip = fractal.high ? 3 : -3;
    ctx.beginPath(); ctx.moveTo(px - 3, py + offset); ctx.lineTo(px + 3, py + offset); ctx.lineTo(px, py + offset + tip); ctx.closePath(); ctx.fill();
  }
}
async function load({ background = false } = {}) {
  if (background && (replay || archiveLoading)) return;
  if (!background && replay) closeReplay();
  $('live-replay').disabled = true;
  symbolText();
  renderWatchlist();
  drawings?.setContext(provider, select.value);
  if (!chart) return;
  if (controller) controller.abort();
  archiveLoading = false;
  $('replay-toggle').disabled = false;
  controller = new AbortController();
  const signal = controller.signal, symbol = select.value, key = provider === 'oanda' ? oandaConfig : localStorage.getItem('pivot-api-key'), source = provider;
  $('source-name').textContent = providerName(source);
  if (!background) {
    series.setData([]); data = []; structure = null; profile = null; htfCandles = [null, null]; minuteCandles = null; latestTick = null; draw();
    $('last-price').textContent = '—'; $('price-change').textContent = '—'; setStructureStatus(null); $('fib-value').textContent = '—'; setPremiumStatus($('pd-4h'), '—'); setPremiumStatus($('pd-1d'), '—'); setProfileStatus('Calculating'); setHistoryStatus([]); $('data-details').textContent = '';
  }
  updateCandleClock();
  if ((source === 'twelvedata' || source === 'oanda') && !key) { setStatus('Not connected'); setProfileStatus('Unavailable'); message('Your chart is ready', `Connect your ${source === 'oanda' ? 'OANDA account' : 'Twelve Data API key'} to start exploring.`, true); return; }
  if (!background) { setStatus('Loading'); message('Loading market data', `Fetching candles from ${providerName(source)}…`); }
  try {
    const historySize = source === 'biquote' ? 500 : 5000;
    const result = await fetchCandles(source, symbol, interval, key, signal, historySize);
    if (signal.aborted) return;
    activeFeed = result.sourceInfo || null;
    if (source === 'rea') {
      $('source-name').textContent = activeFeed.source;
      $('pair-description').textContent = `${currencies[symbol.slice(0, 3)]} / ${currencies[symbol.slice(3)]} · ${intervals.find(x => x[1] === interval)[2]} · ${activeFeed.source}`;
    }
    data = result; structure = calculateStructure(data, options);
    setHistoryStatus(data);
    const digits = symbol.endsWith('JPY') || symbol.startsWith('XAU') ? 3 : 5;
    series.applyOptions({ priceFormat: { type: 'price', precision: digits, minMove: 10 ** -digits } });
    series.setData(data);
    if (!background) {
      chart.applyOptions({ width: $('chart').clientWidth, height: $('chart').clientHeight });
      chart.priceScale('right').applyOptions({ autoScale: true });
      chart.timeScale().fitContent();
    }
    const last = data[data.length - 1], prev = data[data.length - 2];
    $('last-price').textContent = last.close.toFixed(digits);
    $('price-change').textContent = prev ? `${last.close >= prev.close ? '+' : ''}${((last.close / prev.close - 1) * 100).toFixed(2)}% vs previous candle` : 'Latest available candle';
    setStructureStatus(structure);
    $('fib-value').textContent = structure.fib ? structure.fib.level.toFixed(digits) : 'Unavailable';
    $('chart-message').hidden = true;
    updateCandleClock();
    if (source === 'biquote') updateStreamStatus(); else if (source === 'twelvedata') setStatus('Snapshot · manual refresh', 'connected'); else if (source === 'rea') setStatus(`Snapshot · ${activeFeed.source}`, 'connected'); else updateOandaStatus();
    scheduleDraw();
    const higher = ['4h', '1day'];
    const needMinute = options.use1mPrice || (options.showVp && options.vpUseLtf && interval !== '1min');
    const outcomes = await Promise.allSettled([
      ...higher.map(tf => tf === interval ? Promise.resolve(result) : fetchCandles(source, symbol, tf, key, signal, historySize)),
      needMinute ? (interval === '1min' ? Promise.resolve(result) : fetchCandles(source, symbol, '1min', key, signal, options.showVp && options.vpUseLtf ? 5000 : 1)) : Promise.resolve(null),
    ]);
    if (signal.aborted) return;
    const sameFeed = bars => source !== 'rea' || bars?.sourceInfo?.source === activeFeed.source;
    const minute = outcomes[2].status === 'fulfilled' && sameFeed(outcomes[2].value) ? outcomes[2].value : null;
    minuteCandles = minute;
    const price = source !== 'twelvedata' && latestTick ? latestTick.price : options.use1mPrice && minute?.length ? minute[minute.length - 1].close : last.close;
    const details = [];
    if (source === 'rea') {
      details.push(`Candles are ${activeFeed.source} snapshots, not TradingView data. Yahoo 4H and Coinbase 30m/4H are aggregated on UTC boundaries; provider history and availability vary.`);
      if (symbol === 'XAUUSD') details.push('Gold futures and PAXG tokens are not spot XAU/USD.');
      if (activeFeed.errors.length) details.push(`Fallback: ${activeFeed.errors.join('; ')}.`);
    }
    if (source === 'biquote') details.push('The full provider history is shown. Recent 4H and daily bars use the 17:00 New York session; older bars stay on the provider clock. Prices are biquote mid quotes, not TradingView FXCM.');
    if (options.use1mPrice && !minute) details.push(`1m price unavailable; using chart close${outcomes[2].reason ? ` (${outcomes[2].reason.message})` : ''}.`);
    outcomes.slice(0, 2).forEach((outcome, i) => {
      const element = $(i === 0 ? 'pd-4h' : 'pd-1d');
      if (!options.premiumEnabled) { setPremiumStatus(element, 'Disabled'); return; }
      if (outcome.status === 'fulfilled' && sameFeed(outcome.value)) {
        htfCandles[i] = outcome.value.map(c => ({ ...c }));
        const range = calculateHigherTimeframeRange(htfCandles[i], i === 0 ? Math.max(2, options.sensitivity4h - 1) : options.sensitivity1d, options.closeThreshold);
        setPremiumStatus(element, higherTimeframeStatus(range, price));
        element.title = range ? `Midpoint ${range.mid.toFixed(digits)} · ${source} ${i === 0 ? '4H' : '1D'} candles` : 'No confirmed higher-timeframe BOS in available history.';
      } else {
        htfCandles[i] = null;
        const reason = outcome.status === 'rejected' ? outcome.reason.message : 'Higher-timeframe feed differs from chart feed.';
        setPremiumStatus(element, 'Unavailable'); element.title = reason;
        details.push(`${i === 0 ? '4H' : '1D'}: ${reason}`); setStatus('Some data unavailable', 'error');
      }
    });
    if (options.showVp && structure.fib) {
      const end = options.vpEndAtExtreme ? structure.fib.extremeIndex : data.length - 1;
      const leg = data.slice(structure.fib.start, end + 1);
      const selected = options.vpUseLtf && interval !== '1min' && minute ? profileCandles(leg, minute, intervalSeconds[interval], Date.now() / 1000, c => candleEnd(c.time, interval, source)) : { candles: leg, fallback: options.vpUseLtf && interval !== '1min' ? leg.length : 0 };
      const volumeCandles = selected.candles;
      profile = calculateVolumeProfile(volumeCandles, structure.fib, options);
      if (source === 'biquote') details.push('Profile uses biquote tick counts, not traded volume.');
      if (source === 'oanda') details.push('Profile uses OANDA price-update counts, not exchange-wide traded volume.');
      if (source === 'rea') details.push(`Profile volume, when available, belongs to ${activeFeed.source}, not exchange-wide forex volume.`);
      if (selected.fallback) details.push(`Incomplete 1m coverage for ${selected.fallback} chart bar(s); chart-bar volume is used, so POC is approximate.`);
      if (!minute && options.vpUseLtf && interval !== '1min') details.push(`1m intrabars unavailable; chart-bar volume is used when available${outcomes[2].status === 'rejected' ? ` (${outcomes[2].reason.message})` : ''}.`);
      setProfileStatus(profile.error ? 'Unavailable' : 'Approximate');
      if (!profile.error) details.push('Volume is distributed across each candle range; it is not measured volume at each price.');
      if (profile.error) details.push(`Volume profile: ${profile.error}`);
    } else setProfileStatus(options.showVp ? 'No active leg' : 'Disabled');
    $('data-details').textContent = details.join(' ');
    $('vp-quality').title = details.join(' ');
    if (source === 'biquote' && latestTick) applyTick(latestTick);
    if (source === 'oanda' && latestTick) applyOandaQuote(latestTick);
    $('live-replay').disabled = replayableCandles(data, interval, provider).length < 2;
    draw();
  } catch (error) {
    if (error.name === 'AbortError') return;
    if (background) { setStatus('Candle refresh failed', 'error'); $('data-details').textContent = `Candle refresh failed: ${error.message}`; }
    else { setStatus('Data unavailable', 'error'); setProfileStatus('Unavailable'); message('Unable to load market data', error.message, true); }
  } finally {
    if (!signal.aborted && !replay) $('live-replay').disabled = replayableCandles(data, interval, provider).length < 2;
  }
}
function pauseReplay() {
  if (replayTimer !== null) clearInterval(replayTimer);
  replayTimer = null;
  $('replay-play').textContent = '▶ Play';
  $('replay-play').setAttribute('aria-label', 'Play replay');
}
function setReplayPicking(enabled) {
  $('replay-picker').hidden = !enabled;
  $('replay-pick').setAttribute('aria-pressed', String(enabled));
  if (enabled) {
    drawingTool.value = 'cursor'; drawingTool.dispatchEvent(new Event('change'));
    $('drawing-status').textContent = 'Click a visible candle to replay from it. Esc cancels.';
  } else $('drawing-status').textContent = 'Drawings are for analysis only; no orders are placed.';
}
function closeReplay() {
  pauseReplay();
  setReplayPicking(false);
  if (replayFrame) cancelAnimationFrame(replayFrame);
  replayFrame = 0;
  replay = null;
  $('live-replay').disabled = true;
  $('replay-controls').hidden = true;
  document.querySelector('.terminal').classList.remove('replaying');
  $('replay-toggle').setAttribute('aria-pressed', 'false');
}
function renderReplay() {
  const index = Number($('replay-position').value);
  const replaySource = replay.source || provider;
  const snapshot = replaySnapshot(replay.candles, index, replay.higher, replay.minute, interval, replaySource);
  const append = replay.rendered && index === data.length;
  const range = replayViewport(chart.timeScale().getVisibleLogicalRange(), data.length, snapshot.visible.length);
  data = snapshot.visible;
  setHistoryStatus(data);
  structure = replay.structureCalculator(data);
  if (append) series.update(data[index]); else series.setData(data);
  replay.rendered = true;
  if (range) chart.timeScale().setVisibleLogicalRange(range);
  const last = data[data.length - 1], prev = data[data.length - 2];
  const digits = select.value.endsWith('JPY') || select.value.startsWith('XAU') ? 3 : 5;
  $('last-price').textContent = last.close.toFixed(digits);
  $('price-change').textContent = prev ? `${last.close >= prev.close ? '+' : ''}${((last.close / prev.close - 1) * 100).toFixed(2)}% vs previous candle` : 'First available candle';
  setStructureStatus(structure);
  $('fib-value').textContent = structure.fib ? structure.fib.level.toFixed(digits) : 'Unavailable';
  $('replay-time').textContent = `${index + 1}/${replay.candles.length} · ${new Date(last.time * 1000).toISOString().replace('T', ' ').slice(0, 16)} UTC`;
  $('replay-date').value = new Date(last.time * 1000).toISOString().slice(0, 10);
  $('replay-prev').disabled = index === 0;
  $('replay-next').disabled = index === replay.candles.length - 1;
  $('replay-play').disabled = index === replay.candles.length - 1;
  for (let i = 0; i < 2; i++) {
    const element = $(i === 0 ? 'pd-4h' : 'pd-1d'), bars = snapshot.higher[i];
    if (!options.premiumEnabled) setPremiumStatus(element, 'Disabled');
    else {
      if (!replay.htfCache[i] || replay.htfCache[i].length !== bars?.length) {
        replay.htfCache[i] = { length: bars?.length, range: bars?.length ? calculateHigherTimeframeRange(bars, i === 0 ? Math.max(2, options.sensitivity4h - 1) : options.sensitivity1d, options.closeThreshold) : null };
      }
      const range = replay.htfCache[i].range;
      setPremiumStatus(element, higherTimeframeStatus(range, last.close));
    }
    element.title = 'Replay uses completed higher-timeframe candles only.';
  }
  profile = null;
  const details = replaySource === 'archive'
    ? [`Replay uses the Yllvar/ForexSB Dukascopy-derived snapshot, not live prices or TradingView. This archive ends ${new Date(replay.candles[replay.candles.length - 1].time * 1000).toISOString().slice(0, 10)} UTC. 4H and daily bars are rebuilt from complete hourly bars using the 17:00 New York session. Volume is unavailable because the archive preprocessing modifies it.`]
    : ['Historical replay uses the selected provider, not TradingView ICE. Higher-timeframe values use completed candles only.'];
  if (options.showVp && structure.fib) {
    const end = options.vpEndAtExtreme ? structure.fib.extremeIndex : data.length - 1;
    const leg = data.slice(structure.fib.start, end + 1);
    const selected = options.vpUseLtf && interval !== '1min' && snapshot.minute
      ? profileCandles(leg, snapshot.minute, intervalSeconds[interval], snapshot.cutoff - 1, c => candleEnd(c.time, interval, replaySource))
      : { candles: leg, fallback: options.vpUseLtf && interval !== '1min' ? leg.length : 0 };
    profile = calculateVolumeProfile(selected.candles, structure.fib, options);
    setProfileStatus(profile.error ? 'Unavailable' : 'Approximate');
    if (replaySource === 'archive' && profile.error) $('vp-quality').textContent = 'Profile unavailable: archive has no reliable volume';
    if (!profile.error) details.push('Volume is distributed across candle ranges, not measured at each price.');
    if (profile.error) details.push(`Volume profile: ${profile.error}`);
    else if (selected.fallback) details.push(`Incomplete 1m history for ${selected.fallback} chart bar(s); chart-bar volume is used.`);
    if (replaySource === 'biquote' || replaySource === 'oanda') details.push('Profile uses provider price-update counts, not exchange-wide volume.');
    if (replaySource === 'rea') details.push(`Profile volume, when available, belongs to ${replay.feedName}, not exchange-wide forex volume.`);
  } else setProfileStatus(options.showVp ? 'No active leg' : 'Disabled');
  $('data-details').textContent = details.join(' ');
  $('vp-quality').title = details.join(' ');
  setStatus(`Replay · ${replaySource === 'archive' ? 'Dukascopy-derived archive' : replaySource === 'rea' ? replay.feedName : providerName(replaySource)}`);
  updateCandleClock();
  scheduleDraw();
}
function startReplay(candles = replayableCandles(data, interval, provider), higher = htfCandles, minute = minuteCandles, source = provider, startTime = null) {
  if (candles.length < 2) return;
  if (controller && source !== 'archive') controller.abort();
  replay = { candles, higher: higher.map(bars => bars?.map(bar => ({ ...bar })) ?? null), minute: minute?.map(bar => ({ ...bar })) ?? null, source, feedName: source === 'rea' ? activeFeed?.source || 'REA_TV feeds' : providerName(source), rendered: false, htfCache: [null, null], structureCalculator: createStructureCalculator(options) };
  $('live-replay').disabled = true;
  $('chart-message').hidden = true;
  if (source === 'archive') {
    drawings?.setContext('archive', select.value);
    $('source-name').textContent = 'DUKASCOPY-DERIVED ARCHIVE';
    $('pair-description').textContent = `${currencies[select.value.slice(0, 3)]} / ${currencies[select.value.slice(3)]} · ${intervals.find(x => x[1] === interval)[2]} · archive`;
  }
  const digits = select.value.endsWith('JPY') || select.value.startsWith('XAU') ? 3 : 5;
  series.applyOptions({ priceFormat: { type: 'price', precision: digits, minMove: 10 ** -digits } });
  $('replay-position').max = String(candles.length - 1);
  const requestedIndex = startTime === null ? Math.max(0, candles.length - 61) : replayIndexClosedAt(candles, startTime, interval, source);
  $('replay-position').value = String(Math.max(0, requestedIndex));
  $('replay-date').min = new Date(candles[0].time * 1000).toISOString().slice(0, 10);
  $('replay-date').max = new Date(candles[candles.length - 1].time * 1000).toISOString().slice(0, 10);
  $('replay-coverage').textContent = `Available ${$('replay-date').min} – ${$('replay-date').max} UTC${requestedIndex < 0 ? ' · Selected time precedes the first complete candle' : ''}`;
  $('replay-controls').hidden = false;
  document.querySelector('.terminal').classList.add('replaying');
  $('replay-toggle').setAttribute('aria-pressed', 'true');
  document.querySelectorAll('.watchlist-row').forEach(row => setWatchlistPrice(row, row.dataset.symbol));
  renderReplay();
}
async function startArchiveReplay(startTime = null) {
  if (!chart || replay || archiveLoading) return;
  if (controller) controller.abort();
  const request = new AbortController();
  controller = request;
  const symbol = select.value, timeframe = interval;
  archiveLoading = true;
  $('replay-toggle').disabled = true;
  $('live-replay').disabled = true;
  setStatus('Loading archive…');
  message('Loading historical replay', 'Downloading the Dukascopy-derived archive. This may take a moment.');
  try {
    const [selected, hourly] = await Promise.all([
      ['1h', '4h', '1day'].includes(timeframe) ? Promise.resolve(null) : fetchArchive(symbol, timeframe, request.signal),
      fetchArchive(symbol, '1h', request.signal),
    ]);
    if (request.signal.aborted) return;
    const h4 = aggregateSessionCandles(hourly, '4h', { requireComplete: true });
    const d1 = aggregateSessionCandles(hourly, '1day', { requireComplete: true });
    const candles = timeframe === '4h' ? h4 : timeframe === '1day' ? d1 : timeframe === '1h' ? hourly : selected;
    if (candles.length < 2) throw new Error('Not enough complete candles in the archive for this timeframe.');
    startReplay(candles, [h4, d1], null, 'archive', startTime);
  } catch (error) {
    if (request.signal.aborted) return;
    setStatus('Archive unavailable', 'error');
    $('data-details').textContent = `Unable to load historical archive: ${error.message}`;
    message('Unable to load archive', error.message);
  } finally {
    if (controller === request) {
      archiveLoading = false;
      $('replay-toggle').disabled = false;
      $('live-replay').disabled = Boolean(replay) || replayableCandles(data, interval, provider).length < 2;
    }
  }
}
function changeChart(previousInterval = interval) {
  if (replay?.source === 'archive') {
    const time = candleEnd(data[data.length - 1].time, previousInterval, 'archive');
    closeReplay();
    symbolText();
    renderWatchlist();
    startArchiveReplay(time);
  } else load();
}
function stepReplay(amount) {
  setReplayPicking(false);
  const input = $('replay-position');
  input.value = String(Math.max(0, Math.min(Number(input.max), Number(input.value) + amount)));
  renderReplay();
  if (Number(input.value) === Number(input.max)) pauseReplay();
}
function playReplay() {
  setReplayPicking(false);
  if (replayTimer !== null) { pauseReplay(); return; }
  if (Number($('replay-position').value) >= Number($('replay-position').max)) return;
  $('replay-play').textContent = 'Ⅱ Pause';
  $('replay-play').setAttribute('aria-label', 'Pause replay');
  replayTimer = setInterval(() => stepReplay(1), Number($('replay-speed').value));
}
$('replay-toggle').addEventListener('click', () => { if (replay) { closeReplay(); load(); } else startArchiveReplay(); });
$('live-replay').addEventListener('click', () => startReplay());
$('fit-history').addEventListener('click', () => chart?.timeScale().fitContent());
$('replay-exit').addEventListener('click', () => { closeReplay(); load(); });
$('replay-prev').addEventListener('click', () => { pauseReplay(); stepReplay(-1); });
$('replay-next').addEventListener('click', () => { pauseReplay(); stepReplay(1); });
$('replay-play').addEventListener('click', playReplay);
$('replay-pick').addEventListener('click', () => {
  if (!replay) return;
  pauseReplay();
  setReplayPicking($('replay-picker').hidden);
});
$('replay-picker').addEventListener('pointerdown', event => {
  if (!replay || event.button !== 0) return;
  const rect = $('chart').getBoundingClientRect();
  const x = event.clientX - rect.left, y = event.clientY - rect.top;
  if (x < 0 || y < 0 || x >= rect.width - chart.priceScale('right').width() || y >= rect.height - chart.timeScale().height()) return;
  const index = replayPickIndex(chart.timeScale().coordinateToLogical(x), data.length);
  if (index === null) { $('drawing-status').textContent = 'Choose a visible candle, not an empty part of the chart.'; return; }
  event.preventDefault();
  $('replay-position').value = String(index);
  setReplayPicking(false);
  renderReplay();
});
document.addEventListener('keydown', event => { if (event.key === 'Escape' && !$('replay-picker').hidden) setReplayPicking(false); });
$('replay-position').addEventListener('input', () => {
  pauseReplay();
  setReplayPicking(false);
  if (!replayFrame) replayFrame = requestAnimationFrame(() => { replayFrame = 0; if (replay) renderReplay(); });
});
$('replay-date').addEventListener('change', event => {
  const date = event.target.value;
  const time = Date.parse(`${date}T00:00:00Z`) / 1000;
  if (!replay || !date || !Number.isFinite(time)) return;
  pauseReplay();
  setReplayPicking(false);
  $('replay-position').value = String(replayIndexAt(replay.candles, time));
  renderReplay();
});
$('replay-speed').addEventListener('change', () => { if (replayTimer !== null) { pauseReplay(); playReplay(); } });
function updateProviderFields() {
  const wantsKey = $('data-provider').value === 'twelvedata';
  const wantsOanda = $('data-provider').value === 'oanda';
  $('key-fields').hidden = !wantsKey;
  $('remove-key').hidden = !wantsKey;
  $('api-key').required = wantsKey && !localStorage.getItem('pivot-api-key');
  $('api-key').placeholder = localStorage.getItem('pivot-api-key') ? 'Leave blank to keep saved key' : 'Enter your API key';
  if (!$('oanda-fields')) return;
  $('oanda-fields').hidden = !wantsOanda;
  const canReuse = oandaConfig && oandaConfig.environment === $('oanda-environment').value;
  $('oanda-account').required = wantsOanda && !canReuse;
  $('oanda-token').required = wantsOanda && !canReuse;
  $('oanda-disconnect').hidden = !oandaConfig;
  $('connection-error').hidden = true;
}
function updateCandleClock() {
  if (!$('candle-clock')) return;
  const last = data[data.length - 1];
  if (replay || !last) { $('candle-clock').hidden = true; return; }
  $('candle-clock').title = 'Time until the displayed candle closes';
  $('candle-clock').textContent = currentCandleCountdown(last.time, interval, provider);
  positionCandleClock();
}
function positionCandleClock() {
  const clock = $('candle-clock'), last = data[data.length - 1];
  if (!clock || !series || !chart || replay || !last) { if (clock) clock.hidden = true; return; }
  const y = series.priceToCoordinate(last.close);
  const height = $('chart').clientHeight;
  if (y === null || y < 0 || y + 30 > height) { clock.hidden = true; return; }
  clock.hidden = false;
  clock.style.top = `${Math.round(y + 10)}px`;
}
function updateOandaStatus() {
  if (provider !== 'oanda' || replay) return;
  const quote = watchlistQuotes[select.value];
  if (!oandaConfig) setStatus('OANDA not connected');
  else if (!quote) setStatus('Awaiting OANDA quote');
  else if (quote.stale || Date.now() / 1000 - quote.time > 30) setStatus('OANDA · last known quote');
  else setStatus(oandaStreamState === 'connected' ? 'Live · OANDA' : 'OANDA · 10s snapshots', 'connected');
}
function stopOandaStream() {
  const previous = oandaStream; oandaStream = null; oandaStreamState = 'disconnected';
  if (previous) previous.abort();
}
function startOandaStream() {
  if (provider !== 'oanda' || !oandaConfig || oandaStream) return;
  const request = new AbortController(), config = oandaConfig, supported = symbols.filter(symbol => oandaSymbols.has(symbol));
  oandaStream = request; oandaStreamState = 'connecting'; updateOandaStatus();
  streamOandaQuotes(config, supported, request.signal, () => {
    if (oandaStream !== request) return;
    oandaStreamState = 'connected'; updateOandaStatus();
    $('watchlist-status').textContent = `OANDA · live stream · ${supported.length}/${symbols.length} supported; * last known.`;
  }, quote => {
    if (oandaStream !== request || provider !== 'oanda') return;
    const { symbol, ...value } = quote;
    if (watchlistQuotes[symbol]?.time > value.time) return;
    watchlistQuotes[symbol] = value;
    if (!watchlistFrame) watchlistFrame = requestAnimationFrame(() => { watchlistFrame = 0; document.querySelectorAll('.watchlist-row').forEach(row => setWatchlistPrice(row, row.dataset.symbol)); });
    if (symbol === select.value && !value.stale && (!latestTick || value.time >= latestTick.time)) { latestTick = { symbol, ...value }; applyOandaQuote(latestTick); }
    updateOandaStatus();
  }).catch(error => {
    if (request.signal.aborted || oandaStream !== request) return;
    oandaStream = null; oandaStreamState = 'disconnected';
    $('watchlist-status').textContent = `OANDA stream unavailable: ${error.message}. Using 10s snapshots.`;
    updateOandaStatus();
    if (provider === 'oanda' && oandaConfig === config) setTimeout(startOandaStream, 15000);
  });
}
function applyOandaQuote(tick) {
  if (replay || provider !== 'oanda' || tick.symbol !== select.value || Date.now() / 1000 - tick.time > 30) return;
  const update = (candles, timeframe) => {
    const last = candles?.[candles.length - 1];
    if (!last || tick.time < last.time || tick.time >= candleEnd(last.time, timeframe, 'oanda')) return null;
    const bar = { ...last, high: Math.max(last.high, tick.price), low: Math.min(last.low, tick.price), close: tick.price };
    candles[candles.length - 1] = bar;
    return bar;
  };
  const bar = update(data, interval);
  $('last-price').textContent = tick.price.toFixed(tick.symbol.endsWith('JPY') || tick.symbol.startsWith('XAU') ? 3 : 5);
  if (bar) { series.update(bar); scheduleDraw(); }
  else if (data.length && tick.time >= candleEnd(data[data.length - 1].time, interval, 'oanda') && !document.hidden && !refreshRunning && Date.now() - lastCandleRollover > 15000) {
    lastCandleRollover = Date.now(); refreshRunning = true;
    load({ background: true }).finally(() => { refreshRunning = false; });
  }
  const prev = data[data.length - 2];
  if (prev) $('price-change').textContent = `${tick.price >= prev.close ? '+' : ''}${((tick.price / prev.close - 1) * 100).toFixed(2)}% vs previous candle`;
  for (let i = 0; i < 2; i++) {
    if (!htfCandles[i] || !options.premiumEnabled) continue;
    const updated = update(htfCandles[i], i === 0 ? '4h' : '1day');
    if (!updated && tick.time >= candleEnd(htfCandles[i][htfCandles[i].length - 1].time, i === 0 ? '4h' : '1day', 'oanda')) { setPremiumStatus($(i === 0 ? 'pd-4h' : 'pd-1d'), 'Updating…'); continue; }
    const range = calculateHigherTimeframeRange(htfCandles[i], i === 0 ? Math.max(2, options.sensitivity4h - 1) : options.sensitivity1d, options.closeThreshold);
    const element = $(i === 0 ? 'pd-4h' : 'pd-1d');
    setPremiumStatus(element, higherTimeframeStatus(range, tick.price));
    element.title = range ? `Midpoint ${range.mid} · OANDA ${i === 0 ? '4H' : '1D'} candles` : 'No confirmed higher-timeframe BOS in available history.';
  }
  updateOandaStatus();
}
function updateStreamStatus() {
  if (provider !== 'biquote' || replay) return;
  if (streamState === 'connected' && latestTick && Date.now() / 1000 - latestTick.time <= 30) setStatus('Live · biquote', 'connected');
  else if (streamState === 'connected') setStatus('Stream connected · awaiting fresh quote');
  else setStatus(streamState === 'connecting' ? 'Connecting live feed' : 'Live feed unavailable', streamState === 'connecting' ? '' : 'error');
}
function applyTick(tick) {
  if (replay || provider !== 'biquote' || tick.symbol !== select.value || Date.now() / 1000 - tick.time > 30) return;
  const updated = interval === '4h' || interval === '1day' ? updateSessionCandle(data, tick, interval) : updateCurrentCandle(data, tick, intervalSeconds[interval]);
  if (!updated) return;
  if (updated.time === data[data.length - 1].time) data[data.length - 1] = updated;
  else data.push(updated);
  series.update(updated);
  scheduleDraw();
  const digits = tick.symbol.endsWith('JPY') || tick.symbol.startsWith('XAU') ? 3 : 5;
  $('last-price').textContent = tick.price.toFixed(digits);
  const prev = data[data.length - 2];
  if (prev) $('price-change').textContent = `${tick.price >= prev.close ? '+' : ''}${((tick.price / prev.close - 1) * 100).toFixed(2)}% vs previous candle`;
  for (let i = 0; i < 2; i++) {
    if (!htfCandles[i] || !options.premiumEnabled) continue;
    const candles = htfCandles[i], bar = updateSessionCandle(candles, tick, i === 0 ? '4h' : '1day');
    if (!bar) continue;
    if (bar.time === candles[candles.length - 1].time) candles[candles.length - 1] = bar; else candles.push(bar);
    const range = calculateHigherTimeframeRange(candles, i === 0 ? Math.max(2, options.sensitivity4h - 1) : options.sensitivity1d, options.closeThreshold);
    const element = $(i === 0 ? 'pd-4h' : 'pd-1d');
    setPremiumStatus(element, higherTimeframeStatus(range, tick.price));
    element.title = range ? `Midpoint ${range.mid.toFixed(digits)} · biquote ${i === 0 ? '4H' : '1D'} candles` : 'No confirmed higher-timeframe BOS in available history.';
  }
  updateStreamStatus();
}
let watchlistFrame = 0;
function startStream() {
  if (stream || provider !== 'biquote') return;
  if (!window.signalR) { streamState = 'unavailable'; updateStreamStatus(); return; }
  const connection = new signalR.HubConnectionBuilder().withUrl('https://biquote.io/hubs/tick', { withCredentials: false }).withAutomaticReconnect().build();
  stream = connection; streamState = 'connecting'; updateStreamStatus();
  connection.on('ReceiveTick', raw => {
    if (stream !== connection || provider !== 'biquote') return;
    const tick = parseLiveTick(raw);
    if (!tick || !symbols.includes(tick.symbol) || Date.now() / 1000 - tick.time > 30) return;
    if (watchlistQuotes[tick.symbol]?.time > tick.time) return;
    watchlistQuotes[tick.symbol] = { price: tick.price, stale: false, time: tick.time };
    if (!watchlistFrame) watchlistFrame = requestAnimationFrame(() => {
      watchlistFrame = 0;
      document.querySelectorAll('.watchlist-row').forEach(row => setWatchlistPrice(row, row.dataset.symbol));
    });
    if (tick.symbol === select.value && (!latestTick || tick.time >= latestTick.time)) { latestTick = tick; applyTick(tick); }
  });
  connection.onreconnecting(() => { streamState = 'unavailable'; updateStreamStatus(); });
  connection.onreconnected(async () => {
    try { await connection.invoke('Subscribe', symbols); streamState = 'connected'; latestTick = null; updateStreamStatus(); }
    catch (error) { streamState = 'unavailable'; updateStreamStatus(); console.error('Unable to resubscribe to the live feed:', error); }
  });
  connection.onclose(() => {
    if (stream !== connection) return;
    stream = null; streamState = 'unavailable'; updateStreamStatus();
    if (provider === 'biquote') setTimeout(startStream, 15000);
  });
  (async () => {
    try {
      await connection.start();
      if (stream !== connection || provider !== 'biquote') { await connection.stop(); return; }
      await connection.invoke('Subscribe', symbols);
      streamState = 'connected'; updateStreamStatus();
    } catch (error) {
      console.error('Unable to connect to the live feed:', error);
      if (stream === connection) { stream = null; streamState = 'unavailable'; updateStreamStatus(); setTimeout(startStream, 15000); }
      await connection.stop();
    }
  })();
}
function stopStream() {
  const previous = stream; stream = null; latestTick = null;
  if (previous) previous.stop().catch(error => console.error('Unable to disconnect the live feed:', error));
}
const terminal = document.querySelector('.terminal');
function syncFullscreenButton() {
  if (!$('fullscreen')) return;
  const active = document.fullscreenElement === terminal || terminal.classList.contains('expanded');
  $('fullscreen').setAttribute('aria-label', active ? 'Exit fullscreen chart' : 'Enter fullscreen chart');
  $('fullscreen').title = active ? 'Exit fullscreen chart' : 'Fullscreen chart';
  $('fullscreen').querySelector('span').textContent = active ? 'Exit fullscreen' : 'Fullscreen';
}
$('fullscreen')?.addEventListener('click', async () => {
  if (terminal.classList.contains('expanded')) { terminal.classList.remove('expanded'); syncFullscreenButton(); return; }
  try {
    if (document.fullscreenElement === terminal) await document.exitFullscreen();
    else await terminal.requestFullscreen();
  } catch (error) {
    console.info('Native fullscreen unavailable; expanding within the page:', error);
    terminal.scrollLeft = 0; terminal.classList.add('expanded'); syncFullscreenButton();
  }
});
document.addEventListener('fullscreenchange', syncFullscreenButton);
$('sidebar-toggle').addEventListener('click', () => {
  const hidden = document.querySelector('.terminal').classList.toggle('sidebar-hidden');
  $('sidebar-toggle').setAttribute('aria-pressed', String(hidden));
  $('sidebar-toggle').title = hidden ? 'Show setup sidebar' : 'Hide setup sidebar';
  $('sidebar-toggle').querySelector('span').textContent = hidden ? 'Show sidebar' : 'Hide sidebar';
});
document.addEventListener('keydown', event => { if (event.key === 'Escape' && terminal.classList.contains('expanded')) { terminal.classList.remove('expanded'); syncFullscreenButton(); } });
function openDataSettings() { $('data-provider').value = provider; if (oandaConfig) $('oanda-environment').value = oandaConfig.environment; updateProviderFields(); $('settings').showModal(); }
$('data-provider').addEventListener('change', updateProviderFields);
$('oanda-environment')?.addEventListener('change', updateProviderFields);
$('settings-button').addEventListener('click', openDataSettings);
$('connect-button').addEventListener('click', openDataSettings);
$('close-settings').addEventListener('click', () => $('settings').close());
$('settings').addEventListener('close', () => { if (oandaValidation) oandaValidation.abort(); if ($('oanda-account')) $('oanda-account').value = ''; if ($('oanda-token')) $('oanda-token').value = ''; });
$('oanda-disconnect')?.addEventListener('click', () => {
  stopOandaStream();
  oandaConfig = null; oandaSymbols = new Set(); latestTick = null;
  if (provider === 'oanda') { for (const option of select.options) option.disabled = true; resetWatchlist(); load(); }
  $('settings').close();
});
$('settings-form').addEventListener('submit', async event => {
  event.preventDefault();
  const newKey = $('api-key').value.trim();
  const sourceChanged = provider !== $('data-provider').value;
  let newOanda = null, available = null;
  if ($('data-provider').value === 'oanda') {
    const environment = $('oanda-environment').value;
    newOanda = { environment, account: $('oanda-account').value.trim() || (oandaConfig?.environment === environment ? oandaConfig.account : ''), token: $('oanda-token').value.trim() || (oandaConfig?.environment === environment ? oandaConfig.token : '') };
    const validation = new AbortController(); oandaValidation = validation;
    $('save-connection').disabled = true;
    try {
      available = await fetchOandaInstruments(newOanda, validation.signal);
      if (validation.signal.aborted || !$('settings').open || $('data-provider').value !== 'oanda' || $('oanda-environment').value !== environment) return;
      if (!symbols.some(symbol => available.has(symbol))) throw new Error('No supported forex pairs or XAUUSD are available on this OANDA account.');
    } catch (error) {
      if (error.name === 'AbortError') return;
      $('connection-error').textContent = error.message; $('connection-error').hidden = false; return;
    } finally { if (oandaValidation === validation) oandaValidation = null; $('save-connection').disabled = false; }
  }
  if (newKey && $('data-provider').value === 'twelvedata') localStorage.setItem('pivot-api-key', newKey);
  provider = $('data-provider').value;
  stopOandaStream();
  oandaConfig = newOanda; oandaSymbols = available || new Set();
  for (const option of select.options) option.disabled = provider === 'oanda' && !oandaSymbols.has(option.value);
  if (provider === 'oanda' && !oandaSymbols.has(select.value)) select.value = symbols.find(symbol => oandaSymbols.has(symbol));
  localStorage.setItem('pivot-data-provider', provider);
  $('api-key').value = ''; $('settings').close();
  if (sourceChanged) { stopStream(); if (provider === 'biquote') startStream(); }
  if (sourceChanged || provider === 'oanda' || (newKey && provider === 'twelvedata')) resetWatchlist();
  if (provider === 'oanda') startOandaStream();
  load();
});
$('remove-key').addEventListener('click', () => { localStorage.removeItem('pivot-api-key'); $('api-key').value = ''; $('settings').close(); if (provider === 'twelvedata') resetWatchlist(); load(); });
$('refresh').addEventListener('click', load);
select.addEventListener('change', () => changeChart());
function renderSettings(values = options) {
  const root = $('indicator-fields'); root.replaceChildren();
  for (const [group, fields] of GROUPS) {
    const fieldset = document.createElement('fieldset'), legend = document.createElement('legend'), grid = document.createElement('div');
    legend.textContent = group; grid.className = 'settings-grid'; fieldset.append(legend, grid);
    for (const [labelText, key, type, min, max, step] of fields) {
      const wrapper = document.createElement('div'), label = document.createElement('label');
      wrapper.className = `setting${type === 'text' ? ' wide' : ''}`; label.htmlFor = `setting-${key}`; label.textContent = labelText;
      const input = document.createElement(type === 'choice' ? 'select' : 'input');
      input.id = `setting-${key}`; input.name = key;
      if (type === 'choice') {
        for (const choice of min) input.add(new Option(choice, choice));
        input.value = String(values[key]);
      } else {
        input.type = type;
        if (type === 'checkbox') input.checked = values[key];
        else input.value = values[key];
        if (type === 'number') { input.min = min; input.max = max; input.step = step; input.required = true; }
        if (type === 'text') input.required = true;
      }
      wrapper.append(label, input); grid.append(wrapper);
    }
    root.append(fieldset);
  }
}
$('indicator-settings-button').addEventListener('click', () => { renderSettings(); $('indicator-settings').showModal(); });
$('setup-settings').addEventListener('click', () => { renderSettings(); $('indicator-settings').showModal(); });
$('close-indicator-settings').addEventListener('click', () => $('indicator-settings').close());
$('reset-indicator').addEventListener('click', () => renderSettings(DEFAULT_SETTINGS));
$('indicator-form').addEventListener('submit', event => {
  event.preventDefault();
  const next = { ...options };
  for (const [, fields] of GROUPS) for (const [, key, type] of fields) {
    const input = document.getElementById(`setting-${key}`);
    next[key] = type === 'checkbox' ? input.checked : type === 'number' ? Number(input.value) : input.value;
  }
  options = next; localStorage.setItem('pivot-indicator-settings', JSON.stringify(options));
  $('indicator-settings').close(); load();
});
function setWatchlistPrice(row, symbol) {
  const quote = watchlistQuotes[symbol], price = row.querySelector('.watchlist-price');
  if (replay) { price.textContent = '—'; row.setAttribute('aria-label', `${symbol}, live quote hidden during replay`); return; }
  const stale = quote && (quote.stale || (quote.time && Date.now() / 1000 - quote.time > 300));
  price.textContent = quote ? `${quote.price.toFixed(symbol.endsWith('JPY') || symbol.startsWith('XAU') ? 3 : 5)}${stale ? '*' : ''}` : '—';
  row.setAttribute('aria-label', `${symbol}, ${quote ? `${price.textContent}${quote.source ? `, ${quote.source}` : ''}` : 'quote unavailable'}`);
  price.title = quote?.source || '';
}
function renderWatchlist() {
  const list = $('watchlist'), scroll = list.scrollTop, filter = $('watchlist-filter').value.trim().toUpperCase();
  list.replaceChildren();
  for (const symbol of symbols.filter(value => value.includes(filter))) {
    const row = document.createElement('button'), name = document.createElement('span'), price = document.createElement('span');
    row.type = 'button'; row.className = 'watchlist-row'; row.dataset.symbol = symbol;
    row.disabled = provider === 'oanda' && !oandaSymbols.has(symbol);
    if (row.disabled) row.title = oandaConfig ? 'Not available on this OANDA account.' : 'Connect an OANDA account.';
    row.classList.toggle('active', symbol === select.value);
    if (symbol === select.value) row.setAttribute('aria-current', 'true');
    name.textContent = symbol;
    price.className = 'watchlist-price';
    row.addEventListener('click', () => { select.value = symbol; changeChart(); });
    row.append(name, price); setWatchlistPrice(row, symbol); list.append(row);
  }
  if (!list.childElementCount) {
    const empty = document.createElement('div'); empty.className = 'watchlist-empty'; empty.textContent = 'No matching pairs.'; list.append(empty);
  }
  list.scrollTop = scroll;
}
async function refreshWatchlist({ silent = false } = {}) {
  if (watchlistController) watchlistController.abort();
  const request = new AbortController(); watchlistController = request;
  const source = provider, key = source === 'oanda' ? oandaConfig : localStorage.getItem('pivot-api-key');
  if (!silent) { watchlistQuotes = {}; renderWatchlist(); $('watchlist-refresh').disabled = true; $('watchlist-status').textContent = 'Loading quotes…'; }
  try {
    const result = await fetchWatchlistQuotes(source, source === 'oanda' ? symbols.filter(symbol => oandaSymbols.has(symbol)) : symbols, key, request.signal);
    if (request.signal.aborted) return;
    if (source === 'oanda') for (const [symbol, quote] of Object.entries(watchlistQuotes)) if (!result[symbol] || quote.time > result[symbol].time) result[symbol] = quote;
    watchlistQuotes = result;
    const count = Object.keys(result).length;
    $('watchlist-status').textContent = source === 'biquote'
      ? `biquote · ${count}/${symbols.length} available · updates on live ticks; * last known.`
      : source === 'rea' ? `REA_TV feed snapshots · ${count}/${symbols.length} available; * last candle close, not streaming. Hover a price for its source.`
      : source === 'oanda' ? `OANDA · ${count}/${symbols.length} quotes · ${oandaStreamState === 'connected' ? 'live stream' : '10s snapshots'}; * last known.`
      : `Twelve Data snapshot · ${count}/${symbols.length} available. Refresh for updates.`;
    if (source === 'oanda' && result[select.value]) {
      const quote = result[select.value];
      if (!quote.stale && (!latestTick || quote.time >= latestTick.time)) { latestTick = { symbol: select.value, price: quote.price, time: quote.time }; applyOandaQuote(latestTick); }
      updateOandaStatus();
    }
    if (silent) document.querySelectorAll('.watchlist-row').forEach(row => setWatchlistPrice(row, row.dataset.symbol)); else renderWatchlist();
  } catch (error) {
    if (error.name !== 'AbortError') { $('watchlist-status').textContent = `Quotes unavailable: ${error.message}`; if (source === 'oanda') setStatus('OANDA quotes unavailable', 'error'); }
  } finally {
    if (watchlistController === request) $('watchlist-refresh').disabled = false;
  }
}
function resetWatchlist() {
  if (watchlistController) watchlistController.abort();
  watchlistController = null; $('watchlist-refresh').disabled = false;
  watchlistQuotes = {}; renderWatchlist();
  if (provider === 'biquote' || (provider === 'oanda' && oandaConfig)) refreshWatchlist();
  else if (provider === 'oanda') $('watchlist-status').textContent = 'Connect OANDA to load available pairs and quotes.';
  else $('watchlist-status').textContent = provider === 'rea' ? 'Press refresh for REA_TV feed snapshots; unavailable symbols remain blank.' : `Press refresh for Twelve Data quotes; this can use ${symbols.length} API credits.`;
}
$('watchlist-filter').addEventListener('input', renderWatchlist);
$('watchlist-refresh').addEventListener('click', refreshWatchlist);
symbolText();
if (provider === 'oanda') for (const option of select.options) option.disabled = true;
resetWatchlist();
if (initChart()) { load(); startStream(); }
setInterval(() => { updateStreamStatus(); updateOandaStatus(); }, 10000);
setInterval(updateCandleClock, 1000);
setInterval(async () => {
  if (provider !== 'oanda' || !oandaConfig || oandaStreamState === 'connected' || document.hidden || quotePollRunning) return;
  quotePollRunning = true;
  try { await refreshWatchlist({ silent: true }); } finally { quotePollRunning = false; }
}, 10000);
setInterval(async () => {
  document.querySelectorAll('.watchlist-row').forEach(row => setWatchlistPrice(row, row.dataset.symbol));
  if (!['rea', 'biquote', 'oanda'].includes(provider) || document.hidden || !data.length || refreshRunning) return;
  refreshRunning = true;
  try { await load({ background: true }); } finally { refreshRunning = false; }
}, 60000);
