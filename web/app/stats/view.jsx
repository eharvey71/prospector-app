"use client";
// The Stats page, as a pure view: it draws the document the engine
// stored and reads nothing itself, so it can be rendered from sample data
// without Firebase. The numbers come from functions/user_stats.py; the
// advice comes from functions/coach.py and says whether a model wrote it.
//
// How color is used here, because it is the point of the page:
//   - Status (red / amber / green) means "fix first / worth doing /
//     working" and nothing else. It always travels with an icon and a
//     word, never alone.
//   - Blue is the data. Orange marks one thing only, the near misses.
//     Gray is context. Text is never colored.

import Link from "next/link";
import { useEffect, useRef, useState } from "react";

const fmt = (n) => (n == null ? "–" : Number(n).toLocaleString("en-US"));
const toDate = (v) => (!v ? null : v.seconds ? new Date(v.seconds * 1000) : new Date(v));
function ago(d) {
  if (!d) return "never";
  const mins = Math.max(0, Math.round((Date.now() - d.getTime()) / 60000));
  return mins < 60 ? `${mins}m ago` : mins < 60 * 48
    ? `${Math.round(mins / 60)}h ago` : `${Math.round(mins / 1440)}d ago`;
}

const TONES = {
  fix: { label: "Fix first", icon: "M12 7v6M12 16.5v.5" },
  improve: { label: "Worth doing", icon: "M7 14l5-5 5 5" },
  keep: { label: "Working", icon: "M7 12.5l3.5 3.5L17 9" },
};
const LINKS = {
  settings: ["/settings", "Open Settings"],
  profile: ["/profile", "Open Profile"],
  queue: ["/", "Open your queue"],
};
const DIM_NAMES = {
  skills: "Skills", seniority: "Seniority", domain: "Field",
  logistics: "Location and work mode",
};

function ToneChip({ tone, label }) {
  const t = TONES[tone];
  if (!t) return null;
  return (
    <span className={`st-chip tone-${tone}`}>
      <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true">
        <circle cx="12" cy="12" r="10" fill="currentColor" />
        <path d={t.icon} stroke="#fff" strokeWidth="2.4" fill="none"
              strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      <b>{label || t.label}</b>
    </span>
  );
}

// --- measuring, so SVG text is drawn at its real size on every screen ------
function useWidth() {
  const ref = useRef(null);
  const [w, setW] = useState(0);
  useEffect(() => {
    if (!ref.current) return;
    const ro = new ResizeObserver(([e]) => setW(Math.floor(e.contentRect.width)));
    ro.observe(ref.current);
    return () => ro.disconnect();
  }, []);
  return [ref, w];
}

// One tooltip for a chart. Values lead, labels follow. Keyboard focus shows
// the same thing as hover, and nothing is only in the tooltip: each chart
// has a table underneath.
function useTip() {
  const [tip, setTip] = useState(null);
  const bind = (value, label) => ({
    tabIndex: 0,
    role: "img",
    "aria-label": `${label}: ${value}`,
    onPointerMove: (e) => setTip({ x: e.clientX, y: e.clientY, value, label }),
    onPointerLeave: () => setTip(null),
    onFocus: (e) => {
      const r = e.currentTarget.getBoundingClientRect();
      setTip({ x: r.left + r.width / 2, y: r.top, value, label });
    },
    onBlur: () => setTip(null),
  });
  const el = tip && (
    <div className="st-tip" role="status"
         style={{ left: Math.min(tip.x + 12, window.innerWidth - 180), top: tip.y + 14 }}>
      <b>{tip.value}</b><span>{tip.label}</span>
    </div>
  );
  return [bind, el];
}

function niceTicks(max) {
  if (max <= 0) return [0, 1];
  const raw = max / 3;
  const pow = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((m) => m * pow).find((s) => s >= raw) || raw;
  const whole = Math.max(1, Math.round(step));
  const out = [];
  for (let v = 0; v < max + whole; v += whole) out.push(v);
  return out;
}

function TableView({ head, rows }) {
  return (
    <details className="st-table">
      <summary>Show as a table</summary>
      <table>
        <thead><tr>{head.map((h) => <th key={h}>{h}</th>)}</tr></thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i}>{r.map((c, j) => <td key={j}>{c}</td>)}</tr>
          ))}
        </tbody>
      </table>
    </details>
  );
}

