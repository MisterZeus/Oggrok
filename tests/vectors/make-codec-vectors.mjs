// Encodes the small Ogg FLAC, Ogg Theora and Ogg Speex test files in this folder (D41) with
// ffmpeg, from its built-in test sources (sine tones and the testsrc pattern), so they carry
// no third-party content. They are committed, like the Opus vectors (D29).
//
//   node tests/vectors/make-codec-vectors.mjs [out folder]
//
// Needs ffmpeg with libtheora, libvorbis and libspeex on the PATH. "-fflags +bitexact" keeps
// the output stable for one ffmpeg version (no random serial numbers, no version-dependent
// metadata beyond the encoder tags); another ffmpeg version may give different bytes.

import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { statSync } from 'node:fs';

const out = process.argv[2] ?? dirname(fileURLToPath(import.meta.url));
const BITEXACT = ['-fflags', '+bitexact', '-flags:a', '+bitexact', '-flags:v', '+bitexact'];
const sine = (freq, rate, seconds) => ['-f', 'lavfi', '-i', `sine=frequency=${freq}:sample_rate=${rate}:duration=${seconds}`];

const FILES = {
  // 2 ch, 44.1 kHz, 16-bit, fixed 1024-sample blocks with a short last block.
  'flac-stereo.oga': [...sine(440, 44100, 2), '-ac', '2', '-c:a', 'flac'],
  // 1 ch, 48 kHz, 24-bit, fastest compression.
  'flac-mono-24.oga': [...sine(1000, 48000, 1.5), '-c:a', 'flac', '-sample_fmt', 's32', '-compression_level', '0'],
  // 160×120 at 25 fps with a keyframe every 12 frames, multiplexed with mono 22.05 kHz Vorbis.
  'theora-vorbis.ogv': ['-f', 'lavfi', '-i', 'testsrc=size=160x120:rate=25:duration=2', ...sine(330, 22050, 2),
    '-c:v', 'libtheora', '-q:v', '3', '-g', '12', '-c:a', 'libvorbis', '-q:a', '0'],
  // Narrowband (8 kHz), mono, 1 frame per packet.
  'speex-nb.spx': [...sine(500, 8000, 2), '-c:a', 'libspeex'],
  // Wideband (16 kHz), stereo (an in-band intensity stereo message before each frame), 2 frames per packet.
  'speex-wb-stereo.spx': [...sine(500, 16000, 2), '-ac', '2', '-c:a', 'libspeex', '-frames_per_packet', '2'],
  // Ultra-wideband (32 kHz), highest quality: narrowband, wideband and ultra-wideband layers.
  'speex-uwb.spx': [...sine(500, 32000, 1), '-c:a', 'libspeex', '-cbr_quality', '10'],
};

for (const [name, args] of Object.entries(FILES)) {
  const path = join(out, name);
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args, ...BITEXACT, path], { stdio: 'inherit' });
  console.log(`${name}  ${statSync(path).size} bytes`);
}
