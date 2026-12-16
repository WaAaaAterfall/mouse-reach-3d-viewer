// Mouse reach in 3D: page wiring. One clock (core.Clock) drives the 3D view, both camera panels and the timeline.
// The data folder (docs/DATA_FORMAT.md) is data/ next to this page, or the one named by ?data=<folder or URL>.
import { Clock, DATA_FORMAT, GENERATED_FORMAT, createTrialLoader, dataRoot, filterTrials, fitWindow, formatProblem, gapReason, handLayout,
         lastIndexAtOrBefore, meanSamples, pickSample, point3, pointDisagrees, pointValid, reprojectViewer, trackValid, trialLabel,
         validRuns } from "./core.js";
import { DEFAULT_PITCH, DEFAULT_YAW, FOV, MARK_EVERY, axisDirections, buildScene, defaultView, fitView, projectScene, rotate,
         samplePoint, zoom } from "./scene3d.js";

const $ = (id) => document.getElementById(id);
const DATA = dataRoot(location.search);
const dataURL = (rel) => DATA + rel;
const COLORS = {
  ink: "#1d1d1b", muted: "#6b6b64", observed: "#5f6670", observedFaint: "#c4c7cc", observedPath: "#8a8f96", shadow: "#c2c4c8",
  baseline: "#0d9488", changed: "#ef6b5b", reproj: "#2563eb",
  head: "#e4e4e8", headTop: "#f1f1f4", headLine: "#cfcfd5", headInner: "#ddd2d4", headEye: "#9a9aa2",   // schematic mouse
  tube: "#a7abb1", tubeEdge: "#7c8087", water: "#1d4ed8",                                              // spout
};
const S = {
  meta: null, entry: null, trial: null, key: null, clock: new Clock([0]), view: null,
  frames: { front: [], side: [] }, videoNote: { front: "", side: "" }, win: { front: null, side: null },
  gen: null,                     // generated/index.json (model samples in 2D and 3D), if the data folder has one
  genProblem: null,              // why generated/index.json was not used (wrong format version), if it was not
  // change = id in gen.changes (Change menu), option = id of one of its options (second menu, e.g. a latent)
  cmp: { info: null, option: null, change: null, base: null, changed: null, baseMean: null, changedMean: null,
         mode: "pair", k: 0, basePick: null, changedPick: null },   // mode: "pair" = sample pair k, "mean" = mean of all samples
  hands: { observed: true, baseline: true, changed: true },       // Hands checkboxes: which hands move in 3D
  track: null,                   // Path keypoint menu: the hand point whose paths are drawn (default meta.paw_reference)
  follow: false,                 // camera follows the hand (Follow hand button)
  opts: { observed: true, baseline: true, changed: true, cloud: true, head: true, reproj: true, palm: true, trail: 24, full: false }, dirty: true, last: 0,
};

async function fetchJSON(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  return r.json();
}

// ---------------------------------------------------------------- trial selection (last selection wins)
const loader = createTrialLoader(async (key) => {
  const entry = S.meta.trials.find((e) => e.key === key);
  if (!entry) throw new Error(`unknown trial ${key}`);
  return { entry, trial: await fetchJSON(dataURL(entry.file)) };
});

function select(key) {
  const entry = S.meta.trials.find((e) => e.key === key);
  $("trial-input").value = entry ? trialLabel(entry).title : key;
  status(`Loading trial ${entry ? entry.trial_id : key}…`);
  loader.select(key, applyTrial, (err) => status(`Could not load trial ${key}: ${err.message}`));
}

function applyTrial({ entry, trial }, key) {
  S.entry = entry; S.trial = trial; S.key = key;
  S.clock.setTimes(trial.time);                        // paused; speed is kept
  S.clock.seek(trial.first_valid_frame);
  S.win = { front: fitWindow(trial, "front", S.meta), side: fitWindow(trial, "side", S.meta) };
  // frame the new trial's reach, keeping the previous camera angle (and the zoom, when following the hand)
  if (!S.view) S.view = homeView();
  else if (!S.follow && entry.bounds3d) S.view = fitView(entry.bounds3d, aspect3d(), S.view);
  S.frames = { front: [], side: [] };
  $("trial-input").value = trialLabel(entry).title;
  history.replaceState(null, "", `#${key}`);
  const m = $("msg3d");
  m.hidden = entry.has_3d;
  m.textContent = entry.has_3d ? "" : `No 3D for this trial: ${entry.reason_3d}. The 2D tracks stay playable.`;
  updateCompare();
  note3d();
  setTimelineAria();
  status(`Trial ${entry.trial_id} · ${trialLabel(entry).sub} · ${trial.n_frames} frames (lift − ${trial.lift_index} to touch + ${trial.n_frames - 1 - trial.touch_index})`);
  if (trial.video) loadVideo(trial, loader.token);
  else S.videoNote = { front: trial.video_reason, side: trial.video_reason };
  S.dirty = true;
}

async function loadVideo(trial, token) {
  for (const view of ["front", "side"]) {
    S.videoNote[view] = "loading video…";
    const v = trial.video[view];
    try {
      const r = await fetch(dataURL(v.file));
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const buf = new Uint8Array(await r.arrayBuffer());
      if (!loader.isLatest(token)) return;
      const frames = new Array(v.offsets.length - 1);
      const order = [...frames.keys()].sort((a, b) => Math.abs(a - S.clock.frame) - Math.abs(b - S.clock.frame));
      for (let k = 0; k < order.length; k += 24) {
        await Promise.all(order.slice(k, k + 24).map(async (i) => {
          const blob = new Blob([buf.subarray(v.offsets[i], v.offsets[i + 1])], { type: "image/jpeg" });
          frames[i] = await createImageBitmap(blob);
        }));
        if (!loader.isLatest(token)) return;
        S.frames[view] = frames; S.dirty = true;
      }
      S.videoNote[view] = "";
    } catch (err) {
      if (loader.isLatest(token)) S.videoNote[view] = `video unavailable (${err.message}); keypoint canvas`;
    }
    S.dirty = true;
  }
}

// ---------------------------------------------------------------- searchable trial picker
let hi = 0, shown = [];
function renderList() {
  const ul = $("trial-list");
  shown = filterTrials(S.meta.trials, $("trial-input").value === (S.entry && trialLabel(S.entry).title) ? "" : $("trial-input").value);
  hi = Math.min(hi, Math.max(0, shown.length - 1));
  ul.innerHTML = "";
  shown.forEach((e, k) => {
    const li = document.createElement("li");
    const { title, sub } = trialLabel(e);
    li.id = `opt-${e.key}`; li.setAttribute("role", "option"); li.setAttribute("aria-selected", String(k === hi));
    if (e.key === S.key) li.classList.add("current");
    const a = document.createElement("span"); a.textContent = title;
    const b = document.createElement("span"); b.className = "sub"; b.textContent = sub;
    li.append(a, b);
    li.addEventListener("mousedown", (ev) => { ev.preventDefault(); choose(e.key); });
    ul.append(li);
  });
  if (!shown.length) { const li = document.createElement("li"); li.textContent = "No matching trial"; ul.append(li); }
}
function openList(open) {
  $("trial-list").hidden = !open; $("trial-input").setAttribute("aria-expanded", String(open));
  if (open) renderList();
}
function choose(key) { openList(false); $("trial-input").blur(); select(key); }
function bindPicker() {
  const inp = $("trial-input");
  inp.addEventListener("focus", () => { inp.select(); hi = 0; openList(true); });
  inp.addEventListener("input", () => { hi = 0; openList(true); });
  inp.addEventListener("blur", () => { openList(false); if (S.entry) inp.value = trialLabel(S.entry).title; });
  inp.addEventListener("keydown", (ev) => {
    if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
      hi = Math.max(0, Math.min(shown.length - 1, hi + (ev.key === "ArrowDown" ? 1 : -1)));
      renderList(); $(`opt-${shown[hi]?.key}`)?.scrollIntoView({ block: "nearest" }); ev.preventDefault();
    } else if (ev.key === "Enter" && shown[hi]) { choose(shown[hi].key); ev.preventDefault(); }
    else if (ev.key === "Escape") { inp.blur(); }
    ev.stopPropagation();
  });
}

