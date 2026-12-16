"""Check that a data folder follows the viewer's data format (docs/DATA_FORMAT.md), before you open or share it.

    python tools/check_data.py example_data
    python tools/check_data.py /path/to/data_folder --all-samples     # reprojection check on every sample, not 2

Python 3.7+ only, no packages. Checks the structure of every file (fields, types, lengths, names that must match
between files), the gap codes, the video packs, and that every 3D point projects back onto its 2D points at the stored
reprojection error with the stored cameras. It does not check where the data came from: that belongs to the program
that wrote the folder. Prints one PASS / FAIL line per check (with the first problems found) and exits 1 on a failure.
"""

import argparse
import json
import math
import sys
from pathlib import Path

DATA_FORMAT = "mouse-reach-3d-viewer/2"
GENERATED_FORMAT = "mouse-reach-3d-generated/2"
VIEWS = ("front", "side")
ERR_TOL = 0.05          # px: stored reprojection error vs recomputed from the stored (rounded) 3D and 2D values
CUT_TOL = 0.011         # px: errors stored with 2 decimals may sit on either side of max_reproj_px


class Checks:
    def __init__(self):
        self.order, self.problems, self.counts = [], {}, {}

    def add(self, name):
        if name not in self.problems:
            self.order.append(name)
            self.problems[name], self.counts[name] = [], 0

    def ok(self, name, cond, msg):
        """record one test of check `name`; msg (a string or a function giving one) is kept when cond is false."""
        self.add(name)
        self.counts[name] += 1
        if not cond:
            self.problems[name].append(msg() if callable(msg) else msg)
        return cond

    def report(self, show=5):
        fails = 0
        for name in self.order:
            p = self.problems[name]
            print(f"{'FAIL' if p else 'PASS'}  {name}  ({self.counts[name]} tested" + (f", {len(p)} problems)" if p else ")"))
            for m in p[:show]:
                print(f"        {m}")
            if len(p) > show:
                print(f"        ... and {len(p) - show} more")
            fails += bool(p)
        print(f"\n{len(self.order) - fails} of {len(self.order)} checks passed")
        return fails


def num(x):
    return isinstance(x, (int, float)) and not isinstance(x, bool) and math.isfinite(x)


def is_int(x):
    return isinstance(x, int) and not isinstance(x, bool)


def matrix(x, rows, cols):
    return isinstance(x, list) and len(x) == rows and all(isinstance(r, list) and len(r) == cols and all(map(num, r)) for r in x)


def box(x):
    return matrix(x, 2, 3) and all(a <= b for a, b in zip(*x))


def load(path, C, name):
    try:
        return json.loads(Path(path).read_text())
    except Exception as e:  # noqa: BLE001 - any read or parse error is a problem to report
        C.ok(name, False, f"{path}: {e}")
        return None


class Geometry:
    """viewer frame -> lab frame -> pixels, as viewer/core.js does."""

    def __init__(self, meta):
        rec, vf = meta["reconstruction"], meta["viewer_frame"]
        self.P = {v: rec["cameras"][v]["P"] for v in VIEWS}
        self.flip, self.origin = vf["flip"], vf["origin_lab"]

    def project(self, view, X, Y, Z):
        lab = [c * f + o for c, f, o in zip((X, Y, Z), self.flip, self.origin)]
        h = [r[0] * lab[0] + r[1] * lab[1] + r[2] * lab[2] + r[3] for r in self.P[view]]
        return h[0] / h[2], h[1] / h[2]


