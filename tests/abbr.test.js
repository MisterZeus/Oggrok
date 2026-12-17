// Tests for the acronym glossary (D24).

import { test, eq } from './harness.js';
import { abbrHtml } from '../assets/js/abbr.js';

test('abbr: wraps known acronyms with their expansion', () => {
  eq(abbrHtml('Page 0 [BOS]'), 'Page 0 [<abbr title="Beginning Of Stream">BOS</abbr>]');
  eq(abbrHtml('bad CRC, see RFC 3533'),
    'bad <abbr title="Cyclic Redundancy Check">CRC</abbr>, see <abbr title="Request For Comments">RFC</abbr> 3533');
});

test('abbr: whole words only, and text is escaped', () => {
  eq(abbrHtml('BOSS EOSx <b>'), 'BOSS EOSx &lt;b&gt;');
  eq(abbrHtml('"EOS"'), '&quot;<abbr title="End Of Stream">EOS</abbr>&quot;');
  eq(abbrHtml(undefined), '');
});