// A named row with a bar and one figure. The bar is a share of its own
// whole (a meter) or of the largest row (a ranked bar); the figure and the
// caption carry the exact values, so the bar never has to be read off.
function BarRow({ name, share, figure, caption, tone, chip, note }) {
  const pct = Math.max(0, Math.min(100, share || 0));
  return (
    <div className={`st-row${tone && tone !== "none" ? ` tone-${tone}` : ""}`}>
      <div className="st-row-head">
        <span className="st-row-name">{name}{chip}</span>
        <span className="st-row-fig">{figure}</span>
      </div>
      <div className="st-track"><div className="st-fill" style={{ width: `${pct}%` }} /></div>
      {caption && <div className="st-row-cap">{caption}</div>}
      {note && <div className="st-row-note">{note}</div>}
    </div>
  );
}

function Panel({ title, sub, children, wide, order }) {
  return (
    <section className={`st-panel${wide ? " wide" : ""}`} style={order ? { order } : undefined}>
      <h2>{title}</h2>
      {sub && <p className="st-sub">{sub}</p>}
      {children}
    </section>
  );
}

// --- the scores near the bar ------------------------------------------------
function ScoreChart({ scores, bar }) {
  const [ref, width] = useWidth();
  const [bind, tip] = useTip();
  const bin = scores.bin;
  // The interesting part is the neighborhood of the bar. Most jobs score
  // far below it, and on one honest scale they would flatten everything
  // near the bar to a pixel; the caption says how many are left out.
  const first = Math.max(0, Math.floor((bar - 25) / bin));
  const shown = scores.bins.slice(first).map((n, i) => {
    const lo = (first + i) * bin;
    const kind = lo >= bar ? "in" : lo >= bar - scores.near_points ? "near" : "off";
    return { lo, hi: Math.min(lo + bin - 1, 100), n, kind };
  });
  const hidden = scores.bins.slice(0, first).reduce((a, b) => a + b, 0);
  const H = 200, L = 34, R = 10, T = 22, B = 26;
  const plotW = Math.max(0, width - L - R), plotH = H - T - B;
  const ticks = niceTicks(Math.max(...shown.map((s) => s.n), 1));
  const top = ticks[ticks.length - 1];
  const band = shown.length ? plotW / shown.length : 0;
  const colW = Math.max(4, Math.min(24, band - 2));
  const y = (v) => T + plotH - (v / top) * plotH;
  const barX = L + ((bar - first * bin) / bin) * band;
  const KIND = { in: "At or above your bar", near: "Near miss", off: "Further off" };

  return (
    <div ref={ref} className="st-chart">
      {width > 0 && (
        <svg width={width} height={H} role="group"
             aria-label={`Jobs by score, from ${first * bin} to 100. Your bar is ${bar}.`}>
          {ticks.map((t) => (
            <g key={t}>
              <line x1={L} x2={width - R} y1={y(t)} y2={y(t)} className="st-grid" />
              <text x={L - 6} y={y(t) + 4} textAnchor="end" className="st-tick">{fmt(t)}</text>
            </g>
          ))}
          <line x1={L} x2={width - R} y1={y(0)} y2={y(0)} className="st-axis" />
          {shown.map((s, i) => {
            const h = s.n ? Math.max(2, (s.n / top) * plotH) : 0;
            const x = L + i * band + (band - colW) / 2;
            return (
              <g key={s.lo} className="st-mark"
                 {...bind(`${fmt(s.n)} jobs`, `scored ${s.lo}–${s.hi} · ${KIND[s.kind]}`)}>
                <rect x={L + i * band} y={T} width={band} height={plotH} fill="transparent" />
                {h > 0 && (
                  <path className={`st-col k-${s.kind}`}
                        d={`M${x},${y(0)} V${y(0) - h + Math.min(4, h)} `
                           + `q0,-${Math.min(4, h)} ${Math.min(4, h)},-${Math.min(4, h)} `
                           + `H${x + colW - Math.min(4, h)} `
                           + `q${Math.min(4, h)},0 ${Math.min(4, h)},${Math.min(4, h)} `
                           + `V${y(0)} Z`} />
                )}
              </g>
            );
          })}
          {/* Ticks sit on the edges between columns, at round tens, so the
              bar's own number lines up with its line. */}
          {shown.map((s, i) => s.lo % 10 === 0 && (
            <text key={s.lo} x={L + i * band} y={H - 8}
                  textAnchor="middle" className="st-tick">{s.lo}</text>
          ))}
          <text x={L + shown.length * band} y={H - 8} textAnchor="middle"
                className="st-tick">100</text>
          <line x1={barX} x2={barX} y1={T - 6} y2={y(0)} className="st-ref" />
          <text x={Math.min(barX + 5, width - R - 70)} y={T - 9} className="st-reflabel">
            Your bar: {bar}
          </text>
        </svg>
      )}
      {tip}
      <div className="st-legend">
        <span><i className="k-in" />At or above your bar</span>
        <span><i className="k-near" />Near miss</span>
        <span><i className="k-off" />Further off</span>
      </div>
      {hidden > 0 && (
        <p className="st-row-cap">
          {fmt(hidden)} more jobs scored under {first * bin} and are not drawn.
        </p>
      )}
      <TableView head={["Score", "Jobs", ""]}
                 rows={shown.map((s) => [`${s.lo}–${s.hi}`, fmt(s.n), KIND[s.kind]])} />
    </div>
  );
}

