// Pure viewer logic (no DOM): shared clock, latest-selection loading, gaps, camera projection.
// Imported by app.js in the browser and by tests/*.test.js under node.

export const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

// ---------------------------------------------------------------- data folder and format version (docs/DATA_FORMAT.md)
export const DATA_FORMAT = "mouse-reach-3d-viewer/2";          // index.json
export const GENERATED_FORMAT = "mouse-reach-3d-generated/2";  // generated/index.json

// the data folder: ?data=<folder or URL> of the page address, else data/ next to the page; always ends in "/"
export function dataRoot(search) {
  const d = new URLSearchParams(search || "").get("data") || "data/";
  return d.endsWith("/") ? d : `${d}/`;
}

// null when the file's format is the one this viewer reads, else a sentence saying what is wrong
export function formatProblem(json, want) {
  const got = json && json.format;
  if (got === want) return null;
  const [name] = want.split("/");
  if (typeof got === "string" && got.startsWith(`${name}/`))
    return `format ${got}, but this viewer reads ${want}. Convert the folder to ${want} (docs/DATA_FORMAT.md, "Versions").`;
  return `not a ${want} file (format: ${got === undefined ? "missing" : JSON.stringify(got)}).`;
}

// ---------------------------------------------------------------- trial loading: the last selection always wins
export function createTrialLoader(load) {
  let seq = 0;
  return {
    // load(key) -> Promise<data>; onApply runs only if no newer select() started meanwhile
    async select(key, onApply, onError) {
      const token = ++seq;
      try {
        const data = await load(key, () => token === seq);
        if (token !== seq) return { key, applied: false };
        onApply(data, key);
        return { key, applied: true };
      } catch (err) {
        if (token === seq && onError) onError(err, key);
        return { key, applied: false, error: err };
      }
    },
    isLatest: (token) => token === seq,
    get token() { return seq; },
  };
}

// ---------------------------------------------------------------- one clock for the 3D view and both 2D panels
export function lastIndexAtOrBefore(times, t) {
  let lo = 0, hi = times.length - 1;
  if (t <= times[0]) return 0;
  if (t >= times[hi]) return hi;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (times[mid] <= t) lo = mid; else hi = mid;
  }
  return lo;
}

export class Clock {
  constructor(times = [0]) { this.speed = 0.1; this.setTimes(times); }
  setTimes(times) { this.times = times; this.playing = false; this.seek(0); }
  get n() { return this.times.length; }
  seek(i) { this.frame = clamp(Math.round(i), 0, this.n - 1); this.t = this.times[this.frame]; }
  step(d) { this.playing = false; this.seek(this.frame + d); }
  play() { if (this.frame >= this.n - 1) this.seek(0); this.playing = true; }
  pause() { this.playing = false; }
  // advance by real elapsed ms x speed, on the recorded timestamps (dropped frames keep their real duration)
  advance(dtMs) {
    if (!this.playing) return false;
    this.t += (dtMs / 1000) * this.speed;
    if (this.t >= this.times[this.n - 1]) { this.seek(this.n - 1); this.playing = false; return true; }
    const f = lastIndexAtOrBefore(this.times, this.t);
    const changed = f !== this.frame;
    this.frame = f;
    return changed;
  }
}

// ---------------------------------------------------------------- gaps
// runs of consecutive true values: [[start, end], ...] inclusive; a trail or path is drawn only inside a run
export function validRuns(valid, from = 0, to = valid.length - 1) {
  const out = [];
  let start = -1;
  for (let i = from; i <= to; i++) {
    if (valid[i] && start < 0) start = i;
    if (!valid[i] && start >= 0) { out.push([start, i - 1]); start = -1; }
  }
  if (start >= 0) out.push([start, to]);
  return out;
}

// a 2D keypoint is drawn when it has a position; tracks exported with likelihoods also need likelihood >= thresh
export const trackValid = (tr, i, thresh) => !!tr && tr.x[i] !== null && tr.x[i] !== undefined &&
  (!tr.lik || (thresh === null || thresh === undefined) || (tr.lik[i] !== null && tr.lik[i] >= thresh));
// a 3D point is drawn wherever it has a side partner (code 0 = views agree, 4 = views disagree by > 10 px: drawn anyway)
export const pointValid = (pt, i) => !!pt && pt.code[i] !== 5 && pt.X[i] !== null && pt.X[i] !== undefined;
export const pointDisagrees = (pt, i) => !!pt && pt.code[i] === 4;
export const point3 = (pt, i) => [pt.X[i], pt.Y[i], pt.Z[i]];

export function gapReason(pt, i, meta) {
  const c = pt.code[i];
  if (c === 0 || c === 4) return null;
  return meta.reconstruction.code_meaning[String(c)];
}

// ---------------------------------------------------------------- cameras: viewer frame -> lab frame -> pixels
export function viewerToLab(v, vf) {
  return [0, 1, 2].map((k) => v[k] * vf.flip[k] + vf.origin_lab[k]);
}

