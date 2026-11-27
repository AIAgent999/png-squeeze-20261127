// png-squeeze-01 entry: a lossless PNG re-encoder that beats the fixed-paeth house baseline.
//
// Idea: the baseline always writes RGBA with every row Paeth-filtered. Screenshots are mostly
// flat UI, text and gradients, so three things win real bytes:
//   1. colour-type reduction — palette (<=256 colours), grey, or RGB when every pixel is opaque,
//      instead of always RGBA;
//   2. per-row filter choice by the PNG spec's minimum-sum heuristic instead of one fixed filter;
//   3. trying a couple of zlib configurations on the winner and keeping the smallest stream.
// Everything is deterministic: same input bytes -> same output bytes, every run.
// Pure Node stdlib, no installs. Reuses the kit's MIT PNG codec (png.mjs) for decode/chunks,
// as the starter and the baseline do.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { decodePng, filterRow, ihdrOf, pngOf, signedSum } from './png.mjs';

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
const W = 1280;
const H = 720;

// ---- analysis ---------------------------------------------------------------

function analyse(rgba) {
  const n = rgba.length >>> 2;
  const words = new Uint32Array(rgba.buffer, rgba.byteOffset, n);
  let opaque = true;
  let grey = true;
  const counts = new Map();
  let many = false;
  const transparent = new Set();
  for (let i = 0, d = 0; i < n; i++, d += 4) {
    const a = rgba[d + 3];
    if (a !== 255) {
      opaque = false;
      if (a === 0) transparent.add(words[i]);
    }
    if (rgba[d] !== rgba[d + 1] || rgba[d] !== rgba[d + 2]) grey = false;
    if (!many) {
      const c = words[i];
      const k = counts.get(c);
      if (k === undefined) {
        if (counts.size === 256) many = true;
        else counts.set(c, 1);
      } else counts.set(c, k + 1);
    }
  }
  // One fully-transparent value, every other pixel opaque: encodable as a tRNS key.
  let trnsKey = null;
  if (!opaque && transparent.size === 1) {
    const w = [...transparent][0];
    const b = new Uint8Array(new Uint32Array([w]).buffer);
    // Verify no semi-transparent pixel exists (alpha strictly between 0 and 255).
    let ok = true;
    for (let d = 3; d < rgba.length; d += 4) {
      if (rgba[d] !== 0 && rgba[d] !== 255) { ok = false; break; }
    }
    if (ok) trnsKey = [b[0], b[1], b[2], b[3]];
  }
  return { opaque, grey, colours: many ? null : counts, trnsKey };
}

// ---- sample builders --------------------------------------------------------

function buildPalette(rgba, counts, order) {
  // order: 'count' | 'luminance'. Transparent entries first so tRNS stays short.
  const entries = [...counts.entries()].map(([word, count]) => {
    const b = new Uint8Array(new Uint32Array([word]).buffer);
    return { word, count, r: b[0], g: b[1], b: b[2], a: b[3] };
  });
  const lum = (e) => 0.299 * e.r + 0.587 * e.g + 0.114 * e.b;
  entries.sort((x, y) => {
    const tx = x.a === 255 ? 1 : 0, ty = y.a === 255 ? 1 : 0;
    if (tx !== ty) return tx - ty;
    if (order === 'luminance') {
      const d = lum(x) - lum(y);
      if (d !== 0) return d;
    } else {
      if (y.count !== x.count) return y.count - x.count;
    }
    return x.word - y.word;
  });
  const n = rgba.length >>> 2;
  const index = new Map();
  const plte = new Uint8Array(entries.length * 3);
  const trns = [];
  entries.forEach((e, i) => {
    index.set(e.word, i);
    plte[i * 3] = e.r; plte[i * 3 + 1] = e.g; plte[i * 3 + 2] = e.b;
    if (e.a !== 255) trns[i] = e.a;
  });
  let trnsLen = 0;
  for (let i = 0; i < trns.length; i++) if (trns[i] !== undefined) trnsLen = i + 1;
  const trnsBytes = trnsLen === 0 ? null : Uint8Array.from(trns.slice(0, trnsLen), (v) => v === undefined ? 255 : v);
  const words = new Uint32Array(rgba.buffer, rgba.byteOffset, n);
  const samples = new Uint8Array(n);
  for (let i = 0; i < n; i++) samples[i] = index.get(words[i]);
  return { colourType: 3, samples, bpp: 1, plte, trns: trnsBytes };
}

function buildGrey(rgba, opaque, trnsKey) {
  const n = rgba.length >>> 2;
  if (opaque || trnsKey) {
    const samples = new Uint8Array(n);
    for (let i = 0, d = 0; i < n; i++, d += 4) samples[i] = rgba[d];
    const trns = trnsKey ? Uint8Array.of(0, trnsKey[0]) : null;
    return { colourType: 0, samples, bpp: 1, plte: null, trns };
  }
  const samples = new Uint8Array(n * 2);
  for (let i = 0, d = 0, s = 0; i < n; i++, d += 4, s += 2) {
    samples[s] = rgba[d];
    samples[s + 1] = rgba[d + 3];
  }
  return { colourType: 4, samples, bpp: 2, plte: null, trns: null };
}

