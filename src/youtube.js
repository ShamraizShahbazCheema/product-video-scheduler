import { files } from './storage.js';

export const SCOPES = ['https://www.googleapis.com/auth/youtube.upload', 'https://www.googleapis.com/auth/youtube.readonly'];
const CHUNK = 8 * 1024 * 1024;   // YouTube needs a multiple of 256 KB

// retry = true means the same upload may work later
export class PublishError extends Error { constructor(message, { retry = false, reconnect = false } = {}) { super(message); this.retry = retry; this.reconnect = reconnect; } }

const set = v => v && v.trim() && v.trim().toLowerCase() !== 'none';
export const googleReady = env => Boolean(set(env.GOOGLE_CLIENT_ID) && set(env.GOOGLE_CLIENT_SECRET));
const auth = env => env.TEST_GOOGLE_URL || 'https://oauth2.googleapis.com';
const api = env => env.TEST_GOOGLE_URL || 'https://www.googleapis.com';

export function consentUrl(env, redirect, state) {
  const q = new URLSearchParams({ client_id: env.GOOGLE_CLIENT_ID.trim(), redirect_uri: redirect, response_type: 'code', scope: SCOPES.join(' '),
    access_type: 'offline', prompt: 'consent', include_granted_scopes: 'false', state });
  return 'https://accounts.google.com/o/oauth2/v2/auth?' + q;
}
const tokenCall = (env, fields) => fetch(auth(env) + '/token', { method: 'POST',
  body: new URLSearchParams({ client_id: env.GOOGLE_CLIENT_ID.trim(), client_secret: env.GOOGLE_CLIENT_SECRET.trim(), ...fields }) });

export async function exchangeCode(env, code, redirect) {
  const r = await tokenCall(env, { code, redirect_uri: redirect, grant_type: 'authorization_code' });
  const t = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error('Google did not accept the sign-in. Please try again.');
  if (!SCOPES.every(s => (t.scope || '').split(' ').includes(s))) throw new Error('Please tick both YouTube permissions on the Google screen.');
  if (!t.refresh_token) throw new Error('Google did not give long-term permission. Please connect again.');
  return t;
}
export async function accessToken(env, refresh) {
  const r = await tokenCall(env, { refresh_token: refresh, grant_type: 'refresh_token' });
  const t = await r.json().catch(() => ({}));
  if (r.ok) return t.access_token;
  if (t.error === 'invalid_grant') throw new PublishError('YouTube permission has expired. Connect the channel again, then press Retry.', { reconnect: true });
  throw new PublishError('Google sign-in is not available right now.', { retry: r.status >= 500 || r.status === 429 });
}
export const revoke = (env, token) => fetch(auth(env) + '/revoke', { method: 'POST', body: new URLSearchParams({ token }) }).catch(() => {});

export async function myChannel(env, token) {
  const r = await fetch(api(env) + '/youtube/v3/channels?part=snippet&mine=true', { headers: { Authorization: 'Bearer ' + token } });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error('YouTube did not answer. Check that YouTube Data API v3 is enabled in Google Cloud.');
  if (!d.items?.length) throw new Error('This Google account has no YouTube channel. Create one on YouTube first.');
  return { id: d.items[0].id, title: d.items[0].snippet.title };
}

async function explain(r) {
  const d = await r.json().catch(() => ({}));
  const reason = d.error?.errors?.[0]?.reason || '';
  if (['quotaExceeded', 'uploadLimitExceeded', 'rateLimitExceeded', 'dailyLimitExceeded'].includes(reason)) return new PublishError('The daily YouTube upload limit is reached. Press Retry tomorrow.');
  if (reason === 'youtubeSignupRequired') return new PublishError('This Google account has no YouTube channel.');
  if (r.status === 401) return new PublishError('YouTube did not accept the permission.', { retry: true });
  return new PublishError(`YouTube refused the upload${d.error?.message ? ': ' + String(d.error.message).replace(/<[^>]*>/g, '').slice(0, 200) : ' (error ' + r.status + ')'}`, { retry: r.status >= 500 || r.status === 429 });
}
const from = r => { const m = /bytes=0-(\d+)/.exec(r.headers.get('Range') || ''); return m ? Number(m[1]) + 1 : 0; };

// Resumable upload: the video goes in 8 MB parts. If the connection breaks, the next run continues from the last saved part.
export async function uploadVideo(env, token, post, video, saveUrl) {
  const head = { Authorization: 'Bearer ' + token };
  let url = post.upload_url, at = 0;
  if (url) {
    const r = await fetch(url, { method: 'PUT', headers: { ...head, 'Content-Range': `bytes */${video.size}` } });
    if (r.status === 200 || r.status === 201) return r.json();        // it had finished, only the answer was lost
    if (r.status === 308) at = from(r);
    else if (r.status === 404 || r.status === 410) url = null;
    else throw await explain(r);
  }
  if (!url) {
    const r = await fetch(api(env) + '/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status', { method: 'POST',
      headers: { ...head, 'Content-Type': 'application/json; charset=UTF-8', 'X-Upload-Content-Type': video.type, 'X-Upload-Content-Length': String(video.size) },
      body: JSON.stringify({ snippet: { title: post.title, description: post.description, tags: post.tags ? post.tags.split(',') : [], categoryId: '22' },
        status: { privacyStatus: post.visibility, selfDeclaredMadeForKids: Boolean(post.for_kids) } }) });
    if (!r.ok) throw await explain(r);
    url = r.headers.get('Location'); at = 0;
    if (!url) throw new PublishError('YouTube did not start the upload.', { retry: true });
    await saveUrl(url);
  }
  for (let stuck = 0; stuck < 3;) {
    const length = Math.min(CHUNK, video.size - at);
    const part = await files(env).get(video.r2_key, { range: { offset: at, length } });
    if (!part) throw new PublishError('The video file is missing from storage.');
    const r = await fetch(url, { method: 'PUT', headers: { ...head, 'Content-Type': video.type, 'Content-Range': `bytes ${at}-${at + length - 1}/${video.size}` }, body: await part.arrayBuffer() });
    if (r.status === 200 || r.status === 201) return r.json();
    if (r.status !== 308) throw await explain(r);
    const next = from(r); stuck = next > at ? 0 : stuck + 1; at = next;
  }
  throw new PublishError('The upload stopped moving.', { retry: true });
}
export async function setThumbnail(env, token, youtubeId, image) {
  const file = await files(env).get(image.r2_key);
  if (!file) return false;
  const r = await fetch(`${api(env)}/upload/youtube/v3/thumbnails/set?uploadType=media&videoId=${encodeURIComponent(youtubeId)}`, { method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': image.type }, body: await file.arrayBuffer() });
  return r.ok;
}
