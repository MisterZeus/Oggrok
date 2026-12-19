// The codec layers, behind one interface (D41). ogg.js runs `analyze` once per stream and
// builds tree labels and packet children through it. timeline.js and summary.js use the time
// base and `describe`, so they need no codec-specific code.
// Pure: no DOM.
//
// A layer has:
//   media                      'audio' or 'video'
//   key                        the stream property holding the codec record (s.opus, s.flac, ...)
//   analyze(bytes, s)          checks the stream once; sets s[key]
//   children(bytes, s, p)      a packet's codec nodes (built lazily)
//   summary(bytes, s, p)       short packet description for its tree label ('' if none)
//   streamSummary(s)           short stream description for its tree label
//   audioStart(s)              number of header packets
//   rate(s)                    time units per second (samples, or frames for video); 0 if unknown
//   granuleSeconds(s, g)       seconds from the stream's start to granule position g
//   pageUnits(s, k)            units that complete on stream page k, or null if not known
//   packetUnits(bytes, s, p)   units in one packet, or null if not known
//   duration(s)                seconds, or null
//   describe(s)                { audioPackets, vendor, comments, channels, rate, detail } for the summary

import { analyzeOpus, opusPacketChildren, opusPacketSummary, opusStreamSummary, opusDuration, opusPacketSamples } from './opus.js';
import { analyzeVorbis, vorbisPacketChildren, vorbisPacketSummary, vorbisStreamSummary, vorbisDuration, vorbisPacketSamples } from './vorbis.js';
import { analyzeFlac, flacPacketChildren, flacPacketSummary, flacStreamSummary, flacDuration, flacPacketSamples, flacDescribe } from './flac.js';
import { analyzeTheora, theoraPacketChildren, theoraPacketSummary, theoraStreamSummary, theoraDuration, theoraDescribe, theoraFrames } from './theora.js';
import { analyzeSpeex, speexPacketChildren, speexPacketSummary, speexStreamSummary, speexDuration, speexPacketSamples, speexDescribe } from './speex.js';

const OPUS_RATE = 48000;

function opusDescribe(s) {
  const o = s.opus, h = o?.head;
  if (!o) return null;
  return {
    audioPackets: Math.max(0, s.packets.length - o.audioStart), vendor: o.vendor, comments: o.comments,
    channels: h?.channels ?? null, rate: h ? OPUS_RATE : null,
    detail: h ? { version: h.version, inputRate: h.inputRate, preSkip: h.preSkip, gain: h.gain, family: h.family, streams: h.streams, coupled: h.coupled, mix: o.mix } : null,
  };
}

function vorbisDescribe(s) {
  const v = s.vorbis, id = v?.id;
  if (!v) return null;
  return {
    audioPackets: Math.max(0, s.packets.length - v.audioStart), vendor: v.vendor, comments: v.comments,
    channels: id?.channels ?? null, rate: id?.rate ?? null,
    detail: id ? {
      bitrateNominal: id.bitrateNominal, bitrateMax: id.bitrateMax, bitrateMin: id.bitrateMin,
      blocksize0: id.blocksize0, blocksize1: id.blocksize1, codebooks: v.codebooks,
    } : null,
  };
}

export const CODECS = {
  Opus: {
    media: 'audio', key: 'opus',
    analyze: analyzeOpus, children: opusPacketChildren, summary: opusPacketSummary, streamSummary: opusStreamSummary,
    audioStart: s => s.opus?.audioStart ?? 1,
    rate: s => (s.opus?.head ? OPUS_RATE : 0),
    granuleSeconds: (s, g) => Math.max(0, Number(g - s.opus.startGranule) - s.opus.head.preSkip) / OPUS_RATE,
    pageUnits: (s, k) => s.opus.pageSamples?.[k] ?? 0,
    packetUnits: opusPacketSamples,
    duration: opusDuration, describe: opusDescribe,
  },
  Vorbis: {
    media: 'audio', key: 'vorbis',
    analyze: analyzeVorbis, children: vorbisPacketChildren, summary: vorbisPacketSummary, streamSummary: vorbisStreamSummary,
    audioStart: s => s.vorbis?.audioStart ?? 0,
    rate: s => s.vorbis?.id?.rate || 0,
    granuleSeconds: (s, g) => Math.max(0, Number(g - s.vorbis.startGranule)) / s.vorbis.id.rate,
    pageUnits: (s, k) => s.vorbis.pageSamples?.[k] ?? null,   // null if the modes were not found (D52)
    packetUnits: vorbisPacketSamples,
    duration: vorbisDuration, describe: vorbisDescribe,
  },
  FLAC: {
    media: 'audio', key: 'flac',
    analyze: analyzeFlac, children: flacPacketChildren, summary: flacPacketSummary, streamSummary: flacStreamSummary,
    audioStart: s => s.flac?.audioStart ?? 0,
    rate: s => s.flac?.info?.rate || 0,
    granuleSeconds: (s, g) => Math.max(0, Number(g - s.flac.startGranule)) / s.flac.info.rate,
    pageUnits: (s, k) => s.flac.pageSamples?.[k] ?? 0,
    packetUnits: flacPacketSamples,
    duration: flacDuration, describe: flacDescribe,
  },
  Theora: {
    media: 'video', key: 'theora',
    analyze: analyzeTheora, children: theoraPacketChildren, summary: theoraPacketSummary, streamSummary: theoraStreamSummary,
    audioStart: s => s.theora?.audioStart ?? 0,
    rate: s => s.theora?.id?.fps || 0,
    granuleSeconds: (s, g) => Math.max(0, Number(theoraFrames(s.theora.id, g) - s.theora.startFrames)) / s.theora.id.fps,
    pageUnits: (s, k) => s.theora.pageFrames?.[k] ?? 0,
    packetUnits: () => 1,      // one frame per data packet; an empty packet repeats the previous frame
    duration: theoraDuration, describe: theoraDescribe,
  },
  Speex: {
    media: 'audio', key: 'speex',
    analyze: analyzeSpeex, children: speexPacketChildren, summary: speexPacketSummary, streamSummary: speexStreamSummary,
    audioStart: s => s.speex?.audioStart ?? 0,
    rate: s => (s.speex?.head?.rate > 0 ? s.speex.head.rate : 0),
    granuleSeconds: (s, g) => Math.max(0, Number(g - s.speex.startGranule)) / s.speex.head.rate,
    pageUnits: (s, k) => s.speex.pageSamples?.[k] ?? 0,
    packetUnits: speexPacketSamples,
    duration: speexDuration, describe: speexDescribe,
  },
};

/** The codec names Oggrok decodes; a file is accepted if it has a stream of one of them (D16, D41). */
export const SUPPORTED_CODECS = Object.keys(CODECS);

export const codecOf = s => CODECS[s.codec] ?? null;
