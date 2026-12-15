/* Ovary Atlas Explorer
 * A plain ES module with no framework and no chart library. It reads the files that
 * pipeline/build_data.py writes to site/data/ and draws every chart as inline SVG.
 */

const DATA = new URL('../../data/', import.meta.url);
const PERMUTATIONS = 9999;
const SEED = 20261212;

/* ------------------------------------------------------------------ DOM helpers */
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
const SVG_NS = 'http://www.w3.org/2000/svg';

function setAttrs(node, attrs) {
  if (!attrs) return node;
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'text') node.textContent = v;
    else if (k === 'class') node.setAttribute('class', v);
    else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, v === true ? '' : String(v));
  }
  return node;
}
function addKids(node, kids) {
  for (const k of kids.flat(Infinity)) {
    if (k == null || k === false || k === '') continue;
    node.append(k instanceof Node ? k : String(k));
  }
  return node;
}
function h(tag, attrs, ...kids) { return addKids(setAttrs(document.createElement(tag), attrs), kids); }
function sv(tag, attrs, ...kids) { return addKids(setAttrs(document.createElementNS(SVG_NS, tag), attrs), kids); }

let uidCount = 0;
const uid = (p = 'u') => `${p}-${++uidCount}`;

const ICONS = {
  table: 'M2.5 3.5h11v9h-11zM2.5 6.5h11M2.5 9.5h11M6.5 6.5v6',
  download: 'M8 2.5v7.5M4.75 7 8 10.25 11.25 7M3 13.5h10',
  flag: 'M4 14V2.5M4 3h7.5l-2 3 2 3H4',
  retry: 'M13 8a5 5 0 1 1-1.6-3.7M13 2.5v3h-3',
};
function icon(name) {
  return sv('svg', { width: 16, height: 16, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.5, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true', focusable: 'false' },
    sv('path', { d: ICONS[name] }));
}

/* ------------------------------------------------------------------ formatting */
const NF = new Intl.NumberFormat('en-US');
const MINUS = '−';
const fmtInt = n => (Number.isFinite(n) ? NF.format(Math.round(n)) : '–');
function fmtNum(x, d = 2) {
  if (!Number.isFinite(x)) return '–';
  const t = Math.abs(x).toFixed(d);
  return (x < 0 && Number(t) !== 0 ? MINUS : '') + t;
}
function fmtPct(x, d) {
  if (!Number.isFinite(x)) return '–';
  const v = x * 100;
  if (v === 0) return '0%';
  const dd = d ?? (v < 10 ? 1 : 0);
  const out = v.toFixed(dd);
  if (Number(out) === 0) return `<${(1 / 10 ** dd).toFixed(dd)}%`;
  return `${out}%`;
}
function fmtP(p) {
  if (!Number.isFinite(p)) return '–';
  if (p < 0.001) return '< 0.001';
  return p < 0.1 ? p.toFixed(3) : p.toFixed(2);
}
const SUP = { '-': '⁻', 0: '⁰', 1: '¹', 2: '²', 3: '³', 4: '⁴', 5: '⁵', 6: '⁶', 7: '⁷', 8: '⁸', 9: '⁹' };
function fmtSci(x) {
  if (!Number.isFinite(x)) return '–';
  if (x === 0) return '0';
  if (x >= 0.001) return String(Number(x.toPrecision(2)));
  const [m, e] = x.toExponential(1).split('e');
  return `${m} × 10${String(Number(e)).replace(/./g, c => SUP[c] ?? c)}`;
}
function fmtTPM(t) {
  if (!Number.isFinite(t)) return '–';
  if (t >= 100) return fmtInt(t);
  if (t >= 10) return t.toFixed(1);
  if (t >= 1) return t.toFixed(2);
  return t === 0 ? '0' : t.toFixed(3);
}
const fmtTick = v => String(Number(v.toFixed(2)));
const plural = (n, one, many = `${one}s`) => `${fmtInt(n)} ${n === 1 ? one : many}`;
const decadeLabel = d => String(d).replace('-', '–');
const lowerFirst = t => (t ? t.charAt(0).toLowerCase() + t.slice(1) : t);
const NUMBER_WORDS = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
const numberWord = n => NUMBER_WORDS[n] ?? fmtInt(n);

/* ------------------------------------------------------------------ statistics */
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function ranks(values) {
  const idx = values.map((_, i) => i).sort((a, b) => values[a] - values[b]);
  const out = new Array(values.length);
  for (let i = 0; i < idx.length;) {
    let j = i;
    while (j + 1 < idx.length && values[idx[j + 1]] === values[idx[i]]) j++;
    const r = (i + j) / 2 + 1;
    for (let k = i; k <= j; k++) out[idx[k]] = r;
    i = j + 1;
  }
  return out;
}
function median(values) {
  const v = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!v.length) return NaN;
  const m = v.length >> 1;
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
}
/**
 * Spearman-type rank correlation inside each group of donors that share a study and an assay, pooled over groups,
 * with a two-sided permutation p value (fixed seed, so the result never changes). Donors are ranked and shuffled
 * only within their own group, so a gap between two studies or two assays cannot look like ageing. Groups with
 * fewer than three donors, or where x or y never varies, carry no information and are left out.
 */
function withinGroupTrend(x, y, donors, seed) {
  const groups = donors.map(d => JSON.stringify([d.study, d.assay]));
  const sets = [];
  for (const id of new Set(groups)) {
    const idx = groups.flatMap((v, i) => (v === id ? [i] : []));
    const n = idx.length;
    if (n < 3) continue;
    const centred = values => ranks(values).map(r => (r - (n + 1) / 2) / (n + 1));
    const a = centred(idx.map(i => x[i])), b = centred(idx.map(i => y[i]));
    if (a.some(v => v !== 0)) sets.push({ a, b, study: donors[idx[0]].study, flat: b.every(v => v === 0) });
  }
  const used = sets.filter(q => !q.flat);
  const count = list => list.reduce((t, q) => t + q.a.length, 0);
  const n = count(used);
  if (!n && count(sets) >= 5) return { rho: NaN, p: NaN, n: count(sets), flat: true };
  if (n < 5) return { rho: NaN, p: NaN, n };
  const size = k => Math.sqrt(used.reduce((t, q) => t + q[k].reduce((u, v) => u + v * v, 0), 0));
  const norm = size('a') * size('b');
  const corr = () => used.reduce((t, q) => t + q.a.reduce((u, v, i) => u + v * q.b[i], 0), 0) / norm;
  const rho = corr();
  const target = Math.abs(rho) - 1e-12;
  const rnd = mulberry32(seed);
  let hits = 0;
  for (let k = 0; k < PERMUTATIONS; k++) {
    for (const { b } of used) {
      for (let i = b.length - 1; i > 0; i--) {
        const j = Math.floor(rnd() * (i + 1));
        const t = b[i]; b[i] = b[j]; b[j] = t;
      }
    }
    if (Math.abs(corr()) >= target) hits++;
  }
  return { rho, p: (hits + 1) / (PERMUTATIONS + 1), n, studies: new Set(used.map(q => q.study)).size };
}
function niceMax(v) {
  if (!(v > 0)) return 1;
  const e = 10 ** Math.floor(Math.log10(v));
  const f = v / e;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * e;
}
const seqClass = t => `seq-${Math.min(5, Math.max(1, Math.floor((Number.isFinite(t) ? t : 0) * 5) + 1))}`;

/* ------------------------------------------------------------------ data loading */
const jsonCache = new Map();
function loadJSON(name) {
  if (!jsonCache.has(name)) {
    const p = fetch(new URL(name, DATA)).then(r => {
      if (!r.ok) throw new Error(`${name} returned HTTP ${r.status}`);
      return r.json();
    });
    p.catch(() => jsonCache.delete(name));
    jsonCache.set(name, p);
  }
  return jsonCache.get(name);
}
async function gunzip(bytes) {
  if (typeof DecompressionStream === 'undefined') throw new Error('This browser cannot unpack the gene files; please use a current version of Chrome, Edge, Firefox or Safari');
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}
function fnv1a(text) {
  let hsh = 0x811c9dc5;
  for (const b of new TextEncoder().encode(text.toUpperCase())) {
    hsh ^= b;
    hsh = Math.imul(hsh, 0x01000193) >>> 0;
  }
  return hsh >>> 0;
}
const shards = new Map();
function loadShard(name) {
  if (!shards.has(name)) {
    const p = (async () => {
      const res = await fetch(new URL(`genes/${name}.bin`, DATA));
      if (!res.ok) throw new Error(`Gene file ${name}.bin returned HTTP ${res.status}`);
      let buf = new Uint8Array(await res.arrayBuffer());
      if (buf[0] === 0x1f && buf[1] === 0x8b) buf = await gunzip(buf);
      const len = new DataView(buf.buffer, buf.byteOffset, buf.byteLength).getUint32(0, true);
      const header = JSON.parse(new TextDecoder().decode(buf.subarray(4, 4 + len)));
      return { header, payload: buf.subarray(4 + len), index: new Map(header.genes.map(g => [g.s.toUpperCase(), g])) };
    })();
    p.catch(() => shards.delete(name));
    shards.set(name, p);
  }
  return shards.get(name);
}
function decodeGene(shard, meta) {
  const { C, S: NS } = shard.header;
  const p = shard.payload;
  let o = meta.o;
  const mean = new Float64Array(C), frac = new Float64Array(C), bulk = new Float64Array(NS);
  for (let i = 0; i < C; i++) { const v = p[o + i] * 256 + p[o + C + i]; mean[i] = v === 65535 ? NaN : (v / 65534) * meta.m; }
  o += 2 * C;
  for (let j = 0; j < NS; j++) { const v = p[o + j] * 256 + p[o + NS + j]; bulk[j] = v === 65535 ? NaN : (v / 65534) * meta.b; }
  o += 2 * NS;
  for (let i = 0; i < C; i++) { const v = p[o + i]; frac[i] = v === 255 ? NaN : v / 254; }
  return { s: meta.s, e: meta.e, r: meta.r, p: meta.p, q: meta.q, t: meta.t, mean, frac, bulk };
}
const geneCache = new Map();
function getGene(symbol) {
  const key = String(symbol).trim().toUpperCase();
  if (!geneCache.has(key)) {
    const p = (async () => {
      try {
        const f = await loadShard('featured');
        const meta = f.index.get(key);
        if (meta) return decodeGene(f, meta);
      } catch { /* the gene's own shard below is the fallback */ }
      const sh = await loadShard(String(fnv1a(key) % S.manifest.n_shards).padStart(3, '0'));
      const meta = sh.index.get(key);
      return meta ? decodeGene(sh, meta) : null;
    })();
    p.catch(() => geneCache.delete(key));
    geneCache.set(key, p);
  }
  return geneCache.get(key);
}
let geneListPromise = null;
function geneList() {
  if (!geneListPromise) {
    geneListPromise = loadJSON('gene_list.json').then(list => ({ list, upper: list.map(s => s.toUpperCase()) }));
    geneListPromise.catch(() => { geneListPromise = null; });
  }
  return geneListPromise;
}

/* ------------------------------------------------------------------ store */
const S = {};
function buildStore(manifest, donors) {
  S.manifest = manifest;
  S.minCells = manifest.min_cells || 10;
  S.ageGroups = manifest.age_groups;
  S.ageById = new Map(S.ageGroups.map(g => [g.id, g]));
  S.ageIndex = new Map(S.ageGroups.map((g, i) => [g.id, i]));
  S.lineages = manifest.lineages;
  S.lineageIds = S.lineages.map(l => l.id);
  S.lineageById = new Map(S.lineages.map(l => [l.id, l]));
  S.studies = manifest.studies;
  S.studyById = new Map(S.studies.map(s => [s.id, s]));
  S.donors = donors;
  S.donorById = new Map(donors.map(d => [d.id, d]));
  S.combos = manifest.combos.map(([donorId, lineage, n]) => ({ donor: S.donorById.get(donorId), lineage, n })).filter(c => c.donor);
  S.comboIndex = new Map(manifest.combos.map(([donorId, lineage], i) => [`${donorId}|${lineage}`, i]));
  S.hormones = manifest.hormones;
  S.hormoneIds = S.hormones.map(x => x.id);
  S.decades = manifest.gtex_decades;
  S.gtexSamples = manifest.gtex_samples;
  S.features = manifest.gtex.pathology_features;
  S.featureIds = S.features.map(f => f.id);
}
const stageLabel = g => g.short;
const stageLong = id => S.ageById.get(id)?.label ?? id;
const inStudy = d => state.study === 'all' || d.study === state.study;
const studyShort = id => S.studyById.get(id)?.short ?? id;
function ageKey(d) {
  if (d.age_group === 'fetal') return -100 + (Number.isFinite(d.age_weeks) ? d.age_weeks : 0);
  if (Number.isFinite(d.age_years)) return d.age_years;
  return 1000;
}
const shareOf = (d, lin) => (d.n_cells > 0 ? (d.composition[lin] ?? 0) / d.n_cells : NaN);
const profileWord = d => (d.profile === 'nuclei' ? 'nuclei' : 'cells');

/* ------------------------------------------------------------------ URL state */
const TABS = ['overview', 'cells', 'genes', 'hormones', 'donors', 'histology', 'about'];
const TAB_TITLES = { overview: 'Overview', cells: 'Cell types', genes: 'Genes', hormones: 'Hormones', donors: 'Donors', histology: 'Histology', about: 'About' };
const DEFAULTS = Object.freeze({
  tab: 'overview', study: 'all', gene: 'AMH', lineage: 'granulosa', hormone: 'estradiol',
  sort: 'age', dir: 'asc', q: '', flagged: '0',
  feature: 'all', decade: 'all', review: '0', hq: '', hsort: 'decade', hdir: 'asc',
  tables: '',
});
const NAV_RESET = ['study', 'q', 'flagged', 'feature', 'decade', 'review', 'hq'];
const SAMPLE_SORTS = ['sample', 'decade', 'z', 'rin', 'ischemic', 'autolysis'];
let state = { ...DEFAULTS };

function readURL() {
  const p = new URLSearchParams(location.search);
  const st = { ...DEFAULTS };
  for (const k of Object.keys(DEFAULTS)) if (p.has(k)) st[k] = String(p.get(k)).slice(0, 80);
  return st;
}
function sanitize(st) {
  if (!TABS.includes(st.tab)) st.tab = DEFAULTS.tab;
  if (st.study !== 'all' && !S.studyById.has(st.study)) st.study = 'all';
  if (!S.lineageIds.includes(st.lineage)) st.lineage = S.lineageIds.includes(DEFAULTS.lineage) ? DEFAULTS.lineage : S.lineageIds[0];
  if (!S.hormoneIds.includes(st.hormone)) st.hormone = S.hormoneIds[0];
  if (!['donor', 'age', 'stage', 'profile', 'assay', 'cells', 'mix', ...S.lineageIds].includes(st.sort)) st.sort = 'age';
  if (!SAMPLE_SORTS.includes(st.hsort)) st.hsort = 'decade';
  if (st.dir !== 'desc') st.dir = 'asc';
  if (st.hdir !== 'desc') st.hdir = 'asc';
  st.flagged = st.flagged === '1' ? '1' : '0';
  st.review = st.review === '1' ? '1' : '0';
  if (st.feature !== 'all' && !S.featureIds.includes(st.feature)) st.feature = 'all';
  if (st.decade !== 'all' && !S.decades.includes(st.decade)) st.decade = 'all';
  st.gene = String(st.gene || '').trim().replace(/[^\w.\-@/:]/g, '').slice(0, 40) || DEFAULTS.gene;
  return st;
}
function writeURL(push) {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(state)) if (v !== DEFAULTS[k] && v !== '') p.set(k, v);
  const qs = p.toString();
  const url = `${location.pathname}${qs ? `?${qs}` : ''}`;
  if (url === `${location.pathname}${location.search}` && !location.hash) return;
  try { history[push ? 'pushState' : 'replaceState'](null, '', url); } catch { /* sandboxed frames may refuse; state still works */ }
}
function setState(patch, opts = {}) {
  const prev = state;
  state = sanitize({ ...state, ...patch });
  const changed = Object.keys(state).some(k => state[k] !== prev[k]);
  if (!changed && !opts.force) return;
  writeURL(Boolean(opts.push) && (state.tab !== prev.tab || state.gene !== prev.gene));
  update(prev);
}
const tablesOn = () => new Set(state.tables.split(',').filter(Boolean));
const tableOn = id => tablesOn().has(id);
function toggleTable(id) {
  const set = tablesOn();
  if (set.has(id)) set.delete(id); else set.add(id);
  setState({ tables: [...set].sort().join(',') });
}