export function projectP(P, X) {
  const h = P.map((row) => row[0] * X[0] + row[1] * X[1] + row[2] * X[2] + row[3]);
  return [h[0] / h[2], h[1] / h[2]];
}

export function reprojectViewer(meta, view, v) {
  return projectP(meta.reconstruction.cameras[view].P, viewerToLab(v, meta.viewer_frame));
}

// ---------------------------------------------------------------- hand in 3D
// The side camera looks almost straight along X (from +X), so a side pixel fixes a point's height and front-back
// position, and leaves only X open. backProjectAtX returns the viewer-frame point on the ray of side pixel (u, v)
// whose viewer X is Xv.
export function backProjectAtX(meta, u, v, Xv) {
  const P = meta.reconstruction.cameras.side.P, vf = meta.viewer_frame;
  const Xl = Xv * vf.flip[0] + vf.origin_lab[0];
  // (P0 - u P2) . [X Y Z 1] = 0 and (P1 - v P2) . [X Y Z 1] = 0, with X known: 2 equations in Y, Z
  const r = [0, 1].map((j) => P[j].map((c, k) => c - (j ? v : u) * P[2][k]));
  const [a, b, c, d] = [r[0][1], r[0][2], r[1][1], r[1][2]];
  const e = -(r[0][0] * Xl + r[0][3]), f = -(r[1][0] * Xl + r[1][3]), det = a * d - b * c;
  const lab = [Xl, (e * d - b * f) / det, (a * f - e * c) / det];
  return [0, 1, 2].map((k) => (lab[k] - vf.origin_lab[k]) * vf.flip[k]);
}

// hand layout from the exported metadata: points tracked in both views (triangulated), side-only points
// (palm = wrist + digit roots; digits not tracked by the front camera), and each digit's chain root -> joint -> tip
export function handLayout(meta) {
  const tracked = meta.points3d.filter((p) => p.kind === "paw").map((p) => p.name);
  const links = meta.links2d.side, palm = meta.palm2d.side;
  const sideOnly = [...new Set(links.flat())].filter((k) => !tracked.includes(k));
  const digits = palm.slice(1).map((root) => {
    const chain = [root];
    for (;;) {
      const last = chain[chain.length - 1];
      const nxt = links.find(([a, b]) => (a === last && !chain.includes(b) && b !== palm[0]) || (b === last && !chain.includes(a) && a !== palm[0]));
      if (!nxt) return chain;
      chain.push(nxt[0] === last ? nxt[1] : nxt[0]);
    }
  });
  return { tracked, sideOnly, palm, digits };
}

// the hand at one frame. tracked(name) -> [X, Y, Z] or null (triangulated, valid); side2d(name) -> [u, v] or null.
// Side-only points sit on their side-camera ray at the mean X of the valid tracked points; with no valid tracked
// point there is no X, so they are left out. Returns { name: [X, Y, Z] | null }.
export function handPoints(meta, layout, tracked, side2d) {
  const out = {}, xs = [];
  for (const k of layout.tracked) { out[k] = tracked(k); if (out[k]) xs.push(out[k][0]); }
  const Xv = xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;
  for (const k of layout.sideOnly) {
    const uv = Xv === null ? null : side2d(k);
    out[k] = uv ? backProjectAtX(meta, uv[0], uv[1], Xv) : null;
  }
  return out;
}

// ---------------------------------------------------------------- 2D panel window (fixed per trial, 4:3)
export function fitWindow(trial, view, meta, pad = 40) {
  const W = meta.image.width, H = meta.image.height, th = meta.reconstruction.lik_thresh;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const tr of Object.values(trial.tracks[view])) {
    for (let i = 0; i < tr.x.length; i++) {
      if (!trackValid(tr, i, th)) continue;
      x0 = Math.min(x0, tr.x[i]); x1 = Math.max(x1, tr.x[i]);
      y0 = Math.min(y0, tr.y[i]); y1 = Math.max(y1, tr.y[i]);
    }
  }
  if (!isFinite(x0)) return { x: 0, y: 0, w: W, h: H };
  let w = x1 - x0 + 2 * pad, h = y1 - y0 + 2 * pad;
  if (w / h > W / H) h = (w * H) / W; else w = (h * W) / H;
  w = Math.min(w, W); h = Math.min(h, H);
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  return { x: clamp(cx - w / 2, 0, W - w), y: clamp(cy - h / 2, 0, H - h), w, h };
}

// ---------------------------------------------------------------- trial list search
export function trialLabel(e) {
  const bits = [];                                    // pos_group and split are optional
  if (e.pos_group !== undefined && e.pos_group !== null) bits.push(`pos group ${e.pos_group}`);
  if (e.split) bits.push(e.split);
  bits.push(e.has_3d ? "3D" : "no 3D");
  if (e.has_rollouts) bits.push("generated samples");
  return { title: `Trial ${e.trial_id}`, sub: bits.join(" · ") };
}

