// Tests the real app code. Google is replaced by a small fake server, so nothing is sent to YouTube.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import worker from '../src/index.js';
import { publishDue } from '../src/publisher.js';
import { makeEnv } from '../local/env.mjs';

const O = 'https://app.test', MB = 1048576;
let env, dir, google, G;
const reset = () => G = { uploads: {}, n: 0, inserts: 0, meta: null, thumbs: 0, fail: null, tokenError: null, revoked: 0, dropAfter: 0, loseAnswer: false, sizes: [] };
before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'pvs-')); reset();
  google = createServer(async (q, s) => {
    const parts = []; for await (const c of q) parts.push(c); const b = Buffer.concat(parts), u = new URL(q.url, 'http://x'), J = (c, d, h = {}) => { s.writeHead(c, { 'Content-Type': 'application/json', ...h }); s.end(JSON.stringify(d)); };
    if (u.pathname === '/token') { const f = new URLSearchParams(b.toString()); return G.tokenError ? J(400, { error: G.tokenError }) : J(200, { access_token: 'AT', ...(f.get('grant_type') === 'authorization_code' ? { refresh_token: 'SECRET-REFRESH', scope: G.scope ?? 'https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.readonly' } : {}) }); }
    if (u.pathname === '/revoke') { G.revoked++; return J(200, {}); }
    if (u.pathname === '/youtube/v3/channels') return J(200, { items: [{ id: 'UC1', snippet: { title: 'My Shop' } }] });
    if (u.pathname.endsWith('/thumbnails/set')) { G.thumbs++; return J(G.thumbFail ? 403 : 200, {}); }
    if (q.method === 'POST' && u.pathname === '/upload/youtube/v3/videos') { if (G.fail) return J(G.fail[0], { error: { message: 'x', errors: [{ reason: G.fail[1] }] } }); G.meta = JSON.parse(b); G.inserts++; const id = 'v' + ++G.n; G.uploads[id] = { got: 0, size: Number(q.headers['x-upload-content-length']) }; return J(200, {}, { Location: `http://127.0.0.1:${google.address().port}/put/${id}` }); }
    const id = u.pathname.split('/')[2], up = G.uploads[id], range = q.headers['content-range'], finished = () => J(200, { id: 'YT' + id, status: { privacyStatus: G.forced || G.meta.status.privacyStatus } });
    if (range.startsWith('bytes */')) { if (up.got === up.size) return finished(); s.writeHead(308, up.got ? { Range: `bytes=0-${up.got - 1}` } : {}); return s.end(); }
    if (G.dropAfter && up.got >= G.dropAfter) { G.dropAfter = 0; return s.destroy(); }
    assert.equal(Number(/bytes (\d+)-/.exec(range)[1]), up.got); up.got += b.length; G.sizes.push(b.length);
    if (up.got === up.size) { if (G.loseAnswer) { G.loseAnswer = false; return s.destroy(); } return finished(); }
    s.writeHead(308, { Range: `bytes=0-${up.got - 1}` }); s.end();
  });
  await new Promise(r => google.listen(0, '127.0.0.1', r));
  env = makeEnv(dir, { APP_SECRET: 'a-test-secret-that-is-long', GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 'sec', TEST_GOOGLE_URL: `http://127.0.0.1:${google.address().port}`, MAX_USERS: '50' });
});
after(() => { google.closeAllConnections(); google.close(); rmSync(dir, { recursive: true, force: true }); });