# ---------------------------------------------------------------- index.json
def check_index(meta, C, root):
    I = "index.json: fields and types"
    C.ok(I, meta.get("format") == DATA_FORMAT, f"format is {meta.get('format')!r}, expected {DATA_FORMAT!r}")
    req = ["side_lag", "reconstruction", "viewer_frame", "image", "keypoints", "links2d", "palm2d", "points3d", "links3d",
           "paw_reference", "scene", "bounds3d", "trials"]
    for k in req:
        C.ok(I, k in meta, f"missing field {k!r}")
    if any(k not in meta for k in req):
        return False
    C.ok(I, is_int(meta["side_lag"]) and meta["side_lag"] >= 0, "side_lag: a whole number >= 0")
    rec, vf, img = meta["reconstruction"], meta["viewer_frame"], meta["image"]
    C.ok(I, isinstance(rec.get("label"), str), "reconstruction.label: text")
    for v in VIEWS:
        C.ok(I, matrix(rec.get("cameras", {}).get(v, {}).get("P"), 3, 4), f"reconstruction.cameras.{v}.P: 3 x 4 numbers")
    C.ok(I, num(rec.get("max_reproj_px")) and rec["max_reproj_px"] > 0, "reconstruction.max_reproj_px: a number > 0")
    C.ok(I, rec.get("lik_thresh") is None or num(rec.get("lik_thresh")), "reconstruction.lik_thresh: a number or null")
    cm = rec.get("code_meaning", {})
    C.ok(I, all(isinstance(cm.get(c), str) for c in ("0", "4", "5")), "reconstruction.code_meaning: text for codes 0, 4, 5")
    C.ok(I, isinstance(vf.get("units"), str) and isinstance(vf.get("origin_name"), str), "viewer_frame.units, origin_name: text")
    C.ok(I, isinstance(vf.get("origin_lab"), list) and len(vf["origin_lab"]) == 3 and all(map(num, vf["origin_lab"])),
         "viewer_frame.origin_lab: 3 numbers")
    C.ok(I, isinstance(vf.get("flip"), list) and len(vf["flip"]) == 3 and all(f in (1, -1) for f in vf["flip"]),
         "viewer_frame.flip: 3 of 1 / -1")
    C.ok(I, is_int(img.get("width")) and is_int(img.get("height")) and img["width"] > 0 and img["height"] > 0,
         "image.width, image.height: whole numbers > 0")
    for k in ("keypoint_label",):
        C.ok(I, k not in meta or isinstance(meta[k], str), f"{k}: text")
    C.ok(I, "timestamps" not in meta or isinstance(meta["timestamps"].get("zero", ""), str), "timestamps.zero: text")
    if C.problems[I]:
        return False

    N = "index.json: names match between fields"
    kp = meta["keypoints"]
    for v in VIEWS:
        C.ok(N, isinstance(kp.get(v), list) and all(isinstance(k, str) for k in kp.get(v, [])) and len(set(kp.get(v, []))) == len(kp.get(v, [])),
             f"keypoints.{v}: a list of distinct names")
    kp = {v: set(kp.get(v, [])) for v in VIEWS}
    for v in VIEWS:
        for a, b in meta["links2d"].get(v, []):
            C.ok(N, a in kp[v] and b in kp[v], f"links2d.{v}: [{a}, {b}] not both in keypoints.{v}")
    for v, names in meta["palm2d"].items():
        C.ok(N, v in VIEWS and all(k in kp.get(v, ()) for k in names), f"palm2d.{v}: names not in keypoints.{v}")
    C.ok(N, "side" in meta["palm2d"] and len(meta["palm2d"]["side"]) >= 3, "palm2d.side: at least 3 names (the palm outline)")
    names = [p.get("name") for p in meta["points3d"]]
    C.ok(N, len(set(names)) == len(names), "points3d: names are distinct")
    for p in meta["points3d"]:
        C.ok(N, p.get("kind") in ("paw", "landmark"), f"points3d {p.get('name')}: kind must be 'paw' or 'landmark'")
        for v in VIEWS:
            C.ok(N, p.get(v) in kp[v], f"points3d {p.get('name')}: {v} keypoint {p.get(v)!r} not in keypoints.{v}")
    paws = [p["name"] for p in meta["points3d"] if p.get("kind") == "paw"]
    C.ok(N, meta["paw_reference"] in paws, f"paw_reference {meta['paw_reference']!r} is not a points3d entry of kind 'paw'")
    hand = set(paws) | {k for ab in meta["links2d"].get("side", []) for k in ab}
    for a, b in meta["links3d"]:
        C.ok(N, a in hand and b in hand, f"links3d: [{a}, {b}] not both hand points")
    sc = meta["scene"]
    for role in ("mouth", "spout"):
        C.ok(N, sc.get(role) is None or sc.get(role) in names, f"scene.{role}: {sc.get(role)!r} is not a points3d name")
    C.ok(N, all(isinstance(v, str) for v in sc.get("labels3d", {}).values()), "scene.labels3d: text values")
    for k, v in sc.get("labels2d", {}).items():
        C.ok(N, isinstance(v, str) and any(k in kp[w] for w in VIEWS), f"scene.labels2d: {k!r} is not a keypoint")
    C.ok(N, box(meta["bounds3d"].get("paw")), "bounds3d.paw: [[x, y, z] low, [x, y, z] high]")

    T = "index.json: trial list"
    C.ok(T, isinstance(meta["trials"], list) and len(meta["trials"]) > 0, "trials: a non-empty list")
    keys = [e.get("key") for e in meta["trials"]]
    C.ok(T, len(set(keys)) == len(keys), "trials: keys are distinct")
    for e in meta["trials"]:
        k = e.get("key")
        C.ok(T, is_int(e.get("trial_id")) and isinstance(k, str) and k and "|" not in k and "#" not in k,
             f"trial {k!r}: trial_id (whole number) and key (text without | or #)")
        C.ok(T, is_int(e.get("n_frames")) and e["n_frames"] > 0, f"trial {k}: n_frames")
        C.ok(T, isinstance(e.get("has_3d"), bool), f"trial {k}: has_3d true / false")
        C.ok(T, e.get("bounds3d") is None or box(e.get("bounds3d")), f"trial {k}: bounds3d null or [[low], [high]]")
        C.ok(T, e.get("has_3d") or isinstance(e.get("reason_3d"), str), f"trial {k}: no 3D needs reason_3d (text)")
        C.ok(T, isinstance(e.get("file"), str) and (root / e["file"]).is_file(), f"trial {k}: file {e.get('file')!r} not found")
    return not (C.problems[N] or C.problems[T])


