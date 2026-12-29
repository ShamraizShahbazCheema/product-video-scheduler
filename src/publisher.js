import { one, all, run, log, setup } from './db.js';
import { files } from './storage.js';
import { decrypt } from './security.js';
import { accessToken, uploadVideo, setThumbnail, PublishError } from './youtube.js';

const LOCK = 16 * 60_000;            // longer than the 15-minute limit of one background run
const WAIT = [2 * 60_000, 10 * 60_000];   // wait before the second and third try

// Runs every minute (see "crons" in wrangler.jsonc).
export async function publishDue(env, now = Date.now()) {
  await setup(env.DB);
  const due = await all(env.DB, `SELECT id FROM posts WHERE status IN ('scheduled','pending') AND scheduled_at <= ? AND next_try_at <= ? AND lock_at < ? ORDER BY scheduled_at LIMIT 2`, now, now, now - LOCK);
  for (const { id } of due) {
    // Only one run can win this update, so a video is never published twice at the same time.
    const won = await run(env.DB, `UPDATE posts SET status='pending', lock_at=?, attempts=attempts+1 WHERE id=? AND status IN ('scheduled','pending') AND scheduled_at <= ? AND next_try_at <= ? AND lock_at < ?`, now, id, now, now, now - LOCK);
    if (won) await publishOne(env, id);
  }
  await run(env.DB, 'DELETE FROM sessions WHERE expires_at < ?', now);
  await run(env.DB, 'DELETE FROM oauth_states WHERE expires_at < ?', now);
  await run(env.DB, 'DELETE FROM attempts WHERE reset_at < ?', now);
  return due.length;
}

async function publishOne(env, id) {
  const db = env.DB, post = await one(db, 'SELECT * FROM posts WHERE id=?', id);
  let channel;
  try {
    const video = await one(db, 'SELECT * FROM videos WHERE id=? AND user_id=?', post.video_id, post.user_id);
    channel = await one(db, 'SELECT * FROM channels WHERE id=? AND user_id=?', post.channel_id, post.user_id);
    if (!video) throw new PublishError('The video was deleted.');
    if (!channel) throw new PublishError('The channel is no longer connected.');
    if (channel.kind === 'demo') {
      if (!await files(env).head(video.r2_key)) throw new PublishError('The video file is missing from storage.');
      await finish(db, post, null, 'Demo only. Nothing was sent to YouTube.');
      return;
    }
    const token = await accessToken(env, await decrypt(env.APP_SECRET, post.user_id, channel.token_enc));
    const result = await uploadVideo(env, token, post, video, url => run(db, 'UPDATE posts SET upload_url=? WHERE id=?', url, id));
    if (!result.id) throw new PublishError('YouTube did not return a video ID.');
    const got = result.status?.privacyStatus, notes = [];
    if (got && got !== post.visibility) notes.push(`YouTube set this video to ${got}.`);
    await finish(db, post, result.id, notes.join(' '));          // saved first, so a thumbnail problem cannot cause a second upload
    if (post.thumb_id) {
      const image = await one(db, 'SELECT * FROM images WHERE id=? AND user_id=?', post.thumb_id, post.user_id);
      const ok = image && await setThumbnail(env, token, result.id, image).catch(() => false);
      if (!ok) { notes.push('The thumbnail was not accepted. Your channel may need phone verification.'); await run(db, 'UPDATE posts SET note=? WHERE id=?', notes.join(' '), id); }
    }
  } catch (e) {
    const known = e instanceof PublishError;
    if (!known) console.error('publish failed', id, e?.name, e?.message);
    const retry = known ? e.retry : true, text = known ? e.message : 'The connection failed.';
    if (e.reconnect && channel) await run(db, 'UPDATE channels SET needs_reconnect=1 WHERE id=?', channel.id);
    if (retry && post.attempts <= WAIT.length) {
      const wait = WAIT[post.attempts - 1];
      await run(db, `UPDATE posts SET lock_at=0, next_try_at=?, note=? WHERE id=?`, Date.now() + wait, `${text} Trying again in ${wait / 60_000} minutes.`, id);
      await log(db, post.user_id, id, `"${post.title}": try ${post.attempts} did not work. ${text}`);
    } else {
      await run(db, `UPDATE posts SET status='failed', lock_at=0, note=? WHERE id=?`, text, id);
      await log(db, post.user_id, id, `"${post.title}" failed. ${text}`);
    }
  }
}
async function finish(db, post, youtubeId, note) {
  await run(db, `UPDATE posts SET status='successful', lock_at=0, upload_url=NULL, youtube_id=?, note=?, published_at=? WHERE id=?`, youtubeId, note, Date.now(), post.id);
  await log(db, post.user_id, post.id, `"${post.title}" ${youtubeId ? 'was published to YouTube.' : 'finished in demo mode.'}`);
}