// ---------------------------------------------------------------- comparison panel (filled from generated/index.json)
// Every name and sentence about the samples comes from generated/index.json: the model, the baseline and each change
// (Change menu) with its options (second menu). The viewer only knows "teal = baseline, coral = changed".
const genFiles = new Map();                  // path -> Promise<json>, kept for the session
// each generated file with the mean of its samples (computed once per file)
const genFile = (path) => {
  if (!genFiles.has(path)) {
    genFiles.set(path, fetchJSON(dataURL(path)).then((d) => ({ all: d, mean: meanSamples(d, S.meta, S.gen.reconstruction.max_reproj_px) }))
      .catch((e) => { genFiles.delete(path); throw e; }));
  }
  return genFiles.get(path);
};
// the baseline file and the file of the chosen change and option
const pairLoader = createTrialLoader(async (k) => {
  const [key, c, o] = k.split("|"), g = S.gen.trials[key];
  const [base, changed] = await Promise.all([genFile(g.baseline.file), genFile(g.changes[c][o].file)]);
  return { base, changed };
});
const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);
const changeDef = () => (S.gen && S.gen.changes.find((c) => c.id === S.cmp.change)) || null;
// the chosen option's labels: name (the coral set), short (what was changed), with ("the same sample with ..."), describe
const optionDef = () => {
  const c = changeDef() || (S.gen && S.gen.changes[0]);
  return (c && (c.options.find((o) => o.id === S.cmp.option) || c.options[0])) || { name: "changed", short: "changed", with: "the change", describe: "" };
};
const baseName = () => (S.gen && S.gen.baseline && S.gen.baseline.name) || "baseline";
const coralName = () => optionDef().name;
const changeText = () => optionDef().short;
// options of the chosen change that this trial has files for
function fillOptions(g) {
  const c = changeDef(), have = (g.changes && g.changes[S.cmp.change]) || {};
  const items = c ? c.options.filter((o) => have[o.id]).map((o) => [o.id, o.menu]) : [];
  S.cmp.option = fillSelect("option", items.length ? items : [["", "—"]], S.cmp.option);
}
function fillSelect(id, items, keep) {
  const el = $(id);
  el.innerHTML = "";
  for (const [v, label] of items) { const o = document.createElement("option"); o.value = String(v); o.textContent = label; el.append(o); }
  const vals = items.map(([v]) => String(v));
  el.value = vals.includes(String(keep)) ? String(keep) : vals[0];
  return el.value;
}
// the hands drawn in 3D (Hands checkboxes), in this order: observed when the observed track is shown, then each sample
// set (sample k or the mean) when it is shown and loaded
function shownHands() {
  const out = [];
  if (S.hands.observed && S.opts.observed) out.push("observed");
  for (const set of genSets()) if (S.hands[set.name]) out.push(set.name);
  return out;
}
function updateCompare() {
  const g = S.gen && S.gen.trials[S.key];
  S.cmp.info = g || null; S.cmp.base = S.cmp.changed = S.cmp.baseMean = S.cmp.changedMean = S.cmp.basePick = S.cmp.changedPick = null;
  for (const id of ["option", "change", "show-mode", "show-baseline", "show-changed", "show-cloud", "hand-baseline", "hand-changed"]) $(id).disabled = !g;
  $("pair").disabled = !g || S.cmp.mode !== "pair";
  if (!g) {
    for (const id of ["option", "change", "show-mode", "pair"]) fillSelect(id, [["", "—"]], "");
    const have = S.gen ? Object.values(S.gen.trials).map((t) => t.trial_id).sort((x, y) => x - y).join(", ") : "";
    $("compare-note").textContent = have
      ? `No generated samples for this trial. Model samples exist for trials ${have}; pick one of those to compare ${baseName()} (teal) and changed (coral) samples.`
      : S.genProblem || "No generated samples in this data folder (generated/index.json).";
    return;
  }
  S.cmp.change = fillSelect("change", S.gen.changes.filter((c) => g.changes && g.changes[c.id]).map((c) => [c.id, c.menu]), S.cmp.change);
  fillOptions(g);
  const n = S.gen.n_samples;
  S.cmp.mode = fillSelect("show-mode", [["pair", "One sample pair"], ["mean", `Mean of ${n} samples`]], S.cmp.mode);
  S.cmp.k = Number(fillSelect("pair", Array.from({ length: n }, (_, k) => [k, `${k + 1} of ${n}`]), S.cmp.k));
  loadPair();
}
// sample k of the baseline and of the changed file (the same draw, with only the change applied)
function pickPair() {
  S.cmp.basePick = S.cmp.base ? pickSample(S.cmp.base, S.cmp.k) : null;
  S.cmp.changedPick = S.cmp.changed ? pickSample(S.cmp.changed, S.cmp.k) : null;
}
const isPair = () => S.cmp.mode === "pair";
// labels that name what the thick lines show: "mean" or "sample k"
function modeLabels() {
  const n = S.gen ? S.gen.n_samples : 0, what = isPair() ? `sample ${S.cmp.k + 1}` : "mean";
  $("hand-baseline-text").textContent = `${cap(baseName())} ${what}`;
  $("hand-changed-text").textContent = `${cap(coralName())} ${what}`;
  $("show-baseline-text").textContent = `${cap(baseName())} ${what}`;
  $("show-changed-text").textContent = `${cap(coralName())} ${what}`;
  $("show-cloud-text").textContent = n ? `All ${n} samples` : "All samples";
  $("change-label").textContent = (S.gen && S.gen.menus && S.gen.menus.change) || "Change";
  $("option-label").textContent = (S.gen && S.gen.menus && S.gen.menus.option) || "Latent";
  $("keypoint-note").textContent = `Keypoints: ${S.meta.keypoint_label || "the observed keypoints"} (lift → touch). ` +
    (!S.gen ? "" : (isPair() ? `Teal / coral: sample pair ${S.cmp.k + 1} of the ${n} ${genModel()} samples`
      : `Teal / coral: mean of the ${n} ${genModel()} samples`) +
    (sideLag() ? ` (side view: generated step t − ${sideLag()}).` : " (side view: same step)."));
}
function loadPair() {
  const g = S.cmp.info;
  if (!g) return;
  $("compare-note").textContent = "Loading generated samples…";
  modeLabels();
  pairLoader.select(`${S.key}|${S.cmp.change}|${S.cmp.option}`, ({ base, changed }) => {
    S.cmp.base = base.all; S.cmp.changed = changed.all; S.cmp.baseMean = base.mean; S.cmp.changedMean = changed.mean;
    pickPair(); compareNote(); S.dirty = true;
  }, (err) => { $("compare-note").textContent = `Could not load generated samples: ${err.message}`; });
}
// the path keypoint (a hand point seen by both cameras) and its keypoint name in one camera
const track = () => S.track || S.meta.paw_reference;
const trackKp = (view) => S.meta.points3d.find((p) => p.name === track())[view];
// side lag of the data: front frame i is shown with side row i - side_lag (0 = synchronous)
const sideLag = () => (S.meta && S.meta.side_lag) || 0;
const genModel = () => (S.gen && S.gen.model) || "model";
const pairingText = () => (sideLag() ? `Front step t is paired with side step t − ${sideLag()}.` : "Front step t is paired with side step t.");
function compareNote() {
  const g = S.cmp.info, n = S.gen.n_samples, o = optionDef(), base = S.gen.baseline || {};
  const pc = (x) => (typeof x === "number" ? `${(100 * x).toFixed(1)}%` : "—");
  const cf = g.changes[S.cmp.change][S.cmp.option];
  $("compare-note").textContent =
    `Model intervention, not data. ${n} ${baseName()} samples (teal) of this trial from the ${genModel()} model` +
    (base.describe ? `: ${base.describe}` : "") +
    `, generated from the first ${S.gen.initial_observed_steps} observed frames to touch. ` +
    (o.describe ? `In the ${n} coral samples, ${o.describe} ` : "") +
    (isPair() ? `Thick lines and the animated hands: sample pair ${S.cmp.k + 1} (teal = ${baseName()} sample ${S.cmp.k + 1}, ` +
      `coral = the same sample with ${o.with}). `
      : `Thick lines and the animated hands: the mean of the ${n} samples at each step (2D: mean pixel; 3D: mean of the ` +
      `samples' 3D points). `) +
    `Thin lines: each sample. ${pairingText()} Front and side views agree ` +
    `within ${S.gen.reconstruction.max_reproj_px} px at ${baseName()} ${pc(g.baseline.fraction_valid_3d)}, ${coralName()} ` +
    `${pc(cf.fraction_valid_3d)} of sample steps; where they don't, the best-fitting 3D point is drawn anyway.`;
}
// the note under the 3D view: which hand points are tracked in both cameras, the time between path dots, sample counts
function note3d() {
  const L = handLayout(S.meta), tt = S.trial.time, n = S.gen ? S.gen.n_samples : 0;
  const ms = tt.length > 1 ? ((tt[tt.length - 1] - tt[0]) / (tt.length - 1)) * MARK_EVERY * 1000 : 0;
  $("note3d").textContent =
    `Hand: filled dots are seen by both cameras (${L.tracked.join(", ")}), so they are true 3D points; the ringed one is the ` +
    `trajectory point, whose paths are drawn (Path keypoint, top bar; default ${S.meta.paw_reference}).` +
    (L.sideOnly.length ? ` Hollow dots (${L.sideOnly.join(", ")}) are seen by the side camera only: height and front-back come ` +
      "from the side video, left-right is the mean of the filled dots." : "") +
    ` Palm and finger thickness are drawn to scale, not tracked. Dots on the paths every ${MARK_EVERY} frames (${ms.toFixed(1)} ms).` +
    (n ? ` Thick teal / coral: one sample pair (${baseName()} sample k and the same sample with the chosen change) or the mean of ` +
      `the ${n} samples, chosen in Show; thin: each sample. Hands in 3D: observed (grey), ${baseName()} (teal) and changed ` +
      "(coral), each switched on or off in the top bar; the readout below has one line per hand." : "") +
    " Mouse and spout tube are schematic shapes of roughly mouse size, placed from the trial's median mouth and spout. Grid squares 5 mm.";
}

