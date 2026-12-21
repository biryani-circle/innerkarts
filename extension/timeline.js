export function timeline(canvas, cursor, run, holds, seek) {
  const ctx = canvas.getContext('2d');
  const left = 54;
  let start = 0, end = Math.max(1, run.duration), width;
  const x = t => left + (t - start) / (end - start) * width;

  function draw() {
    const ratio = devicePixelRatio;
    const w = canvas.clientWidth;
    width = w - left - 12;
    canvas.width = w * ratio;
    canvas.height = canvas.clientHeight * ratio;
    ctx.scale(ratio, ratio);
    ctx.font = '11px monospace';
    ctx.lineWidth = 1;
    ctx.fillStyle = '#2a3926';
    for (const h of holds) {
      if (h.start >= end || h.end <= start) continue;
      const a = x(Math.max(h.start, start));
      ctx.fillRect(a, 8, Math.max(1, x(Math.min(h.end, end)) - a), 158);
    }
    ctx.textAlign = 'right';
    for (const y of [8, 78, 92, 129, 166]) {
      ctx.fillStyle = y === 129 ? '#5c6570' : '#363e48';
      ctx.fillRect(left, y, width, 1);
    }
    const samples = run.samples.filter(s => s.t >= start && s.t <= end);
    for (const [field, color, base, scale] of [['speed', '#c1fa62', 78, 70], ['acceleration', '#69dafa', 129, 37]]) {
      const peak = Math.max(1, ...samples.map(s => Math.abs(s[field])));
      ctx.fillStyle = ctx.strokeStyle = color;
      ctx.fillText(peak, left - 10, base - scale + 5);
      ctx.fillText('0', left - 10, base + 3);
      if (base === 129) ctx.fillText(-peak, left - 10, 167);
      let last = -Infinity;
      ctx.beginPath();
      ctx.lineWidth = 1.6;
      for (const sample of samples) {
        if (sample[field] == null) { last = -Infinity; continue; }
        const y = base - scale * sample[field] / peak;
        if (sample.t - last > 150) ctx.moveTo(x(sample.t), y);
        else ctx.lineTo(x(sample.t), y);
        last = sample.t;
      }
      ctx.stroke();
    }
    ctx.fillStyle = '#a6afbb';
    const steps = Math.max(1, Math.floor(width / 104));
    for (let i = 0; i <= steps; i++) {
      ctx.textAlign = i === steps ? 'right' : i ? 'center' : 'left';
      const t = start + i * (end - start) / steps;
      ctx.fillText((t / 1000).toFixed(2) + 's', x(t), 185);
    }
  }

  function scrub(e) {
    const f = (e.clientX - canvas.getBoundingClientRect().left - left) / width;
    seek(start + Math.min(1, Math.max(0, f)) * (end - start));
  }
  canvas.onpointerdown = e => { canvas.setPointerCapture(e.pointerId); scrub(e); };
  canvas.onpointermove = e => { if (canvas.hasPointerCapture(e.pointerId)) scrub(e); };
  new ResizeObserver(draw).observe(canvas);
  draw();
  return {
    window(a, b) { start = a; end = Math.max(a + 1, b); draw(); },
    update(t) {
      cursor.hidden = t < start || t > end;
      cursor.style.left = x(t) + 'px';
    }
  };
}
