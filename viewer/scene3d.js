// 3D scene for the viewer (no DOM): orbit camera, scene primitives in viewer coordinates (mm), screen projection.
// Viewer frame: +X right in the front image, +Y up, +Z toward the front camera; origin = meta.viewer_frame.origin_name.
// The schematic mouse and spout are placed from the 3D points that meta.scene names (mouth, spout).

import { clamp, handLayout, handPoints, pointValid, point3, trackValid, validRuns } from "./core.js";

const DEG = Math.PI / 180;
export const FOV = 38 * DEG;

// ---------------------------------------------------------------- orbit camera (independent of the playback clock)
// camera looking at target from the given angles, as close as possible with every corner inside 90% x 86% of a canvas
// of the given aspect (width / height)
function fitCorners(corners, target, aspect, yaw, pitch) {
  const v = { yaw, pitch, dist: 50, target, home: null };
  const h = 1000, w = aspect * h;
  const fits = (dist) => {
    const B = basis({ ...v, dist });
    return corners.every((c) => { const s = toScreen(B, c, w, h); return s.z > 1 && Math.abs(s.x - w / 2) < 0.45 * w && Math.abs(s.y - h / 2) < 0.43 * h; });
  };
  let a = 5, b = 400;
  for (let k = 0; k < 40; k++) { const m = (a + b) / 2; if (fits(m)) b = m; else a = m; }
  return { ...v, dist: b };
}
const boxCorners = (lo, hi) => { const c = []; for (const x of [lo[0], hi[0]]) for (const y of [lo[1], hi[1]]) for (const z of [lo[2], hi[2]]) c.push([x, y, z]); return c; };

// default camera: from the reaching paw's side (+X, where the side camera is), turned a little toward the front and
// slightly above, fitted to the paw extent with room for the landmarks above it
export const DEFAULT_YAW = 62 * DEG, DEFAULT_PITCH = 14 * DEG;
export function defaultView(bounds, aspect = 1.6) {
  const [lo, hi] = bounds;
  const target = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2 + 2, (lo[2] + hi[2]) / 2];
  return fitCorners(boxCorners(lo.map((v) => v - 3), [hi[0] + 3, hi[1] + 9, hi[2] + 3]), target, aspect, DEFAULT_YAW, DEFAULT_PITCH);
}

// zoom to a paw extent (e.g. one trial's) with a 2 mm margin, keeping the given view's angles
export function fitView(bounds, aspect, view) {
  const [lo, hi] = bounds, pad = 2;
  const target = [0, 1, 2].map((k) => (lo[k] + hi[k]) / 2);
  return fitCorners(boxCorners(lo.map((v) => v - pad), hi.map((v) => v + pad)), target, aspect, view.yaw, view.pitch);
}

export const rotate = (v, dx, dy) => ({ ...v, yaw: v.yaw - dx * 0.008, pitch: clamp(v.pitch + dy * 0.008, -85 * DEG, 85 * DEG) });
export const zoom = (v, factor) => ({ ...v, dist: clamp(v.dist * factor, 5, 400) });

export function eyeOf(v) {
  const c = Math.cos(v.pitch);
  return [v.target[0] + v.dist * Math.sin(v.yaw) * c, v.target[1] + v.dist * Math.sin(v.pitch), v.target[2] + v.dist * Math.cos(v.yaw) * c];
}

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a) => { const l = Math.hypot(...a); return [a[0] / l, a[1] / l, a[2] / l]; };

export function basis(v) {
  const eye = eyeOf(v);
  const f = norm(sub(v.target, eye));
  const r = norm(cross(f, [0, 1, 0]));
  const u = cross(r, f);
  return { eye, f, r, u };
}

// screen position (px, y down) and depth along the view direction
export function toScreen(B, p, w, h) {
  const d = sub(p, B.eye);
  const z = dot(d, B.f);
  const F = h / 2 / Math.tan(FOV / 2);
  return { x: w / 2 + (F * dot(d, B.r)) / z, y: h / 2 - (F * dot(d, B.u)) / z, z };
}

