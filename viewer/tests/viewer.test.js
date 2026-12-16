// node --test tests/*.test.js   (from viewer/). VIEWER_DATA = a data folder (docs/DATA_FORMAT.md); default ../example_data.
// Every expectation is read from the data folder, so the same tests run on the example data and on real exports.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Clock, DATA_FORMAT, GENERATED_FORMAT, createTrialLoader, dataRoot, filterTrials, formatProblem, point3, pointValid,
         reprojectViewer, trackValid, validRuns } from "../core.js";
import { buildScene, defaultView, projectScene, rotate } from "../scene3d.js";

const DATA = process.env.VIEWER_DATA || fileURLToPath(new URL("../../example_data", import.meta.url));
const meta = JSON.parse(readFileSync(`${DATA}/index.json`, "utf8"));
const trialFile = (key) => JSON.parse(readFileSync(`${DATA}/${meta.trials.find((e) => e.key === key).file}`, "utf8"));
const real = meta.trials.filter((e) => e.has_3d).slice(0, 2).map((e) => e.key);
const LAG = meta.side_lag ?? 0;     // front frame i is shown with side row i - LAG (0 = synchronous)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const COLORS = { ink: "#000", muted: "#666", grid: "#ddd", observed: "#555", observedFaint: "#ccc", shadow: "#bbb", schematic: "#aaa" };

test("data folder and format: ?data= picks the folder; other format versions are refused with a reason", () => {
  assert.equal(dataRoot(""), "data/");
  assert.equal(dataRoot("?data=../example_data"), "../example_data/");
  assert.equal(dataRoot("?data=https%3A%2F%2Fexample.org%2Fd%2F"), "https://example.org/d/");
  assert.equal(formatProblem(meta, DATA_FORMAT), null, `${DATA}/index.json is ${DATA_FORMAT}`);
  assert.match(formatProblem({ format: "mouse-reach-3d-viewer/1" }, DATA_FORMAT), /reads mouse-reach-3d-viewer\/2/);
  assert.match(formatProblem({}, GENERATED_FORMAT), /format: missing/);
});

test("loader: only the last selection is applied, whatever order the loads finish in", async () => {
  const delays = { A: 60, B: 5, C: 30 };
  const applied = [];
  const L = createTrialLoader(async (k) => { await sleep(delays[k]); return k; });
  await Promise.all([L.select("A", (d) => applied.push(d)), L.select("B", (d) => applied.push(d)), L.select("C", (d) => applied.push(d))]);
  assert.deepEqual(applied, ["C"]);
});

test("loader: switching quickly between two real trials shows the last one, at its first valid frame", async () => {
  assert.equal(real.length, 2, "need two exported trials with 3D");
  const [a, b] = real;
  const clock = new Clock([0]);
  let shown = null;
  const L = createTrialLoader(async (k) => { await sleep(Math.random() * 40); return trialFile(k); });
  const apply = (t, k) => { shown = k; clock.setTimes(t.time); clock.seek(t.first_valid_frame); };
  const seq = [a, b, a, b, a, b, a];
  await Promise.all(seq.map((k) => L.select(k, apply)));
  assert.equal(shown, seq[seq.length - 1]);
  const t = trialFile(shown);
  assert.equal(clock.frame, t.first_valid_frame);
  assert.equal(clock.playing, false);
  assert.ok(pointValid(t.points3d[meta.paw_reference], clock.frame), "first valid frame has a 3D trajectory point");
});

test("clock: plays on the recorded timestamps; a dropped frame keeps its real duration", () => {
  const dt = 1 / 240.41, times = [0, dt, 2 * dt, 4 * dt, 5 * dt];   // frame 3 comes after a dropped frame
  const c = new Clock(times);
  c.speed = 1; c.play();
  c.advance(dt * 1000 * 2.5); assert.equal(c.frame, 2);
  c.advance(dt * 1000 * 1.0); assert.equal(c.frame, 2, "still frame 2 during the dropped interval");
  c.advance(dt * 1000 * 0.6); assert.equal(c.frame, 3);
  c.advance(1000); assert.equal(c.frame, 4); assert.equal(c.playing, false, "stops at the end");
  c.step(-1); assert.equal(c.frame, 3); c.step(-10); assert.equal(c.frame, 0); c.seek(99); assert.equal(c.frame, 4);
});

