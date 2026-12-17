// Acronym glossary (D24). Every acronym shown to the user is wrapped in
// <abbr title="…"> so hovering it shows the expansion.

import { escapeHtml } from './bytes.js'

/** Acronym → expansion. Add new terms here; the UI picks them up everywhere. */
export const GLOSSARY = {
  ASCII: 'American Standard Code for Information Interchange',
  BOS: 'Beginning Of Stream',
  CRC: 'Cyclic Redundancy Check',
  EOS: 'End Of Stream',
  FLAC: 'Free Lossless Audio Codec',
  RFC: 'Request For Comments',
  TOC: 'Table Of Contents',
}

// Whole words only, so "BOSS" or "xCRC" are left alone. Escaped HTML cannot
// contain a match inside an entity (entities are lowercase or numeric).
const PATTERN = new RegExp(`\\b(${Object.keys(GLOSSARY).join('|')})\\b`, 'g')

/** Escapes `text` for HTML and wraps every known acronym in an <abbr> with its expansion. */
export function abbrHtml(text) {
  return escapeHtml(text ?? '').replace(PATTERN, a => `<abbr title="${escapeHtml(GLOSSARY[a])}">${a}</abbr>`)
}
