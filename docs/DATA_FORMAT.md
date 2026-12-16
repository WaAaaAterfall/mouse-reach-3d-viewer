# Data format (version 2)

The viewer shows one **data folder**: the observed trials of one recording session and, optionally, samples from a
model of the same trials. This page describes every file in the folder. `example_data/` is a complete small example,
and `tools/check_data.py <folder>` tests a folder against the rules below.

```
<data folder>/
  index.json                      session: cameras, coordinate frame, keypoint names, trial list
  trials/<key>.json               one trial: 2D keypoints per camera, 3D points, timestamps, events
  video/<key>_front.bin           optional: the trial's video frames, one JPEG per frame, packed in one file per camera
  video/<key>_side.bin
  generated/index.json            optional: model samples (which model, which conditions, their labels, the file map)
  generated/<any name>.json       one set of samples (one condition of one trial)
```

File names under `trials/`, `video/` and `generated/` are free: `index.json` files give every path, relative to the
data folder. All files are JSON (UTF-8), except the video packs.

## Conventions

- **Missing values** are `null`.
- **Other fields** not listed on this page are allowed anywhere and ignored by the viewer. Keep notes on where the data
  came from (source files, settings, checks) under `provenance`.
- **Frames.** A trial has `n_frames` frames, numbered from 0. Every per-frame list in a trial file has `n_frames` entries.
- **Steps.** A set of model samples has `n_steps` steps; step `t` is shown with trial frame `window[0] + t`.
- **Two cameras**, always named `front` and `side`. The viewer assumes the side camera looks roughly along the X axis
  of the viewer frame (below), as in a reaching setup filmed from the front and from the side.
