"""Write example_data/: a small made-up data folder in the format of docs/DATA_FORMAT.md. Nothing in it is recorded.

Three trials of a fake reach, seen by two made-up cameras (front and side):
  demo-t001  video frames (drawn shapes, not a recording) and model samples; one dropped frame in the timestamps
  demo-t002  no video, model samples, a tracking gap (code 5) and a frame where the two views disagree (code 4)
  demo-t003  no video, no model samples
The model samples come from a toy model with two latents, z0 (reach extent) and z1 (reach height), 10 samples per
condition: baseline; z0 or z1 with variance x2 or x8; z0, z1 or both drawn from a wider "prior". Sample k of every
condition uses the same random draws as baseline sample k, apart from the change.

    python tools/make_example_data.py                 # -> example_data/
    python tools/make_example_data.py --out /tmp/demo

Needs numpy and Pillow. The output is the same on every run (fixed seed).
"""

import argparse
import io
import json
import shutil
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

ROOT = Path(__file__).resolve().parent.parent
W, H = 320, 240                                    # image size, px
FPS = 200.0
MAX_REPROJ_PX = 10.0
N_SAMPLES = 10
FLIP = np.array([1.0, -1.0, -1.0])                 # viewer = (lab - origin) * FLIP
ORIGIN_LAB = np.array([0.0, -4.0, 80.0])           # the spout, in the lab frame (= front camera frame), mm

FRONT_KP = ["finger1", "finger2", "tip1", "tip2", "nose", "mouth", "spout"]
SIDE_KP = ["wrist", "knuckle1", "knuckle2", "knuckle3", "finger1", "finger2", "finger3", "tip1", "tip2", "tip3",
           "nose", "mouth", "spout"]
PAW3D = ["finger1", "finger2", "tip1", "tip2"]     # hand points tracked in both cameras
LINKS_2D = {
    "front": [["finger1", "tip1"], ["finger2", "tip2"], ["finger1", "finger2"]],
    "side": [["wrist", "knuckle1"], ["wrist", "knuckle2"], ["wrist", "knuckle3"],
             ["knuckle1", "finger1"], ["finger1", "tip1"], ["knuckle2", "finger2"], ["finger2", "tip2"],
             ["knuckle3", "finger3"], ["finger3", "tip3"]],
}
PALM_2D = {"side": ["wrist", "knuckle1", "knuckle2", "knuckle3"]}
GEN_KP = {"front": PAW3D, "side": SIDE_KP[:10]}    # keypoints the toy model generates (the hand)
CODE_MEANING = {"0": "valid", "4": f"views disagree: reprojection error > {MAX_REPROJ_PX:g} px (3D drawn anyway)",
                "5": "no 3D: a 2D point is missing in one camera"}


# ---------------------------------------------------------------- made-up cameras
def cameras():
    """Front camera at the lab origin looking along +Z; side camera at +X looking back along -X (image right = +Z)."""
    f, cx, cy = 700.0, W / 2, H / 2
    K = np.array([[f, 0, cx], [0, f, cy], [0, 0, 1.0]])
    Pf = K @ np.c_[np.eye(3), np.zeros(3)]
    R = np.array([[0, 0, 1.0], [0, 1.0, 0], [-1.0, 0, 0]])     # rows: image x, image y, viewing direction (lab)
    C = np.array([90.0, 0.0, 87.0])
    Ps = K @ np.c_[R, -R @ C]
    return Pf, Ps


def to_lab(v):
    return np.asarray(v) * FLIP + ORIGIN_LAB


def to_viewer(lab):
    return (np.asarray(lab) - ORIGIN_LAB) * FLIP


def project(P, X):
    h = np.c_[X, np.ones(len(X))] @ P.T
    return h[:, :2] / h[:, 2:3]


def triangulate(Pf, Ps, uf, us):
    """DLT: one 3D point (lab) per row of front pixels uf and side pixels us."""
    out = np.empty((len(uf), 3))
    for k, (a, b) in enumerate(zip(uf, us)):
        A = np.stack([a[0] * Pf[2] - Pf[0], a[1] * Pf[2] - Pf[1], b[0] * Ps[2] - Ps[0], b[1] * Ps[2] - Ps[1]])
        X = np.linalg.svd(A)[2][-1]
        out[k] = X[:3] / X[3]
    return out


