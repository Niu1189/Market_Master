#!/usr/bin/env node
// Post-deploy smoke test: the site loads, its game-server address matches the stack,
// and a WebSocket handshake to that API succeeds.
//   node scripts/smoke-test.mjs <cdk-outputs.json> <StackName>
// For staging, set STAGING_LOGINS (same format as the secret): the test first checks the site
// refuses a visitor with no login, then signs in with the first login for the other checks.
import { readFileSync } from 'node:fs';

const [outputsFile, stackName] = process.argv.slice(2);
if (!outputsFile || !stackName) {
  console.error('usage: smoke-test.mjs <cdk-outputs.json> <StackName>');
  process.exit(2);
}
const out = JSON.parse(readFileSync(outputsFile, 'utf8'))[stackName];
if (!out?.FrontendURL) throw new Error(`No FrontendURL for ${stackName} in ${outputsFile}`);

// ::error/::notice lines show up as annotations on the GitHub run, not just in the log.
const fail = (msg) => { console.log(`::error title=Smoke test::${msg}`); process.exit(1); };
const ok = (msg) => console.log(`::notice title=Smoke test::${msg}`);

// Staging login: first "name:password" from STAGING_LOGINS (lines or commas), as Basic auth.
const firstLogin = (process.env.STAGING_LOGINS ?? '').split(/[\n,]/).map((l) => l.trim()).find(Boolean);
const authHeaders = firstLogin ? { authorization: 'Basic ' + Buffer.from(firstLogin).toString('base64') } : {};

// A brand-new DNS name or CloudFront distribution can take a few minutes to answer.
async function fetchWithRetry(url, check, tries = 20) {
  let last = '';
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(url, { cache: 'no-store', headers: authHeaders });
      const body = await res.text();
      if (res.ok && check(body)) return body;
      last = `HTTP ${res.status}`;
    } catch (e) { last = `${e}${e?.cause ? ` (${e.cause.code ?? e.cause.message ?? e.cause})` : ''}`; }
    await new Promise((r) => setTimeout(r, 15000));
  }
  fail(`${url} did not respond as expected (${last})`);
}

const site = out.FrontendURL.replace(/\/$/, '');
if (firstLogin) {
  // The login must actually be in force: no credentials -> 401 with a login prompt.
  let status = 0, prompt = null;
  for (let i = 0; i < 20 && status !== 401; i++) {
    try {
      const res = await fetch(`${site}/`, { cache: 'no-store' });
      status = res.status; prompt = res.headers.get('www-authenticate');
    } catch {}
    if (status !== 401) await new Promise((r) => setTimeout(r, 15000));
  }
  if (status !== 401 || !prompt) fail(`${site}/ should ask for a login but answered HTTP ${status}`);
  ok(`${site}/ asks visitors for a login`);
}
await fetchWithRetry(`${site}/`, (b) => b.includes('id="root"'));
ok(`${site}/ serves the app`);

// Security headers, the privacy page, and a real "not found" page.
{
  const res = await fetch(`${site}/`, { cache: 'no-store', headers: authHeaders });
  const need = { 'content-security-policy': /frame-ancestors 'none'/, 'strict-transport-security': /max-age=\d+/, 'x-content-type-options': /nosniff/, 'x-frame-options': /DENY/, 'referrer-policy': /./, 'permissions-policy': /./ };
  for (const [h, re] of Object.entries(need)) if (!re.test(res.headers.get(h) ?? '')) fail(`${site}/ is missing the ${h} header`);
  ok('security headers present');
  const priv = await fetch(`${site}/privacy.html`, { cache: 'no-store', headers: authHeaders });
  if (!priv.ok || !(await priv.text()).includes('Privacy')) fail(`${site}/privacy.html did not load`);
  const nf = await fetch(`${site}/no-such-page`, { cache: 'no-store', headers: authHeaders });
  if (nf.status !== 404 || !(await nf.text()).includes("That page isn't here")) fail(`${site}/no-such-page should be a 404 page (got HTTP ${nf.status})`);
  ok('privacy page and 404 page');
}

// The page works out its game server from its own address (wss://ws.<site host>), so check
// that this is exactly the address the stack publishes.
const wsUrl = out.PublicWebSocketURL ?? out.WebSocketEndpoint.replace(/^https:/, 'wss:');
const derived = `wss://ws.${new URL(site).hostname}`;
if (out.PublicWebSocketURL && wsUrl !== derived) fail(`page would connect to ${derived} but the stack publishes ${wsUrl}`);
ok(`game server -> ${wsUrl}`);

// Connect, ask for a room that doesn't exist, and wait for the server's "Room not found." reply.
// That exercises the full round trip (client -> router Lambda -> reply via the management
// API) without creating any game data.
function tryHandshake() {
  return new Promise((resolve) => {
    const ws = new WebSocket(wsUrl);
    const done = (err) => { clearTimeout(timer); try { ws.close(); } catch {} resolve(err); };
    const timer = setTimeout(() => done(ws.readyState === 1 ? 'connected, but the server never replied' : 'timed out'), 15000);
    // Ask for a room that can't exist: the server reads DynamoDB and replies "Room not found."
    // through the management API - the same path every real reply uses. No data is created.
    ws.onopen = () => ws.send(JSON.stringify({ type: 'view_room', roomCode: 'ZZZZZ0' }));
    ws.onmessage = (m) => {
      try { const d = JSON.parse(m.data); if (d.type === 'error' && d.message === 'Room not found.') return done(null); } catch {}
      done(`unexpected reply: ${String(m.data).slice(0, 120)}`);
    };
    ws.onerror = (e) => done(String(e?.message ?? e?.error ?? 'error'));
  });
}
let wsErr = 'not tried';
for (let i = 0; i < 20 && wsErr; i++) {
  wsErr = await tryHandshake();
  if (wsErr) await new Promise((r) => setTimeout(r, 15000));
}
if (wsErr) fail(`WebSocket round trip to ${wsUrl} failed (${wsErr})`);
ok('WebSocket round trip (message sent, server replied)');
console.log('Smoke test passed.');