/* ------------------------------------------------------------------ announcer, tooltip */
function announce(text) {
  const live = $('#live');
  if (!live) return;
  live.textContent = '';
  requestAnimationFrame(() => { live.textContent = text; });
}
const Tip = {
  get el() { return $('#tooltip'); },
  show(tip, svg, mk) {
    const el = this.el;
    if (!el || !tip) return;
    el.replaceChildren(h('strong', null, tip.head), ...(tip.lines || []).filter(Boolean).map(l => h('span', null, l)));
    el.hidden = false;
    const r = svg.getBoundingClientRect();
    const k = r.width / (svg.viewBox.baseVal?.width || r.width);
    const px = r.left + (mk.box ? mk.box.x + mk.box.w / 2 : mk.x) * k;
    const py = r.top + (mk.box ? mk.box.y : mk.y - (mk.r || 4)) * k;
    const tw = el.offsetWidth, th = el.offsetHeight;
    let left = px + 14, top = py - th - 10;
    if (left + tw > window.innerWidth - 8) left = px - tw - 14;
    if (left < 8) left = 8;
    if (top < 8) top = py + 24;
    el.style.left = `${Math.round(left)}px`;
    el.style.top = `${Math.round(top)}px`;
  },
  hide() { const el = this.el; if (el) el.hidden = true; },
};
const tipText = tip => [tip.head, ...(tip.lines || [])].filter(Boolean).join('. ');

/** Pointer and keyboard reading for any chart: nearest mark under the pointer, arrow keys between marks. */
function interactive(svg, marks, { key, label, grid = false, onSelect = null }) {
  svg.setAttribute('tabindex', '0');
  svg.setAttribute('role', 'group');
  svg.setAttribute('aria-roledescription', 'chart');
  svg.setAttribute('aria-label', marks.length ? `${label}. Use the arrow keys to read each point${onSelect ? ', and Enter to select it' : ''}.` : label);
  svg.dataset.focusKey = key;
  if (onSelect) svg.classList.add('is-selectable');
  const ringC = sv('circle', { class: 'focus-ring', visibility: 'hidden', r: 0, cx: 0, cy: 0 });
  const ringR = sv('rect', { class: 'focus-ring', visibility: 'hidden', rx: 4, x: 0, y: 0, width: 0, height: 0 });
  svg.append(ringC, ringR);
  const cellIndex = new Map(marks.map((m, i) => [`${m.row}|${m.col}`, i]));
  let active = -1;
  const show = (i, fromKeys) => {
    const mk = marks[i];
    if (!mk) return;
    active = i;
    svg.dataset.activeIndex = String(i);
    if (mk.box) {
      const b = mk.box;
      setAttrs(ringR, { x: b.x - 3, y: b.y - 3, width: b.w + 6, height: b.h + 6, visibility: 'visible' });
      ringC.setAttribute('visibility', 'hidden');
    } else {
      setAttrs(ringC, { cx: mk.x, cy: mk.y, r: (mk.ring || mk.r || 5) + 3, visibility: 'visible' });
      ringR.setAttribute('visibility', 'hidden');
    }
    Tip.show(mk.tip, svg, mk);
    if (fromKeys) announce(mk.say || tipText(mk.tip));
  };
  const hide = () => {
    ringC.setAttribute('visibility', 'hidden');
    ringR.setAttribute('visibility', 'hidden');
    Tip.hide();
  };
  const local = e => {
    const r = svg.getBoundingClientRect();
    const k = (svg.viewBox.baseVal?.width || r.width) / r.width;
    return { x: (e.clientX - r.left) * k, y: (e.clientY - r.top) * k };
  };
  const nearest = (pt, max = 24) => {
    let best = -1, bd = max;
    marks.forEach((mk, i) => {
      let d;
      if (mk.box) {
        const b = mk.box;
        d = Math.hypot(Math.max(b.x - pt.x, 0, pt.x - (b.x + b.w)), Math.max(b.y - pt.y, 0, pt.y - (b.y + b.h)));
      } else d = Math.max(0, Math.hypot(mk.x - pt.x, mk.y - pt.y) - (mk.r || 0));
      if (d < bd) { bd = d; best = i; }
    });
    return best;
  };
  svg.addEventListener('pointermove', e => {
    const i = nearest(local(e));
    svg.classList.toggle('is-over', i >= 0);
    if (i >= 0) { if (i !== active || Tip.el.hidden) show(i, false); } else { active = -1; hide(); }
  });
  svg.addEventListener('pointerleave', () => { svg.classList.remove('is-over'); hide(); });
  if (onSelect) svg.addEventListener('click', e => { const i = nearest(local(e)); if (i >= 0) onSelect(marks[i], i); });
  svg.addEventListener('focus', () => { if (marks.length && svg.matches(':focus-visible')) show(active >= 0 ? active : 0, true); });
  svg.addEventListener('blur', hide);
  svg.addEventListener('keydown', e => {
    if (!marks.length) return;
    let i = active < 0 ? 0 : active;
    const mk = marks[i];
    const step = (dr, dc) => {
      if (!grid) return Math.max(0, Math.min(marks.length - 1, i + (dr || dc)));
      const j = cellIndex.get(`${mk.row + dr}|${mk.col + dc}`);
      return j ?? i;
    };
    switch (e.key) {
      case 'ArrowRight': i = step(0, 1); break;
      case 'ArrowLeft': i = step(0, -1); break;
      case 'ArrowDown': i = step(1, 0); break;
      case 'ArrowUp': i = step(-1, 0); break;
      case 'Home': i = 0; break;
      case 'End': i = marks.length - 1; break;
      case 'Enter': case ' ':
        if (onSelect && active >= 0) { e.preventDefault(); onSelect(marks[active], active); }
        return;
      case 'Escape': hide(); return;
      default: return;
    }
    e.preventDefault();
    show(i, true);
  });
  svg._restore = i => show(Math.max(0, Math.min(i, marks.length - 1)), true);
  return svg;
}

/* ------------------------------------------------------------------ region states */
const SKELETON = { table: 'skeleton--table', chart: 'skeleton--chart', multiples: 'skeleton--multiples', text: 'skeleton--text' };
function setLoading(region, kind = 'chart') {
  if (!region) return;
  region.setAttribute('aria-busy', 'true');
  region.replaceChildren(h('div', { class: `skeleton ${SKELETON[kind] || SKELETON.chart}`, 'aria-hidden': 'true' }));
}
function setError(region, what, err, retry) {
  if (!region) return;
  region.removeAttribute('aria-busy');
  const detail = err && err.message ? err.message.replace(/\.$/, '') : 'The request failed';
  region.replaceChildren(h('div', { class: 'state state--error', role: 'alert' },
    h('p', { class: 'state__title' }, `Could not load ${what}`),
    h('p', { class: 'state__text' }, `${detail}. Check the connection, then try again.`),
    h('button', { type: 'button', class: 'key', 'data-focus-key': `retry-${what}`, onclick: retry }, icon('retry'), 'Retry')));
}
function setEmpty(region, title, text, action) {
  if (!region) return;
  region.removeAttribute('aria-busy');
  region.replaceChildren(h('div', { class: 'state' },
    h('p', { class: 'state__title' }, title),
    h('p', { class: 'state__text' }, text),
    action ? h('button', { type: 'button', class: 'key', onclick: action.run }, action.label) : null));
}
/** Re-render a region and give focus back to the control or chart that had it. */
function paint(region, build) {
  if (!region) return;
  const ae = document.activeElement;
  const inside = ae && ae !== document.body && region.contains(ae);
  const fk = inside ? ae.dataset.focusKey : null;
  const ai = inside && ae.matches(':focus-visible') ? ae.dataset.activeIndex : null;
  build();
  region.removeAttribute('aria-busy');
  if (fk && !region.contains(ae)) {
    const el = region.querySelector(`[data-focus-key="${CSS.escape(fk)}"]`);
    if (el) {
      el.focus({ preventScroll: true });
      if (ai != null && typeof el._restore === 'function') el._restore(Number(ai));
    }
  }
}
const region = name => $(`[data-region="${name}"]`);

