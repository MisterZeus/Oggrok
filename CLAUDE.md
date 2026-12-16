# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project

Oggrok is a client-side, in-browser file analyser for Ogg Opus files. The user picks (or drags in) audio files; the page plays them and dumps the Ogg page structure. Goal per README: show the full hierarchy — file summary → Ogg pages (headers + lacing values) → segment payloads → Opus packets/frame headers. Currently only Ogg page headers are parsed.

**Design decisions and roadmap live in [IMPLEMENTATION.md](IMPLEMENTATION.md).** Read it before starting feature work, and append new decisions to its log.

## Build / run / deploy

- No build step, no package manager, no tests, no linter. Plain HTML + vanilla JS + CSS.
- Run locally by opening `index.html` in a browser. VS Code launch config (`.vscode/launch.json`) uses the Firefox Debugger extension to launch it.
- Deployed via GitHub Pages at <https://misterzeus.github.io/Oggrok/>. Pushing to `master` publishes. Jekyll is disabled: there is no `_config.yml`, and `.nojekyll` makes Pages serve the files as they are. `web.config` is an empty IIS stub.

## Architecture

- `index.html` — page shell, file picker (`#filePicker`), drop zone (inline `ondrop`/`ondragover` handlers), output list `#list`. Has a strict **Content-Security-Policy meta tag**: scripts/styles only from `'self'` (+ inline), media from `'self' data: blob:`. Any new external resource or media source must be added to the CSP or it will be blocked. CSP violations are reported to report-uri.com.
- `assets/oggrok.js` — all logic, loaded with `defer`:
  - `FilePickerHandler` → `loadFiles` renders per-file summary HTML, an `<audio>` element from a blob URL, and a `<div id="header{i}">` container, then calls `loadFile`.
  - `loadFile` reads the file via `FileReader` as an `ArrayBuffer` → `parseFile`.
  - `parseFile` loops over Ogg pages using a **module-global cursor `readIndex`** advanced by `readXbytesFromY` / `readBytesTillNext` (scans forward for the next `OggS` capture pattern). Output is appended as `<pre>` blocks via `innerHTML`.

## Known quirks (check before assuming code is correct)

- `parseFile` reads the 27-byte Ogg page header (RFC 3533) via `bytesToUintLE` (little-endian; returns BigInt for the 64-bit granule position). The segment table is not read yet: page data is found by scanning for the next `OggS`, so it currently includes the lacing values.
- `readIndex` is global, so parsing multiple files concurrently (async `FileReader`) can interfere.
- Drag-and-drop calls `loadFile` directly, skipping `loadFiles`, so the `header{i}` container it writes into doesn't exist.
- `loadFile` slices `0..size-1`, dropping the last byte. `IntToHex` calls an undefined `parseHex`.

## Reference specs

`RFCs/` holds the Vorbis I specification (`Vorbis_I_spec.html`, from xiph.org), plus RFC 3533 (Ogg framing), RFC 5334 (Ogg media types), RFC 6716 (Opus codec), RFC 7587 (Opus RTP payload), RFC 7845 (Ogg encapsulation for Opus: OpusHead/OpusTags headers, mapping), RFC 8251 (Opus updates), and RFC 8486 (Ambisonics channel mapping families 2/3; updates 7845). Also Xiph pages: `xiph-ogg-framing.html` (page header layout, CRC-32 polynomial 0x04c11db7) and `xiph-vorbis-comment.html` (comment format used by OpusTags).
