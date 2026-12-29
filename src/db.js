// Tables are created on the first request, so there is no separate setup step.
const TABLES = [
  `CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, name TEXT NOT NULL, salt TEXT NOT NULL, hash TEXT NOT NULL, created_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS sessions(token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, expires_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS attempts(k TEXT PRIMARY KEY, n INTEGER NOT NULL, reset_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS oauth_states(state_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, expires_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS channels(id TEXT PRIMARY KEY, user_id TEXT NOT NULL, kind TEXT NOT NULL, channel_id TEXT NOT NULL, title TEXT NOT NULL, token_enc TEXT, needs_reconnect INTEGER NOT NULL DEFAULT 0, connected_at INTEGER NOT NULL, UNIQUE(user_id, channel_id))`,
  `CREATE TABLE IF NOT EXISTS products(id TEXT PRIMARY KEY, user_id TEXT NOT NULL, name TEXT NOT NULL, details TEXT NOT NULL DEFAULT '', price TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS images(id TEXT PRIMARY KEY, user_id TEXT NOT NULL, product_id TEXT NOT NULL, angle TEXT NOT NULL, r2_key TEXT NOT NULL, type TEXT NOT NULL, size INTEGER NOT NULL, created_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS videos(id TEXT PRIMARY KEY, user_id TEXT NOT NULL, product_id TEXT, name TEXT NOT NULL, r2_key TEXT NOT NULL, type TEXT NOT NULL, size INTEGER NOT NULL, created_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS posts(id TEXT PRIMARY KEY, user_id TEXT NOT NULL, video_id TEXT NOT NULL, channel_id TEXT NOT NULL, title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', tags TEXT NOT NULL DEFAULT '', visibility TEXT NOT NULL, for_kids INTEGER NOT NULL DEFAULT 0, thumb_id TEXT, scheduled_at INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'scheduled', attempts INTEGER NOT NULL DEFAULT 0, next_try_at INTEGER NOT NULL DEFAULT 0, lock_at INTEGER NOT NULL DEFAULT 0, upload_url TEXT, youtube_id TEXT, note TEXT, published_at INTEGER, created_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS events(id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT NOT NULL, post_id TEXT, at INTEGER NOT NULL, text TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS due ON posts(status, scheduled_at)`,
];
const ready = new WeakMap();
export function setup(db) {
  if (!ready.has(db)) ready.set(db, db.batch(TABLES.map(t => db.prepare(t))).catch(e => { ready.delete(db); throw e; }));
  return ready.get(db);
}
export const one = (db, sql, ...a) => db.prepare(sql).bind(...a).first();
export const all = async (db, sql, ...a) => (await db.prepare(sql).bind(...a).all()).results;
export const run = async (db, sql, ...a) => (await db.prepare(sql).bind(...a).run()).meta.changes;
export const log = (db, user, post, text) => run(db, 'INSERT INTO events(user_id, post_id, at, text) VALUES(?,?,?,?)', user, post, Date.now(), text);
