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
  FLAC: 'Free Lossless Audio Codec',
  LFE: 'Low-Frequency Effects',
  MIME: 'Multipurpose Internet Mail Extensions',
  PCM: 'Pulse-Code Modulation',
  PNG: 'Portable Network Graphics',
  RFC: 'Request For Comments',
  RTP: 'Real-time Transport Protocol',
  TOC: 'Table Of Contents',
  UTF: 'Unicode Transformation Format',
  VBR: 'Variable Bitrate',
}

// Whole words only, so "BOSS" or "xCRC" are left alone. Escaped HTML cannot
// contain a match inside an entity (entities are lowercase or numeric).
const PATTERN = new RegExp(`\\b(${Object.keys(GLOSSARY).join('|')})\\b`, 'g')

/** Escapes `text` for HTML and wraps every known acronym in an <abbr> with its expansion. */
export function abbrHtml(text) {
  return escapeHtml(text ?? '').replace(PATTERN, a => `<abbr title="${escapeHtml(GLOSSARY[a])}">${a}</abbr>`)
}
