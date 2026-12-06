const pointCounts = { trend: 2, ray: 2, extended: 2, horizontal: 1, horizontalRay: 1, vertical: 1, rectangle: 2, fib: 2, long: 3, short: 3 };
const durations = { '1min': 60, '5min': 300, '15min': 900, '30min': 1800, '1h': 3600, '4h': 14400, '1day': 86400 };

export function clippedLine(a, b, width, height, ray = false) {
  const dx = b.x - a.x, dy = b.y - a.y;
  if (!dx && !dy) return null;
  let low = ray ? 0 : -Infinity, high = Infinity;
  for (const [origin, delta, limit] of [[a.x, dx, width], [a.y, dy, height]]) {
    if (!delta) { if (origin < 0 || origin > limit) return null; continue; }
    const t1 = -origin / delta, t2 = (limit - origin) / delta;
    low = Math.max(low, Math.min(t1, t2));
    high = Math.min(high, Math.max(t1, t2));
  }
  if (low > high) return null;
  return [{ x: a.x + low * dx, y: a.y + low * dy }, { x: a.x + high * dx, y: a.y + high * dy }];
}

export function validPosition(type, points) {
  const [entry, stop, target] = points.map(p => p.price);
  return type === 'long' ? stop < entry && target > entry : stop > entry && target < entry;
}

