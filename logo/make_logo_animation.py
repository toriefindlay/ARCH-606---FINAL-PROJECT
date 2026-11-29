"""
Flow State logo animation.

Splits flow_state_logo.png into
  * the sphere layer (circle, grid lines, "FLOW STATE" text) -- moved as one rigid image
  * the stipple dots around it -- each becomes a particle

The sphere slides in from the left at a constant size (SCALE), pauses in the
centre, and slides off to the right. During the pause the dots keep drifting
slowly around the sphere inside the formation.

`--web DIR` exports the same animation as data for the Flow State app, which
draws it live (src/ui/intro.js) so the pause can last until the page loads.

While the sphere moves, the stipple keeps the exact silhouette of the original
drawing, but the dots inside it circulate around the sphere like air flowing
past it. Each dot travels around the sphere at a speed inversely proportional
to how dense the stipple is at that angle, so the density pattern (thick at the
sides, thin over the top and bottom, long tapering tips) stays the same while
every individual dot is moving. The circulation speed follows the sphere's
motion, so the dots slow down and land back on their original spots for the
pause.

Usage:
    python make_logo_animation.py                 # renders flow_state_logo_animation.mp4
    python make_logo_animation.py --debug         # writes classification preview png
    python make_logo_animation.py --preview 1.0   # writes a single frame at t=1.0 s
Requires: numpy, scipy, pillow, imageio-ffmpeg
"""
import argparse
import math
import os

import numpy as np
from PIL import Image
from scipy import ndimage as ndi

HERE = os.path.dirname(os.path.abspath(__file__))
SRC = os.path.join(HERE, "flow_state_logo.png")
OUT = os.path.join(HERE, "flow_state_logo_animation.mp4")

W, H = 1920, 1080
FPS = 60

# timeline (seconds)
T_ENTER = 1.9          # enter from left, ease out into centre
T_HOLD = 1.6           # pause in the middle: exact original logo
T_EXIT = 1.5           # zoom off to the right
T_TAIL = 0.4           # end on white
T0_HOLD = T_ENTER
T0_EXIT = T0_HOLD + T_HOLD
DURATION = T0_EXIT + T_EXIT + T_TAIL

# dot circulation: full trips around the sphere during the entry
# (must be a whole number so the dots land exactly on their original spots)
ENTER_REVS = 1
# +1: dots flow over the top from front (right) to back (left), i.e. like air
# streaming past a sphere moving right, and return underneath
FLOW_DIR = 1
# while paused, the dots keep circulating slowly (trips per second), easing in
# over DRIFT_RAMP seconds, plus a small individual wobble inside the formation
HOLD_DRIFT = 0.03
DRIFT_RAMP = 0.8
WOBBLE_U = 0.002       # along the flow, as a fraction of a trip
WOBBLE_RHO = 0.03      # in and out, as a fraction of the formation's depth

CX_SCREEN, CY_SCREEN = W // 2, H // 2


