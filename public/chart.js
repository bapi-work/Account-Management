import { h, s, money, compact, mon } from './ui.js';

function ticks(max) {
  if (max <= 0) return [0, 1];
  const raw = max / 4, p = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map(m => m * p).find(v => v >= raw);
  return Array.from({ length: Math.ceil(max / step - 1e-9) + 1 }, (_, i) => i * step);
}

/** Stacked monthly columns. series: [{ name, color, values: [per month] }] */
export function spendChart(months, series, currency) {
  const wrap = h('div.chart');
  const draw = () => {
    const W = Math.max(320, wrap.clientWidth - 20), H = 260, L = 58, R = 8, T = 12, B = 28;
    const totals = months.map((_, i) => series.reduce((a, x) => a + Math.max(0, x.values[i]), 0));
    const tk = ticks(Math.max(...totals)), top = tk.at(-1);
    const y = v => T + (H - T - B) * (1 - v / top), band = (W - L - R) / months.length, bw = Math.min(24, band * 0.6);
    const every = Math.ceil(44 / band);
    const tip = h('div.tip', { hidden: true });
    const show = i => {
      const rows = series.filter(x => x.values[i]).map(x => h('div', {}, h('i', { style: { background: x.color } }), h('b', {}, money(x.values[i], currency)), h('span', {}, x.name))).reverse();
      const total = series.reduce((a, x) => a + x.values[i], 0);
      tip.replaceChildren(h('span', {}, mon(months[i])), ...rows, ...(rows.length !== 1 ? [h('div', {}, h('i'), h('b', {}, money(total, currency)), h('span', {}, 'Total'))] : []));
      tip.hidden = false;
      const x = L + band * (i + 0.5) + 10;
      if (x > W / 2) Object.assign(tip.style, { left: 'auto', right: `${W - x + band / 2 + 22}px` });
      else Object.assign(tip.style, { right: 'auto', left: `${x + band / 2 + 6}px` });
    };
    const hide = () => { tip.hidden = true; };
    const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, height: H, role: 'group', 'aria-label': 'Invoiced per month by service' },
      tk.map(v => s('g', {}, s('line', { x1: L, x2: W - R, y1: y(v), y2: y(v), stroke: v ? 'var(--grid)' : 'var(--axis)' }), s('text', { x: L - 8, y: y(v) + 4, 'text-anchor': 'end' }, top >= 10000 ? compact(v) : v.toLocaleString()))),
      months.map((m, i) => {
        let base = 0;
        const x = L + band * i + (band - bw) / 2, segs = [];
        const shown = series.filter(q => q.values[i] > 0);
        shown.forEach((q, k) => {
          const y0 = y(base), y1 = y(base += q.values[i]), last = k === shown.length - 1;
          const gap = last ? 0 : 2, hgt = y0 - y1 - gap;
          if (hgt < 0.5) return;
          const t = y1 + gap, r = last ? Math.min(4, hgt) : 0;
          segs.push(s('path', { fill: q.color, d: `M${x},${y0}V${t + r}q0,${-r} ${r},${-r}H${x + bw - r}q${r},0 ${r},${r}V${y0}Z` }));
        });
        return s('g', { class: 'm', tabindex: 0, 'aria-label': `${mon(m)}: ${money(totals[i], currency)}`, onpointerenter: () => show(i), onpointerleave: hide, onfocus: () => show(i), onblur: hide },
          s('rect', { class: 'hit', x: L + band * i, y: T, width: band, height: H - T - B, rx: 4 }), segs,
          (months.length - 1 - i) % every === 0 && s('text', { x: L + band * (i + 0.5), y: H - 8, 'text-anchor': 'middle' }, mon(m, false)));
      }));
    wrap.replaceChildren(svg, tip);
  };
  let width = 0;
  new ResizeObserver(() => { if (wrap.clientWidth && wrap.clientWidth !== width) { width = wrap.clientWidth; draw(); } }).observe(wrap);
  return wrap;
}
