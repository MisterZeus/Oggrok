// Acronym glossary (D24). Every acronym shown to the user is wrapped in
// <abbr title="…"> so hovering it shows the expansion.

import { escapeHtml } from './bytes.js'

/** Acronym → expansion. Add new terms here; the UI picks them up everywhere. */
export const GLOSSARY = {
  ACN: 'Ambisonic Channel Number',
  ASCII: 'American Standard Code for Information Interchange',
  BOS: 'Beginning Of Stream',
  CBR: 'Constant Bitrate',
  CD: 'Compact Disc',
  CELT: 'Constrained Energy Lapped Transform',
  CRC: 'Cyclic Redundancy Check',
  DTX: 'Discontinuous Transmission',
  EOS: 'End Of Stream',
  FB: 'Fullband (20 kHz audio bandwidth)',
  FC: 'Front Center',
  FL: 'Front Left',
  FLAC: 'Free Lossless Audio Codec',
  FR: 'Front Right',
  fps: 'frames per second',
  ID: 'Identification',
  ISRC: 'International Standard Recording Code',
  LFE: 'Low-Frequency Effects',
  MD5: 'Message-Digest algorithm 5',
  MB: 'Medium-band (6 kHz audio bandwidth)',
  MIME: 'Multipurpose Internet Mail Extensions',
  NB: 'Narrowband (4 kHz audio bandwidth)',
  PCM: 'Pulse-Code Modulation',
  PNG: 'Portable Network Graphics',
  RC: 'Rear Center',
  RFC: 'Request For Comments',
  RL: 'Rear Left',
  RR: 'Rear Right',
  RTP: 'Real-time Transport Protocol',
  SL: 'Side Left',
  SR: 'Side Right',
  SWB: 'Super-wideband (12 kHz audio bandwidth)',
  TOC: 'Table Of Contents',
  URI: 'Uniform Resource Identifier',
  UTF: 'Unicode Transformation Format',
  UWB: 'Ultra-wideband (Speex: 32 kHz sampling, 16 kHz audio bandwidth)',
  VAD: 'Voice Activity Detection',
  VBR: 'Variable Bitrate',
  WB: 'Wideband (8 kHz audio bandwidth)',
}

// Whole words only, so "BOSS" or "xCRC" are left alone. Escaped HTML cannot
// contain a match inside an entity (entities are lowercase or numeric).
const PATTERN = new RegExp(`\\b(${Object.keys(GLOSSARY).join('|')})\\b`, 'g')

/** Escapes `text` for HTML and wraps every known acronym in an <abbr> with its expansion. */
export function abbrHtml(text) {
  return escapeHtml(text ?? '').replace(PATTERN, a => `<abbr title="${escapeHtml(GLOSSARY[a])}">${a}</abbr>`)
}