// --- weekly activity --------------------------------------------------------
function WeeklyChart({ weekly }) {
  const [ref, width] = useWidth();
  const [bind, tip] = useTip();
  const H = 190, L = 34, R = 10, T = 18, B = 26;
  const plotW = Math.max(0, width - L - R), plotH = H - T - B;
  const ticks = niceTicks(Math.max(...weekly.flatMap((w) => [w.queued, w.applied]), 1));
  const top = ticks[ticks.length - 1];
  const band = weekly.length ? plotW / weekly.length : 0;
  const colW = Math.max(4, Math.min(24, (band - 14) / 2));
  const y = (v) => T + plotH - (v / top) * plotH;
  const label = (iso) => new Date(`${iso}T12:00:00Z`)
    .toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
  const col = (x, v, cls) => {
    const h = v ? Math.max(2, (v / top) * plotH) : 0;
    const r = Math.min(4, h);
    return h > 0 && (
      <path className={`st-col ${cls}`}
            d={`M${x},${y(0)} V${y(0) - h + r} q0,-${r} ${r},-${r} H${x + colW - r} `
               + `q${r},0 ${r},${r} V${y(0)} Z`} />
    );
  };
  const last = weekly.length - 1;

  return (
    <div ref={ref} className="st-chart">
      {width > 0 && (
        <svg width={width} height={H} role="group"
             aria-label="Jobs added to your queue and applications sent, by week">
          {ticks.map((t) => (
            <g key={t}>
              <line x1={L} x2={width - R} y1={y(t)} y2={y(t)} className="st-grid" />
              <text x={L - 6} y={y(t) + 4} textAnchor="end" className="st-tick">{fmt(t)}</text>
            </g>
          ))}
          <line x1={L} x2={width - R} y1={y(0)} y2={y(0)} className="st-axis" />
          {weekly.map((w, i) => {
            const x0 = L + i * band + (band - (2 * colW + 2)) / 2;
            return (
              <g key={w.week} className="st-mark"
                 {...bind(`${fmt(w.applied)} sent · ${fmt(w.queued)} added`,
                          `week of ${label(w.week)}`)}>
                <rect x={L + i * band} y={T} width={band} height={plotH} fill="transparent" />
                {col(x0, w.queued, "k-off")}
                {col(x0 + colW + 2, w.applied, "k-in")}
                {/* Only the current week is labeled; the axis, the tooltip
                    and the table carry the rest. */}
                {i === last && w.applied > 0 && (
                  <text x={x0 + colW + 2 + colW / 2} y={y(w.applied) - 5}
                        textAnchor="middle" className="st-val">{fmt(w.applied)}</text>
                )}
                <text x={L + i * band + band / 2} y={H - 8} textAnchor="middle"
                      className="st-tick">
                  {(band > 46 || i % 2 === last % 2) ? label(w.week) : ""}
                </text>
              </g>
            );
          })}
        </svg>
      )}
      {tip}
      <div className="st-legend">
        <span><i className="k-off" />Jobs added to your queue</span>
        <span><i className="k-in" />Applications sent</span>
      </div>
      <TableView head={["Week of", "Added to queue", "Applications sent"]}
                 rows={weekly.map((w) => [label(w.week), fmt(w.queued), fmt(w.applied)])} />
    </div>
  );
}

