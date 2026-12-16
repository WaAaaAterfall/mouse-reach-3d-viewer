"""Pack the viewer and some trials of a data folder into one zip that runs on any computer with Python 3.

The zip holds one folder: the viewer (index.html, *.js, style.css), serve.py (= tools/serve.py) and data/ (index.json
and generated/index.json cut down to the chosen trials, with their trial, video and sample files). Unzip, then
`python3 serve.py` opens the viewer in the browser.

    python tools/package.py example_data                              # every trial -> dist/example_data_all.zip
    python tools/package.py /path/to/data_folder --trials 1 2         # trials 1 and 2 (trial_id)
    python tools/package.py /path/to/data_folder --trials 1 2 --out my_trials.zip --name reach_trials

Python 3.7+ only, no packages.
"""

import argparse
import json
import zipfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
VIEWER = HERE.parent / "viewer"
VIEWER_FILES = ["index.html", "app.js", "core.js", "scene3d.js", "style.css"]

README = """Mouse reach in 3D: viewer + data for trials {ids}

Run:   cd {root}
       python3 serve.py
It opens http://127.0.0.1:8765/ in your browser (pick a trial in the Trial box).
If port 8765 is taken: python3 serve.py --port 8800

Opening index.html by double-click does not work: browsers block its data files from disk. Use serve.py.

Contents: observed keypoints ({keypoints}), 3D points{video} for the trials above.
Model samples ({model}): {samples}.
The data format is described in data/index.json and data/generated/index.json and in docs/DATA_FORMAT.md of the viewer's
repository.
"""


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("data", type=Path, help="the data folder (holds index.json)")
    ap.add_argument("--trials", type=int, nargs="+", help="trial_id values to pack (default: every trial)")
    ap.add_argument("--out", type=Path, help="zip to write (default: dist/<data folder>_<trials>.zip)")
    ap.add_argument("--name", help="folder name inside the zip (default: the zip's name)")
    a = ap.parse_args()
    data = a.data.resolve()
    tag = "_".join(map(str, a.trials)) if a.trials else "all"
    out = a.out or HERE.parent / "dist" / f"{data.name}_{tag}.zip"
    root = a.name or out.stem
    out.parent.mkdir(parents=True, exist_ok=True)

    idx = json.loads((data / "index.json").read_text())
    entries = [e for e in idx["trials"] if not a.trials or e["trial_id"] in a.trials]
    missing = set(a.trials or []) - {e["trial_id"] for e in entries}
    if missing:
        raise SystemExit(f"trials not in {data}/index.json: {sorted(missing)}")
    idx["trials"] = entries
    if a.trials:
        idx["packed_subset"] = f"trials {', '.join(map(str, a.trials))} only (bounds3d.paw is still the whole folder's)"
    files = [e["file"] for e in entries]
    n_video = 0
    for e in entries:
        t = json.loads((data / e["file"]).read_text())
        if t.get("video"):
            files += [t["video"][v]["file"] for v in ("front", "side")]
            n_video += 1

    gpath = data / "generated" / "index.json"
    gidx = json.loads(gpath.read_text()) if gpath.exists() else None
    keys = {e["key"] for e in entries}
    if gidx:
        gidx["trials"] = {k: v for k, v in gidx["trials"].items() if k in keys}
        for g in gidx["trials"].values():
            files.append(g["baseline"]["file"])
            files += [f["file"] for opts in g["changes"].values() for f in opts.values()]
    gen_ids = sorted(g["trial_id"] for g in gidx["trials"].values()) if gidx else []
    menus = ", ".join(c["menu"] for c in gidx["changes"]) if gidx else ""
    plural = lambda n, w: f"{w}{'' if n == 1 else 's'}"                      # noqa: E731
    samples = (f"{gidx['n_samples']} samples per condition for {plural(len(gen_ids), 'trial')} {', '.join(map(str, gen_ids))}; "
               f"baseline and {menus}"
               if gen_ids else "none for these trials")

    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED, compresslevel=6) as z:
        for f in VIEWER_FILES:
            z.write(VIEWER / f, f"{root}/{f}")
        z.write(HERE / "serve.py", f"{root}/serve.py")
        z.writestr(f"{root}/README.txt", README.format(
            ids=", ".join(str(e["trial_id"]) for e in entries), root=root,
            keypoints=idx.get("keypoint_label", "observed keypoints"),
            video=f" and video frames ({n_video} {plural(n_video, 'trial')})" if n_video else "", model=(gidx or {}).get("model", "none"),
            samples=samples))
        z.writestr(f"{root}/data/index.json", json.dumps(idx, indent=1))
        if gidx:
            z.writestr(f"{root}/data/generated/index.json", json.dumps(gidx, indent=1))
        for f in files:                       # JPEG packs are already compressed: store them as they are
            z.write(data / f, f"{root}/data/{f}", compress_type=zipfile.ZIP_STORED if f.endswith(".bin") else zipfile.ZIP_DEFLATED)
    print(f"wrote {out} ({out.stat().st_size / 1e6:.1f} MB): trials {[e['trial_id'] for e in entries]}, "
          f"model samples for {gen_ids}, {len(files)} data files")


if __name__ == "__main__":
    main()