// ---------------------------------------------------------------- scene in viewer coordinates
// opts: { frame, trail (frames), observed, head (schematic mouse + spout tube), colors, bounds (paw extent: floor height and
//         grid centre), track (the hand point whose paths, trail and ring are drawn; default meta.paw_reference),
//         animate (a hand name or a list of them; 'observed' in it draws the observed hand),
//         gen ({ sets: [{ data (sample k or the mean, a one-sample file), all?, color, faint, animate }], window } | null) }
export const GRID_RGB = "160,160,152";       // floor grid colour (alpha fades with distance)
export const MARK_EVERY = 10;                  // dots along the paths every 10 frames (time ticks)

export function buildScene(meta, trial, opts) {
  const C = opts.colors, prims = [], track = opts.track ?? meta.paw_reference;   // the hand point whose paths are drawn
  const [lo, hi] = opts.bounds;
  const floor = lo[1] - 2;
  // floor: 5 mm squares around the paw, fading out with distance (no numbers; the scale is in the corner note)
  const cx = Math.round((lo[0] + hi[0]) / 10) * 5, cz = Math.round((lo[2] + hi[2]) / 10) * 5, R = 50;
  const seg = (a, b) => {
    const m = [(a[0] + b[0]) / 2, (a[2] + b[2]) / 2], d = Math.hypot(m[0] - cx, m[1] - cz);
    const alpha = 0.85 * Math.max(0, 1 - d / R) ** 1.3;
    if (alpha > 0.03) prims.push({ kind: "line", a, b, color: `rgba(${GRID_RGB},${alpha.toFixed(3)})`, width: 1, layer: -1 });
  };
  for (let u = -R; u <= R; u += 5) {
    for (let v = -R; v < R; v += 5) {
      seg([cx + u, floor, cz + v], [cx + u, floor, cz + v + 5]);
      seg([cx + v, floor, cz + u], [cx + v + 5, floor, cz + u]);
    }
  }

  const i = opts.frame;
  const pts = trial.points3d, sc = meta.scene || {};
  const mo = sc.mouth ? pts[sc.mouth] : null, wa = sc.spout ? pts[sc.spout] : null;    // landmark tracks, if named
  const label3 = (name) => ((sc.labels3d || {})[name] ?? name);
  // schematic mouse (head, ears, body) and spout tube, placed from the trial's median mouth and spout points
  if (opts.head) {
    const m = mo ? medianPoint(mo) : null, w = wa ? medianPoint(wa) : null;
    if (m) {
      const N = [m[0], m[1] + 2.5, m[2] + 2.5];                     // schematic snout tip, just above/ahead of the mouth
      const at = (d) => [N[0] + d[0], N[1] + d[1], N[2] + d[2]];
      const cran = at([0, 1.6, -12.5]);
      const parts = [
        ellipsoidPoints(at([0, -0.6, -4.2]), [3.0, 2.8, 4.8]),        // snout
        ellipsoidPoints(cran, [6.8, 5.6, 8.8]),                       // cranium
        ellipsoidPoints(at([0, -1.8, -10]), [5.8, 4.2, 7.0]),         // cheeks and jaw
        ellipsoidPoints(at([5.8, 7.2, -17.5]), [3.6, 4.6, 1.1], 40 * DEG),   // ears, turned to face forward-out
        ellipsoidPoints(at([-5.8, 7.2, -17.5]), [3.6, 4.6, 1.1], -40 * DEG),
        ellipsoidPoints(at([0, -4.5, -34]), [11.5, 10.5, 24]),        // neck and body
      ];
      prims.push({ kind: "silhouette", parts, fill: C.head, outline: C.headLine, layer: -0.8 });
      prims.push({ kind: "blob", pts: ellipsoidPoints([cran[0], cran[1] + 2.4, cran[2] + 1], [4.4, 2.4, 6], 0, 6, 10), fill: "rgba(255,255,255,.45)", layer: -0.79 });
      for (const sgn of [1, -1]) {                                    // inner ear and eye, only on the side facing the camera
        prims.push({ kind: "blob", pts: ellipsoidPoints(at([sgn * 6.0, 7.0, -17.2]), [2.3, 3.2, 0.6], sgn * 40 * DEG, 6, 10), fill: C.headInner, layer: -0.78, hideIfBehind: cran });
        prims.push({ kind: "blob", pts: ellipsoidPoints(at([sgn * 4.1, 2.4, -8.4]), [0.9, 1.15, 1.5], 0, 6, 10), fill: C.headEye, layer: -0.78, hideIfBehind: cran });
      }
    }
    if (w) {                                                           // tube comes down from above, as in both videos
      const top = [w[0], w[1] + 34 * Math.cos(12 * DEG), w[2] + 34 * Math.sin(12 * DEG)];
      // drawn over the head, or under it when the camera looks from behind the head
      prims.push({ kind: "tube", a: w, b: top, r: 0.85, color: C.tube, edge: C.tubeEdge, layer: -0.7,
                   behindLayer: -0.85, headCentre: m ? [m[0], m[1] + 4, m[2] - 10] : null });
    }
  }
  // landmarks this frame: mouth (hollow circle) and the spout tip (blue ball), with callout labels
  // each label prefers the side away from the other landmark
  const mOk = pointValid(mo, i), wOk = pointValid(wa, i);
  if (mOk) {
    prims.push({ kind: "dot", p: point3(mo, i), r: 4.2, color: C.ink, hollowCircle: true });
    prims.push({ kind: "label", p: point3(mo, i), text: label3(sc.mouth), color: C.ink, size: 13, dx: 30, dy: -24, leader: true, layer: 1, awayFrom: wOk ? point3(wa, i) : null });
  }
  if (wOk) {
    prims.push({ kind: "dot", p: point3(wa, i), r: 6, color: C.water, sphere: true });
    prims.push({ kind: "label", p: point3(wa, i), text: label3(sc.spout), color: C.ink, size: 13, dx: 30, dy: -24, leader: true, layer: 1, awayFrom: mOk ? point3(mo, i) : null });
  }
  // each animated paw (observed and each shown sample set): recent trail, floor shadow, and the hand:
  // palm, three digits (flesh, bones, joints). get(name, frame) -> [X, Y, Z] or null at a gap (tracked points);
  // side2d(name) -> side-camera pixel [u, v] at this frame or null (for the palm, knuckles and third digit)
  const layout = handLayout(meta);
  const animatePaw = (get, side2d, color) => {
    const ref = track, from = Math.max(0, i - opts.trail);
    const recent = range(from, i).map((f) => get(ref, f));
    for (const [a, b] of validRuns(recent.map(Boolean))) {
      if (b > a) prims.push({ kind: "path", pts: recent.slice(a, b + 1), color, width: 2.6 });
    }
    const q = get(ref, i);
    if (q) {
      prims.push({ kind: "line", a: q, b: [q[0], floor, q[2]], color: C.shadow, width: 1, dash: [3, 3] });
      prims.push({ kind: "dot", p: [q[0], floor, q[2]], r: 3, color: C.shadow });
    }
    const H = handPoints(meta, layout, (name) => get(name, i), side2d);
    const palm = layout.palm.map((k) => H[k]).filter(Boolean);
    const hasPalm = palm.length >= 3;
    if (hasPalm) prims.push({ kind: "palm", pts: palm, r: 0.75, color, layer: 0.1 });          // r: mm of rounding
    const bone = (a, b) => prims.push({ kind: "line", a, b, color, width: 1.8, layer: 0.2 });
    for (const chain of layout.digits) {
      const pts = chain.map((k) => H[k]);
      for (const [a, b] of validRuns(pts.map(Boolean))) {
        if (b > a) prims.push({ kind: "limb", pts: pts.slice(a, b + 1), r: 0.42, color, layer: 0.12 });   // digit ~0.85 mm thick
        for (let k = a; k < b; k++) bone(pts[k], pts[k + 1]);
      }
      if (H[layout.palm[0]] && pts[0]) bone(H[layout.palm[0]], pts[0]);
    }
    if (!hasPalm) {                                   // no palm this frame: keep the tracked joint-to-joint links
      for (const [a, b] of meta.links3d) if (H[a] && H[b] && !layout.digits.some((c) => c.includes(a) && c.includes(b))) bone(H[a], H[b]);
    }
    // hollow = side camera only; filled = seen by both cameras; extra ring = the trajectory point
    for (const k of layout.sideOnly) if (H[k]) prims.push({ kind: "dot", p: H[k], r: 4, color, hollowCircle: true, layer: 0.3 });
    for (const k of layout.tracked) {
      if (!H[k]) continue;
      if (k === ref) prims.push({ kind: "dot", p: H[k], r: 9.5, color, ringOnly: true, layer: 0.31 });
      prims.push({ kind: "dot", p: H[k], r: 5.5, color, ring: "#ffffff", layer: 0.32 });
    }
  };
  // dots along a path every MARK_EVERY frames (time ticks), at frames that are multiples of it
  const marks = (get, from, to, color) => {
    for (let f = Math.ceil(from / MARK_EVERY) * MARK_EVERY; f <= to; f += MARK_EVERY) {
      const q = get(f);
      if (q) prims.push({ kind: "dot", p: q, r: 2.4, color });
    }
  };
  if (opts.observed) {
    const ref = pts[track];
    const valid = ref.code.map((c, f) => pointValid(ref, f));
    // whole-trial path of the paw reference; only frames without a side partner break it
    for (const [a, b] of validRuns(valid)) {
      if (b > a) prims.push({ kind: "path", pts: range(a, b).map((k) => point3(ref, k)), color: C.observedPath, width: 1.8 });
    }
    marks((f) => (pointValid(ref, f) ? point3(ref, f) : null), 0, ref.code.length - 1, C.observedPath);
    const th = meta.reconstruction.lik_thresh, side = trial.tracks.side;
    if ([].concat(opts.animate ?? "observed").includes("observed")) {
      animatePaw((name, f) => (pointValid(pts[name], f) ? point3(pts[name], f) : null),
                 (k) => (trackValid(side[k], i, th) ? [side[k].x[i], side[k].y[i]] : null), C.observed);
    }
  }
  // generated samples (opts.gen): per set, sample k or the mean of its samples (set.data, a one-sample file: thick path, time dots,
  // animated hand) and, when set.all is given, every sample's path thin and faint. Step t is viewer frame window[0] + t;
  // only steps without 3D (code 5) break the paths; steps where the views disagree are drawn
  if (opts.gen) {
    const { sets, window } = opts.gen;
    for (const set of sets) {
      if (set.all) {
        const every = set.all.points3d[track];
        for (let k = 0; k < every.code.length; k++) {
          for (const [a, b] of validRuns(every.code[k].map((c, t) => samplePoint(every, k, t) !== null))) {
            if (b > a) prims.push({ kind: "path", pts: range(a, b).map((t) => samplePoint(every, k, t)), color: set.faint, width: 1, layer: -0.5 });
          }
        }
      }
      const ref = set.data.points3d[track];
      for (const [a, b] of validRuns(ref.code[0].map((c, t) => samplePoint(ref, 0, t) !== null))) {
        if (b > a) prims.push({ kind: "path", pts: range(a, b).map((t) => samplePoint(ref, 0, t)), color: set.color, width: 2.6 });
      }
      marks((f) => samplePoint(ref, 0, f - window[0]), window[0], window[1], set.color);
      if (set.animate) {
        const G = set.data.tracks2d.side, t = i - window[0];   // side 2D of this set, already paired with step t
        const side2d = (k) => {
          const g = G[k];
          if (!g || t < 0 || t >= g.x[0].length || g.x[0][t] === null || g.y[0][t] === null) return null;
          return [g.x[0][t], g.y[0][t]];
        };
        animatePaw((name, f) => samplePoint(set.data.points3d[name], 0, f - window[0]), side2d, set.color);
      }
    }
  }
  return prims;
}