test("one clock: 3D, both panels and the readout use the same frame index and its source frames", () => {
  const t = trialFile(real[0]);
  const c = new Clock(t.time);
  c.speed = 0.5; c.play();
  for (let k = 0; k < 40; k++) {
    c.advance(16.7);
    const i = c.frame;
    assert.ok(t.time[i] <= c.t + 1e-12 && (i === t.n_frames - 1 || t.time[i + 1] > c.t));
    // every frame names its source video frame in both cameras
    assert.equal(typeof t.front_row[i], "number");
    assert.equal(typeof t.side_row[i], "number");
  }
});

test("reprojection on real trials: JS projection of the exported 3D matches the exported pixel errors", () => {
  for (const key of real) {
    const t = trialFile(key);
    let n = 0, worst = 0;
    const errs = [], max = meta.reconstruction.max_reproj_px;
    for (const p of meta.points3d) {
      const pt = t.points3d[p.name];
      for (let i = 0; i < t.n_frames; i++) {
        if (!pointValid(pt, i)) continue;
        const both = [];
        for (const [view, kp, e] of [["front", p.front, pt.err_front[i]], ["side", p.side, pt.err_side[i]]]) {
          const [u, v] = reprojectViewer(meta, view, point3(pt, i));
          const tr = t.tracks[view][kp];
          const err = Math.hypot(u - tr.x[i], v - tr.y[i]);
          worst = Math.max(worst, Math.abs(err - e)); both.push(err); n++;
        }
        if (pt.code[i] === 0) errs.push(...both);
        else assert.ok(Math.max(...both) > max - 0.1, "code 4 = views disagree by more than the limit");
      }
    }
    errs.sort((x, y) => x - y);
    console.log(`  ${key}: ${n} reprojections, median ${errs[errs.length >> 1].toFixed(2)} px, max |JS - export| ${worst.toFixed(3)} px`);
    assert.ok(worst < 0.1, `JS reprojection differs from the export by ${worst} px`);
    assert.ok(errs[errs.length - 1] <= max + 0.1, "code 0 = views agree within the limit");
  }
});

test("gaps: only frames without a 2D point in both cameras lack 3D; frames where the views disagree keep their point and are drawn", () => {
  let checked = 0, disagree = 0;
  for (const key of meta.trials.filter((e) => e.has_3d).slice(0, 10).map((e) => e.key)) {
    const t = trialFile(key);
    const th = meta.reconstruction.lik_thresh;
    for (const p of meta.points3d) {
      const pt = t.points3d[p.name];
      for (let i = 0; i < t.n_frames; i++) {
        const lowF = !trackValid(t.tracks.front[p.front], i, th), lowS = !trackValid(t.tracks.side[p.side], i, th);
        assert.equal(lowF || lowS, pt.code[i] === 5, "code 5 exactly where a 2D point is missing in one camera");
        if (pt.code[i] === 4) {
          assert.ok(Math.max(pt.err_front[i], pt.err_side[i]) > meta.reconstruction.max_reproj_px - 0.01);
          assert.ok(pointValid(pt, i), "views disagree: the 3D point is kept");
          if (p.kind === "paw") {
            const prims = buildScene(meta, t, { frame: i, trail: 24, observed: true, head: false, colors: COLORS, bounds: meta.bounds3d.paw, track: p.name });
            const q = point3(pt, i);
            assert.ok(prims.some((s) => s.kind === "path" && s.pts.some((r) => r[0] === q[0] && r[1] === q[1] && r[2] === q[2])), "drawn on the path");
            disagree++;
          }
        }
        if (pt.code[i] === 5) {
          assert.equal(pt.X[i], null);
          checked++;
          if (p.kind !== "paw") continue;
          const prims = buildScene(meta, t, { frame: i, trail: 24, observed: true, head: false, colors: COLORS, bounds: meta.bounds3d.paw });
          const q = [pt.X[i], pt.Y[i], pt.Z[i]];
          for (const s of prims) {
            if (s.kind === "line") assert.ok(!(s.a[0] === q[0] && s.a[1] === q[1]) && !(s.b[0] === q[0] && s.b[1] === q[1]));
            if (s.kind === "path") assert.ok(s.pts.every((r) => r.every((v) => v !== null)), "a path never spans a gap");
          }
        }
      }
    }
    // the trajectory point's runs never include a gap frame
    const ref = t.points3d[meta.paw_reference];
    for (const [a, b] of validRuns(ref.code.map((c, i) => pointValid(ref, i)))) for (let i = a; i <= b; i++) assert.notEqual(ref.code[i], 5);
  }
  console.log(`  ${checked} gap point-frames checked; ${disagree} hand point-frames where the views disagree, drawn`);
  if (LAG) assert.ok(checked > 0, `the first ${LAG} frames of every trial have no side partner`);
});

