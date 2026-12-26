/* Charts drawn like a paper chart recorder: ruled paper, one ink line, grey shadows for earlier periods, dashes for what is still to come.
   Values go in, SVG text comes out. Touch or drag anywhere on a chart to read it (see the end of this file). */
'use strict';
const DARK = document.documentElement.classList.contains('dark');   // set in index.html; changing it loads the page again
const [INK, SHADOW1, SHADOW2, BLUE, FOURTH, PAPER] = DARK ? ['#efede6', '#8b9094', '#5b6064', '#5fa8dc', '#c9b48c', '#1c1f21'] : ['#18242b', '#8d9ca5', '#b3bfc6', '#1d5f8a', '#8a5a2e', '#fff'];
const nice = m => { const p = Math.pow(10, Math.floor(Math.log10(m || 1))), x = m / p; return (x <= 1 ? 1 : x <= 2 ? 2 : x <= 2.5 ? 2.5 : x <= 5 ? 5 : 10) * p; };
let plots = {};
const digits = (t, x, y, h) => { const m = /viewBox="0 0 ([\d.]+) 38"/.exec(lcd(t)), w = m[1] * h / 38; return lcd(t).replace('<svg class="lcd"', `<svg class="num" x="${x - w}" y="${y - h / 2}" width="${w}" height="${h}"`); };
/* o: id, label, n (slots), x(i) label, every (label step), unit, fmt, from/to, series [{name, v[], kind:'line'|'bar'|'dash'|'area', color}], bands [[a,b,name]], now */
function chart(o) {
  const W = 1000, Hh = o.h || 300, L = 64, R = 18, T = 16, B = 34, all = [];
  o.series.forEach(s => s.v.forEach(v => { if (v != null) all.push(v); }));
  if (!all.length) return `<div class="paper"><p>Nothing recorded yet. This fills in by itself.</p></div>`;
  let lo = o.from != null ? o.from : Math.min(0, ...all), hi = o.to != null ? o.to : Math.max(...all);
  const step = nice((hi - lo) / 4 || 1); lo = Math.floor(lo / step) * step; hi = Math.ceil(hi / step) * step; if (hi === lo) hi = lo + step;
  const bars = o.series.some(s => s.kind === 'bar'), slot = (W - L - R) / (bars ? o.n : Math.max(1, o.n - 1)), X = i => L + (bars ? slot * (i + .5) : slot * i), Y = v => T + (hi - v) / (hi - lo) * (Hh - T - B);
  let g = `<defs><pattern id="seg-${o.id}" width="60" height="11" patternUnits="userSpaceOnUse" y="${Hh - B - 11}"><rect width="60" height="8.4" fill="${INK}"/></pattern><pattern id="dot-${o.id}" width="9" height="9" patternUnits="userSpaceOnUse" x="${L}" y="${Hh - B}"><rect x="1" y="1" width="6.6" height="6.6" rx="1" fill="${INK}"/></pattern></defs>`; const minor = (W - L - R) / 48;
  for (let i = 0; i <= 48; i++) g += `<line class="rule" x1="${L + i * minor}" x2="${L + i * minor}" y1="${T}" y2="${Hh - B}"/>`;
  for (let v = lo; v <= hi + step / 100; v += step / 4) g += `<line class="rule" x1="${L}" x2="${W - R}" y1="${Y(v)}" y2="${Y(v)}"/>`;
  for (let v = lo; v <= hi + step / 100; v += step) g += `<line class="major" x1="${L}" x2="${W - R}" y1="${Y(v)}" y2="${Y(v)}"/>` + digits((Math.abs(v) < step / 100 ? 0 : +v.toFixed(2)) + '', L - 12, Y(v), 19);
  (o.bands || []).forEach(b => { g += `<rect class="band" x="${X(b[0])}" width="${Math.max(3, X(b[1]) - X(b[0]))}" y="${T}" height="${Hh - T - B}"/>`; });
  for (let i = 0; i < o.n; i += o.every) g += `<text x="${X(i)}" y="${Hh - 9}" text-anchor="${!bars && i === 0 ? 'start' : 'middle'}">${o.x(i)}</text>`;
  /* Smooth, but never past the real readings (monotone cubic). */
  const path = v => {
    let d = ''; const runs = []; let run = []; v.forEach((y, i) => { if (y == null) { if (run.length) runs.push(run); run = []; } else run.push([X(i), Y(y)]); }); if (run.length) runs.push(run);
    runs.forEach(p => {
      const n = p.length, k = p.slice(1).map((q, i) => (q[1] - p[i][1]) / (q[0] - p[i][0])), m = p.map((q, i) => i === 0 ? k[0] || 0 : i === n - 1 ? k[n - 2] : k[i - 1] * k[i] <= 0 ? 0 : 2 * k[i - 1] * k[i] / (k[i - 1] + k[i]));
      d += `M${p[0][0].toFixed(1)},${p[0][1].toFixed(1)}`; for (let i = 1; i < n; i++) { const h = (p[i][0] - p[i - 1][0]) / 3; d += `C${[p[i - 1][0] + h, p[i - 1][1] + m[i - 1] * h, p[i][0] - h, p[i][1] - m[i] * h, p[i][0], p[i][1]].map(x => x.toFixed(1)).join(',')}`; }
    }); return d;
  };
  const shadows = o.series.filter(s => s.kind === 'bar').length;
  o.series.forEach(s => {
    if (s.kind === 'bar') {
      const w = Math.min(shadows > 1 ? 34 : 24, slot * (s.wide ? .86 : shadows > 1 ? .46 : .66));
      const seg = !s.wide; if (seg) for (let i = 0; i < o.n; i++) g += `<rect class="unlit" fill="url(#seg-${o.id})" x="${X(i) - w / 2}" width="${w}" y="${T}" height="${Hh - T - B}"/>`;
      s.v.forEach((v, i) => { if (v == null) return; if (seg) { g += `<rect class="lit-seg" fill="url(#seg-${o.id})" x="${X(i) - w / 2}" width="${w}" y="${Math.min(Y(v), Y(0))}" height="${Math.abs(Y(v) - Y(0))}"/>`; return; } const y = Y(Math.max(v, 0)), h = Math.abs(Y(v) - Y(0)), r = Math.min(4, h, w / 2); g += v >= 0 ? `<path fill="${s.color}" d="M${X(i) - w / 2},${Y(0)}v${-(h - r)}q0,${-r} ${r},${-r}h${w - 2 * r}q${r},0 ${r},${r}v${h - r}z"/>` : `<rect fill="${s.color}" x="${X(i) - w / 2}" width="${w}" y="${y}" height="${h}"/>`; });
    } else {
      const d = path(s.v);
      if (s.kind === 'area') { const k = s.v.map((v, i) => v == null ? -1 : i).filter(i => i >= 0); if (k.length) g += `<path class="wash" fill="url(#dot-${o.id})" d="${d}L${X(k[k.length - 1])},${Y(Math.max(lo, Math.min(hi, 0)))}L${X(k[0])},${Y(Math.max(lo, Math.min(hi, 0)))}z"/>`; }
      g += `<path class="${s.kind === 'dash' ? 'dash' : 'ink'}" stroke="${s.color}" d="${d}"/>`;
    }
  });
  if (o.now) g += `<circle cx="${X(o.now[0])}" cy="${Y(o.now[1])}" r="8" fill="${INK}" stroke="${PAPER}" stroke-width="3"/>`;
  plots[o.id] = { o, X, n: o.n, W, L, R };
  const key = o.series.filter(s => s.name).map(s => `<span><i class="${s.kind === 'dash' ? 'k-dash' : s.kind === 'bar' ? 'k-bar' : 'k-line'}" style="color:${s.color}"></i>${s.name}</span>`).join('') + ((o.bands || []).length && o.band ? `<span><i class="k-bar" style="color:${DARK ? '#4a4f53' : '#8fb0c4'}"></i>${o.band}</span>` : '');
  return `<div class="paper"><div class="key">${key}</div><div class="plot" data-plot="${o.id}"><svg viewBox="0 0 ${W} ${Hh}" role="img" aria-label="${o.label}">${g}<line class="cross" x1="0" x2="0" y1="${T}" y2="${Hh - B}" visibility="hidden"/></svg><div class="tip" hidden></div></div>${o.table === 0 ? '' : `<details><summary>Numbers</summary><table><tr><th></th>${o.series.filter(s => s.name).map(s => `<th>${s.name}</th>`).join('')}</tr>${Array.from({ length: o.n }, (_, i) => i).filter(i => o.series.some(s => s.v[i] != null)).map(i => `<tr><td>${(o.full || o.x)(i)}</td>${o.series.filter(s => s.name).map(s => `<td>${s.v[i] == null ? '' : o.fmt ? o.fmt(s.v[i]) : +s.v[i].toFixed(1)}</td>`).join('')}</tr>`).join('')}</table></details>`}</div>`;
}
/* A needle dial, for one live number with a scale. zero marks the point between selling and buying. */
function dial(v, lo, hi, caption, ends) {
  const A = x => (-120 + 240 * (Math.max(lo, Math.min(hi, x)) - lo) / (hi - lo)) * Math.PI / 180, P = (a, r) => [120 + r * Math.sin(a), 118 - r * Math.cos(a)]; let t = '';
  for (let i = 0; i <= 40; i++) { const a = (-120 + i * 6) * Math.PI / 180, b = i % 5 === 0, p = P(a, 100), q = P(a, b ? 82 : 91); t += `<line x1="${p[0]}" y1="${p[1]}" x2="${q[0]}" y2="${q[1]}" stroke-width="${b ? 3 : 1.5}"/>`; if (b && i % 10 === 0) { const w = P(a, 64); t += `<text x="${w[0]}" y="${w[1] + 6}" text-anchor="middle">${+(lo + (hi - lo) * i / 40).toFixed(1)}</text>`; } }
  const n = P(A(v), 88), c = P(A(v) + Math.PI, 20);
  return `<div class="dial"><svg viewBox="0 0 240 196" role="img" aria-label="${caption}"><g stroke="currentColor">${t}</g><line class="needle" x1="${c[0]}" y1="${c[1]}" x2="${n[0]}" y2="${n[1]}"/><circle cx="120" cy="118" r="9"/><text x="30" y="192">${ends[0]}</text><text x="210" y="192" text-anchor="end">${ends[1]}</text></svg></div>`;
}
function readChart(e) {
  const box = e.target.closest && e.target.closest('[data-plot]'); if (!box) return; const p = plots[box.dataset.plot]; if (!p) return;
  const r = box.getBoundingClientRect(), x = (e.clientX - r.left) / r.width * p.W; let i = 0, best = 1e9; for (let k = 0; k < p.n; k++) { const d = Math.abs(p.X(k) - x); if (d < best) { best = d; i = k; } }
  const o = p.o, f = v => (o.fmt ? o.fmt(v) : +v.toFixed(1)) + (o.unit ? ' ' + o.unit : ''), rows = o.series.filter(s => s.name && s.v[i] != null).map(s => `<div><i class="k-line" style="color:${s.color}"></i><b>${f(s.v[i])}</b> ${s.name}</div>`).join('');
  const tip = box.querySelector('.tip'), c = box.querySelector('.cross'); if (!rows) return;
  c.setAttribute('x1', p.X(i)); c.setAttribute('x2', p.X(i)); c.setAttribute('visibility', 'visible'); tip.innerHTML = `<div>${(o.full || o.x)(i)}</div>${rows}`; tip.hidden = false;
  const left = p.X(i) / p.W * r.width; tip.style.left = Math.max(0, Math.min(r.width - tip.offsetWidth, left + (left > r.width / 2 ? -tip.offsetWidth - 14 : 14))) + 'px';
}
document.addEventListener('pointerdown', readChart); document.addEventListener('pointermove', readChart);