- **Pixels** are full-image coordinates: `u` to the right, `v` down, `(0, 0)` = centre of the top-left pixel.
- **Lab frame**: the frame the camera matrices work in (for example the front camera's own frame), in the 3D units
  (normally mm).
- **Viewer frame**: where 3D points are stored, in mm. `viewer = (lab - origin_lab) * flip` per axis, so
  `lab = viewer * flip + origin_lab`. The viewer expects +X to the right in the front image, +Y up, +Z toward the
  front camera, and the origin at a fixed landmark (`origin_name`, for example the water spout).
- **Cameras**: one 3x4 projection matrix `P` per camera, lab frame to pixels: `[a, b, c] = P · [X, Y, Z, 1]`,
  `u = a / c`, `v = b / c`.
- **Gap codes** (per 3D point and frame, or per sample and step):

  | code | meaning | X, Y, Z and errors |
  |---|---|---|
  | 0 | valid: both 2D points exist and the 3D point projects back within `max_reproj_px` in both cameras | numbers |
  | 4 | the two views disagree: projected back, the 3D point lands more than `max_reproj_px` from a 2D point. Drawn anyway, and flagged in the readout | numbers |
  | 5 | no 3D: a 2D point is missing in one camera (or below the likelihood threshold) | `null` |

  `err_front` and `err_side` are the pixel distances between the 3D point projected into each camera and the 2D point
  in that camera.

## index.json

| field | type | required | meaning |
|---|---|---|---|
| `format` | text | yes | `"mouse-reach-3d-viewer/2"` |
| `side_lag` | whole number | yes | 0 when `tracks.side` at frame `i` belongs to the side video frame shown with front frame `i`. If the side keypoints were shifted by L frames to pair them with the front frames, L (the first L frames then have no side keypoints: code 5). The viewer only mentions it in its notes |
| `keypoint_label` | text | no | what the keypoints are, shown in the notes (for example "the cleaned DLC keypoints") |
| `timestamps.zero` | text | no | the event at time 0, shown on the time axis as "ms from …" (default `lift`) |
| `frame_pairing` | object | no | how front and side video frames are paired (`rule`, text). If it has `side_shift`, the side panel caption reads `video frame <side row> = map[<front row>] <side_shift>` |
| `reconstruction.label` | text | yes | one line on how the 3D points were made, shown above the 3D view |
| `reconstruction.cameras.front.P`, `.side.P` | 3 x 4 numbers | yes | camera matrices (lab frame to pixels) |
| `reconstruction.max_reproj_px` | number | yes | the limit between code 0 and code 4, px |
| `reconstruction.lik_thresh` | number or null | yes | 2D points whose `lik` is below this count as missing; `null` = no likelihood cut |
| `reconstruction.code_meaning` | object | yes | text for codes `"0"`, `"4"`, `"5"`, shown in the readout |
| `viewer_frame.units` | text | yes | for example `"mm"` |
| `viewer_frame.origin_name` | text | yes | the landmark at the origin, for example `"water spout"` |
| `viewer_frame.origin_lab` | 3 numbers | yes | the origin in the lab frame |
| `viewer_frame.flip` | 3 of 1 / -1 | yes | per-axis sign from lab to viewer frame |
| `image.width`, `image.height` | whole numbers | yes | camera image size, px (both cameras) |
| `keypoints.front`, `keypoints.side` | lists of names | yes | the 2D keypoints of each camera; every trial has a track for each |
| `links2d.front`, `links2d.side` | lists of [name, name] | yes | lines drawn between keypoints in each camera. The side links also define the hand's digits (below) |
| `palm2d.side` | list of names | yes | palm outline in the side camera: the wrist first, then the root of each digit |
| `points3d` | list | yes | the 3D points: `{name, front, side, kind}`. `front` / `side` name the keypoint in each camera; `kind` is `"paw"` (a hand point tracked in both cameras) or `"landmark"` |
| `links3d` | lists of [name, name] | yes | lines between hand points drawn in 3D when no palm can be drawn |
| `paw_reference` | name | yes | the default trajectory point: a `points3d` name of kind `paw` |
| `scene.mouth`, `scene.spout` | names | yes (may be `null`) | `points3d` names that place the schematic mouse head and the spout tube |
| `scene.labels3d` | object | yes | `points3d` name → callout text in 3D (for example `{"spout": "Water spout"}`) |
| `scene.labels2d` | object | yes | keypoint name → label drawn next to it in the camera panels |
| `bounds3d.paw` | [[x, y, z], [x, y, z]] | yes | low and high corner of the hand's range over all trials, viewer frame: places the floor grid |
| `trials` | list | yes | one entry per trial, in menu order (below) |

Each `trials` entry:

| field | type | required | meaning |
|---|---|---|---|
| `trial_id` | whole number | yes | the trial's number |
| `key` | text | yes | unique name, used in file names and the page address (`#<key>`); no `#` or `\|` |
| `file` | path | yes | the trial file |
| `n_frames` | whole number | yes | frames in the trial |
| `has_3d` | true / false | yes | whether the trajectory point has 3D at any frame |
| `reason_3d` | text or null | yes | why there is no 3D (shown when `has_3d` is false) |
| `bounds3d` | [[x, y, z], [x, y, z]] or null | yes | the hand's range in this trial: the default 3D view frames it |
| `n_valid_3d` | whole number | no | frames where the trajectory point has 3D |
| `pos_group`, `split`, `session` | number, text, text | no | shown in the trial menu and searchable ("pos group 3", "test") |
| `has_video` | true / false | no | informational |

### The hand

The viewer draws a hand from the side camera's keypoints: `palm2d.side` is the palm, and each digit is the chain of
`links2d.side` links that starts at a digit root (`palm2d.side[1:]`). Hand points tracked in both cameras (kind `paw`)
are true 3D points. Hand keypoints seen only by the side camera are placed on their side-camera ray at the mean X of the
tracked hand points (the side camera fixes height and front-back; it barely sees left-right).

## trials/&lt;key&gt;.json

| field | type | meaning |
|---|---|---|
| `trial_id`, `key`, `n_frames` | | as in the index entry |
| `time` | `n_frames` numbers | seconds from `timestamps.zero`; never decreasing. A dropped camera frame keeps its real duration |
| `front_row`, `side_row` | `n_frames` whole numbers | the source video frame of each frame in each camera, shown in the panel captions |
| `first_valid_frame` | frame | the frame the trial opens on (normally the first with a 3D trajectory point) |
| `lift_index`, `touch_index` | frames | reach start and end, shown in the status line |
| `model_window` | [first, last] frame | shaded on the time axis as the model window |
| `events` | list of `{name, frame}` | marks on the time axis; `lift` and `touch` are drawn larger |
| `tracks.front.<keypoint>`, `tracks.side.<keypoint>` | `{x, y}` (and optional `lik`), each `n_frames` numbers or `null` | 2D keypoints, px. `x` and `y` are `null` together |
| `points3d.<name>` | `{X, Y, Z, code, err_front, err_side}`, each `n_frames` values | 3D point per frame, viewer frame (mm), with its gap code and reprojection errors (px) |
| `video` | `{front, side}` or `null` | video packs (below) |
| `video_reason` | text | when `video` is `null`: why (shown in the panel captions) |
| `reason_3d` | text or null | as in the index entry |

## Video packs

`video/<key>_<camera>.bin` is the trial's frames as JPEG images (any JPEG; grey or colour), one per frame, written one
after the other. The trial file gives `video.<camera> = {file, offsets, width, height}`: `offsets` has `n_frames + 1`
byte positions, from 0 to the file size, and frame `i` is bytes `offsets[i]` up to `offsets[i + 1]`. The images are
drawn over the full camera image (`image.width` x `image.height`).

## generated/index.json (optional)

Model samples of some trials, in 2D and 3D. The viewer shows two sets at a time: the **baseline** (teal) and one
**changed** set (coral), picked with two menus: **Change** (which kind of change) and its **option** (for example which
latent). Sample `k` of a changed set is meant to be baseline sample `k` with only the change applied, so the two can be
compared pair by pair. Every name and sentence the viewer shows about the samples comes from this file.

| field | type | required | meaning |
|---|---|---|---|
| `format` | text | yes | `"mouse-reach-3d-generated/2"` |
| `model` | text | yes | the model's name, as in "100 baseline samples of this trial from the **toy** model" |
| `n_samples` | whole number | yes | samples per set (every sample file has this many) |
| `initial_observed_steps` | whole number | yes | steps copied from the observed trial before sampling starts |
| `side_lag` | whole number | no | must equal `index.json` `side_lag` |
| `reconstruction.max_reproj_px` | number | yes | limit between code 0 and 4 for the samples |
| `reconstruction.code_meaning` | object | no | text for codes `"0"`, `"4"`, `"5"` in the sample readout |
| `keypoints2d.front`, `.side` | lists of names | yes | the keypoints the model generates (a subset of `index.json` keypoints) |
| `points3d` | list of names | yes | the 3D points of the samples: `points3d` names of kind `paw`, including `paw_reference` |
| `menus.change`, `menus.option` | text | no | labels of the two menus (default "Change" and "Latent") |
| `baseline.name` | text | yes | name of the teal set, for example `"baseline"` |
| `baseline.describe` | text | no | how the baseline samples were drawn, as in "…from the toy model: **toy latents drawn around zero**, generated from…" |
| `changes` | list | yes | the Change menu, in order (below) |
| `trials.<key>` | object | yes | per trial with samples (below) |
| `provenance` | anything | no | free notes on where the samples came from; the viewer ignores it |

Each entry of `changes` is `{id, menu, options}`; each option is `{id, menu, name, short, with, describe}`. Ids are text
without `|`. How the viewer uses each text, for an option of the example data:

| field | example | where it appears |
|---|---|---|
| change `menu` | `variance ×8` | the Change menu |
| option `menu` | `z1` | the option menu |
| `name` | `higher-variance` | the coral set's name: legend "Higher-variance sample 3", readout "higher-variance sample 3 (…)" |
| `short` | `z1 variance ×8` | in brackets after the name in the readout |
| `with` | `z1's variance ×8` | "coral = the same sample with **z1's variance ×8**" |
| `describe` | `z1 (reach height) is multiplied by √8 …` | "In the 10 coral samples, **z1 (reach height) is multiplied by √8 …**" |

Each `trials.<key>` entry:

| field | type | meaning |
|---|---|---|
| `trial_id` | whole number | as in `index.json` |
| `n_steps` | whole number | steps per sample |
| `window` | [first, last] frame | trial frames of steps 0 and `n_steps - 1`; `last - first + 1 = n_steps` |
| `baseline` | `{file, fraction_valid_3d}` | the baseline sample file |
| `changes.<change id>.<option id>` | `{file, fraction_valid_3d}` | one file per change and option this trial has; only these appear in its menus |

`fraction_valid_3d` (number or null) is the share of sample steps where the trajectory point has code 0; it is quoted in
the notes.

## Sample files (generated/…json)

| field | type | meaning |
|---|---|---|
| `n_samples`, `n_steps` | whole numbers | as in `generated/index.json` |
| `tracks2d.<camera>.<keypoint>` | `{x, y}`, each `n_samples` lists of `n_steps` numbers or `null` | 2D keypoints of every sample, px; every keypoint of `keypoints2d` |
| `points3d.<name>` | `{X, Y, Z, code, err_front, err_side}`, each `n_samples` lists of `n_steps` values | 3D point of every sample and step, with gap code and errors, as for the observed points |

Other fields (for example `key`, `condition`) are allowed and ignored.

## What tools/check_data.py tests

Every field above with its type; that names match between files (links, 3D points, trial keys, change and option ids);
list lengths (`n_frames`, `n_samples` x `n_steps`); gap codes (code 5 exactly where a 2D point is missing, `null` 3D
exactly on code 5, code 4 exactly where an error is above `max_reproj_px`); that every 3D point, projected with the
stored cameras, lands at its stored error from its 2D points (within 0.05 px; samples: the first and last sample, or all
with `--all-samples`); `has_3d`, `n_valid_3d`, `bounds3d` and `first_valid_frame` against the 3D points; and that each
video pack is one whole JPEG per frame. It cannot test where the numbers came from.

## Versions

- **2** (this page). Changes from version 1: `generated/index.json` lists the conditions as `changes` with their
  labels (version 1 had `multipliers`, `latents` and `files.higher` / `files.prior`, with the labels written into the
  viewer); per trial, `baseline` and `changes` replace `files`. `index.json` gains `scene` (which points place the
  schematic mouse and spout, and their labels) and `viewer_frame.origin_name`; `side_lag` is required. Trial, video and
  sample files are unchanged, so a version 1 folder converts by rewriting its two index files.