# ---------------------------------------------------------------- trials/<key>.json
def valid2d(tr, i, thresh):
    if tr is None or tr["x"][i] is None:
        return False
    return not (tr.get("lik") and thresh is not None) or (tr["lik"][i] is not None and tr["lik"][i] >= thresh)


def check_trial(meta, e, t, G, C, root):
    k, n = e["key"], e["n_frames"]
    S = "trials: fields, lengths and frame indices"
    for f in ("time", "front_row", "side_row", "events", "tracks", "points3d", "first_valid_frame", "lift_index",
              "touch_index", "model_window"):
        C.ok(S, f in t, f"{k}: missing field {f!r}")
    if C.problems[S] and any(f not in t for f in ("time", "tracks", "points3d")):
        return
    C.ok(S, t.get("key") == k and t.get("trial_id") == e["trial_id"], f"{k}: key / trial_id differ from index.json")
    C.ok(S, t.get("n_frames", n) == n and len(t["time"]) == n, f"{k}: n_frames and len(time) must equal index n_frames {n}")
    C.ok(S, all(map(num, t["time"])) and all(b >= a for a, b in zip(t["time"], t["time"][1:])), f"{k}: time: numbers, never decreasing")
    for f in ("front_row", "side_row"):
        C.ok(S, isinstance(t.get(f), list) and len(t[f]) == n and all(map(is_int, t[f])), f"{k}: {f}: {n} whole numbers")
    inside = lambda i: is_int(i) and 0 <= i < n          # noqa: E731
    for f in ("first_valid_frame", "lift_index", "touch_index"):
        C.ok(S, inside(t.get(f)), f"{k}: {f} must be a frame index 0..{n - 1}")
    mw = t.get("model_window")
    C.ok(S, isinstance(mw, list) and len(mw) == 2 and inside(mw[0]) and inside(mw[1]) and mw[0] <= mw[1], f"{k}: model_window [first, last]")
    for ev in t.get("events", []):
        C.ok(S, isinstance(ev.get("name"), str) and inside(ev.get("frame")), f"{k}: event {ev}: name and frame index")

    K = "trials: 2D tracks"
    thresh = meta["reconstruction"].get("lik_thresh")
    for v in VIEWS:
        for kp in meta["keypoints"][v]:
            tr = t["tracks"].get(v, {}).get(kp)
            if not C.ok(K, tr is not None, f"{k}: tracks.{v}.{kp} missing"):
                continue
            ok = all(isinstance(tr.get(c), list) and len(tr[c]) == n for c in ("x", "y"))
            ok = ok and all((x is None) == (y is None) and (x is None or (num(x) and num(y))) for x, y in zip(tr["x"], tr["y"]))
            ok = ok and ("lik" not in tr or (len(tr["lik"]) == n and all(q is None or num(q) for q in tr["lik"])))
            C.ok(K, ok, f"{k}: tracks.{v}.{kp}: x, y (and lik) of {n} numbers or null, null together")

    D = "trials: 3D points and gap codes"
    R = "trials: 3D projects back at the stored error"
    max_px, paws = meta["reconstruction"]["max_reproj_px"], {p["name"] for p in meta["points3d"] if p["kind"] == "paw"}
    lo, hi = [math.inf] * 3, [-math.inf] * 3
    for p in meta["points3d"]:
        pt = t["points3d"].get(p["name"])
        if not C.ok(D, pt is not None, f"{k}: points3d.{p['name']} missing"):
            continue
        if not C.ok(D, all(isinstance(pt.get(f), list) and len(pt[f]) == n for f in ("X", "Y", "Z", "code", "err_front", "err_side")),
                    f"{k}: points3d.{p['name']}: X, Y, Z, code, err_front, err_side of {n} values"):
            continue
        tf, ts = t["tracks"]["front"].get(p["front"]), t["tracks"]["side"].get(p["side"])
        for i in range(n):
            c = pt["code"][i]
            xyz, errs = (pt["X"][i], pt["Y"][i], pt["Z"][i]), (pt["err_front"][i], pt["err_side"][i])
            missing = not (valid2d(tf, i, thresh) and valid2d(ts, i, thresh))
            if not C.ok(D, c in (0, 4, 5), f"{k} {p['name']} frame {i}: code {c!r} (must be 0, 4 or 5)"):
                continue
            C.ok(D, (c == 5) == missing, lambda: f"{k} {p['name']} frame {i}: code {c}, but a 2D point is {'missing' if missing else 'there'}")
            C.ok(D, all(q is None for q in xyz + errs) if c == 5 else all(map(num, xyz + errs)),
                 f"{k} {p['name']} frame {i}: code {c} needs X, Y, Z, errors {'null' if c == 5 else 'numbers'}")
            if c == 5 or not all(map(num, xyz + errs)):
                continue
            if p["name"] in paws:
                lo, hi = [min(a, b) for a, b in zip(lo, xyz)], [max(a, b) for a, b in zip(hi, xyz)]
            for v, tr, err in (("front", tf, errs[0]), ("side", ts, errs[1])):
                u, w = G.project(v, *xyz)
                d = math.hypot(u - tr["x"][i], w - tr["y"][i])
                C.ok(R, abs(d - err) <= ERR_TOL, lambda: f"{k} {p['name']} frame {i} {v}: stored error {err} px, recomputed {d:.3f} px")
            far = max(errs) > max_px
            C.ok(D, (c == 4) == far or abs(max(errs) - max_px) <= CUT_TOL,
                 lambda: f"{k} {p['name']} frame {i}: code {c} but largest error {max(errs)} px (limit {max_px})")
    ref = t["points3d"].get(meta["paw_reference"])
    if ref and isinstance(ref.get("code"), list) and len(ref["code"]) == n:
        has = any(c != 5 for c in ref["code"])
        C.ok(D, e["has_3d"] == has, f"{k}: index has_3d {e['has_3d']} but the trajectory point has 3D: {has}")
        C.ok(D, not has or ref["code"][t["first_valid_frame"]] != 5, f"{k}: first_valid_frame {t['first_valid_frame']} has no 3D")
        C.ok(D, "n_valid_3d" not in e or e["n_valid_3d"] == sum(c != 5 for c in ref["code"]), f"{k}: index n_valid_3d differs")
    if e.get("bounds3d") and math.isfinite(lo[0]):
        C.ok(D, all(b0 - 1e-3 <= a and b <= b1 + 1e-3 for a, b, b0, b1 in zip(lo, hi, *e["bounds3d"])),
             f"{k}: index bounds3d {e['bounds3d']} does not hold every hand point ({lo}, {hi})")

    V = "trials: video packs (one JPEG per frame)"
    vid = t.get("video")
    if vid is None:
        C.ok(V, isinstance(t.get("video_reason"), str), f"{k}: video null needs video_reason (text)")
        return
    for v in VIEWS:
        q = vid.get(v)
        if not C.ok(V, q is not None and isinstance(q.get("file"), str) and isinstance(q.get("offsets"), list), f"{k}: video.{v}: file and offsets"):
            continue
        path = root / q["file"]
        if not C.ok(V, path.is_file(), f"{k}: video file {q['file']} not found"):
            continue
        blob, off = path.read_bytes(), q["offsets"]
        ok = len(off) == n + 1 and off[0] == 0 and off[-1] == len(blob) and all(map(is_int, off)) and all(b > a for a, b in zip(off, off[1:]))
        if C.ok(V, ok, f"{k}: video.{v}.offsets: {n + 1} increasing byte offsets from 0 to the file size {len(blob)}"):
            bad = [i for i, (a, b) in enumerate(zip(off, off[1:])) if blob[a:a + 2] != b"\xff\xd8" or blob[b - 2:b] != b"\xff\xd9"]
            C.ok(V, not bad, f"{k}: video.{v}: frames {bad[:5]} are not one whole JPEG each")