# ----------------------------------------------------------------------------
# logo analysis
# ----------------------------------------------------------------------------
def analyse(img):
    h, w = img.shape
    ink = img < 128
    yy, xx = np.mgrid[0:h, 0:w]

    # sphere = the big outline component, filled, with fused dots opened away
    lab, n = ndi.label(ink, structure=np.ones((3, 3)))
    sizes = ndi.sum(ink, lab, range(1, n + 1))
    objs = ndi.find_objects(lab)
    outline = lab == (int(np.argmax(sizes)) + 1)
    filled = ndi.binary_fill_holes(outline)
    disk = np.hypot(*np.mgrid[-12:13, -12:13]) <= 12
    sphere_mask = ndi.binary_opening(filled, structure=disk)
    sphere_mask = ndi.binary_dilation(sphere_mask, iterations=2)
    area = sphere_mask.sum()
    cy, cx = [int(round(v)) for v in ndi.center_of_mass(sphere_mask)]
    R = math.sqrt(area / math.pi)
    outside = ~sphere_mask

    # "FLOW STATE" lettering: larger blobs in the band below-left of the sphere.
    # Some letters touch the outline through dots, so also look at outline
    # pixels that fall outside the sphere mask.
    text = np.zeros_like(ink)
    box = np.zeros_like(ink)
    box[595:730, 395:585] = True
    stray = outline & ~sphere_mask & box
    slab, sn = ndi.label(stray, structure=np.ones((3, 3)))
    for j, sl in enumerate(ndi.find_objects(slab)):
        if max(sl[0].stop - sl[0].start, sl[1].stop - sl[1].start) >= 12:
            text |= slab == j + 1
    for i, sl in enumerate(objs):
        y0, y1, x0, x1 = sl[0].start, sl[0].stop, sl[1].start, sl[1].stop
        if sizes[i] >= 40 and x0 >= 395 and x1 <= 585 and y0 >= 595 and y1 <= 730:
            if max(y1 - y0, x1 - x0) >= 12 and not (outline[sl] & (lab[sl] == i + 1)).any():
                text |= lab == i + 1
    text = ndi.binary_dilation(text, iterations=2)

    border = np.zeros_like(ink)
    border[:, :4] = True
    border[:, -4:] = True
    border[:4, :] = True
    border[-4:, :] = True

    part_px = (img < 245) & outside & ~text & ~border

    # particles: connected dot groups, big clumps split into small grid cells
    plab, pn = ndi.label(part_px, structure=np.ones((3, 3)))
    psizes = ndi.sum(part_px, plab, range(1, pn + 1))
    cell = 7
    cell_id = (yy // cell) * (w // cell + 1) + (xx // cell)
    key = np.where(part_px, plab.astype(np.int64) * 1_000_000, 0)
    big = np.isin(plab, np.nonzero(psizes > 40)[0] + 1)
    key = np.where(big & part_px, key + cell_id + 1, key)
    uniq, inv = np.unique(key[part_px], return_inverse=True)
    final = np.zeros((h, w), np.int32)
    final[part_px] = inv + 1

    particles = []
    for i, sl in enumerate(ndi.find_objects(final)):
        if sl is None:
            continue
        m = final[sl] == i + 1
        patch = np.where(m, img[sl], 255).astype(np.uint8)
        y0, x0 = sl[0].start, sl[1].start
        particles.append((x0 - cx, y0 - cy, patch))  # top-left offset from centre

    sphere = img.copy()
    sphere[outside & ~text] = 255
    sphere[border] = 255
    return dict(cx=cx, cy=cy, R=R, sphere=sphere, particles=particles,
                text=text, part_px=part_px)


# ----------------------------------------------------------------------------
# motion of the sphere
# ----------------------------------------------------------------------------
SCALE = 0.72            # constant logo size (1.0 = original pixels)
# start/end fully off screen: the stipple reaches ~610 logo px from the centre
X_START = -(610 * SCALE + 40)
EXIT_DIST = (W + 610 * SCALE + 40) - CX_SCREEN


def ease_out_cubic(u):
    return 1 - (1 - u) ** 3


def sphere_state(t):
    """Screen centre (x, y) and scale s at time t. Straight horizontal path,
    constant size: the logo only slides in, pauses, and slides out."""
    if t < T0_HOLD:
        u = max(t, 0.0) / T_ENTER
        x = X_START + (CX_SCREEN - X_START) * ease_out_cubic(u)
        return x, float(CY_SCREEN), SCALE
    if t < T0_EXIT:
        return float(CX_SCREEN), float(CY_SCREEN), SCALE
    u = min((t - T0_EXIT) / T_EXIT, 1.0)
    # small anticipation, then accelerate off to the right
    back = 30 * math.sin(math.pi * min(u / 0.28, 1.0)) if u < 0.28 else 0.0
    e = max(0.0, (u - 0.12) / 0.88) if u > 0.12 else 0.0
    x = CX_SCREEN - back + EXIT_DIST * e ** 2.6
    return x, float(CY_SCREEN), SCALE


def flow_phase(t):
    """How far (in trips around the sphere) the dots have circulated by time t.

    Tied to the sphere's horizontal travel so the dots speed up and slow down
    with it; exactly ENTER_REVS at the pause, so the dots are back home.
    """
    x = sphere_state(t)[0]
    per_px = ENTER_REVS / (CX_SCREEN - X_START)
    if t < T0_EXIT:
        return (x - X_START) * per_px + hold_drift(t)
    return ENTER_REVS + (x - CX_SCREEN) * per_px + hold_drift(t)


def hold_drift(t):
    """Slow circulation that starts when the logo stops (smoothstep ease-in)."""
    tau = t - T0_HOLD
    if tau <= 0:
        return 0.0
    if tau < DRIFT_RAMP:
        u = tau / DRIFT_RAMP
        return HOLD_DRIFT * DRIFT_RAMP * (u ** 3 - u ** 4 / 2)
    return HOLD_DRIFT * (DRIFT_RAMP / 2 + tau - DRIFT_RAMP)


# ----------------------------------------------------------------------------
# dots circulating inside the original formation
# ----------------------------------------------------------------------------
class Formation:
    NB = 360  # angular bins

    def __init__(self, info):
        self.R = info["R"]
        parts = info["particles"]
        self.size = np.array([[p[2].shape[1], p[2].shape[0]] for p in parts], float)
        self.home = np.array([[p[0], p[1]] for p in parts], float) + self.size / 2
        self.patches = [p[2] for p in parts]

        hx, hy = self.home[:, 0], self.home[:, 1]
        self.th = np.mod(np.arctan2(hy, hx), 2 * np.pi)
        r = np.hypot(hx, hy)

        nb = self.NB
        edges = np.linspace(0, 2 * np.pi, nb + 1)
        bins = np.minimum((self.th / (2 * np.pi) * nb).astype(int), nb - 1)

        # outer edge of the stipple at each angle (smoothed, wraps around)
        rout = np.full(nb, self.R + 10.0)
        for b in range(nb):
            sel = bins == b
            if sel.any():
                rout[b] = max(np.percentile(r[sel], 95), self.R + 10)
        rout = ndi.maximum_filter1d(rout, 5, mode="wrap")
        rout = ndi.gaussian_filter1d(rout, 3, mode="wrap")
        self.rout_x = np.concatenate([edges[:-1] + np.pi / nb])
        self.rout = rout

        # dot density by angle -> cumulative distribution F(theta).
        # Moving every dot by the same amount in F keeps the density by angle
        # constant: dots hurry through sparse parts and crowd in dense parts.
        cnt = np.bincount(bins, minlength=nb).astype(float)
        cnt = ndi.gaussian_filter1d(cnt, 2, mode="wrap") + 0.02 * cnt.mean()
        cdf = np.concatenate([[0], np.cumsum(cnt)])
        self.cdf = cdf / cdf[-1]
        self.edges = edges

        self.u = np.interp(self.th, edges, self.cdf)
        self.rho = (r - self.R) / (self._rout(self.th) - self.R)

        # per-dot wobble: random phases and frequencies (Hz)
        rng = np.random.default_rng(3)
        n = len(parts)
        self.wph = rng.uniform(0, 2 * np.pi, (n, 2))
        self.wf = rng.uniform(0.25, 0.55, (n, 2))

    def _rout(self, th):
        return np.interp(np.mod(th, 2 * np.pi), self.rout_x, self.rout,
                         period=2 * np.pi)

    def offsets(self, phase, t):
        """Dot centres relative to the sphere centre (logo px) at a flow phase."""
        frac = phase - math.floor(phase)
        w = 2 * np.pi * self.wf * t + self.wph
        # screen y points down, so decreasing angle = over the top from the right
        u = np.mod(self.u - FLOW_DIR * frac + WOBBLE_U * np.sin(w[:, 0]), 1.0)
        th = np.interp(u, self.cdf, self.edges)
        rho = self.rho + WOBBLE_RHO * np.sin(w[:, 1])
        r = self.R + rho * (self._rout(th) - self.R)
        return np.stack([r * np.cos(th), r * np.sin(th)], 1)


# ----------------------------------------------------------------------------
# rendering
# ----------------------------------------------------------------------------
def paste_min(canvas, patch, x0, y0):
    ch, cw = canvas.shape
    ph, pw = patch.shape
    x1, y1 = x0 + pw, y0 + ph
    if x1 <= 0 or y1 <= 0 or x0 >= cw or y0 >= ch:
        return
    sx0, sy0 = max(0, -x0), max(0, -y0)
    sx1, sy1 = pw - max(0, x1 - cw), ph - max(0, y1 - ch)
    dst = canvas[y0 + sy0:y0 + sy1, x0 + sx0:x0 + sx1]
    np.minimum(dst, patch[sy0:sy1, sx0:sx1], out=dst)


def render(info, form, t):
    x, y, s = sphere_state(t)
    # canvas in logo-pixel units: screen point q  ->  canvas point q / s
    cw, ch = int(math.ceil(W / s)) + 2, int(math.ceil(H / s)) + 2
    canvas = np.full((ch, cw), 255, np.uint8)

    # sphere layer, sub-pixel placed
    sph = info["sphere"]
    ox = x / s - info["cx"]
    oy = y / s - info["cy"]
    ix, iy = math.floor(ox), math.floor(oy)
    fx, fy = ox - ix, oy - iy
    if fx > 1e-6 or fy > 1e-6:
        big = np.full((sph.shape[0] + 2, sph.shape[1] + 2), 255, np.float32)
        big[1:-1, 1:-1] = sph
        sh = ndi.shift(big, (fy, fx), order=1, mode="constant", cval=255)
        layer = np.clip(sh + 0.5, 0, 255).astype(np.uint8)
        paste_min(canvas, layer, ix - 1, iy - 1)
    else:
        paste_min(canvas, sph, ix, iy)

    # dots: offsets are in logo px around the sphere centre (x/s, y/s in canvas)
    off = form.offsets(flow_phase(t), t)
    for (dx, dy), patch, sz in zip(off, form.patches, form.size):
        paste_min(canvas, patch, int(round(x / s + dx - sz[0] / 2)),
                  int(round(y / s + dy - sz[1] / 2)))

    if abs(s - 1) < 1e-9:
        frame = canvas[:H, :W]
    else:
        im = Image.fromarray(canvas)
        im = im.resize((W, H), Image.LANCZOS, box=(0, 0, W / s, H / s))
        frame = np.asarray(im)
    return np.ascontiguousarray(frame)


def export_web(info, form, outdir):
    """Assets for the live version in the Flow State app (src/ui/intro.js):
    sphere.png and dots.png (black ink with alpha) plus intro.json (layout + motion data)."""
    import json
    os.makedirs(outdir, exist_ok=True)

    def to_rgba(gray):
        a = 255 - gray.astype(np.uint8)
        rgba = np.zeros(gray.shape + (4,), np.uint8)
        rgba[..., 3] = a
        return rgba

    sph = info["sphere"]
    ys, xs = np.nonzero(sph < 250)
    y0, y1, x0, x1 = ys.min(), ys.max() + 1, xs.min(), xs.max() + 1
    Image.fromarray(to_rgba(sph[y0:y1, x0:x1]), "RGBA").save(os.path.join(outdir, "sphere.png"),
                                                             optimize=True)

    # shelf-pack the dot sprites into one sheet
    sheet_w, pad = 1024, 1
    order = sorted(range(len(form.patches)), key=lambda i: -form.patches[i].shape[0])
    pos = [None] * len(form.patches)
    x = y = row_h = 0
    for i in order:
        ph, pw = form.patches[i].shape
        if x + pw + pad > sheet_w:
            x, y, row_h = 0, y + row_h + pad, 0
        pos[i] = (x, y)
        x += pw + pad
        row_h = max(row_h, ph)
    sheet = np.full((y + row_h, sheet_w), 255, np.uint8)
    for i, (px, py) in enumerate(pos):
        p = form.patches[i]
        sheet[py:py + p.shape[0], px:px + p.shape[1]] = p
    Image.fromarray(to_rgba(sheet), "RGBA").save(os.path.join(outdir, "dots.png"), optimize=True)

    r4 = lambda v: round(float(v), 4)
    data = {
        "note": "generated by logo/make_logo_animation.py --web; do not edit by hand",
        "scale": SCALE, "R": r4(form.R),
        "sphere": {"x": int(x0 - info["cx"]), "y": int(y0 - info["cy"]),
                   "w": int(x1 - x0), "h": int(y1 - y0)},
        "timing": {"enter": T_ENTER, "exit": T_EXIT, "tail": T_TAIL},
        "flow": {"enterRevs": ENTER_REVS, "dir": FLOW_DIR, "holdDrift": HOLD_DRIFT,
                 "driftRamp": DRIFT_RAMP, "wobbleU": WOBBLE_U, "wobbleRho": WOBBLE_RHO,
                 "edges": [r4(v) for v in form.edges], "cdf": [r4(v) for v in form.cdf],
                 "routX": [r4(v) for v in form.rout_x], "rout": [round(float(v), 2) for v in form.rout]},
        # per dot: sheet x, y, w, h, u, rho, wobble phase 1/2, wobble freq 1/2
        "dots": [[pos[i][0], pos[i][1], int(form.patches[i].shape[1]), int(form.patches[i].shape[0]),
                  r4(form.u[i]), r4(form.rho[i]), r4(form.wph[i, 0]), r4(form.wph[i, 1]),
                  r4(form.wf[i, 0]), r4(form.wf[i, 1])] for i in range(len(form.patches))],
    }
    with open(os.path.join(outdir, "intro.json"), "w") as f:
        json.dump(data, f, separators=(",", ":"))
    print("wrote web assets to", outdir)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--debug", action="store_true")
    ap.add_argument("--preview", type=float)
    ap.add_argument("--out", default=OUT)
    ap.add_argument("--web", metavar="DIR", help="export assets for the app's live intro")
    args = ap.parse_args()

    img = np.array(Image.open(SRC).convert("L"))
    info = analyse(img)
    form = Formation(info)
    print(f"sphere centre=({info['cx']},{info['cy']}) R={info['R']:.1f} "
          f"particles={len(info['particles'])}")

    if args.web:
        export_web(info, form, args.web)
        return

    if args.debug:
        rgb = np.stack([img] * 3, -1).copy()
        rgb[info["part_px"]] = (220, 40, 40)
        rgb[info["text"] & (img < 200)] = (30, 90, 230)
        Image.fromarray(rgb).save(os.path.join(HERE, "_debug_split.png"))
        if SCALE != 1:
            return
        # verify the paused frame reconstructs the logo
        frame = render(info, form, T0_HOLD + 0.1)
        oy, ox = CY_SCREEN - info["cy"], CX_SCREEN - info["cx"]
        crop = frame[oy:oy + img.shape[0], ox:ox + img.shape[1]].astype(int)
        ref = img.astype(int)
        ref[:, :4] = 255
        diff = np.abs(crop - np.where(ref >= 245, 255, ref))
        print("pause-frame max diff vs original:", diff.max(), "mean:", diff.mean())
        return

    if args.preview is not None:
        frame = render(info, form, args.preview)
        Image.fromarray(frame).save(os.path.join(HERE, f"_preview_{args.preview:.2f}.png"))
        return

    import imageio_ffmpeg
    writer = imageio_ffmpeg.write_frames(
        args.out, (W, H), pix_fmt_in="gray", fps=FPS, codec="libx264",
        quality=None, output_params=["-crf", "14", "-preset", "slow",
                                     "-movflags", "+faststart"],
        macro_block_size=8)
    writer.send(None)
    nframes = int(round(DURATION * FPS))
    for f in range(nframes):
        writer.send(render(info, form, f / FPS).tobytes())
        if f % 60 == 0:
            print(f"frame {f}/{nframes}", flush=True)
    writer.close()
    print("wrote", args.out)


if __name__ == "__main__":
    main()