test("3D rotation is stable during playback: the camera and every static mark stay put while frames advance", () => {
  const t = trialFile(real[0]);
  const view = rotate(defaultView(meta.bounds3d.paw), 120, -40);
  const frozen = JSON.stringify(view);
  const statics = (i) => projectScene(view, buildScene(meta, t, { frame: i, trail: 24, observed: true, head: true, colors: COLORS, bounds: meta.bounds3d.paw }), 900, 600)
    .filter((p) => (p.layer ?? 0) < 0).map((p) => [p.kind, p.a, p.b, p.s]);     // grid, schematic mouse, spout tube
  const c = new Clock(t.time); c.speed = 1; c.play();
  const first = JSON.stringify(statics(c.frame));
  let moved = 0, last = null;
  while (c.playing) {
    c.advance(4);
    assert.equal(JSON.stringify(statics(c.frame)), first, "grid / schematic mouse / tube did not move");
    const paw = t.points3d[meta.paw_reference];
    if (pointValid(paw, c.frame)) { const q = point3(paw, c.frame).join(); if (last !== null && q !== last) moved++; last = q; }
  }
  assert.equal(JSON.stringify(view), frozen, "playback never touches the camera");
  assert.ok(moved > 10, "the paw itself moves");
});

test("trial search", () => {
  assert.deepEqual(filterTrials(meta.trials, `${meta.trials[0].trial_id}`).map((e) => e.trial_id).slice(0, 1), [meta.trials[0].trial_id]);
  if (meta.trials.some((e) => e.split === "test")) assert.ok(filterTrials(meta.trials, "test").every((e) => e.split === "test"));
  for (const g of new Set(meta.trials.map((e) => e.pos_group).filter((x) => x !== undefined && x !== null))) {   // every position group
    const hits = filterTrials(meta.trials, `pos group ${g}`);
    assert.ok(hits.length > 0 && hits.every((e) => e.pos_group === g), `pos group ${g} lists only position group ${g}`);
    assert.equal(hits.length, meta.trials.filter((e) => e.pos_group === g).length);
    assert.ok(filterTrials(meta.trials, `group ${g} test`).every((e) => e.pos_group === g && e.split === "test"));
  }
  const last = meta.trials.at(-1).trial_id;
  assert.deepEqual(filterTrials(meta.trials, `trial ${last}`).map((e) => e.trial_id), [last]);
});

// ---------------------------------------------------------------- generated samples (generated/index.json)
import { existsSync } from "node:fs";
import { samplePoint } from "../scene3d.js";
const GEN = existsSync(`${DATA}/generated/index.json`) ? JSON.parse(readFileSync(`${DATA}/generated/index.json`, "utf8")) : null;
const genFile = (path) => JSON.parse(readFileSync(`${DATA}/${path}`, "utf8"));
// the file of a change's first option that this trial has, for the last change in the list (e.g. the largest variance)
const lastChangeFile = (g) => {
  const c = [...GEN.changes].reverse().find((c) => g.changes[c.id]);
  return g.changes[c.id][c.options.find((o) => g.changes[c.id][o.id]).id].file;
};
// every changed file of one trial: [change id, option id, path]
const changedFiles = (g) => GEN.changes.flatMap((c) => c.options.filter((o) => g.changes[c.id] && g.changes[c.id][o.id])
  .map((o) => [c.id, o.id, g.changes[c.id][o.id].file]));

