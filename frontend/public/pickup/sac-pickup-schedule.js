/*!
 * <sac-pickup-schedule> — embeddable waste pickup schedule + scheduler
 * No dependencies. Works in any page or framework that renders HTML.
 *
 *   <script src="/path/sac-pickup-schedule.js" defer></script>
 *   <sac-pickup-schedule src="/path/pickup-data.json"></sac-pickup-schedule>
 *
 * Attributes
 *   src                URL of pickup-data.json (same origin, or a server that allows CORS)
 *   sections           comma list, in order. Default: all.
 *                      summary, chart, scheduler, route, moves, times, audit, oncall, method
 *   theme              "auto" (default), "light" or "dark"
 *   day                day the route plan opens on, MON..SAT (default TUE)
 *   heading            title text; heading="" hides the title block
 *   max-lifts-per-day  optional crew/truck capacity; days above it are flagged
 *   storage-key        localStorage key for saved edits (default "sac-pickup-schedule")
 *   save-url           optional endpoint; "Save to server" POSTs the schedule as JSON
 *   readonly           hide the scheduler's editing controls
 *   stream-labels      rename waste streams, e.g. "Trash=Landfill,Organics=Compost"
 *   oncall-href        optional page for on-call requests; adds "+ Add event" and "Request a pickup" links to the on-call section
 *
 * JavaScript API
 *   el.data = bundle                    pass data directly instead of src
 *   el.getSchedule()                    -> [{account, location, stream, containers, days: ["MON",...],
 *                                           current_days, overflow_risk, safe_fill}]
 *   el.setSchedule(list)                load assignments (same shape; matched on account+stream)
 *   el.resetSchedule("recommended" | "current")
 *   el.ready                            true once data has loaded
 *   events: "sps-ready" {services}      data loaded and drawn
 *           "sps-change" {day, stream, fill}
 *           "sps-schedule-change" {schedule, changed}   fired on every edit
 *           "sps-schedule-saved" {ok, status}           after save-url POST
 *
 * Styling: CSS custom properties on the element or any ancestor:
 *   --sps-font, --sps-font-display, --sps-bg, --sps-panel, --sps-fg, --sps-muted,
 *   --sps-line, --sps-accent, --sps-accent-2, --sps-ok, --sps-warn, --sps-bad, --sps-radius,
 *   --sps-trash, --sps-recycling, --sps-organics (waste stream colors), --sps-display-weight
 */
