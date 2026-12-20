# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project

Oggrok is a client-side, in-browser hex viewer for Ogg files: Opus, Vorbis, FLAC, Theora and Speex. It shows a structure tree beside a hex dump: selecting a tree node highlights its bytes, and clicking a byte selects the smallest node that contains it. Files never leave the browser.

**Design decisions and roadmap live in [IMPLEMENTATION.md](IMPLEMENTATION.md).** Read it before starting feature work, and append new decisions to its log. Phases 1 (Ogg layer + UI shell), 2 (OpusHead/OpusTags/TOC, Vorbis headers), 3 (summary, audio sync, search) and 4 (Ogg FLAC, Theora, Speex) are done.

## Build / run / test / deploy

- No build step and no package manager. Plain HTML + vanilla JS (native ES modules) + CSS.
- **ES modules do not load from `file://`**, so serve the folder: `python -m http.server 8000`, then open <http://localhost:8000/>. In VS Code, the Firefox launch configs in `.vscode/launch.json` start that server first (task `serve` in `.vscode/tasks.json`).
- Tests: open <http://localhost:8000/tests.html>. The harness has no dependencies (`tests/harness.js`). Synthetic Ogg pages come from `tests/builder.js`. The reference-file test reads `assets/ehren-paper_lights-96.opus`, which is gitignored (`assets/*.opus`), and is skipped when the file is absent. The Opus conformance vectors (`tests/vectors/testvectorNN.opus`, committed) are built with `node tests/vectors/make-opus-vectors.mjs <folder of .bit files>` from <https://opus-codec.org/docs/opus_testvectors-rfc8251.tar.gz> (D29). The small Ogg FLAC, Theora and Speex test files in `tests/vectors/` (committed) are made with `node tests/vectors/make-codec-vectors.mjs`, which needs ffmpeg with libtheora, libvorbis and libspeex (D45). Third-party sample files (Xiph Vorbis and Opus test files including malformed ones, sfiera's native FLAC files wrapped into Ogg FLAC by `tests/samples/flac-ogg.js`, and Speex, Theora and FLAC files from samples.ffmpeg.org) are fetched into gitignored `tests/samples/` with `node tests/samples/fetch-samples.mjs`. Their test (`tests/samples.test.js`) is skipped when they are absent (D31, D45).
- Deployed via GitHub Pages at <https://greeky.org/Oggrok/>. Pushing to `master` publishes. Jekyll is disabled (`.nojekyll`). `web.config` is an empty IIS stub.

## Architecture