test(`generated samples: each sample's 3D projects back onto its own displayed 2D (front step t, side step t - ${LAG})`, { skip: !GEN }, () => {
  assert.equal(formatProblem(GEN, GENERATED_FORMAT), null);
  for (const [key, g] of Object.entries(GEN.trials)) {
    for (const path of [g.baseline.file, lastChangeFile(g)]) {
      const d = genFile(path);
      let n = 0, worst = 0, noPartner = 0;
      for (const name of GEN.points3d) {
        const pt = d.points3d[name];
        for (const k of [0, Math.min(17, d.n_samples - 1), d.n_samples - 1]) {
          for (let t = 0; t < d.n_steps; t++) {
            if (t < LAG) { assert.equal(pt.code[k][t], 5, `the first ${LAG} steps have no side partner`); assert.equal(d.tracks2d.side[name].x[k][t], null); noPartner++; continue; }
            const P = samplePoint(pt, k, t);
            const missing = [["front", name], ["side", name]].some(([v, kp]) => d.tracks2d[v][kp].x[k][t] === null);
            assert.equal(!P, missing, "a 3D point exactly where both 2D points exist (views disagree: drawn anyway)");
            if (!P) { noPartner++; continue; }
            if (pt.code[k][t] === 4) assert.ok(Math.max(pt.err_front[k][t], pt.err_side[k][t]) > GEN.reconstruction.max_reproj_px - 0.01);
            for (const [view, e] of [["front", pt.err_front[k][t]], ["side", pt.err_side[k][t]]]) {
              const [u, v] = reprojectViewer(meta, view, P), q = d.tracks2d[view][name];
              worst = Math.max(worst, Math.abs(Math.hypot(u - q.x[k][t], v - q.y[k][t]) - e)); n++;
            }
          }
        }
      }
      console.log(`  ${path}: ${n} reprojections, max |JS - export| ${worst.toFixed(3)} px; ${noPartner} first-step points without side partner`);
      assert.ok(n > 0 && worst < 0.1);
    }
    assert.equal(g.n_steps, g.window[1] - g.window[0] + 1, "n_steps = the frames of the window");
    assert.ok(g.window[0] >= 0 && g.window[1] < trialFile(key).n_frames, "the window lies inside the trial");
  }
});

// ---------------------------------------------------------------- every change and option of one trial (Change menu)
test("every changed file: same samples and steps as the baseline, 3D projects back onto its own 2D; labels for every option", { skip: !GEN }, () => {
  const ids = new Set(GEN.changes.map((c) => c.id));
  assert.equal(ids.size, GEN.changes.length, "change ids are unique");
  for (const c of GEN.changes) {
    assert.ok(c.menu && c.options.length, `${c.id}: menu label and options`);
    for (const o of c.options) for (const f of ["menu", "name", "short", "with", "describe"]) assert.equal(typeof o[f], "string", `${c.id}/${o.id}.${f}`);
  }
  const [key, g] = Object.entries(GEN.trials)[0];
  let files = 0;
  for (const [cid, oid, path] of changedFiles(g)) {
    assert.ok(ids.has(cid), `${key}: change ${cid} is defined in changes`);
    const d = genFile(path);
    assert.equal(d.n_samples, GEN.n_samples); assert.equal(d.n_steps, g.n_steps);
    let worst = 0, n = 0;
    for (const p of GEN.points3d) {
      const pt = d.points3d[p];
      for (const k of [0, Math.min(17, d.n_samples - 1)]) for (let t = LAG; t < d.n_steps; t++) {
        const P = samplePoint(pt, k, t);
        if (!P) continue;
        for (const [view, e] of [["front", pt.err_front[k][t]], ["side", pt.err_side[k][t]]]) {
          const [u, v] = reprojectViewer(meta, view, P), q = d.tracks2d[view][p];
          worst = Math.max(worst, Math.abs(Math.hypot(u - q.x[k][t], v - q.y[k][t]) - e)); n++;
        }
      }
    }
    assert.ok(n > 0 && worst < 0.1, `${key} ${cid}/${oid}: max |JS - export| ${worst} px`);
    files++;
  }
  console.log(`  ${key}: ${files} changed files, 3D projects back onto its own 2D`);
  assert.ok(files > 0);
});

