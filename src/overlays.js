export function visibleIndexedItems(items, range) {
  if (!range) return [];
  const first = Math.floor(range.from) - 2, last = Math.ceil(range.to) + 2;
  let low = 0, high = items.length;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (items[mid].index < first) low = mid + 1;
    else high = mid;
  }
  const start = low;
  high = items.length;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (items[mid].index <= last) low = mid + 1;
    else high = mid;
  }
  return items.slice(start, low);
}

export function drawStructureLine(ctx, x1, x2, y, { label, color, width }) {
  if ([x1, x2, y].some(value => value === null)) return;
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.setLineDash([]);
  ctx.beginPath();
  ctx.moveTo(x1, y);
  ctx.lineTo(x2, y);
  ctx.stroke();
  ctx.font = '10px DM Sans';
  ctx.fillStyle = color;
  ctx.fillText(label, (x1 + x2 - ctx.measureText(label).width) / 2, y - 4);
}