let people = 0;
async function person() {
  const u = { cookie: '', ip: '10.0.0.' + ++people };
  u.req = async (method, path, data, { raw, headers = {}, origin = O } = {}) => {
    const b = raw ?? (data ? JSON.stringify(data) : undefined);
    const r = await worker.fetch(new Request(O + path, { method, redirect: 'manual', body: b, headers: { Cookie: u.cookie, 'CF-Connecting-IP': u.ip, ...(origin && method !== 'GET' ? { Origin: origin } : {}), ...(b ? { 'Content-Length': String(b.length) } : {}), ...headers } }), env);
    const c = r.headers.get('Set-Cookie'); if (c) u.cookie = c.split(';')[0]; return r;
  };
  u.ok = async (...a) => { const r = await u.req(...a), d = await r.json(); assert.equal(r.status, 200, JSON.stringify(d)); return d; };
  u.email = `user${people}@test.pk`; u.key = String(people).padStart(64, 'a');
  await u.ok('POST', '/api/register', { name: 'Test', email: u.email, key: u.key });
  u.state = () => u.ok('GET', '/api/state');
  u.connect = async () => { const r = await u.req('GET', '/auth/google'), s = new URL(r.headers.get('Location')).searchParams.get('state'); return (await u.req('GET', `/auth/google/callback?code=c&state=${s}`)).headers.get('Location'); };
  return u;
}
const mp4 = n => { const b = Buffer.alloc(n, 7); b.write('\0\0\0\x18ftypisom', 0, 'latin1'); return b; };
const png = n => { const b = Buffer.alloc(n); Buffer.from([0x89, 0x50, 0x4E, 0x47]).copy(b); return b; };
async function ready(n = 1000) {
  reset(); const u = await person(); await u.connect();
  const v = (await u.ok('POST', '/api/videos?name=Lawn', null, { raw: mp4(n) })).id, c = (await u.state()).channels[0].id;
  u.post = (x = {}) => ({ video_id: v, channel_id: c, title: 'Lawn suit', description: 'New', tags: 'lawn, #eid, lawn', visibility: 'public', scheduled_at: Date.now() + 60_000, ...x });
  u.add = async x => (await u.ok('POST', '/api/posts', u.post(x))).id;
  u.get = async id => (await u.state()).posts.find(p => p.id === id); u.video = v; u.channel = c; return u;
}
const later = m => Date.now() + m * 60_000;