// ---------------------------------------------------------------- one sample pair (Show: One sample pair)
import { pickSample } from "../core.js";

test("sample pair k: pickSample gives the stored sample k unchanged; the scene's thick path is that sample's 3D path", { skip: !GEN }, () => {
  for (const [key, g] of Object.entries(GEN.trials)) {
    const base = genFile(g.baseline.file), higher = genFile(lastChangeFile(g));
    for (const d of [base, higher]) {
      for (const k of [0, Math.min(17, d.n_samples - 1), d.n_samples - 1]) {
        const p = pickSample(d, k);
        assert.equal(p.n_samples, 1); assert.equal(p.sample, k); assert.equal(p.sample_of, d.n_samples);
        for (const [view, kps] of Object.entries(d.tracks2d))
          for (const [kp, q] of Object.entries(kps)) assert.deepEqual([p.tracks2d[view][kp].x[0], p.tracks2d[view][kp].y[0]], [q.x[k], q.y[k]]);
        for (const [name, pt] of Object.entries(d.points3d))
          for (const f of Object.keys(pt)) assert.deepEqual(p.points3d[name][f][0], pt[f][k], `${key} ${name}.${f} sample ${k}`);
      }
    }
    // thick coral path in the 3D scene = the 3D points of changed sample k, step by step
    const t = trialFile(key), k = Math.min(17, higher.n_samples - 1), data = pickSample(higher, k);
    const prims = buildScene(meta, t, { frame: g.window[0] + 20, trail: 24, observed: false, head: false, colors: COLORS, bounds: meta.bounds3d.paw,
      gen: { sets: [{ name: "higher", data, all: null, color: "#ef6b5b", faint: "x", animate: false }], window: g.window } });
    const thick = prims.filter((s) => s.kind === "path" && s.color === "#ef6b5b" && s.width === 2.6).flatMap((s) => s.pts);
    const ref = higher.points3d[meta.paw_reference];
    const want = [...Array(higher.n_steps).keys()].map((st) => samplePoint(ref, k, st)).filter(Boolean);
    assert.deepEqual(thick, want, `${key}: thick path = sample ${k + 1}'s stored 3D path`);
    // another path keypoint (Path keypoint menu): the thick path and the observed path follow that point
    for (const tip of meta.points3d.filter((p) => p.kind === "paw").map((p) => p.name)) {
      const pr = buildScene(meta, t, { frame: g.window[0] + 20, trail: 24, observed: true, head: false, colors: { ...COLORS, observedPath: "#8a8f96" },
        bounds: meta.bounds3d.paw, track: tip, animate: [], gen: { sets: [{ name: "higher", data, all: null, color: "#ef6b5b", faint: "x", animate: false }], window: g.window } });
      const th = pr.filter((s) => s.kind === "path" && s.color === "#ef6b5b" && s.width === 2.6).flatMap((s) => s.pts);
      assert.deepEqual(th, [...Array(higher.n_steps).keys()].map((st) => samplePoint(higher.points3d[tip], k, st)).filter(Boolean), `${key} ${tip}: thick path`);
      const ob = pr.filter((s) => s.kind === "path" && s.color === "#8a8f96").flatMap((s) => s.pts);
      assert.deepEqual(ob, [...Array(t.n_frames).keys()].filter((f) => pointValid(t.points3d[tip], f)).map((f) => point3(t.points3d[tip], f)), `${key} ${tip}: observed path`);
    }
    console.log(`  ${key}: pickSample = stored samples 1, ${k + 1}, ${base.n_samples}; thick path = sample ${k + 1} (${want.length} steps)`);
  }
});