# ---------------------------------------------------------------- generated/
def check_generated(meta, gen, C, root, all_samples):
    I = "generated/index.json: fields, labels and file map"
    C.ok(I, gen.get("format") == GENERATED_FORMAT, f"format is {gen.get('format')!r}, expected {GENERATED_FORMAT!r}")
    for f in ("model", "n_samples", "initial_observed_steps", "reconstruction", "keypoints2d", "points3d", "baseline", "changes", "trials"):
        C.ok(I, f in gen, f"missing field {f!r}")
    if C.problems[I]:
        return
    C.ok(I, isinstance(gen["model"], str), "model: text")
    C.ok(I, is_int(gen["n_samples"]) and gen["n_samples"] > 0, "n_samples: a whole number > 0")
    C.ok(I, is_int(gen["initial_observed_steps"]) and gen["initial_observed_steps"] >= 0, "initial_observed_steps: a whole number >= 0")
    C.ok(I, num(gen["reconstruction"].get("max_reproj_px")), "reconstruction.max_reproj_px: a number")
    C.ok(I, gen.get("side_lag", meta["side_lag"]) == meta["side_lag"], f"side_lag {gen.get('side_lag')} differs from index.json {meta['side_lag']}")
    for v in VIEWS:
        C.ok(I, all(k in meta["keypoints"][v] for k in gen["keypoints2d"].get(v, [])), f"keypoints2d.{v}: names not in index keypoints.{v}")
    paws = {p["name"] for p in meta["points3d"] if p["kind"] == "paw"}
    C.ok(I, gen["points3d"] and all(p in paws for p in gen["points3d"]), "points3d: hand points (kind 'paw') of index.json")
    C.ok(I, meta["paw_reference"] in gen["points3d"], "points3d must include index paw_reference")
    C.ok(I, isinstance(gen["baseline"].get("name"), str), "baseline.name: text")
    C.ok(I, all(isinstance(gen.get("menus", {}).get(m, ""), str) for m in ("change", "option")), "menus.change, menus.option: text")
    ids, opts = [c.get("id") for c in gen["changes"]], {}
    C.ok(I, len(ids) > 0 and len(set(ids)) == len(ids) and all(isinstance(i, str) and "|" not in i for i in ids),
         "changes: a non-empty list of distinct ids (text without |)")
    for c in gen["changes"]:
        C.ok(I, isinstance(c.get("menu"), str), f"change {c.get('id')}: menu (text)")
        oids = [o.get("id") for o in c.get("options", [])]
        C.ok(I, oids and len(set(oids)) == len(oids) and all(isinstance(i, str) and "|" not in i for i in oids),
             f"change {c.get('id')}: options with distinct ids (text without |)")
        for o in c.get("options", []):
            C.ok(I, all(isinstance(o.get(f), str) for f in ("menu", "name", "short", "with", "describe")),
                 f"change {c.get('id')} option {o.get('id')}: menu, name, short, with, describe (text)")
        opts[c.get("id")] = set(oids)
    trials = {e["key"]: e for e in meta["trials"]}
    files = []                                              # (trial key, label, path)
    for key, g in gen["trials"].items():
        if not C.ok(I, key in trials, f"trial {key}: not in index.json"):
            continue
        e = trials[key]
        C.ok(I, g.get("trial_id") == e["trial_id"], f"trial {key}: trial_id differs from index.json")
        w, ns = g.get("window"), g.get("n_steps")
        C.ok(I, is_int(ns) and isinstance(w, list) and len(w) == 2 and all(map(is_int, w)) and w[1] - w[0] + 1 == ns
             and 0 <= w[0] and w[1] < e["n_frames"], f"trial {key}: window [first, last] frame of {ns} steps inside the trial")
        refs = [("baseline", g.get("baseline"))] + [(f"{cid}/{oid}", f) for cid, d in g.get("changes", {}).items() for oid, f in d.items()]
        for cid, d in g.get("changes", {}).items():
            C.ok(I, cid in opts and set(d) <= opts[cid], f"trial {key}: change {cid} options {sorted(d)} not all defined in changes")
        for label, f in refs:
            ok = isinstance(f, dict) and isinstance(f.get("file"), str) and (root / f["file"]).is_file()
            ok = ok and (f.get("fraction_valid_3d") is None or num(f["fraction_valid_3d"]))
            if C.ok(I, ok, f"trial {key} {label}: file not found, or fraction_valid_3d not a number"):
                files.append((key, label, f["file"]))
    if C.problems[I]:
        return

    S = "generated samples: fields and shapes"
    D = "generated samples: gap codes"
    R = "generated samples: 3D projects back at the stored error"
    G, N, max_px = Geometry(meta), gen["n_samples"], gen["reconstruction"]["max_reproj_px"]
    pairs = {p["name"]: p for p in meta["points3d"]}
    for key, label, path in files:
        d = load(root / path, C, S)
        if d is None:
            continue
        T = gen["trials"][key]["n_steps"]
        if not C.ok(S, d.get("n_samples") == N and d.get("n_steps") == T, f"{path}: n_samples {d.get('n_samples')} / n_steps {d.get('n_steps')}, expected {N} / {T}"):
            continue
        shaped = lambda a: isinstance(a, list) and len(a) == N and all(isinstance(r, list) and len(r) == T for r in a)   # noqa: E731
        t2 = d.get("tracks2d", {})
        for v in VIEWS:
            for kp in gen["keypoints2d"].get(v, []):
                q = t2.get(v, {}).get(kp)
                C.ok(S, q is not None and shaped(q.get("x")) and shaped(q.get("y")), f"{path}: tracks2d.{v}.{kp}: x, y of {N} x {T}")
        p3 = d.get("points3d", {})
        for name in gen["points3d"]:
            pt = p3.get(name)
            C.ok(S, pt is not None and all(shaped(pt.get(f)) for f in ("X", "Y", "Z", "code", "err_front", "err_side")),
                 f"{path}: points3d.{name}: X, Y, Z, code, err_front, err_side of {N} x {T}")
        if C.problems[S]:
            continue
        ks = range(N) if all_samples else sorted({0, N - 1})
        for name in gen["points3d"]:
            pt, fk, sk = p3[name], pairs[name]["front"], pairs[name]["side"]
            qf, qs = t2.get("front", {}).get(fk), t2.get("side", {}).get(sk)
            for k in range(N):
                for s in range(T):
                    c = pt["code"][k][s]
                    xyz, errs = (pt["X"][k][s], pt["Y"][k][s], pt["Z"][k][s]), (pt["err_front"][k][s], pt["err_side"][k][s])
                    if not C.ok(D, c in (0, 4, 5) and ((c == 5) == (xyz[0] is None)), f"{path} {name} sample {k} step {s}: code {c} vs X {xyz[0]}"):
                        continue
                    if qf is not None and qs is not None:
                        missing = qf["x"][k][s] is None or qs["x"][k][s] is None
                        C.ok(D, (c == 5) == missing, lambda: f"{path} {name} sample {k} step {s}: code {c}, a 2D point {'missing' if missing else 'there'}")
                    if c == 5 or k not in ks or qf is None or qs is None:
                        continue
                    for v, q, err in (("front", qf, errs[0]), ("side", qs, errs[1])):
                        u, w = G.project(v, *xyz)
                        dd = math.hypot(u - q["x"][k][s], w - q["y"][k][s])
                        C.ok(R, abs(dd - err) <= ERR_TOL, lambda: f"{path} {name} sample {k} step {s} {v}: stored {err} px, recomputed {dd:.3f} px")
                    C.ok(D, (c == 4) == (max(errs) > max_px) or abs(max(errs) - max_px) <= CUT_TOL,
                         lambda: f"{path} {name} sample {k} step {s}: code {c} but largest error {max(errs)} px")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("folder", type=Path, help="the data folder (holds index.json)")
    ap.add_argument("--all-samples", action="store_true", help="reprojection check on every sample (default: first and last)")
    a = ap.parse_args()
    root, C = a.folder, Checks()
    meta = load(root / "index.json", C, "index.json: fields and types")
    if meta is not None and check_index(meta, C, root):
        G = Geometry(meta)
        for e in meta["trials"]:
            t = load(root / e["file"], C, "trials: fields, lengths and frame indices")
            if t is not None:
                check_trial(meta, e, t, G, C, root)
        gpath = root / "generated" / "index.json"
        if gpath.exists():
            gen = load(gpath, C, "generated/index.json: fields, labels and file map")
            if gen is not None:
                check_generated(meta, gen, C, root, a.all_samples)
        else:
            print("no generated/index.json: no model samples to check")
    return 1 if C.report() else 0


if __name__ == "__main__":
    sys.exit(main())
