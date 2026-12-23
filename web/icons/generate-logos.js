// Outlines the brand wordmark and mark from Plus Jakarta Sans 800 into vector
// SVGs — no <text>, no embedded @font-face. Output is font-independent, crisp at
// any size, and a few KB instead of the ~190 KB the old favicon.svg carried as
// base64 woff2.
//
// Glyph outlining runs through fontTools (Python), reached via `uv run` with the
// packages pulled on demand — nothing is added to package.json. `uv` is the only
// prerequisite.
//
// Sources of truth for the shapes live here as strings (SVG_MASTER_* below);
// this script only replaces the <text> element with outlined <path> data.
//
// Regenerate after touching the brand font, wordmark colours, or box geometry:
//   node web/icons/generate-logos.js
// then re-run web/icons/generate-icons.js for the raster PNGs.
'use strict';

const { spawnSync } = require('child_process');
const path = require('path');
const fs = require('fs');

const ICONS_DIR = __dirname;
const SITE_IMG_DIR = path.join(ICONS_DIR, '..', '..', 'site', 'img');
const FONT_PATH = path.join(ICONS_DIR, '..', 'fonts', 'plus-jakarta-sans-800.woff2');

// Brand identity — the single source is CLAUDE.md "Identidade visual":
// "Actual" in --text, "+" in --accent. The mark boxes reuse existing gradients.
const INK = '#dde6f2';       // --text
const ACCENT = '#6f8bfa';    // --accent
const WORDMARK_TRACKING_EM = -0.03;  // matches .sb-logo-wm letter-spacing