// ---------------------------------------------------------------- hand in 3D (palm, knuckles, third digit from the side camera)
import { backProjectAtX, handLayout, handPoints, meanSamples } from "../core.js";

test("hand: side-only points sit on their own side-camera pixel at the mean X of the tracked points; gaps stay gaps", () => {
  const L = handLayout(meta), th = meta.reconstruction.lik_thresh;
  assert.deepEqual(L.palm, meta.palm2d.side);
  assert.equal(L.digits.length, L.palm.length - 1, "one digit per root of the palm");
  let n = 0, worst = 0, held = [];
  for (const key of real) {
    const t = trialFile(key), side = t.tracks.side;
    for (let i = 0; i < t.n_frames; i++) {
      const tracked = (k) => (pointValid(t.points3d[k], i) ? point3(t.points3d[k], i) : null);
      const H = handPoints(meta, L, tracked, (k) => (trackValid(side[k], i, th) ? [side[k].x[i], side[k].y[i]] : null));
      const xs = L.tracked.map(tracked).filter(Boolean).map((p) => p[0]);
      for (const k of L.sideOnly) {
        if (!xs.length || !trackValid(side[k], i, th)) { assert.equal(H[k], null, `${k} frame ${i}: no X or side gap -> no point`); continue; }
        const [u, v] = reprojectViewer(meta, "side", H[k]);
        worst = Math.max(worst, Math.hypot(u - side[k].x[i], v - side[k].y[i])); n++;
        assert.ok(Math.abs(H[k][0] - xs.reduce((a, b) => a + b, 0) / xs.length) < 1e-9);
      }
      // the same rule applied to a tracked point (X borrowed from the others) vs its triangulated height / front-back
      for (const k of L.tracked) {
        const p = tracked(k), others = L.tracked.filter((j) => j !== k).map(tracked).filter(Boolean);
        if (!p || !others.length || !trackValid(side[k], i, th)) continue;
        const q = backProjectAtX(meta, side[k].x[i], side[k].y[i], others.reduce((a, b) => a + b[0], 0) / others.length);
        held.push(Math.hypot(q[1] - p[1], q[2] - p[2]));
      }
    }
  }
  held.sort((a, b) => a - b);
  const med = held[held.length >> 1];
  console.log(`  ${n} side-only point-frames, max side reprojection ${worst.toExponential(1)} px; borrowed-X check on ${held.length} tracked point-frames: median ${med.toFixed(3)} mm`);
  assert.ok(n > 100 && worst < 1e-6 && med < 0.3);
});

test("hand in the scene: palm and digits of the animated mean sit on the mean side 2D", { skip: !GEN }, () => {
  const [key, g] = Object.entries(GEN.trials)[0];
  const t = trialFile(key), d = genFile(g.baseline.file), L = handLayout(meta);
  const M = meanSamples(d, meta, GEN.reconstruction.max_reproj_px);
  const step = Array.from({ length: d.n_steps }, (_, s) => s).find((s) => s > 2 && L.tracked.every((k) => samplePoint(M.points3d[k], 0, s)));
  const frame = g.window[0] + step;
  const prims = buildScene(meta, t, { frame, trail: 24, observed: false, head: false, colors: COLORS, bounds: meta.bounds3d.paw, animate: "baseline",
    gen: { sets: [{ name: "baseline", data: M, all: d, color: "#0d9488", faint: "#ccc", animate: true }], window: g.window } });
  const palm = prims.find((p) => p.kind === "palm"), limbs = prims.filter((p) => p.kind === "limb");
  assert.ok(palm && limbs.length === L.digits.length, "palm and every digit");
  assert.equal(prims.filter((p) => p.kind === "path" && p.color === "#ccc").length >= d.n_samples * 0.9, true, "thin line per sample");
  const G = M.tracks2d.side;
  for (const [k, p] of L.palm.map((k, j) => [k, palm.pts[j]])) {
    const [u, v] = reprojectViewer(meta, "side", p);
    assert.ok(Math.hypot(u - G[k].x[0][step], v - G[k].y[0][step]) < 1e-6, `${k} sits on the mean side pixel`);
  }
});

