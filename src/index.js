import { setup, one, all, run, log } from './db.js';
import { randomHex, sha256, passwordHash, same, encrypt, decrypt } from './security.js';
import { googleReady, consentUrl, exchangeCode, myChannel, revoke } from './youtube.js';
import { files, limits } from './storage.js';
import { publishDue } from './publisher.js';

const MB = 1024 * 1024, DAY = 86_400_000;
const LIMITS = { image: 5 * MB, thumb: 2 * MB, imagesPerProduct: 12 };
const ANGLES = ['Front', 'Back', 'Left side', 'Right side', 'Top', 'Close-up', 'In use', 'Other'];

class Stop extends Error { constructor(status, message) { super(message); this.status = status; } }
const json = (data, status = 200, headers = {}) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...headers } });
const text = (v, max, name, need = true) => { const s = String(v ?? '').trim(); if (need && !s) throw new Stop(400, `Please enter: ${name}.`); if (s.length > max) throw new Stop(400, `${name} can have at most ${max} characters.`); return s; };
const body = async r => { if (Number(r.headers.get('Content-Length') || 0) > 50_000) throw new Stop(413, 'Too much text.'); try { const b = await r.json(); if (b && typeof b === 'object') return b; } catch {} throw new Stop(400, 'The request was not readable.'); };

/* ---------- sign in ---------- */
const cookieName = url => url.protocol === 'https:' ? '__Host-session' : 'session';
const cookie = (url, value, age) => `${cookieName(url)}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${age}${url.protocol === 'https:' ? '; Secure' : ''}`;
async function currentUser(req, env, url) {
  const m = new RegExp(`(?:^|; )${cookieName(url)}=([0-9a-f]{64})`).exec(req.headers.get('Cookie') || '');
  if (!m) return null;
  return one(env.DB, 'SELECT u.id, u.name, u.email FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash=? AND s.expires_at > ?', await sha256(m[1]), Date.now());
}
async function openSession(env, url, user) {
  const token = randomHex();
  await run(env.DB, 'INSERT INTO sessions VALUES(?,?,?)', await sha256(token), user.id, Date.now() + 14 * DAY);
  return json({ user: { name: user.name, email: user.email } }, 200, { 'Set-Cookie': cookie(url, token, 14 * 86400) });
}
async function limit(env, key, max) {
  const now = Date.now();
  const r = await one(env.DB, `INSERT INTO attempts VALUES(?,1,?) ON CONFLICT(k) DO UPDATE SET n = CASE WHEN reset_at < ? THEN 1 ELSE n + 1 END, reset_at = CASE WHEN reset_at < ? THEN excluded.reset_at ELSE reset_at END RETURNING n`, key, now + 15 * 60_000, now, now);
  if (r.n > max) throw new Stop(429, 'Too many tries. Wait 15 minutes and try again.');
}
const emailOf = v => { const e = text(v, 200, 'Email').toLowerCase(); if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) throw new Stop(400, 'Please enter a valid email.'); return e; };
const keyOf = v => { if (!/^[0-9a-f]{64}$/.test(v || '')) throw new Stop(400, 'Please enter your password again.'); return v; };

async function register(req, env, url, ip) {
  const b = await body(req), email = emailOf(b.email), key = keyOf(b.key), name = text(b.name, 80, 'Name');
  await limit(env, 'reg:' + ip, 10);
  const user = { id: randomHex(12), email, name }, salt = randomHex(16);
  const added = await run(env.DB, `INSERT INTO users SELECT ?,?,?,?,?,? WHERE (SELECT COUNT(*) FROM users) < ? ON CONFLICT(email) DO NOTHING`,
    user.id, email, name, salt, await passwordHash(env.APP_SECRET, salt, key), Date.now(), Number(env.MAX_USERS || 20));
  if (!added) throw new Stop(409, 'This account could not be created. The email may already be registered, or the site is full.');
  return openSession(env, url, user);
}
async function login(req, env, url, ip) {
  const b = await body(req), email = emailOf(b.email), key = keyOf(b.key);
  await limit(env, `login:${email}:${ip}`, 8);
  const u = await one(env.DB, 'SELECT * FROM users WHERE email=?', email);
  const hash = await passwordHash(env.APP_SECRET, u?.salt || 'x', key);
  if (!u || !same(hash, u.hash)) throw new Stop(401, 'The email or password is wrong.');
  await run(env.DB, 'DELETE FROM attempts WHERE k=?', `login:${email}:${ip}`);
  return openSession(env, url, u);
}