// A rebuild reads every application and then waits on a model. That is
// long enough that small gray text reads as "nothing is happening", so
// the page says so loudly: what step the engine is on, and for how long.
//
// The step is real. refresh_stats writes `building.stage` into the stats
// document as it goes and the page is already listening to it. Before the
// first of those arrives the function is still starting, and the page
// says that instead of pretending to be further along.
const BUILD_STALE_MS = 5 * 60 * 1000;   // functions/main.py STATS_BUILD_MINUTES
const STEPS = [
  ["starting", "Starting up"],
  ["reading", "Reading your job history and running the numbers"],
  ["advising", "Asking the AI what to do next"],
];

export function buildInFlight(data) {
  const at = toDate(data?.building?.startedAt);
  return at && Date.now() - at.getTime() < BUILD_STALE_MS ? data.building : null;
}

function useElapsed(active, since) {
  const [now, setNow] = useState(() => Date.now());
  const started = useRef(null);
  if (active && started.current == null) started.current = since || Date.now();
  if (!active) started.current = null;
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [active]);
  const secs = active ? Math.max(0, Math.floor((now - started.current) / 1000)) : 0;
  return `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, "0")}`;
}

function Working({ stage, elapsed, first, viewing }) {
  const at = Math.max(0, STEPS.findIndex(([k]) => k === stage));
  return (
    <section className="st-working" role="status" aria-live="polite">
      <div className="st-working-head">
        <span className="spinner st-working-spin" aria-hidden="true" />
        <div>
          <h2>{first ? "Building" : "Rebuilding"} {viewing ? "these" : "your"} stats</h2>
          <p>Working for <b className="st-clock">{elapsed}</b>. This can take a little while.</p>
        </div>
      </div>
      <ol className="st-steps">
        {STEPS.map(([key, text], i) => (
          <li key={key} className={i < at ? "done" : i === at ? "now" : "todo"}>
            <span className="st-step-mark" aria-hidden="true">
              {i < at ? (
                <svg viewBox="0 0 24 24" width="18" height="18">
                  <circle cx="12" cy="12" r="10" fill="currentColor" />
                  <path d="M7 12.5l3.5 3.5L17 9" stroke="#fff" strokeWidth="2.4"
                        fill="none" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              ) : i === at ? <span className="spinner" /> : <span className="st-step-dot" />}
            </span>
            {text}
            <span className="st-sr">
              {i < at ? " (done)" : i === at ? " (in progress)" : " (not started)"}
            </span>
          </li>
        ))}
      </ol>
      <div className="st-bar" aria-hidden="true"><i /></div>
      <p className="st-working-foot">
        It finishes on its own, even if you leave this page.
        {!first && " The numbers below are the previous ones until it does."}
      </p>
    </section>
  );
}

function Tile({ label, value, unit, sub, chip }) {
  return (
    <div className="st-tile">
      <div className="st-tile-label">{label}</div>
      <div className="st-tile-value">{value}{unit && <small>{unit}</small>}</div>
      <div className="st-tile-sub">{sub}</div>
      {chip}
    </div>
  );
}

// Where the last crawl and the engine's own counters went when they left
// the queue page.
function EnginePanel({ engine, health }) {
  const crawlAt = toDate(health?.crawl?.lastRunAt);
  const stale = !crawlAt || Date.now() - crawlAt.getTime() > 8 * 3600e3;
  const failed = health?.crawl?.ok === false;
  const llm = health?.llm;
  const errAt = toDate(health?.errors?.lastErrorAt);
  const errRecent = errAt && Date.now() - errAt.getTime() < 24 * 3600e3;
  const items = [
    ["Jobs seen", fmt(engine.seen)],
    ["Filtered out", fmt(engine.filtered_out)],
    ["Scored", fmt(engine.scored)],
    ["Matched", fmt(engine.matched)],
    ["Postings in the last crawl",
     health?.crawl?.ok === true ? fmt(health.crawl.postings) : "–"],
  ];
  if (llm) {
    const k = Math.round(((llm.input_tokens || 0) + (llm.output_tokens || 0)) / 1000);
    items.push(["AI calls today (all users)", fmt(llm.calls || 0)]);
    items.push(["AI tokens today (all users)", `${fmt(k)}k`]);
  }
  return (
    <Panel wide title="The engine"
           sub="Lifetime counts for your account. Seen = checked for you; filtered out = did not resemble your titles or skills; scored = rated against your profile; matched = cleared your bar.">
      <p className="st-crawl">
        Last crawl {ago(crawlAt)}
        {failed && <ToneChip tone="fix" label="Failed" />}
        {!failed && stale && crawlAt && <ToneChip tone="improve" label="Overdue" />}
      </p>
      <dl className="st-facts">
        {items.map(([k, v]) => (<div key={k}><dt>{k}</dt><dd>{v}</dd></div>))}
      </dl>
      {llm && (llm.errors || 0) > 0 && (
        <p className="st-row-cap" title={llm.lastError || ""}>
          <ToneChip tone="improve" label={`${fmt(llm.errors)} AI calls failed today`} />
        </p>
      )}
      {errRecent && (
        <p className="st-row-cap" title={health?.errors?.lastError || ""}>
          <ToneChip tone="improve" label="Pipeline errors in the last 24 hours" />
          {" "}{health?.errors?.lastError}
        </p>
      )}
    </Panel>
  );
}