export function createDrawings({ chart, series, canvas, tool, undo, remove, magnet, opacity, opacityControl, opacityValue, status, getData, getInterval, getReplayTime }) {
  let context = '', drawings = [], points = [], hover = null, selected = null, drag = null, drawPending = false;
  let magnetEnabled = false;
  let opacityDefaults = { long: 80, short: 80 };
  const surface = canvas.parentElement;
  const isPosition = drawing => drawing && (drawing.type === 'long' || drawing.type === 'short');
  const creationCount = type => type === 'long' || type === 'short' ? 2 : pointCounts[type];
  const visible = drawing => {
    const replayTime = getReplayTime();
    const visibleAt = Number.isFinite(drawing.replayCreatedAt) ? drawing.replayCreatedAt : Math.max(...drawing.points.map(p => p.time));
    return replayTime == null || visibleAt <= replayTime;
  };
  const copyPoints = drawing => drawing.points.map(p => ({ ...p }));
  function cancelDrag() {
    if (!drag) return;
    const cancelled = drag;
    drag = null;
    cancelled.drawing.points = cancelled.original;
    if (surface.hasPointerCapture?.(cancelled.pointerId)) surface.releasePointerCapture(cancelled.pointerId);
  }
  const key = () => `pivot-drawings-v1:${context}`;
  const say = text => { status.textContent = text; };
  const defaultMessage = 'Drawings are for analysis only; no orders are placed.';
  try {
    magnetEnabled = localStorage.getItem('pivot-drawing-magnet') === 'true';
    const saved = JSON.parse(localStorage.getItem('pivot-position-opacity') || '{}');
    for (const type of ['long', 'short']) if (Number.isFinite(saved[type]) && saved[type] >= 0 && saved[type] <= 100) opacityDefaults[type] = saved[type];
  } catch (error) { say(`Unable to load drawing preferences: ${error.message}`); }
  magnet?.setAttribute('aria-pressed', String(magnetEnabled));
  magnet?.addEventListener('click', () => {
    magnetEnabled = !magnetEnabled;
    magnet.setAttribute('aria-pressed', String(magnetEnabled));
    try { localStorage.setItem('pivot-drawing-magnet', String(magnetEnabled)); }
    catch (error) { say(`Unable to save drawing preferences: ${error.message}`); }
  });
  opacity?.addEventListener('input', () => {
    if (!isPosition(selected) || !visible(selected)) return;
    const value = Number(opacity.value);
    if (!Number.isFinite(value) || value < 0 || value > 100) return;
    selected.opacity = value;
    opacityDefaults[selected.type] = value;
    try { localStorage.setItem('pivot-position-opacity', JSON.stringify(opacityDefaults)); }
    catch (error) { say(`Unable to save drawing preferences: ${error.message}`); }
    save(); draw();
  });
  function save() {
    try { localStorage.setItem(key(), JSON.stringify(drawings)); }
    catch (error) { say(`Unable to save drawings: ${error.message}`); }
  }
  function setContext(source, symbol) {
    const next = `${source}:${symbol}`;
    if (context === next) return;
    cancelDrag(); selected = null; context = next; points = []; hover = null; tool.value = 'cursor'; tool.dispatchEvent(new Event('change'));
    try {
      const saved = JSON.parse(localStorage.getItem(key()) || '[]');
      if (!Array.isArray(saved)) throw new Error('Invalid saved drawings.');
      drawings = saved.filter(d => pointCounts[d.type] && Array.isArray(d.points) && d.points.length === pointCounts[d.type] && d.points.every(p => Number.isFinite(p.time) && Number.isFinite(p.price)));
    } catch (error) { drawings = []; say(`Unable to load drawings: ${error.message}`); }
    draw();
  }
  function snapPrice(price, time, force = false) {
    if (!magnetEnabled && !force) return price;
    const bars = getData();
    let lo = 0, hi = bars.length;
    while (lo < hi) { const mid = Math.floor((lo + hi) / 2); if (bars[mid].time < time) lo = mid + 1; else hi = mid; }
    const bar = bars[lo];
    if (!bar || bar.time !== time) return price;
    const y = series.priceToCoordinate(price);
    if (!Number.isFinite(y)) return price;
    let closest = price, distance = force ? Infinity : 10;
    for (const candidate of [bar.open, bar.high, bar.low, bar.close]) {
      if (!Number.isFinite(candidate)) continue;
      const cy = series.priceToCoordinate(candidate);
      if (Number.isFinite(cy) && Math.abs(cy - y) <= distance) { closest = candidate; distance = Math.abs(cy - y); }
    }
    return closest;
  }
  function point(event, snap = false) {
    const bars = getData(), rect = canvas.getBoundingClientRect();
    const logical = chart.timeScale().coordinateToLogical(event.clientX - rect.left);
    const price = series.coordinateToPrice(event.clientY - rect.top);
    if (!bars.length || !Number.isFinite(logical) || !Number.isFinite(price) || price <= 0 || logical < 0) return null;
    const index = Math.round(logical), last = bars[bars.length - 1];
    const time = index < bars.length ? bars[index].time : last.time + (index - bars.length + 1) * durations[getInterval()];
    return { time, price: snap ? snapPrice(price, time, event.ctrlKey || event.metaKey) : price };
  }
  function coordinate(p) {
    const bars = getData();
    if (!bars.length || p.time < bars[0].time) return null;
    let lo = 0, hi = bars.length;
    while (lo < hi) { const mid = Math.floor((lo + hi) / 2); if (bars[mid].time <= p.time) lo = mid + 1; else hi = mid; }
    const index = lo === bars.length && p.time > bars[bars.length - 1].time
      ? bars.length - 1 + (p.time - bars[bars.length - 1].time) / durations[getInterval()]
      : Math.max(0, lo - 1);
    const x = chart.timeScale().logicalToCoordinate(index), y = series.priceToCoordinate(p.price);
    return x === null || y === null ? null : { x, y };
  }
  function render(ctx, drawing, width, height) {
    if (!visible(drawing)) return;
    const xy = drawing.points.map(coordinate);
    if (xy.some(p => !p)) return;
    const [a, b, c] = xy;
    ctx.strokeStyle = '#394c65'; ctx.fillStyle = '#394c65'; ctx.lineWidth = 1.5; ctx.setLineDash([]);
    const line = (x1, y1, x2, y2) => { ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke(); };
    if (drawing.type === 'horizontal') line(0, a.y, width, a.y);
    if (drawing.type === 'horizontalRay' && a.x <= width) line(Math.max(0, a.x), a.y, width, a.y);
    if (drawing.type === 'vertical') line(a.x, 0, a.x, height);
    if (drawing.type === 'trend') line(a.x, a.y, b.x, b.y);
    if (drawing.type === 'ray' || drawing.type === 'extended') {
      const segment = clippedLine(a, b, width, height, drawing.type === 'ray');
      if (segment) line(segment[0].x, segment[0].y, segment[1].x, segment[1].y);
    }
    if (drawing.type === 'rectangle') { ctx.fillStyle = '#748da62a'; ctx.fillRect(a.x, a.y, b.x - a.x, b.y - a.y); ctx.strokeRect(a.x, a.y, b.x - a.x, b.y - a.y); }
    if (drawing.type === 'fib') {
      ctx.font = '10px sans-serif'; ctx.fillStyle = '#394c65';
      for (const ratio of [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1]) {
        const y = a.y + (b.y - a.y) * ratio; line(a.x, y, b.x, y); ctx.fillText(String(ratio), Math.min(a.x, b.x) + 3, y - 3);
      }
    }
    if (drawing.type === 'long' || drawing.type === 'short') {
      const left = Math.min(a.x, b.x), w = Math.abs(b.x - a.x);
      const alpha = (Number.isFinite(drawing.opacity) && drawing.opacity >= 0 && drawing.opacity <= 100 ? drawing.opacity : 80) / 100;
      ctx.fillStyle = `rgba(217,217,217,${alpha})`; ctx.fillRect(left, Math.min(a.y, c.y), w, Math.abs(c.y - a.y));
      ctx.fillStyle = `rgba(183,183,183,${alpha})`; ctx.fillRect(left, Math.min(a.y, b.y), w, Math.abs(b.y - a.y));
      ctx.strokeStyle = '#a4a4a4'; ctx.lineWidth = 1;
      line(left, a.y, left + w, a.y);
      line(left, b.y, left + w, b.y);
      line(left, c.y, left + w, c.y);
      if (drawing === selected) {
        const [entry, stop, target] = drawing.points.map(p => p.price);
        const risk = Math.abs(entry - stop), reward = Math.abs(target - entry);
        const formatter = series.priceFormatter?.();
        const price = n => formatter ? formatter.format(n) : Number(n.toPrecision(6)).toString();
        const latest = getData()[getData().length - 1]?.close;
        const move = Number.isFinite(latest) ? (latest - entry) * (drawing.type === 'long' ? 1 : -1) : null;
        ctx.font = '12px sans-serif';
        const label = (lines, y) => {
          const labelWidth = Math.max(...lines.map(text => ctx.measureText(text).width)) + 12;
          const labelHeight = lines.length * 15 + 4;
          const x = Math.max(0, Math.min(width - labelWidth, left + (w - labelWidth) / 2));
          const top = Math.max(0, Math.min(height - labelHeight, y));
          ctx.fillStyle = '#999999'; ctx.fillRect(x, top, labelWidth, labelHeight);
          ctx.fillStyle = '#ffffff';
          lines.forEach((text, i) => ctx.fillText(text, x + 6, top + 14 + i * 15));
        };
        label([`Target: ${price(reward)} (${(reward / entry * 100).toFixed(2)}%)`], c.y + (c.y < a.y ? -24 : 5));
        label([`Price move: ${move === null ? '—' : `${move >= 0 ? '+' : '-'}${price(Math.abs(move))}`}`, `Risk/reward ratio: ${risk ? (reward / risk).toFixed(2) : '—'}`], a.y + (drawing.type === 'long' ? 7 : -41));
        label([`Stop: ${price(risk)} (${(risk / entry * 100).toFixed(2)}%)`], b.y + (b.y < a.y ? -24 : 5));
        const handles = positionHandles(xy);
        ctx.fillStyle = '#ffffff'; ctx.strokeStyle = '#2962ff'; ctx.lineWidth = 2;
        for (const [name, handle] of Object.entries(handles)) {
          if (name === 'entry') {
            ctx.beginPath(); ctx.arc(handle.x, handle.y, 7, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
          } else {
            ctx.fillRect(handle.x - 6, handle.y - 6, 12, 12); ctx.strokeRect(handle.x - 6, handle.y - 6, 12, 12);
          }
        }
      }
    }
  }
  function positionHandles([a, b, c]) {
    return {
      entry: { x: a.x, y: a.y }, stop: { x: a.x, y: b.y },
      target: { x: a.x, y: c.y }, width: { x: b.x, y: a.y },
    };
  }
  function newPosition(type, entry, edge) {
    const entryY = series.priceToCoordinate(entry.price);
    if (!Number.isFinite(entryY) || entry.time === edge.time) return null;
    const stop = series.coordinateToPrice(entryY + (type === 'long' ? 40 : -40));
    const target = series.coordinateToPrice(entryY + (type === 'long' ? -40 : 40));
    if (!Number.isFinite(stop) || !Number.isFinite(target) || stop <= 0 || target <= 0) return null;
    const result = [entry, { time: edge.time, price: stop }, { time: edge.time, price: target }];
    return validPosition(type, result) ? result : null;
  }
  function hitPosition(drawing, x, y) {
    if (!isPosition(drawing) || !visible(drawing)) return null;
    const xy = drawing.points.map(coordinate);
    if (xy.some(p => !p)) return null;
    if (drawing === selected) {
      for (const [name, handle] of Object.entries(positionHandles(xy))) {
        if (Math.hypot(x - handle.x, y - handle.y) <= 8) return name;
      }
    }
    const [a, b, c] = xy;
    return x >= Math.min(a.x, b.x) - 5 && x <= Math.max(a.x, b.x) + 5 &&
      y >= Math.min(a.y, b.y, c.y) - 5 && y <= Math.max(a.y, b.y, c.y) + 5 ? 'move' : null;
  }
  function positionAt(event) {
    const rect = canvas.getBoundingClientRect(), x = event.clientX - rect.left, y = event.clientY - rect.top;
    for (let i = drawings.length - 1; i >= 0; i--) {
      const mode = hitPosition(drawings[i], x, y);
      if (mode) return { drawing: drawings[i], mode };
    }
    return null;
  }
  function drawingAt(event) {
    const rect = canvas.getBoundingClientRect(), x = event.clientX - rect.left, y = event.clientY - rect.top;
    const distance = (a, b) => {
      const dx = b.x - a.x, dy = b.y - a.y, length = dx * dx + dy * dy;
      const t = length ? Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / length)) : 0;
      return Math.hypot(x - a.x - t * dx, y - a.y - t * dy);
    };
    for (let i = drawings.length - 1; i >= 0; i--) {
      const drawing = drawings[i];
      if (isPosition(drawing) || !visible(drawing)) continue;
      const xy = drawing.points.map(coordinate);
      if (xy.some(p => !p)) continue;
      const [a, b] = xy;
      if (drawing === selected && xy.length > 1) {
        const index = xy.findIndex(p => Math.hypot(x - p.x, y - p.y) <= 8);
        if (index >= 0) return { drawing, mode: 'point', index };
      }
      const hit = drawing.type === 'horizontal' ? Math.abs(y - a.y) <= 6 :
        drawing.type === 'horizontalRay' ? x >= a.x - 6 && Math.abs(y - a.y) <= 6 :
        drawing.type === 'vertical' ? Math.abs(x - a.x) <= 6 :
        drawing.type === 'trend' ? distance(a, b) <= 6 :
        drawing.type === 'ray' || drawing.type === 'extended' ? (() => {
          const segment = clippedLine(a, b, rect.width, rect.height, drawing.type === 'ray');
          return segment && distance(segment[0], segment[1]) <= 6;
        })() :
        drawing.type === 'rectangle' ? x >= Math.min(a.x, b.x) - 5 && x <= Math.max(a.x, b.x) + 5 && y >= Math.min(a.y, b.y) - 5 && y <= Math.max(a.y, b.y) + 5 :
        drawing.type === 'fib' && x >= Math.min(a.x, b.x) - 5 && x <= Math.max(a.x, b.x) + 5 && [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1].some(ratio => Math.abs(y - (a.y + (b.y - a.y) * ratio)) <= 6);
      if (hit) return { drawing, mode: 'move' };
    }
    return null;
  }
  function updateDrag(event) {
    if (!drag || event.pointerId !== drag.pointerId) return;
    if (!visible(drag.drawing)) { cancelDrag(); selected = null; draw(); return; }
    const p = point(event);
    if (!p) return;
    const next = drag.original.map(item => ({ ...item }));
    const deltaPrice = p.price - drag.start.price, deltaTime = p.time - drag.start.time;
    if (drag.mode === 'move') {
      for (const item of next) {
        if (drag.drawing.type !== 'vertical') item.price += deltaPrice;
        if (drag.drawing.type !== 'horizontal') item.time += deltaTime;
      }
    } else if (drag.mode === 'point') {
      next[drag.index].time += deltaTime;
      next[drag.index].price = snapPrice(next[drag.index].price + deltaPrice, next[drag.index].time, event.ctrlKey || event.metaKey);
    } else if (drag.mode === 'width') {
      next[1].time += deltaTime;
    } else {
      const index = { entry: 0, stop: 1, target: 2 }[drag.mode];
      next[index].price = snapPrice(next[index].price + deltaPrice, next[0].time, event.ctrlKey || event.metaKey);
    }
    if (next.some(item => item.price <= 0 || item.time < getData()[0].time) ||
        (isPosition(drag.drawing) && ((next[1].time - next[0].time) * (drag.original[1].time - drag.original[0].time) <= 0 ||
        !validPosition(drag.drawing.type, next)))) return;
    drag.drawing.points = next;
    scheduleDraw();
  }
  function scheduleDraw() {
    if (drawPending) return;
    if (typeof requestAnimationFrame !== 'function') { draw(); return; }
    drawPending = true;
    requestAnimationFrame(() => { drawPending = false; draw(); });
  }
  function draw() {
    const rect = canvas.getBoundingClientRect(), ratio = window.devicePixelRatio || 1;
    const width = Math.round(rect.width * ratio), height = Math.round(rect.height * ratio);
    if (canvas.width !== width || canvas.height !== height) { canvas.width = width; canvas.height = height; }
    const ctx = canvas.getContext('2d'); ctx.setTransform(ratio, 0, 0, ratio, 0, 0); ctx.clearRect(0, 0, rect.width, rect.height);
    for (const item of drawings) render(ctx, item, rect.width, rect.height);
    if (selected && !isPosition(selected) && visible(selected)) {
      ctx.fillStyle = '#fff'; ctx.strokeStyle = '#376ed0'; ctx.lineWidth = 2;
      for (const p of selected.points.map(coordinate).filter(Boolean)) {
        ctx.beginPath(); ctx.arc(p.x, p.y, 4, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      }
    }
    if (remove) remove.disabled = !selected || !visible(selected);
    if (opacityControl) {
      opacityControl.hidden = !isPosition(selected) || !visible(selected);
      if (!opacityControl.hidden) {
        const value = Number.isFinite(selected.opacity) && selected.opacity >= 0 && selected.opacity <= 100 ? selected.opacity : 80;
        opacity.value = String(value);
        opacityValue.textContent = `${value}%`;
      }
    }
    if (hover && points.length && isPosition({ type: tool.value })) {
      const preview = newPosition(tool.value, points[0], hover);
      if (preview) render(ctx, { type: tool.value, points: preview, replayCreatedAt: getReplayTime() }, rect.width, rect.height);
    } else if (hover && points.length && creationCount(tool.value) === 2) {
      render(ctx, { type: tool.value, points: [points[0], hover], replayCreatedAt: getReplayTime() }, rect.width, rect.height);
    }
  }
  tool.addEventListener('change', () => {
    cancelDrag(); selected = null;
    surface.style.cursor = '';
    points = []; hover = null; canvas.classList.toggle('active', tool.value !== 'cursor');
    say(tool.value === 'cursor' ? defaultMessage : ['long', 'short'].includes(tool.value) ? 'Click entry, then the right edge. Drag the handles to set stop and target. No orders are placed.' : 'Click the chart to place the drawing. Esc cancels.');
    draw();
  });
  surface.addEventListener('pointerdown', event => {
    if (event.target?.id === 'replay-picker' || tool.value !== 'cursor' || event.button !== 0) return;
    const hit = positionAt(event) || drawingAt(event);
    if (!hit) {
      selected = null; say(defaultMessage);
      draw(); return;
    }
    const start = point(event);
    if (!start) return;
    event.preventDefault(); event.stopPropagation();
    selected = hit.drawing;
    drag = { ...hit, start, original: copyPoints(hit.drawing), pointerId: event.pointerId };
    surface.setPointerCapture(event.pointerId);
    say(isPosition(hit.drawing) ? 'Drag the left handles to adjust entry, stop or target; drag the right handle for width, or the shaded area to move. Esc cancels.' : 'Drag the drawing to move it or its handles to adjust it. Esc cancels; Delete removes it.');
    draw();
  }, true);
  surface.addEventListener('pointermove', event => {
    if (event.target?.id === 'replay-picker' || tool.value !== 'cursor') return;
    if (drag) { event.preventDefault(); event.stopPropagation(); updateDrag(event); return; }
    const hit = positionAt(event) || drawingAt(event);
    surface.style.cursor = hit ? (hit.mode === 'width' ? 'ew-resize' : hit.mode === 'move' ? 'move' : hit.mode === 'point' ? 'crosshair' : 'ns-resize') : '';
  }, true);
  surface.addEventListener('pointerup', event => {
    if (!drag || event.pointerId !== drag.pointerId) return;
    event.preventDefault(); event.stopPropagation();
    updateDrag(event);
    if (drag) { drag = null; save(); }
    draw();
  }, true);
  surface.addEventListener('pointercancel', event => {
    if (!drag || event.pointerId !== drag.pointerId) return;
    cancelDrag(); draw();
  }, true);
  surface.addEventListener('lostpointercapture', event => {
    if (!drag || event.pointerId !== drag.pointerId) return;
    cancelDrag(); draw();
  });
  canvas.addEventListener('pointermove', event => { if (points.length) { hover = point(event, true); scheduleDraw(); } });
  canvas.addEventListener('pointerdown', event => {
    if (event.button !== 0 || !pointCounts[tool.value]) return;
    const p = point(event, true);
    if (!p) { say('Choose a price within the chart.'); return; }
    points.push(p);
    if (points.length === creationCount(tool.value)) {
      if (['trend', 'ray', 'extended'].includes(tool.value) && points[0].time === points[1].time && points[0].price === points[1].price) {
        points.pop(); say('Choose a different second point.'); draw(); return;
      }
      if (isPosition({ type: tool.value })) {
        const position = newPosition(tool.value, points[0], points[1]);
        if (!position) { points.pop(); say('Choose a different bar for the right edge and a valid price range.'); draw(); return; }
        points = position;
      }
      const replayCreatedAt = getReplayTime();
      const created = replayCreatedAt == null ? { type: tool.value, points } : { type: tool.value, points, replayCreatedAt };
      if (isPosition(created)) created.opacity = opacityDefaults[created.type];
      drawings.push(created); points = []; hover = null; save();
      tool.value = 'cursor'; tool.dispatchEvent(new Event('change'));
      selected = created;
      say(isPosition(created) ? 'Position selected. Drag the handles or shaded area to adjust it; use Delete to remove it.' : 'Drawing selected. Drag it or its handles to adjust it; use Delete to remove it.');
    } else if (isPosition({ type: tool.value })) say('Click a different bar for the right edge; then adjust the stop and target handles.');
    draw();
  });
  undo.addEventListener('click', () => { if (!drawings.length) { say('No drawing to undo.'); return; } cancelDrag(); const removed = drawings.pop(); if (selected === removed) selected = null; save(); draw(); });
  function deleteSelected() {
    if (!selected || !visible(selected)) return;
    cancelDrag();
    drawings = drawings.filter(item => item !== selected);
    selected = null; save(); say('Drawing deleted.'); draw();
  }
  remove?.addEventListener('click', deleteSelected);
  document.addEventListener('keydown', event => {
    if ((event.key === 'Delete' || event.key === 'Backspace') && !event.target?.closest?.('input, textarea, select, [contenteditable="true"]') && selected && visible(selected)) {
      event.preventDefault(); deleteSelected(); return;
    }
    if (event.key !== 'Escape') return;
    if (tool.value !== 'cursor') { tool.value = 'cursor'; tool.dispatchEvent(new Event('change')); }
    else if (drag) { cancelDrag(); say('Adjustment cancelled.'); draw(); }
    else if (selected) { selected = null; say(defaultMessage); draw(); }
  });
  return { setContext, draw };
}
