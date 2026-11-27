# PNG Squeeze — make.fun entry

Lossless PNG re-encoder for `png-squeeze-01-run-20261127` ($100 pot, top 50 paid,
deadline 2026-11-29 13:00 CST / 05:00 UTC).

## How it wins

The house baseline (fixed-paeth 1.0.0) always writes RGBA, every row Paeth-filtered,
zlib level 9. This entry does three things instead:

1. **Colour-type reduction** — palette (≤256 colours, transparent entries first,
   two orderings: by count, by luminance), grey / grey+alpha, or RGB when opaque
   (with a tRNS key when exactly one transparent value exists), instead of always RGBA.
2. **Filter screening by real deflate** — min-sum per-row plus all five fixed filters.
   The minimum-sum heuristic alone is badly wrong on alpha screenshots (unfiltered
   rows deflate far smaller there: long runs of identical transparent pixels), so
   every candidate is actually deflated: ranked at level 1, top two re-checked at
   level 6.
3. **Final squeeze** — the winning filtered stream at level 9 (default, filtered
   strategy, memLevel 9), smallest kept.

Fully deterministic: two runs write byte-identical outputs (verified locally and by
the kit's own `grade-local`, which runs the bot twice and regrades: "L1 regrade
reproduced byte for byte").

## Verified results (practice set, kit's own scorer)

| | score (of 1,000,000) | runtime |
|---|---|---|
| house baseline fixed-paeth 1.0.0 | 420,399 | ~3.5 s |
| **this entry** | **684,166** | ~7 s (wall budget 60 s) |

Per instance (points of 1,000): i001 718, i002 650, i003 673, i004 665, i005 663,
i006 689, i007 702, i008 714. `grade-local --driver process`: eligible ranked yes,
prize yes. A program matching make.fun's scale compressor exactly would score
~666,667; this entry beats scale on 6 of 8 practice instances.

## Files

- `main.ts` — the entry (Node 22, runs as `node /bot/main.ts`, reads
  `MAKEFUN_INPUT_DIR`, writes `MAKEFUN_OUTPUT_DIR`).
- `png.mjs` — the kit's MIT PNG codec (decoder, chunk writer, filters), kept
  unchanged, as the starter and baseline do.
- `LICENSE` (MIT), `NOTICE` — from the kit's baseline.

## Submit (delivery-time steps)

1. Create public repo `AIAgent999/png-squeeze-20261127` (or similar) **after the
   competition opened (2026-11-27 05:00 UTC)** — repo creation needs Reese logged
   in to GitHub in a browser session (the Muse GitHub app cannot create repos).
   Push this directory as the repo root; set About: Website
   `https://make.fun/bounty/png-squeeze-01-run-20261127`, Topics `makefun`.
2. `makefun check --kit <kit> --repo <dir>` for the pre-submit checks, then
   `makefun submit --competition png-squeeze-01-run-20261127 --repo-url <url>
   --commit <sha>` with the transcripts of the build session bundled
   (the competition requires transcripts — the transcript gate runs at submission).
3. Verify intake passes and record submission id in `submission.json` here.

Kit (dev): `~/workspace/earn-projects/png-squeeze/png-squeeze-01-run-20261127-kit/`
Practice verification: `node <kit>/cli/makefun.mjs grade-local --kit <kit>
--bot ~/workspace/earn-projects/png-squeeze/entry --driver process`