/* LCD dot matrix for the small graphs. cols: one entry per column, each a list of [height 0 to 1, shade 0 to 3], drawn bottom up; ghost: a lighter line of dots behind. */
const SHADE = ['1', '.62', '.36', '.18'];
function matrix(cols, rows, ghost, now) {
  const C = 7, n = cols.length, out = ['', '', '', ''], cell = (x, y) => `M${x * C} ${(rows - 1 - y) * C}h5.8v5.8h-5.8z`; let off = '', gh = '';
  cols.forEach((parts, x) => {
    let y = 0, sum = 0; (parts || []).forEach(p => { sum += p[0]; const to = Math.min(rows, Math.round(sum * rows)); for (; y < to; y++) out[p[1]] += cell(x, y); });
    const g = ghost && ghost[x] != null ? Math.min(rows, Math.round(ghost[x] * rows)) : 0; for (let k = y; k < rows; k++) if (k < g) gh += cell(x, k); else off += cell(x, k);
  });
  return `<svg class="matrix" viewBox="0 0 ${n * C} ${rows * C}" aria-hidden="true"><path class="un" d="${off}"/><path class="gh" d="${gh}"/>${out.map((d, i) => d ? `<path fill-opacity="${SHADE[i]}" d="${d}"/>` : '').join('')}${now == null ? '' : `<path class="now" d="M${now * C - .6} 0v${rows * C}"/>`}</svg>`;
}
/* One dark run of values over a lighter one, on the same scale. */
function spark(v, ghost, rows, o) {
  o = o || {}; const all = v.concat(ghost || []).filter(x => x != null); if (all.length < 2) return ''; let lo = o.lo == null ? Math.min(...all) : o.lo, hi = Math.max(...all, o.hi == null ? -1e9 : o.hi); if (hi - lo < (o.min || .01)) { const m = (hi + lo) / 2, h = (o.min || .01) / 2; if (o.lo == null) lo = m - h; hi = o.lo == null ? m + h : lo + (o.min || .01); }
  const f = x => x == null ? null : Math.max(0, (x - lo) / (hi - lo)) * (1 - 1 / rows) + (x > lo || o.lo == null ? 1 / rows : 0);
  return matrix(v.map(x => x == null ? [] : [[f(x), 0]]), rows, ghost && ghost.map(f), o.now);
}
