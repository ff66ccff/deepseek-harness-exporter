import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const filename = 'deepseek-harness-exporter.user.js';
const source = readFileSync(new URL('../' + filename, import.meta.url), 'utf8');

// Expose lexical bindings only inside this isolated copy of the userscript.
export function loadBefore(boundary, bindings, stubs = {}) {
  const end = source.indexOf(boundary);
  if (end < 0) throw Error('Missing userscript boundary ' + boundary);
  const code = source.slice(0, end) + '\nreturn { ' + bindings + ' };\n})();';
  return runInNewContext(code, {
    TextEncoder, TextDecoder, Blob, URL, URLSearchParams, AbortController, DOMException,
    fetch() { throw new Error('No live fetch allowed'); },
    ...stubs,
  }, { timeout: 2000, filename });
}
