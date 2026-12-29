// Run on your own computer:  npm start  ->  http://localhost:8787
import { createServer } from 'node:http';
import { Readable } from 'node:stream';
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import worker from '../src/index.js';
import { publishDue } from '../src/publisher.js';
import { makeEnv } from './env.mjs';

export function serve(env, port) {
  const server = createServer(async (q, s) => {
    try {
      const has = !['GET', 'HEAD'].includes(q.method);
      const req = new Request(`http://${q.headers.host}${q.url}`, { method: q.method, headers: new Headers(Object.entries(q.headers).filter(([k]) => !['connection', 'transfer-encoding'].includes(k))), ...(has ? { body: Readable.toWeb(q), duplex: 'half' } : {}) });
      const r = await worker.fetch(req, env);
      s.writeHead(r.status, Object.fromEntries(r.headers));
      if (r.body) { const out = Readable.fromWeb(r.body); out.on('error', () => s.destroy()); s.on('close', () => out.destroy()); out.pipe(s); } else s.end();
    } catch (e) { console.error(e); if (!s.headersSent) s.writeHead(500); s.end(); }
  });
  return new Promise(ok => server.listen(port, '127.0.0.1', () => ok(server)));
}
if (process.argv[1] === import.meta.filename) {
  const root = join(import.meta.dirname, '..'), data = join(import.meta.dirname, 'data'), vars = {};
  mkdirSync(data, { recursive: true });
  const file = join(root, '.dev.vars');
  if (existsSync(file)) for (const l of readFileSync(file, 'utf8').split('\n')) { const m = /^([A-Z_]+)=(.*)$/.exec(l.trim()); if (m) vars[m[1]] = m[2].replace(/^"|"$/g, ''); }
  if (!vars.APP_SECRET) { const k = join(data, 'secret.txt'); if (!existsSync(k)) writeFileSync(k, randomBytes(32).toString('hex'), { mode: 0o600 }); vars.APP_SECRET = readFileSync(k, 'utf8'); }
  const env = makeEnv(data, vars), port = Number(process.env.PORT || 8787);
  await serve(env, port);
  let busy = false;
  setInterval(async () => { if (busy) return; busy = true; try { await publishDue(env); } catch (e) { console.error(e); } busy = false; }, Number(process.env.CHECK_MS || 60_000));
  console.log(`Open http://localhost:${port}`);
}
