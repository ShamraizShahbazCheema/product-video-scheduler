// Stand-ins for Cloudflare D1, R2 and static files, so the app also runs on a computer with only Node.js.
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, readFileSync, writeFileSync, rmSync, existsSync, statSync, openSync, readSync, closeSync } from 'node:fs';
import { dirname, join, normalize, extname } from 'node:path';

function d1(file) {
  const db = new DatabaseSync(file);
  const stmt = (sql, args = []) => ({
    bind: (...a) => stmt(sql, a),
    first: async () => db.prepare(sql).get(...args) ?? null,
    all: async () => ({ results: db.prepare(sql).all(...args) }),
    run: async () => ({ meta: { changes: Number(db.prepare(sql).run(...args).changes) } }),
    now: () => /^\s*select/i.test(sql) ? { results: db.prepare(sql).all(...args) } : { results: [], meta: { changes: Number(db.prepare(sql).run(...args).changes) } },
  });
  return { prepare: sql => stmt(sql), async batch(list) { db.exec('BEGIN'); try { const r = list.map(s => s.now()); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; } } };
}
function r2(root) {
  const at = k => join(root, k);
  return {
    async put(k, body) { const b = Buffer.from(await new Response(body).arrayBuffer()); mkdirSync(dirname(at(k)), { recursive: true }); writeFileSync(at(k), b); return { size: b.length }; },
    async head(k) { return existsSync(at(k)) ? { size: statSync(at(k)).size } : null; },
    async get(k, { range } = {}) {
      if (!existsSync(at(k))) return null;
      const size = statSync(at(k)).size, off = range?.offset ?? 0, b = Buffer.alloc(Math.max(0, Math.min(range?.length ?? size, size - off)));
      const f = openSync(at(k)); readSync(f, b, 0, b.length, off); closeSync(f);
      return { size, body: new Blob([b]).stream(), arrayBuffer: async () => b.buffer.slice(b.byteOffset, b.byteOffset + b.length) };
    },
    async delete(k) { for (const x of [k].flat()) rmSync(at(x), { force: true }); },
  };
}
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };
const assets = root => ({ async fetch(req) {
  let p = normalize(new URL(req.url).pathname); if (p === '/') p = '/index.html';
  const f = join(root, p);
  if (!f.startsWith(root) || p === '/_headers' || !existsSync(f) || !statSync(f).isFile()) return new Response('Not found', { status: 404 });
  const h = { 'Content-Type': TYPES[extname(f)] || 'application/octet-stream' };
  for (const l of readFileSync(join(root, '_headers'), 'utf8').split('\n')) { const m = /^\s+([\w-]+): (.+)$/.exec(l); if (m) h[m[1]] = m[2]; }
  return new Response(readFileSync(f), { headers: h });
} });
export function makeEnv(dataDir, vars) {
  mkdirSync(dataDir, { recursive: true });
  return { DB: d1(join(dataDir, 'app.db')), MEDIA: r2(join(dataDir, 'media')), ASSETS: assets(join(import.meta.dirname, '../public')), MAX_USERS: '20', ...vars };
}
