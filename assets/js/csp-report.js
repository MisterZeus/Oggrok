// Sends Content-Security-Policy violation reports (D54). The CSP is a <meta> tag (GitHub Pages
// cannot set headers), and a meta CSP cannot use report-uri, so the browser never sends
// reports itself. This listens for violations and posts them in the standard report format
// to the endpoint in the page's #csp-report-uri block, with only the fields that block lists.
//
// A classic script, not a module, placed right after that block in <head>, so it is listening
// before anything else on the page loads.

(() => {
  let config;
  try { config = JSON.parse(document.getElementById('csp-report-uri').textContent); } catch { return; }
  const { keys, reportUri } = config ?? {};
  if (!Array.isArray(keys) || typeof reportUri !== 'string') return;

  // Event property → field name in a CSP report body (CSP Level 3, "report-uri" format).
  const FIELD = {
    blockedURI: 'blocked-uri', columnNumber: 'column-number', disposition: 'disposition',
    documentURI: 'document-uri', effectiveDirective: 'effective-directive', lineNumber: 'line-number',
    originalPolicy: 'original-policy', referrer: 'referrer', sample: 'script-sample',
    sourceFile: 'source-file', statusCode: 'status-code', violatedDirective: 'violated-directive',
  };
  const MAX_REPORTS = 10;   // per page load: a looping violation must not flood the endpoint
  const seen = new Set();

  // The standard content type needs a CORS preflight, which the endpoint may refuse. Then the
  // browser sends nothing, and the report goes again as text/plain, which needs no preflight.
  async function send(body) {
    try {
      await fetch(reportUri, { method: 'POST', body, keepalive: true, headers: { 'Content-Type': 'application/csp-report' } });
    } catch {
      fetch(reportUri, { method: 'POST', body, keepalive: true, mode: 'no-cors' }).catch(() => {});
    }
  }

  document.addEventListener('securitypolicyviolation', e => {
    // Browser extensions inject into pages and trip the policy: not the site's problem.
    if (/^(chrome|moz|safari(-web)?|ms-browser)-extension/.test(e.blockedURI) || /^(chrome|moz)-extension/.test(e.sourceFile)) return;
    const id = `${e.effectiveDirective} ${e.blockedURI} ${e.sourceFile}:${e.lineNumber}`;
    if (seen.has(id) || seen.size >= MAX_REPORTS) return;
    seen.add(id);
    const report = {};
    for (const k of keys) if (FIELD[k] && e[k] !== undefined) report[FIELD[k]] = e[k];
    send(JSON.stringify({ 'csp-report': report }));
  });
})();