// ---------------------------------------------------------------- drawing helpers
function fit(cv) {
  const dpr = window.devicePixelRatio || 1, w = cv.clientWidth, h = cv.clientHeight;
  if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
  const ctx = cv.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { ctx, w, h };
}
function stroke(ctx, color, width, dash) { ctx.strokeStyle = color; ctx.lineWidth = width; ctx.setLineDash(dash || []); }
function dot(ctx, x, y, r, fill, ring, ringW = 1.5) {
  ctx.beginPath(); ctx.arc(x, y, r, 0, 2 * Math.PI);
  if (fill) { ctx.fillStyle = fill; ctx.fill(); }
  if (ring) { stroke(ctx, ring, ringW); ctx.stroke(); }
}
function cross(ctx, x, y, r, color) {
  for (const [c, w] of [["#ffffff", 4], [color, 2]]) {
    stroke(ctx, c, w); ctx.beginPath();
    ctx.moveTo(x - r, y - r); ctx.lineTo(x + r, y + r); ctx.moveTo(x - r, y + r); ctx.lineTo(x + r, y - r); ctx.stroke();
  }
}
// screen box of a text label, for skipping or moving labels that would overlap
function textBox(ctx, s, x, y, size, align = "left") {
  ctx.font = `${size}px system-ui, sans-serif`;
  const w = ctx.measureText(s).width, x0 = align === "right" ? x - w : align === "center" ? x - w / 2 : x;
  return { x0: x0 - 2, x1: x0 + w + 2, y0: y - size / 2 - 1, y1: y + size / 2 + 1 };
}
const overlaps = (a, boxes) => boxes.some((b) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1);
function text(ctx, s, x, y, color, size = 12, align = "left", halo) {
  ctx.font = `${size}px system-ui, sans-serif`; ctx.textAlign = align; ctx.textBaseline = "middle";
  if (halo) { ctx.lineWidth = 3; ctx.strokeStyle = halo; ctx.setLineDash([]); ctx.strokeText(s, x, y); }
  ctx.fillStyle = color; ctx.fillText(s, x, y);
}

