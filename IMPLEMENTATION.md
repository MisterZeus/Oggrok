# Oggrok implementation plan

Oggrok is a hex viewer for Ogg files (Opus, Vorbis, FLAC, Theora and Speex; it began with Opus only). The page shows a structure tree beside a hex dump, and the two are linked: every parsed field knows which bytes it came from.

This file is the decision log and the roadmap. Add new decisions to the log with a date, and do not rewrite old ones. If a decision is reversed, add a new entry that replaces it.

## Decision log

Decided in the planning session on 2026-12-16.

| # | Topic | Decision |
| --- | ------- | ---------- |
| D1 | Layout | **Tree + hex pane.** The left pane is a collapsible structure tree and the right pane is a hex dump. Selecting a tree node highlights its bytes. Clicking a byte selects the deepest node that contains it. A details panel shows the selected node. |
| D2 | Parse depth | **Down to Opus TOC and frame level.** That covers Ogg pages, the segment table, packet reassembly, a full decode of OpusHead and OpusTags, and for each audio packet the TOC byte and frame count/lengths (RFC 6716 §3). There is no range-coder, SILK or CELT decoding. |
| D3 | Large files | **Virtualised views.** The structure of the whole file is parsed up front. The hex and tree panes render only the visible rows. Files of 100 MB or more should stay smooth. |
| D4 | Robustness | **Validate and flag issues.** Parse as far as possible. Check CRCs, sequence numbers, granules and Opus constraints, and attach issues to nodes, which show red in the tree and appear in an issues list. Non-Opus streams (such as Vorbis or FLAC) are shown at the Ogg level only. |
| D5 | Code organisation | **Native ES modules, no bundler.** Modules do not load from `file://`, so local testing needs a static server (for example `python -m http.server`). |
| D6 | Parser/UI split | **Pure parser → node tree.** The parser takes a `Uint8Array` and returns plain data. It never touches the DOM, so it can be tested and could move to a Web Worker later. |
| D7 | Extra features | **File summary panel, audio playback sync, search/go-to.** Export (JSON, cover-art extraction) is *not* in scope for now. |
| D8 | Testing | **Lightweight, no npm.** `tests.html` runs assertions on the parser against small sample files in `testdata/`. |
| D9 | Multiple files | **One file at a time, plus a file list.** You can load several files, but one is shown at a time. Each file has its own parse result, so there is no shared cursor. |
| D10 | Ogg edge cases | **Multiplexed and chained streams are supported, grouped by serial.** Chained links (a new BOS after an EOS) appear one after another, and each has its own OpusHead. |
| D11 | Bit fields | **The hex pane highlights whole bytes, and the details panel shows the bit breakdown.** For example, a TOC byte appears as `config=10011 s=1 c=01` with each sub-field explained. |
| D12 | First milestone | **Phase 1 is a correct Ogg layer plus the new UI shell** (see Roadmap). |
| D13 | Hex row width (2026-12-16, replaces C2) | **Configurable, in powers of 2: 8, 16, 32 or 64 bytes per row, default 16.** A selector in the hex pane's toolbar changes it. When the width changes, the view keeps the byte at the top of the view in place. Row height stays fixed, so virtualisation is unaffected. |
| D14 | Remembered settings (2026-12-16) | **The chosen hex row width is saved in `localStorage`** under the key `oggrok.hexWidth` and restored on load. A missing or invalid value (anything other than 8, 16, 32 or 64) falls back to 16. Later UI preferences use the same `oggrok.` key prefix. |
| D15 | Hosting (2026-12-16) | **No Jekyll.** `_config.yml` has been removed and an empty `.nojekyll` added. GitHub Pages now serves the files as they are, including any file or folder whose name starts with `_`. |
| D16 | Accepted files (2026-12-16) | **Only valid Ogg files containing Opus or Vorbis are accepted.** The picker uses `accept=".opus,.ogg,.oga,audio/ogg,audio/opus"`. Acceptance is decided by **content**, not by MIME type or extension, because browsers often report an empty MIME type for `.opus`. A file is accepted only if it starts with `OggS` and its first BOS packet begins with `OpusHead` or `\x01vorbis`. Rejected files stay in the file list, greyed out, with the reason ("not an Ogg file" or "Ogg, but not Opus or Vorbis"). The `<audio>` player is shown only for accepted files. Vorbis header parsing is covered by D17. |
| D17 | Vorbis headers (2026-12-16, amends D4 for Vorbis) | **The three Vorbis header packets are parsed** (Vorbis I spec §4.2; comment format §5). The identification and comment headers are decoded fully. The setup header is shown as a labelled byte range with its codebook count only. Its codebooks, floors, residues and modes are not decoded. Vorbis audio packets stay opaque: decoding their mode bits needs the parsed setup header, which is out of scope. Comment parsing is shared with OpusTags. FLAC and other Ogg codecs stay at the Ogg level only. |
| D18 | First test file (2026-12-16, revised the same day) | **`assets/ehren-paper_lights-96.opus` is the first test file.** It replaces the planned `assets/sound.opus`, which was never present. The expected values for tests are listed under "Reference file" below. |
| D19 | Test files stay local (2026-12-16) | **Sample audio is not committed.** `assets/*.opus` is gitignored. Tests that need a sample file are skipped when it is missing (for example on GitHub Pages). Ogg behaviour that must always be tested uses synthetic pages from `tests/builder.js`. **Amended 2026-12-17 (D29):** the Opus conformance vectors in `tests/vectors/` are committed. They are small (about 3.4 MB), BSD-licensed, and built from public test bitstreams, so they are published on GitHub Pages along with the rest of the site. Other sample audio stays local. |
| D20 | Implementation details settled in Phase 1 (2026-12-16) | (a) **Acceptance (refines D16):** a file is accepted if *any* of its leading BOS packets is Opus or Vorbis, not only the first, so files with an Ogg Skeleton stream first still open. (b) **Tree (realises D10):** the logical view lists streams in BOS order, labelled with their chain link number when the file is chained. This is not a serial → links hierarchy, because chained links normally have different serials. (c) **Hex → tree:** a click selects the *smallest* node containing the byte. On a size tie, a descendant beats its ancestor, and otherwise the logical view beats the physical view. (d) **Lazy nodes:** page children, lacing values and packet groups are built on first expansion or lookup, so the node count stays small for big files. (e) **Resync:** non-Ogg bytes and corrupt pages become "junk" items with an error. A page counts as corrupt when its CRC fails and its length does not lead to another `OggS`, or when its header runs past the end of the file while a valid page follows. |
| D21 | Hex row width range (2026-12-17, amends D13 and D14) | **Widths are 1, 2, 4, 8, 16, 32 or 64 bytes per row, default 8.** A saved value outside that list falls back to 8. A saved 16 from before this change is still valid, so it is kept. |
| D22 | Reopen on reload (2026-12-17) | **A page reload (F5) reopens the file that was being shown, if it is smaller than 50 MiB.** After a successful parse, the file is stored in IndexedDB (database `oggrok`, store `session`, key `lastFile`); opening a file of 50 MiB or more removes the stored one. The page restores it only when the Navigation Timing type is `reload`. Any other visit (new tab, typed URL, link) deletes the stored file, so file bytes do not linger in the browser beyond the session. Only the current file is restored, not the whole file list or the selection. The file still never leaves the browser. |
| D23 | Initial tree state and naming (2026-12-17) | **On open, the tree shows both top-level views without drilling down.** "Logical streams" and "Ogg pages" start expanded. Individual streams start collapsed, so they do not push the page list out of view. The physical view is labelled **"Ogg pages"**, not "Pages", to make clear that these are codec-independent Ogg framing pages (RFC 3533). Opus and Vorbis define packets, not pages. |
| D24 | Acronyms (2026-12-17) | **Every acronym shown in the UI is an `<abbr>` whose tooltip gives the expansion** (for example BOS → "Beginning Of Stream"). The glossary lives in `assets/js/abbr.js`. Renderers pass parser text (labels, values, bit names and meanings, issue messages, spec references, file-list notes) through `abbrHtml()`, which escapes the text and wraps whole-word matches. The parser keeps emitting plain strings. A new acronym only needs a glossary entry. |
| D25 | Codec layer structure (2026-12-17, Phase 2) | **Each codec is checked once at parse time, and its tree nodes are built only when needed.** `analyzeOpus` / `analyzeVorbis` run per stream after packet assembly. They decode the headers, validate every audio packet, and record issues on the stream, its pages (granule issues carry `field: 'granule'`) and its packets. A packet node's codec children (header fields, or TOC and frames) are built lazily on expansion or hex lookup. At that point `placeIssues` moves each packet issue to the smallest child that covers its first byte and is at least as long. Ogg-level packet issues (bad CRC data, unfinished packet) carry `field: 'packet'` and stay on the packet. Codec offsets are packet-relative and go through `PacketMap`, so a field that crosses a page boundary gets two byte ranges (C1). The cross-packet checks live in the codec modules, so the planned `validate.js` is not needed. Cost on the 105 MB file: about +130 ms parse time and no measurable extra heap. |
| D26 | Chain links in the tree (2026-12-17, refines D20b) | **In a chained file, the logical view groups streams under "Chain link N" nodes**, in file order. Files that are not chained keep the flat stream list. Stream labels add a codec summary: channel count and duration for Opus (`(last granule − pre-skip) / 48000`), and channels, sample rate and duration for Vorbis (`last granule / rate`). |
| D27 | Severity of Opus granule and layout findings (2026-12-17) | **Breaking a MUST in RFC 7845 is an error.** That covers a non-zero header page granule, OpusHead not alone on page 0, OpusTags not starting on page 1 or not finishing its page, a first audio page granule below its samples, and a later page granule that is not the previous granule plus the samples that complete on the page. **Legal but notable cases are info:** a cropped start (initial granule above the samples) and end trimming on the EOS page. Trimming more than the last packet holds is a warning (a SHOULD). The continuity check restarts after a sequence gap or a malformed packet. For Vorbis, a non-zero header page granule is a warning, and no audio granule checks are made (packet durations need the setup header, D17). |
| D28 | Comment details (2026-12-17) | **The shared comment parser checks lengths against the packet, UTF-8 validity and field names** (ASCII 0x20–0x7D without `=`). For Opus it also checks `R128_TRACK_GAIN` / `R128_ALBUM_GAIN` (integer, at most 6 characters, at most one each) and notes `REPLAYGAIN_*` tags as info. `METADATA_BLOCK_PICTURE` values are recognised and their header is decoded (picture type, MIME type, description, dimensions, data length). The image itself is not extracted (D7). Data after the OpusTags comment list is shown as padding, or as data to preserve when its first bit is set. |
| D29 | Opus conformance vectors (2026-12-17, follows D19) | **The 12 RFC 6716 / RFC 8251 test vector bitstreams are wrapped in Ogg Opus files for testing.** `tests/vectors/make-opus-vectors.mjs` (Node) reads the opus_demo `.bit` files from <https://opus-codec.org/docs/opus_testvectors-rfc8251.tar.gz> and writes `tests/vectors/testvectorNN.opus`. The `.bit` files in the older `opus_testvectors.tar.gz` are byte-identical; only the reference decoder outputs differ. Packets are copied unchanged. OpusHead has 2 channels (1 for vector 12, which is mono only) and pre-skip 312, and pages close at 4096 body bytes or 255 lacing values, as in libogg, so long packets continue across pages. The `.opus` files are committed (an exception to D19), and their test is skipped if they are absent. All 12 parse with no issues, and their packet, sample and granule totals match the source. |
| D30 | Tree collapse/expand buttons (2026-12-17) | **"−" next to the Structure title collapses every expanded node inside the selected node, and "+" expands one more level per click.** If the selected node is collapsed, "+" expands just it. Otherwise it expands every collapsed node that is visible inside it. A full recursive expand is not offered: expanding a 105 MB file's ~456k packets would build every packet's codec nodes. Each click expands at most 2000 nodes, in tree order. Arrow-key moves in the tree scroll the selection into view. |
| D31 | Third-party sample files (2026-12-17, follows D19) | **Xiph's Vorbis test files and the Opus container test vectors are used for testing but not committed.** `tests/samples/list.js` lists 15 files from <https://people.xiph.org/~xiphmont/test-vectors/vorbis/> and 23 from <https://people.xiph.org/~tterribe/opus/container_test_vectors/> (including its `malformed/` folder). The ambisonics files (16 to 31 MB each) are left out. `node tests/samples/fetch-samples.mjs` downloads them into `tests/samples/vorbis/` and `tests/samples/opus/` (gitignored, about 33 MB), because neither listing states a licence. `tests/samples.test.js` checks each file's stream count, codec and expected errors and warnings. Clean files are strict (no other errors or warnings). Malformed files only need their documented faults. It then runs hex → tree lookups at spread offsets and at up to 100 issue offsets, because building every node is too slow (about 35 µs per node, 25 s for `psycho0.opus`). The test is skipped if no sample is present. Findings: `test-short2.ogg`, `one-entry-codebook-test.ogg` and `tron.6ch.tinypkts.opus` are truncated on the server. `test-short.ogg` and `chain-test3.ogg` start audio on the setup header's page (Vorbis I §A.2). The fault in `out-of-spec-blocksize.ogg` is in the audio packets, which are not decoded (D17). |
| D32 | Negative granules, empty streams, late Opus BOS (2026-12-17, refines D20b and D27) | (a) **A granule position below −1 is invalid.** It is an error for Opus (RFC 7845 §4.5: "granule positions are non-negative") and a warning for Vorbis (Vorbis I §A.2: "a valid granule position must be positive"). The message and the Granule position field show the stored 64-bit value (for example `0xFFFFFFFFF248F1FF`). A negative granule is not used as a reference point: the Ogg layer's "goes backwards" check skips it, the Opus continuity check restarts after it, and it is not taken as the stream's last granule for the duration. This also covers granule spans that overflow 64 bits (`psycho2.opus`): that can only happen when a granule is negative. (b) **A stream whose headers are complete but which has no audio packet gets a warning** ("No audio data"), for Opus and Vorbis. The specs do not require audio, but players such as opusfile have failed on such links (opusfile issue 2326). (c) **An Opus BOS page after data pages, while an Opus stream of the current link has not ended, starts a new chain link**, with a warning on the BOS page (RFC 7845 §9: one Opus stream per link). The unfinished stream keeps its "no EOS page" warning, and it no longer holds later links back, because a new link starts once no stream *of the current link* is open. A late BOS of any other codec is still a multiplexing warning (RFC 3533 §4). |
| D33 | Issue order (2026-12-17) | **Issues are listed by severity (error, warning, info), then by file offset.** This applies to the file's Issues panel and to a node's issues in the details pane. Sorting happens before the 2000-item cap, so errors are never cut off by earlier warnings. The parser's own `issues` arrays keep their order; the UI sorts a copy. |
| D34 | Issue badges by severity (2026-12-17) | **The tree shows a separate circled count for each severity inside a node:** red for errors, yellow for warnings, white for info. Before, one red count covered all three, so a file with only info (for example `chain_offset.opus`, 64 "End trimming" notes) looked as if it had errors. Nodes carry `issueCounts` (`{error, warning, info}`) instead of a single `issueCount`. Nodes with no issues share a frozen zero object. The details pane lists the counts inside a node by severity, and the Issues panel heading shows only the non-zero counts, info included. |
| D35 | Tree severity filter (2026-12-17) | **Buttons next to the Structure heading filter the tree by issue severity.** "All" shows every node. The red, yellow and white buttons reuse the D34 badge colours, show the file's count for that severity, and toggle independently: with any on, a node is shown only if its subtree (`issueCounts`) has an issue of a selected severity. A severity with no issues is disabled. The filter only hides rows; it does not expand anything. The selected node and its ancestors always stay visible, so hex and issue clicks still land on a row. |
| D36 | Summary (2026-12-17, Phase 3; amends D26 and the Phase 3 duration formula) | **The summary appears in the Details pane when the file, a chain link or a logical stream is selected.** There is no separate pane. The file is selected when it opens, so its summary shows first. *File:* duration, average bitrate (all bytes), chain link, stream, page and packet counts. With one audio stream, that stream's full summary follows. Otherwise a table has one row per stream, up to 200 rows. *Link:* start time, duration, bitrate, bytes, and each stream's summary. *Stream:* duration, average bitrate (all bytes of its pages, Ogg overhead and headers included), peak bitrate, page, packet and byte counts, vendor and tags (`METADATA_BLOCK_PICTURE` shown as its decoded header, D28). Opus adds channels, input rate, pre-skip, output gain, mapping family and stream counts, and the audio packets counted by mode, bandwidth, frame size and mono/stereo coding, from the TOC of each packet's first Opus packet. Vorbis adds the sample rate, nominal and min/max bitrate, block sizes and codebook count. **Peak bitrate** is the highest rate over any run of consecutive audio pages that lasts at least 1 s, counting whole pages. It is not shown for streams shorter than 1 s. The Opus counters are filled in `analyzeOpus` (a few small objects per stream, nothing per packet). **Opus duration now subtracts the start position:** `(last granule − start − pre-skip) / 48000`, where start is the first audio page's granule minus the samples that complete on it, when that is positive (a cropped start, RFC 7845 §4.5; opusfile does the same). Without this, `chain_nooffset.opus`, whose links carry granules on from the previous link, added up to 3,109 s instead of 91.45 s. The stream labels from D26 use the same formula. Vorbis stays `last granule / rate`, because Vorbis packet durations need the setup header (D17). |
| D37 | Audio sync (2026-12-17, Phase 3) | **`timeline.js` gives each audio page a start and end time.** A page ends at its granule's time. It starts where the stream's previous timed page ended. The first audio page starts at its end minus its samples (Opus) or at the link start (Vorbis). Pages on which no packet ends share the span of the page where their packet ends. Chain links play one after another, and each lasts as long as its longest stream. **A packet's time:** Opus counts back from the granule of the page where the packet ends, using the durations of the packets that end there. Vorbis divides that page's span evenly among them (an approximation; D17). **Play position:** each link's first timed stream is searched (binary search) for the page that plays at the audio element's `currentTime`. That page gets a pink bar in the tree and a pink underline in the hex view, without changing the selection. **Controls under the player:** "Seek on click" (default on) moves the audio to the time of a page or packet selected in the tree or hex view. Selecting any node inside one counts too, for example a TOC byte. "Follow" (default off) selects each page as playback reaches it. Both are saved under `oggrok.seekOnClick` and `oggrok.followPlayback` (D14). The Details pane shows "Plays at" for nodes that have a time. Page, packet and stream nodes carry a reference to their parser record (`page`, `packet`, `stream`). This assumes the browser counts time from the first sample after pre-skip and plays chained links back to back. Checked in headless Edge with a single-link Opus file. Firefox and chained playback are not checked yet (see the open questions). |
| D38 | Search and go-to (2026-12-17, Phase 3) | **A bar under the hex toolbar has six modes:** offset (decimal, `0x1A2B` or `1A2Bh`), page (sequence number, as in the tree labels), granule (the first page of each stream whose granule is at least the value), time (seconds or `m:ss.s`; it also seeks the audio), hex bytes (`4F 67 67 53`, `??` for any byte), and text (UTF-8, with an "Ignore case" option for ASCII letters, on by default). A page number or granule can match several pages, for example one per chain link. Pressing Enter again steps through them, and the status line says "2 of 67". Byte searches start at the selected node and wrap around once. Enter or F3 finds the next match, and Shift+Enter or Shift+F3 the previous one. Ctrl+F focuses the bar and Ctrl+G switches to offset mode. A match selects the smallest node that covers it and is outlined in yellow in the hex view. The mode is saved under `oggrok.searchMode`. Searching 105 MB with no match takes about 150 ms (about 340 ms with Ignore case), because it anchors on `indexOf` and `lastIndexOf`. |
| D39 | No duplicate files (2026-12-17) | **A file already in the file list is not added again**, whether it is picked, dropped, or repeated within one batch. Browsers do not expose a file's path, so a file counts as the same when its name, size and modification time all match. Two different files that match on all three are treated as one. If nothing new was added and the re-added file is ready and not shown, it is opened. |
| D40 | Bandwidth acronyms (2026-12-17, follows D24) | **Opus packet labels in the tree show the bandwidth as NB, MB, WB, SWB or FB** (RFC 6716 §2) instead of the full word, so rows stay short. The five are in the D24 glossary, so each is an `<abbr>` that expands to its name and audio bandwidth. The TOC field and the summary still spell the name out. Because MB now means medium-band, sizes in messages use MiB. Mapping family 1 speaker positions use the same approach: FL, FC, FR, SL, SR, RL, RR and RC, keeping the Vorbis spec's "rear" rather than ffmpeg's "back". The first Vorbis header is labelled "Vorbis ID header". Issue messages keep the full words. |
| D41 | More codecs (2026-12-17, Phase 4; amends D4, D16, D17 and D37) | **Ogg FLAC, Ogg Theora and Ogg Speex are decoded, down to frame headers**, like Opus (D2), not just at the Ogg level as D4 and D17 had them. A file is accepted (D16) if any of its leading BOS packets is Opus, Vorbis, FLAC, Theora or Speex. Skeleton-only and unknown streams are still rejected, as is the pre-1.1.1 Ogg FLAC layout (no `0x7F "FLAC"` mapping header), which RFC 9639 does not define. The picker also takes `.ogv`, `.spx` and `video/ogg`. **Codec layers share one interface** in `codecs.js` (`analyze`, `children`, labels, `audioStart`, `rate`, `granuleSeconds`, `pageUnits`, `packetUnits`, `duration`, `describe`). `ogg.js`, `timeline.js` and `summary.js` no longer branch on codec names. Granule checks shared by FLAC and Speex live in `granule.js`. **Playback stays on the `<audio>` element.** Theora streams get times in the tree, but there is no video view. **The play mark (D37) follows each link's first audio stream** rather than its first stream, because an Ogg Theora file puts its Theora BOS first (Theora spec §A.3.2). |
| D42 | Ogg FLAC checks (2026-12-17, RFC 9639) | The first packet (mapping 1.0, header count, `fLaC`, streaminfo) must be alone on page 0. Then come one metadata block per header packet, and one frame per audio packet. A header count of 0 means "read blocks until the last-block flag or a frame sync". All seven block types are decoded: streaminfo, padding (must be zero), application, seek table (sorted, unique, placeholders last), Vorbis comment (the shared parser with field names up to 0x7E), cuesheet with tracks and index points, and picture. Every audio frame's header is decoded (block size, rate, channels and stereo coding, bit depth, the UTF-8-like coded number, uncommon sizes and rates), and its **CRC-8 and CRC-16 are checked**. That costs about 100 ms per 38 MB of FLAC data. A 5-minute noise file (38 MB, 12,922 frames) parses in about 290 ms. Further checks: the blocking strategy must not change, and frame or sample numbers must follow on (warning). Block and frame sizes are checked against streaminfo; a repeated finding is reported once, with "and N more frames like it". Rate, channel or depth changes are reported where they change. Header page granules must be 0, and audio starts on a fresh page (errors). Audio granules are checked for continuity (warning), and a granule above the first page's samples is an info note (allowed for live streams). Streaminfo's total samples are compared with the granule span. Severities: MUST in RFC 9639 → error; mapping SHOULDs (Vorbis comment first) → warning. |
| D43 | Ogg Theora checks (2026-12-17, Theora I spec) | Headers: the identification header is decoded fully (version 3.2.x, geometry, frame rate, aspect, colour space, bitrate, quality, KFGSHIFT, pixel format; reserved bits and pixel format 1 are errors). The comment header goes through the shared parser. The setup header stays opaque (as Vorbis, D17), and reserved header types 0x83–0xFF are noted and ignored. Placement (§A.2): the identification header alone on page 0, the comment header starting page 1, data on a fresh page, header granules 0. Each data packet's frame header is read (intra or inter, qi values, reserved bits); an empty packet is a dropped frame, and the first frame must be intra. **The granule is checked frame by frame**: the high bits must count frames up to the last keyframe, and the low bits the frames since it. VREV 0 streams are read with the +1 offset (§A.2.3). Overflowing KFGSHIFT is an error. Time = frames / (FRN/FRD). |
| D44 | Ogg Speex checks (2026-12-17, Speex manual) | The 80-byte header is decoded and checked (version ID, header size, mode 0–2, channels 1–2, frame size 160 << mode, frames per packet), then the comment header (shared parser, no framing bit) and `extra_headers` packets. Header granules should be 0 (warning; the manual has no MUSTs). **Each audio packet's frames are walked by their mode bits**, as libspeex's decoder does. A narrowband frame's size follows from its mode (table 9.1), and wideband and ultra-wideband layers follow theirs (table 10.1). In-band messages (mode 14, including the per-frame intensity stereo message) are skipped by code size (table 5.1), mode 15 ends the packet, and mode 13 stops the walk (application-defined). Fewer frames than the header's frames-per-packet, reserved modes and overruns are warnings. Granules are checked for continuity (warning). A first page below its samples is an info note, because encoders subtract their lookahead (40, 143 or 349 samples in ffmpeg's output). An early end on the EOS page is end trimming (info). Duration = (last granule − start) / rate. |
| D45 | Test files for the new codecs (2026-12-17, follows D29 and D31) | **Committed:** `tests/vectors/make-codec-vectors.mjs` uses ffmpeg (libtheora, libvorbis, libspeex) to encode its own test sources (sine tones, `testsrc`) into six small files: two Ogg FLAC (stereo 16-bit; mono 24-bit), Theora + Vorbis, and Speex narrowband, wideband stereo with 2 frames per packet, and ultra-wideband (about 130 KB in all). `-fflags +bitexact` on the output makes them repeatable for one ffmpeg version. **Fetched, gitignored:** the seven native FLAC files of <https://github.com/sfiera/flac-test-files> (1 to 8 channel layouts; GPL-2.0, which is why they are not committed next to this GPL-3.0 code) are wrapped into Ogg FLAC by `tests/samples/flac-ogg.js`. The wrapper copies blocks and frames unchanged, but moves the Vorbis comment block to follow the streaminfo, as RFC 9639 §10.1 asks. Five files come from the FFmpeg sample archive: speexenc `talk109-q5.spx` (122,114 packets, ultra-wideband at 48 kHz), two old libtheora files (granules on pages where no packet ends, and one cut off on the server), libFLAC `01_-_dungeon.ogg`, and the pre-1.1.1 `old_flac_in_ogg_flac_1_0_4.ogg` (not decoded). <https://speex.org/samples/> only offers decoded WAV files, so it has no Speex bitstreams to test. |
| D46 | Reference specs (2026-12-17) | Added to `RFCs/`: RFC 9639 (FLAC, including the Ogg mapping, §10.1), RFC 5574 (Speex RTP payload, for the mode tables), `xiph-flac-ogg-mapping.html` (the older Xiph page that RFC 9639 replaces), `Theora_spec.pdf` (from theora.org) and `speex-manual.pdf` (from speex.org). Ogg Theora and Ogg Speex have no RFC, so their Xiph documents are the reference. |
| D47 | Lazy parser loading (2026-12-18) | For better audit scores (unused JS, critical request chain, time to interactive), the parser and everything that needs the codec layers load through `import('./engine.js')` instead of static imports. `engine.js` re-exports `parseOgg`, `sniff`, the timeline functions, `summarize` and `summaryHtml`. The eager graph is now the UI shell: 12 modules, about 64 KB, down from 26 modules and 256 KB. `main.js` prefetches the engine with `requestIdleCallback` (or `setTimeout` where that is missing) after the `load` event. A file opened, dropped or restored (D22) before then waits for it in `checkFile`, with "Loading the parser…" in the busy indicator. A failed load marks that file as an error and lets the next file try again. All codecs are still fetched together, so this does not save bandwidth: fetching only the codecs a file uses would make `parseOgg` async, and was turned down. `PlayerSync` and `SearchBar` take `pageAtTime` and `pagesAtGranule` from `main.js` instead of importing `timeline.js`, because that import would pull every codec into the eager graph. UI modules must not import parser or codec modules statically. |
| D48 | Page-view counting (2026-12-18) | **GoatCounter counts page views** (`greeky.goatcounter.com`), the same setup as the Choir Practice Helper site. `index.html` loads the versioned `https://gc.zgo.at/count.v5.js` with `async` and its Subresource Integrity hash. GoatCounter says versioned files never change, unlike the unversioned `count.js`, which would stop matching its hash on the next release and so stop counting. Moving to a later version is a deliberate change of URL and hash together, taken from <https://www.goatcounter.com/help/countjs-versions>. The CSP allows `https://gc.zgo.at` in `script-src`, and `https://greeky.goatcounter.com` in `img-src` (its pixel fallback) and `connect-src`. The script is allowed by host, not by its hash: a hash in `script-src` would make browsers ignore `'unsafe-inline'`. Only page views are sent; file contents never leave the browser. |
| D49 | Resizable panes (2026-12-18, amends D1) | **The panes can be resized by dragging the 1px lines between them.** The layout is three grid columns: Files over Structure, Hex, and Details over Issues. `ui/splitters.js` drives four splitters: the two column borders and the line inside each side column. Sizes are kept as fractions of the layout (columns) or of their column (Files, Details), so they scale with the window, and are saved in `localStorage` under `oggrok.layout`. Until it is dragged, Files keeps its content-based height (at most 32vh). Limits: side columns at least 180px (left) and 200px (right), Hex at least 240px, side panes at least 60px. A splitter can be focused and moved with the arrow keys (16px, 64px with Shift), and double-clicking it restores the default size. |
| D50 | Packets that end with no bytes on a page; keyboard file picker (2026-12-19) | **A page's `packets` list holds every packet that has bytes on the page or ends on it.** A packet whose length is a multiple of 255 can end with a 0 lacing value alone on the next page. Before, `addPiece` left it off that page's list, so the header placement checks (`checkFreshPage`, `checkAlone`, and the Opus and Vorbis versions) reported a valid layout as an error, and `packetTime` lost the packet's time. Empty packets (a single 0 lacing value, such as a dropped Theora frame) are now listed on their page too. The Ogg pages view still shows only the pieces with bytes. **"Open files…" is a real `<button>`** that opens the hidden file input, so the keyboard can reach it (Tab, then Enter or Space). Before, it was a `<label>` around an `<input hidden>`, and neither of those can be focused. |
| D51 | Header-only reads; one hex render per selection (2026-12-19) | **Reading a frame header no longer copies or checksums the whole frame.** `packetPrefix(bytes, packet, n)` (packet.js) returns a packet's first `n` bytes, as a view when they lie in its first piece. Theora analysis and tree labels read 4 bytes, enough for the 25-bit frame header. `flacPacketSamples`, which works out packet times, reads 18 bytes and calls `parseFrameHeader(d, false)`. That skips the frame-wide CRC-16 and gives the same block size and fatal result as the whole frame. The tree and details still check the CRC-16. **The hex view repaints at most once per animation frame.** `setSelection`, `setMatch`, `setPlaying` and `reveal` schedule a render instead of rendering at once. `setMatch` and `setPlaying` do nothing when the range has not changed. A direct `VirtualList.render()` cancels a scheduled render. Before this change, one tree click rendered the hex view twice, a search hit three times, and playback once per `timeupdate` event. Old and new parsers give identical issues, packet times and labels on every test vector and sample file. |

### Defaults chosen by Claude (not yet discussed, so challenge them if you disagree)

| # | Topic | Default |
| --- | ------- | --------- |
| C1 | Non-contiguous nodes | A packet that spans pages lives in several byte ranges, so a node holds `ranges: [[offset, length], ...]`, not a single range. |
| C2 | Hex row width | *Replaced by D13.* Rows keep an offset column and an ASCII column. |
| C3 | Parsing thread | Parse on the main thread at first. Move the parser to a Worker only if large files measurably freeze the UI. The CSP would then need `worker-src 'self'`. |
| C4 | Colour coding | Colour comes from the node type (Ogg header, segment table, OpusHead, OpusTags, audio packet, TOC), not from the depth in the tree. |
| C5 | Styling | Hand-written CSS in `assets/oggrok.css`, dark "hex editor" look, no framework. |

## Architecture

### Planned file layout

```plaintext
index.html                 page shell (CSP meta stays), <script type="module" src="assets/js/main.js">
assets/oggrok.css
assets/js/
  main.js                  wiring: file list, selection state, events
  bytes.js                 ByteReader (cursor object, LE ints, BigInt for 64-bit), hex/ASCII helpers
  timeline.js              page and packet playback times, time → page, granule → page  [Phase 3, D37]
  summary.js               file, link and stream summaries  [Phase 3, D36]
  search.js                offset, time and pattern parsing; byte search  [Phase 3, D38]
  crc32.js                 Ogg CRC-32 (poly 0x04c11db7, init 0, no reflection, no final XOR)
  node.js                  node constructors and helpers (findDeepestAt(offset), flatten for tree)
  ogg.js                   pages, segment table, packet reassembly, logical streams, chain links
  packet.js                issues, packet bytes, PacketMap (packet offset → file ranges)  [added in Phase 2]
  opus.js                  OpusHead, OpusTags, TOC and frame parsing
  vorbis.js                Vorbis identification, comment and setup headers (D17)
  flac.js                  Ogg FLAC: mapping header, metadata blocks, frame headers and CRCs  [Phase 4, D42]
  theora.js                Ogg Theora: headers, frame headers, keyframe granules  [Phase 4, D43]
  speex.js                 Ogg Speex: header, comments, frame walk by mode bits  [Phase 4, D44]
  codecs.js                the codec layers behind one interface  [Phase 4, D41]
  granule.js               granule and header placement checks shared by FLAC and Speex  [Phase 4]
  comments.js              Vorbis comment block parser, shared by OpusTags and the Vorbis, Theora, Speex and FLAC comment headers
  ui/tree.js               virtualised tree
  ui/hexview.js            virtualised hex + ASCII, range highlighting
  ui/details.js            selected node: value, offset, length, bit breakdown, issues
  ui/summary.js            file summary panel
  ui/player.js             <audio> sync
  ui/search.js             go-to offset, page or granule, and hex/ASCII search
tests.html                 browser test runner
tests/*.test.js
testdata/*.opus            small sample files (see open questions)
```

### Node model

```js
{
  type,        // 'file' | 'stream' | 'link' | 'page' | 'pageHeader' | 'field' | 'segmentTable'
               // | 'packet' | 'opusHead' | 'opusTags' | 'audioPacket' | 'toc' | 'frame' ...
  label,       // shown in the tree, e.g. "Page 3 (serial 0x1A2B, granule 960)"
  ranges,      // [[offset, length], ...] in file bytes (C1)
  value,       // decoded raw value (Number, BigInt, string, Uint8Array)
  display,     // human-readable value (optional)
  bits,        // optional [{name, msb, lsb, value, meaning}] for D11
  children,    // []
  issues,      // [{severity: 'error'|'warning'|'info', message, spec}]  spec e.g. "RFC 7845 §5.1"
}
```

The parse result is `{ root, pages[], streams{serial → {links[], packets[]}}, issues[], summary }`. The flat arrays exist so that search, summary and audio sync can index directly, without walking the tree.

### Tree shape

```plaintext
File
├─ Stream serial 0x…  (Opus)
│  └─ Link 0          (chained streams only; otherwise omitted)
│     ├─ OpusHead     (packet → fields)
│     ├─ OpusTags     (vendor, comments)
│     └─ Audio packets (grouped in batches of 100 or so to keep the tree usable)
│        └─ Packet n  → TOC (bits) → frames
└─ Ogg pages (physical view)
   └─ Page n → header fields, segment table (lacing values), packet pieces
```

There are two views of the same bytes. The *logical* view shows streams → packets, and the *physical* view shows pages → segments. Both reference the same file offsets, so hex highlighting works from either view.

## Validation checklist

These checks produce issues. They do not stop parsing.

**Ogg (RFC 3533)**

- The capture pattern is `OggS`, and the version is 0. On a mismatch, resync by scanning for the next `OggS` and report the skipped bytes.
- The CRC-32 matches. Compute it with the CRC field zeroed.
- Page sequence numbers are contiguous per serial.
- BOS is on the first page of a stream and EOS on the last. No pages follow EOS for that serial, except in a new chain link.
- The granule is -1 (all bits set) when no packet completes on the page. Otherwise, granules do not decrease.
- The last page's segment table does not end mid-packet (truncated file).

**Ogg Opus mapping (RFC 7845, RFC 8486)**

- OpusHead: the magic is correct, the version's major nibble is 0, channels ≥ 1, mapping family 0 implies channels ≤ 2, the family 1/2/3 tables are consistent, and output gain and pre-skip are decoded.
- OpusHead fills the first page alone, and OpusTags starts on the second page. Audio starts on a fresh page after the tags.
- OpusTags: the magic is correct, the lengths stay in bounds, and comments are UTF-8 `KEY=value`.
- Granule semantics: the first audio page's granule is consistent with its packet durations, and end trimming is detected and reported.

**Ogg Vorbis headers (Vorbis I spec §4.2, §5)**

Every header packet starts with a packet type byte (1, 3 or 5) followed by `vorbis`.

- Identification header (type 1): `vorbis_version` is 0, `audio_channels` > 0 and `audio_sample_rate` > 0. Bitrate maximum, nominal and minimum are signed 32-bit values, where 0 means "unset". `blocksize_0` and `blocksize_1` are 4 bits each, `blocksize_0` in the low nibble. Each is an exponent from 6 to 13, and `blocksize_0` ≤ `blocksize_1`. The framing bit is set. The header fills the first page alone.
- Comment header (type 3): the vendor string and `KEY=value` comments use the same checks as OpusTags. The framing bit after the last comment is set.
- Setup header (type 5): it follows the comment header, and the codebook count is read. Anything that does not start with `\x05vorbis` is flagged.
- Audio packets: the first bit is 0. Audio starts on a fresh page after the setup header.
- Granule: the position counts PCM samples at `audio_sample_rate`, with no pre-skip. Duration is the last granule divided by the sample rate.

**Ogg FLAC (RFC 9639), Ogg Theora (Theora spec), Ogg Speex (Speex manual)**

See D42, D43 and D44 for the full lists. In short: header packets decoded and placed as the mapping requires, header granules 0, every FLAC frame header and both CRCs, every Theora frame header and its keyframe/offset granule, every Speex frame walked by its mode bits, and granule continuity.

**Opus packets (RFC 6716 §3.4, R1–R7)**

- Packet length > 0. Frame-length coding (1–2 bytes) is valid, the code 3 count byte is valid (v, p, M), and padding is within bounds.
- Total duration ≤ 120 ms. Code 1 has equal frame sizes, and the code 2 first-frame length is ≤ the remaining bytes.

## Reference file

`assets/ehren-paper_lights-96.opus` ("Paper Lights" by Ehren Starks, CC BY-NC-SA 1.0, via magnatune.com). These values were checked on 2026-12-16 with an independent Python parse, and the tests should assert them:

| Property | Expected |
| ---------- | ---------- |
| Size | 2,629,170 bytes |
| Pages | 231 (sequence 0–230), all CRCs valid |
| Logical streams | 1, serial 905075526 (0x35F25B46) |
| Page 0 | offset 0, BOS, granule 0, 1 segment (OpusHead) |
| Page 1 | offset 47, granule 0, 2 segments (OpusTags) |
| Page 2 | offset 373, granule 48000, 54 segments (first audio) |
| Page 230 | offset 2,629,119, EOS, granule 10,949,476, 6 segments |
| OpusHead | version 1, 2 channels, pre-skip 356, input rate 44100 Hz, gain 0, mapping family 0 |
| OpusTags | vendor `libopus 1.0.1-rc3`, 8 comments (ENCODER, artist, title, album, date, copyright, license, organization) |
| Duration | (10,949,476 − 356) / 48000 = 228.107 s |
| Average bitrate | ≈ 92.2 kbit/s (whole file) |
| First audio packet TOC | 0xFC: config 31 (CELT, fullband, 20 ms), stereo, code 0 |

## Roadmap

### Phase 1: Ogg layer and UI shell (D12): done 2026-12-16

All steps below are implemented. There are 20 tests: 19 synthetic and 1 on the reference file. They pass in Node and in headless Edge. A 105 MB chained file parses in about 1 s with about 134 MB of heap.

1. Refactor into ES modules (D5) and serve locally over HTTP. Update CLAUDE.md run instructions.
2. Write `ByteReader` with a per-parse cursor. This replaces the global `readIndex`.
3. Parse Ogg pages from the 27-byte header **and the segment table**. Locate the data from the lacing values, not by scanning for `OggS`. Do resync scanning only on errors.
4. Reassemble packets per serial across pages, with multi-range packet nodes (C1).
5. Check CRC-32, sequence and BOS/EOS.
6. Build the UI shell: file list (D9), virtualised hex pane with selectable row width (D13), tree, details panel, and two-way highlighting.
7. Route drag-and-drop through the same path as the picker, and apply the content-based acceptance check (D16) to both.
8. Add `tests.html` with Ogg-level tests.

This phase also fixes the known quirks: the global `readIndex`, drag-and-drop skipping `loadFiles`, the dropped last byte, and the undefined `parseHex`.

### Phase 2: Codec layer: done 2026-12-17

- OpusHead (including channel mapping families 0/1/2/3), OpusTags (including recognising `METADATA_BLOCK_PICTURE` without extracting it), and the TOC with frame parsing, including the self-delimiting framing of multistream packets (RFC 6716 Appendix B).
- Vorbis identification, comment and setup headers (D17), using the shared comment parser.
- Opus and Vorbis validation, and the bit-field breakdown in the details panel (TOC byte, frame count byte, OpusHead version, Vorbis block sizes and framing bits).
- Chained-stream links (D26).

There are now 39 tests: 38 synthetic and 1 on the reference file. They pass in Node and in headless Edge. The reference file now has one issue, an info note: end trimming discards the last 284 samples. The 105 MB chained file parses in about 0.95 s with about 122 MB of heap.

### Phase 3: Features: done 2026-12-17

- Summary (D36): duration (per link: Opus `(last granule − start − pre-skip) / 48000`, Vorbis `last granule / sample rate`), average and peak bitrate, channel count, sample rate, vendor and tags, and page and packet counts. Opus files also show the mix of modes, bandwidths and frame sizes. Vorbis files also show the nominal bitrate and block sizes.
- Audio sync (D37): clicking a packet or page seeks to its time, using the duration formulas above. Playback marks the current page, and "Follow" selects it.
- Search and go-to (D38): offset (hex or decimal), page number, granule or time, and hex-byte and text search.

There are now 56 tests, 11 of them new (timeline, summary, search). They pass in Node and in headless Edge. On the reference file, the summary gives 228.107 s, 92.2 kbit/s average, 98.8 kbit/s peak, and 11,406 audio packets, all CELT fullband 20 ms stereo. The timeline and summary add about 15 ms to a 105 MB file.

### Phase 4: More codecs: done 2026-12-17

- Ogg FLAC (D42), Ogg Theora (D43) and Ogg Speex (D44), behind the shared codec interface (D41).
- Generated and third-party test files for them (D45), and their specs in `RFCs/` (D46).

There are now 69 tests, 11 of them new, and all of them pass both in Node and in the browser (`tests.html` in Firefox Developer Edition). All 50 third-party sample files give their expected issues.

## Open questions

- **Chained files in the `<audio>` element (D37):** the timeline assumes that chain links play back to back from time 0. Browsers differ in how they play chained Ogg. Check in Firefox and Chrome that the play mark follows `chain_offset.opus` and `chain-test1.ogg` across link boundaries.
  - *Firefox Developer Edition (2026-12-18):* the play mark follows `chain_offset.opus` correctly. `chain_nooffset.opus` (67 links, each one audio page of about 1.37 s, granules carried on from the previous link, which RFC 7845 allows) plays choppily and the player shows no length. Following jumps about, because the tree can only follow Firefox's clock. Oggrok and opusfile both give 91.45 s, so this looks like a Firefox limitation rather than ours; Oggrok never touches the audio ("Follow" selects pages and does not seek). Still to check: `chain-test1.ogg` in Firefox, and both files in Chrome. If Chrome plays `chain_nooffset.opus` smoothly, report it to Firefox with the file attached.

- **More samples:** Phase 2 was built and tested on synthetic streams plus the one stereo reference file. Real local samples would still help: mono, multichannel (mapping family 1), ambisonics (family 2 or 3), a file with embedded cover art, and at least one Ogg Vorbis file. Chained and corrupted cases are covered synthetically. Under D19 these stay local and gitignored (add `assets/*.ogg` to `.gitignore` when a Vorbis sample arrives).
- **Video view for Theora (D41):** files with Theora play through the `<audio>` element. A `<video>` view would only help in Firefox, the one major browser that still plays Theora.
- **Speex frame walk (D44):** it follows the frame sizes in the Speex manual and matches every packet of speexenc and ffmpeg output tested so far. Mode 13 (application-defined in-band data) stops the walk, because the manual and libspeex disagree on its size field.
- **Parsing in a Worker (C3):** a 105 MB file blocks the main thread for about 1 s. That is acceptable for now. Revisit if bigger files matter.
