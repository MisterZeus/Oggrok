// Minimal test harness, no dependencies. Works in the browser (tests.html)
// and in any ES-module runtime that provides a fixture loader.

const registry = [];

export class Skip extends Error {}

export function test(name, fn) { registry.push({ name, fn }); }

export function assert(cond, message = 'assertion failed') {
  if (!cond) throw new Error(message);
}

const show = v => JSON.stringify(v, (_, x) => (typeof x === 'bigint' ? `${x}n` : x));

export function eq(actual, expected, what = 'value') {
  const a = show(actual);
  const e = show(expected);
  if (a !== e) throw new Error(`${what}: expected ${e}, got ${a}`);
}

/**
 * Runs every registered test. `ctx.fixture(path)` resolves to a Uint8Array, or null if missing.
 * @returns {Promise<{name, status: 'pass'|'fail'|'skip', message}[]>}
 */
export async function runAll(ctx) {
  const results = [];
  for (const { name, fn } of registry) {
    try {
      await fn(ctx);
      results.push({ name, status: 'pass', message: '' });
    } catch (err) {
      if (err instanceof Skip) results.push({ name, status: 'skip', message: err.message });
      else results.push({ name, status: 'fail', message: err.stack || String(err) });
    }
  }
  return results;
}