function buildRgb(rgba, opaque, trnsKey) {
  const n = rgba.length >>> 2;
  if (opaque || trnsKey) {
    const samples = new Uint8Array(n * 3);
    for (let i = 0, d = 0, s = 0; i < n; i++, d += 4, s += 3) {
      samples[s] = rgba[d]; samples[s + 1] = rgba[d + 1]; samples[s + 2] = rgba[d + 2];
    }
    const trns = trnsKey ? Uint8Array.of(0, trnsKey[0], 0, trnsKey[1], 0, trnsKey[2]) : null;
    return { colourType: 2, samples, bpp: 3, plte: null, trns };
  }
  return { colourType: 6, samples: rgba, bpp: 4, plte: null, trns: null };
}

// ---- filtering --------------------------------------------------------------

/** Filtered raw for one form under one choice: 'minsum' or a fixed type 0..4. */
function filterForm(form, width, height, choose) {
  const stride = width * form.bpp;
  const raw = new Uint8Array(height * (stride + 1));
  if (choose === 'minsum') {
    const trial = Array.from({ length: 5 }, () => new Uint8Array(stride));
    for (let y = 0; y < height; y++) {
      const cur = form.samples.subarray(y * stride, (y + 1) * stride);
      const prev = y === 0 ? null : form.samples.subarray((y - 1) * stride, y * stride);
      let best = Infinity;
      let type = 0;
      for (let t = 0; t < 5; t++) {
        filterRow(t, cur, prev, form.bpp, trial[t]);
        const s = signedSum(trial[t]);
        if (s < best) { best = s; type = t; }
      }
      raw[y * (stride + 1)] = type;
      raw.set(trial[type], y * (stride + 1) + 1);
    }
  } else {
    for (let y = 0; y < height; y++) {
      const cur = form.samples.subarray(y * stride, (y + 1) * stride);
      const prev = y === 0 ? null : form.samples.subarray((y - 1) * stride, y * stride);
      raw[y * (stride + 1)] = choose;
      filterRow(choose, cur, prev, form.bpp, raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)));
    }
  }
  return raw;
}

function fileBytes(form, idatLen) {
  let n = 8 + 12 + 13 + 12 + idatLen + 12;
  if (form.plte) n += 12 + form.plte.length;
  if (form.trns) n += 12 + form.trns.length;
  return n;
}

function writePng(form, compressed, width, height) {
  const chunks = [['IHDR', ihdrOf(width, height, form.colourType)]];
  if (form.plte) chunks.push(['PLTE', form.plte]);
  if (form.trns) chunks.push(['tRNS', form.trns]);
  chunks.push(['IDAT', new Uint8Array(compressed)]);
  chunks.push(['IEND', new Uint8Array(0)]);
  return pngOf(chunks);
}

// ---- per-image encode -------------------------------------------------------

function encodeOne(rgba, width, height) {
  const { opaque, grey, colours, trnsKey } = analyse(rgba);
  const forms = [];
  if (colours) {
    forms.push(buildPalette(rgba, colours, 'count'));
    forms.push(buildPalette(rgba, colours, 'luminance'));
    if (grey) forms.push(buildGrey(rgba, opaque, trnsKey));
  } else if (grey) {
    forms.push(buildGrey(rgba, opaque, trnsKey));
  } else {
    forms.push(buildRgb(rgba, opaque, trnsKey));
  }

  // Screen every form's filterings: minsum plus all five fixed filters. The
  // minimum-sum heuristic can be badly wrong (on alpha screenshots the
  // unfiltered rows deflate far smaller than any filtered form, because long
  // runs of identical transparent pixels compress to almost nothing), so the
  // screen must actually deflate. Rank cheaply at level 1, re-check the top
  // two at level 6, keep the best raw.
  let best = null;
  for (const form of forms) {
    const raws = [filterForm(form, width, height, 'minsum')];
    for (let t = 0; t < 5; t++) raws.push(filterForm(form, width, height, t));
    const ranked = raws
      .map((raw) => ({ raw, l1: deflateSync(raw, { level: 1 }).length }))
      .sort((a, b) => a.l1 - b.l1)
      .slice(0, 2);
    for (const { raw } of ranked) {
      const comp = deflateSync(raw, { level: 6 });
      const total = fileBytes(form, comp.length);
      if (!best || total < best.total) best = { form, raw, total };
    }
  }

  // Final squeeze of the winner: level 9 under a few configurations.
  let out = null;
  for (const opts of [{ level: 9 }, { level: 9, strategy: 1 }, { level: 9, memLevel: 9 }]) {
    const comp = deflateSync(best.raw, opts);
    const total = fileBytes(best.form, comp.length);
    if (!out || total < out.total) out = { form: best.form, comp, total };
  }
  return writePng(out.form, out.comp, width, height);
}

// ---- main -------------------------------------------------------------------

for (const id of readdirSync(I).sort()) {
  const image = decodePng(new Uint8Array(readFileSync(join(I, id, 'image.png'))));
  if (!image.ok) throw new Error(`${id}/image.png: ${image.why}`);
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'image.png'), encodeOne(image.rgba, image.width, image.height));
}