// points on an ellipsoid surface (centre c, radii R), turned by rotY about the vertical axis; the viewer fills
// their screen convex hull, which is the ellipsoid's outline
export function ellipsoidPoints(c, R, rotY = 0, nLat = 9, nLon = 16) {
  const out = [], cy = Math.cos(rotY), sy = Math.sin(rotY);
  for (let a = 0; a <= nLat; a++) {
    const th = (Math.PI * a) / nLat;
    for (let b = 0; b < nLon; b++) {
      const ph = (2 * Math.PI * b) / nLon;
      const x = R[0] * Math.sin(th) * Math.cos(ph), y = R[1] * Math.cos(th), z = R[2] * Math.sin(th) * Math.sin(ph);
      out.push([c[0] + cy * x + sy * z, c[1] + y, c[2] - sy * x + cy * z]);
    }
  }
  return out;
}

// sample k of a generated set at step t: [X, Y, Z] or null (no side partner, or outside the generated steps)
export function samplePoint(pt, k, t) {
  if (!pt || t < 0 || t >= pt.code[k].length || pt.code[k][t] === 5 || pt.X[k][t] === null) return null;
  return [pt.X[k][t], pt.Y[k][t], pt.Z[k][t]];
}

export function medianPoint(pt) {
  const xs = [], ys = [], zs = [];
  pt.code.forEach((c, k) => { if (c !== 5 && pt.X[k] !== null) { xs.push(pt.X[k]); ys.push(pt.Y[k]); zs.push(pt.Z[k]); } });
  if (!xs.length) return null;
  const med = (a) => { a.sort((p, q) => p - q); return a[a.length >> 1]; };
  return [med(xs), med(ys), med(zs)];
}