// The Python does all glyph geometry and writes the three SVGs directly — it is
// the half that needs fontTools. Node only orchestrates and mirrors to site/.
const PY = String.raw`
import sys, json
from fontTools.ttLib import TTFont
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen
from fontTools.pens.boundsPen import BoundsPen

font_path, out_dir, ink, accent, tracking_em = sys.argv[1:6]
tracking_em = float(tracking_em)

font = TTFont(font_path)
upm = font["head"].unitsPerEm
cap = font["OS/2"].sCapHeight
cmap = font.getBestCmap()
gset = font.getGlyphSet()
hmtx = font["hmtx"]

def gname(ch):
    return cmap[ord(ch)]

import re
_num = re.compile(r"-?\d+\.\d+")

def _round(m):
    return ("%.2f" % float(m.group(0))).rstrip("0").rstrip(".")

def path_d(ch, matrix):
    spen = SVGPathPen(gset)
    gset[gname(ch)].draw(TransformPen(spen, matrix))
    return _num.sub(_round, spen.getCommands())

def glyph_bounds(ch, matrix):
    bpen = BoundsPen(gset)
    gset[gname(ch)].draw(TransformPen(bpen, matrix))
    return bpen.bounds  # (x0,y0,x1,y1) or None

def union(b, nb):
    if nb is None:
        return b
    if b is None:
        return list(nb)
    return [min(b[0], nb[0]), min(b[1], nb[1]), max(b[2], nb[2]), max(b[3], nb[3])]

def svg(w, h, body, view=None):
    vb = view if view else "0 0 %s %s" % (fmt(w), fmt(h))
    return (
        '<svg xmlns="http://www.w3.org/2000/svg" width="%s" height="%s" viewBox="%s">\n'
        % (fmt(w), fmt(h), vb)
    ) + body + "\n</svg>\n"

def fmt(n):
    return ("%.4f" % n).rstrip("0").rstrip(".")

# ── Wordmark: "Actual+" on a transparent ground, tight 0-origin viewBox ──────
def build_wordmark():
    track = tracking_em * upm
    chars = ("A", "c", "t", "u", "a", "l", "+")
    # Pass 1 — pen x per glyph (baseline y-up) and the union bbox.
    xs = []
    x = 0.0
    bounds = None
    for ch in chars:
        xs.append(x)
        bounds = union(bounds, glyph_bounds(ch, (1, 0, 0, 1, x, 0)))
        x += hmtx[gname(ch)][0] + track
    x0, y0, x1, y1 = bounds
    pad = 4
    w = x1 - x0 + 2 * pad
    h = y1 - y0 + 2 * pad
    # Pass 2 — emit, shifted so the box starts at (0,0); y flips here.
    body = []
    for ch, gx in zip(chars, xs):
        m = (1, 0, 0, -1, gx - x0 + pad, y1 + pad)
        d = path_d(ch, m)
        if d:
            body.append('  <path fill="%s" d="%s"/>' % (accent if ch == "+" else ink, d))
    return svg(w, h, "\n".join(body))

# ── Mark: "A+" centred in a rounded box ────────────────────────────────────
# "A" cap-height ~= 32/64 of the box (matches the old favicon's fs44/64); "+" is
# 0.72 scale and raised so its centre rides the upper third of the cap.
def mark_layout(scale):
    plus_scale = scale * 0.72
    raise_by = cap * 0.30
    # Local y-up space, "A" baseline at 0.
    a_m = (scale, 0, 0, scale, 0, 0)
    a_w = hmtx[gname("A")][0] * scale
    plus_x = a_w + 12 * scale
    p_m = (plus_scale, 0, 0, plus_scale, plus_x, raise_by * scale)
    gb = union(list(glyph_bounds("A", a_m)), glyph_bounds("+", p_m))
    return a_m, p_m, gb

# width_frac, when given, sizes the group by its ink width instead of the cap.
def build_mark(box, rx, grad_from, grad_to, width_frac=None):
    scale = (box * 0.54) / cap
    if width_frac is not None:
        _, _, gb = mark_layout(scale)
        scale *= (box * width_frac) / (gb[2] - gb[0])
    a_m, p_m, gb = mark_layout(scale)
    cx = (gb[0] + gb[2]) / 2
    cy = (gb[1] + gb[3]) / 2
    # Compose final: flip y, centre the group bbox in the box.
    def place(local_m, colour, ch):
        sx, _, _, sy, tx, ty = local_m
        fm = (sx, 0, 0, -sy, tx - cx + box / 2, -(ty - cy + box / 2) + box)
        return '  <path fill="%s" d="%s"/>' % (colour, path_d(ch, fm))
    corner = ' rx="%d"' % rx if rx else ""
    body = (
        '  <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">'
        '<stop offset="0" stop-color="%s"/><stop offset="1" stop-color="%s"/>'
        '</linearGradient></defs>\n' % (grad_from, grad_to)
    ) + '  <rect width="%d" height="%d"%s fill="url(#g)"/>\n' % (box, box, corner)
    body += place(a_m, ink, "A") + "\n" + place(p_m, accent, "+")
    return svg(box, box, body)

open(out_dir + "/logo.svg", "w").write(build_wordmark())
# Reduced mark for the collapsed sidebar — --bg -> --surface2, the same ground
# as the favicon: darker than the old off-palette slate/navy, still distinct
# from the sidebar's --surface.
open(out_dir + "/logomark.svg", "w").write(build_mark(64, 16, "#0f1420", "#161d2e"))
# Favicon — keeps the --bg -> --surface2 ground the old favicon.svg used.
open(out_dir + "/favicon.svg", "w").write(build_mark(64, 14, "#0f1420", "#161d2e"))
# App icon (apple-touch + manifest) — the "A+" filling the tile on a square,
# fully opaque ground. No rx: the OS applies its own mask, and a transparent
# corner inside the PNG shows up on iOS as a light rim around the icon.
open(out_dir + "/icon-master.svg", "w").write(build_mark(512, 0, "#0f1420", "#161d2e", 0.74))
print("ok")
`;

function run() {
  if (!fs.existsSync(FONT_PATH)) {
    console.error(`font not found: ${FONT_PATH}`);
    process.exit(1);
  }
  const res = spawnSync(
    'uv',
    ['run', '--quiet', '--with', 'fonttools', '--with', 'brotli', 'python3', '-',
      FONT_PATH, ICONS_DIR, INK, ACCENT, String(WORDMARK_TRACKING_EM)],
    { input: PY, encoding: 'utf8' }
  );
  if (res.status !== 0) {
    console.error(res.stderr || res.error);
    process.exit(1);
  }

  for (const name of ['logo.svg', 'logomark.svg', 'favicon.svg', 'icon-master.svg']) {
    const bytes = fs.statSync(path.join(ICONS_DIR, name)).size;
    const svg = fs.readFileSync(path.join(ICONS_DIR, name), 'utf8');
    if (/<text|@font-face/.test(svg)) {
      console.error(`${name} still carries live text or an embedded font`);
      process.exit(1);
    }
    console.log(`${name} — ${bytes} bytes`);
  }

  for (const name of ['logo.svg', 'favicon.svg']) {
    fs.copyFileSync(path.join(ICONS_DIR, name), path.join(SITE_IMG_DIR, name));
  }
  console.log(`mirrored logo.svg, favicon.svg -> ${path.relative(process.cwd(), SITE_IMG_DIR)}`);
}

run();