- `index.html`: page shell. It has a strict **Content-Security-Policy meta tag**: scripts only from `'self'` (no inline scripts or inline event handlers), styles only from `'self'` (no `style` attributes in HTML strings: set styles through the CSSOM, as the tree's row indent does, D57), no plugins, `<base>` or form submission (`object-src`, `base-uri`, `form-action` are `'none'`), media from `'self' data: blob:`, plus the GoatCounter page-view counter (`gc.zgo.at` script, `greeky.goatcounter.com` for img/connect, D48). Any new external resource, media source or worker must be added to the CSP, or it will be blocked. A meta CSP cannot use `report-uri`, so `assets/js/csp-report.js` (a classic script right after the `#csp-report-uri` settings block) listens for violations and posts them to report-uri.com (D54).
- `assets/js/`. The parser modules are pure (no DOM), so they also run under Node for ad-hoc checks:
  - `bytes.js`: `ByteReader` (per-instance cursor, LE ints, BigInt 64-bit), hex/ASCII formatting.
  - `crc32.js`: Ogg CRC-32 (poly 0x04C11DB7, init 0, unreflected, no final XOR).
  - `node.js`: the node model `{type, label, ranges: [[offset, length]…], value, display, bits, children, lazy, issues, issueCounts}`. Page, packet and stream nodes also carry their parser record (`page`, `packet`, `stream`). `issueCounts` is `{error, warning, info}` for the whole subtree. The tree shows the counts inside a node as red, yellow and white badges. `lazy` builds children on first use (`childrenOf`). `findDeepestAt(root, offset, length)` drives hex→tree selection.
  - `ogg.js`: `parseOgg(bytes)` → `{root, pages, junk, streams, issues}`. `sniff(prefix)` implements the D16 accept check. Pages are located through their segment tables, and the parser resyncs on non-Ogg data or corrupt pages. Packets are reassembled per serial. Streams are grouped into chain links. Validation problems become `issues`, never exceptions.
  - `packet.js`: shared codec helpers: `issue`/`addIssue`, `packetData` (a packet's bytes, copied only if it spans pages), `PacketMap`, which turns packet-relative offsets into file `ranges` and issues, little- and big-endian reads, and `BitReader` (MSB-first bits, for FLAC, Theora and Speex).
  - `codecs.js`: the codec registry (D41). Every codec layer has the same interface (`analyze`, `children`, labels, `audioStart`, `rate`, `granuleSeconds`, `pageUnits`, `packetUnits`, `duration`, `describe`), plus `signature`, `headerKinds` and `onePerLink`, which `ogg.js` uses to detect codecs, name header packets and apply the Opus one-stream-per-link rule. `describe` also returns the summary's rows and mix tables as plain text (D55). `ogg.js`, `timeline.js` and `summary.js` go through it and never branch on codec names. A new codec is added here.
  - `granule.js`: header-placement checks shared by every codec (first packet alone, comment header on page 1, headers finishing their page, header page granules, no data), and the granule continuity check shared by FLAC and Speex (D55).
  - `opus.js`: OpusHead (mapping families 0/1/2/3/255), OpusTags, TOC and frame parsing (RFC 6716 §3, self-delimited multistream packets), and Opus layout and granule checks. `analyzeOpus` runs once per stream; `opusPacketChildren` builds a packet's nodes lazily.
  - `vorbis.js`: Vorbis identification, comment and setup headers (D17). Audio packets stay opaque apart from the packet type bit and mode. The mode block flags are read from the end of the setup header, so packet sample counts are known (D52).
  - `flac.js`: Ogg FLAC (RFC 9639): the mapping header and streaminfo, every metadata block type, and each frame's header with its CRC-8 and CRC-16 (D42). Subframes are not decoded.
  - `theora.js`: Ogg Theora: identification and comment headers (setup opaque), each frame header (intra/inter, qi), and the split keyframe granule (D43).
  - `speex.js`: Ogg Speex: header, comments, and a walk over each packet's frames by their mode bits (D44).
  - `comments.js`: the Vorbis comment block parser shared by OpusTags and the Vorbis, Theora, Speex and FLAC comment headers, including `METADATA_BLOCK_PICTURE` header decoding.
  - `timeline.js`: start and end times of audio pages, packet times, time → page and granule → page (D37). Opus time is `(granule − start − pre-skip) / 48000`, Vorbis, FLAC and Speex `(granule − start) / rate`, Theora `frames / fps`. Chain links play one after another, and the play mark follows each link's first audio stream.
  - `summary.js`: file, chain link and stream summaries (duration, bitrates, codec parameters, tags, mix tables) (D36). The codec parts come from `describe`, so neither it nor `ui/summary.js` has code per codec (D55).
  - `search.js`: parsing of offsets, times and hex/text patterns, and the byte search (D38).
  - `persist.js`: keeps the shown file (< 50 MiB) in IndexedDB so a page reload reopens it (D22). The Files pane says so and has a "Forget it" button (D54).
  - `engine.js`: re-exports the parser, timeline and summaries. `main.js` loads it with `import()`, prefetched when the browser is idle after page load, or at once when a file is opened (D47). The UI modules must not statically import `ogg.js`, `codecs.js`, `timeline.js`, `summary.js`, `ui/summary.js` or any codec module, or every codec ends up back in the eager graph. They get what they need from `main.js`.
  - `main.js`: file list, selection state, and wiring. `ui/vlist.js` is the shared virtualised list (it scales scroll positions past ~8M px). `ui/hexview.js`, `ui/tree.js`, `ui/details.js` are the panes. `ui/summary.js` renders the summary into the details pane when the file, a link or a stream is selected. `ui/player.js` syncs the `<audio>` element with pages, `ui/search.js` is the search and go-to bar, and `ui/splitters.js` makes the panes resizable (D49).
- The tree has two views of the same bytes: *Logical streams* (stream → packets) and *Ogg pages* (page → header fields, segment table, packet pieces). Pages are the codec-independent Ogg framing unit (RFC 3533). The codecs only define packets. Items are grouped in batches of 100.

## Conventions

- Every node must carry accurate byte `ranges`: hex highlighting and click-to-select depend on them.
- Attach an issue to the most specific record, with `offset`/`length` and a `spec` reference (e.g. `RFC 3533 §6`). Page issues carry a `field` key so they show on the right header field. Codec issues on a packet move to the smallest codec node covering their bytes when the packet's children are built (`placeIssues`, D25). Ogg-level packet issues carry `field: 'packet'` to stay on the packet.
- Codec checks run up front (so the issue list is complete). Codec nodes are built lazily, so do not store per-packet parse results.
- UI changes keep keyboard and screen reader access (D53): every action has a key, and the tree, hex view, issues list and splitters keep their ARIA roles and states. Cues shown by colour alone get hidden text (`.vh`), and text keeps 4.5:1 contrast, also on selection colours.
- Keep per-packet memory small. A 105 MB file has ~456k packets: the parse takes ~1 s and ~134 MB of heap. Packet records share a frozen empty `issues` list until they need one.

## Reference specs

`RFCs/` holds the Vorbis I specification (`Vorbis_I_spec.html`, from xiph.org), the Theora I specification (`Theora_spec.pdf`, from theora.org), the Speex manual (`speex-manual.pdf`, from speex.org; §7.3 is the Ogg mapping), plus RFC 3533 (Ogg framing), RFC 5334 (Ogg media types), RFC 6716 (Opus codec), RFC 7587 (Opus RTP payload), RFC 7845 (Ogg encapsulation for Opus: OpusHead/OpusTags headers, mapping), RFC 8251 (Opus updates), RFC 8486 (Ambisonics channel mapping families 2/3; updates 7845), RFC 9639 (FLAC; §10.1 is the Ogg mapping) and RFC 5574 (Speex RTP payload). Ogg Theora and Ogg Speex have no RFC. Also Xiph pages: `xiph-ogg-framing.html` (page header layout, CRC-32 polynomial 0x04c11db7), `xiph-vorbis-comment.html` (comment format used by OpusTags) and `xiph-flac-ogg-mapping.html` (the older Ogg FLAC mapping page, replaced by RFC 9639).