const range = (a, b) => Array.from({ length: b - a + 1 }, (_, k) => a + k);

// ---------------------------------------------------------------- project and depth-sort (far first); grid stays below
export function projectScene(view, prims, w, h, near = 1) {
  const B = basis(view), out = [];
  for (const p of prims) {
    if (p.kind === "line") {
      const a = toScreen(B, p.a, w, h), b = toScreen(B, p.b, w, h);
      if (a.z > near && b.z > near) out.push({ ...p, a, b, depth: (a.z + b.z) / 2 });
    } else if (p.kind === "path" || p.kind === "blob" || p.kind === "palm" || p.kind === "limb") {
      const s = p.pts.map((q) => toScreen(B, q, w, h));
      if (!s.every((q) => q.z > near)) continue;
      const depth = s.reduce((t, q) => t + q.z, 0) / s.length;
      if (p.hideIfBehind && depth > toScreen(B, p.hideIfBehind, w, h).z) continue;   // on the far side of the head
      const F = h / 2 / Math.tan(FOV / 2);
      out.push({ ...p, s, depth, ...(p.r ? { px: (2 * p.r * F) / depth } : {}) });     // px: thickness on screen
    } else if (p.kind === "silhouette") {
      const s = p.parts.map((part) => part.map((q) => toScreen(B, q, w, h)));
      if (s.every((part) => part.every((q) => q.z > near))) out.push({ ...p, s, depth: 0 });
    } else if (p.kind === "tube") {
      const a = toScreen(B, p.a, w, h), b = toScreen(B, p.b, w, h), F = h / 2 / Math.tan(FOV / 2), depth = (a.z + b.z) / 2;
      if (!(a.z > near && b.z > near)) continue;
      const behind = p.headCentre && depth > toScreen(B, p.headCentre, w, h).z;
      out.push({ ...p, a, b, px: (2 * p.r * F) / depth, depth, layer: behind ? p.behindLayer : p.layer });
    } else {
      const s = toScreen(B, p.p, w, h);
      if (s.z <= near) continue;
      const away = p.awayFrom ? toScreen(B, p.awayFrom, w, h) : null;
      out.push({ ...p, s, depth: s.z, away: away && away.z > near ? away : null });
    }
  }
  return out.sort((p, q) => (p.layer ?? 0) - (q.layer ?? 0) || q.depth - p.depth || (p.kind === "label") - (q.kind === "label"));
}

// axis indicator: screen directions of +X, +Y, +Z
export function axisDirections(view) {
  const B = basis(view);
  return [[1, 0, 0], [0, 1, 0], [0, 0, 1]].map((a) => [dot(a, B.r), -dot(a, B.u), dot(a, B.f)]);
}