test("mean of the samples: 2D = mean pixel, 3D = mean of every sample's 3D point; baseline vs changed means", { skip: !GEN }, () => {
  for (const [key, g] of Object.entries(GEN.trials)) {
    const base = genFile(g.baseline.file);
    const Mb = meanSamples(base, meta, GEN.reconstruction.max_reproj_px);
    let worst2d = 0, worst3d = 0, maxErr = 0, valid = 0;
    for (const [view, kps] of Object.entries(base.tracks2d)) {
      for (const [kp, q] of Object.entries(kps)) {
        for (let t = 0; t < base.n_steps; t++) {
          const xs = q.x.map((r) => r[t]).filter((v) => v !== null);
          if (!xs.length) { assert.equal(Mb.tracks2d[view][kp].x[0][t], null); continue; }
          worst2d = Math.max(worst2d, Math.abs(Mb.tracks2d[view][kp].x[0][t] - xs.reduce((a, b) => a + b, 0) / xs.length));
        }
      }
    }
    const ref = meta.paw_reference, pb = base.points3d[ref], mb = Mb.points3d[ref];
    for (let t = 0; t < base.n_steps; t++) {
      const ok = pb.code.map((c, k) => c[t] !== 5 && pb.X[k][t] !== null);
      if (mb.code[0][t] === 5) continue;
      valid++;
      const X = pb.X.filter((_, k) => ok[k]).map((r) => r[t]);
      worst3d = Math.max(worst3d, Math.abs(mb.X[0][t] - X.reduce((a, b) => a + b, 0) / X.length));
      assert.equal(mb.n3d[0][t], X.length);
      maxErr = Math.max(maxErr, mb.err_front[0][t], mb.err_side[0][t]);
    }
    // how far apart the two means are, against the spread of the samples (each option of the last change)
    const parts = [], c = [...GEN.changes].reverse().find((c) => g.changes[c.id]);
    for (const o of c.options.filter((o) => g.changes[c.id][o.id])) {
      const H = genFile(g.changes[c.id][o.id].file), Mh = meanSamples(H, meta, GEN.reconstruction.max_reproj_px), mh = Mh.points3d[ref];
      let dsum = 0, n = 0, sdB = 0, sdH = 0;
      for (let t = 0; t < base.n_steps; t++) {
        if (mb.code[0][t] === 5 || mh.code[0][t] === 5) continue;
        const pm = (M) => [M.X[0][t], M.Y[0][t], M.Z[0][t]];
        const a = pm(mb), c = pm(mh);
        dsum += Math.hypot(a[0] - c[0], a[1] - c[1], a[2] - c[2]); n++;
        const sd = (P, m) => { const d2 = []; for (let k = 0; k < P.code.length; k++) if (P.code[k][t] !== 5) d2.push((P.X[k][t] - m[0]) ** 2 + (P.Y[k][t] - m[1]) ** 2 + (P.Z[k][t] - m[2]) ** 2); return Math.sqrt(d2.reduce((x, y) => x + y, 0) / d2.length); };
        sdB += sd(pb, a); sdH += sd(H.points3d[ref], c);
      }
      parts.push(`${o.menu}: means ${(dsum / n).toFixed(2)} mm apart, spread ${(sdB / n).toFixed(2)} -> ${(sdH / n).toFixed(2)} mm`);
    }
    console.log(`  ${key}: 2D mean max |diff| ${worst2d.toExponential(1)} px, 3D mean ${worst3d.toExponential(1)} mm over ${valid} steps, ` +
      `mean 3D lands <= ${maxErr.toFixed(2)} px from the mean 2D; ${c.menu}: ${parts.join("; ")}`);
    assert.ok(worst2d < 1e-9 && worst3d < 1e-9 && valid > 0);
  }
});
