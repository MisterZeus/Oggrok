// Tests for the acronym glossary (D24).

import { test, eq } from './harness.js';
import { abbrHtml } from '../assets/js/abbr.js';

test('abbr: wraps known acronyms with their expansion', () => {
  eq(abbrHtml('Page 0 [BOS]'), 'Page 0 [<abbr title="Beginning Of Stream">BOS</abbr>]');
  eq(abbrHtml('bad CRC, see RFC 3533'),
    'bad <abbr title="Cyclic Redundancy Check">CRC</abbr>, see <abbr title="Request For Comments">RFC</abbr> 3533');
});

test('abbr: Opus bandwidths expand', () => {
  eq(abbrHtml('SILK WB 20 ms'),
    'SILK <abbr title="Wideband (8 kHz audio bandwidth)">WB</abbr> 20 ms');
  eq(abbrHtml('SWB FB'),
    '<abbr title="Super-wideband (12 kHz audio bandwidth)">SWB</abbr> <abbr title="Fullband (20 kHz audio bandwidth)">FB</abbr>');
});

test('abbr: speaker positions and ID expand', () => {
  eq(abbrHtml('Output 3: SL'), 'Output 3: <abbr title="Side Left">SL</abbr>');
  eq(abbrHtml('Vorbis ID header'), 'Vorbis <abbr title="Identification">ID</abbr> header');
});

test('abbr: whole words only, and text is escaped', () => {
  eq(abbrHtml('BOSS EOSx <b>'), 'BOSS EOSx &lt;b&gt;');
  eq(abbrHtml('"EOS"'), '&quot;EOS&quot;', 'quoted text is left alone');
  eq(abbrHtml(undefined), '');
});

test('abbr: file text in quotes gets no tooltips; plain nodes get none at all (D55)', async () => {
  const { nodeTextHtml } = await import('../assets/js/abbr.js');
  eq(abbrHtml('Field name "PCM rip" is not valid: it must be non-empty ASCII'),
    'Field name &quot;PCM rip&quot; is not valid: it must be non-empty <abbr title="American Standard Code for Information Interchange">ASCII</abbr>');
  eq(nodeTextHtml({ plain: true }, 'COMMENT=PCM <rip>'), 'COMMENT=PCM &lt;rip&gt;');
  eq(nodeTextHtml({}, 'CRC'), '<abbr title="Cyclic Redundancy Check">CRC</abbr>');
});