/* ---------- files ---------- */
function kindOf(b) {
  const s = (a, z) => String.fromCharCode(...b.slice(a, z));
  if (b[0] === 0xFF && b[1] === 0xD8 && b[2] === 0xFF) return 'image/jpeg';
  if (b[0] === 0x89 && s(1, 4) === 'PNG') return 'image/png';
  if (s(0, 4) === 'RIFF' && s(8, 12) === 'WEBP') return 'image/webp';
  if (s(4, 8) === 'ftyp') return s(8, 10) === 'qt' ? 'video/quicktime' : 'video/mp4';
  if (b[0] === 0x1A && b[1] === 0x45 && b[2] === 0xDF && b[3] === 0xA3) return 'video/webm';
  return '';
}
async function storeFile(req, env, user, group, max) {
  const size = Number(req.headers.get('Content-Length') || 0);
  if (!size || !req.body) throw new Stop(411, 'The file is empty.');
  if (size > max) throw new Stop(413, `This file is too large. The limit is ${max / MB} MB.`);
  const used = await one(env.DB, 'SELECT (SELECT COALESCE(SUM(size),0) FROM videos WHERE user_id=?) + (SELECT COALESCE(SUM(size),0) FROM images WHERE user_id=?) AS n', user.id, user.id);
  if (used.n + size > limits(env).perUser) throw new Stop(413, `Your ${limits(env).perUser / MB} MB of storage is full. Delete an old video first.`);
  const key = `${user.id}/${group}/${randomHex(16)}`;
  const saved = await files(env).put(key, req.body);
  // The first bytes show what the file really is. The file name is not trusted.
  const type = kindOf(new Uint8Array(saved.head || await (await env.MEDIA.get(key, { range: { offset: 0, length: 16 } })).arrayBuffer()));
  if (saved.size > max || !type.startsWith(group + '/')) { await files(env).delete(key); throw new Stop(415, group === 'video' ? 'Please choose an MP4, MOV or WebM video.' : 'Please choose a JPG, PNG or WebP image.'); }
  return { key, type, size: saved.size };
}
async function sendFile(req, env, user, table, id) {
  const f = await one(env.DB, `SELECT r2_key, type, size FROM ${table} WHERE id=? AND user_id=?`, id, user.id);
  if (!f) throw new Stop(404, 'File not found.');
  const h = { 'Content-Type': f.type, 'Accept-Ranges': 'bytes', 'Cache-Control': 'private, max-age=3600', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; sandbox" };
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.get('Range') || '');
  if (m && (m[1] || m[2])) {
    const start = m[1] ? Number(m[1]) : Math.max(0, f.size - Number(m[2])), end = m[1] && m[2] ? Math.min(Number(m[2]), f.size - 1) : f.size - 1;
    if (start > end) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${f.size}` } });
    const o = await files(env).get(f.r2_key, { range: { offset: start, length: end - start + 1 } });
    if (!o) throw new Stop(404, 'File not found.');
    return new Response(o.body, { status: 206, headers: { ...h, 'Content-Range': `bytes ${start}-${end}/${f.size}`, 'Content-Length': String(end - start + 1) } });
  }
  const o = await files(env).get(f.r2_key);
  if (!o) throw new Stop(404, 'File not found.');
  return new Response(o.body, { headers: { ...h, 'Content-Length': String(f.size) } });
}

/* ---------- posts ---------- */
async function readPost(b, env, user) {
  const own = async (table, id, name) => { const r = await one(env.DB, `SELECT * FROM ${table} WHERE id=? AND user_id=?`, String(id || ''), user.id); if (!r) throw new Stop(400, `Please choose a ${name}.`); return r; };
  const video = await own('videos', b.video_id, 'video'), channel = await own('channels', b.channel_id, 'channel');
  const title = text(b.title, 100, 'Title'), description = text(b.description, 5000, 'Description', false);
  if (/[<>]/.test(title + description)) throw new Stop(400, 'YouTube does not allow < or > in the title or description.');
  if (new TextEncoder().encode(description).length > 5000) throw new Stop(400, 'The description is too long for YouTube.');
  const tags = [...new Set(String(b.tags || '').split(',').map(t => t.replace(/[<>#]/g, '').trim()).filter(Boolean))];
  if (tags.reduce((n, t) => n + t.length + (t.includes(' ') ? 2 : 0) + 1, 0) > 500) throw new Stop(400, 'Tags can have at most 500 characters in total.');
  if (!['public', 'unlisted', 'private'].includes(b.visibility)) throw new Stop(400, 'Please choose who can see the video.');
  const at = Number(b.scheduled_at);
  if (!Number.isFinite(at) || at < Date.now() - 5 * 60_000) throw new Stop(400, 'Please choose a time in the future.');
  if (at > Date.now() + 365 * DAY) throw new Stop(400, 'Please choose a time within one year.');
  let thumb = null;
  if (b.thumb_id) { const i = await own('images', b.thumb_id, 'thumbnail'); if (i.size > LIMITS.thumb || i.type === 'image/webp') throw new Stop(400, 'A thumbnail must be a JPG or PNG under 2 MB.'); thumb = i.id; }
  return [video.id, channel.id, title, description, tags.join(','), b.visibility, b.for_kids ? 1 : 0, thumb, Math.round(at)];
}

async function state(env, user) {
  const q = (sql) => env.DB.prepare(sql).bind(user.id);
  const r = await env.DB.batch([
    q('SELECT id, name, details, price, created_at FROM products WHERE user_id=? ORDER BY created_at DESC'),
    q('SELECT id, product_id, angle, type, size FROM images WHERE user_id=? ORDER BY created_at'),
    q('SELECT id, product_id, name, type, size, created_at FROM videos WHERE user_id=? ORDER BY created_at DESC'),
    q('SELECT id, kind, title, needs_reconnect, connected_at FROM channels WHERE user_id=? ORDER BY connected_at'),
    q('SELECT id, video_id, channel_id, title, description, tags, visibility, for_kids, thumb_id, scheduled_at, status, attempts, next_try_at, lock_at, youtube_id, note, published_at FROM posts WHERE user_id=? ORDER BY scheduled_at DESC LIMIT 200'),
    q('SELECT at, text FROM events WHERE user_id=? ORDER BY id DESC LIMIT 15')]);
  const [products, images, videos, channels, posts, events] = r.map(x => x.results);
  return { products, images, videos, channels, posts, events, now: Date.now() };
}

async function api(req, env, url, path, ip) {
  const M = req.method, db = env.DB;
  if (path === '/api/register' && M === 'POST') return register(req, env, url, ip);
  if (path === '/api/login' && M === 'POST') return login(req, env, url, ip);
  const user = await currentUser(req, env, url);
  if (path === '/api/me') return json({ user: user && { name: user.name, email: user.email }, google: googleReady(env), redirect: url.origin + '/auth/google/callback', angles: ANGLES, maxVideo: limits(env).video / MB });
  if (!user) throw new Stop(401, 'Please sign in.');
  if (path === '/api/logout' && M === 'POST') {
    const m = /=([0-9a-f]{64})/.exec(req.headers.get('Cookie') || ''); if (m) await run(db, 'DELETE FROM sessions WHERE token_hash=?', await sha256(m[1]));
    return json({ ok: true }, 200, { 'Set-Cookie': cookie(url, '', 0) });
  }
  if (path === '/api/state' && M === 'GET') return json(await state(env, user));

  const [, , what, id, extra] = path.split('/'), now = Date.now(), done = () => json({ ok: true });
  if (what === 'products') {
    if (M === 'POST' && id && extra === 'images') {
      const angle = url.searchParams.get('angle');
      if (!ANGLES.includes(angle)) throw new Stop(400, 'Please choose an angle.');
      if (!await one(db, 'SELECT 1 FROM products WHERE id=? AND user_id=?', id, user.id)) throw new Stop(404, 'Product not found.');
      if ((await one(db, 'SELECT COUNT(*) n FROM images WHERE product_id=?', id)).n >= LIMITS.imagesPerProduct) throw new Stop(400, 'A product can have 12 images.');
      const f = await storeFile(req, env, user, 'image', LIMITS.image);
      await run(db, 'INSERT INTO images VALUES(?,?,?,?,?,?,?,?)', randomHex(12), user.id, id, angle, f.key, f.type, f.size, now);
      return done();
    }
    if ((M === 'POST' && !id) || (M === 'PUT' && id)) {
      const b = await body(req), v = [text(b.name, 120, 'Product name'), text(b.details, 2000, 'Details', false), text(b.price, 40, 'Price', false)];
      if (id) { if (!await run(db, 'UPDATE products SET name=?, details=?, price=? WHERE id=? AND user_id=?', ...v, id, user.id)) throw new Stop(404, 'Product not found.'); return done(); }
      const nid = randomHex(12); await run(db, 'INSERT INTO products VALUES(?,?,?,?,?,?)', nid, user.id, ...v, now); return json({ id: nid });
    }
    if (M === 'DELETE' && id) {
      const imgs = await all(db, 'SELECT r2_key FROM images WHERE product_id=? AND user_id=?', id, user.id);
      await db.batch([db.prepare('UPDATE posts SET thumb_id=NULL WHERE user_id=? AND thumb_id IN (SELECT id FROM images WHERE product_id=?)').bind(user.id, id),
        db.prepare('UPDATE videos SET product_id=NULL WHERE product_id=? AND user_id=?').bind(id, user.id),
        db.prepare('DELETE FROM images WHERE product_id=? AND user_id=?').bind(id, user.id), db.prepare('DELETE FROM products WHERE id=? AND user_id=?').bind(id, user.id)]);
      if (imgs.length) await files(env).delete(imgs.map(i => i.r2_key));
      return done();
    }
  }
  if (what === 'images' && M === 'DELETE' && id) {
    const i = await one(db, 'SELECT r2_key FROM images WHERE id=? AND user_id=?', id, user.id);
    if (i) { await run(db, 'UPDATE posts SET thumb_id=NULL WHERE thumb_id=? AND user_id=?', id, user.id); await run(db, 'DELETE FROM images WHERE id=?', id); await files(env).delete(i.r2_key); }
    return done();
  }
  if (what === 'videos') {
    const product = async p => { if (p && !await one(db, 'SELECT 1 FROM products WHERE id=? AND user_id=?', p, user.id)) throw new Stop(400, 'Please choose a product.'); return p || null; };
    if (M === 'POST' && !id) {
      const name = text(url.searchParams.get('name'), 150, 'Video name'), p = await product(url.searchParams.get('product'));
      const f = await storeFile(req, env, user, 'video', limits(env).video), nid = randomHex(12);
      await run(db, 'INSERT INTO videos VALUES(?,?,?,?,?,?,?,?)', nid, user.id, p, name, f.key, f.type, f.size, now);
      return json({ id: nid });
    }
    if (M === 'PUT' && id) { const b = await body(req); if (!await run(db, 'UPDATE videos SET name=?, product_id=? WHERE id=? AND user_id=?', text(b.name, 150, 'Video name'), await product(b.product_id), id, user.id)) throw new Stop(404, 'Video not found.'); return done(); }
    if (M === 'DELETE' && id) {
      const v = await one(db, 'SELECT r2_key FROM videos WHERE id=? AND user_id=?', id, user.id);
      if (!v) return done();
      if (!await run(db, `DELETE FROM videos WHERE id=? AND NOT EXISTS (SELECT 1 FROM posts WHERE video_id=? AND status IN ('scheduled','pending'))`, id, id)) throw new Stop(409, 'This video is scheduled. Delete its schedule first.');
      await files(env).delete(v.r2_key); return done();
    }
  }
  if (what === 'channels') {
    if (M === 'POST' && id === 'demo') { await run(db, `INSERT INTO channels(id,user_id,kind,channel_id,title,connected_at) VALUES(?,?,'demo','demo','Demo channel (not YouTube)',?) ON CONFLICT DO NOTHING`, randomHex(12), user.id, now); return done(); }
    if (M === 'DELETE' && id) {
      const c = await one(db, 'SELECT * FROM channels WHERE id=? AND user_id=?', id, user.id);
      if (!c) return done();
      if (!await run(db, `DELETE FROM channels WHERE id=? AND NOT EXISTS (SELECT 1 FROM posts WHERE channel_id=? AND status IN ('scheduled','pending'))`, id, id)) throw new Stop(409, 'This channel has scheduled videos. Delete those schedules first.');
      if (c.token_enc) await decrypt(env.APP_SECRET, user.id, c.token_enc).then(t => revoke(env, t)).catch(() => {});
      return done();
    }
  }
  if (what === 'posts') {
    if (M === 'POST' && !id) {
      const v = await readPost(await body(req), env, user), nid = randomHex(12);
      await run(db, 'INSERT INTO posts(id,user_id,video_id,channel_id,title,description,tags,visibility,for_kids,thumb_id,scheduled_at,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)', nid, user.id, ...v, now);
      await log(db, user.id, nid, `"${v[2]}" was scheduled.`); return json({ id: nid });
    }
    const free = `id=? AND user_id=? AND lock_at=0 AND status`;     // never touch a post while it is being uploaded
    if (M === 'PUT' && id) {
      const v = await readPost(await body(req), env, user);
      if (!await run(db, `UPDATE posts SET video_id=?,channel_id=?,title=?,description=?,tags=?,visibility=?,for_kids=?,thumb_id=?,scheduled_at=?,status='scheduled',attempts=0,next_try_at=0,upload_url=NULL,note=NULL WHERE ${free} IN ('scheduled','pending','failed')`, ...v, id, user.id)) throw new Stop(409, 'This video is being published or is already published.');
      await log(db, user.id, id, `"${v[2]}" was changed.`); return done();
    }
    if (M === 'POST' && extra === 'retry') {
      if (!await run(db, `UPDATE posts SET status='scheduled', scheduled_at=?, attempts=0, next_try_at=0, note=NULL WHERE ${free}='failed'`, now, id, user.id)) throw new Stop(409, 'Only a failed video can be tried again.');
      return done();
    }
    if (M === 'DELETE' && id) { if (!await run(db, `DELETE FROM posts WHERE ${free} IN ('scheduled','pending','failed','successful')`, id, user.id)) throw new Stop(409, 'This video is being published now.'); return done(); }
  }
  throw new Stop(404, 'Not found.');
}

/* ---------- connect YouTube with Google OAuth 2.0 ---------- */
async function oauth(req, env, url, path) {
  const back = (msg, ok) => new Response(null, { status: 302, headers: { Location: `/?${ok ? 'connected' : 'problem'}=${encodeURIComponent(msg)}#youtube`, 'Cache-Control': 'no-store' } });
  const user = await currentUser(req, env, url), redirect = url.origin + '/auth/google/callback';
  if (!user) return back('Please sign in first.');
  if (!googleReady(env)) return back('Google is not set up yet.');
  if (path === '/auth/google') {
    const s = randomHex();
    await run(env.DB, 'INSERT INTO oauth_states VALUES(?,?,?)', await sha256(s), user.id, Date.now() + 10 * 60_000);
    return new Response(null, { status: 302, headers: { Location: consentUrl(env, redirect, s), 'Cache-Control': 'no-store' } });
  }
  // The state value works once, for 10 minutes, and only for the user who started.
  const okState = await run(env.DB, 'DELETE FROM oauth_states WHERE state_hash=? AND user_id=? AND expires_at > ?', await sha256(url.searchParams.get('state') || ''), user.id, Date.now());
  if (!okState) return back('The connection link expired. Please try again.');
  if (!url.searchParams.get('code')) return back('You did not give permission.');
  try {
    const t = await exchangeCode(env, url.searchParams.get('code'), redirect), c = await myChannel(env, t.access_token);
    await run(env.DB, `INSERT INTO channels(id,user_id,kind,channel_id,title,token_enc,connected_at) VALUES(?,?,'youtube',?,?,?,?) ON CONFLICT(user_id, channel_id) DO UPDATE SET title=excluded.title, token_enc=excluded.token_enc, needs_reconnect=0, connected_at=excluded.connected_at`,
      randomHex(12), user.id, c.id, c.title, await encrypt(env.APP_SECRET, user.id, t.refresh_token), Date.now());
    return back(c.title, true);
  } catch (e) { return back(e.message); }
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url), path = url.pathname;
    if (!/^\/(api|auth|files)\//.test(path)) return env.ASSETS.fetch(req);
    try {
      if ((env.APP_SECRET || '').length < 16) throw new Stop(503, 'Setup is not finished: APP_SECRET must have at least 16 characters.');
      if (req.method !== 'GET' && req.method !== 'HEAD' && req.headers.get('Origin') !== url.origin) throw new Stop(403, 'This request came from another site.');
      await setup(env.DB);
      if (path.startsWith('/auth/')) { if (req.method !== 'GET' || !['/auth/google', '/auth/google/callback'].includes(path)) throw new Stop(404, 'Not found.'); return await oauth(req, env, url, path); }
      if (path.startsWith('/files/')) {
        const user = await currentUser(req, env, url), [, , t, id] = path.split('/');
        if (!user) throw new Stop(401, 'Please sign in.');
        if (req.method !== 'GET' || !['videos', 'images'].includes(t)) throw new Stop(404, 'Not found.');
        return await sendFile(req, env, user, t, id);
      }
      return await api(req, env, url, path, req.headers.get('CF-Connecting-IP') || 'local');
    } catch (e) {
      if (e instanceof Stop) return json({ error: e.message }, e.status);
      console.error(req.method, path, e?.name, e?.message);
      return json({ error: 'Something went wrong. Please try again.' }, 500);
    }
  },
  async scheduled(_event, env, ctx) { ctx.waitUntil(publishDue(env)); },
};
