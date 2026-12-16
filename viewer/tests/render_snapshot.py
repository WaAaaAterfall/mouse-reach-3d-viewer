"""Replay the canvas calls recorded by tests/ui.test.js (SNAPSHOT_DIR) as PNGs, one per snapshot.

    SNAPSHOT_DIR=/tmp/snap node --test tests/ui.test.js
    python tests/render_snapshot.py /tmp/snap
"""

import base64
import io
import json
import re
import sys
from pathlib import Path

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
from matplotlib.patches import Circle, Polygon, Rectangle
from PIL import Image


def color(c):
    if isinstance(c, dict):  # canvas gradient: drawn as the mean of its stops
        cs = [color(x[1]) for x in c["stops"]]
        return tuple(float(np.mean([q[k] for q in cs])) for k in range(4))
    c = c.strip()
    if c.startswith("#"):
        h = c[1:]
        h = "".join(ch * 2 for ch in h) if len(h) == 3 else h
        return tuple(int(h[k:k + 2], 16) / 255 for k in (0, 2, 4)) + (1.0,)
    m = re.match(r"rgba?\(([^)]+)\)", c)
    v = [float(x) for x in m.group(1).split(",")]
    return (v[0] / 255, v[1] / 255, v[2] / 255, v[3] if len(v) > 3 else 1.0)


def replay(ax, canvas, images, bg="#fbfbf9"):
    w, h = canvas["size"]
    ax.set_xlim(0, w)
    ax.set_ylim(h, 0)
    ax.set_aspect("equal")
    ax.axis("off")
    ax.add_patch(Rectangle((0, 0), w, h, color=bg, zorder=0))
    for z, o in enumerate(canvas["ops"], start=1):
        if o["op"] == "image":
            img = np.asarray(Image.open(io.BytesIO(images[str(o["id"])])))
            sx, sy, sw, sh = o["src"]
            dx, dy, dw, dh = o["dst"]
            crop = img[int(round(sy)):int(round(sy + sh)), int(round(sx)):int(round(sx + sw))]
            ax.imshow(crop, cmap="gray", vmin=0, vmax=255, extent=(dx, dx + dw, dy + dh, dy), zorder=z)
        elif o["op"] in ("fillRect", "strokeRect"):
            x, y, rw, rh = o["r"]
            fill = o["op"] == "fillRect"
            ax.add_patch(Rectangle((x, y), rw, rh, fill=fill, facecolor=color(o["fillStyle"]) if fill else "none",
                                   edgecolor="none" if fill else color(o["strokeStyle"]), lw=o["lineWidth"] * 0.72, zorder=z))
        elif o["op"] in ("fill", "stroke"):
            p = o["path"]
            arcs = [s for s in p if s[0] == "A"]
            ls = (0, [d * 0.72 for d in o["dash"]]) if o["dash"] else "-"
            if arcs:
                for _, x, y, r in arcs:
                    if o["op"] == "fill":
                        ax.add_patch(Circle((x, y), r, facecolor=color(o["fillStyle"]), edgecolor="none", zorder=z))
                    else:
                        ax.add_patch(Circle((x, y), r, fill=False, edgecolor=color(o["strokeStyle"]), lw=o["lineWidth"] * 0.72, zorder=z))
                continue
            pts, segs = [], []
            for s in p:
                if s[0] == "M":
                    if len(pts) > 1:
                        segs.append(pts)
                    pts = [(s[1], s[2])]
                elif s[0] == "L":
                    pts.append((s[1], s[2]))
                elif s[0] == "Z" and pts:
                    pts.append(pts[0])
            if len(pts) > 1:
                segs.append(pts)
            for sg in segs:
                a = np.array(sg)
                if o["op"] == "fill":
                    ax.add_patch(Polygon(a, closed=True, facecolor=color(o["fillStyle"]), edgecolor="none", zorder=z))
                else:
                    ax.plot(a[:, 0], a[:, 1], color=color(o["strokeStyle"]), lw=o["lineWidth"] * 0.72, ls=ls, zorder=z,
                            solid_capstyle="round")
        elif o["op"] == "text":
            size = float(re.match(r"([\d.]+)px", o["font"]).group(1))
            ha = {"left": "left", "right": "right", "center": "center"}[o["textAlign"]]
            ax.text(o["x"], o["y"], o["s"], fontsize=size * 0.72, color=color(o["fillStyle"]), ha=ha, va="center", zorder=z)


def main(d):
    d = Path(d)
    blob = json.loads((d / "snapshots.json").read_text())
    images = {k: base64.b64decode(v) for k, v in blob["images"].items()}
    for s in blob["snaps"]:
        c = s["canvases"]
        fig = plt.figure(figsize=(14.6, 8.4), dpi=100)
        # same order as the page: time axis on top, then the 3D view (left) and the two cameras (right)
        gs = fig.add_gridspec(3, 2, width_ratios=[900, 480], height_ratios=[140, 360, 360], hspace=0.08, wspace=0.02)
        replay(fig.add_subplot(gs[0, :]), c["timeline"], images)
        replay(fig.add_subplot(gs[1:3, 0]), c["view3d"], images, bg="#f4f4f6")
        replay(fig.add_subplot(gs[1, 1]), c["front"], images)
        replay(fig.add_subplot(gs[2, 1]), c["side"], images)
        t = s["text"]
        fig.suptitle(f"{s['name']} · {t['trial-input']} · {t['time-readout']}\n3D: {t['readout3d']}\n"
                     f"front: {t['front-sub']} · side: {t['side-sub']}", fontsize=9, x=0.01, ha="left")
        fig.savefig(d / f"{s['name']}.png", bbox_inches="tight")
        plt.close(fig)
        print(d / f"{s['name']}.png")


if __name__ == "__main__":
    main(sys.argv[1])