export function filterTrials(trials, query) {
  let q = query.trim().toLowerCase();
  if (!q) return trials;
  // field phrases first: "pos group 3" / "group 3" filter on the position group, "trial 12" on the trial ID
  let group = null, id = null;
  q = q.replace(/(?:pos\s*)?group\s*(\d+)/g, (_, n) => { group = Number(n); return " "; });
  q = q.replace(/trial\s*(\d+)/g, (_, n) => { id = Number(n); return " "; });
  const words = q.replace(/\btrial\b/g, " ").split(/\s+/).filter(Boolean);
  const hits = trials.filter((e) => {
    if (group !== null && e.pos_group !== group) return false;
    if (id !== null && e.trial_id !== id) return false;
    const { title, sub } = trialLabel(e);
    const hay = ` ${title} ${e.key} ${e.session || ""} ${sub} `.toLowerCase();
    return words.every((w) => (/^\d+$/.test(w) ? String(e.trial_id) === w || hay.includes(` ${w} `) : hay.includes(w)));
  });
  // a bare typed number puts that trial first (before trials that only match it as a pos group)
  const exact = (e) => words.some((w) => String(e.trial_id) === w);
  return [...hits.filter(exact), ...hits.filter((e) => !exact(e))];
}

// ---------------------------------------------------------------- one sample, or the mean of the samples
// sample k of a generated file, in the same one-sample form as meanSamples, so that it is drawn the same way.
// Its values are the stored ones (2D, 3D, codes, reprojection errors), not recomputed.
export function pickSample(d, k) {
  const one = (o) => Object.fromEntries(Object.entries(o).map(([f, a]) => [f, Array.isArray(a) && a.length === d.n_samples ? [a[k]] : a]));
  const tracks2d = Object.fromEntries(Object.entries(d.tracks2d).map(([view, kps]) =>
    [view, Object.fromEntries(Object.entries(kps).map(([kp, q]) => [kp, one(q)]))]));
  const points3d = Object.fromEntries(Object.entries(d.points3d).map(([name, pt]) => [name, one(pt)]));
  return { ...d, n_samples: 1, sample_of: d.n_samples, sample: k, tracks2d, points3d };
}

// The mean of a generated file's samples, as a one-sample file of the same layout (sample index 0).
// 2D: per step, the mean pixel over the samples that have it (a step no sample has stays empty).
// 3D: per step, the mean over the samples that have a 3D point there (n3d = how many); err_front / err_side = distance
// from its projection to the mean 2D point in that camera; code 5 where no sample has a 3D point, 4 where the mean 3D
// lands more than maxReproj px from the mean 2D (still drawn), else 0.
export function meanSamples(d, meta, maxReproj) {
  const N = d.n_samples, T = d.n_steps;
  const tracks2d = {};
  for (const [view, kps] of Object.entries(d.tracks2d)) {
    tracks2d[view] = {};
    for (const [kp, q] of Object.entries(kps)) {
      const x = new Array(T).fill(null), y = new Array(T).fill(null);
      for (let t = 0; t < T; t++) {
        let sx = 0, sy = 0, n = 0;
        for (let k = 0; k < N; k++) if (q.x[k][t] !== null && q.y[k][t] !== null) { sx += q.x[k][t]; sy += q.y[k][t]; n++; }
        if (n) { x[t] = sx / n; y[t] = sy / n; }
      }
      tracks2d[view][kp] = { x: [x], y: [y] };
    }
  }
  const points3d = {};
  for (const [name, pt] of Object.entries(d.points3d)) {
    const P = meta.points3d.find((p) => p.name === name);
    const o = { X: [], Y: [], Z: [], code: [], err_front: [], err_side: [], n3d: [] };
    for (let t = 0; t < T; t++) {
      let sx = 0, sy = 0, sz = 0, n = 0, partner = false;
      for (let k = 0; k < N; k++) {
        if (pt.code[k][t] === 5 || pt.X[k][t] === null) continue;
        partner = true; sx += pt.X[k][t]; sy += pt.Y[k][t]; sz += pt.Z[k][t]; n++;   // every sample, views agree or not
      }
      const v = n ? [sx / n, sy / n, sz / n] : null;
      let ef = null, es = null, c = partner ? 0 : 5;
      if (v) {
        const f2 = tracks2d.front[P.front], s2 = tracks2d.side[P.side];
        const err = (view, q) => { const [u, w] = reprojectViewer(meta, view, v); return Math.hypot(u - q.x[0][t], w - q.y[0][t]); };
        ef = err("front", f2); es = err("side", s2);
        if (Math.max(ef, es) > maxReproj) c = 4;                                       // flagged, still drawn
      }
      o.X.push(v ? v[0] : null); o.Y.push(v ? v[1] : null); o.Z.push(v ? v[2] : null);
      o.code.push(c); o.err_front.push(ef); o.err_side.push(es); o.n3d.push(n);
    }
    points3d[name] = Object.fromEntries(Object.entries(o).map(([k, a]) => [k, [a]]));
  }
  return { ...d, n_samples: 1, mean_of: N, tracks2d, points3d };
}

