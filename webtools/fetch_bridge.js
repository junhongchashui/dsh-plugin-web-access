// fetch_bridge.js — fetch a URL with Node's fetch.
// Input (stdin, one JSON line): { url, method?, headers?, body?, max_chars?, timeout_ms?, follow_redirects? }
// Output (stdout, one JSON line): { ok, status, final_url, content_type, body, truncated, bytes }
'use strict';

let input;
try {
  input = JSON.parse(require('fs').readFileSync(0, 'utf8').replace(/^\uFEFF/, '').trim());
} catch (e) {
  process.stdout.write(JSON.stringify({ ok: false, error: 'cannot parse stdin JSON: ' + e.message }));
  process.exit(0);
}

(async () => {
  const url = input.url;
  if (!url || typeof url !== 'string') {
    process.stdout.write(JSON.stringify({ ok: false, error: 'url is required' }));
    return;
  }
  const maxChars = input.max_chars || 120000;
  const timeoutMs = input.timeout_ms || 60000;
  const headers = Object.assign({}, input.headers || {});
  if (!headers['user-agent'] && !headers['User-Agent']) {
    headers['User-Agent'] = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
  }
  if (!headers.accept && !headers.Accept) headers.Accept = 'text/html,application/xhtml+xml,text/plain,*/*;q=0.8';

  let res;
  try {
    res = await fetch(url, {
      method: input.method || 'GET',
      headers,
      body: input.body !== undefined ? input.body : undefined,
      redirect: input.follow_redirects === false ? 'manual' : 'follow',
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    process.stdout.write(JSON.stringify({ ok: false, error: 'fetch failed: ' + e.message }));
    return;
  }

  let text = '';
  let truncated = false;
  try {
    const buf = Buffer.from(await res.arrayBuffer());
    text = buf.toString('utf8');
    truncated = text.length > maxChars;
    if (truncated) text = text.slice(0, maxChars);
  } catch (e) {
    process.stdout.write(JSON.stringify({ ok: false, error: 'body read failed: ' + e.message }));
    return;
  }

  process.stdout.write(JSON.stringify({
    ok: true,
    status: res.status,
    final_url: res.url,
    content_type: res.headers.get('content-type') || '',
    body: text,
    truncated,
    bytes: text.length,
  }));
})().catch((e) => {
  process.stdout.write(JSON.stringify({ ok: false, error: String(e && e.message || e) }));
});
