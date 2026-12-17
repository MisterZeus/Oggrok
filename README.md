## Oggrok

A file analyser for Ogg files: [Opus](https://opus-codec.org/), [Vorbis](https://xiph.org/vorbis/), [FLAC](https://xiph.org/flac/), [Theora](https://theora.org/) and [Speex](https://speex.org/).

Try it [here](https://greeky.org/Oggrok/).

Pick an Ogg file from your disk, or drop it on the page, to see what is inside it. Oggrok runs entirely in your browser: the file is never uploaded anywhere.

## What it shows

The page has a structure tree beside a hex dump, and the two are linked. Selecting a node in the tree highlights its bytes, and clicking a byte selects the smallest node that contains it. A details pane shows the selected node, including bit fields broken down bit by bit.

The tree has two views of the same bytes:

- **Logical streams:** each stream with its packets, decoded by its codec.
- **Ogg pages:** each page with its header fields, segment table and the pieces of packets it carries.

What Oggrok decodes for each codec:

| Codec | Headers | Audio or video packets |
| --- | --- | --- |
| Opus | OpusHead (channel mapping families 0, 1, 2, 3 and 255) and OpusTags | TOC byte, frame count and frame lengths |
| Vorbis | Identification and comment headers. Setup header: codebook count only | Packet type only |
| FLAC | Mapping header and every metadata block type, including pictures and cue sheets | Frame header, with both CRCs checked |
| Theora | Identification and comment headers. Setup header: shown, not decoded | Frame type (keyframe or not) and quality index |
| Speex | Header and comments | Each frame's mode, including in-band messages |

Oggrok does not decode the audio or video itself.

## Features

- **Problems are flagged, not fatal.** Oggrok checks CRCs, page sequence numbers, granule positions, header layout and each codec's rules. Every problem is attached to the bytes it concerns, with a reference to the spec it breaks. The tree shows how many errors, warnings and notes each node contains, and can be filtered by severity. Damaged or non-Ogg data is skipped over and the parse carries on.
- **Multiplexed and chained files.** Streams are grouped by serial number, and chained files are shown link by link.
- **Summary.** Duration, bitrates, codec settings, tags and details of embedded pictures (such as cover art) for the file, each chain link and each stream.
- **Playback.** Audio plays in the page, and the tree and hex dump follow the page being played.
- **Search and go-to.** Jump to a byte offset or a time, or search for hex bytes or text.
- **Large files.** The views only draw what is visible, so files of 100 MB and more stay responsive.
- **Several files at once.** Open several files and switch between them. The file being viewed is reopened when you reload the page.

## Running it locally

There is no build step and no package manager: it is plain HTML, CSS and JavaScript modules. Browsers do not load JavaScript modules from `file://`, so serve the folder:

```sh
python -m http.server 8000
```

Then open <http://localhost:8000/>. The tests run at <http://localhost:8000/tests.html>.

## For contributors

- [IMPLEMENTATION.md](IMPLEMENTATION.md) has the design decisions, the roadmap and the open questions.
- [CLAUDE.md](CLAUDE.md) describes the code layout, the conventions and how the test files are made.
- [RFCs/](RFCs/) holds local copies of the Ogg, Opus, FLAC, Vorbis, Theora and Speex specifications.

Pushing to `master` publishes the site through GitHub Pages.

## Licence

[GNU General Public License v3.0](LICENSE).
