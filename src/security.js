const enc = new TextEncoder();
const hex = b => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('');
const b64 = b => btoa(String.fromCharCode(...new Uint8Array(b)));
const unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));

export const randomHex = (n = 32) => hex(crypto.getRandomValues(new Uint8Array(n)));
export const sha256 = async s => hex(await crypto.subtle.digest('SHA-256', enc.encode(s)));

// The browser stretches the password (PBKDF2, 600,000 rounds) and sends the result, never the password.
// The server salts that result again and keeps only this keyed hash.
export async function passwordHash(secret, salt, key) {
  const k = await crypto.subtle.importKey('raw', enc.encode('password:' + secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', k, enc.encode(salt + ':' + key)));
}
export function same(a, b) {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

// YouTube tokens are encrypted (AES-256-GCM) before they are stored. userId ties a token to its owner.
async function aes(secret) {
  const raw = await crypto.subtle.digest('SHA-256', enc.encode('tokens:' + secret));
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
}
export async function encrypt(secret, userId, text) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const out = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: enc.encode(userId) }, await aes(secret), enc.encode(text));
  return b64(iv) + '.' + b64(out);
}
export async function decrypt(secret, userId, stored) {
  const [iv, data] = stored.split('.').map(unb64);
  return new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData: enc.encode(userId) }, await aes(secret), data));
}
