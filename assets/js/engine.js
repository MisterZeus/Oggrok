// Everything that needs the codec layers, loaded by main.js with import() (D47): the Ogg
// parser, the timeline and the summaries. Keeping it out of the static import graph lets
// the page become interactive before the ~200 KB of parser code has arrived.

export { parseOgg, parseOggAsync, sniff } from './ogg.js';
export { buildTimeline, pageTime, packetTime, pageAtTime, pagesAtGranule } from './timeline.js';
export { summarize } from './summary.js';
export { summaryHtml } from './ui/summary.js';