def rnd(a, nd):
    """round to nd decimals; NaN -> None (JSON null); works on nested arrays"""
    a = np.round(np.asarray(a, float), nd)
    return np.where(np.isfinite(a), a, None).tolist()


# ---------------------------------------------------------------- the fake reach
HAND = {                                                         # hand points relative to the wrist (viewer mm)
    "wrist": (0, 0, 0),
    **{f"knuckle{k}": (0.75 * x, 1.2, 2.1) for k, x in ((1, 1.2), (2, 0.0), (3, -1.2))},
    **{f"finger{k}": (x, 1.8, 3.4) for k, x in ((1, 1.2), (2, 0.0), (3, -1.2))},
    **{f"tip{k}": (1.1 * x, 2.1, 4.7) for k, x in ((1, 1.2), (2, 0.0), (3, -1.2))},
}


def min_jerk(n):
    tau = np.linspace(0, 1, n)
    return 10 * tau ** 3 - 15 * tau ** 4 + 6 * tau ** 5


def reach(n, start, end, lift=2.5):
    """finger1 path (n, 3), viewer mm: a minimum-jerk reach from start to end that arcs up by `lift` mm."""
    s = min_jerk(n)
    p = start + (end - start) * s[:, None]
    p[:, 1] += lift * np.sin(np.pi * s)
    return p, s


def hand_points(p, s):
    """every hand point (n, 3) for finger1 path p: the hand tilts up and the digits spread as the reach goes on."""
    out = {}
    for name, off in HAND.items():
        o = np.array(off, float)[None, :].repeat(len(p), 0)
        o[:, 0] *= 1 + 0.35 * s                                  # digits spread
        a = 0.5 * s                                              # tilt about X, radians
        y, z = o[:, 1] * np.cos(a) - o[:, 2] * np.sin(a), o[:, 1] * np.sin(a) + o[:, 2] * np.cos(a)
        out[name] = np.c_[o[:, 0], y, z]
    f1 = out["finger1"].copy()
    return {k: p + v - f1 for k, v in out.items()}


def landmarks(n, rng):
    """mouth, spout (3D landmarks) and the two nose points (2D only: front and side see different points)."""
    j = lambda c: np.asarray(c, float) + 0.04 * rng.standard_normal((n, 3))      # noqa: E731
    return {"mouth": j((0.1, 1.4, -5.2)), "spout": j((0, 0, 0)), "nose_front": j((0, 3.6, -3.0)),
            "nose_side": j((0.6, 3.2, -2.2))}