// ---------------------------------------------------------------- 3D view
const aspect3d = () => { const cv = $("view3d"); return cv.clientWidth && cv.clientHeight ? cv.clientWidth / cv.clientHeight : 1.6; };
// default camera: the default angle, framing this trial's observed paw path (the session's whole range without a trial)
function homeView() {
  return S.entry && S.entry.bounds3d ? fitView(S.entry.bounds3d, aspect3d(), { yaw: DEFAULT_YAW, pitch: DEFAULT_PITCH })
    : defaultView(S.meta.bounds3d.paw, aspect3d());
}
// zoom to this trial's observed paw (the grid stays the session's), keeping the current viewing angle
function fitTrial() { if (S.entry && S.entry.bounds3d && S.view) S.view = fitView(S.entry.bounds3d, aspect3d(), S.view); }
// follow the hands: the camera looks at the mean of the shown hands' trajectory points (each a mean over 7 frames, so it
// does not jitter) from about 40 px per mm; rotating and zooming still work
const FOLLOW_PX_PER_MM = 40;
function setFollow(on) {
  S.follow = on;
  $("follow-hand").setAttribute("aria-pressed", String(on));
  if (on && S.view) {
    const F = $("view3d").clientHeight / 2 / Math.tan(FOV / 2);
    S.view = { ...S.view, dist: F / FOLLOW_PX_PER_MM };
  }
  S.dirty = true;
}
const meanOf = (qs) => (qs.length ? [0, 1, 2].map((k) => qs.reduce((t, q) => t + q[k], 0) / qs.length) : null);
function handTarget() {
  const ref = track(), i = S.clock.frame, sets = genSets(), centres = [];
  for (const h of shownHands()) {
    const set = sets.find((x) => x.name === h), got = [];
    for (let f = i - 3; f <= i + 3; f++) {
      const q = set ? samplePoint(set.data.points3d[ref], 0, f - S.cmp.info.window[0])
        : pointValid(S.trial.points3d[ref], f) ? point3(S.trial.points3d[ref], f) : null;
      if (q) got.push(q);
    }
    if (got.length) centres.push(meanOf(got));
  }
  return meanOf(centres);
}
function draw3D() {
  const { ctx, w, h } = fit($("view3d"));
  ctx.clearRect(0, 0, w, h);
  if (!S.trial) return;
  if (S.follow) { const c = handTarget(); if (c) S.view = { ...S.view, target: c }; }   // a gap keeps the last target
  const prims = buildScene(S.meta, S.trial, { frame: S.clock.frame, trail: S.opts.trail, observed: S.opts.observed,
                                              head: S.opts.head, colors: COLORS, bounds: S.meta.bounds3d.paw,
                                              animate: shownHands(), gen: genScene(), track: track() });
  const projected = projectScene(S.view, prims, w, h);
  // callout labels (Mouth, Water spout): up-right of their point on a leader line, or the first free spot around it
  const boxes = [];
  for (const p of projected.filter((q) => q.kind === "label")) {
    if (p.leader) {                                    // first try the side away from the other landmark
      const f = p.away && p.away.x > p.s.x ? -1 : 1;
      const spots = [[f, -1], [f, -1.9], [-f, -1], [f, 1], [-f, 1], [-f, -1.9]].map(([sx, sy]) => [p.s.x + sx * p.dx, p.s.y + sy * Math.abs(p.dy), sx > 0 ? "left" : "right"]);
      const pick = spots.find(([x, y, al]) => !overlaps(textBox(ctx, p.text, x + (al === "left" ? 3 : -3), y, p.size, al), boxes)) || spots[0];
      [p.lx, p.ly, p.align] = pick;
      p.px = p.lx + (p.align === "left" ? 3 : -3); p.py = p.ly;
    } else [p.px, p.py] = [p.s.x + (p.dx || 0), p.s.y + (p.dy || 0)];
    boxes.push(textBox(ctx, p.text, p.px, p.py, p.size, p.align));
  }
  for (const p of projected) {
    if (p.kind === "line") { stroke(ctx, p.color, p.width, p.dash); ctx.beginPath(); ctx.moveTo(p.a.x, p.a.y); ctx.lineTo(p.b.x, p.b.y); ctx.stroke(); }
    else if (p.kind === "path") {
      stroke(ctx, p.color, p.width, p.dash); ctx.lineJoin = "round"; ctx.beginPath();
      p.s.forEach((q, k) => (k ? ctx.lineTo(q.x, q.y) : ctx.moveTo(q.x, q.y))); ctx.stroke();
    } else if (p.kind === "silhouette") drawSilhouette(ctx, p);
    else if (p.kind === "blob") { polygon(ctx, hull(p.s)); ctx.fillStyle = p.fill; ctx.fill(); }
    else if (p.kind === "palm") {                     // see-through palm: the hull grown by r on every side, filled once
      polygon(ctx, inflate(hull(p.s), p.px / 2)); ctx.fillStyle = tint(p.color, 0.28); ctx.fill();
      stroke(ctx, tint(p.color, 0.6), 1.2); ctx.stroke();
    } else if (p.kind === "limb") {                   // see-through digit, as thick as the digit
      ctx.lineCap = "round"; ctx.lineJoin = "round"; stroke(ctx, tint(p.color, 0.3), p.px); ctx.beginPath();
      p.s.forEach((q, k) => (k ? ctx.lineTo(q.x, q.y) : ctx.moveTo(q.x, q.y))); ctx.stroke(); ctx.lineCap = "butt";
    }
    else if (p.kind === "tube") drawTube(ctx, p);
    else if (p.kind === "dot") {
      if (p.sphere) {
        dot(ctx, p.s.x, p.s.y, p.r, p.color, "#ffffff", 1.5);
        dot(ctx, p.s.x - p.r * 0.35, p.s.y - p.r * 0.35, p.r * 0.32, "rgba(255,255,255,.75)");
      } else if (p.hollowCircle) dot(ctx, p.s.x, p.s.y, p.r, "#ffffff", p.color, 2);
      else if (p.ringOnly) dot(ctx, p.s.x, p.s.y, p.r, null, p.color, 1.6);
      else if (p.ring) dot(ctx, p.s.x, p.s.y, p.r, p.color, p.ring);
      else dot(ctx, p.s.x, p.s.y, p.r, p.color);
    } else if (p.kind === "label") {
      if (p.leader) {                                  // leader from just outside the point to the label's near edge
        const dx = p.lx - p.s.x, dy = p.ly - p.s.y, l = Math.hypot(dx, dy) || 1;
        stroke(ctx, p.color, 1.2); ctx.beginPath(); ctx.moveTo(p.s.x + (dx / l) * 7, p.s.y + (dy / l) * 7); ctx.lineTo(p.lx, p.ly); ctx.stroke();
      }
      text(ctx, p.text, p.px, p.py, p.color, p.size, p.align, "rgba(250,250,251,.9)");
    }
  }
  // hand key (bottom-left, above the axis triad)
  const kx = 18, ky = h - 160, kc = COLORS.observed;
  text(ctx, "Hand points", kx - 6, ky, COLORS.ink, 12, "left", "rgba(250,250,251,.9)");
  dot(ctx, kx, ky + 19, 5.5, kc, "#ffffff"); text(ctx, "seen by both cameras (3D)", kx + 12, ky + 19, COLORS.ink, 12, "left", "rgba(250,250,251,.9)");
  dot(ctx, kx, ky + 38, 4, "#ffffff", kc, 2); text(ctx, "side camera only", kx + 12, ky + 38, COLORS.ink, 12, "left", "rgba(250,250,251,.9)");
  dot(ctx, kx, ky + 57, 9.5, null, kc, 1.6); dot(ctx, kx, ky + 57, 5.5, kc, "#ffffff");
  text(ctx, `${track()} = trajectory point`, kx + 14, ky + 57, COLORS.ink, 12, "left", "rgba(250,250,251,.9)");
  // axis triad (bottom-left)
  const o = [40, h - 34], L = 26, names = ["X", "Y", "Z"], cols = ["#c2412d", "#2f8a3e", "#2a62c9"];
  axisDirections(S.view).map((d, k) => ({ d, k })).sort((a, b) => b.d[2] - a.d[2]).forEach(({ d, k }) => {
    const e = [o[0] + L * d[0], o[1] + L * d[1]];
    stroke(ctx, cols[k], 2); ctx.beginPath(); ctx.moveTo(...o); ctx.lineTo(...e); ctx.stroke();
    const l = Math.hypot(d[0], d[1]);
    if (l > 0.15) {                                    // arrow head
      const ux = d[0] / l, uy = d[1] / l;
      ctx.fillStyle = cols[k]; ctx.beginPath(); ctx.moveTo(e[0] + ux * 5, e[1] + uy * 5);
      ctx.lineTo(e[0] - uy * 3.5, e[1] + ux * 3.5); ctx.lineTo(e[0] + uy * 3.5, e[1] - ux * 3.5); ctx.closePath(); ctx.fill();
    }
    text(ctx, names[k], o[0] + (L + 13) * d[0], o[1] + (L + 13) * d[1], cols[k], 13, "center", "rgba(250,250,251,.9)");
  });
}

