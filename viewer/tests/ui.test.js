// End-to-end run of the real app.js in node, with a minimal stand-in for the browser (no browser needed).
// Every canvas call is recorded; set SNAPSHOT_DIR to dump them, then render with tests/render_snapshot.py.
//   SNAPSHOT_DIR=/tmp/snap node --test tests/ui.test.js
// VIEWER_DATA = a data folder (docs/DATA_FORMAT.md); default ../example_data. Expectations are read from the data.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

const DATA = process.env.VIEWER_DATA || fileURLToPath(new URL("../../example_data", import.meta.url));
const SNAP = process.env.SNAPSHOT_DIR;
const meta = JSON.parse(readFileSync(`${DATA}/index.json`, "utf8"));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------- browser stand-in
const SIZES = { view3d: [900, 560], front: [480, 360], side: [480, 360], timeline: [1360, 78] };
const handlers = new Map();
const on = (key, fn) => { if (!handlers.has(key)) handlers.set(key, []); handlers.get(key).push(fn); };
const fire = (key, ev = {}) => (handlers.get(key) || []).forEach((fn) => fn({ preventDefault() {}, stopPropagation() {}, target: { matches: () => false }, ...ev }));
const images = new Map();
let imageId = 0;

class Gradient { constructor() { this.stops = []; } addColorStop(o, c) { this.stops.push([o, c]); } }
class Ctx {
  constructor() { this.ops = []; this.path = []; this.st = { strokeStyle: "#000", fillStyle: "#000", lineWidth: 1, font: "10px sans-serif", textAlign: "left", dash: [] }; }
  set strokeStyle(v) { this.st.strokeStyle = v; } set fillStyle(v) { this.st.fillStyle = v; } set lineWidth(v) { this.st.lineWidth = v; }
  set font(v) { this.st.font = v; } set textAlign(v) { this.st.textAlign = v; } set textBaseline(v) {} set lineJoin(v) {} set lineCap(v) {}
  createLinearGradient() { return new Gradient(); }
  setTransform() {} setLineDash(d) { this.st.dash = d; }
  clearRect() { this.ops = []; }
  rec(op, extra) { this.ops.push({ op, ...structuredClone(this.st), ...extra }); }
  fillRect(x, y, w, h) { this.rec("fillRect", { r: [x, y, w, h] }); }
  strokeRect(x, y, w, h) { this.rec("strokeRect", { r: [x, y, w, h] }); }
  beginPath() { this.path = []; } moveTo(x, y) { this.path.push(["M", x, y]); } lineTo(x, y) { this.path.push(["L", x, y]); }
  arc(x, y, r) { this.path.push(["A", x, y, r]); } closePath() { this.path.push(["Z"]); }
  fill() { this.rec("fill", { path: this.path }); } stroke() { this.rec("stroke", { path: this.path }); }
  fillText(s, x, y) { this.rec("text", { s, x, y }); } strokeText() {}
  measureText(s) { return { width: 0.55 * parseFloat(this.st.font) * String(s).length }; }
  drawImage(img, sx, sy, sw, sh, dx, dy, dw, dh) { this.rec("image", { id: img.id, src: [sx, sy, sw, sh], dst: [dx, dy, dw, dh] }); }
}
class El {
  constructor(id, tag = "div") {
    this.id = id; this.tag = tag; [this.clientWidth, this.clientHeight] = SIZES[id] || [0, 0];
    this.width = 0; this.height = 0; this.value = ""; this.textContent = ""; this.hidden = id === "trial-list"; this.checked = false;
    this.attrs = {}; this.children = []; this.classList = { add() {}, remove() {} }; this.ctx = null;
  }
  setAttribute(k, v) { this.attrs[k] = v; } getAttribute(k) { return this.attrs[k]; }
  addEventListener(t, fn) { on(`${this.id}:${t}`, fn); }
  getContext() { return (this.ctx ??= new Ctx()); }
  getBoundingClientRect() { return { left: 0, top: 0, width: this.clientWidth, height: this.clientHeight }; }
  setPointerCapture() {} scrollIntoView() {} focus() {} select() {}
  blur() { fire(`${this.id}:blur`); }
  append(...c) { this.children.push(...c); } set innerHTML(v) { this.children = []; }
}
const els = {};
globalThis.document = { getElementById: (id) => (els[id] ??= new El(id)), createElement: (tag) => new El(null, tag) };
globalThis.window = { devicePixelRatio: 1, addEventListener: (t, fn) => on(`window:${t}`, fn) };
globalThis.location = { hash: "", search: "" };
globalThis.history = { replaceState: (a, b, url) => { location.hash = url; } };
globalThis.ResizeObserver = class { observe() {} };
let rafCb = null, now = 0;
globalThis.requestAnimationFrame = (cb) => { rafCb = cb; };
const tick = (ms, step = 16) => { for (let t = 0; t < ms; t += step) { now += step; const cb = rafCb; rafCb = null; cb && cb(now); } };
globalThis.createImageBitmap = async (blob) => { const id = ++imageId; images.set(id, Buffer.from(await blob.arrayBuffer())); return { id }; };
globalThis.fetch = async (url) => {
  const path = url.startsWith("data/") ? `${DATA}/${url.slice(5)}` : url;
  if (!existsSync(path)) return { ok: false, status: 404 };
  const buf = readFileSync(path);
  return { ok: true, status: 200, json: async () => JSON.parse(buf.toString("utf8")), arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length) };
};
const $ = (id) => document.getElementById(id);
const settle = async (n = 30) => { for (let k = 0; k < n; k++) { await sleep(5); tick(16); } };
const snaps = [];
function snap(name) {
  const canvases = {};
  for (const id of Object.keys(SIZES)) canvases[id] = { size: SIZES[id], ops: $(id).ctx ? structuredClone($(id).ctx.ops) : [] };
  const text = Object.fromEntries(["time-readout", "readout3d", "front-sub", "side-sub", "status", "compare-note", "trial-input", "recon-label", "keypoint-note", "note3d"]
    .map((id) => [id, id === "trial-input" ? $(id).value : $(id).textContent]));
  snaps.push({ name, canvases, text });
  return text;
}
const pointValid = (pt, i) => pt && pt.code[i] !== 5 && pt.X[i] !== null;   // views disagree (4): drawn anyway
const COLORS_REPROJ = "#2563eb";                                            // crosses of the observed hand
const frameOf = () => Number(/frame (\d+) \//.exec($("time-readout").textContent)[1]);
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");                 // text -> literal regex
const cap = (s) => s[0].toUpperCase() + s.slice(1);
const readJSON = (rel) => JSON.parse(readFileSync(`${DATA}/${rel}`, "utf8"));
const GEN = existsSync(`${DATA}/generated/index.json`) ? readJSON("generated/index.json") : null;
const paws = meta.points3d.filter((p) => p.kind === "paw").map((p) => p.name);
const REF = meta.paw_reference;

// ---------------------------------------------------------------- the run
test("app.js end to end: load, play + rotate, step, switch trials fast, scrub, gap readout, model samples", async () => {
  await import("../app.js");
  await settle(60);
  const first = meta.trials.find((e) => e.has_3d);
  const t0 = readJSON(first.file);
  let tx = snap("1_loaded");
  assert.equal(tx["trial-input"], `Trial ${first.trial_id}`);
  assert.equal(frameOf(), t0.first_valid_frame, "starts paused at the first valid frame");
  const f0 = t0.first_valid_frame;
  if (meta.frame_pairing && meta.frame_pairing.side_shift !== undefined)
    assert.match(tx["side-sub"], new RegExp(`video frame ${t0.side_row[f0]} = map\\[${t0.front_row[f0]}\\] ${esc(String(meta.frame_pairing.side_shift))}`));
  else assert.match(tx["side-sub"], new RegExp(`^video frame ${t0.side_row[f0]}\\b`));
  assert.match(tx["readout3d"], new RegExp(`${esc(REF)} \\(trajectory point\\): X`));
  assert.match(tx["compare-note"], GEN && GEN.trials[first.key] ? /Model intervention, not data|Loading generated samples/ : /No generated samples/);
  assert.match(tx["recon-label"], new RegExp(`origin = ${esc(meta.viewer_frame.origin_name)}$`));
  assert.ok(tx["note3d"].includes(`default ${REF}`), "the 3D note names the default trajectory point");
  for (const v of ["front", "side"]) {
    if (t0.video) assert.ok($(v).ctx.ops.some((o) => o.op === "image"), `${v} video frame drawn`);
    else { assert.ok(!$(v).ctx.ops.some((o) => o.op === "image")); assert.ok(tx[`${v}-sub`].includes(t0.video_reason), `${v}: why there is no video`); }
  }

  // play, and rotate the 3D view while it plays
  fire("play:click"); tick(200);
  const before = frameOf();
  const gridOps = () => JSON.stringify($("view3d").ctx.ops.filter((o) => o.op === "stroke" && String(o.strokeStyle).startsWith("rgba(160,160,152,")).map((o) => o.path));
  const grid0 = gridOps();
  fire("view3d:pointerdown", { clientX: 400, clientY: 300, pointerId: 1 });
  for (let k = 1; k <= 10; k++) { fire("view3d:pointermove", { clientX: 400 + 14 * k, clientY: 300 - 4 * k }); tick(16); }
  fire("view3d:pointerup");
  tick(400);
  const grid1 = gridOps();
  assert.ok(frameOf() > before, "kept playing while rotating");
  assert.notEqual(grid1, grid0, "the drag rotated the view");
  tick(300);
  assert.equal(gridOps(), grid1, "no drift: with no drag, the grid stays where the rotation left it while frames advance");
  snap("2_playing_rotated");

  // pause and step with the keyboard
  fire("play:click");
  const f = frameOf();
  for (let k = 0; k < 3; k++) fire("window:keydown", { key: "ArrowRight" });
  tick(16);
  assert.equal(frameOf(), f + 3);
  fire("window:keydown", { key: "ArrowLeft", shiftKey: true }); tick(16);
  assert.equal(frameOf(), Math.max(0, f - 7));

  // switch quickly between two trials through the picker: the last choice wins, the camera angle is kept
  const other = meta.trials.filter((e) => e.has_3d && e.key !== first.key)[0];
  const t1 = readJSON(other.file);
  const pick = (e) => { $("trial-input").value = String(e.trial_id); fire("trial-input:input"); fire("trial-input:keydown", { key: "Enter" }); };
  pick(other); pick(first); pick(other); pick(first); pick(other);
  await settle(80);
  tx = snap("3_switched");
  assert.equal(tx["trial-input"], `Trial ${other.trial_id}`);
  assert.equal(location.hash, `#${other.key}`);
  assert.equal(frameOf(), t1.first_valid_frame);
  assert.match(tx["front-sub"], new RegExp(`video frame ${t1.front_row[t1.first_valid_frame]}\\b`));
  // the axis triad depends on the camera angle only; the view re-frames the new trial's reach
  const triad = () => JSON.stringify($("view3d").ctx.ops.filter((o) => o.op === "stroke" && ["#c2412d", "#2f8a3e", "#2a62c9"].includes(o.strokeStyle)).map((o) => o.path));
  pick(first); await settle(80); const triadA = triad();
  pick(other); await settle(80);
  assert.equal(triad(), triadA, "same camera angle after switching");

  // scrub on the timeline: the frame under the pointer
  fire("timeline:pointerdown", { clientX: 900, pointerId: 2 }); fire("timeline:pointerup"); tick(16);
  const tt = t1.time, pad = 18, tAt = tt[0] + ((900 - pad) / (1360 - 2 * pad)) * (tt[tt.length - 1] - tt[0]);
  const want = tt.reduce((best, v, k) => (Math.abs(v - tAt) < Math.abs(tt[best] - tAt) ? k : best), 0);
  assert.equal(frameOf(), want);
  snap("4_scrubbed");

  const change = (id, v) => { $(id).value = String(v); fire(`${id}:change`, { target: $(id) }); };
  const goTo = (frame) => {
    fire("window:keydown", { key: "Home" }); tick(16);
    const d = frame - frameOf();
    for (let k = 0; k < Math.abs(d); k++) fire("window:keydown", { key: d > 0 ? "ArrowRight" : "ArrowLeft" });
    tick(16);
  };
  // a hand point and frame of trial t with the given code (the trajectory point first)
  const findCode = (t, code) => {
    for (const name of [REF, ...paws.filter((n) => n !== REF)]) {
      const i = t.points3d[name].code.indexOf(code);
      if (i >= 0) return { name, i };
    }
    return null;
  };
  // a frame where a hand point is a gap: the readout gives the reason
  const gap = findCode(t1, 5);
  if (gap) {
    change("track", gap.name); goTo(gap.i);
    tx = snap("5_gap");
    assert.equal(frameOf(), gap.i);
    assert.match(tx["readout3d"], new RegExp(`Observed ${esc(gap.name)}: gap at this frame \\(${esc(meta.reconstruction.code_meaning["5"])}\\)`));
    change("track", REF); tick(16);
  }
  if (!GEN) return;

  // model samples: the first trial with samples; change the menus quickly (the last choice wins); three hands, then one
  const gkeys = Object.keys(GEN.trials).sort((x, y) => GEN.trials[x].trial_id - GEN.trials[y].trial_id);
  const g2 = meta.trials.find((e) => e.key === gkeys[0]), gi = GEN.trials[g2.key], n = GEN.n_samples, base = GEN.baseline.name;
  pick(g2); await settle(80);
  assert.match($("compare-note").textContent, /Model intervention, not data/);
  assert.equal($("option").disabled, false);
  assert.equal($("show-mode").value, "pair", "opens on one sample pair");
  assert.equal($("pair").value, "0");
  const have = GEN.changes.filter((c) => gi.changes[c.id]);
  const cA = have[Math.min(1, have.length - 1)], optsA = cA.options.filter((o) => gi.changes[cA.id][o.id]);
  const oA = optsA[Math.min(1, optsA.length - 1)];
  change("change", cA.id); change("option", optsA[0].id); change("option", optsA.at(-1).id); change("option", oA.id);
  await settle(60);
  change("show-mode", "mean"); tick(16);                         // the mean of the samples first
  assert.equal($("pair").disabled, true, "no pair to pick when the mean is shown");
  assert.ok($("compare-note").textContent.includes(`In the ${n} coral samples, ${oA.describe}`), "the note describes the chosen change");
  const hf = readJSON(gi.changes[cA.id][oA.id].file);
  const hc = hf.points3d[REF].code;                                // a step where nearly every sample has 3D
  const tOk = hc[0].findIndex((_, t) => t > 10 && hc.filter((c) => c[t] === 0).length >= 0.9 * n);
  assert.ok(tOk > 0, "a step where at least 90% of the samples have 3D");
  goTo(gi.window[0] + tOk);
  // all three hands at once (the default): observed, baseline and changed, each with its trajectory-point ring,
  // one readout line each
  const rings = (c) => $("view3d").ctx.ops.filter((o) => o.op === "stroke" && o.strokeStyle === c && o.path.length === 1 && o.path[0][3] === 9.5).length;
  const handRings = () => [rings("#5f6670") - 1, rings("#0d9488"), rings("#ef6b5b")];     // grey: minus the key's ring
  assert.deepEqual(handRings(), [1, 1, 1], "three hands: observed (grey), baseline (teal), changed (coral)");
  {
    const lines = $("readout3d").textContent.split("\n");
    assert.equal(lines.length, 3);
    assert.match(lines[0], new RegExp(`^Observed ${esc(REF)} \\(trajectory point\\): X`));
    assert.match(lines[1], new RegExp(`^${esc(base)} mean of ${n} samples, step `));
    assert.match(lines[2], new RegExp(`^${esc(oA.name)} mean of ${n} samples \\(${esc(oA.short)}\\), step `));
  }
  for (const v of ["front", "side"])
    for (const c of [COLORS_REPROJ, "#0d9488", "#ef6b5b"])
      assert.ok($(v).ctx.ops.some((o) => o.op === "stroke" && o.strokeStyle === c && o.lineWidth === 2 && o.path.length === 4), `${v}: crosses of the ${c} hand`);
  snap("5b_three_hands");
  // only the changed hand
  const toggle = (id, on) => { $(id).checked = on; fire(`${id}:change`, { target: $(id) }); };
  toggle("hand-observed", false); toggle("hand-baseline", false); tick(16);
  assert.deepEqual(handRings(), [0, 0, 1], "only the coral hand");
  assert.equal($("readout3d").textContent.split("\n").length, 1);
  fire("view3d:wheel", { deltaY: 400 }); tick(16);                 // zoom out, then Fit trial frames the trial again
  const gridBefore = gridOps();
  fire("fit-trial:click"); tick(16);
  assert.notEqual(gridOps(), gridBefore, "Fit trial zooms");
  tx = snap("6_means");
  {
    const m = new RegExp(`${esc(oA.name)} mean of ${n} samples \\(${esc(oA.short)}\\), step ${tOk}: ${esc(REF)} X .* \\(3D mean of (\\d+) samples\\)`).exec(tx["readout3d"]);
    assert.ok(m && Number(m[1]) >= 0.9 * n, `readout of the mean: ${tx["readout3d"]}`);
  }
  const thick = (c) => $("view3d").ctx.ops.filter((o) => o.op === "stroke" && o.strokeStyle === c && o.lineWidth === 2.6 && o.path.length > 10).length;
  assert.ok(thick("#ef6b5b") >= 1 && thick("#0d9488") >= 1, "thick mean paths, coral and teal");
  const ops3 = $("view3d").ctx.ops.filter((o) => o.op === "stroke");
  assert.ok(ops3.filter((o) => o.strokeStyle === "rgba(239,107,91,.14)").length >= 0.9 * n, "faint coral paths of the samples");
  assert.ok(ops3.filter((o) => o.strokeStyle === "rgba(13,148,136,.14)").length >= 0.9 * n, "faint teal paths of the samples");
  for (const v of ["front", "side"]) {
    const o2 = $(v).ctx.ops;
    assert.ok(o2.some((o) => o.op === "fill" && o.fillStyle === "#ef6b5b"), `${v}: coral sample keypoints`);
    assert.ok(o2.some((o) => o.op === "fill" && o.fillStyle === "#0d9488"), `${v}: teal sample keypoints`);
    assert.ok(o2.some((o) => o.op === "stroke" && o.strokeStyle === "#ef6b5b" && o.lineWidth === 2 && o.path.length === 4), `${v}: coral crosses (3D projected back)`);
  }
  // the hand: palm and digits of the animated sample; Follow hand zooms in and centres it
  const handOps = () => $("view3d").ctx.ops.filter((o) => (o.op === "fill" && o.fillStyle === "rgba(239,107,91,0.28)") || (o.op === "stroke" && o.strokeStyle === "rgba(239,107,91,0.3)"));
  assert.ok(handOps().length >= 4, "palm + digits drawn");
  const extent = () => {                            // diagonal of the hand's screen bounding box (centre lines and palm outline)
    const q = handOps().flatMap((o) => o.path.filter((r) => r[0] !== "Z")), xs = q.map((r) => r[1]), ys = q.map((r) => r[2]);
    return Math.hypot(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
  };
  const small = extent();
  fire("follow-hand:click"); tick(16);
  assert.equal($("follow-hand").getAttribute("aria-pressed"), "true");
  const big = extent();
  tx = snap("6b_follow_hand");
  console.log(`  hand size on screen (bounding-box diagonal): ${small.toFixed(0)} px framed on the trial, ${big.toFixed(0)} px following the hand`);
  assert.ok(big > 1.5 * small, "Follow hand zooms in on the hand");
  const refDot = $("view3d").ctx.ops.find((o) => o.op === "stroke" && o.strokeStyle === "#ef6b5b" && o.path.length === 1 && o.path[0][3] === 9.5);
  assert.ok(refDot && Math.hypot(refDot.path[0][1] - 450, refDot.path[0][2] - 280) < 60, "the hand stays near the centre");
  fire("fit-trial:click"); tick(16);
  assert.equal($("follow-hand").getAttribute("aria-pressed"), "false", "Fit trial ends following");
  // one sample pair instead of the mean: pair K + 1 = baseline sample K + 1 and the same draw with the change
  const K = Math.min(17, n - 1);
  const coral3d = () => JSON.stringify($("view3d").ctx.ops.filter((o) => o.op === "stroke" && o.strokeStyle === "#ef6b5b" && o.lineWidth === 2.6).map((o) => o.path));
  const meanPath = coral3d();
  change("show-mode", "pair"); change("pair", 0); tick(16);
  assert.equal($("pair").disabled, false);
  const pair1 = coral3d();
  change("pair", K); tick(16);
  tx = snap("6c_pair");
  assert.ok(pair1 !== meanPath && coral3d() !== pair1, "the thick coral path follows the chosen pair");
  const sampleLine = (opt, d) => {                                 // readout line of stored sample K of file d at step tOk
    const hp = d.points3d[REF], v = (f) => hp[f][K][tOk].toFixed(2);
    assert.ok(hp.X[K][tOk] !== null, `sample ${K + 1} has 3D at step ${tOk}`);
    return `${opt.name} sample ${K + 1} (${opt.short}), step ${tOk}: ${REF} X ${v("X")}  Y ${v("Y")}  Z ${v("Z")} mm` +
      ` · projected back onto its 2D: front ${v("err_front")} px, side ${v("err_side")} px`;
  };
  assert.ok(tx["readout3d"].startsWith(sampleLine(oA, hf)), `readout = stored sample ${K + 1}: ${tx["readout3d"]}`);
  assert.ok(tx["compare-note"].includes(`sample pair ${K + 1} (teal = ${base} sample ${K + 1}, coral = the same sample with ${oA.with})`));
  assert.equal($("hand-changed-text").textContent, `${cap(oA.name)} sample ${K + 1}`);
  assert.equal($("show-baseline-text").textContent, `${cap(base)} sample ${K + 1}`);
  assert.ok(tx["keypoint-note"].includes(`Teal / coral: sample pair ${K + 1} of the ${n} `));
  for (const v of ["front", "side"]) assert.ok($(v).ctx.ops.some((o) => o.op === "fill" && o.fillStyle === "#ef6b5b"), `${v}: coral keypoints of sample ${K + 1}`);
  // pair K + 1 with all three hands, following them: the camera centres on the mean of the three trajectory points
  toggle("hand-observed", true); toggle("hand-baseline", true); fire("follow-hand:click"); tick(16);
  tx = snap("6d_pair_three_hands_follow");
  assert.deepEqual(handRings(), [1, 1, 1], "three hands in pair mode");
  {
    const lines = tx["readout3d"].split("\n");
    assert.equal(lines.length, 3);
    assert.match(lines[1], new RegExp(`^${esc(base)} sample ${K + 1}, step `));
    assert.match(lines[2], new RegExp(`^${esc(oA.name)} sample ${K + 1} \\(${esc(oA.short)}\\), step `));
    const ring = (c) => $("view3d").ctx.ops.find((o) => o.op === "stroke" && o.strokeStyle === c && o.path.length === 1 && o.path[0][3] === 9.5 && o.path[0][1] > 120);
    const cs = ["#5f6670", "#0d9488", "#ef6b5b"].map((c) => ring(c).path[0]);
    const cx = cs.reduce((s, q) => s + q[1], 0) / 3, cy = cs.reduce((s, q) => s + q[2], 0) / 3;
    assert.ok(Math.hypot(cx - 450, cy - 280) < 60, `the three hands are centred (${cx.toFixed(0)}, ${cy.toFixed(0)})`);
  }
  fire("follow-hand:click"); toggle("hand-observed", false); toggle("hand-baseline", false); tick(16);
  // another change (the last one in the menu): its second option, then its last; then back to the first choice
  const cB = [...have].reverse().find((c) => c.id !== cA.id);
  if (cB) {
    const optsB = cB.options.filter((o) => gi.changes[cB.id][o.id]), oB = optsB[Math.min(1, optsB.length - 1)];
    change("change", cB.id); change("option", oB.id); await settle(60);
    tx = snap("6e_other_change_pair");
    assert.ok(tx["compare-note"].includes(`In the ${n} coral samples, ${oB.describe}`));
    assert.ok(tx["compare-note"].includes(`coral = the same sample with ${oB.with}`));
    assert.equal($("hand-changed-text").textContent, `${cap(oB.name)} sample ${K + 1}`);
    assert.ok(tx["readout3d"].startsWith(sampleLine(oB, readJSON(gi.changes[cB.id][oB.id].file))), `readout = stored sample: ${tx["readout3d"]}`);
    const oL = optsB.at(-1);
    change("option", oL.id); await settle(60);
    assert.ok($("compare-note").textContent.includes(oL.describe));
    assert.equal($("hand-changed-text").textContent, `${cap(oL.name)} sample ${K + 1}`);
    change("change", cA.id); change("option", oA.id); await settle(60);
    assert.ok($("compare-note").textContent.includes(oA.describe));
  }
  // the next trial with samples keeps the selection; a trial without samples falls back to the observed hand
  const g59 = meta.trials.find((e) => e.key === (gkeys[1] || gkeys[0]));
  pick(g59); await settle(80);
  tx = snap("7_pair_second_trial");
  assert.ok(tx["compare-note"].includes(oA.describe) && tx["compare-note"].includes(`sample pair ${K + 1}`));
  assert.equal($("pair").value, String(K), "the pair choice is kept across trials");
  assert.match(tx["readout3d"], new RegExp(`${esc(oA.name)} sample ${K + 1}|${esc(REF)}`));
  // the thin per-sample lines can be hidden; the thick pair stays
  $("show-cloud").checked = false; fire("show-cloud:change", { target: $("show-cloud") }); tick(16);
  assert.equal($("view3d").ctx.ops.filter((o) => o.strokeStyle === "rgba(239,107,91,.14)").length, 0, "no thin sample lines");
  assert.ok(thick("#ef6b5b") >= 1, "the thick coral line stays");
  $("show-cloud").checked = true; fire("show-cloud:change", { target: $("show-cloud") }); tick(16);
  // observed hand, default angle, following the hand near the end of the reach
  toggle("hand-observed", true); toggle("hand-changed", false);
  fire("reset-view:click"); fire("follow-hand:click");
  const t59 = readJSON(g59.file);
  const goal = [...Array(t59.n_frames).keys()].filter((i) => i <= t59.touch_index - 8 && pointValid(t59.points3d[REF], i)).pop();
  goTo(goal);
  snap("8_follow_observed");
  {                                                         // a frame where the views disagree: drawn, flagged in the readout
    const dis = findCode(t59, 4);
    if (dis) {
      const back = frameOf();
      change("track", dis.name); goTo(dis.i);
      const tx9 = snap("9_views_disagree");
      assert.equal(frameOf(), dis.i);
      assert.match(tx9["readout3d"], new RegExp(`Observed ${esc(dis.name)}.*X -?\\d.*views disagree \\(> ${meta.reconstruction.max_reproj_px} px\\), drawn anyway`));
      change("track", REF); goTo(back);
    }
  }
  assert.ok($("view3d").ctx.ops.some((o) => o.op === "fill" && o.fillStyle === "rgba(95,102,112,0.28)"), "observed palm drawn");
  // filled = seen by both cameras, hollow = one camera only; the 3D key adds 2 filled dots, 1 hollow dot and 1 ring
  {
    const i = frameOf(), sd = t59.tracks.side;
    const tracked = meta.points3d.filter((p) => p.kind === "paw");
    const nBoth = tracked.filter((p) => pointValid(t59.points3d[p.name], i)).length;
    const sideOnly = [...new Set(meta.links2d.side.flat())].filter((k) => !tracked.some((p) => p.side === k));
    const lik = (k) => sd[k].x[i] !== null;                     // the side keypoint exists at this frame
    const nSideOnly = nBoth ? sideOnly.filter(lik).length : 0;
    const arcs = (canvas, op, style, r) => $(canvas).ctx.ops.filter((o) => o.op === op && o[op === "fill" ? "fillStyle" : "strokeStyle"] === style && o.path.length === 1 && o.path[0][3] === r).length;
    assert.equal(arcs("view3d", "fill", "#5f6670", 5.5), nBoth + 2, "3D: one filled dot per point seen by both cameras");
    assert.equal(arcs("view3d", "stroke", "#5f6670", 4), nSideOnly + 1, "3D: one hollow dot per side-only point");
    assert.equal(arcs("view3d", "stroke", "#5f6670", 9.5), (pointValid(t59.points3d[REF], i) ? 1 : 0) + 1, "3D: ring on the trajectory point");
    const ink = $("side").ctx.ops.some((o) => o.op === "image") ? "#ffffff" : "#5f6670";    // dots on video are white
    const sideBoth = tracked.filter((p) => lik(p.side)).length;
    assert.equal(arcs("side", "fill", ink, 4), sideBoth, "side camera: filled = tracked in both cameras");
    assert.equal(arcs("side", "stroke", ink, 3.6), sideOnly.filter(lik).length, "side camera: hollow = side camera only");
    console.log(`  frame ${i}: 3D ${nBoth} filled + ${nSideOnly} hollow hand dots; side camera ${sideBoth} filled + ${sideOnly.filter(lik).length} hollow`);
  }
  // another path keypoint: the readout, the 3D key and the paths in the cameras follow it
  {
    const keyTexts = () => $("view3d").ctx.ops.filter((o) => o.op === "text").map((o) => o.s);
    const frontPath = () => JSON.stringify($("front").ctx.ops.filter((o) => o.op === "stroke" && o.lineWidth === 1.4).map((o) => o.path));
    assert.equal($("track").value, REF);
    const before = frontPath(), tip = paws.find((p) => p !== REF);
    change("track", tip); tick(16);
    const tx10 = snap(`10_track_${tip}`);
    assert.match(tx10["readout3d"], new RegExp(`^Observed ${esc(tip)}\\b`));
    assert.ok(keyTexts().includes(`${tip} = trajectory point`), "3D key names the trajectory point");
    assert.notEqual(frontPath(), before, `front camera path follows ${tip}`);
    change("track", REF); tick(16);
    assert.equal(frontPath(), before);
  }
  fire("follow-hand:click"); tick(16);
  const plain = meta.trials.find((e) => !GEN.trials[e.key] && e.has_3d);     // absent when only sampled trials are packed
  if (plain) {
    pick(plain); await settle(80);
    assert.match($("compare-note").textContent, /No generated samples for this trial/);
    assert.match($("readout3d").textContent, new RegExp(`^Observed ${esc(REF)}`));
    assert.equal($("option").disabled, true);
  }

  if (SNAP) {
    mkdirSync(SNAP, { recursive: true });
    const used = new Set(snaps.flatMap((s) => Object.values(s.canvases).flatMap((c) => c.ops.filter((o) => o.op === "image").map((o) => o.id))));
    const imgs = Object.fromEntries([...used].map((id) => [id, images.get(id).toString("base64")]));
    writeFileSync(`${SNAP}/snapshots.json`, JSON.stringify({ snaps, images: imgs }));
    console.log(`  wrote ${snaps.length} snapshots to ${SNAP}`);
  }
  for (const s of snaps) console.log(`  ${s.name}: ${s.text["time-readout"]} | ${s.text["readout3d"]}`);
});
