// Third-party sample files (D31, D41): [local path under tests/samples/, source URL].
// Shared by fetch-samples.mjs (Node) and samples.test.js (browser).
// A native .flac source is wrapped in Ogg FLAC (flac-ogg.js) and stored under the .oga path.

const VORBIS = 'https://people.xiph.org/~xiphmont/test-vectors/vorbis/';
const OPUS = 'https://people.xiph.org/~tterribe/opus/container_test_vectors/';
const FLAC = 'https://raw.githubusercontent.com/sfiera/flac-test-files/master/';
const FFMPEG = 'https://samples.ffmpeg.org/';

export const SAMPLES = [
  ...['test-short.ogg', 'test-short2.ogg', '48k-mono.ogg', 'chain-test1.ogg', 'chain-test2.ogg',
    'chain-test3.ogg', 'singlemap-test.ogg', 'unused-mode-test.ogg', 'one-entry-codebook-test.ogg',
    'out-of-spec-blocksize.ogg', 'rc3-test.ogg', 'lsp-test.ogg', 'lsp-test2.ogg', 'lsp-test3.ogg',
    'lsp-test4.ogg'].map(f => [`vorbis/${f}`, VORBIS + f]),
  ...['chain_offset.opus', 'chain_nooffset.opus', 'short_nooffset.opus', 'test-multichannel.opus',
    'tron.6ch.tinypkts.opus', 'shinjuku.uncoupled.opus', '36-11-pictures.opus', 'firefox_spins.opus',
    'malformed/16k-sample-1.ogg', 'malformed/16k-sample-2.ogg', 'malformed/psycho0.opus',
    'malformed/psycho1.opus', 'malformed/psycho2.opus', 'malformed/psycho3.opus', 'malformed/psycho4.opus',
    'malformed/testcase.opus', 'malformed/fuzzer_data-20200422.opus',
    'malformed/poc-284495aca65eaf804ed0e90966fb4d19613407d1bc2a92ca196e9249cef09fc9_min.opus',
    'malformed/trac2324/poc.opus',
    'malformed/trac2325/34286806_leak-c99edf095c8159361c13c868fbf7b257371a4007-min.opus',
    'malformed/trac2329/testcase-5683469208387584.opus',
    'malformed/trac2330/fuzzer_data-20201028a.opus', 'malformed/trac2331/fuzzer_data-20201028b.opus',
  ].map(f => [`opus/${f}`, OPUS + f]),
  // Native FLAC files with 1 to 8 channel layouts (GPL-2.0), wrapped in Ogg FLAC.
  ...['stereo', 'center', 'quad', 'surround50', 'surround51', 'surround61', 'surround71']
    .map(f => [`flac/${f}.oga`, `${FLAC}${f}.flac`]),
  // Real encoder output from the FFmpeg sample archive: speexenc, libtheora, libFLAC.
  ['ffmpeg/talk109-q5.spx', `${FFMPEG}A-codecs/speex/talk109-q5.spx`],
  ['ffmpeg/susie-exp.ogg', `${FFMPEG}ogg/Theora/susie-exp.ogg`],
  ['ffmpeg/theora-a4_v6-k250-s0.ogg', `${FFMPEG}ogg/Theora/theora-a4_v6-k250-s0.ogg`],
  ['ffmpeg/01_-_dungeon.ogg', `${FFMPEG}ogg/flac-in-ogg/01_-_dungeon.ogg`],
  ['ffmpeg/old_flac_in_ogg_flac_1_0_4.ogg', `${FFMPEG}ogg/flac-in-ogg/old_flac_in_ogg_flac_1_0_4.ogg`],
];