// `viewing` is set when an admin is looking at someone else's page: a
// banner says whose it is, and the "Open Settings" style links are left
// out, because they would open the ADMIN's settings, not that user's.
export function StatsView({ data, health, loading, busy, onRefresh, error, viewing }) {
  const m = data?.metrics;
  const c = data?.coaching;
  const computedAt = toDate(data?.computedAt);
  // Working = this page asked for a rebuild, or the document says one is
  // under way (another tab, or an admin looking at this user's page).
  const building = buildInFlight(data);
  const working = busy || !!building;
  const elapsed = useElapsed(working, toDate(building?.startedAt)?.getTime());
  const workingPanel = working && (
    <Working stage={building?.stage || "starting"} elapsed={elapsed}
             first={!m} viewing={viewing} />
  );

  const header = (
    <>
    {viewing && (
      <div className="st-viewing" role="status">
        <b>Admin view.</b> These are the stats for {viewing}, as they see
        them. The advice is written to them. <Link href="/stats">Back to yours</Link>
      </div>
    )}
    <div className="st-head">
      <h1>Stats</h1>
      <span className="st-updated">
        {!working && computedAt ? `Updated ${ago(computedAt)}` : ""}
      </span>
      {onRefresh && (
        <button className="btn" disabled={working || loading} onClick={onRefresh}>
          {working ? <><span className="spinner sm" aria-hidden="true" />Rebuilding…</>
                   : "Refresh"}
        </button>
      )}
    </div>
    </>
  );

  if (!m) {
    return (
      <div className="stats">
        {header}
        {error && <div className="notice warn">{error}</div>}
        {workingPanel}
        {!working && !loading && !error && (
          <p className="st-sub">Your stats are built from the jobs in your queue.
            Nothing has been computed yet.</p>
        )}
        {health && <EnginePanel engine={{}} health={health} />}
      </div>
    );
  }

  const { totals: t, scores: s, waiting: w, pace: p, engine: e } = m;
  const delta = p.applied_7d - p.applied_prev_7d;
  const maxGap = Math.max(...(c?.gap_themes || []).map((g) => g.jobs), 1);
  const maxSkip = Math.max(...m.skips.map((x) => x.jobs), 1);
  const thin = t.decided < 5;

  return (
    <div className="stats">
      {header}
      {error && <div className="notice warn">{error}</div>}
      {workingPanel}

      {/* While rebuilding, the previous numbers stay where they are, dimmed:
          no blank page, no jump when the new ones land. */}
      <div className={working ? "st-stale" : undefined} aria-busy={working || undefined}>

      {/* 1. What to do. The page leads with direction, then shows its work. */}
      <section className="st-coach">
        <div className="st-coach-head">
          <span className="st-eyebrow">What to do next</span>
          <span className="st-src">
            {c?.source === "ai" ? "Written by AI from the numbers below"
                                : "From the numbers below"}
          </span>
        </div>
        <p className="st-headline">{c?.headline}</p>
        {(c?.recommendations || []).length === 0 && (
          <p className="st-sub">No recommendations yet. They appear once there
            is enough history to say something true.</p>
        )}
        <ol className="st-recs">
          {(c?.recommendations || []).map((r, i) => (
            <li key={i} className={`st-rec tone-${r.tone}`}>
              <ToneChip tone={r.tone} />
              <h3>{r.title}</h3>
              <p className="st-ev">{r.evidence}</p>
              <p className="st-act">
                {r.action}{" "}
                {!viewing && LINKS[r.link]
                  && <Link href={LINKS[r.link][0]}>{LINKS[r.link][1]} →</Link>}
              </p>
            </li>
          ))}
        </ol>
      </section>

      {/* 2. The four numbers. */}
      <div className="st-tiles">
        <Tile label="Applications sent" value={fmt(t.applied)}
              sub={`${fmt(p.applied_7d)} in the last 7 days`}
              chip={delta !== 0 && (
                <span className={`st-delta ${delta > 0 ? "up" : "down"}`}>
                  {delta > 0 ? "▲" : "▼"} {Math.abs(delta)} vs the week before
                </span>
              )} />
        <Tile label="Apply rate" value={t.apply_rate_pct == null ? "–" : t.apply_rate_pct}
              unit={t.apply_rate_pct == null ? "" : "%"}
              sub={`of the ${fmt(t.decided)} jobs you decided on`} />
        <Tile label="Waiting on you" value={fmt(w.total)}
              sub={w.stale ? `${fmt(w.stale)} for more than ${w.stale_days} days`
                           : "none going stale"}
              chip={w.tone !== "none" && <ToneChip tone={w.tone}
                label={w.tone === "fix" ? "Going stale" : "Some aging"} />} />
        <Tile label="Days to apply"
              value={p.median_days_to_apply == null ? "–" : p.median_days_to_apply}
              sub="median, from match to sent" />
      </div>

      {/* 3. Where jobs drop out. Each row is a share of the step before. */}
      <div className="st-stack">
        <Panel wide title="Where jobs go"
               sub="Each bar is the share that made it past that step.">
          <BarRow name="Passed the keyword filter" share={e.passed_filter_pct}
                  figure={`${e.passed_filter_pct ?? "–"}%`}
                  caption={`${fmt(e.passed_filter)} of ${fmt(e.seen)} jobs seen · ${fmt(e.filtered_out)} filtered out`} />
          <BarRow name={`Cleared your bar of ${m.bar}`} share={e.cleared_bar_pct}
                  figure={`${e.cleared_bar_pct ?? "–"}%`}
                  caption={`${fmt(e.matched)} of ${fmt(e.scored)} jobs scored`} />
          <BarRow name="You applied" share={t.applied_of_queue_pct}
                  figure={`${t.applied_of_queue_pct ?? "–"}%`}
                  caption={`${fmt(t.applied)} of ${fmt(t.reached_queue)} jobs that reached your queue`} />
        </Panel>
      </div>

      {/* 4-7. Two columns on a wide screen, balanced by height. On a phone
          they collapse into one, and `order` restores the reading order:
          the bar, what holds scores down, your decisions, the rest. */}
      <div className="st-cols">
        <div className="st-colm">
          <Panel order={1} title="How close the near misses are"
                 sub={`Jobs by score, around your bar of ${m.bar}.`}>
            <ScoreChart scores={s} bar={m.bar} />
            <p className="st-callout">
              <b>{fmt(s.near_miss)}</b> jobs were turned away within {s.near_points} points
              of your bar.
              {s.lower_bar.filter((o) => o.adds > 0).map((o) => (
                <span key={o.bar}> A bar of {o.bar} would have let in {fmt(o.adds)}.</span>
              ))}
            </p>
          </Panel>
          <Panel order={3} title="What holds your scores down"
                 sub={m.rubric.basis === "reach"
                   ? `Average rating out of 10, across jobs scoring within ${m.rubric.reach_points} points of your bar.`
                   : "Average rating out of 10, across every job scored."}>
            {m.rubric.dims.length === 0 && <p className="st-empty">Nothing scored yet.</p>}
            {m.rubric.dims.map((d) => (
              <BarRow key={d.key} name={DIM_NAMES[d.key] || d.key} share={d.avg * 10}
                      figure={d.avg.toFixed(1)} tone={d.tone}
                      chip={d.tone === "fix" || d.tone === "improve"
                        ? <ToneChip tone={d.tone} label="Weakest" /> : null} />
            ))}
          </Panel>
          <Panel order={5} title="Why you skip"
                 sub={`${fmt(t.skipped)} jobs skipped.`}>
            {m.skips.length === 0 && <p className="st-empty">No skips yet.</p>}
            {m.skips.map((x) => (
              <BarRow key={x.reason} name={x.reason} share={(100 * x.jobs) / maxSkip}
                      figure={fmt(x.jobs)} caption={x.pct != null ? `${x.pct}% of skips` : ""} />
            ))}
          </Panel>
          <Panel order={7} title="Cover letters"
                 sub="Letters the engine drafted for you.">
            <dl className="st-facts two">
              <div><dt>Written</dt><dd>{fmt(m.letters.written)}</dd></div>
              <div><dt>Passed the quality check</dt>
                <dd>{m.letters.passed_pct == null ? "–" : `${m.letters.passed_pct}%`}</dd></div>
              <div><dt>Rewritten at least once</dt><dd>{fmt(m.letters.rewritten)}</dd></div>
            </dl>
          </Panel>
        </div>
        <div className="st-colm">
          <Panel order={2} title="What you apply to, by score"
                 sub="Of the jobs you made a decision on, the share you applied to.">
            {s.bands.length === 0 && <p className="st-empty">No decisions yet.</p>}
            {s.bands.map((b) => (
              <BarRow key={b.label} name={`Scored ${b.label}`} share={b.pct}
                      figure={`${b.pct ?? "–"}%`}
                      caption={`applied to ${fmt(b.applied)} of ${fmt(b.decided)}`} />
            ))}
            {s.avg_applied != null && s.avg_skipped != null && (
              <p className="st-callout">
                Jobs you applied to scored <b>{s.avg_applied}</b> on average.
                Jobs you skipped scored <b>{s.avg_skipped}</b>.
              </p>
            )}
            {thin && <p className="st-row-cap">Few decisions so far, so read this loosely.</p>}
          </Panel>
          <Panel order={4} title="What employers keep asking for"
                 sub={`Gaps raised on ${fmt(m.gaps.jobs_considered)} jobs within reach of your bar${c?.themes_source === "ai" ? ", grouped by AI" : ""}.`}>
            {(c?.gap_themes || []).length === 0 && <p className="st-empty">No recurring gaps.</p>}
            {(c?.gap_themes || []).map((g) => (
              <BarRow key={g.label} name={g.label} share={(100 * g.jobs) / maxGap}
                      figure={fmt(g.jobs)} note={g.advice} />
            ))}
            {(c?.gap_themes || []).length > 0 && (
              <p className="st-row-cap">Figures are the number of jobs that raised each gap.</p>
            )}
          </Panel>
          <Panel order={6} title="Waiting on you"
                 sub={w.total ? `Oldest has waited ${fmt(w.oldest_days)} days.` : "Nothing is waiting."}>
            <dl className="st-facts two">
              <div><dt>Matches</dt><dd>{fmt(w.matches)}</dd></div>
              <div><dt>Review</dt><dd>{fmt(w.review)}</dd></div>
              <div><dt>Ready to apply</dt><dd>{fmt(w.ready)}</dd></div>
              <div><dt>Over {w.stale_days} days</dt><dd>{fmt(w.stale)}</dd></div>
            </dl>
            {w.tone !== "none" && (
              <p className="st-callout">
                <ToneChip tone={w.tone} label={w.tone === "fix" ? "Going stale" : "Some aging"} />
                {" "}Postings close.{" "}
              {!viewing && <Link href="/">Open your queue →</Link>}
              </p>
            )}
          </Panel>
          <Panel order={8} title="Found for you or added by you"
                 sub="Share applied to, of the jobs you decided on.">
            <BarRow name="Found by the engine" share={m.sources.engine.apply_rate_pct}
                    figure={`${m.sources.engine.apply_rate_pct ?? "–"}%`}
                    caption={`${fmt(m.sources.engine.applied)} applied · ${fmt(m.sources.engine.queue)} reached your queue`} />
            <BarRow name="Added by you" share={m.sources.added.apply_rate_pct}
                    figure={`${m.sources.added.apply_rate_pct ?? "–"}%`}
                    caption={`${fmt(m.sources.added.applied)} applied · ${fmt(m.sources.added.queue)} added`} />
          </Panel>
        </div>
      </div>

      <div className="st-stack">
        <Panel wide title="Your last 8 weeks"
               sub="Jobs that entered your queue and applications you sent, by week.">
          <WeeklyChart weekly={m.weekly} />
        </Panel>
        <EnginePanel engine={e} health={health} />
      </div>

      <p className="st-foot">
        Built from {fmt(data.applications)} jobs in your history. Prospector
        does not know whether an application got a reply, so nothing here
        measures outcomes.
      </p>
      </div>
    </div>
  );
}