def smooth_noise(rng, n, width=8.0):
    """a smooth random path with sd 1 (white noise blurred by a Gaussian of `width` frames)."""
    k = np.exp(-0.5 * (np.arange(-3 * width, 3 * width + 1) / width) ** 2)
    x = np.convolve(rng.standard_normal(n + len(k)), k / k.sum(), "same")[len(k) // 2:len(k) // 2 + n]
    return x / x.std()


# ---------------------------------------------------------------- 2D -> 3D, as the real exporter does
def reconstruct(Pf, Ps, uf, us, nd3=3):
    """front / side pixels (n, 2) with NaN gaps -> rounded viewer 3D, code, reprojection errors (from the rounded values)."""
    n = len(uf)
    both = np.isfinite(uf).all(1) & np.isfinite(us).all(1)
    V = np.full((n, 3), np.nan)
    ef, es = np.full(n, np.nan), np.full(n, np.nan)
    if both.any():
        V[both] = np.round(to_viewer(triangulate(Pf, Ps, uf[both], us[both])), nd3)
        lab = to_lab(V[both])
        ef[both] = np.linalg.norm(project(Pf, lab) - uf[both], axis=1)
        es[both] = np.linalg.norm(project(Ps, lab) - us[both], axis=1)
    code = np.where(~both, 5, np.where(np.maximum(ef, es) > MAX_REPROJ_PX, 4, 0))
    return V, code, ef, es


def point_json(V, code, ef, es, nd3=3):
    return dict(X=rnd(V[..., 0], nd3), Y=rnd(V[..., 1], nd3), Z=rnd(V[..., 2], nd3), code=np.asarray(code).astype(int).tolist(),
                err_front=rnd(ef, 2), err_side=rnd(es, 2))


# ---------------------------------------------------------------- video: drawn frames, not a recording
def draw_frames(uv, view):
    """one grey JPEG per frame: a dim head shape, the spout and the hand drawn from the noise-free 2D points."""
    n = len(next(iter(uv.values())))
    grad = np.linspace(70, 105, H)[:, None].repeat(W, 1).astype(np.uint8)
    out = []
    for i in range(n):
        im = Image.fromarray(grad, "L")
        d = ImageDraw.Draw(im)
        mx, my = uv["mouth"][i]
        nx, ny = uv["nose"][i]
        cx, cy = (mx + nx) / 2, (my + ny) / 2
        d.ellipse([cx - 34, cy - 26, cx + 34, cy + 30], fill=55)                       # head
        sx, sy = uv["spout"][i]
        d.rectangle([sx - 3, 0, sx + 3, sy], fill=150)                                 # spout tube from above
        for a, b in LINKS_2D[view]:
            if a in uv and b in uv:
                d.line([tuple(uv[a][i]), tuple(uv[b][i])], fill=200, width=3)
        for k in GEN_KP[view]:
            x, y = uv[k][i]
            d.ellipse([x - 3, y - 3, x + 3, y + 3], fill=225)
        out.append(im.filter(ImageFilter.GaussianBlur(0.8)))
    return out


def jpeg_pack(frames, quality=55):
    buf, offsets = io.BytesIO(), [0]
    for im in frames:
        im.save(buf, "JPEG", quality=quality)
        offsets.append(buf.tell())
    return buf.getvalue(), offsets


# ---------------------------------------------------------------- one trial
TRIALS = [
    dict(trial_id=1, n=50, start=(3.0, -9.5, -15.0), end=(-0.4, -0.8, 1.2), lift=2.5, video=True, samples=True,
         pos_group=1, split="train", dropped_frame=25),
    dict(trial_id=2, n=44, start=(2.2, -8.8, -13.5), end=(0.3, -1.2, 1.6), lift=1.8, video=False, samples=True,
         pos_group=2, split="test", gap=("side", "finger2", 18, 20), disagree=("front", "tip1", 30, 25.0)),
    dict(trial_id=3, n=47, start=(3.4, -10.0, -16.0), end=(-0.8, -0.5, 0.8), lift=3.0, video=False, samples=False,
         pos_group=1, split="test"),
]


def observed_trial(cfg, Pf, Ps, rng, out):
    n = cfg["n"]
    p, s = reach(n, np.array(cfg["start"]), np.array(cfg["end"]), cfg["lift"])
    pts3 = {**hand_points(p, s), **landmarks(n, rng)}
    true2d = {"front": {}, "side": {}}
    for view, P, names in (("front", Pf, FRONT_KP), ("side", Ps, SIDE_KP)):
        for k in names:
            src = f"nose_{view}" if k == "nose" else k
            true2d[view][k] = project(P, to_lab(pts3[src]))
    uv = {v: {k: np.round(q + 0.35 * rng.standard_normal(q.shape), 2) for k, q in d.items()} for v, d in true2d.items()}
    if "gap" in cfg:                                             # tracking gap: no 2D point -> code 5
        v, k, a, b = cfg["gap"]
        uv[v][k][a:b + 1] = np.nan
    if "disagree" in cfg:                                        # one 2D point far off -> views disagree, code 4
        v, k, i, dy = cfg["disagree"]                            # vertical: both cameras see height, so it cannot
        uv[v][k][i, 1] += dy                                     # be absorbed by the 3D point (as a sideways shift can)
    tracks = {v: {k: dict(x=rnd(q[:, 0], 2), y=rnd(q[:, 1], 2)) for k, q in d.items()} for v, d in uv.items()}
    points = {}
    for name in PAW3D + ["mouth", "spout"]:
        points[name] = reconstruct(Pf, Ps, uv["front"][name], uv["side"][name])
    paw = np.concatenate([points[k][0] for k in PAW3D])
    paw = paw[np.isfinite(paw).all(1)]
    ref_ok = points["finger1"][1] != 5
    dt = 1 / FPS
    time = np.arange(n) * dt
    if cfg.get("dropped_frame"):                                 # a frame the camera dropped: the clock keeps the gap
        time[cfg["dropped_frame"]:] += dt
    key = f"demo-t{cfg['trial_id']:03d}"
    front_row = (1000 * cfg["trial_id"] + np.arange(n)).tolist()
    rec = dict(trial_id=cfg["trial_id"], key=key, n_frames=n, lift_index=0, touch_index=n - 1, model_window=[0, n - 1],
               first_valid_frame=int(np.flatnonzero(ref_ok)[0]), front_row=front_row, side_row=[r + 2 for r in front_row],
               time=rnd(time, 6),
               events=[dict(name="lift", frame=0), dict(name="digits open", frame=int(0.7 * n)), dict(name="touch", frame=n - 1)],
               tracks=tracks, points3d={k: point_json(*v) for k, v in points.items()}, reason_3d=None)
    if cfg["video"]:
        rec["video"] = {}
        for view in ("front", "side"):
            data, offsets = jpeg_pack(draw_frames(true2d[view], view))
            name = f"video/{key}_{view}.bin"
            (out / name).write_bytes(data)
            rec["video"][view] = dict(file=name, offsets=offsets, width=W, height=H)
        rec["video_reason"] = None
    else:
        rec["video"], rec["video_reason"] = None, "no video frames for this trial (example data)"
    (out / f"trials/{key}.json").write_text(json.dumps(rec, separators=(",", ":")))
    entry = dict(trial_id=cfg["trial_id"], key=key, session="example", pos_group=cfg["pos_group"], split=cfg["split"],
                 n_frames=n, has_3d=bool(ref_ok.any()), n_valid_3d=int(ref_ok.sum()), reason_3d=None,
                 bounds3d=[paw.min(0).round(3).tolist(), paw.max(0).round(3).tolist()], has_video=cfg["video"],
                 file=f"trials/{key}.json")
    return entry, dict(p=p, s=s, uv=uv, pts3=pts3, key=key)


# ---------------------------------------------------------------- toy model samples
def toy_samples(obs, Pf, Ps, seed):
    """{condition: (2D dict, 3D dict, fraction valid)} for one trial. Latent z_j of sample k: a smooth path; the hand
    moves by w(t) (1.0 z0 along the reach + 0.6 z1 up), w largest mid-reach; every condition reuses the draws of
    baseline sample k."""
    rng = np.random.default_rng(seed)
    p, s, n = obs["p"], obs["s"], len(obs["p"])
    e_reach = (p[-1] - p[0]) / np.linalg.norm(p[-1] - p[0])
    e_up = np.array([0, 1.0, 0]) - e_reach[1] * e_reach
    e_up /= np.linalg.norm(e_up)
    z = np.stack([[smooth_noise(rng, n) for _ in range(2)] for _ in range(N_SAMPLES)])          # (N, 2, T)
    zp = np.stack([[2.5 * smooth_noise(rng, n) for _ in range(2)] for _ in range(N_SAMPLES)])   # wider "prior"
    noise = {v: {k: 0.3 * rng.standard_normal((N_SAMPLES, n, 2)) for k in GEN_KP[v]} for v in GEN_KP}
    noise["side"]["tip2"][3, 25] += (0.0, 30.0)                  # one far-off 2D point (vertical): views disagree (code 4)
    conds = {"base": z}
    for m in (2, 8):
        for j in (0, 1):
            zz = z.copy()
            zz[:, j] *= np.sqrt(m)
            conds[f"m{m}_z{j}"] = zz
    for j, name in ((0, "prior_z0"), (1, "prior_z1"), (None, "prior_all")):
        zz = z.copy()
        if j is None:
            zz = zp.copy()
        else:
            zz[:, j] = zp[:, j]
        conds[name] = zz
    out = {}
    for cond, zz in conds.items():
        w = np.sin(np.pi * s) ** 0.7 + 0.3 * s                   # 0 at lift, largest mid-reach, some spread at touch
        dev = w[None, :, None] * (1.0 * zz[:, 0, :, None] * e_reach + 0.6 * zz[:, 1, :, None] * e_up)     # (N, T, 3)
        t2d = {v: {} for v in GEN_KP}
        for k in range(N_SAMPLES):
            pk = p + dev[k]
            hp = hand_points(pk, s)
            for v, P in (("front", Pf), ("side", Ps)):
                for kp in GEN_KP[v]:
                    t2d[v].setdefault(kp, np.empty((N_SAMPLES, n, 2)))[k] = project(P, to_lab(hp[kp])) + noise[v][kp][k]
        for v in GEN_KP:                                         # the first 2 steps are the observed frames
            for kp in GEN_KP[v]:
                t2d[v][kp][:, :2] = obs["uv"][v][kp][None, :2]
                t2d[v][kp] = np.round(t2d[v][kp], 1)
        tracks2d = {v: {kp: dict(x=rnd(q[..., 0], 1), y=rnd(q[..., 1], 1)) for kp, q in d.items()} for v, d in t2d.items()}
        points3d, valid = {}, None
        for name in PAW3D:
            res = [reconstruct(Pf, Ps, t2d["front"][name][k], t2d["side"][name][k], nd3=2) for k in range(N_SAMPLES)]
            V, code, ef, es = (np.stack([r[i] for r in res]) for i in range(4))
            points3d[name] = point_json(V, code, ef, es, nd3=2)
            if name == "finger1":
                valid = float(np.mean(code == 0))
        out[cond] = (tracks2d, points3d, valid)
    return out


CHANGES = [
    dict(id=f"m{m}", menu=f"variance ×{m}", options=[
        dict(id=str(j), menu=f"z{j}", name="higher-variance", short=f"z{j} variance ×{m}", **{"with": f"z{j}'s variance ×{m}"},
             describe=(f"z{j} ({what}) is multiplied by √{m} (variance ×{m}); the other latent and the sampling "
                       "noise are those of the teal sample with the same number."))
        for j, what in ((0, "reach extent"), (1, "reach height"))])
    for m in (2, 8)
] + [dict(id="prior", menu="z from the prior", options=[
    dict(id="0", menu="z0", name="prior-z0", short="z0 from the prior", **{"with": "z0 from the prior"},
         describe="z0's whole path is a new draw from a wider prior; z1 and the sampling noise are those of the teal sample "
                  "with the same number."),
    dict(id="1", menu="z1", name="prior-z1", short="z1 from the prior", **{"with": "z1 from the prior"},
         describe="z1's whole path is a new draw from a wider prior; z0 and the sampling noise are those of the teal sample "
                  "with the same number."),
    dict(id="all", menu="all latents", name="all-prior", short="every latent from the prior", **{"with": "every latent from the prior"},
         describe="every latent's whole path is a new draw from a wider prior; the sampling noise is that of the teal sample "
                  "with the same number."),
])]
COND_FILE = {("m2", "0"): "m2_z0", ("m2", "1"): "m2_z1", ("m8", "0"): "m8_z0", ("m8", "1"): "m8_z1",
             ("prior", "0"): "prior_z0", ("prior", "1"): "prior_z1", ("prior", "all"): "prior_all"}


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--out", type=Path, default=ROOT / "example_data")
    a = ap.parse_args()
    out = a.out
    if out.exists():
        shutil.rmtree(out)
    for sub in ("trials", "video", "generated"):
        (out / sub).mkdir(parents=True)
    rng = np.random.default_rng(7)
    Pf, Ps = cameras()
    entries, gen_trials = [], {}
    for cfg in TRIALS:
        entry, obs = observed_trial(cfg, Pf, Ps, rng, out)
        entries.append(entry)
        if not cfg["samples"]:
            continue
        samples = toy_samples(obs, Pf, Ps, seed=100 + cfg["trial_id"])
        key, n = obs["key"], cfg["n"]

        def write(cond):
            t2, p3, valid = samples[cond]
            path = f"generated/{key}_{cond}.json"
            (out / path).write_text(json.dumps(dict(key=key, condition=cond, n_samples=N_SAMPLES, n_steps=n, tracks2d=t2,
                                                    points3d=p3), separators=(",", ":")))
            return dict(file=path, fraction_valid_3d=round(valid, 4))

        changes = {}
        for (cid, oid), cond in COND_FILE.items():
            changes.setdefault(cid, {})[oid] = write(cond)
        gen_trials[key] = dict(trial_id=cfg["trial_id"], n_steps=n, window=[0, n - 1], baseline=write("base"), changes=changes)
    paw = np.array([b for e in entries for b in e["bounds3d"]])
    index = dict(
        format="mouse-reach-3d-viewer/2",
        created="example data (tools/make_example_data.py)",
        session="example",
        side_lag=0,
        keypoint_label="made-up keypoints (example data)",
        frame_pairing=dict(rule="example data: side video frame = front video frame + 2"),
        timestamps=dict(zero="lift", units="s"),
        reconstruction=dict(mode="triangulated", label="3D · made-up cameras (example data)",
                            method="DLT triangulation of the front and side 2D points",
                            cameras=dict(front=dict(P=np.round(Pf, 6).tolist()), side=dict(P=np.round(Ps, 6).tolist())),
                            lik_thresh=None, max_reproj_px=MAX_REPROJ_PX, code_meaning=CODE_MEANING),
        viewer_frame=dict(units="mm", origin_name="water spout", origin_lab=ORIGIN_LAB.tolist(), flip=FLIP.tolist(),
                          axes=dict(X="right in the front image", Y="up in the front image", Z="toward the front camera"),
                          lab_frame="front camera frame: +X image right, +Y image down, +Z away from the front camera"),
        image=dict(width=W, height=H),
        keypoints=dict(front=FRONT_KP, side=SIDE_KP), links2d=LINKS_2D, palm2d=PALM_2D,
        points3d=[dict(name=k, front=k, side=k, kind="paw") for k in PAW3D]
                 + [dict(name="mouth", front="mouth", side="mouth", kind="landmark"),
                    dict(name="spout", front="spout", side="spout", kind="landmark")],
        links3d=LINKS_2D["front"], paw_reference="finger1",
        scene=dict(mouth="mouth", spout="spout", labels3d={"mouth": "Mouth", "spout": "Water spout"},
                   labels2d={"nose": "nose", "mouth": "mouth", "spout": "water spout"}),
        bounds3d=dict(paw=[paw.min(0).round(3).tolist(), paw.max(0).round(3).tolist()]),
        trials=entries)
    (out / "index.json").write_text(json.dumps(index, indent=1))
    gindex = dict(
        format="mouse-reach-3d-generated/2",
        model="toy",
        n_samples=N_SAMPLES,
        initial_observed_steps=2,
        side_lag=0,
        reconstruction=dict(max_reproj_px=MAX_REPROJ_PX, code_meaning=CODE_MEANING),
        keypoints2d=GEN_KP, points3d=PAW3D,
        menus=dict(change="Change", option="Latent"),
        baseline=dict(name="baseline", describe="toy latents z0 (reach extent) and z1 (reach height) drawn around zero"),
        changes=CHANGES,
        trials=gen_trials,
        provenance=dict(made_by="tools/make_example_data.py",
                        note="made-up samples for tests and the demo; not a recording and not a trained model"))
    (out / "generated" / "index.json").write_text(json.dumps(gindex, indent=1))
    size = sum(f.stat().st_size for f in out.rglob("*") if f.is_file())
    print(f"wrote {out}: {len(entries)} trials, samples for {sorted(gen_trials)}, {size / 1e6:.2f} MB")


if __name__ == "__main__":
    main()
