// Runs the test suite in the browser and renders the results (tests.html).

import { runAll } from './harness.js';
import './ogg.test.js';
import './codec.test.js';
import './more-codecs.test.js';
import './abbr.test.js';
import './features.test.js';
import './samples.test.js';
import './progress.test.js';

async function fixture(path) {
  const res = await fetch(path);
  return res.ok ? new Uint8Array(await res.arrayBuffer()) : null;
}

const results = await runAll({ fixture });
const esc = s => s.replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);
const count = st => results.filter(r => r.status === st).length;

document.getElementById('results').innerHTML = results.map(r =>
  `<li class="${r.status}">${r.status.toUpperCase()} · ${esc(r.name)}${r.message ? `<pre>${esc(r.message)}</pre>` : ''}</li>`).join('');
const summary = document.getElementById('summary');
summary.textContent = `${count('pass')} passed, ${count('fail')} failed, ${count('skip')} skipped`;
summary.className = count('fail') ? 'fail' : 'pass';
document.title = `${count('fail') ? 'FAIL' : 'PASS'} · Oggrok tests`;
