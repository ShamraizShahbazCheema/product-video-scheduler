// Files go to Cloudflare R2 when the MEDIA bucket is connected.
// Without R2 (it needs a payment card), they go to Workers KV, which is free but allows only small files.
const MB = 1024 * 1024;
export const limits = env => env.MEDIA ? { video: 95 * MB, perUser: 1024 * MB } : { video: 24 * MB, perUser: 200 * MB };
export const files = env => env.MEDIA || kv(env.FILES);

function kv(ns) {
  return {
    async put(key, stream) { const b = await new Response(stream).arrayBuffer(); await ns.put(key, b); return { size: b.byteLength, head: b.slice(0, 16) }; },
    async head(key) { const s = await ns.get(key, 'stream'); await s?.cancel(); return s ? {} : null; },
    async get(key, { range } = {}) {
      const all = await ns.get(key, 'arrayBuffer');
      if (!all) return null;
      const b = range ? all.slice(range.offset, range.offset + range.length) : all;
      return { size: all.byteLength, body: new Response(b).body, arrayBuffer: async () => b };
    },
    async delete(keys) { for (const k of [keys].flat()) await ns.delete(k); },
  };
}