function cardActions(name, { table = true, csv = null } = {}) {
  const el = $(`[data-actions="${name}"]`);
  if (!el) return;
  paint(el, () => {
    const kids = [];
    if (table) {
      kids.push(h('button', { type: 'button', class: 'key key--small', 'aria-pressed': String(tableOn(name)), 'data-focus-key': `table-${name}`, onclick: () => toggleTable(name) }, icon('table'), 'Table'));
    }
    if (csv) {
      kids.push(h('button', { type: 'button', class: 'key key--small', 'data-focus-key': `csv-${name}`, 'aria-label': 'Download these data as a CSV file', onclick: csv }, icon('download'), 'CSV'));
    }
    el.replaceChildren(...kids);
  });
}
function downloadCSV(filename, header, rows) {
  const esc = v => {
    const s = v == null || (typeof v === 'number' && !Number.isFinite(v)) ? '' : String(v);
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const text = [header, ...rows].map(r => r.map(esc).join(',')).join('\r\n');
  const url = URL.createObjectURL(new Blob(['﻿', text], { type: 'text/csv;charset=utf-8' }));
  const a = h('a', { href: url, download: filename, hidden: true });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
  announce(`Downloading ${filename}`);
}
const round = (x, d = 4) => (Number.isFinite(x) ? Number(x.toFixed(d)) : '');

/* ------------------------------------------------------------------ shared controls */
function field(labelText, control, cls = '') {
  if (!control.id) control.id = uid('field');
  return h('div', { class: `field ${cls}`.trim() }, h('label', { class: 'field__label', for: control.id }, labelText), control);
}
function studyField(view) {
  const sel = h('select', { class: 'select', id: `study-${view}`, 'data-sync': 'study' },
    h('option', { value: 'all' }, 'All studies'),
    S.studies.map(st => h('option', { value: st.id }, `${st.short} (${st.profile === 'nuclei' ? 'nuclei' : 'cells'})`)));
  sel.value = state.study;
  sel.addEventListener('change', () => setState({ study: sel.value }));
  return field('Study', sel);
}
function syncControls() {
  for (const el of $$('[data-sync]')) {
    const k = el.dataset.sync;
    if (el.type === 'checkbox') el.checked = state[k] === '1';
    else if (document.activeElement !== el && el.value !== state[k]) el.value = state[k];
  }
}
function searchField(id, labelText, key, placeholder) {
  const input = h('input', { class: 'input', id, type: 'search', 'data-sync': key, placeholder, autocomplete: 'off', spellcheck: 'false' });
  input.value = state[key];
  input.addEventListener('input', () => setState({ [key]: input.value.slice(0, 80) }));
  return field(labelText, input, 'field--grow');
}
function checkField(id, labelText, key) {
  const box = h('input', { type: 'checkbox', id, 'data-sync': key });
  box.checked = state[key] === '1';
  box.addEventListener('change', () => setState({ [key]: box.checked ? '1' : '0' }));
  return h('label', { class: 'check', for: id }, box, labelText);
}
/** After a jump to another view or gene, keyboard focus lands on that view's heading, not the page body. */
function focusPanelHead() {
  const head = $(`#panel-${state.tab} h2`);
  if (head) { head.tabIndex = -1; head.focus({ preventScroll: true }); }
}
function openGene(sym) { setState({ tab: 'genes', gene: sym }, { push: true }); scrollToPanelTop(); requestAnimationFrame(focusPanelHead); }
function geneButton(sym) {
  return h('button', { type: 'button', class: 'gene-link', 'data-focus-key': `gene-${sym}`, onclick: () => openGene(sym), 'aria-label': `Open ${sym} in the gene view` }, sym);
}
function scrollToPanelTop() {
  const top = $('#main');
  if (top && top.getBoundingClientRect().top < 0) window.scrollTo({ top: 0, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
}

/* ------------------------------------------------------------------ chart: lifespan axis */
function lifespanLayout(donors, iw) {
  const fetal = donors.filter(d => d.age_group === 'fetal');
  const na = donors.filter(d => d.age_group !== 'fetal' && !Number.isFinite(d.age_years));
  const hasAdult = donors.some(d => Number.isFinite(d.age_years));
  const gap = 12;
  let wf = 0, wn = 0, wa = 0;
  const needF = fetal.length ? Math.max(48, Math.min(iw * 0.18, 120)) : 0;
  const needN = na.length ? Math.max(40, Math.min(na.length * 11 + 14, iw * 0.16)) : 0;
  if (hasAdult) {
    wf = needF; wn = needN;
    wa = iw - wf - wn - (wf ? gap : 0) - (wn ? gap : 0);
  } else if (fetal.length && na.length) {
    wf = Math.round((iw - gap) * 0.6); wn = iw - gap - wf;
  } else if (fetal.length) wf = iw;
  else if (na.length) wn = iw;
  const xf = 0, xa = wf ? wf + gap : 0, xn = iw - wn;
  const naOrder = new Map([...na].sort((a, b) => a.label.localeCompare(b.label, 'en', { numeric: true })).map((d, i) => [d.id, i]));
  const A0 = 15, A1 = 80, F0 = 4, F1 = 18;
  const pad = Math.min(8, wf / 6);
  const x = d => {
    if (d.age_group === 'fetal') {
      const w = Number.isFinite(d.age_weeks) ? d.age_weeks : (F0 + F1) / 2;
      return xf + pad + ((Math.min(Math.max(w, F0), F1) - F0) / (F1 - F0)) * (wf - 2 * pad);
    }
    if (Number.isFinite(d.age_years)) return xa + ((Math.min(Math.max(d.age_years, A0), A1) - A0) / (A1 - A0)) * wa;
    const i = naOrder.get(d.id) ?? 0;
    return xn + ((i + 0.5) / Math.max(na.length, 1)) * wn;
  };
  const bands = [], ticks = [];
  if (wf) {
    bands.push({ x: xf, w: wf });
    ticks.push({ x: xf + wf / 2, label: 'Fetal', cls: 't-strong' });
  }
  if (wn) {
    bands.push({ x: xn, w: wn });
    ticks.push({ x: xn + wn / 2, label: wn < 100 ? 'n/a' : 'Adult, age n/a', cls: 't-strong' });
  }
  if (wa > 0) {
    const stepYears = wa < 150 ? 20 : 10;
    for (let a = 20; a <= 70; a += stepYears) ticks.push({ x: xa + ((a - A0) / (A1 - A0)) * wa, label: String(a) });
  }
  return { x, bands, ticks, adultMid: wa > 0 ? xa + wa / 2 : null };
}
/** One dot per donor on an axis of fetal weeks, adult years and donors without an age. */
function lifespanChart(host, o) {
  const W = Math.max(Math.floor(host.clientWidth), 220);
  const H = o.height;
  const m = { l: 48, r: 8, t: 10, b: o.compact ? 26 : 42 };
  const iw = W - m.l - m.r, ih = H - m.t - m.b;
  const lay = lifespanLayout(o.layoutDonors, iw);
  const yMax = o.yMax > 0 ? o.yMax : 1;
  const y = v => m.t + ih - (Math.min(v, yMax) / yMax) * ih;
  const svg = sv('svg', { width: W, height: H, viewBox: `0 0 ${W} ${H}` });
  for (const b of lay.bands) svg.append(sv('rect', { class: 'band', x: m.l + b.x, y: m.t, width: b.w, height: ih, rx: 4 }));
  for (const t of [0, yMax / 2, yMax]) {
    svg.append(sv('line', { class: 'grid-line', x1: m.l, x2: W - m.r, y1: y(t), y2: y(t) }));
    svg.append(sv('text', { x: m.l - 8, y: y(t) + 4, 'text-anchor': 'end', class: 't-muted', text: o.yTick(t) }));
  }
  svg.append(sv('line', { class: 'axis-line', x1: m.l, x2: W - m.r, y1: y(0), y2: y(0) }));
  for (const t of lay.ticks) svg.append(sv('text', { x: m.l + t.x, y: m.t + ih + 17, 'text-anchor': 'middle', class: t.cls || 't-muted', text: t.label }));
  if (!o.compact && lay.adultMid != null) svg.append(sv('text', { x: m.l + lay.adultMid, y: m.t + ih + 35, 'text-anchor': 'middle', class: 't-muted', text: 'Age in years' }));
  const pts = o.points.filter(p => Number.isFinite(p.v)).map(p => ({ ...p, cx: m.l + lay.x(p.d), cy: y(p.v) }));
  pts.sort((a, b) => a.cx - b.cx || a.cy - b.cy);
  const marks = [];
  for (const p of pts) {
    const open = p.d.profile === 'nuclei';
    svg.append(sv('circle', { class: open ? 'dot--open' : 'dot', cx: p.cx, cy: p.cy, r: open ? 4 : 4.5 }));
    marks.push({ x: p.cx, y: p.cy, r: 5, tip: p.tip, say: p.say });
  }
  host.replaceChildren(svg);
  return interactive(svg, marks, { key: o.key, label: o.label });
}
function profileLegend(donors) {
  const hasCells = donors.some(d => d.profile !== 'nuclei');
  const hasNuclei = donors.some(d => d.profile === 'nuclei');
  if (!(hasCells && hasNuclei)) return null;
  const swatch = open => sv('svg', { width: 12, height: 12, viewBox: '0 0 12 12', 'aria-hidden': 'true', class: 'chart' },
    sv('circle', { class: open ? 'dot--open' : 'dot', cx: 6, cy: 6, r: open ? 4 : 4.5 }));
  return h('div', { class: 'legend' },
    h('span', { class: 'legend__item' }, swatch(false), 'Whole cells'),
    h('span', { class: 'legend__item' }, swatch(true), 'Nuclei'));
}

/* ------------------------------------------------------------------ chart: dot plot (the signature) */
function gridCells(valueAt, sizeAt, keep = inStudy) {
  const grid = new Map();
  S.combos.forEach((c, ci) => {
    if (c.n < S.minCells || !keep(c.donor)) return;
    const k = `${c.lineage}|${c.donor.age_group}`;
    let g = grid.get(k);
    if (!g) grid.set(k, (g = { sv: 0, ss: 0, n: 0, cells: 0, donors: 0, allCells: 0 }));
    g.donors += 1;
    g.allCells += c.n;
    const v = valueAt(ci), z = sizeAt(ci);
    if (Number.isFinite(v)) {
      g.sv += v;
      g.ss += Number.isFinite(z) ? z : 0;
      g.n += 1;
      g.cells += c.n;
    }
  });
  const cell = (lin, stage) => {
    const g = grid.get(`${lin}|${stage}`);
    if (!g || !g.donors) return { status: 'none' };
    if (!g.n) return { status: 'unmeasured', donors: g.donors, cells: g.allCells };
    return { status: 'ok', value: g.sv / g.n, size: g.ss / g.n, donors: g.n, cells: g.cells };
  };
  let vmax = 0, best = null;
  for (const l of S.lineages) for (const a of S.ageGroups) {
    const c = cell(l.id, a.id);
    if (c.status === 'ok' && c.value > vmax) { vmax = c.value; best = { lineage: l, stage: a, cell: c }; }
  }
  return { cell, vmax, best };
}
function stageColumns({ notes = true, compact = false, keep = inStudy } = {}) {
  const counts = new Map();
  for (const d of S.donors) if (keep(d)) counts.set(d.age_group, (counts.get(d.age_group) || 0) + 1);
  return S.ageGroups.map(g => ({ id: g.id, label: compact && g.id === 'na' ? 'n/a' : stageLabel(g), short: g.id === 'na' ? 'n/a' : stageLabel(g), long: g.label, note: notes ? (counts.get(g.id) ? plural(counts.get(g.id), 'donor') : 'no data') : null }));
}
function cellTip(row, col, cell, o) {
  const where = `${row.label}, ${col.long.charAt(0).toLowerCase()}${col.long.slice(1)}`;
  if (cell.status === 'none') return { head: 'No data', lines: [where, `No donor here has ${S.minCells} or more of these cells`] };
  if (cell.status === 'unmeasured') return { head: 'Not measured', lines: [where, `The ${plural(cell.donors, 'donor')} here come from studies that did not measure ${o.what}`] };
  return {
    head: `${o.fmtValue(cell.value)} ${o.valueName}`,
    lines: [`${fmtPct(cell.size)} ${o.sizeName}`, where, `${plural(cell.donors, 'donor')}, ${plural(cell.cells, 'cell')}`],
  };
}
function dotPlot(host, o) {
  const avail = Math.max(Math.floor(host.clientWidth), 260);
  const compact = Boolean(o.compact) || avail < 540;
  const labelW = compact ? 76 : 128;
  const minCol = compact ? 34 : 68;
  /* Columns stop growing at 96px, so one lineage reads across its life stages at a glance. */
  const maxCol = compact ? 64 : 96;
  const naIdx = o.cols.findIndex(c => c.id === 'na');
  const gap = naIdx >= 0 ? (compact ? 4 : 12) : 0;
  const side = Boolean(o.legend) && !compact && avail >= 1000;
  const plotAvail = side ? avail - 288 : avail;
  /* when the n/a column is last its head overhangs it, so that room comes out of the width first */
  const tailed = !compact && naIdx === o.cols.length - 1;
  const colW = Math.min(maxCol, Math.max(minCol, Math.floor((plotAvail - labelW - gap - (tailed ? 50 : 0)) / (o.cols.length - (tailed ? 0.5 : 0)))));
  const colX = j => labelW + colW * j + (naIdx >= 0 && j >= naIdx ? gap : 0);
  /* room for the "Adult, age n/a" head when it runs past a narrow last column */
  const tail = tailed ? Math.max(0, Math.ceil(50 - colW / 2)) : 0;
  const plotW = labelW + colW * o.cols.length + gap;
  const W = plotW + tail;
  const headH = compact ? 26 : 46, rowH = compact ? 30 : 38;
  const H = headH + rowH * o.rows.length + 2;
  const rMax = dotRadiusMax(colW, rowH);
  const svg = sv('svg', { width: W, height: H, viewBox: `0 0 ${W} ${H}` });
  /* Donors with no recorded age are not an age group: their column sits apart on a grey band, as on the lifespan charts. */
  if (naIdx >= 0) svg.append(sv('rect', { class: 'band', x: colX(naIdx), y: 0, width: colW, height: H, rx: 4 }));
  o.cols.forEach((c, j) => {
    const cx = colX(j) + colW / 2;
    svg.append(sv('text', { x: cx, y: compact ? 15 : 17, 'text-anchor': 'middle', class: compact ? 't-strong t-xs' : 't-strong', text: compact ? (c.short || c.label) : c.label }));
    if (!compact && c.note) svg.append(sv('text', { x: cx, y: 34, 'text-anchor': 'middle', class: 't-muted', text: c.note }));
  });
  const marks = [];
  o.rows.forEach((r, i) => {
    const y0 = headH + i * rowH, cy = y0 + rowH / 2;
    const selected = o.selected === r.id;
    if (selected) svg.append(sv('rect', { class: 'row-band', x: 0, y: y0 + 1, width: plotW, height: rowH - 2, rx: 4 }));
    else if (i > 0) svg.append(sv('line', { class: 'grid-line', x1: 0, x2: plotW, y1: y0, y2: y0 }));
    svg.append(sv('text', { x: compact ? 4 : 8, y: cy + 4.5, class: `t-label${compact ? ' t-label--sm' : ''}${selected ? ' is-selected' : ''}`, text: r.label }));
    if (o.onSelect) {
      const hit = sv('rect', { class: 'hit', x: 0, y: y0, width: labelW - 4, height: rowH });
      hit.addEventListener('click', () => o.onSelect(r.id));
      svg.append(hit);
    }
    o.cols.forEach((c, j) => {
      const cx = colX(j) + colW / 2;
      const cell = o.cell(r.id, c.id);
      let rr = 6;
      if (cell.status !== 'ok') {
        svg.append(sv('line', { class: 'nodata', x1: cx - 5, x2: cx + 5, y1: cy, y2: cy }));
      } else if (cell.size > 0) {
        rr = Math.max(3, Math.sqrt(Math.min(cell.size, 1)) * rMax);
        svg.append(sv('circle', { class: `dotplot-dot ${seqClass(cell.value / o.vmax)}`, cx, cy, r: rr }));
      } else {
        svg.append(sv('circle', { class: 'dot-zero', cx, cy, r: 2.5 }));
      }
      const tip = cellTip(r, c, cell, o);
      marks.push({ x: cx, y: cy, r: Math.max(rr, 8), ring: Math.max(rr, 6), row: i, col: j, rowId: r.id, tip, say: tipText(tip) });
    });
  });
  const wrap = h('div', { class: 'chart-scroll' }, svg);
  if (o.legend && side) {
    o.legend.classList.add('legend--side');
    host.replaceChildren(h('div', { class: 'dot-layout' }, wrap, o.legend));
  } else host.replaceChildren(...(o.legend ? [o.legend, wrap] : [wrap]));
  return interactive(svg, marks, { key: o.key, label: o.label, grid: true, onSelect: o.onSelect ? mk => o.onSelect(mk.rowId) : null });
}
const dotRadiusMax = (colW, rowH) => Math.max(4, Math.min(colW, rowH) / 2 - 3);
function dotLegend({ vmax, fmtValue, valueName, sizeName, compact = false, tickSep = '\u2002' }) {
  const rowH = compact ? 30 : 38;
  const rMax = dotRadiusMax(compact ? 50 : 68, rowH);
  const sizes = [0.1, 0.5, 1];
  const xs = [];
  let x = 4;
  for (const f of sizes) { const r = Math.sqrt(f) * rMax; xs.push({ f, r, cx: x + r }); x += 2 * r + 22; }
  const H = Math.ceil(2 * rMax) + 4;
  const sizeSvg = sv('svg', { class: 'chart', width: x, height: H, viewBox: `0 0 ${x} ${H}`, 'aria-hidden': 'true' },
    xs.map(s => [sv('circle', { class: 'size-key', cx: s.cx, cy: H / 2, r: s.r })]));
  const sizeLabels = xs.map(s => `${Math.round(s.f * 100)}%`).join(tickSep);
  const swW = 22, swH = 12;
  const swatches = sv('svg', { class: 'chart', width: swW * 5 + 8, height: swH, viewBox: `0 0 ${swW * 5 + 8} ${swH}`, 'aria-hidden': 'true' },
    [1, 2, 3, 4, 5].map(i => sv('rect', { class: `legend-step seq-${i}`, x: (i - 1) * (swW + 2), y: 0, width: swW, height: swH, rx: 2 })));
  const zeroKey = sv('svg', { class: 'chart', width: 12, height: 12, viewBox: '0 0 12 12', 'aria-hidden': 'true' }, sv('circle', { class: 'dot-zero', cx: 6, cy: 6, r: 2.5 }));
  const noneKey = sv('svg', { class: 'chart', width: 14, height: 12, viewBox: '0 0 14 12', 'aria-hidden': 'true' }, sv('line', { class: 'nodata', x1: 2, x2: 12, y1: 6, y2: 6 }));
  return h('div', { class: 'legend', role: 'note' },
    h('span', { class: 'legend__item' }, h('span', { class: 'legend__label' }, sizeName), sizeSvg, h('span', { class: 'visually-hidden' }, `Circles show ${sizeLabels}.`), h('span', { 'aria-hidden': 'true', class: 'legend__ticks' }, sizeLabels)),
    h('span', { class: 'legend__item' }, h('span', { class: 'legend__label' }, valueName), h('span', { class: 'legend__end' }, '0'), swatches, h('span', { class: 'legend__end' }, fmtValue(vmax)), h('span', { class: 'visually-hidden' }, ` Darker blue means higher, in five equal steps from 0 to ${fmtValue(vmax)}.`)),
    h('span', { class: 'legend__item' }, zeroKey, 'Not detected'),
    h('span', { class: 'legend__item' }, noneKey, 'No data'));
}
function gridTable(rows, cols, cell, o) {
  const body = [];
  for (const r of rows) for (const c of cols) {
    const x = cell(r.id, c.id);
    body.push(h('tr', null,
      h('th', { scope: 'row' }, r.label),
      h('td', null, c.long),
      h('td', { class: 'num' }, x.status === 'ok' ? o.fmtValue(x.value) : '–'),
      h('td', { class: 'num' }, x.status === 'ok' ? fmtPct(x.size) : '–'),
      h('td', { class: 'num' }, x.status === 'none' ? '0' : fmtInt(x.donors)),
      h('td', { class: 'num' }, x.status === 'none' ? '0' : fmtInt(x.cells)),
      h('td', { class: 'muted' }, x.status === 'none' ? 'No data' : x.status === 'unmeasured' ? 'Not measured' : '')));
  }
  return h('div', { class: 'table-wrap table-wrap--page' }, h('table', { class: 'table table--pinned' },
    h('caption', { class: 'visually-hidden' }, o.caption),
    h('thead', null, h('tr', null, h('th', { scope: 'col' }, 'Lineage'), h('th', { scope: 'col' }, 'Life stage'), h('th', { scope: 'col', class: 'num' }, o.valueHead), h('th', { scope: 'col', class: 'num' }, o.sizeHead), h('th', { scope: 'col', class: 'num' }, 'Donors'), h('th', { scope: 'col', class: 'num' }, 'Cells'), h('th', { scope: 'col' }, 'Note'))),
    h('tbody', null, body)));
}
function gridCSV(filename, rows, cols, cell, valueHead, sizeHead) {
  const out = [];
  for (const r of rows) for (const c of cols) {
    const x = cell(r.id, c.id);
    out.push([r.id, c.id, x.status === 'ok' ? round(x.value) : '', x.status === 'ok' ? round(x.size) : '', x.status === 'none' ? 0 : x.donors, x.status === 'none' ? 0 : x.cells, x.status]);
  }
  downloadCSV(filename, ['lineage', 'life_stage', valueHead, sizeHead, 'donors', 'cells', 'status'], out);
}

/* ------------------------------------------------------------------ chart: decade swarm */
function swarm(points, r, half) {
  const placed = [];
  const step = r * 0.9;
  const sorted = [...points].sort((a, b) => a.py - b.py);
  for (const p of sorted) {
    let off = 0;
    for (let k = 0; k < 200; k++) {
      const cand = k === 0 ? 0 : Math.ceil(k / 2) * step * (k % 2 ? 1 : -1);
      if (Math.abs(cand) > half) { off = Math.max(-half, Math.min(half, cand)); break; }
      const clear = placed.every(q => Math.abs(q.py - p.py) >= 2 * r + 0.5 || Math.hypot(q.dx - cand, q.py - p.py) >= 2 * r + 0.5);
      if (clear) { off = cand; break; }
    }
    p.dx = off;
    placed.push(p);
  }
  return points;
}
const TPM_TICKS = [0, 0.1, 0.5, 1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000, 50000, 100000];
const tpmTickLabel = t => (t >= 1000 ? `${fmtInt(t / 1000)}k` : String(t));
/** One dot per GTEx ovary in each age decade, with the decade median as a bar. */
function decadeSwarm(host, o) {
  const W = Math.max(Math.floor(host.clientWidth), 280);
  const H = o.height || 280;
  const m = { l: 52, r: 10, t: o.yTitle ? 32 : 16, b: 44 };
  const iw = W - m.l - m.r, ih = H - m.t - m.b;
  const bw = iw / o.decades.length;
  const y = v => m.t + ih - ((v - o.y0) / (o.y1 - o.y0)) * ih;
  const svg = sv('svg', { width: W, height: H, viewBox: `0 0 ${W} ${H}` });
  for (const t of o.ticks) {
    svg.append(sv('line', { class: 'grid-line', x1: m.l, x2: W - m.r, y1: y(t.v), y2: y(t.v) }));
    svg.append(sv('text', { x: m.l - 8, y: y(t.v) + 4, 'text-anchor': 'end', class: 't-muted', text: t.label }));
  }
  if (o.yTitle) svg.append(sv('text', { x: 0, y: 14, class: 't-muted', text: o.yTitle }));
  const r = W < 420 ? 3.5 : 4;
  const marks = [];
  o.decades.forEach((dec, j) => {
    const cx = m.l + bw * (j + 0.5);
    const pts = o.points.filter(p => p.decade === dec && Number.isFinite(p.v)).map(p => ({ ...p, py: y(p.v) }));
    svg.append(sv('text', { x: cx, y: m.t + ih + 18, 'text-anchor': 'middle', class: 't-strong', text: decadeLabel(dec) }));
    svg.append(sv('text', { x: cx, y: m.t + ih + 34, 'text-anchor': 'middle', class: 't-muted', text: `n = ${pts.length}` }));
    swarm(pts, r, bw / 2 - r - 2);
    for (const p of pts) {
      const px = cx + p.dx;
      svg.append(sv('circle', { class: p.cls || 'dot', cx: px, cy: p.py, r }));
      marks.push({ x: px, y: p.py, r, tip: p.tip, say: p.say, order: j * 1e6 + p.py });
    }
    if (o.medians && pts.length) {
      const med = median(pts.map(p => p.v));
      const half = Math.min(bw * 0.32, 26);
      svg.append(sv('line', { class: 'median', x1: cx - half, x2: cx + half, y1: y(med), y2: y(med) }));
    }
  });
  if (o.ref) {
    const ry = y(o.ref.v);
    svg.append(sv('line', { class: 'ref-line', x1: m.l, x2: W - m.r, y1: ry, y2: ry }));
    svg.append(sv('text', { x: W - m.r, y: ry - 6, 'text-anchor': 'end', class: 't-muted ref-label', text: o.ref.label }));
  }
  marks.sort((a, b) => a.x - b.x || a.y - b.y);
  host.replaceChildren(svg);
  return interactive(svg, marks, { key: o.key, label: o.label });
}

/* ------------------------------------------------------------------ chart: small bar chart */
function barPath(x, yTop, w, y0) {
  const hgt = y0 - yTop;
  if (hgt <= 0) return '';
  const r = Math.min(4, w / 2, hgt);
  return `M${x},${y0}V${yTop + r}A${r},${r} 0 0 1 ${x + r},${yTop}H${x + w - r}A${r},${r} 0 0 1 ${x + w},${yTop + r}V${y0}Z`;
}

/* ================================================================== views */
const VIEWS = {};

/* ------------------------------------------------------------------ Overview */
VIEWS.overview = {
  mount() {},
  update() {
    const t = S.manifest.totals;
    const vals = [t.donors, t.cells, t.gtex_samples, t.genes];
    $$('#panel-overview .stat dd').forEach((dd, i) => { dd.textContent = fmtInt(vals[i]); });
    region('stats')?.removeAttribute('aria-busy');
    paint(region('coverage'), renderCoverage);
    paint(region('studies'), renderStudies);
    return renderOverviewGene();
  },
};
const OVERVIEW_GENE = 'AMH';
let overviewToken = 0;
/** The signature on the first screen: one gene by lineage and life stage, across every study. */
async function renderOverviewGene() {
  const reg = region('ovdot');
  if (!reg) return;
  const token = ++overviewToken;
  if (!geneCache.has(OVERVIEW_GENE)) setLoading(reg, 'chart');
  let g;
  try { g = await getGene(OVERVIEW_GENE); } catch (err) {
    if (token === overviewToken) setError(reg, 'the gene data', err, () => renderOverviewGene());
    return;
  }
  if (token !== overviewToken || state.tab !== 'overview') return;
  if (!g) return setEmpty(reg, `${OVERVIEW_GENE} is not in this preview`, 'Search any gene in the Genes view.', { label: 'Open Genes', run: () => setState({ tab: 'genes' }, { push: true }) });
  const all = () => true;
  const grid = gridCells(ci => g.mean[ci], ci => g.frac[ci], all);
  const rows = S.lineages.map(l => ({ id: l.id, label: l.label }));
  const cols = stageColumns({ keep: all });
  const vmax = grid.vmax > 0 ? grid.vmax : 1;
  const opts = { fmtValue: v => fmtNum(v), valueName: 'average expression', sizeName: 'of cells express it', what: g.s };
  cardActions('ovdot', { csv: () => gridCSV(`ovary-atlas-${g.s}-by-lineage.csv`, rows, cols, grid.cell, 'mean_log1p_cp10k', 'fraction_expressing') });
  paint(reg, () => {
    if (tableOn('ovdot')) return reg.replaceChildren(gridTable(rows, cols, grid.cell, { ...opts, caption: `${g.s} by lineage and life stage, all studies`, valueHead: 'Average expression', sizeHead: 'Share expressing' }));
    const host = h('div', { class: 'chart' });
    reg.replaceChildren(host);
    dotPlot(host, {
      legend: dotLegend({ vmax, fmtValue: v => fmtNum(v), valueName: 'Average expression', sizeName: 'Share of cells' }),
      key: 'ovdot', label: `${g.s} expression by lineage and life stage, all studies`, rows, cols, cell: grid.cell, vmax, ...opts,
      onSelect: id => { setState({ tab: 'genes', gene: g.s, lineage: id }, { push: true }); scrollToPanelTop(); requestAnimationFrame(focusPanelHead); },
    });
  });
}
function renderCoverage() {
  const groups = S.ageGroups;
  const rows = [
    { key: 'cells', label: 'Whole cells', sub: 'Single-cell RNA, donors' },
    { key: 'nuclei', label: 'Nuclei', sub: 'Single-nucleus RNA, donors' },
    { key: 'gtex', label: 'GTEx ovaries', sub: 'Bulk RNA and slide notes' },
  ];
  const table = h('table', { class: 'coverage' },
    h('caption', { class: 'visually-hidden' }, 'Donors and samples in each life stage'),
    h('thead', null, h('tr', null, h('td'), groups.map(g => h('th', { scope: 'col', class: g.id === 'na' ? 'col-na' : null }, g.id === 'na' ? [h('span', { class: 'when-wide' }, g.short), h('span', { class: 'when-narrow' }, 'n/a')] : g.short)))),
    h('tbody', null, rows.map(r => {
      const counts = groups.map(g => S.manifest.coverage?.[r.key]?.[g.id] ?? 0);
      const max = Math.max(...counts, 1);
      return h('tr', null,
        h('th', { scope: 'row' }, r.label, h('span', null, r.sub)),
        counts.map((n, j) => {
          const na = groups[j].id === 'na' ? ' col-na' : '';
          return n
            ? h('td', { class: `fill-${Math.min(5, Math.max(1, Math.ceil((n / max) * 5)))}${na}` }, fmtInt(n))
            : h('td', { class: `is-empty${na}` }, h('span', { 'aria-hidden': 'true' }, '0'), h('span', { class: 'visually-hidden' }, 'None'));
        }));
    })));
  region('coverage').replaceChildren(h('div', { class: 'table-wrap' }, table),
    h('p', { class: 'chart-note' }, 'Single-cell row = donors, GTEx row = ovaries'));
}
function renderStudies() {
  const m = S.manifest;
  const stages = ids => ids.map(id => S.ageById.get(id)?.short ?? id).join(', ');
  const assays = list => list.map((a, i) => [i ? ', ' : '', h('span', { class: 'nowrap' }, a)]);
  const rows = S.studies.map(st => h('tr', null,
    h('th', { scope: 'row' }, h('span', { class: 'study-name' }, st.short)),
    h('td', { class: 'study-title', 'data-label': 'Title' }, st.title),
    h('td', { 'data-label': 'Design' }, st.design),
    h('td', { class: 'num', 'data-label': 'Donors' }, fmtInt(st.n_donors)),
    h('td', { class: 'num', 'data-label': 'Profiled' }, `${fmtInt(st.n_cells)} ${st.profile === 'nuclei' ? 'nuclei' : 'cells'}`),
    h('td', { 'data-label': 'Life stages' }, stages(st.age_groups)),
    h('td', { 'data-label': 'Assay' }, assays(st.assays)),
    h('td', { 'data-label': 'Links' }, h('span', { class: 'links' },
      st.doi ? h('a', { href: `https://doi.org/${st.doi}`, rel: 'noopener', target: '_blank' }, 'Paper') : null,
      st.url ? h('a', { href: st.url, rel: 'noopener', target: '_blank' }, 'Data') : null))));
  const g = m.gtex;
  rows.push(h('tr', null,
    h('th', { scope: 'row' }, h('span', { class: 'study-name' }, g.label)),
    h('td', { class: 'study-title', 'data-label': 'Title' }, 'Genotype-Tissue Expression project, ovary'),
    h('td', { 'data-label': 'Design' }, 'Bulk RNA and pathology notes from deceased donors'),
    h('td', { class: 'num', 'data-label': 'Donors' }, fmtInt(m.totals.gtex_donors)),
    h('td', { class: 'num', 'data-label': 'Profiled' }, `${fmtInt(m.totals.gtex_samples)} ovaries`),
    h('td', { 'data-label': 'Life stages' }, `${decadeLabel(S.decades[0]).split('–')[0]} to ${decadeLabel(S.decades[S.decades.length - 1]).split('–')[1]} years`),
    h('td', { 'data-label': 'Assay' }, 'RNA-seq'),
    h('td', { 'data-label': 'Links' }, h('span', { class: 'links' },
      h('a', { href: `https://doi.org/${g.doi}`, rel: 'noopener', target: '_blank' }, 'Paper'),
      h('a', { href: g.url, rel: 'noopener', target: '_blank' }, 'Data')))));
  /* Explicit roles keep the table readable to assistive technology when phones restack it as blocks. */
  for (const tr of rows) {
    tr.setAttribute('role', 'row');
    for (const c of tr.children) c.setAttribute('role', c.tagName === 'TH' ? 'rowheader' : 'cell');
  }
  region('studies').replaceChildren(h('div', { class: 'table-wrap' }, h('table', { class: 'table table--pinned table--studies', role: 'table' },
    h('caption', { class: 'visually-hidden' }, 'Studies in this preview'),
    h('thead', { role: 'rowgroup' }, h('tr', { role: 'row' }, ['Study', 'Title', 'Design', 'Donors', 'Profiled', 'Life stages', 'Assay', 'Links'].map((t, i) => h('th', { scope: 'col', role: 'columnheader', class: i === 3 || i === 4 ? 'num' : null }, t)))),
    h('tbody', { role: 'rowgroup' }, rows))));
}

/* ------------------------------------------------------------------ Cell types */
const compStatsCache = new Map();
function compStats() {
  const key = state.study;
  if (!compStatsCache.has(key)) {
    const adults = S.donors.filter(d => inStudy(d) && Number.isFinite(d.age_years));
    const out = new Map();
    S.lineages.forEach((l, i) => {
      const x = adults.map(d => d.age_years), y = adults.map(d => shareOf(d, l.id));
      out.set(l.id, withinGroupTrend(x, y, adults, SEED + i * 101));
    });
    compStatsCache.set(key, out);
  }
  return compStatsCache.get(key);
}
function statLine(st) {
  if (!st || st.n < 5) return 'Too few donors with a recorded adult age to test';
  if (st.flat) return `No variation among ${plural(st.n, 'donor')}`;
  return `ρ ${fmtNum(st.rho)}, p ${fmtP(st.p)}, ${plural(st.n, 'donor')}${st.studies > 1 ? `, compared within ${numberWord(st.studies)} studies` : ''}`;
}
function trendWord(st) {
  if (!st || !Number.isFinite(st.rho)) return 'Not tested';
  if (!(st.p < 0.05)) return 'No clear trend';
  return st.rho > 0 ? 'Higher in older donors' : 'Lower in older donors';
}
VIEWS.cells = {
  mount() { $('[data-toolbar="cells"]').append(studyField('cells')); },
  update() {
    const donors = S.donors.filter(inStudy);
    cardActions('comp', { csv: () => compCSV(donors) });
    paint(region('comp'), () => renderComposition(donors));
    paint(region('rank'), () => renderRank(donors));
  },
};
function renderComposition(donors) {
  const reg = region('comp');
  if (!donors.length) return setEmpty(reg, 'No donors in this study', 'Pick another study to see its donors.', { label: 'Show all studies', run: () => setState({ study: 'all' }) });
  if (tableOn('comp')) return reg.replaceChildren(compTable(donors));
  const stats = compStats();
  const grid = h('div', { class: 'multiples' });
  reg.replaceChildren(...[profileLegend(donors), grid].filter(Boolean));
  for (const l of S.lineages) {
    const host = h('div', { class: 'chart' });
    const hid = uid('lin');
    grid.append(h('div', { class: 'multiple', role: 'group', 'aria-labelledby': hid }, h('h4', { id: hid }, l.label), h('p', { class: 'multiple__stat' }, statLine(stats.get(l.id))), host));
    const vals = donors.map(d => shareOf(d, l.id));
    const yMax = niceMax(Math.max(...vals.filter(Number.isFinite), 0.001));
    const dec = yMax * 100 >= 10 ? 0 : yMax * 100 >= 1 ? 1 : 2;
    lifespanChart(host, {
      key: `comp-${l.id}`, label: `${l.label}: share of each donor’s cells by age`, height: 158, compact: true, layoutDonors: donors, yMax,
      yTick: v => `${(v * 100).toFixed(v === 0 ? 0 : dec)}%`,
      points: donors.map(d => {
        const v = shareOf(d, l.id);
        const tip = { head: `${fmtPct(v)} ${l.label.toLowerCase()}`, lines: [`${d.label}, ${studyShort(d.study)}`, d.age_detail, `${fmtInt(d.composition[l.id] ?? 0)} of ${plural(d.n_cells, profileWord(d) === 'nuclei' ? 'nucleus' : 'cell', profileWord(d))}`] };
        return { d, v, tip, say: tipText(tip) };
      }),
    });
  }
}
function compTable(donors) {
  const sorted = [...donors].sort((a, b) => ageKey(a) - ageKey(b) || a.label.localeCompare(b.label, 'en', { numeric: true }));
  return h('div', { class: 'table-wrap' }, h('table', { class: 'table table--pinned' },
    h('caption', { class: 'visually-hidden' }, "Share of each donor’s cells in each lineage"),
    h('thead', null, h('tr', null, h('th', { scope: 'col' }, 'Donor'), h('th', { scope: 'col' }, 'Age'), h('th', { scope: 'col' }, 'Profile'), h('th', { scope: 'col', class: 'num' }, 'Cells'), S.lineages.map(l => h('th', { scope: 'col', class: 'num' }, l.label)))),
    h('tbody', null, sorted.map(d => h('tr', null,
      h('th', { scope: 'row' }, h('span', { class: 'mono-id' }, d.label), h('span', { class: 'sub' }, studyShort(d.study))),
      h('td', null, d.age_detail),
      h('td', null, d.profile === 'nuclei' ? 'Nuclei' : 'Cells'),
      h('td', { class: 'num' }, fmtInt(d.n_cells)),
      S.lineages.map(l => h('td', { class: 'num' }, fmtPct(shareOf(d, l.id)))))))));
}
function compCSV(donors) {
  downloadCSV('ovary-atlas-composition.csv',
    ['donor_id', 'study', 'age_years', 'age_weeks', 'life_stage', 'profile', 'n_cells', ...S.lineages.map(l => `share_${l.id}`)],
    donors.map(d => [d.id, d.study, d.age_years ?? '', d.age_weeks ?? '', d.age_group, d.profile, d.n_cells, ...S.lineages.map(l => round(shareOf(d, l.id)))]));
}
function renderRank(donors) {
  const reg = region('rank');
  const adults = donors.filter(d => Number.isFinite(d.age_years));
  if (adults.length < 5) {
    return setEmpty(reg, 'Too few donors with a recorded adult age', `The trend test needs at least five donors with a recorded adult age, and this selection has ${fmtInt(adults.length)}.`, state.study !== 'all' ? { label: 'Show all studies', run: () => setState({ study: 'all' }) } : null);
  }
  const stats = compStats();
  const young = donors.filter(d => d.age_group === '12-39'), old = donors.filter(d => d.age_group === '50plus');
  const rows = S.lineages.map(l => ({ l, st: stats.get(l.id), my: median(young.map(d => shareOf(d, l.id))), mo: median(old.map(d => shareOf(d, l.id))) }));
  rows.sort((a, b) => (Number.isFinite(b.st.rho) ? Math.abs(b.st.rho) : -1) - (Number.isFinite(a.st.rho) ? Math.abs(a.st.rho) : -1));
  const g12 = S.ageById.get('12-39')?.short ?? '12–39', g50 = S.ageById.get('50plus')?.short ?? '≥50';
  reg.replaceChildren(h('div', { class: 'table-wrap' }, h('table', { class: 'table table--pinned table--tight' },
    h('caption', { class: 'visually-hidden' }, 'Lineages ranked by the strength of their correlation with age'),
    h('thead', null, h('tr', null,
      h('th', { scope: 'col' }, 'Lineage'), h('th', { scope: 'col', class: 'col-wide' }, 'Trend with age'), h('th', { scope: 'col', class: 'num' }, h('span', { class: 'when-wide' }, 'Spearman ρ'), h('span', { class: 'when-narrow' }, 'ρ')), h('th', { scope: 'col', class: 'num' }, 'p'), h('th', { scope: 'col', class: 'num col-wide' }, 'Donors'),
      h('th', { scope: 'col', class: 'num' }, h('span', { class: 'when-wide' }, 'Median share, '), h('span', { class: 'when-narrow visually-hidden' }, 'Median share, '), g12), h('th', { scope: 'col', class: 'num' }, h('span', { class: 'when-wide' }, 'Median share, '), h('span', { class: 'when-narrow visually-hidden' }, 'Median share, '), g50))),
    h('tbody', null, rows.map(({ l, st, my, mo }) => h('tr', null,
      h('th', { scope: 'row' }, l.label, h('span', { class: 'sub when-narrow' }, trendWord(st))),
      h('td', { class: 'col-wide' }, trendWord(st)),
      h('td', { class: 'num' }, fmtNum(st.rho)),
      h('td', { class: 'num' }, fmtP(st.p)),
      h('td', { class: 'num col-wide' }, fmtInt(st.n)),
      h('td', { class: 'num' }, fmtPct(my)),
      h('td', { class: 'num' }, fmtPct(mo))))))),
  h('p', { class: 'chart-note' }, `ρ and p compare donors with others from the same study and assay, using the number of donors in each row. Medians use ${plural(young.length, 'donor')} aged 12 to 39 and ${plural(old.length, 'donor')} aged 50 or over in this selection.`));
}

/* ------------------------------------------------------------------ Genes */
let geneToken = 0;
VIEWS.genes = {
  mount() {
    const tb = $('[data-toolbar="genes"]');
    tb.append(buildCombo(), featuredKeys(), studyField('genes'));
    const sel = h('select', { class: 'select', id: 'lineage-select', 'data-sync': 'lineage' }, S.lineages.map(l => h('option', { value: l.id }, l.label)));
    sel.value = state.lineage;
    sel.addEventListener('change', () => setState({ lineage: sel.value }));
    $('[data-tools="donor"]').append(field('Lineage', sel));
  },
  async update() {
    syncFeatured();
    renderAgeGenes();
    const sym = state.gene;
    const token = ++geneToken;
    const cached = geneCache.get(sym.toUpperCase());
    if (!cached) {
      region('gene-head').replaceChildren(h('div', null, h('p', { class: 'gene-head__name' }, sym), h('span', { class: 'gene-head__id gene-head__id--text' }, 'Loading…')));
      setLoading(region('dot'), 'chart');
      setLoading(region('donor'), 'chart');
      setLoading(region('bulk'), 'chart');
    }
    let g;
    try {
      [g] = await Promise.all([getGene(sym), ensureGtex().catch(() => null)]);
    } catch (err) {
      if (token !== geneToken) return;
      const retry = () => setState({}, { force: true });
      region('gene-head').replaceChildren();
      setError(region('dot'), 'the gene data', err, retry);
      setError(region('donor'), 'the gene data', err, retry);
      setError(region('bulk'), 'the gene data', err, retry);
      ['dot', 'donor', 'bulk'].forEach(n => { const a = $(`[data-actions="${n}"]`); if (a) a.replaceChildren(); });
      return;
    }
    if (token !== geneToken || state.tab !== 'genes') return;
    if (!g) {
      region('gene-head').replaceChildren(h('div', null, h('p', { class: 'gene-head__name' }, sym), h('span', { class: 'gene-head__id gene-head__id--text' }, 'Not in this preview')));
      const run = { label: 'Open AMH', run: () => openGene('AMH') };
      setEmpty(region('dot'), `No gene called ${sym} in this preview`, 'Check the spelling, or pick a gene from the list as you type. The preview keeps genes seen in at least 2% of some cell group, or above 1 TPM in GTEx.', run);
      setEmpty(region('donor'), 'Nothing to show yet', 'Pick a gene to see each donor.', null);
      setEmpty(region('bulk'), 'Nothing to show yet', 'Pick a gene to see GTEx ovaries by age.', null);
      ['dot', 'donor', 'bulk'].forEach(n => { const a = $(`[data-actions="${n}"]`); if (a) a.replaceChildren(); });
      return;
    }
    if (g.s !== state.gene) { state.gene = g.s; writeURL(false); }
    const combo = $('#gene-input');
    if (combo && document.activeElement !== combo) combo.value = g.s;
    const grid = gridCells(ci => g.mean[ci], ci => g.frac[ci]);
    renderGeneHead(g, grid);
    renderGeneDot(g, grid);
    renderGeneDonors(g);
    renderGeneBulk(g);
  },
};
function buildCombo() {
  const input = h('input', { id: 'gene-input', class: 'input', type: 'text', role: 'combobox', 'aria-autocomplete': 'list', 'aria-expanded': 'false', 'aria-controls': 'gene-listbox', 'aria-describedby': 'gene-hint', autocomplete: 'off', autocapitalize: 'characters', spellcheck: 'false', placeholder: 'Type a gene, such as FOXL2' });
  input.value = state.gene;
  const list = h('ul', { id: 'gene-listbox', class: 'combo__list', role: 'listbox', 'aria-label': 'Matching genes', hidden: true });
  const hint = h('p', { class: 'combo__hint', id: 'gene-hint', 'aria-live': 'polite' });
  let items = [], active = -1, seq = 0;
  const close = () => { list.hidden = true; input.setAttribute('aria-expanded', 'false'); input.removeAttribute('aria-activedescendant'); active = -1; };
  const highlight = i => {
    active = i;
    $$('[role="option"]', list).forEach((li, j) => li.setAttribute('aria-selected', String(j === i)));
    const li = list.children[i];
    if (li) { input.setAttribute('aria-activedescendant', li.id); li.scrollIntoView({ block: 'nearest' }); }
  };
  const openWith = found => {
    items = found;
    list.replaceChildren(...found.map((sym, i) => h('li', { id: `gene-opt-${i}`, role: 'option', class: 'combo__opt', 'aria-selected': 'false', 'data-value': sym }, sym)));
    list.hidden = false;
    input.setAttribute('aria-expanded', 'true');
    active = -1;
  };
  const choose = sym => {
    close();
    input.value = sym;
    hint.textContent = '';
    hint.classList.remove('is-error');
    setState({ tab: 'genes', gene: sym }, { push: true });
  };
  const search = async q => {
    const my = ++seq;
    let gl;
    try { gl = await geneList(); } catch { hint.textContent = 'The gene list did not load. Type the full symbol and press Enter.'; return null; }
    if (my !== seq) return null;
    const Q = q.toUpperCase();
    const pre = [], mid = [];
    for (let i = 0; i < gl.upper.length; i++) {
      const G = gl.upper[i];
      if (G.startsWith(Q)) pre.push(gl.list[i]);
      else if (mid.length < 30 && G.includes(Q)) mid.push(gl.list[i]);
    }
    pre.sort((a, b) => a.length - b.length || a.localeCompare(b));
    return { found: [...pre, ...mid].slice(0, 40), exact: pre.find(s => s.toUpperCase() === Q) };
  };
  input.addEventListener('input', async () => {
    const q = input.value.trim();
    hint.classList.remove('is-error');
    if (!q) { close(); hint.textContent = ''; return; }
    const res = await search(q);
    if (!res) return;
    if (!res.found.length) { close(); hint.textContent = `No gene in this preview starts with or contains “${q}”.`; hint.classList.add('is-error'); return; }
    hint.textContent = `${plural(res.found.length, 'match', 'matches')}${res.found.length === 40 ? ' shown' : ''}. Use the arrow keys, then Enter.`;
    openWith(res.found);
  });
  input.addEventListener('keydown', async e => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (list.hidden && input.value.trim()) { const res = await search(input.value.trim()); if (res?.found.length) openWith(res.found); }
      if (items.length) highlight(Math.min(items.length - 1, active + 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (items.length && !list.hidden) highlight(Math.max(0, active - 1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (!list.hidden && active >= 0) return choose(items[active]);
      const q = input.value.trim();
      if (!q) return;
      const res = await search(q);
      if (res?.exact) return choose(res.exact);
      if (res && res.found.length === 1) return choose(res.found[0]);
      close();
      hint.textContent = `No gene called “${q}” in this preview. Pick one from the list.`;
      hint.classList.add('is-error');
    } else if (e.key === 'Escape') {
      if (!list.hidden) { e.preventDefault(); close(); } else { input.value = state.gene; hint.textContent = ''; }
    }
  });
  list.addEventListener('pointerdown', e => e.preventDefault());
  list.addEventListener('click', e => { const li = e.target.closest('[role="option"]'); if (li) choose(li.dataset.value); });
  input.addEventListener('blur', () => setTimeout(close, 120));
  input.addEventListener('focus', () => { geneList().catch(() => {}); });
  return h('div', { class: 'field field--grow' },
    h('label', { class: 'field__label', for: 'gene-input' }, 'Gene'),
    h('div', { class: 'combo' }, input, list),
    hint);
}
function featuredKeys() {
  const list = S.manifest.featured || [];
  return h('div', { class: 'field field--keys' },
    h('span', { class: 'field__label', id: 'featured-label' }, 'Featured genes'),
    h('div', { class: 'keys keys--plain', role: 'group', 'aria-labelledby': 'featured-label' },
      list.map(sym => h('button', { type: 'button', class: 'key key--small', 'data-gene-key': sym, 'aria-pressed': String(state.gene.toUpperCase() === sym), onclick: () => setState({ gene: sym }, { push: true }) }, sym))));
}
function syncFeatured() {
  for (const b of $$('[data-gene-key]')) b.setAttribute('aria-pressed', String(b.dataset.geneKey === state.gene.toUpperCase()));
}
function renderGeneHead(g, grid) {
  const facts = [];
  facts.push(['Whole ovary, GTEx', Number.isFinite(g.t) ? `${fmtTPM(g.t)} TPM median` : 'Not measured']);
  let trend;
  if (g.r == null) trend = 'Not measured';
  else if (g.q == null) trend = 'Not tested, median below 1 TPM';
  else if (g.q < 0.05) trend = `${g.r > 0 ? 'Rises' : 'Falls'} with age (ρ ${fmtNum(g.r)}, FDR ${fmtSci(g.q)})`;
  else trend = `No clear trend (ρ ${fmtNum(g.r)}, FDR ${fmtSci(g.q)})`;
  facts.push(['Change with age, GTEx', trend]);
  facts.push(['Highest single-cell group', grid.best ? `${grid.best.lineage.label}, ${lowerFirst(grid.best.stage.label)}` : 'Not detected']);
  paint(region('gene-head'), () => region('gene-head').replaceChildren(
    h('div', null, h('p', { class: 'gene-head__name' }, g.s), h('span', { class: 'gene-head__id' }, g.e || '')),
    h('dl', { class: 'facts' }, facts.map(([k, v]) => h('div', null, h('dt', null, k), h('dd', null, v))))));
}
function renderGeneDot(g, grid) {
  const rows = S.lineages.map(l => ({ id: l.id, label: l.label }));
  const cols = stageColumns();
  const vmax = grid.vmax > 0 ? grid.vmax : 1;
  const opts = { fmtValue: v => fmtNum(v), valueName: 'average expression', sizeName: 'of cells express it', what: g.s };
  cardActions('dot', { csv: () => gridCSV(`ovary-atlas-${g.s}-by-lineage.csv`, rows, cols, grid.cell, 'mean_log1p_cp10k', 'fraction_expressing') });
  paint(region('dot'), () => {
    const reg = region('dot');
    if (tableOn('dot')) return reg.replaceChildren(gridTable(rows, cols, grid.cell, { ...opts, caption: `${g.s} by lineage and life stage`, valueHead: 'Average expression', sizeHead: 'Share expressing' }));
    if (!grid.best) {
      return setEmpty(reg, `${g.s} is not detected in any lineage here`, state.study === 'all' ? 'No donor group with at least 10 cells shows reads of this gene. Try a gene from the featured list.' : 'This study shows no reads of this gene. Other studies may.', state.study === 'all' ? { label: 'Open AMH', run: () => openGene('AMH') } : { label: 'Show all studies', run: () => setState({ study: 'all' }) });
    }
    const host = h('div', { class: 'chart' });
    reg.replaceChildren(host);
    dotPlot(host, {
      legend: dotLegend({ vmax, fmtValue: v => fmtNum(v), valueName: 'Average expression', sizeName: 'Share of cells' }),
      key: 'dot', label: `${g.s} expression by lineage and life stage`, rows, cols, cell: grid.cell, vmax, ...opts,
      selected: state.lineage, onSelect: id => { setState({ lineage: id }); announce(`Showing each donor’s ${S.lineageById.get(id).label.toLowerCase()} below`); },
    });
  });
}
function renderGeneDonors(g) {
  const lin = S.lineageById.get(state.lineage);
  const donors = S.donors.filter(inStudy);
  const pts = [];
  for (const d of donors) {
    const ci = S.comboIndex.get(`${d.id}|${lin.id}`);
    if (ci == null) continue;
    const n = S.manifest.combos[ci][2];
    if (n < S.minCells) continue;
    const v = g.mean[ci];
    if (!Number.isFinite(v)) continue;
    const tip = { head: `${fmtNum(v)} average expression`, lines: [`${fmtPct(g.frac[ci])} of cells express it`, `${d.label}, ${studyShort(d.study)}`, d.age_detail, plural(n, `${lin.label.toLowerCase()} ${profileWord(d) === 'nuclei' ? 'nucleus' : 'cell'}`, `${lin.label.toLowerCase()} ${profileWord(d)}`)] };
    pts.push({ d, v, f: g.frac[ci], n, tip, say: tipText(tip) });
  }
  const cap = $('[data-caption="donor"]');
  if (cap) cap.textContent = `Average ${g.s} expression in each donor’s ${lin.label.toLowerCase()}, for donors with at least ${S.minCells} of these cells.`;
  cardActions('donor', { csv: pts.length ? () => downloadCSV(`ovary-atlas-${g.s}-${lin.id}-donors.csv`, ['donor_id', 'study', 'age_years', 'age_weeks', 'life_stage', 'profile', 'lineage', 'n_cells', 'mean_log1p_cp10k', 'fraction_expressing'], pts.map(p => [p.d.id, p.d.study, p.d.age_years ?? '', p.d.age_weeks ?? '', p.d.age_group, p.d.profile, lin.id, p.n, round(p.v), round(p.f)])) : null });
  paint(region('donor'), () => {
    const reg = region('donor');
    if (!pts.length) {
      return setEmpty(reg, `No donor has ${S.minCells} or more ${lin.label.toLowerCase()} cells with ${g.s} measured`, state.study === 'all' ? 'Pick another lineage with the menu above.' : 'Other studies may have these cells.', state.study === 'all' ? null : { label: 'Show all studies', run: () => setState({ study: 'all' }) });
    }
    if (tableOn('donor')) {
      const sorted = [...pts].sort((a, b) => ageKey(a.d) - ageKey(b.d));
      return reg.replaceChildren(h('div', { class: 'table-wrap' }, h('table', { class: 'table table--pinned' },
        h('caption', { class: 'visually-hidden' }, `${g.s} in each donor’s ${lin.label.toLowerCase()}`),
        h('thead', null, h('tr', null, ['Donor', 'Age', 'Profile', 'Cells', 'Average expression', 'Share expressing'].map((t, i) => h('th', { scope: 'col', class: i >= 3 ? 'num' : null }, t)))),
        h('tbody', null, sorted.map(p => h('tr', null,
          h('th', { scope: 'row' }, h('span', { class: 'mono-id' }, p.d.label), h('span', { class: 'sub' }, studyShort(p.d.study))),
          h('td', null, p.d.age_detail), h('td', null, p.d.profile === 'nuclei' ? 'Nuclei' : 'Cells'),
          h('td', { class: 'num' }, fmtInt(p.n)), h('td', { class: 'num' }, fmtNum(p.v)), h('td', { class: 'num' }, fmtPct(p.f))))))));
    }
    const host = h('div', { class: 'chart' });
    reg.replaceChildren(...[profileLegend(pts.map(p => p.d)), host].filter(Boolean));
    const yMax = niceMax(Math.max(...pts.map(p => p.v), 0.1));
    lifespanChart(host, { key: 'donor', label: `${g.s} in each donor’s ${lin.label.toLowerCase()}, by age`, height: 270, layoutDonors: donors, yMax, yTick: fmtTick, points: pts });
  });
}
function tpmTicks(v1, ih) {
  const out = [];
  let lastY = Infinity;
  for (const t of TPM_TICKS) {
    const v = Math.log2(t + 1);
    if (v > v1 + 1e-9) break;
    const yy = ih - (v / v1) * ih;
    if (lastY - yy >= 22 || !out.length) { out.push({ v, label: tpmTickLabel(t) }); lastY = yy; }
  }
  return out;
}
function renderGeneBulk(g) {
  const cap = $('[data-caption="bulk"]');
  const recById = S.gtexById || new Map();
  const pts = [];
  S.gtexSamples.forEach(([sample, decade], j) => {
    const v = g.bulk[j];
    if (!Number.isFinite(v)) return;
    const tpm = 2 ** v - 1;
    const rec = recById.get(sample);
    const tip = { head: `${fmtTPM(tpm)} TPM`, lines: [rec?.tissue_sample ?? sample, `Age ${decadeLabel(decade)}`, rec?.notes ? `Slide: ${rec.notes.length > 90 ? `${rec.notes.slice(0, 88)}…` : rec.notes}` : null] };
    pts.push({ decade, v, tpm, sample, tip, say: tipText(tip) });
  });
  if (cap) {
    let t = `GTEx bulk RNA. This includes one dot per ovary and bar = decade median. Not affected by the study filter.`;
    if (g.q != null) t = `GTEx bulk RNA. This includes one dot per ovary and bar = decade median, Spearman ρ with age = ${fmtNum(g.r)}, FDR = ${fmtSci(g.q)} over ${fmtInt(S.manifest.gtex.n_tested)} genes.`;
    else if (g.r != null) t = `GTEx bulk RNA. This includes one dot per ovary and bar = decade median. Not tested for an age trend because the median is below 1 TPM.`;
    cap.textContent = t;
  }
  cardActions('bulk', { csv: pts.length ? () => downloadCSV(`ovary-atlas-${g.s}-gtex.csv`, ['sample', 'age_decade', 'tpm', 'log2_tpm_plus_1'], pts.map(p => [p.sample, p.decade, round(p.tpm, 3), round(p.v)])) : null });
  paint(region('bulk'), () => {
    const reg = region('bulk');
    if (!pts.length) return setEmpty(reg, `GTEx did not measure ${g.s}`, 'This gene is not in the GTEx expression table, so only single-cell data are shown.', { label: 'See genes that change with age', run: () => $('#age-genes')?.scrollIntoView({ behavior: 'smooth', block: 'start' }) });
    if (tableOn('bulk')) {
      return reg.replaceChildren(h('div', { class: 'table-wrap' }, h('table', { class: 'table' },
        h('caption', { class: 'visually-hidden' }, `${g.s} in GTEx ovaries by age decade`),
        h('thead', null, h('tr', null, ['Age decade', 'Ovaries', 'Median TPM', 'Lowest TPM', 'Highest TPM'].map((t, i) => h('th', { scope: 'col', class: i ? 'num' : null }, t)))),
        h('tbody', null, S.decades.map(dec => {
          const v = pts.filter(p => p.decade === dec).map(p => p.tpm);
          return h('tr', null, h('th', { scope: 'row' }, decadeLabel(dec)), h('td', { class: 'num' }, fmtInt(v.length)), h('td', { class: 'num' }, fmtTPM(median(v))), h('td', { class: 'num' }, v.length ? fmtTPM(Math.min(...v)) : '–'), h('td', { class: 'num' }, v.length ? fmtTPM(Math.max(...v)) : '–'));
        })))));
    }
    const host = h('div', { class: 'chart' });
    reg.replaceChildren(host);
    const vmax = Math.max(...pts.map(p => p.v), 1);
    const ih = 280 - 32 - 44;
    decadeSwarm(host, { key: 'bulk', label: `${g.s} in GTEx ovaries by age decade`, decades: S.decades, points: pts, y0: 0, y1: vmax * 1.04, ticks: tpmTicks(vmax * 1.04, ih), yTitle: 'TPM', medians: true, height: 280 });
  });
}
function renderAgeGenes() {
  const reg = region('age');
  loadJSON('age_genes.json').then(ag => {
    if (state.tab !== 'genes') return;
    const table = (title, list, id) => h('div', null, h('h4', { id }, title), h('div', { class: 'table-wrap' }, h('table', { class: 'table table--genes', 'aria-labelledby': id },
      h('thead', null, h('tr', null, h('th', { scope: 'col' }, 'Gene'), h('th', { scope: 'col', class: 'num' }, 'ρ'), h('th', { scope: 'col', class: 'num' }, 'FDR'), h('th', { scope: 'col', class: 'num' }, h('span', { class: 'when-wide' }, 'Median TPM'), h('span', { class: 'when-narrow' }, h('span', { class: 'visually-hidden' }, 'Median '), 'TPM')))),
      h('tbody', null, list.map(r => h('tr', null, h('th', { scope: 'row' }, geneButton(r.s)), h('td', { class: 'num' }, fmtNum(r.rho)), h('td', { class: 'num' }, fmtSci(r.q)), h('td', { class: 'num' }, fmtTPM(r.tpm))))))));
    paint(reg, () => reg.replaceChildren(
      h('div', { class: 'split' }, table('Higher in older ovaries', ag.up, 'age-up'), table('Lower in older ovaries', ag.down, 'age-down'))));
  }).catch(err => setError(reg, 'the age trend table', err, () => renderAgeGenes()));
}

/* ------------------------------------------------------------------ Hormones */
let hormoneToken = 0;
VIEWS.hormones = {
  mount() {
    const tb = $('[data-toolbar="hormones"]');
    tb.append(h('div', { class: 'field field--keys' },
      h('span', { class: 'field__label', id: 'hormone-label' }, 'Hormone'),
      h('div', { class: 'keys keys--plain', role: 'group', 'aria-labelledby': 'hormone-label' },
        S.hormones.map(hz => h('button', { type: 'button', class: 'key key--small', 'data-hormone-key': hz.id, 'aria-pressed': String(state.hormone === hz.id), 'aria-label': hz.name, onclick: () => setState({ hormone: hz.id }) }, hormoneShort(hz))))),
    studyField('hormones'));
  },
  async update() {
    for (const b of $$('[data-hormone-key]')) b.setAttribute('aria-pressed', String(b.dataset.hormoneKey === state.hormone));
    const hz = S.hormones.find(x => x.id === state.hormone);
    paint(region('recipe'), () => renderRecipe(hz));
    const token = ++hormoneToken;
    if (!jsonCache.has('hormones.json')) setLoading(region('make'), 'chart');
    let scores;
    try { scores = await loadJSON('hormones.json'); } catch (err) {
      if (token === hormoneToken) setError(region('make'), 'the hormone scores', err, () => setState({}, { force: true }));
    }
    if (token !== hormoneToken || state.tab !== 'hormones') return;
    if (scores) renderMake(hz, scores);
    const receptors = hz.receptors || [];
    if (!receptors.every(s => geneCache.has(s.toUpperCase()))) setLoading(region('hear'), 'multiples');
    let genes;
    try { genes = await Promise.all(receptors.map(s => getGene(s))); } catch (err) {
      if (token === hormoneToken) setError(region('hear'), 'the receptor genes', err, () => setState({}, { force: true }));
      return;
    }
    if (token !== hormoneToken || state.tab !== 'hormones') return;
    renderReceptors(hz, receptors, genes);
  },
};
const hormoneShort = hz => hz.short || (hz.name.length > 16 ? hz.id.toUpperCase() : hz.name);
function renderRecipe(hz) {
  const reg = region('recipe');
  const genes = hz.genes || [];
  const formula = genes.length === 1 ? ['log(1 + ', tok(genes[0]), ')'] : ['log(1 + geomean(', genes.flatMap((g, i) => (i ? [', ', tok(g)] : [tok(g)])), '))'];
  reg.replaceChildren(h('div', { class: 'recipe' },
    h('div', { class: 'recipe__formula', role: 'math', 'aria-label': genes.length === 1 ? `Score equals log of 1 plus ${genes[0]}` : `Score equals log of 1 plus the geometric mean of ${genes.join(', ')}` },
      h('span', { class: 'cm' }, 'per donor and lineage, from counts per 10,000'), h('br'), 'score = ', formula),
    h('dl', null,
      h('dt', null, 'Type'), h('dd', null, hz.kind),
      h('dt', null, genes.length > 1 ? 'Made with' : 'Gene'), h('dd', null, h('span', { class: 'genes-inline' }, genes.map(geneButton))),
      h('dt', null, 'Acts through'), h('dd', null, h('span', { class: 'genes-inline' }, (hz.receptors || []).map(geneButton))),
      h('dt', null, 'Biology'), h('dd', null, hz.note),
      h('dt', null, 'Reading it'), h('dd', null, genes.length > 1 ? 'A score of 0 means at least one enzyme was not detected. Dot size is the share of cells that carry every one of them at once.' : 'The score is the gene’s own average level. Dot size is the share of cells that express it.'))));
}
function tok(text) { return h('span', { class: 'tok' }, text); }
function renderMake(hz, scores) {
  const rec = scores.find(x => x.id === hz.id);
  const score = rec ? Float64Array.from(rec.score, v => (v == null ? NaN : v)) : new Float64Array(0);
  const coexp = rec ? Float64Array.from(rec.coexp, v => (v == null ? NaN : v)) : new Float64Array(0);
  const grid = gridCells(ci => score[ci], ci => coexp[ci]);
  const rows = S.lineages.map(l => ({ id: l.id, label: l.label }));
  const cols = stageColumns();
  const vmax = grid.vmax > 0 ? grid.vmax : 1;
  const multi = (hz.genes || []).length > 1;
  const opts = { fmtValue: v => fmtNum(v), valueName: 'producer score', sizeName: multi ? 'of cells carry every enzyme' : 'of cells express it', what: (hz.genes || []).join(' and ') };
  cardActions('make', { csv: () => gridCSV(`ovary-atlas-${hz.id}-producers.csv`, rows, cols, grid.cell, 'producer_score', multi ? 'fraction_coexpressing' : 'fraction_expressing') });
  paint(region('make'), () => {
    const reg = region('make');
    if (!rec) return setEmpty(reg, 'No score for this hormone', 'The data build did not include this hormone. Rebuild the data to add it.', null);
    if (tableOn('make')) return reg.replaceChildren(gridTable(rows, cols, grid.cell, { ...opts, caption: `${hz.name} producer score by lineage and life stage`, valueHead: 'Producer score', sizeHead: multi ? 'Share with every enzyme' : 'Share expressing' }));
    if (!grid.best) return setEmpty(reg, `No lineage here carries every enzyme for ${lowerFirst(hz.name)}`, 'At least one enzyme was not detected in any group with 10 or more cells.', state.study === 'all' ? null : { label: 'Show all studies', run: () => setState({ study: 'all' }) });
    const host = h('div', { class: 'chart' });
    reg.replaceChildren(host);
    dotPlot(host, { key: 'make', label: `${hz.name} producer score by lineage and life stage`, rows, cols, cell: grid.cell, vmax, ...opts, legend: dotLegend({ vmax, fmtValue: v => fmtNum(v), valueName: 'Producer score', sizeName: multi ? 'Share with every enzyme' : 'Share of cells', tickSep: ', ' }) });
  });
}
function renderReceptors(hz, receptors, genes) {
  cardActions('hear', { csv: receptors.length ? () => downloadCSV(`ovary-atlas-${hz.id}-receptors.csv`, ['gene', 'lineage', 'life_stage', 'mean_log1p_cp10k', 'fraction_expressing', 'donors', 'cells', 'status'], receptors.flatMap((sym, i) => {
    const g = genes[i];
    if (!g) return [];
    const grid = gridCells(ci => g.mean[ci], ci => g.frac[ci]);
    return S.lineages.flatMap(l => S.ageGroups.map(a => {
      const x = grid.cell(l.id, a.id);
      return [sym, l.id, a.id, x.status === 'ok' ? round(x.value) : '', x.status === 'ok' ? round(x.size) : '', x.status === 'none' ? 0 : x.donors, x.status === 'none' ? 0 : x.cells, x.status];
    }));
  })) : null });
  paint(region('hear'), () => {
    const reg = region('hear');
    if (!receptors.length) return setEmpty(reg, 'No receptors listed', 'This hormone has no receptor genes in the data build.', null);
    const rows = S.lineages.map(l => ({ id: l.id, label: l.label }));
    const cols = stageColumns({ notes: false, compact: true });
    if (tableOn('hear')) {
      return reg.replaceChildren(...receptors.map((sym, i) => {
        const g = genes[i];
        if (!g) return h('p', { class: 'chart-note' }, `${sym} is not in this preview.`);
        const grid = gridCells(ci => g.mean[ci], ci => g.frac[ci]);
        return h('div', { class: 'stack' }, h('h4', null, sym), gridTable(rows, cols, grid.cell, { fmtValue: v => fmtNum(v), caption: `${sym} by lineage and life stage`, valueHead: 'Average expression', sizeHead: 'Share expressing' }));
      }));
    }
    const wrap = h('div', { class: `multiples multiples--3` });
    reg.replaceChildren(dotLegend({ vmax: 1, fmtValue: () => 'highest', valueName: 'Average expression, each gene to its own highest group', sizeName: 'Share of cells', compact: true, tickSep: ', ' }), wrap);
    receptors.forEach((sym, i) => {
      const g = genes[i];
      const host = h('div', { class: 'chart' });
      const hid = uid('rec');
      const panel = h('div', { class: 'multiple', role: 'group', 'aria-labelledby': hid }, h('h4', { id: hid }, geneButton(sym)));
      wrap.append(panel);
      if (!g) { panel.append(h('p', { class: 'multiple__stat' }, 'Not in this preview’s gene list')); return; }
      const grid = gridCells(ci => g.mean[ci], ci => g.frac[ci]);
      panel.append(h('p', { class: 'multiple__stat' }, grid.best ? `Highest: ${grid.best.lineage.label.toLowerCase()}, ${lowerFirst(stageLabel(grid.best.stage))} (${plural(grid.best.cell.donors, 'donor')})` : 'Not detected in any lineage'), host);
      if (!grid.best) return;
      dotPlot(host, { key: `hear-${sym}`, label: `${sym} by lineage and life stage`, rows, cols, cell: grid.cell, vmax: grid.vmax, compact: true, fmtValue: v => fmtNum(v), valueName: 'average expression', sizeName: 'of cells express it', what: sym });
    });
  });
}

/* ------------------------------------------------------------------ Donors */
VIEWS.donors = {
  mount() {
    $('[data-toolbar="donors"]').append(studyField('donors'), searchField('donor-search', 'Find a donor', 'q', 'Donor, study or assay'), checkField('donor-flagged', 'Unusual mix only', 'flagged'));
  },
  update() {
    const rows = donorRows();
    cardActions('donors', { table: false, csv: () => donorsCSV(rows) });
    paint(region('donors'), () => renderDonorTable(rows));
  },
};
function donorRows() {
  const q = state.q.trim().toLowerCase();
  let rows = S.donors.filter(inStudy);
  if (state.flagged === '1') rows = rows.filter(d => d.deviation?.flag);
  if (q) rows = rows.filter(d => [d.label, d.id, studyShort(d.study), d.assay, d.age_detail].some(s => String(s).toLowerCase().includes(q)));
  const k = state.sort, dir = state.dir === 'desc' ? -1 : 1;
  const val = d => {
    switch (k) {
      case 'donor': return d.label;
      case 'age': return ageKey(d);
      case 'stage': return S.ageIndex.get(d.age_group) ?? 99;
      case 'profile': return d.profile;
      case 'assay': return d.assay;
      case 'cells': return d.n_cells;
      case 'mix': return d.deviation?.flag ? 2000 + Math.abs(d.deviation.z || 0) : d.deviation?.assessed ? 1000 + Math.abs(d.deviation.z || 0) : 0;
      default: return shareOf(d, k);
    }
  };
  return rows.sort((a, b) => {
    const va = val(a), vb = val(b);
    const c = typeof va === 'string' ? va.localeCompare(vb, 'en', { numeric: true }) : va - vb;
    return c * dir || ageKey(a) - ageKey(b) || a.label.localeCompare(b.label, 'en', { numeric: true });
  });
}
function sortHead(label, key, { num = false, view = 'donors', cls = '' } = {}) {
  const sKey = view === 'donors' ? 'sort' : 'hsort', dKey = view === 'donors' ? 'dir' : 'hdir';
  const active = state[sKey] === key;
  const th = h('th', { scope: 'col', class: [num ? 'num' : '', cls].filter(Boolean).join(' ') || null, 'aria-sort': active ? (state[dKey] === 'desc' ? 'descending' : 'ascending') : null },
    h('button', { type: 'button', class: 'sort', 'data-focus-key': `${view}-sort-${key}`, onclick: () => setState({ [sKey]: key, [dKey]: active && state[dKey] === 'asc' ? 'desc' : active ? 'asc' : (num ? 'desc' : 'asc') }) }, label));
  return th;
}
function flagText(d) {
  const dev = d.deviation || {};
  const lin = S.lineageById.get(dev.lineage)?.label ?? dev.lineage;
  return `Unusual: ${String(lin).toLowerCase()} ${fmtNum(dev.share, 1)}%, study median ${fmtNum(dev.study_median, 1)}%`;
}
function mixCell(d) {
  const dev = d.deviation || {};
  if (!dev.assessed) return h('td', { class: 'muted mix col-wide' }, `Not judged: ${dev.reason ? dev.reason.charAt(0).toLowerCase() + dev.reason.slice(1) : 'not enough data'}`);
  if (dev.flag) return h('td', { class: 'mix col-wide' }, h('span', { class: 'cell-flag' }, icon('flag'), h('span', null, flagText(d))));
  return h('td', { class: 'muted mix col-wide' }, 'Typical for its study');
}
function ageCell(d) {
  if (d.age_years != null) return h('td', { class: 'nowrap' }, `${d.age_years} years`);
  if (d.age_weeks != null) {
    const cs = /Carnegie stage (\d+)/.exec(d.age_detail || '');
    return h('td', { class: 'nowrap' }, `${d.age_weeks} weeks`, h('span', { class: 'sub' }, cs ? `Carnegie stage ${cs[1]}` : 'Post-fertilization'));
  }
  return h('td', { class: 'nowrap' }, h('span', { class: 'muted' }, d.age_group === 'na' ? 'Adult, age n/a' : 'Not reported'));
}
function renderDonorTable(rows) {
  const reg = region('donors');
  if (!rows.length) {
    return setEmpty(reg, 'No donors match these filters', state.flagged === '1' ? 'No donor in this selection has an unusual mix of cells.' : 'Try a shorter search or another study.', { label: 'Clear filters', run: () => setState({ q: '', flagged: '0', study: 'all' }) });
  }
  reg.replaceChildren(
    h('p', { class: 'table-count', 'aria-live': 'polite' }, plural(rows.length, 'donor')),
    h('div', { class: 'table-wrap table-wrap--page' }, h('table', { class: 'table table--pinned table--wide table--flush table--donors' },
      h('caption', { class: 'visually-hidden' }, 'Donors and the share of their cells in each lineage'),
      h('thead', null, h('tr', null,
        sortHead('Donor', 'donor'), sortHead('Age', 'age'), sortHead('Assay', 'assay'), sortHead('Cells', 'cells', { num: true }),
        S.lineages.map(l => sortHead(l.label, l.id, { num: true })), sortHead('Mix of cells', 'mix', { cls: 'col-wide' }))),
      h('tbody', null, rows.map(d => {
        const dev = d.deviation || {};
        return h('tr', null,
          h('th', { scope: 'row' }, h('span', { class: 'mono-id' }, d.label), h('span', { class: 'sub' }, studyShort(d.study)), dev.flag ? h('span', { class: 'sub flag-note' }, icon('flag'), h('span', null, flagText(d))) : null),
          ageCell(d),
          h('td', { class: 'nowrap' }, d.assay, h('span', { class: 'sub' }, d.profile === 'nuclei' ? 'Nuclei' : 'Whole cells')),
          h('td', { class: 'num' }, fmtInt(d.n_cells)),
          S.lineages.map(l => h('td', { class: `num${dev.flag && dev.lineage === l.id ? ' is-flagged-value' : ''}` }, fmtPct(shareOf(d, l.id), 1))),
          mixCell(d));
      })))));
}
function donorsCSV(rows) {
  downloadCSV('ovary-atlas-donors.csv',
    ['donor_id', 'study', 'label', 'age_years', 'age_weeks', 'life_stage', 'age_detail', 'profile', 'assay', 'n_cells', ...S.lineages.map(l => `n_${l.id}`), ...S.lineages.map(l => `share_${l.id}`), 'mix_assessed', 'mix_flag', 'mix_lineage', 'mix_median_based_z', 'mix_share_pct', 'mix_study_median_pct', 'mix_note'],
    rows.map(d => {
      const dev = d.deviation || {};
      return [d.id, d.study, d.label, d.age_years ?? '', d.age_weeks ?? '', d.age_group, d.age_detail, d.profile, d.assay, d.n_cells,
        ...S.lineages.map(l => d.composition[l.id] ?? 0), ...S.lineages.map(l => round(shareOf(d, l.id))),
        dev.assessed ? 1 : 0, dev.flag ? 1 : 0, dev.lineage ?? '', dev.z ?? '', dev.share ?? '', dev.study_median ?? '', dev.reason ?? ''];
    }));
}

/* ------------------------------------------------------------------ Histology */
const gtexLink = rec => `https://gtexportal.org/home/histologyPage/${encodeURIComponent(rec.tissue_sample)}`;
VIEWS.histology = {
  mount() {
    const feat = h('select', { class: 'select', id: 'hist-feature', 'data-sync': 'feature' }, h('option', { value: 'all' }, 'All findings'), S.features.map(f => h('option', { value: f.id }, f.label)));
    feat.addEventListener('change', () => setState({ feature: feat.value }));
    const dec = h('select', { class: 'select', id: 'hist-decade', 'data-sync': 'decade' }, h('option', { value: 'all' }, 'All ages'), S.decades.map(d => h('option', { value: d }, decadeLabel(d))));
    dec.addEventListener('change', () => setState({ decade: dec.value }));
    $('[data-toolbar="histology"]').append(field('Finding', feat), field('Age decade', dec), searchField('hist-search', 'Search the notes', 'hq', 'Words in the slide notes'), checkField('hist-review', 'Flagged for review only', 'review'));
  },
  async update() {
    if (!S.gtex) {
      ['feat', 'ster', 'samples'].forEach(n => setLoading(region(n), n === 'samples' ? 'table' : n === 'feat' ? 'multiples' : 'chart'));
      try { await ensureGtex(); } catch (err) {
        const retry = () => setState({}, { force: true });
        setError(region('feat'), 'the GTEx data', err, retry);
        setError(region('ster'), 'the GTEx data', err, retry);
        setError(region('samples'), 'the GTEx data', err, retry);
        return;
      }
      if (state.tab !== 'histology') return;
    }
    cardActions('feat', { csv: () => featuresCSV() });
    paint(region('feat'), renderFeatures);
    cardActions('ster', { csv: () => samplesCSV(S.gtex) });
    paint(region('ster'), renderSteroid);
    const rows = sampleRows();
    cardActions('samples', { table: false, csv: () => samplesCSV(rows) });
    paint(region('samples'), () => renderSamples(rows));
  },
};
async function ensureGtex() {
  if (S.gtex) return S.gtex;
  const recs = await loadJSON('gtex.json');
  S.gtex = recs;
  S.gtexById = new Map(recs.map(r => [r.sample, r]));
  return recs;
}
function featureCounts() {
  const out = new Map();
  for (const f of S.features) for (const dec of S.decades) {
    const pool = S.gtex.filter(r => r.decade === dec);
    out.set(`${f.id}|${dec}`, { k: pool.filter(r => r.flags?.[f.id]).length, n: pool.length });
  }
  return out;
}
function renderFeatures() {
  const reg = region('feat');
  const counts = featureCounts();
  if (tableOn('feat')) {
    return reg.replaceChildren(h('div', { class: 'table-wrap' }, h('table', { class: 'table table--pinned' },
      h('caption', { class: 'visually-hidden' }, 'Share of GTEx ovaries whose slide notes mention each finding, by age decade'),
      h('thead', null, h('tr', null, h('th', { scope: 'col' }, 'Finding'), h('th', { scope: 'col' }, 'Source'), S.decades.map(d => h('th', { scope: 'col', class: 'num' }, decadeLabel(d))))),
      h('tbody', null, S.features.map(f => h('tr', null, h('th', { scope: 'row' }, f.label), h('td', null, f.source === 'gtex' ? 'GTEx category' : 'Note text'),
        S.decades.map(d => { const c = counts.get(`${f.id}|${d}`); return h('td', { class: 'num' }, c.n ? `${fmtPct(c.k / c.n)} (${c.k}/${c.n})` : '–'); })))))));
  }
  let maxShare = 0;
  for (const c of counts.values()) if (c.n) maxShare = Math.max(maxShare, c.k / c.n);
  const yMax = Math.min(1, niceMax(maxShare || 0.1));
  const grid = h('div', { class: 'multiples' });
  reg.replaceChildren(grid);
  const filtering = state.feature !== 'all' || state.decade !== 'all';
  for (const f of S.features) {
    const host = h('div', { class: 'chart' });
    const hid = uid('feat');
    grid.append(h('div', { class: 'multiple', role: 'group', 'aria-labelledby': hid }, h('h4', { id: hid }, f.label), h('p', { class: 'multiple__stat' }, f.source === 'gtex' ? 'GTEx category' : 'From the note text'), host));
    const W = Math.max(Math.floor(host.clientWidth), 200), H = 150;
    const m = { l: 40, r: 4, t: 18, b: 26 };
    const iw = W - m.l - m.r, ih = H - m.t - m.b;
    const bw = iw / S.decades.length;
    const y = v => m.t + ih - (v / yMax) * ih;
    const svg = sv('svg', { width: W, height: H, viewBox: `0 0 ${W} ${H}` });
    for (const t of [0, yMax / 2, yMax]) {
      svg.append(sv('line', { class: 'grid-line', x1: m.l, x2: W - m.r, y1: y(t), y2: y(t) }));
      svg.append(sv('text', { x: m.l - 6, y: y(t) + 4, 'text-anchor': 'end', class: 't-muted', text: `${Math.round(t * 100)}%` }));
    }
    const marks = [];
    let best = null;
    S.decades.forEach((dec, j) => {
      const c = counts.get(`${f.id}|${dec}`);
      const v = c.n ? c.k / c.n : 0;
      const w = Math.min(24, bw * 0.62);
      const x = m.l + bw * (j + 0.5) - w / 2;
      const on = (state.feature === 'all' || state.feature === f.id) && (state.decade === 'all' || state.decade === dec);
      const path = barPath(x, y(v), w, y(0));
      if (path) svg.append(sv('path', { class: `bar${filtering && !on ? ' bar--quiet' : ''}`, d: path }));
      svg.append(sv('text', { x: x + w / 2, y: H - 8, 'text-anchor': 'middle', class: 't-muted', text: decadeLabel(dec).replace(/–\d+$/, 's') }));
      const tip = { head: `${fmtPct(v)} of ovaries`, lines: [`${c.k} of ${c.n} aged ${decadeLabel(dec)}`, f.label] };
      marks.push({ box: { x, y: Math.min(y(v), y(0) - 6), w, h: Math.max(y(0) - y(v), 6) }, tip, say: tipText(tip), dec });
      if (!best || v > best.v) best = { v, x: x + w / 2, y: y(v) };
    });
    svg.append(sv('line', { class: 'axis-line', x1: m.l, x2: W - m.r, y1: y(0), y2: y(0) }));
    if (best && best.v > 0) svg.append(sv('text', { x: best.x, y: best.y - 5, 'text-anchor': 'middle', class: 't-strong', text: fmtPct(best.v) }));
    host.replaceChildren(svg);
    interactive(svg, marks, {
      key: `feat-${f.id}`, label: `${f.label}: share of ovaries by age decade`,
      onSelect: mk => {
        const same = state.feature === f.id && state.decade === mk.dec;
        setState(same ? { feature: 'all', decade: 'all' } : { feature: f.id, decade: mk.dec });
        const n = sampleRows().length;
        announce(same ? 'Filters cleared' : `Sample table shows ${plural(n, 'ovary', 'ovaries')} aged ${decadeLabel(mk.dec)} with ${f.label.toLowerCase()}`);
      },
    });
  }
}
function featuresCSV() {
  const counts = featureCounts();
  const rows = [];
  for (const f of S.features) for (const d of S.decades) { const c = counts.get(`${f.id}|${d}`); rows.push([f.id, f.source, d, c.k, c.n, c.n ? round(c.k / c.n) : '']); }
  downloadCSV('ovary-atlas-gtex-findings.csv', ['finding', 'source', 'age_decade', 'ovaries_with_finding', 'ovaries', 'share'], rows);
}
function renderSteroid() {
  const reg = region('ster');
  const recs = S.gtex.filter(r => Number.isFinite(r.steroid_z));
  const cap = $('[data-caption="ster"]');
  if (cap) cap.replaceChildren(`Each ovary’s combined score for ${S.manifest.gtex.steroidogenic_genes.length} steroid-related genes (${S.manifest.gtex.steroidogenic_genes.join(', ')}), as a median-based `, h('span', { class: 'nowrap' }, 'z-score'), ` against ovaries of similar age.`);
  if (tableOn('ster')) {
    const sorted = [...recs].sort((a, b) => b.steroid_z - a.steroid_z);
    return reg.replaceChildren(h('div', { class: 'table-wrap table-wrap--page' }, h('table', { class: 'table table--pinned' },
      h('caption', { class: 'visually-hidden' }, 'Steroid-gene scores of GTEx ovaries, highest first'),
      h('thead', null, h('tr', null, ['Sample', 'Age', 'Compared with', 'Median-based z', 'Review'].map((t, i) => h('th', { scope: 'col', class: i === 3 ? 'num' : null }, t)))),
      h('tbody', null, sorted.map(r => h('tr', null, h('th', { scope: 'row' }, h('span', { class: 'mono-id' }, r.tissue_sample)), h('td', null, decadeLabel(r.decade)), h('td', null, `Ages ${r.steroid_ref}`), h('td', { class: 'num' }, fmtNum(r.steroid_z, 1)), h('td', null, r.steroid_high ? 'Flagged' : '')))))));
  }
  const host = h('div', { class: 'chart' });
  const swatch = cls => sv('svg', { width: 12, height: 12, viewBox: '0 0 12 12', 'aria-hidden': 'true', class: 'chart' }, sv('circle', { class: cls, cx: 6, cy: 6, r: 4.5 }));
  reg.replaceChildren(h('div', { class: 'legend' }, h('span', { class: 'legend__item' }, swatch('dot--flag'), 'Flagged for review'), h('span', { class: 'legend__item' }, swatch('dot--quiet'), 'Other ovaries')), host);
  const zs = recs.map(r => r.steroid_z);
  const lo = Math.floor(Math.min(-3, ...zs)), hi = Math.ceil(Math.max(4, ...zs) + 0.5);
  const ticks = [];
  for (let t = Math.ceil(lo / 2) * 2; t <= hi; t += 2) ticks.push({ v: t, label: t < 0 ? `${MINUS}${Math.abs(t)}` : String(t) });
  const pts = recs.map(r => {
    const tip = { head: `z ${fmtNum(r.steroid_z, 1)}`, lines: [r.tissue_sample, `Age ${decadeLabel(r.decade)}, compared with ages ${r.steroid_ref}`, r.steroid_high ? 'Flagged for review' : null, r.notes ? `Slide: ${r.notes.length > 90 ? `${r.notes.slice(0, 88)}…` : r.notes}` : null] };
    return { decade: r.decade, v: r.steroid_z, cls: r.steroid_high ? 'dot--flag' : 'dot--quiet', tip, say: tipText(tip) };
  });
  decadeSwarm(host, { key: 'ster', label: 'Steroid-gene score of each GTEx ovary by age decade', decades: S.decades, points: pts, y0: lo, y1: hi, ticks, yTitle: 'Median-based z', medians: false, height: 300, ref: { v: 3, label: 'Review threshold, z = 3' } });
}
function sampleRows() {
  if (!S.gtex) return [];
  const q = state.hq.trim().toLowerCase();
  let rows = S.gtex.filter(r => (state.feature === 'all' || r.flags?.[state.feature]) && (state.decade === 'all' || r.decade === state.decade) && (state.review !== '1' || r.steroid_high));
  if (q) rows = rows.filter(r => `${r.tissue_sample} ${r.sample} ${r.notes || ''}`.toLowerCase().includes(q));
  const dir = state.hdir === 'desc' ? -1 : 1;
  const AUTO = ['None', 'Mild', 'Moderate', 'Severe'];
  const val = r => {
    switch (state.hsort) {
      case 'sample': return r.tissue_sample;
      case 'z': return Number.isFinite(r.steroid_z) ? r.steroid_z : -1e9;
      case 'rin': return Number.isFinite(r.rin) ? r.rin : -1;
      case 'ischemic': return Number.isFinite(r.ischemic_min) ? r.ischemic_min : -1;
      case 'autolysis': { const i = AUTO.indexOf(r.autolysis); return i < 0 ? 99 : i; }
      default: return S.decades.indexOf(r.decade);
    }
  };
  return rows.sort((a, b) => {
    const va = val(a), vb = val(b);
    const c = typeof va === 'string' ? va.localeCompare(vb) : va - vb;
    return c * dir || a.tissue_sample.localeCompare(b.tissue_sample);
  });
}
function renderSamples(rows) {
  const reg = region('samples');
  if (!rows.length) {
    return setEmpty(reg, 'No ovaries match these filters', 'Try another finding, a wider age range or a shorter search.', { label: 'Clear filters', run: () => setState({ feature: 'all', decade: 'all', review: '0', hq: '' }) });
  }
  const findings = r => S.features.filter(f => r.flags?.[f.id]).map(f => f.label);
  reg.replaceChildren(
    h('p', { class: 'table-count', 'aria-live': 'polite' }, plural(rows.length, 'ovary', 'ovaries')),
    h('div', { class: 'table-wrap table-wrap--page' }, h('table', { class: 'table table--pinned table--wide table--flush table--restack' },
      h('caption', { class: 'visually-hidden' }, 'GTEx ovaries with slide findings, steroid-gene score and sample quality'),
      h('thead', null, h('tr', null,
        sortHead('Sample', 'sample', { view: 'hist' }), sortHead('Age', 'decade', { view: 'hist' }), h('th', { scope: 'col', class: 'th-plain' }, 'Findings'), sortHead('Steroid z', 'z', { num: true, view: 'hist' }),
        sortHead('RIN', 'rin', { num: true, view: 'hist' }), sortHead('Ischemic time, min', 'ischemic', { num: true, view: 'hist' }), sortHead('Autolysis', 'autolysis', { view: 'hist' }), h('th', { scope: 'col', class: 'th-plain' }, 'Pathologist notes'))),
      h('tbody', null, rows.map(r => h('tr', null,
        h('th', { scope: 'row', class: 'nowrap' }, h('a', { href: gtexLink(r), rel: 'noopener', target: '_blank', class: 'mono-id', 'aria-label': `${r.tissue_sample}, open the slide on the GTEx Portal` }, r.tissue_sample)),
        h('td', { class: 'nowrap', 'data-label': 'Age' }, decadeLabel(r.decade)),
        h('td', { class: 'findings', 'data-label': 'Findings' }, findings(r).map((l, i) => (i ? lowerFirst(l) : l)).join(', ') || h('span', { class: 'muted' }, 'None noted')),
        h('td', { class: `num${r.steroid_high ? ' is-flagged-value' : ''}`, 'data-label': 'Steroid z' }, r.steroid_high ? h('span', { class: 'cell-flag' }, icon('flag'), fmtNum(r.steroid_z, 1)) : fmtNum(r.steroid_z, 1)),
        h('td', { class: 'num', 'data-label': 'RIN' }, Number.isFinite(r.rin) ? fmtNum(r.rin, 1) : '–'),
        h('td', { class: 'num', 'data-label': 'Ischemic time, min' }, fmtInt(r.ischemic_min)),
        h('td', { 'data-label': 'Autolysis' }, r.autolysis || '–'),
        h('td', { class: 'notes', 'data-label': 'Pathologist notes' }, h('span', { class: 'note-text' }, r.notes || '–'))))))));
}
function samplesCSV(rows) {
  downloadCSV('ovary-atlas-gtex-ovaries.csv',
    ['sample', 'tissue_sample', 'subject', 'age_decade', ...S.features.map(f => f.id), 'steroid_score', 'steroid_z', 'steroid_reference_ages', 'steroid_flag', 'rin', 'ischemic_min', 'autolysis', 'notes'],
    rows.map(r => [r.sample, r.tissue_sample, r.subject, r.decade, ...S.features.map(f => (r.flags?.[f.id] ? 1 : 0)), r.steroid_score, r.steroid_z, r.steroid_ref, r.steroid_high ? 1 : 0, r.rin, r.ischemic_min, r.autolysis, r.notes]));
}

/* ------------------------------------------------------------------ About */
VIEWS.about = {
  mount() { initSticker(); },
  update() {},
};
/** The white oval over the maker's name: drag it away to peel it off; a short drag springs back. */
function initSticker() {
  const s = document.querySelector('[data-sticker]');
  if (!s) return;
  let start = null, w = 1;
  /* the email link under the oval can't be tabbed to until the oval is off */
  const slot = s.parentElement;
  const email = slot.querySelector('.credit__email');
  email?.setAttribute('tabindex', '-1');
  /* no native drag of the covered words, whatever is selected on the page */
  slot.addEventListener('dragstart', e => { if (!slot.classList.contains('is-peeled')) e.preventDefault(); });
  const settle = () => { s.classList.remove('is-dragging'); s.style.transform = ''; };
  const peelOff = (dx, dy, fromKeyboard) => {
    const len = Math.hypot(dx, dy) || 1, ux = dx / len, uy = dy / len;
    s.classList.remove('is-dragging');
    s.classList.add('is-gone');
    s.style.transform = `translate(${ux * w * 1.3}px, ${uy * w * 0.8 - 24}px) rotate(${ux * 28}deg) scale(0.9)`;
    s.style.opacity = '0';
    let finished = false;
    const done = () => { if (finished) return; finished = true; s.hidden = true; slot.classList.add('is-peeled'); email?.removeAttribute('tabindex'); if (fromKeyboard) s.previousElementSibling?.focus(); };
    s.addEventListener('transitionend', e => { if (e.propertyName === 'opacity') done(); });
    setTimeout(done, 700);
  };
  s.addEventListener('pointerdown', e => {
    if (s.classList.contains('is-gone') || e.button > 0) return;
    /* stop the press from starting a text selection or a drag of selected text */
    e.preventDefault();
    getSelection()?.removeAllRanges();
    const r = s.getBoundingClientRect();
    w = r.width;
    /* pivot on the edge opposite the grab, so the oval lifts from where it is held */
    s.style.setProperty('--ox', `${(1 - (e.clientX - r.left) / r.width) * 100}%`);
    s.style.setProperty('--oy', `${(1 - (e.clientY - r.top) / r.height) * 100}%`);
    start = { x: e.clientX, y: e.clientY };
    s.setPointerCapture(e.pointerId);
    s.classList.add('is-dragging');
  });
  s.addEventListener('pointermove', e => {
    if (!start) return;
    const dx = e.clientX - start.x, dy = e.clientY - start.y;
    const lift = Math.min(Math.hypot(dx, dy) / w, 1);
    s.style.transform = `translate(${dx}px, ${dy}px) rotate(${(dx / w) * 18}deg) scale(${1 + lift * 0.05})`;
  });
  s.addEventListener('pointerup', e => {
    if (!start) return;
    const dx = e.clientX - start.x, dy = e.clientY - start.y;
    start = null;
    if (Math.hypot(dx, dy) > w * 0.45) peelOff(dx, dy, false); else settle();
  });
  s.addEventListener('pointercancel', () => { start = null; settle(); });
  /* Enter or Space on the focused sticker peels it too */
  s.addEventListener('click', e => {
    if (e.detail !== 0 || s.classList.contains('is-gone')) return;
    w = s.getBoundingClientRect().width;
    peelOff(1, -0.4, true);
  });
}

/* ================================================================== shell */
function bindText() {
  const m = S.manifest;
  const values = {
    'studies-word': numberWord(m.totals.studies),
    'gtex-samples': fmtInt(m.totals.gtex_samples),
    'gtex-tested': fmtInt(m.gtex.n_tested),
    'dataset-name': m.dataset_name,
    'na-donors': (w => w.charAt(0).toUpperCase() + w.slice(1))(numberWord(S.donors.filter(d => d.age_group === 'na').length)),
    'kw-agreement': (() => {
      const v = Object.values(m.gtex?.keyword_agreement || {}).filter(Number.isFinite).map(x => Math.round(x * 100));
      if (!v.length) return null;
      const lo = Math.min(...v), hi = Math.max(...v);
      return lo === hi ? String(lo) : `${lo} to ${hi}`;
    })(),
  };
  for (const el of $$('[data-bind]')) if (values[el.dataset.bind] != null) el.textContent = values[el.dataset.bind];
}
function showTab(id) {
  for (const t of TABS) {
    const tab = $(`#tab-${t}`), panel = $(`#panel-${t}`);
    const on = t === id;
    tab.setAttribute('aria-selected', String(on));
    tab.tabIndex = on ? 0 : -1;
    panel.hidden = !on;
  }
  document.title = id === 'overview' ? 'Ovary Atlas Explorer' : `${TAB_TITLES[id]} – Ovary Atlas Explorer`;
  Tip.hide();
  revealTab($(`#tab-${id}`));
}
function syncTabsEdge() {
  const row = $('.tabs__row');
  if (!row) return;
  const max = row.scrollWidth - row.clientWidth;
  row.classList.toggle('has-more', max > 2 && row.scrollLeft < max - 2);
  row.classList.toggle('has-less', max > 2 && row.scrollLeft > 2);
}
function revealTab(tab) {
  const row = tab?.parentElement;
  if (!row) return;
  const rr = row.getBoundingClientRect(), tr = tab.getBoundingClientRect();
  if (tr.left < rr.left + 8) row.scrollLeft += tr.left - rr.left - 48;
  else if (tr.right > rr.right - 8) row.scrollLeft += tr.right - rr.right + 48;
  syncTabsEdge();
}
function update(prev) {
  if (!prev || prev.tab !== state.tab) showTab(state.tab);
  syncControls();
  const view = VIEWS[state.tab];
  if (!view.mounted) { view.mount(); view.mounted = true; syncControls(); }
  const r = view.update(prev);
  if (r && typeof r.catch === 'function') r.catch(err => console.error(err));
}
function wireShell() {
  const list = $('.tabs__row');
  list.addEventListener('click', e => {
    const tab = e.target.closest('[role="tab"]');
    if (tab) setState({ tab: tab.dataset.tab }, { push: true });
  });
  list.addEventListener('keydown', e => {
    const tabs = $$('[role="tab"]', list);
    const i = tabs.indexOf(document.activeElement);
    if (i < 0) return;
    let j = i;
    if (e.key === 'ArrowRight') j = (i + 1) % tabs.length;
    else if (e.key === 'ArrowLeft') j = (i - 1 + tabs.length) % tabs.length;
    else if (e.key === 'Home') j = 0;
    else if (e.key === 'End') j = tabs.length - 1;
    else return;
    e.preventDefault();
    tabs[j].focus();
    setState({ tab: tabs[j].dataset.tab }, { push: true });
  });
  document.addEventListener('click', e => {
    const a = e.target.closest('a[data-nav]');
    if (!a || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    const url = new URL(a.href, location.href);
    const patch = { tab: 'overview' };
    for (const k of NAV_RESET) patch[k] = DEFAULTS[k];
    for (const [k, v] of url.searchParams) if (k in DEFAULTS) patch[k] = v;
    setState(patch, { push: true, force: true });
    requestAnimationFrame(() => {
      const target = url.hash ? document.getElementById(url.hash.slice(1)) : null;
      if (target) target.scrollIntoView({ block: 'start' });
      else window.scrollTo({ top: 0 });
      focusPanelHead();
    });
  });
  window.addEventListener('popstate', () => {
    const prev = state;
    state = sanitize(readURL());
    update(prev);
  });
  let lastW = Math.round($('#main').getBoundingClientRect().width), raf = 0;
  new ResizeObserver(entries => {
    const w = Math.round(entries[0].contentRect.width);
    if (Math.abs(w - lastW) < 4) return;
    lastW = w;
    cancelAnimationFrame(raf);
    raf = requestAnimationFrame(() => update({ ...state, _resize: true }));
  }).observe($('#main'));
  window.addEventListener('scroll', () => Tip.hide(), { passive: true });
  const bar = $('.bar');
  const setBar = () => document.documentElement.style.setProperty('--bar-total', `${Math.ceil(bar.getBoundingClientRect().height)}px`);
  setBar();
  new ResizeObserver(setBar).observe(bar);
  let fitRaf = 0;
  new MutationObserver(() => { cancelAnimationFrame(fitRaf); fitRaf = requestAnimationFrame(fitTables); }).observe($('#main'), { childList: true, subtree: true });
  list.addEventListener('scroll', syncTabsEdge, { passive: true });
  window.addEventListener('resize', syncTabsEdge, { passive: true });
}
/* A page table whose columns fit keeps its header pinned under the top bar; one that must scroll sideways keeps its own scroller. */
function fitTables() {
  for (const wrap of document.querySelectorAll('.table-wrap--page')) {
    wrap.classList.remove('is-fit');
    if (wrap.offsetParent && wrap.scrollWidth <= wrap.clientWidth + 1) wrap.classList.add('is-fit');
  }
}
function failStart(err) {
  showTab('overview');
  const retry = () => location.reload();
  setError(region('coverage'), 'the atlas summary', err, retry);
  setError(region('studies'), 'the study list', err, retry);
  document.documentElement.classList.add('is-ready');
}
async function init() {
  let manifest, donors;
  try {
    [manifest, donors] = await Promise.all([loadJSON('manifest.json'), loadJSON('donors.json')]);
    buildStore(manifest, donors);
  } catch (err) {
    console.error(err);
    failStart(err);
    return;
  }
  state = sanitize(readURL());
  writeURL(false);
  bindText();
  wireShell();
  update(null);
  document.documentElement.classList.add('is-ready');
  syncTabsEdge();
  revealTab($(`#tab-${state.tab}`));
  requestAnimationFrame(() => requestAnimationFrame(() => document.documentElement.classList.add('is-settled')));
  const warm = () => {
    ensureGtex().catch(() => {});
    loadJSON('hormones.json').catch(() => {});
    loadJSON('age_genes.json').catch(() => {});
    loadShard('featured').catch(() => {});
  };
  if ('requestIdleCallback' in window) requestIdleCallback(warm, { timeout: 1500 }); else setTimeout(warm, 300);
}
init();