test('sign up, sign in, sign out, wrong password', async () => {
  const u = await person(); assert.equal((await u.ok('GET', '/api/me')).user.email, u.email);
  await u.ok('POST', '/api/logout'); assert.equal((await u.req('GET', '/api/state')).status, 401);
  assert.equal((await u.req('POST', '/api/login', { email: u.email, key: 'b'.repeat(64) })).status, 401);
  await u.ok('POST', '/api/login', { email: u.email.toUpperCase(), key: u.key }); await u.state();
  assert.equal((await u.req('POST', '/api/register', { name: 'x', email: u.email, key: u.key })).status, 409);
});
test('password guessing is slowed down', async () => {
  const u = await person(); let last; for (let i = 0; i < 9; i++) last = await u.req('POST', '/api/login', { email: u.email, key: 'c'.repeat(64) }); assert.equal(last.status, 429);
});
test('requests from other sites are refused', async () => { const u = await person(); for (const origin of ['https://evil.test', null]) assert.equal((await u.req('POST', '/api/products', { name: 'x' }, { origin })).status, 403); });
test('products and photos from several angles', async () => {
  const u = await person(), id = (await u.ok('POST', '/api/products', { name: 'Suit', details: 'd', price: 'Rs. 1' })).id;
  for (const a of ['Front', 'Back']) await u.ok('POST', `/api/products/${id}/images?angle=${a}`, null, { raw: png(500) });
  let s = await u.state(); assert.deepEqual(s.images.map(i => i.angle), ['Front', 'Back']);
  await u.ok('PUT', '/api/products/' + id, { name: 'Suit 2' }); await u.ok('DELETE', '/api/products/' + id); s = await u.state(); assert.equal(s.products.length + s.images.length, 0);
});
test('wrong files are refused, whatever their name says', async () => {
  const u = await person(); for (const raw of [Buffer.from('<script>alert(1)</script>....'), png(200)]) assert.equal((await u.req('POST', '/api/videos?name=a.mp4', null, { raw })).status, 415);
  assert.equal((await u.req('POST', '/api/videos?name=big', null, { raw: mp4(100), headers: { 'Content-Length': String(96 * MB) } })).status, 413);
});
test('preview supports jumping inside the video', async () => {
  const u = await ready(5000), r = await u.req('GET', '/files/videos/' + u.video, null, { headers: { Range: 'bytes=100-199' } });
  assert.equal(r.status, 206); assert.equal(r.headers.get('Content-Range'), 'bytes 100-199/5000'); assert.equal((await r.arrayBuffer()).byteLength, 100);
});
test('one user cannot see or change another user\'s data', async () => {
  const a = await ready(), b = await person(), id = await a.add();
  assert.equal((await b.req('GET', '/files/videos/' + a.video)).status, 404); assert.equal((await b.req('POST', '/api/posts', a.post())).status, 400);
  await b.req('DELETE', '/api/videos/' + a.video); await b.req('DELETE', '/api/channels/' + a.channel); assert.equal((await b.req('DELETE', '/api/posts/' + id)).status, 409);
  const s = await a.state(); assert.equal(s.videos.length + s.channels.length + s.posts.length, 3); await a.ok('DELETE', '/api/posts/' + id);
});
test('YouTube connection: state check, both permissions, encrypted token, revoke', async () => {
  reset(); const u = await person(); assert.match(await u.connect(), /connected=My%20Shop/);
  assert.match((await u.req('GET', '/auth/google/callback?code=c&state=wrong')).headers.get('Location'), /problem=/);
  const row = await env.DB.prepare("SELECT token_enc FROM channels WHERE kind='youtube' ORDER BY connected_at DESC").first(); assert.ok(row.token_enc && !row.token_enc.includes('SECRET')); assert.ok(!JSON.stringify(await u.state()).includes('token'));
  G.scope = 'https://www.googleapis.com/auth/youtube.upload'; assert.match(await (await person()).connect(), /problem=.*permissions/);
  await u.ok('DELETE', '/api/channels/' + (await u.state()).channels[0].id); assert.equal(G.revoked, 1);
});
test('publishes at the chosen time, not before, with all details', async () => {
  const u = await ready(), p = (await u.ok('POST', '/api/products', { name: 'S' })).id; await u.ok('POST', `/api/products/${p}/images?angle=Front`, null, { raw: png(300) });
  const id = await u.add({ thumb_id: (await u.state()).images[0].id, visibility: 'unlisted', scheduled_at: later(30) });
  await publishDue(env); assert.equal((await u.get(id)).status, 'scheduled'); assert.equal(G.inserts, 0);
  await publishDue(env, later(31)); const x = await u.get(id); assert.equal(x.status, 'successful'); assert.equal(x.youtube_id, 'YTv1'); assert.equal(G.thumbs, 1);
  assert.deepEqual(G.meta, { snippet: { title: 'Lawn suit', description: 'New', tags: ['lawn', 'eid'], categoryId: '22' }, status: { privacyStatus: 'unlisted', selfDeclaredMadeForKids: false } });
  await publishDue(env, later(60)); assert.equal(G.inserts, 1);
});
test('two runs at the same time publish only once', async () => { const u = await ready(); await u.add(); await Promise.all([1, 2, 3].map(() => publishDue(env, later(2)))); assert.equal(G.inserts, 1); });
test('a broken upload continues from where it stopped', async () => {
  const u = await ready(20 * MB), id = await u.add(); G.dropAfter = 8 * MB; await publishDue(env, later(2)); let x = await u.get(id); assert.equal(x.status, 'pending'); assert.match(x.note, /Trying again/);
  await publishDue(env, later(20)); x = await u.get(id); assert.equal(x.status, 'successful'); assert.equal(G.inserts, 1); assert.equal(G.sizes.reduce((a, b) => a + b), 20 * MB);
});
test('a lost final answer does not create a second video', async () => { const u = await ready(), id = await u.add(); G.loseAnswer = true; await publishDue(env, later(2)); await publishDue(env, later(20)); assert.equal((await u.get(id)).status, 'successful'); assert.equal(G.inserts, 1); });
test('gives up after three tries, then Retry works', async () => {
  const u = await ready(), id = await u.add(); G.fail = [503, '']; for (const m of [2, 20, 60]) await publishDue(env, later(m)); assert.equal((await u.get(id)).status, 'failed');
  G.fail = null; await u.ok('POST', `/api/posts/${id}/retry`); await publishDue(env, later(1)); assert.equal((await u.get(id)).status, 'successful');
});
test('daily limit and expired permission give clear messages', async () => {
  let u = await ready(), id = await u.add(); G.fail = [403, 'quotaExceeded']; await publishDue(env, later(2)); assert.match((await u.get(id)).note, /daily YouTube upload limit/);
  u = await ready(); id = await u.add(); G.tokenError = 'invalid_grant'; await publishDue(env, later(2)); assert.match((await u.get(id)).note, /Connect the channel again/); assert.equal((await u.state()).channels[0].needs_reconnect, 1);
});
test('notes when YouTube changes visibility or refuses the thumbnail', async () => {
  const u = await ready(), p = (await u.ok('POST', '/api/products', { name: 'S' })).id; await u.ok('POST', `/api/products/${p}/images?angle=Front`, null, { raw: png(300) });
  const id = await u.add({ thumb_id: (await u.state()).images[0].id }); G.forced = 'private'; G.thumbFail = true; await publishDue(env, later(2)); const x = await u.get(id); assert.equal(x.status, 'successful'); assert.match(x.note, /set this video to private.*thumbnail/i);
});
test('edit and delete a schedule; used videos are protected', async () => {
  const u = await ready(), id = await u.add(); await u.ok('PUT', '/api/posts/' + id, u.post({ title: 'New title', scheduled_at: later(90) })); assert.equal((await u.get(id)).title, 'New title');
  assert.equal((await u.req('DELETE', '/api/videos/' + u.video)).status, 409); await u.ok('DELETE', '/api/posts/' + id); await u.ok('DELETE', '/api/videos/' + u.video); await publishDue(env, later(100)); assert.equal(G.inserts, 0);
});
test('bad schedule details are refused', async () => { const u = await ready(); for (const x of [{ title: '' }, { title: 'a'.repeat(101) }, { title: '<b>' }, { visibility: 'x' }, { scheduled_at: later(-60) }, { scheduled_at: 'soon' }, { tags: 'a'.repeat(501) }]) assert.equal((await u.req('POST', '/api/posts', u.post(x))).status, 400, JSON.stringify(x)); });
test('works without R2: files in KV, preview, upload in parts, 24 MB limit', async () => {
  const media = env.MEDIA, box = new Map(); delete env.MEDIA;
  env.FILES = { put: async (k, v) => { assert.ok(v.byteLength <= 25 * MB); box.set(k, v); }, delete: async k => box.delete(k),
    get: async (k, type) => !box.has(k) ? null : type === 'stream' ? new Response(box.get(k)).body : box.get(k) };
  try {
    const u = await ready(20 * MB), id = await u.add(); assert.equal((await u.ok('GET', '/api/me')).maxVideo, 24);
    const r = await u.req('GET', '/files/videos/' + u.video, null, { headers: { Range: 'bytes=4-7' } }); assert.equal(await r.text(), 'ftyp');
    await publishDue(env, later(2)); assert.equal((await u.get(id)).status, 'successful'); assert.equal(G.sizes.reduce((a, b) => a + b), 20 * MB);
    assert.equal((await u.req('POST', '/api/videos?name=big', null, { raw: mp4(100), headers: { 'Content-Length': String(25 * MB) } })).status, 413);
    assert.equal((await u.req('POST', '/api/videos?name=fake', null, { raw: png(99) })).status, 415); assert.equal(box.size, 1);
    await u.ok('DELETE', '/api/videos/' + u.video); assert.equal(box.size, 0);
  } finally { env.MEDIA = media; delete env.FILES; }
});
test('demo channel never contacts YouTube and says so', async () => {
  const u = await ready(); await u.ok('POST', '/api/channels/demo'); const c = (await u.state()).channels.find(c => c.kind === 'demo').id, id = await u.add({ channel_id: c }); await publishDue(env, later(2));
  const x = await u.get(id); assert.equal(x.status, 'successful'); assert.equal(x.youtube_id, null); assert.match(x.note, /Nothing was sent to YouTube/); assert.equal(G.inserts, 0);
});
