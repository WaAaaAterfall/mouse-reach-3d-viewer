# Mouse reach in 3D

A browser viewer for a mouse reaching movement filmed by two cameras (front and side) to save my eyes. For each trial it shows, on one
clock:

- the hand in 3D (palm and digits), its path, a schematic mouse head and water spout, a floor grid; rotate and zoom
  freely, or let the camera follow the hand;
- both camera views with the 2D keypoints, over the video frames when the data has them, and the 3D points projected
  back into each camera (so you can see where the two views disagree);
- a time axis with the trial's events;
- optionally, **model samples** of the same trial: a baseline set (teal) and a changed set (coral), for example the
  same samples with one latent variable's variance raised. Show one sample pair or the mean of all samples.

The viewer is plain HTML and JavaScript (no build step, no libraries). It reads a **data folder** in a documented JSON
format ([docs/DATA_FORMAT.md](docs/DATA_FORMAT.md)), so the software and the data are kept apart: new trials, new
models or new kinds of model change need a new data folder, not new code.

![Canvas snapshot of the example data](docs/example_snapshot.png)

*Snapshot of the example data, drawn from the canvas calls recorded by the test run (`viewer/tests/render_snapshot.py`):
time axis, 3D view, front and side cameras. The page itself also has the menus, legends and notes.*

## Run it

Python 3.7 or later and a browser; nothing to install.

```
git clone <this repository>
cd mouse-reach-3d-viewer
python tools/serve.py                  # opens http://127.0.0.1:8765/ with the example data
```

`example_data/` is made up (a fake reach, made-up cameras, a toy model), so the viewer can be tried and tested without
real recordings. `python tools/make_example_data.py` writes it again (needs numpy and Pillow).

## Your own data

1. Write a data folder in the format of [docs/DATA_FORMAT.md](docs/DATA_FORMAT.md): `index.json` (cameras, keypoint
   names, trial list), one JSON file per trial, optional video frame packs, and optional model samples under
   `generated/`. `example_data/` shows every file.
2. Check it: `python tools/check_data.py /path/to/data_folder` (structure, names, gap codes, and that every 3D point
   projects back onto its 2D points with your cameras).
3. View it: `python tools/serve.py --data /path/to/data_folder`. On a remote machine, forward port 8765 (VS Code does
   this in its Ports tab).

The viewer can also be put on any static web server: it reads the folder named by `?data=` in its address
(`viewer/index.html?data=../example_data/`), or `data/` next to `index.html`. Data loaded this way is only drawn and
shown as text, never run.

## Share some trials

```
python tools/package.py example_data --trials 1 2               # -> dist/example_data_1_2.zip
```

The zip holds the viewer, those trials' data and `serve.py`. The person you send it to unzips it and runs
`python3 serve.py`.

## Tests

```
cd viewer
node --test tests/*.test.js                                   # Node 18 or later; uses ../example_data
VIEWER_DATA=/path/to/data_folder node --test tests/*.test.js   # the same tests on another data folder
```

`tests/ui.test.js` runs the real page (`app.js`) in Node with a stand-in for the browser and records every canvas call;
`SNAPSHOT_DIR=/tmp/snap node --test tests/ui.test.js` then `python tests/render_snapshot.py /tmp/snap` draws them as
PNGs (needs matplotlib, numpy and Pillow).

## Layout

```
viewer/          the page: index.html, app.js (page wiring), core.js (clock, loading, cameras, hand), scene3d.js (3D scene), style.css
viewer/tests/    node tests and the snapshot renderer
tools/           serve.py, check_data.py, package.py, make_example_data.py
docs/            DATA_FORMAT.md
example_data/    a small made-up data folder
```