(() => {
  const DAYS = ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
  const STREAMS = ['Trash', 'Recycling', 'Organics'];
  const WEEK = ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN'];
  const ALL_SECTIONS = ['summary', 'chart', 'scheduler', 'route', 'moves', 'times', 'audit', 'oncall', 'method'];
  const DEFAULT_MODEL = {
    daily_profile: {
      Academic: [1.1, 1.15, 1.15, 1.1, 0.8, 0.15, 0.1], Residential: [1, 1, 1, 1, 1.05, 1.15, 1.1],
      'Dining/Retail': [1.1, 1.15, 1.15, 1.1, 0.9, 0.3, 0.2], 'Athletics/Events': [0.7, 0.7, 0.7, 0.8, 1, 1.6, 1],
      Operations: [1.1, 1.1, 1.1, 1.1, 1, 0.1, 0.1],
    },
    noise_sigma: 0.3, weeks: 600, assumed_fill: 0.7, overflow_target: 0.05, peak_fill_target: 0.9,
  };

  const fmtInt = (n) => (n == null || Number.isNaN(+n) ? '—' : Math.round(+n).toLocaleString('en-US'));
  const fmtPct = (n) => (n == null || Number.isNaN(+n) ? '—' : Math.round(+n * 100) + '%');
  const fmtUsd = (n) => (n == null ? '—' : '$' + Math.round(+n).toLocaleString('en-US'));
  const split = (s) => (s && String(s)[0] !== '(' ? String(s).split('/').filter((d) => WEEK.includes(d)) : []);
  const order = (days) => DAYS.filter((d) => days.includes(d));
  const startHour = (w) => { const m = /^(\d+):(\d+)/.exec(w || ''); return m ? +m[1] + +m[2] / 60 : 99; };
  const sum = (arr, f) => arr.reduce((a, r) => a + (+f(r) || 0), 0);
  const cv = (a) => { const m = sum(a, (x) => x) / a.length; if (!m) return 0; return Math.sqrt(sum(a, (x) => (x - m) ** 2) / a.length) / m; };
  const keyOf = (r) => r.key || `${r.account}-${r.stream}`;

  /* ---------- fill simulation (browser port of src/pipeline.py) ----------
   * Weekly waste = what today's schedule handles if bins were 100% full on average.
   * A pickup early in the day empties everything generated through the previous day.
   * Fill levels scale linearly with real-world fill, so one run gives risk at any fill. */
  const seedOf = (str) => { let h = 2166136261; for (const c of str) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); } return h >>> 0; };
  const mulberry32 = (a) => () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  function simulate(model, row, days) {
    const prof = model.daily_profile[row.category] || model.daily_profile.Academic;
    const ps = sum(prof, (x) => x);
    const k = +row.pickups_per_week || 1;
    const sig = model.noise_sigma, n = model.weeks;
    const rand = mulberry32(seedOf(keyOf(row)));
    const idx = WEEK.map((d) => days.includes(d));
    const peaks = new Float64Array(n - 1);
    let acc = 0;
    for (let w = 0; w < n; w++) {
      let peak = 0;
      for (let d = 0; d < 7; d++) {
        if (idx[d]) { if (acc > peak) peak = acc; acc = 0; }
        const u1 = rand() || 1e-12, u2 = rand();
        const z = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
        acc += (k / 7) * (prof[d] / ps * 7) * Math.exp(-sig * sig / 2 + sig * z);
      }
      if (w > 0) peaks[w - 1] = peak;
    }
    return peaks;
  }
  function score(model, row, days) {
    if (!days.length) return { safe: 0, risk: 1, peak: Infinity, none: true };
    const p = simulate(model, row, days);
    const sorted = Float64Array.from(p).sort();
    const q = sorted[Math.min(sorted.length - 1, Math.floor((1 - model.overflow_target) * (sorted.length - 1)))];
    const mean = sum(p, (x) => x) / p.length;
    const u = model.assumed_fill;
    let over = 0; for (const x of p) if (x * u > 1) over++;
    return { safe: Math.min(1 / q, model.peak_fill_target / mean), risk: over / p.length, peak: mean * u };
  }

  /* ---------- analytics (pure; exported as SacPickupSchedule.analytics) ---------- */
  const analytics = {
    load(rows, daysOf) { return DAYS.map((day) => sum(rows.filter((r) => daysOf(r).includes(day)), (r) => r.containers)); },
    summary(d, daysOf) {
      const s = d.schedule;
      const drops = s.filter((r) => r.drop_threshold != null);
      const cur = analytics.load(s, (r) => split(r.current_days));
      const mine = analytics.load(s, daysOf);
      return {
        services: s.length,
        move: s.filter((r) => r.change === 'Move days').length,
        edited: s.filter((r) => order(daysOf(r)).join('/') !== order(split(r.current_days)).join('/')).length,
        drop: drops.length,
        dropMin: drops.length ? Math.min(...drops.map((r) => r.drop_threshold)) : null,
        dropMax: drops.length ? Math.max(...drops.map((r) => r.drop_threshold)) : null,
        currentLifts: sum(cur, (x) => x),
        plannedLifts: sum(mine, (x) => x),
        summerLifts: sum(s, (r) => r.summer_pickups_per_week * r.containers),
        cvCurrent: cv(cur.slice(0, 5)),
        cvPlanned: cv(mine.slice(0, 5)),
      };
    },
    route(d, daysOf, day, stream) {
      return d.schedule
        .filter((r) => daysOf(r).includes(day) && (!stream || r.stream === stream))
        .sort((a, b) => startHour(a.time_window) - startHour(b.time_window) || a.location.localeCompare(b.location) || a.stream.localeCompare(b.stream));
    },
    audit(d, fillPct) {
      const f = fillPct / 100;
      const ok = d.schedule.filter((r) => r.drop_threshold != null && r.drop_threshold >= f - 1e-9);
      return { services: ok.length, liftsSaved: sum(ok, (r) => r.containers) };
    },
    costs(d) {
      const m = d.locations.filter((r) => r.cost_source === 'Original (matched)');
      const p = d.locations.filter((r) => r.cost_source !== 'Original (matched)');
      return { matchedCount: m.length, matchedTotal: sum(m, (r) => r.best_cost), predictedCount: p.length, predictedTotal: sum(p, (r) => r.best_cost) };
    },
    score, simulate,
  };

  const CSS = `
  :host { display: block;
    --_font: var(--sps-font, Inter, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif);
    --_display: var(--sps-font-display, Georgia, "Times New Roman", serif);
    --_bg: var(--sps-bg, #ffffff); --_panel: var(--sps-panel, #f5f7f6); --_fg: var(--sps-fg, #17211c);
    --_muted: var(--sps-muted, #5c6a63); --_line: var(--sps-line, #dde3df);
    --_accent: var(--sps-accent, #1f6f4a); --_accent2: var(--sps-accent-2, #b7c2bc);
    --_ok: var(--sps-ok, #1f7a4d); --_warn: var(--sps-warn, #a35d00); --_bad: var(--sps-bad, #b3261e);
    --_radius: var(--sps-radius, 10px); color-scheme: light;
    --_trash: var(--sps-trash, var(--_muted)); --_recycling: var(--sps-recycling, #2f8fd6); --_organics: var(--sps-organics, var(--_ok)); }
  :host([theme="dark"]) { --_bg: var(--sps-bg, #111614); --_panel: var(--sps-panel, #1a211e); --_fg: var(--sps-fg, #e7ede9);
    --_muted: var(--sps-muted, #9aa8a1); --_line: var(--sps-line, #2c3631); --_accent: var(--sps-accent, #5cc495);
    --_accent2: var(--sps-accent-2, #4a5852); --_ok: var(--sps-ok, #5cc495); --_warn: var(--sps-warn, #e0a54a); --_bad: var(--sps-bad, #f2857c); color-scheme: dark; }
  @media (prefers-color-scheme: dark) { :host(:not([theme="light"])) {
    --_bg: var(--sps-bg, #111614); --_panel: var(--sps-panel, #1a211e); --_fg: var(--sps-fg, #e7ede9);
    --_muted: var(--sps-muted, #9aa8a1); --_line: var(--sps-line, #2c3631); --_accent: var(--sps-accent, #5cc495);
    --_accent2: var(--sps-accent-2, #4a5852); --_ok: var(--sps-ok, #5cc495); --_warn: var(--sps-warn, #e0a54a); --_bad: var(--sps-bad, #f2857c); color-scheme: dark; } }
  * { box-sizing: border-box; }
  [hidden] { display: none !important; }
  .root { font-family: var(--_font); color: var(--_fg); background: var(--_bg); display: flex; flex-direction: column; gap: 32px; font-size: 14px; line-height: 1.5; container-type: inline-size; }
  h2 { font-family: var(--_display); font-weight: var(--sps-display-weight, 400); font-size: 1.9rem; margin: 0; line-height: 1.15; }
  h3 { font-size: 1.05rem; font-weight: 600; margin: 0; }
  p { margin: 0; max-width: 72ch; }
  .muted { color: var(--_muted); font-size: 0.85rem; }
  .eyebrow { text-transform: uppercase; letter-spacing: 0.07em; font-size: 0.72rem; color: var(--_muted); }
  section, header { display: flex; flex-direction: column; gap: 12px; min-width: 0; }
  header { gap: 8px; }
  .tiles { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 12px; }
  .tile { background: var(--_panel); border: 1px solid var(--_line); border-radius: var(--_radius); padding: 16px; display: flex; flex-direction: column; gap: 4px; }
  .big { font-family: var(--_display); font-weight: var(--sps-display-weight, 400); font-size: 2rem; line-height: 1.1; font-variant-numeric: tabular-nums; }
  .big small { font-family: var(--_font); font-size: 0.85rem; color: var(--_muted); }
  .good { color: var(--_ok); } .bad { color: var(--_bad); } .warn { color: var(--_warn); }
  .chart { position: relative; min-height: 200px; }
  .chart svg { display: block; width: 100%; height: auto; }
  .chart text { font-family: var(--_font); font-size: 11px; fill: var(--_muted); font-variant-numeric: tabular-nums; }
  .legend { display: flex; gap: 16px; flex-wrap: wrap; font-size: 0.8rem; color: var(--_muted); }
  .legend i { display: inline-block; width: 11px; height: 11px; border-radius: 2px; margin-right: 6px; vertical-align: -1px; }
  .tip { position: absolute; pointer-events: none; background: var(--_bg); border: 1px solid var(--_line); border-radius: 6px; padding: 6px 10px; font-size: 0.8rem; box-shadow: 0 4px 14px rgba(0,0,0,.12); white-space: nowrap; }
  .controls { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
  .btn, .tab { font: inherit; font-size: 0.8rem; font-weight: 600; padding: 6px 12px; border-radius: 999px; border: 1px solid var(--_line); background: var(--_bg); color: var(--_fg); cursor: pointer; }
  .tab { letter-spacing: 0.04em; }
  .btn:hover, .tab:hover { background: var(--_panel); }
  .btn.primary { background: var(--_accent); border-color: var(--_accent); color: var(--_bg); }
  .tab[aria-pressed="true"] { background: var(--_fg); color: var(--_bg); border-color: var(--_fg); }
  .link { font: inherit; font-size: 0.8rem; background: none; border: 0; padding: 0; color: var(--_accent); cursor: pointer; text-decoration: underline; text-underline-offset: 2px; }
  select, input[type=search] { font: inherit; font-size: 0.85rem; padding: 6px 10px; border-radius: 8px; border: 1px solid var(--_line); background: var(--_bg); color: var(--_fg); }
  input[type=search] { min-width: 0; flex: 1 1 160px; max-width: 260px; }
  .btn:focus-visible, .tab:focus-visible, .link:focus-visible, select:focus-visible, input:focus-visible, summary:focus-visible, .day input:focus-visible + span { outline: 2px solid var(--_accent); outline-offset: 2px; }
  .wrap { overflow-x: auto; border: 1px solid var(--_line); border-radius: var(--_radius); }
  .wrap.tall { max-height: 560px; overflow-y: auto; }
  table { width: 100%; border-collapse: collapse; font-size: 0.82rem; font-variant-numeric: tabular-nums; }
  th { text-align: left; font-weight: 600; color: var(--_muted); background: var(--_panel); padding: 8px 10px; border-bottom: 1px solid var(--_line); white-space: nowrap; position: sticky; top: 0; z-index: 1; }
  td { padding: 7px 10px; border-bottom: 1px solid var(--_line); vertical-align: middle; }
  tr:last-child td { border-bottom: 0; }
  tr.edited td:first-child { box-shadow: inset 3px 0 0 var(--_accent); }
  .num { text-align: right; } .ctr { text-align: center; }
  .pill { display: inline-block; padding: 0 8px; border-radius: 999px; border: 1px solid var(--_line); white-space: nowrap; font-size: 0.78rem; }
  .pill.stream { display: inline-flex; align-items: center; gap: 6px; }
  .pill .dot { width: 8px; height: 8px; border-radius: 50%; flex: none; background: var(--_trash); }
  .pill.Recycling .dot { background: var(--_recycling); }
  .pill.Organics .dot { background: var(--_organics); }
  .pill.move { border-color: var(--_warn); color: var(--_warn); }
  .pill.ok { border-color: var(--_ok); color: var(--_ok); }
  .pill.watch { border-color: var(--_warn); color: var(--_warn); }
  .pill.high { border-color: var(--_bad); color: var(--_bad); }
  .day { display: inline-flex; position: relative; cursor: pointer; }
  .day input { position: absolute; opacity: 0; width: 100%; height: 100%; margin: 0; cursor: pointer; }
  .day span { display: inline-grid; place-items: center; width: 34px; height: 26px; border-radius: 6px; border: 1px solid var(--_line); font-size: 0.7rem; font-weight: 600; color: var(--_muted); }
  .day input:checked + span { background: var(--_accent); border-color: var(--_accent); color: var(--_bg); }
  .day input:disabled + span { opacity: .7; cursor: default; }
  .days { display: flex; gap: 3px; }
  .loadbar { display: grid; grid-template-columns: repeat(6, 1fr); gap: 6px; }
  .loadbar div { background: var(--_panel); border: 1px solid var(--_line); border-radius: 8px; padding: 6px 8px; display: flex; flex-direction: column; font-variant-numeric: tabular-nums; }
  .loadbar div.over { border-color: var(--_bad); }
  .loadbar b { font-size: 1.05rem; }
  .windows { display: grid; grid-template-columns: repeat(auto-fit, minmax(210px, 1fr)); gap: 16px; }
  .win { border-top: 2px solid var(--_fg); padding-top: 8px; display: flex; flex-direction: column; gap: 4px; }
  .win b { font-family: var(--_display); font-weight: var(--sps-display-weight, 400); font-size: 1.35rem; }
  .panel { background: var(--_panel); border: 1px solid var(--_line); border-radius: var(--_radius); padding: 16px; display: flex; flex-direction: column; gap: 10px; }
  input[type=range] { width: 100%; max-width: 420px; accent-color: var(--_accent); }
  details { border-top: 1px solid var(--_line); padding-top: 12px; }
  summary { cursor: pointer; font-weight: 600; }
  .stack { display: flex; flex-direction: column; gap: 12px; margin-top: 12px; }
  ul { margin: 0; padding-left: 1.2em; max-width: 72ch; }
  .state { padding: 24px; color: var(--_muted); }
  .note { font-size: 0.8rem; min-height: 1.2em; }
  @media print {
    .root { gap: 18px; }
    .wrap, .wrap.tall { max-height: none !important; overflow: visible !important; }
    th { position: static; }
    .controls, .btn, .link, .tab, .note, input[type=search], input[type=file], select, .tip { display: none !important; }
    .day input:not(:checked) + span { opacity: .35; }
    section, .tile, .win, tr { break-inside: avoid; }
    details:not([open]) { display: none; }
  }
  @container (max-width: 520px) { h2 { font-size: 1.5rem; } .big { font-size: 1.6rem; } .loadbar { grid-template-columns: repeat(3, 1fr); } }
  `;

  const h = (tag, attrs = {}, ...kids) => {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (k === 'checked' || k === 'disabled' || k === 'selected' || k === 'value') el[k] = v;
      else el.setAttribute(k, v === true ? '' : v);
    }
    for (const k of kids.flat()) if (k != null && k !== false) el.append(k instanceof Node ? k : document.createTextNode(String(k)));
    return el;
  };
  const SVG = 'http://www.w3.org/2000/svg';
  const s = (tag, attrs = {}) => { const el = document.createElementNS(SVG, tag); for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v); return el; };
  const download = (name, text, type) => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type }));
    a.download = name; document.body.appendChild(a); a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 0);
  };
  const csvCell = (v) => { const t = v == null ? '' : String(v); return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };

  class SacPickupSchedule extends HTMLElement {
    static get observedAttributes() { return ['src', 'sections', 'theme', 'day', 'heading', 'max-lifts-per-day', 'readonly', 'stream-labels']; }
    static get analytics() { return analytics; }

    constructor() {
      super();
      this.attachShadow({ mode: 'open' });
      this.state = { day: 'TUE', stream: '', fill: 40 };
      this.edit = { category: '', stream: '', q: '', only: '' };
      this.assign = new Map();
      this._scores = new Map();
      this._data = null;
      this._ro = new ResizeObserver(() => this._drawChart());
    }

    connectedCallback() {
      this.state.day = (this.getAttribute('day') || 'TUE').toUpperCase();
      if (!this._data && this.getAttribute('src')) this._load(); else this._render();
    }
    disconnectedCallback() { this._ro.disconnect(); }
    attributeChangedCallback(name, oldV, newV) {
      if (!this.isConnected || oldV === newV) return;
      if (name === 'src') this._load();
      else { if (name === 'day') this.state.day = (newV || 'TUE').toUpperCase(); this._render(); }
    }

    set data(v) { this._data = v; this._initAssign(); this._render(); this._ready(); }
    get ready() { return !!this._data; }
    _ready() { this.dispatchEvent(new CustomEvent('sps-ready', { detail: { services: this._data.schedule.length }, bubbles: true, composed: true })); }
    get data() { return this._data; }

    /* ---------- schedule state ---------- */
    get _model() { return (this._data && this._data.model) || DEFAULT_MODEL; }
    get _storeKey() { return this.getAttribute('storage-key') || 'sac-pickup-schedule'; }
    get _cap() { const c = +this.getAttribute('max-lifts-per-day'); return c > 0 ? c : null; }
    get _readonly() { return this.hasAttribute('readonly'); }
    /* stream-labels="Trash=Landfill,Organics=Compost" renames waste streams on screen and in CSV */
    _label(stream) {
      const raw = this.getAttribute('stream-labels') || '';
      for (const pair of raw.split(',')) {
        const [from, to] = pair.split('=').map((x) => (x || '').trim());
        if (from && to && from.toLowerCase() === String(stream).toLowerCase()) return to;
      }
      return stream;
    }
    _pill(stream) { return h('span', { class: 'pill stream ' + stream }, h('i', { class: 'dot', 'aria-hidden': 'true' }), this._label(stream)); }
    daysOf = (r) => this.assign.get(keyOf(r)) || split(r.recommended_days);

    _initAssign() {
      this.assign = new Map();
      if (!this._data) return;
      for (const r of this._data.schedule) this.assign.set(keyOf(r), split(r.recommended_days));
      try {
        const saved = JSON.parse(localStorage.getItem(this._storeKey) || 'null');
        if (saved && saved.assignments) this._apply(saved.assignments);
      } catch { /* storage blocked: start from recommended */ }
    }
    _apply(list) {
      let n = 0;
      for (const a of list || []) {
        const k = a.key || `${a.account}-${a.stream}`;
        if (this.assign.has(k) && Array.isArray(a.days)) { this.assign.set(k, order(a.days.map((d) => String(d).toUpperCase()))); n++; }
      }
      return n;
    }
    _persist() {
      try { localStorage.setItem(this._storeKey, JSON.stringify({ saved: new Date().toISOString(), assignments: this.getSchedule() })); } catch { /* ignore */ }
    }
    getSchedule() {
      if (!this._data) return [];
      return this._data.schedule.map((r) => ({
        key: keyOf(r), account: r.account, location: r.location, category: r.category, stream: r.stream,
        containers: r.containers, size: r.size, days: order(this.daysOf(r)), time_window: r.time_window,
        current_days: order(split(r.current_days)), overflow_risk: this._score(r).risk, safe_fill: this._score(r).safe,
      }));
    }
    setSchedule(list) { const n = this._apply(list); this._changed(null); return n; }
    resetSchedule(to = 'recommended') {
      for (const r of this._data.schedule) this.assign.set(keyOf(r), split(to === 'current' ? r.current_days : r.recommended_days));
      this._changed(null);
    }
    _score(r) {
      const days = order(this.daysOf(r));
      const k = keyOf(r) + '|' + days.join('/');
      if (!this._scores.has(k)) this._scores.set(k, score(this._model, r, days));
      return this._scores.get(k);
    }
    _changed(row) {
      this._persist();
      this.dispatchEvent(new CustomEvent('sps-schedule-change', { detail: { schedule: this.getSchedule(), changed: row ? keyOf(row) : null }, bubbles: true, composed: true }));
      this._refresh(row ? ['summary', 'chart', 'route', 'loads'] : ['summary', 'chart', 'route', 'scheduler']);
    }

    /* ---------- loading / rendering ---------- */
    async _load() {
      this._renderState('Loading pickup schedule…');
      try {
        const res = await fetch(this.getAttribute('src'), { credentials: 'same-origin' });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        this._data = await res.json();
        this._initAssign();
        this._render();
        this._ready();
      } catch (e) {
        this._renderState(`Could not load the pickup data (${e.message}). Check that the src URL is reachable from this page.`);
      }
    }
    _renderState(msg) {
      this.shadowRoot.replaceChildren(h('style', {}, CSS), h('div', { class: 'root' }, h('p', { class: 'state', role: 'status' }, msg)));
    }
    _emit() { this.dispatchEvent(new CustomEvent('sps-change', { detail: { ...this.state }, bubbles: true, composed: true })); }

    _render() {
      const d = this._data;
      if (!d) return;
      if (!this.assign.size) this._initAssign();
      const want = (this.getAttribute('sections') || ALL_SECTIONS.join(',')).split(',').map((x) => x.trim()).filter((x) => ALL_SECTIONS.includes(x));
      const root = h('div', { class: 'root' });
      const heading = this.hasAttribute('heading') ? this.getAttribute('heading') : 'Sac State Pickup Schedule';
      if (heading) {
        const m = analytics.summary(d, this.daysOf);
        root.append(h('header', {},
          h('span', { class: 'eyebrow' }, 'Waste & recycling collection'),
          h('h2', {}, heading),
          h('p', {}, h('b', {}, fmtInt(m.move)), ` of ${fmtInt(m.services)} scheduled services should switch pickup days, for better-spaced pickups or a more even week for the trucks. Another `,
            h('b', {}, fmtInt(m.drop)), ` could drop one pickup a week if a bin audit finds them under about ${fmtPct(m.dropMin)}–${fmtPct(m.dropMax)} full.`),
          h('p', { class: 'muted' }, `Model estimates generated ${d.generated || ''}. Risks come from a fill simulation; time windows are rule-based.`)));
      }
      this._els = {};
      for (const name of want) { const el = this['_' + name](d); el.dataset.part = name; this._els[name] = el; root.append(el); }
      this.shadowRoot.replaceChildren(h('style', {}, CSS), root);
      this._hookChart();
    }
    _refresh(names) {
      for (const name of names) {
        if (name === 'loads') { const lb = this.shadowRoot.querySelector('.loadbar'); if (lb) lb.replaceWith(this._loadbar()); continue; }
        const old = this._els && this._els[name];
        if (!old) continue;
        const el = this['_' + name](this._data); el.dataset.part = name;
        old.replaceWith(el); this._els[name] = el;
      }
      this._hookChart();
    }
    _hookChart() {
      this._chartBox = this.shadowRoot.querySelector('.chart');
      this._ro.disconnect();
      if (this._chartBox) { this._ro.observe(this._chartBox); this._drawChart(); }
    }

    /* ---------- sections ---------- */
    _summary(d) {
      const m = analytics.summary(d, this.daysOf);
      const tile = (eyebrow, big, note) => h('div', { class: 'tile' }, h('span', { class: 'eyebrow' }, eyebrow), h('span', { class: 'big' }, ...big), h('span', { class: 'muted' }, note));
      return h('section', { 'aria-label': 'Key figures' }, h('div', { class: 'tiles' },
        tile('Services on new days', [fmtInt(m.edited), ' ', h('small', {}, `of ${fmtInt(m.services)}`)], `Model recommends moving ${fmtInt(m.move)}`),
        tile('Audit, then cut', [fmtInt(m.drop), ' ', h('small', {}, 'services')], 'Could drop 1 pickup/week if bins run light'),
        tile('Weekday workload spread', [m.cvCurrent.toFixed(2), ' ', h('small', {}, '→'), ' ', h('span', { class: m.cvPlanned <= m.cvCurrent ? 'good' : 'warn' }, m.cvPlanned.toFixed(2))], 'Variation in daily lifts Mon–Fri, today → your schedule. Lower is more even.'),
        tile('Container lifts / week', [fmtInt(m.plannedLifts), ' ', h('small', {}, `vs ${fmtInt(m.currentLifts)} today`)], `Summer/break plan: ${fmtInt(m.summerLifts)}`)));
    }

    _chart() {
      return h('section', {},
        h('h3', {}, 'Container lifts by day'),
        h('div', { class: 'legend' }, h('span', {}, h('i', { style: 'background:var(--_accent2)' }), 'Current days'), h('span', {}, h('i', { style: 'background:var(--_accent)' }), 'Your schedule'),
          this._cap ? h('span', {}, h('i', { style: 'background:var(--_bad);height:2px' }), `Capacity (${this._cap}/day)`) : null),
        h('div', { class: 'chart' }));
    }
    _drawChart() {
      const box = this._chartBox; if (!box || !this._data) return;
      const cur = analytics.load(this._data.schedule, (r) => split(r.current_days));
      const mine = analytics.load(this._data.schedule, this.daysOf);
      const data = DAYS.map((day, i) => ({ day, current: cur[i], planned: mine[i] }));
      const W = Math.max(280, box.clientWidth || 600), H = 240, L = 36, B = 24, T = 16;
      const max = Math.max(1, this._cap || 0, ...data.map((r) => Math.max(r.current, r.planned)));
      const mag = Math.pow(10, Math.floor(Math.log10(max)));
      const step = max / mag > 5 ? mag : mag / 2;
      const top = Math.ceil((max * 1.1) / step) * step;
      const y = (v) => T + (H - T - B) * (1 - v / top);
      const band = (W - L) / data.length, inner = band * 0.78, bw = inner / 2 - 2;
      const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': 'Container lifts per day, current days versus your schedule' });
      for (let v = 0; v <= top + 1e-9; v += step) {
        svg.append(s('line', { x1: L, x2: W, y1: y(v), y2: y(v), stroke: 'var(--_line)' }));
        const t = s('text', { x: L - 6, y: y(v) + 4, 'text-anchor': 'end' }); t.textContent = fmtInt(v); svg.append(t);
      }
      const tip = h('div', { class: 'tip', hidden: true });
      data.forEach((r, i) => {
        const x0 = L + i * band + (band - inner) / 2;
        [['current', 'var(--_accent2)'], ['planned', this._cap && r.planned > this._cap ? 'var(--_bad)' : 'var(--_accent)']].forEach(([k, c], j) => {
          const x = x0 + j * (bw + 4);
          const rect = s('rect', { x, y: y(r[k]), width: Math.max(1, bw), height: y(0) - y(r[k]), rx: 2, fill: c });
          rect.addEventListener('pointermove', (ev) => {
            tip.hidden = false; tip.textContent = `${r.day}: ${r.current} lifts today → ${r.planned} on your schedule`;
            const b = box.getBoundingClientRect();
            tip.style.left = Math.min(Math.max(0, ev.clientX - b.left - tip.offsetWidth / 2), b.width - tip.offsetWidth) + 'px';
            tip.style.top = Math.max(0, ev.clientY - b.top - 40) + 'px';
          });
          rect.addEventListener('pointerleave', () => { tip.hidden = true; });
          svg.append(rect);
          if (bw >= 16) { const t = s('text', { x: x + bw / 2, y: y(r[k]) - 4, 'text-anchor': 'middle' }); t.textContent = r[k]; svg.append(t); }
        });
        const t = s('text', { x: L + i * band + band / 2, y: H - 6, 'text-anchor': 'middle' }); t.textContent = r.day; svg.append(t);
      });
      if (this._cap) svg.append(s('line', { x1: L, x2: W, y1: y(this._cap), y2: y(this._cap), stroke: 'var(--_bad)', 'stroke-dasharray': '4 3' }));
      box.replaceChildren(svg, tip);
    }

    _loadbar() {
      const mine = analytics.load(this._data.schedule, this.daysOf);
      const cap = this._cap;
      return h('div', { class: 'loadbar', 'aria-label': 'Container lifts per day on your schedule' },
        ...DAYS.map((d, i) => h('div', { class: cap && mine[i] > cap ? 'over' : null },
          h('span', { class: 'eyebrow' }, d), h('b', { class: cap && mine[i] > cap ? 'bad' : null }, fmtInt(mine[i])),
          h('span', { class: 'muted' }, cap ? (mine[i] > cap ? `${mine[i] - cap} over capacity` : `${cap - mine[i]} spare`) : 'lifts'))));
    }

    _scheduler(d) {
      const ro = this._readonly;
      const cats = [...new Set(d.schedule.map((r) => r.category))].sort();
      const tbody = h('tbody');
      const shown = h('span', { class: 'muted' });
      const note = h('p', { class: 'note muted', role: 'status' });
      const statusOf = (sc) => sc.none ? ['No pickups', 'high'] : sc.risk > 0.2 ? ['High risk', 'high'] : sc.risk > this._model.overflow_target ? ['Watch', 'watch'] : ['OK', 'ok'];

      const rowEl = (r) => {
        const days = this.daysOf(r);
        const sc = this._score(r);
        const [label, cls] = statusOf(sc);
        const rec = split(r.recommended_days).join('/');
        const edited = order(days).join('/') !== order(split(r.current_days)).join('/');
        const tr = h('tr', { class: edited ? 'edited' : null });
        const redraw = () => { const n = rowEl(r); tr.replaceWith(n); };
        const toggle = (day, on) => {
          const next = new Set(this.daysOf(r));
          if (on) next.add(day); else next.delete(day);
          this.assign.set(keyOf(r), order([...next]));
          redraw(); this._changed(r);
        };
        tr.append(
          h('td', {}, h('div', {}, r.location), h('div', { class: 'muted' }, `${r.category} · ${r.time_window}`)),
          h('td', {}, this._pill(r.stream)),
          h('td', { class: 'num' }, `${fmtInt(r.containers)} × ${r.size}`),
          h('td', {}, h('div', { class: 'days', role: 'group', 'aria-label': `Pickup days for ${r.location} ${r.stream}` },
            ...DAYS.map((day) => h('label', { class: 'day', title: day },
              h('input', { type: 'checkbox', checked: days.includes(day), disabled: ro, 'aria-label': day, onchange: (e) => toggle(day, e.target.checked) }),
              h('span', {}, day.slice(0, 2)))))),
          h('td', { class: 'num' }, String(days.length)),
          h('td', { class: 'num' + (sc.risk > 0.2 ? ' bad' : '') }, sc.none ? '—' : fmtPct(sc.risk)),
          h('td', { class: 'num' }, sc.none ? '—' : fmtPct(Math.min(sc.safe, 1))),
          h('td', {}, h('span', { class: 'pill ' + cls }, label)),
          h('td', {}, ro ? rec : (order(days).join('/') === rec ? h('span', { class: 'muted' }, rec) :
            h('button', { type: 'button', class: 'link', title: 'Use the recommended days', onclick: () => { this.assign.set(keyOf(r), split(r.recommended_days)); redraw(); this._changed(r); } }, rec))));
        return tr;
      };
      const fill = () => {
        const q = this.edit.q.trim().toLowerCase();
        const rows = d.schedule.filter((r) => (!this.edit.category || r.category === this.edit.category) && (!this.edit.stream || r.stream === this.edit.stream)
          && (!q || r.location.toLowerCase().includes(q) || String(r.account).includes(q))
          && (!this.edit.only || (this.edit.only === 'risk' ? this._score(r).risk > this._model.overflow_target : order(this.daysOf(r)).join('/') !== order(split(r.current_days)).join('/'))))
          .sort((a, b) => a.location.localeCompare(b.location) || a.stream.localeCompare(b.stream));
        shown.textContent = `${rows.length} of ${d.schedule.length} services`;
        tbody.replaceChildren(...rows.map(rowEl));
      };
      const sel = (label, val, opts, set) => h('select', { 'aria-label': label, onchange: (e) => { set(e.target.value); fill(); } },
        ...opts.map(([v, t]) => h('option', { value: v, selected: v === val }, t)));

      const fileIn = h('input', { type: 'file', accept: 'application/json,.json', hidden: true, onchange: async (e) => {
        const f = e.target.files[0]; if (!f) return;
        try { const j = JSON.parse(await f.text()); const n = this.setSchedule(j.assignments || j.schedule || j); note.textContent = `Imported ${n} services from ${f.name}.`; }
        catch { note.textContent = `${f.name} is not a schedule file exported from this tool.`; }
        e.target.value = '';
      } });
      const exportCsv = () => {
        const head = ['account', 'location', 'category', 'stream', 'containers', 'size', 'pickups_per_week', ...DAYS, 'time_window', 'overflow_risk_at_70pct'];
        const lines = [head.join(',')].concat(this.getSchedule().map((a) => {
          const r = d.schedule.find((x) => keyOf(x) === a.key);
          return [a.account, a.location, a.category, this._label(a.stream), a.containers, a.size, a.days.length, ...DAYS.map((x) => (a.days.includes(x) ? 'X' : '')), a.time_window, (this._score(r).risk * 100).toFixed(1) + '%'].map(csvCell).join(',');
        }));
        download('pickup-schedule.csv', lines.join('\n'), 'text/csv');
      };
      const saveUrl = this.getAttribute('save-url');
      const save = async () => {
        note.textContent = 'Saving…';
        try {
          const res = await fetch(saveUrl, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ saved: new Date().toISOString(), assignments: this.getSchedule() }) });
          note.textContent = res.ok ? 'Saved to server.' : `Server refused the save (HTTP ${res.status}). Your edits are still kept in this browser.`;
          this.dispatchEvent(new CustomEvent('sps-schedule-saved', { detail: { ok: res.ok, status: res.status }, bubbles: true, composed: true }));
        } catch (e) { note.textContent = `Could not reach the server (${e.message}). Your edits are still kept in this browser.`; }
      };

      fill();
      return h('section', {},
        h('h3', {}, 'Schedule pickup days'),
        h('p', { class: 'muted' }, ro ? 'Pickup days for every scheduled service, with simulated overflow risk.'
          : 'Tick the days each service is picked up. Overflow risk and safe fill level update as you go, assuming bins average 70% full today. Edits are kept in this browser until you export or save them.'),
        this._loadbar(),
        ro ? null : h('div', { class: 'controls' },
          h('button', { type: 'button', class: 'btn', onclick: () => { this.resetSchedule('recommended'); } }, 'Use all recommended days'),
          h('button', { type: 'button', class: 'btn', onclick: () => { this.resetSchedule('current'); } }, 'Reset to current days'),
          h('button', { type: 'button', class: 'btn', onclick: exportCsv }, 'Export CSV'),
          h('button', { type: 'button', class: 'btn', onclick: () => download('pickup-schedule.json', JSON.stringify({ saved: new Date().toISOString(), assignments: this.getSchedule() }, null, 2), 'application/json') }, 'Export JSON'),
          h('button', { type: 'button', class: 'btn', onclick: () => fileIn.click() }, 'Import JSON'), fileIn,
          saveUrl ? h('button', { type: 'button', class: 'btn primary', onclick: save }, 'Save to server') : null),
        note,
        h('div', { class: 'controls' },
          h('input', { type: 'search', placeholder: 'Search location or account', 'aria-label': 'Search location or account', value: this.edit.q, oninput: (e) => { this.edit.q = e.target.value; fill(); } }),
          sel('Location type', this.edit.category, [['', 'All location types'], ...cats.map((c) => [c, c])], (v) => { this.edit.category = v; }),
          sel('Stream', this.edit.stream, [['', 'All streams'], ...STREAMS.map((x) => [x, this._label(x)])], (v) => { this.edit.stream = v; }),
          sel('Show', this.edit.only, [['', 'All services'], ['risk', 'Overflow risk above 5%'], ['changed', 'Changed from today']], (v) => { this.edit.only = v; }),
          shown),
        h('div', { class: 'wrap tall' }, h('table', {},
          h('thead', {}, h('tr', {}, ...[['Location'], ['Stream'], ['Containers', 'num'], ['Pickup days'], ['Per wk', 'num'], ['Overflow risk', 'num'], ['Safe up to', 'num'], ['Status'], ['Recommended']].map(([t, c]) => h('th', { class: c }, t)))),
          tbody)));
    }

    _route(d) {
      const tbody = h('tbody');
      const count = h('p', { class: 'muted' });
      const fill = () => {
        const rows = analytics.route(d, this.daysOf, this.state.day, this.state.stream);
        count.textContent = `${rows.length} stops and ${fmtInt(sum(rows, (r) => r.containers))} containers on ${this.state.day}.`;
        tbody.replaceChildren(...rows.map((r) => h('tr', {},
          h('td', {}, r.time_window), h('td', {}, r.location), h('td', {}, this._pill(r.stream)),
          h('td', { class: 'num' }, fmtInt(r.containers)), h('td', {}, r.size), h('td', {}, order(this.daysOf(r)).join('/')),
          h('td', {}, split(r.current_days).includes(this.state.day) ? 'Same as now' : h('span', { class: 'pill move' }, 'New day')))));
      };
      const tabs = DAYS.map((day) => h('button', { type: 'button', class: 'tab', 'aria-pressed': String(day === this.state.day),
        onclick: () => { this.state.day = day; tabs.forEach((t) => t.setAttribute('aria-pressed', String(t.textContent === day))); fill(); this._emit(); } }, day));
      const sel = h('select', { 'aria-label': 'Stream', onchange: (e) => { this.state.stream = e.target.value; fill(); this._emit(); } },
        ...['', ...STREAMS].map((v) => h('option', { value: v, selected: v === this.state.stream }, v ? this._label(v) : 'All streams')));
      fill();
      return h('section', {},
        h('h3', {}, 'Daily route plan'),
        h('p', { class: 'muted' }, 'Every stop on your schedule for the chosen day, in time-window order.'),
        h('div', { class: 'controls' }, h('div', { class: 'controls', role: 'group', 'aria-label': 'Day' }, ...tabs), sel),
        count,
        h('div', { class: 'wrap' }, h('table', {},
          h('thead', {}, h('tr', {}, ...['Time window', 'Location', 'Stream', 'Containers', 'Size', 'All days', 'Change'].map((t, i) => h('th', { class: i === 3 ? 'num' : null }, t)))),
          tbody)));
    }

    _moves(d) {
      const rows = d.schedule.filter((r) => r.change === 'Move days')
        .sort((a, b) => (b.current_overflow_risk_at_70 ?? 1) - (a.current_overflow_risk_at_70 ?? 1));
      return h('section', {},
        h('h3', {}, 'Model recommendations: switch days'),
        h('p', { class: 'muted' }, 'Overflow risk = chance a bin overflows at least once in a week, if bins average 70% full at pickup.'),
        h('div', { class: 'wrap' }, h('table', {},
          h('thead', {}, h('tr', {}, ...['Location', 'Stream', 'Pickups/wk', 'Current days', 'Recommended', 'Risk now', 'Risk after'].map((t, i) => h('th', { class: [2, 5, 6].includes(i) ? 'num' : null }, t)))),
          h('tbody', {}, ...rows.map((r) => h('tr', {},
            h('td', {}, r.location), h('td', {}, this._pill(r.stream)), h('td', { class: 'num' }, r.pickups_per_week),
            h('td', {}, r.current_days), h('td', {}, h('b', {}, r.recommended_days)),
            h('td', { class: 'num' + (r.current_overflow_risk_at_70 > 0.2 ? ' bad' : '') }, r.current_overflow_risk_at_70 == null ? 'Days unclear' : fmtPct(r.current_overflow_risk_at_70)),
            h('td', { class: 'num' }, fmtPct(r.recommended_overflow_risk_at_70))))))));
    }

    _times(d) {
      const w = [...d.time_windows].sort((a, b) => b.services - a.services);
      return h('section', {},
        h('h3', {}, 'Best time of day'),
        h('p', { class: 'muted' }, 'Rule-based by location type: early pickups empty everything generated the day before, before people arrive.'),
        h('div', { class: 'windows' }, ...w.map((r) => h('div', { class: 'win' },
          h('span', { class: 'eyebrow' }, r.category), h('b', {}, r.time_window), h('span', { class: 'muted' }, r.reason),
          h('span', { class: 'muted' }, `${r.services} scheduled services`)))));
    }

    _audit(d) {
      const label = h('b'); const out = h('p');
      const update = () => {
        const a = analytics.audit(d, this.state.fill);
        label.textContent = this.state.fill + '%';
        out.replaceChildren(h('b', {}, fmtInt(a.services)), ' services could drop one pickup a week, saving ', h('b', {}, fmtInt(a.liftsSaved)), ' container lifts per week.');
      };
      const id = 'sps-fill';
      const range = h('input', { type: 'range', id, min: 30, max: 60, step: 1, value: this.state.fill,
        oninput: (e) => { this.state.fill = +e.target.value; update(); this._emit(); } });
      update();
      return h('section', {},
        h('h3', {}, 'Bin audit calculator'),
        h('p', { class: 'muted' }, 'Measure how full bins are at pickup for two weeks, then set the average here.'),
        h('div', { class: 'panel' }, h('label', { for: id }, 'Bins average ', label, ' full at pickup'), range, out));
    }

    _oncall(d) {
      const rows = [...d.oncall].sort((a, b) => a.type.localeCompare(b.type) || a.location.localeCompare(b.location));
      return h('section', {},
        h('h3', {}, 'On-call and event service'),
        h('p', { class: 'muted' }, 'Roll-offs and temporary or event accounts: call these in rather than running them on a fixed day.'),
        this.getAttribute('oncall-href') ? h('div', { class: 'controls' },
          h('a', { class: 'btn primary', href: this.getAttribute('oncall-href') + '#add-event' }, '+ Add event'),
          h('a', { class: 'btn', href: this.getAttribute('oncall-href') + '#oncall' }, 'Request a pickup')) : null,
        h('div', { class: 'wrap' }, h('table', {},
          h('thead', {}, h('tr', {}, ...['Type', 'Location', 'Stream', 'Containers', 'Size', 'What to do'].map((t, i) => h('th', { class: i === 3 ? 'num' : null }, t)))),
          h('tbody', {}, ...rows.map((r) => h('tr', {}, h('td', {}, r.type), h('td', {}, r.location), h('td', {}, this._pill(r.stream)),
            h('td', { class: 'num' }, fmtInt(r.containers)), h('td', {}, r.size), h('td', {}, r.recommendation)))))));
    }

    _method(d) {
      const c = analytics.costs(d);
      const table = (heads, rows) => h('div', { class: 'wrap' }, h('table', {}, h('thead', {}, h('tr', {}, ...heads.map((t) => h('th', {}, t)))), h('tbody', {}, ...rows.map((r) => h('tr', {}, ...r.map((v) => h('td', {}, v)))))));
      return h('details', {}, h('summary', {}, 'How this was worked out'),
        h('div', { class: 'stack' },
          h('ul', {},
            h('li', {}, 'Missing pickup frequencies were filled in with a random forest model; missing costs with a regression on weekly volume and container lifts.'),
            h('li', {}, 'Each service was simulated for 600 weeks across every combination of pickup days. The scheduler re-runs the same simulation in your browser for any days you pick.'),
            h('li', {}, 'Daily waste patterns and summer volumes are assumptions by location type. A bin audit or hauler weight tickets would replace them.')),
          h('p', { class: 'muted' }, `${c.matchedCount} locations have a matched cost totalling ${fmtUsd(c.matchedTotal)}; the model estimates ${fmtUsd(c.predictedTotal)} more across ${c.predictedCount} others (per billing period).`),
          table(['Model', 'Method', 'Result', 'Also', 'Compared with'], d.model_performance.map((r) => [r.component, r.method, r.metric, r.metric_2, r.comparison])),
          table(['Avg fill today', 'At risk, current days', 'At risk, recommended', 'Could drop 1 pickup', 'Lifts saved/wk'],
            d.sensitivity.map((r) => [fmtPct(r.avg_fill_today), r.at_risk_current_days, r.at_risk_recommended_days, r.could_drop_one, r.lifts_saved_per_week]))));
    }
  }

  if (!customElements.get('sac-pickup-schedule')) customElements.define('sac-pickup-schedule', SacPickupSchedule);
  window.SacPickupSchedule = SacPickupSchedule;
})();