// "#rrggbb" -> rgba with alpha a
const tint = (hex, a) => `rgba(${[1, 3, 5].map((k) => parseInt(hex.slice(k, k + 2), 16)).join(",")},${a})`;
// 2D convex hull (monotone chain) of screen points
function hull(pts) {
  const p = pts.map((q) => [q.x, q.y]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (p.length < 3) return p;
  const cr = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower = [], upper = [];
  for (const q of p) { while (lower.length > 1 && cr(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) lower.pop(); lower.push(q); }
  for (const q of p.reverse()) { while (upper.length > 1 && cr(upper[upper.length - 2], upper[upper.length - 1], q) <= 0) upper.pop(); upper.push(q); }
  return lower.slice(0, -1).concat(upper.slice(0, -1));
}
// convex polygon grown by d px (rounded corners), counter-clockwise or clockwise
function inflate(poly, d) {
  if (poly.length < 3 || !(d > 0)) return poly;
  const n = poly.length, area = poly.reduce((t, q, k) => t + q[0] * poly[(k + 1) % n][1] - poly[(k + 1) % n][0] * q[1], 0);
  const sgn = area > 0 ? 1 : -1, out = [];
  const nrm = (a, b) => { const dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy) || 1; return Math.atan2(-sgn * dx / l, sgn * dy / l); };
  for (let k = 0; k < n; k++) {
    const prev = poly[(k - 1 + n) % n], q = poly[k], next = poly[(k + 1) % n];
    let a0 = nrm(prev, q), a1 = nrm(q, next);
    while (sgn * (a1 - a0) < 0) a1 += sgn * 2 * Math.PI;
    for (let j = 0; j <= 6; j++) { const a = a0 + ((a1 - a0) * j) / 6; out.push([q[0] + d * Math.cos(a), q[1] + d * Math.sin(a)]); }
  }
  return out;
}
function polygon(ctx, poly) {
  ctx.beginPath(); poly.forEach((q, k) => (k ? ctx.lineTo(q[0], q[1]) : ctx.moveTo(q[0], q[1]))); ctx.closePath();
}
// schematic mouse: every part's outline first, then every part filled, so only the outline of the union shows
function drawSilhouette(ctx, p) {
  const hulls = p.s.map(hull);
  const ys = hulls.flat().map((q) => q[1]), y0 = Math.min(...ys), y1 = Math.max(...ys);
  const g = ctx.createLinearGradient(0, y0, 0, y1);
  g.addColorStop(0, COLORS.headTop); g.addColorStop(1, p.fill);
  for (const hp of hulls) { polygon(ctx, hp); stroke(ctx, p.outline, 3); ctx.lineJoin = "round"; ctx.stroke(); }
  for (const hp of hulls) { polygon(ctx, hp); ctx.fillStyle = g; ctx.fill(); }
}
// spout tube: a thick rounded bar with a dark edge and a light highlight along it
function drawTube(ctx, p) {
  ctx.lineCap = "round";
  const l = Math.hypot(p.b.x - p.a.x, p.b.y - p.a.y) || 1, nx = (p.a.y - p.b.y) / l, ny = (p.b.x - p.a.x) / l;
  for (const [c, wd, off] of [[p.edge, p.px + 2, 0], [p.color, p.px, 0], ["rgba(255,255,255,.6)", Math.max(1, p.px * 0.22), p.px * 0.2]]) {
    stroke(ctx, c, wd); ctx.beginPath();                          // the highlight sits off the axis, to one side
    ctx.moveTo(p.a.x + nx * off, p.a.y + ny * off); ctx.lineTo(p.b.x + nx * off, p.b.y + ny * off); ctx.stroke();
  }
  ctx.lineCap = "butt";
}

function genSets() {
  if (!S.cmp.info || !S.cmp.base) return [];
  const out = [];
  // data: sample pair k or the mean of the samples (both a one-sample file); all: every sample (thin lines, when shown)
  const [bd, hd] = isPair() ? [S.cmp.basePick, S.cmp.changedPick] : [S.cmp.baseMean, S.cmp.changedMean];
  if (S.opts.baseline) out.push({ name: "baseline", data: bd, all: S.cmp.base, color: COLORS.baseline, faint: "rgba(13,148,136,.14)" });
  if (S.opts.changed && S.cmp.changed) out.push({ name: "changed", data: hd, all: S.cmp.changed, color: COLORS.changed, faint: "rgba(239,107,91,.14)" });
  return out;
}
function genScene() {
  const sets = genSets();
  if (!sets.length) return null;
  const hands = shownHands();
  return { sets: sets.map((x) => ({ ...x, all: S.opts.cloud ? x.all : null, animate: hands.includes(x.name) })), window: S.cmp.info.window };
}
function memberLabel(name) {
  const what = isPair() ? `sample ${S.cmp.k + 1}` : `mean of ${S.gen.n_samples} samples`;
  return name === "baseline" ? `${baseName()} ${what}` : `${coralName()} ${what} (${changeText()})`;
}
// one line per shown hand; with no hand shown, the observed trajectory point (when its path is shown)
function readout3D() {
  const lines = shownHands().map((h) => (h === "observed" ? observedReadout() : sampleReadout(h)));
  if (lines.length) return lines.join("\n");
  return S.opts.observed ? observedReadout() : "No hand shown (Hands, top bar)";
}
function sampleReadout(a) {
  const set = genSets().find((x) => x.name === a), ref = track(), pt = set.data.points3d[ref];
  const k = 0, t = S.clock.frame - S.cmp.info.window[0];
  if (t < 0 || t >= pt.code[k].length) return `${memberLabel(a)}: outside the generated steps (lift → touch)`;
  const c = pt.code[k][t];
  if (c === 5) return `${memberLabel(a)}, step ${t}: no 3D (${(S.gen.reconstruction.code_meaning || {})["5"] || "no side partner"})`;
  const [x, y, z] = samplePoint(pt, k, t).map((v) => v.toFixed(2));
  return `${memberLabel(a)}, step ${t}: ${ref} X ${x}  Y ${y}  Z ${z} mm` +
    (isPair() ? " · projected back onto its 2D" : ` (3D mean of ${pt.n3d[k][t]} samples) · projected back onto the mean 2D`) +
    `: front ${pt.err_front[k][t].toFixed(2)} px, side ${pt.err_side[k][t].toFixed(2)} px` +
    (c === 4 ? ` · views disagree (> ${S.gen.reconstruction.max_reproj_px} px), drawn anyway` : "");
}
function observedReadout() {
  const i = S.clock.frame, ref = track(), pt = S.trial.points3d[ref];
  if (!S.entry.has_3d) return `Observed: no 3D (${S.entry.reason_3d})`;
  if (!pointValid(pt, i)) return `Observed ${ref}: gap at this frame (${gapReason(pt, i, S.meta)})`;
  const [x, y, z] = point3(pt, i).map((v) => v.toFixed(2));
  return `Observed ${ref} (trajectory point): X ${x}  Y ${y}  Z ${z} mm · projected back: front ${pt.err_front[i].toFixed(2)} px, side ${pt.err_side[i].toFixed(2)} px` +
    (pointDisagrees(pt, i) ? ` · views disagree (> ${S.meta.reconstruction.max_reproj_px} px), drawn anyway` : "");
}

// ---------------------------------------------------------------- camera panels (video when available, else keypoint canvas)
function draw2D(view) {
  const { ctx, w, h } = fit($(view));
  const i = S.clock.frame, W = S.meta.image.width, H = S.meta.image.height;
  ctx.clearRect(0, 0, w, h);
  if (!S.trial) return;
  const win = S.opts.full ? { x: 0, y: 0, w: W, h: H } : S.win[view];
  const s = w / win.w;
  const X = (u) => (u + 0.5 - win.x) * s, Y = (v) => (v + 0.5 - win.y) * s;   // DLC pixel centres
  const bmp = S.frames[view][i];
  const onVideo = !!bmp;
  if (bmp) ctx.drawImage(bmp, win.x, win.y, win.w, win.h, 0, 0, w, h);
  else {
    ctx.fillStyle = "#f3f3ef"; ctx.fillRect(0, 0, w, h);
    stroke(ctx, "#e2e2dc", 1);
    for (let u = Math.ceil(win.x / 50) * 50; u < win.x + win.w; u += 50) { ctx.beginPath(); ctx.moveTo(X(u), 0); ctx.lineTo(X(u), h); ctx.stroke(); }
    for (let v = Math.ceil(win.y / 50) * 50; v < win.y + win.h; v += 50) { ctx.beginPath(); ctx.moveTo(0, Y(v)); ctx.lineTo(w, Y(v)); ctx.stroke(); }
  }
  const th = S.meta.reconstruction.lik_thresh, T = S.trial.tracks[view];
  const ok = (k, j = i) => trackValid(T[k], j, th);
  const P = (k, j = i) => [X(T[k].x[j]), Y(T[k].y[j])];
  const ink = onVideo ? "#ffffff" : COLORS.observed;
  // trajectory of the trajectory point in this camera (gaps break it)
  if (S.opts.observed) {
    const ref = trackKp(view), valid = T[ref] ? T[ref].x.map((_, j) => ok(ref, j)) : [];
    for (const [a, b] of validRuns(valid)) {
      stroke(ctx, onVideo ? "rgba(255,255,255,.35)" : COLORS.observedFaint, 1.4); ctx.beginPath();
      for (let j = a; j <= b; j++) (j === a ? ctx.moveTo : ctx.lineTo).call(ctx, ...P(ref, j));
      ctx.stroke();
    }
    // palm (side view: wrist + digit roots), links, joints
    const palm = S.meta.palm2d[view];
    if (S.opts.palm && palm && palm.every((k) => ok(k))) {
      ctx.beginPath(); palm.forEach((k, j) => (j ? ctx.lineTo : ctx.moveTo).call(ctx, ...P(k))); ctx.closePath();
      ctx.fillStyle = onVideo ? "rgba(255,255,255,.18)" : "rgba(95,102,112,.15)"; ctx.fill();
    }
    for (const [a, b] of S.meta.links2d[view]) {
      if (!ok(a) || !ok(b)) continue;
      for (const [c, wd] of onVideo ? [["rgba(0,0,0,.55)", 3.6], [ink, 1.8]] : [[ink, 1.8]]) {
        stroke(ctx, c, wd); ctx.beginPath(); ctx.moveTo(...P(a)); ctx.lineTo(...P(b)); ctx.stroke();
      }
    }
    const paw = new Set(S.meta.links2d[view].flat().concat(palm || []));
    for (const k of S.meta.keypoints[view]) {
      if (!ok(k)) continue;
      const [x, y] = P(k);
      if (paw.has(k)) handDot(ctx, x, y, both3d(view).has(k), ink, onVideo);
      else dot(ctx, x, y, 2.6, onVideo ? "rgba(255,255,255,.8)" : COLORS.muted, onVideo ? "rgba(0,0,0,.6)" : null, 1);
    }
  }
  // each shown sample set (sample k or the mean) in this camera: its paw keypoints at this step and its paw-reference path
  // (side panel: generated side step t - lag, the step that belongs with this video frame)
  const gsets = genSets(), k = 0, t = S.cmp.info ? i - S.cmp.info.window[0] : -1;
  for (const set of gsets) {
    const G = set.data.tracks2d[view], ref = trackKp(view);
    const gp = (kp, st) => { const q = G[kp]; if (!q) return null; const x = q.x[k][st], y = q.y[k][st]; return x === null || y === null ? null : [X(x), Y(y)]; };
    const n = G[ref] ? G[ref].x[k].length : 0;
    for (const [a, b] of validRuns(Array.from({ length: n }, (_, st) => gp(ref, st) !== null))) {
      stroke(ctx, set.color, 1.3); ctx.beginPath();
      for (let st = a; st <= b; st++) (st === a ? ctx.moveTo : ctx.lineTo).call(ctx, ...gp(ref, st));
      ctx.stroke();
    }
    if (t < 0 || t >= n) continue;
    for (const [a, b] of S.meta.links2d[view]) {
      const pa = gp(a, t), pb = gp(b, t);
      if (!pa || !pb) continue;
      for (const [c, wd] of onVideo ? [["rgba(0,0,0,.55)", 3.6], [set.color, 2]] : [[set.color, 2]]) {
        stroke(ctx, c, wd); ctx.beginPath(); ctx.moveTo(...pa); ctx.lineTo(...pb); ctx.stroke();
      }
    }
    for (const kp of S.gen.keypoints2d[view]) { const q = gp(kp, t); if (q) handDot(ctx, q[0], q[1], both3d(view).has(kp), set.color, onVideo); }
  }
  // each shown hand's valid 3D points projected back into this camera (a cross on its own 2D dot = the views agree):
  // blue for the observed track, the sample's colour for a sample
  const crosses = [];
  const addCross = (P3, color) => {
    const [u, v] = reprojectViewer(S.meta, view, P3);
    cross(ctx, X(u), Y(v), 4.5, color);
    crosses.push({ x0: X(u) - 6, x1: X(u) + 6, y0: Y(v) - 6, y1: Y(v) + 6 });
  };
  for (const h of S.opts.reproj ? shownHands() : []) {
    if (h === "observed") {
      if (!S.entry.has_3d) continue;
      for (const p of S.meta.points3d) {
        const pt = S.trial.points3d[p.name];
        if (pointValid(pt, i)) addCross(point3(pt, i), COLORS.reproj);
      }
    } else {
      const set = gsets.find((x) => x.name === h);
      for (const name of S.gen.points3d) {
        const q = samplePoint(set.data.points3d[name], k, t);
        if (q) addCross(q, set.color);
      }
    }
  }
  // landmark labels last; each takes the first spot around its point that is free of crosses and earlier labels
  if (S.opts.observed) {
    const placed = [...crosses];
    for (const [k, name] of Object.entries((S.meta.scene && S.meta.scene.labels2d) || {})) {
      if (!T[k] || !ok(k)) continue;
      const [x, y] = P(k);
      const spots = [-7, 9, -20, 22, -33, 35].flatMap((dy) => [[x + 7, y + dy, "left"], [x - 7, y + dy, "right"]]);
      const [tx, ty, al] = spots.find(([sx, sy, sa]) => !overlaps(textBox(ctx, name, sx, sy, 11.5, sa), placed)) || spots[0];
      placed.push(textBox(ctx, name, tx, ty, 11.5, al));
      text(ctx, name, tx, ty, ink, 11.5, al, onVideo ? "rgba(0,0,0,.65)" : "#f3f3ef");
    }
  }
  const note = S.videoNote[view] || (onVideo ? "" : "keypoint canvas (no video frame)");
  const row = view === "front" ? S.trial.front_row[i] : S.trial.side_row[i];
  const fp = S.meta.frame_pairing || {};
  const pair = view === "side" && fp.side_shift !== undefined ? ` = map[${S.trial.front_row[i]}] ${fp.side_shift}` : "";
  $(`${view}-sub`).textContent = `video frame ${row}${pair}${note ? " · " + note : ""}`;
}

// hand keypoint in a camera panel: filled = this keypoint is tracked in both cameras (it has a 3D point),
// hollow = this camera only
const both3d = (view) => new Set(S.meta.points3d.filter((p) => p.kind === "paw").map((p) => p[view]));
function handDot(ctx, x, y, both, color, onVideo) {
  if (both) dot(ctx, x, y, 4, color, onVideo ? "#1d1d1b" : "#ffffff");
  else {
    if (onVideo) dot(ctx, x, y, 4.6, null, "rgba(0,0,0,.6)", 1.2);   // dark edge so the ring shows on bright fur
    dot(ctx, x, y, 3.6, onVideo ? "rgba(0,0,0,.45)" : "#ffffff", color, 1.8);
  }
}

// ---------------------------------------------------------------- timeline on the real timestamps
const TL = { pad: 18 };
function tlX(t, w) { const tt = S.trial.time; return TL.pad + ((t - tt[0]) / (tt[tt.length - 1] - tt[0])) * (w - 2 * TL.pad); }
function drawTimeline() {
  const { ctx, w, h } = fit($("timeline"));
  ctx.clearRect(0, 0, w, h);
  if (!S.trial) return;
  const tt = S.trial.time, i = S.clock.frame, base = 44;
  // model window (lift..touch = the frames of the training matrix)
  const [a, b] = S.trial.model_window;
  ctx.fillStyle = "#ecece6"; ctx.fillRect(tlX(tt[a], w), base - 14, tlX(tt[b], w) - tlX(tt[a], w), 18);
  text(ctx, "model window (lift to touch)", tlX(tt[a], w) + 6, base - 5, COLORS.muted, 11);
  // frames where the trajectory point has 3D (code 0 or 4), as a thin bar
  const ref = S.trial.points3d[track()];
  for (const [p, q] of validRuns(ref.code.map((c, f) => pointValid(ref, f)))) {
    ctx.fillStyle = COLORS.observed; ctx.fillRect(tlX(tt[p], w), base + 6, Math.max(1.5, tlX(tt[q], w) - tlX(tt[p], w)), 3);
  }
  text(ctx, "3D", 2, base + 7.5, COLORS.muted, 10);
  // time ticks every 50 ms
  const unitText = `ms from ${(S.meta.timestamps && S.meta.timestamps.zero) || "lift"}`;
  const unit = textBox(ctx, unitText, w - 2, base + 26, 10.5, "right");
  text(ctx, unitText, w - 2, base + 26, COLORS.muted, 10.5, "right");
  stroke(ctx, "#cfcfc8", 1);
  for (let ms = Math.ceil((tt[0] * 1000) / 50) * 50; ms <= tt[tt.length - 1] * 1000; ms += 50) {
    const x = tlX(ms / 1000, w);
    ctx.beginPath(); ctx.moveTo(x, base + 12); ctx.lineTo(x, base + 17); ctx.stroke();
    if (!overlaps(textBox(ctx, `${ms}`, x, base + 26, 10.5, "center"), [unit])) text(ctx, `${ms}`, x, base + 26, COLORS.muted, 10.5, "center");
  }
  // events: lift and touch labelled, others as small ticks with names
  const evBoxes = [];
  const isMajor = (e) => e.name === "lift" || e.name === "touch";
  for (const e of [...S.trial.events.filter(isMajor), ...S.trial.events.filter((e) => !isMajor(e))]) {
    const x = tlX(tt[e.frame], w), major = e.name === "lift" || e.name === "touch";
    stroke(ctx, major ? COLORS.ink : "#9c9c95", major ? 2 : 1); ctx.beginPath(); ctx.moveTo(x, major ? 6 : 14); ctx.lineTo(x, base + 4); ctx.stroke();
    const size = major ? 12 : 10.5, ty = major ? 8 : 16, b = textBox(ctx, e.name, x + 3, ty, size);
    if (major || !overlaps(b, evBoxes)) { text(ctx, e.name, x + 3, ty, major ? COLORS.ink : "#8a8a83", size); evBoxes.push(b); }
  }
  // playhead
  const x = tlX(tt[i], w);
  stroke(ctx, COLORS.reproj, 2); ctx.beginPath(); ctx.moveTo(x, 2); ctx.lineTo(x, base + 12); ctx.stroke();
  dot(ctx, x, base + 12, 5, COLORS.reproj, "#fff");
  $("timeline").setAttribute("aria-valuenow", String(i));
}
function setTimelineAria() { $("timeline").setAttribute("aria-valuemax", String(S.trial.n_frames - 1)); }
function scrubTo(ev) {
  const cv = $("timeline"), r = cv.getBoundingClientRect(), tt = S.trial.time;
  const t = tt[0] + ((ev.clientX - r.left - TL.pad) / (r.width - 2 * TL.pad)) * (tt[tt.length - 1] - tt[0]);
  let f = lastIndexAtOrBefore(tt, t);
  if (f < tt.length - 1 && t - tt[f] > tt[f + 1] - t) f += 1;
  S.clock.pause(); S.clock.seek(f); S.dirty = true;
}

// ---------------------------------------------------------------- everything on one clock
function drawAll() {
  if (!S.trial) return;
  draw3D(); draw2D("front"); draw2D("side"); drawTimeline();
  const i = S.clock.frame, tt = S.trial.time;
  $("time-readout").textContent = `t = ${(tt[i] * 1000).toFixed(1)} ms from lift · frame ${i} / ${tt.length - 1}`;
  $("readout3d").textContent = readout3D();
  $("icon-play").hidden = S.clock.playing; $("icon-pause").hidden = !S.clock.playing;
  $("play").setAttribute("aria-label", S.clock.playing ? "Pause" : "Play");
}
function loop(ts) {
  const dt = S.last ? Math.min(ts - S.last, 100) : 0;
  S.last = ts;
  if (S.clock.playing) { S.clock.advance(dt); S.dirty = true; }
  if (S.dirty) { S.dirty = false; drawAll(); }
  requestAnimationFrame(loop);
}

function status(s) { $("status").textContent = s; }

function bindControls() {
  $("play").addEventListener("click", () => { S.clock.playing ? S.clock.pause() : S.clock.play(); S.dirty = true; });
  $("step-back").addEventListener("click", () => { S.clock.step(-1); S.dirty = true; });
  $("step-fwd").addEventListener("click", () => { S.clock.step(1); S.dirty = true; });
  $("speed").addEventListener("change", (e) => { S.clock.speed = Number(e.target.value); });
  $("reset-view").addEventListener("click", () => { setFollow(false); S.view = homeView(); S.dirty = true; });
  $("fit-trial").addEventListener("click", () => { setFollow(false); fitTrial(); S.dirty = true; });
  $("follow-hand").addEventListener("click", () => setFollow(!S.follow));
  for (const [id, key] of [["show-observed", "observed"], ["show-baseline", "baseline"], ["show-changed", "changed"], ["show-cloud", "cloud"], ["show-head", "head"],
                           ["show-reproj", "reproj"], ["show-palm", "palm"], ["full-frame", "full"]])
    $(id).addEventListener("change", (e) => { S.opts[key] = e.target.checked; S.dirty = true; });
  // model samples: the change and its option (e.g. a latent) pick the changed file; the baseline file is the trial's
  $("option").addEventListener("change", (e) => { S.cmp.option = e.target.value; loadPair(); });
  $("change").addEventListener("change", (e) => { S.cmp.change = e.target.value; fillOptions(S.cmp.info); loadPair(); });
  // thick lines: one sample pair (the pair menu picks which) or the mean of all samples
  const shown = () => { modeLabels(); if (S.cmp.base) compareNote(); S.dirty = true; };
  $("show-mode").addEventListener("change", (e) => { S.cmp.mode = e.target.value; $("pair").disabled = !S.cmp.info || !isPair(); shown(); });
  $("pair").addEventListener("change", (e) => { S.cmp.k = Number(e.target.value); pickPair(); shown(); });
  // path keypoint: every path (3D, both cameras), the trail, the ring, the readout and Follow hand use this point
  S.track = fillSelect("track", S.meta.points3d.filter((p) => p.kind === "paw").map((p) => [p.name, p.name]), S.meta.paw_reference);
  $("track").addEventListener("change", (e) => { S.track = e.target.value; S.dirty = true; });
  for (const h of ["observed", "baseline", "changed"]) {
    $(`hand-${h}`).checked = S.hands[h];
    $(`hand-${h}`).addEventListener("change", (e) => { S.hands[h] = e.target.checked; S.dirty = true; });
  }
  // 3D: drag to rotate, wheel to zoom, double-click to reset; the camera is separate from the playback clock
  const cv = $("view3d");
  let drag = null;
  cv.addEventListener("pointerdown", (e) => { drag = [e.clientX, e.clientY]; cv.setPointerCapture(e.pointerId); });
  cv.addEventListener("pointermove", (e) => {
    if (!drag || !S.view) return;
    S.view = rotate(S.view, e.clientX - drag[0], e.clientY - drag[1]); drag = [e.clientX, e.clientY]; S.dirty = true;
  });
  cv.addEventListener("pointerup", () => { drag = null; });
  cv.addEventListener("wheel", (e) => { if (!S.view) return; e.preventDefault(); S.view = zoom(S.view, Math.exp(e.deltaY * 0.0015)); S.dirty = true; }, { passive: false });
  cv.addEventListener("dblclick", () => { setFollow(false); S.view = homeView(); S.dirty = true; });
  // timeline scrubbing
  const tl = $("timeline");
  let scrubbing = false;
  tl.addEventListener("pointerdown", (e) => { if (!S.trial) return; scrubbing = true; tl.setPointerCapture(e.pointerId); scrubTo(e); });
  tl.addEventListener("pointermove", (e) => { if (scrubbing) scrubTo(e); });
  tl.addEventListener("pointerup", () => { scrubbing = false; });
  // keyboard: space play/pause, arrows step (shift = 10 frames), Home = first valid frame
  window.addEventListener("keydown", (e) => {
    if (!S.trial || e.target.matches("input[type=text], select")) return;
    if (e.key === " ") { S.clock.playing ? S.clock.pause() : S.clock.play(); }
    else if (e.key === "ArrowRight" || e.key === "ArrowLeft") S.clock.step((e.key === "ArrowRight" ? 1 : -1) * (e.shiftKey ? 10 : 1));
    else if (e.key === "Home") { S.clock.pause(); S.clock.seek(S.trial.first_valid_frame); }
    else return;
    e.preventDefault(); S.dirty = true;
  });
  window.addEventListener("hashchange", () => {
    const key = location.hash.slice(1);
    if (key && key !== S.key && S.meta.trials.some((e) => e.key === key)) select(key);
  });
  const ro = new ResizeObserver(() => { S.dirty = true; });
  for (const id of ["view3d", "front", "side", "timeline"]) ro.observe($(id));
}

async function main() {
  try {
    S.meta = await fetchJSON(dataURL("index.json"));
  } catch (err) {
    status(`Could not load ${dataURL("index.json")} (${err.message}). Serve a data folder with tools/serve.py --data <folder>, ` +
      "or open this page with ?data=<folder>/ (see docs/DATA_FORMAT.md).");
    return;
  }
  const bad = formatProblem(S.meta, DATA_FORMAT);
  if (bad) { status(`${dataURL("index.json")}: ${bad}`); return; }
  try {                                                  // model samples (optional): a missing file means none
    S.gen = await fetchJSON(dataURL("generated/index.json"));
  } catch { S.gen = null; }
  const genBad = S.gen && formatProblem(S.gen, GENERATED_FORMAT);
  if (genBad) { S.gen = null; S.genProblem = `${dataURL("generated/index.json")}: ${genBad} Model samples are not shown.`; }
  for (const e of S.meta.trials) e.has_rollouts = !!(S.gen && S.gen.trials[e.key]);
  $("recon-label").textContent = `${S.meta.reconstruction.label} · ${S.meta.viewer_frame.units} · origin = ${S.meta.viewer_frame.origin_name}`;
  modeLabels();
  bindPicker(); bindControls();
  const fromHash = location.hash.slice(1);
  const first = S.meta.trials.find((e) => e.key === fromHash) || S.meta.trials.find((e) => e.has_3d) || S.meta.trials[0];
  select(first.key);
  requestAnimationFrame(loop);
}
main();
