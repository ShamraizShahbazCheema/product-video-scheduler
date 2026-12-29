const $ = (s, r = document) => r.querySelector(s), app = $('#app');
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const when = t => new Date(t).toLocaleString(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });
const size = n => n > 1e6 ? (n / 1048576).toFixed(1) + ' MB' : Math.ceil(n / 1024) + ' KB';
const local = t => { const d = new Date(t - new Date(t).getTimezoneOffset() * 60000); return d.toISOString().slice(0, 16); };
const LABEL = { scheduled: 'Scheduled', pending: 'Pending', successful: 'Successful', failed: 'Failed' };
let me, S, filter = '', toastTimer;

function toast(msg, bad) { const t = $('#toast'); t.textContent = msg; t.className = 'on' + (bad ? ' bad' : ''); clearTimeout(toastTimer); toastTimer = setTimeout(() => t.className = '', bad ? 7000 : 3500); }
async function call(method, path, data) {
  const r = await fetch('/api/' + path, { method, headers: data ? { 'Content-Type': 'application/json' } : {}, body: data ? JSON.stringify(data) : undefined }).catch(() => { throw new Error('No connection. Please try again.'); });
  const d = await r.json().catch(() => ({}));
  if (r.status === 401 && me?.user) { me.user = null; signIn(); }
  if (!r.ok) throw new Error(d.error || 'Something went wrong.');
  return d;
}
function send(path, file, onProgress) {      // XMLHttpRequest, because fetch cannot show upload progress
  return new Promise((ok, no) => { const x = new XMLHttpRequest(); x.open('POST', '/api/' + path); x.upload.onprogress = e => onProgress?.(e.loaded / e.total);
    x.onload = () => { let d = {}; try { d = JSON.parse(x.responseText); } catch {} x.status < 300 ? ok(d) : no(new Error(d.error || 'The upload did not work.')); };
    x.onerror = () => no(new Error('The connection broke during the upload.')); x.send(file); });
}
const busy = async (btn, fn) => { btn.disabled = true; try { await fn(); } catch (e) { toast(e.message, true); } finally { btn.disabled = false; } };

/* ---------- account ---------- */
async function stretch(email, password) {    // the password itself never leaves the browser
  const e = new TextEncoder(), k = await crypto.subtle.importKey('raw', e.encode(password), 'PBKDF2', false, ['deriveBits']);
  const b = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: e.encode('product-video-scheduler:' + email.trim().toLowerCase()), iterations: 600000 }, k, 256);
  return [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('');
}
function signIn(create = false) {
  app.innerHTML = `<div class="auth"><h1>Product Video Scheduler</h1><p class="soft">Upload product videos, pick a time, and let them publish to YouTube by themselves.</p>
  <form class="card"><h2>${create ? 'Create an account' : 'Sign in'}</h2>${create ? '<label>Name<input name="name" required maxlength="80" autocomplete="name"></label>' : ''}
  <label>Email<input name="email" type="email" required autocomplete="email"></label>
  <label>Password ${create ? '<small>at least 10 characters</small>' : ''}<input name="password" type="password" required ${create ? 'minlength="10"' : ''} autocomplete="${create ? 'new' : 'current'}-password"></label>
  <button class="go">${create ? 'Create account' : 'Sign in'}</button></form>
  <p>${create ? 'Already have an account?' : 'New here?'} <button class="link">${create ? 'Sign in' : 'Create an account'}</button></p></div>`;
  $('.link').onclick = () => signIn(!create);
  $('form').onsubmit = e => { e.preventDefault(); const f = e.target; busy($('.go', f), async () => {
    const key = await stretch(f.email.value, f.password.value);
    me.user = (await call('POST', create ? 'register' : 'login', { name: f.name?.value ?? f.elements.name?.value, email: f.email.value, key })).user;
    await load(); }); };
}

/* ---------- pages ---------- */
const PAGES = { dashboard: ['Dashboard', dashboard], products: ['Products', products], videos: ['Videos', videos], youtube: ['YouTube', youtube] };
const page = () => PAGES[location.hash.slice(1)] ? location.hash.slice(1) : 'dashboard';
async function load() { S = await call('GET', 'state'); draw(); }
function draw() {
  if (!me.user || !S) return;
  const p = page();
  app.innerHTML = `<header class="top"><div class="wrap"><strong>Product Video Scheduler</strong><button id="out">Sign out</button></div></header>
  <nav aria-label="Main"><div class="wrap">${Object.entries(PAGES).map(([k, v]) => `<a href="#${k}" ${k === p ? 'aria-current="page"' : ''}>${v[0]}</a>`).join('')}</div></nav><main class="wrap">${PAGES[p][1]()}</main>`;
  $('#out').onclick = e => busy(e.target, async () => { await call('POST', 'logout'); me.user = S = null; signIn(); });
}
const pic = p => { const v = S.videos.find(v => v.id === p.video_id); return p.thumb_id ? `<img class="pic" alt="" src="/files/images/${p.thumb_id}">` : v ? `<video class="pic" style="margin:0" muted playsinline preload="metadata" src="/files/videos/${v.id}#t=0.5"></video>` : '<div class="pic"></div>'; };

function dashboard() {
  const n = k => S.posts.filter(p => p.status === k).length, live = ['pending', 'failed', 'scheduled', 'successful'];
  const list = S.posts.filter(p => !filter || p.status === filter).sort((a, b) => live.indexOf(a.status) - live.indexOf(b.status) || (a.status === 'scheduled' ? a.scheduled_at - b.scheduled_at : b.scheduled_at - a.scheduled_at));
  const next = !S.videos.length ? ['Start by uploading a finished product video.', '#videos', 'Go to Videos'] : !S.channels.length ? ['Next, connect a YouTube channel.', '#youtube', 'Go to YouTube'] : null;
  return `<div class="head"><div><h1>Dashboard</h1><p class="soft">Hello ${esc(me.user.name)}. Times are in your own time zone.</p></div>${next ? '' : '<button class="go" data-do="schedule">Schedule a video</button>'}</div>
  ${S.channels.some(c => c.needs_reconnect) ? '<p class="note bad">A YouTube channel needs permission again. <a href="#youtube">Connect it</a>, then press Retry on the failed video.</p>' : ''}
  <div class="card counts">${Object.keys(LABEL).map(k => `<button data-do="filter" data-id="${k}" aria-pressed="${filter === k}"><b>${n(k)}</b>${LABEL[k]}</button>`).join('')}</div>
  <section class="card"><h2>${filter ? LABEL[filter] + ' videos' : 'All scheduled videos'}</h2>${list.map(post).join('') || `<div class="empty"><p>${next ? next[0] : 'Nothing here yet.'}</p>${next ? `<a href="${next[1]}">${next[2]}</a>` : ''}</div>`}</section>
  <section class="card"><h2>Recent activity</h2><ul class="log">${S.events.map(e => `<li>${esc(e.text)} <span class="soft small">${when(e.at)}</span></li>`).join('') || '<li class="soft">No activity yet.</li>'}</ul></section>`;
}
function post(p) {
  const c = S.channels.find(c => c.id === p.channel_id), free = !p.lock_at, url = p.youtube_id && 'https://youtu.be/' + encodeURIComponent(p.youtube_id);
  return `<article class="post"><div>${pic(p)}</div><div><span class="st ${p.status}">${LABEL[p.status]}</span> <h3 style="margin-top:6px">${esc(p.title)}</h3>
  <p class="soft small">${p.status === 'successful' ? 'Done ' + when(p.published_at) : when(p.scheduled_at)} · ${esc(c?.title || 'Channel removed')} · ${esc(p.visibility)}</p>
  ${p.note ? `<p class="small">${esc(p.note)}</p>` : p.status === 'pending' ? '<p class="small">Uploading now.</p>' : ''}${url ? `<p><a href="${url}" target="_blank" rel="noopener">${url}</a></p>` : ''}
  <div class="acts">${S.videos.some(v => v.id === p.video_id) ? `<button data-do="preview" data-id="${p.video_id}">Preview</button>` : ''}${p.status === 'failed' ? `<button data-do="retry" data-id="${p.id}">Retry</button>` : ''}${p.status !== 'successful' && free ? `<button data-do="schedule" data-post="${p.id}">Edit</button>` : ''}${free ? `<button class="del" data-do="delpost" data-id="${p.id}">Delete</button>` : ''}</div></div></article>`;
}
function products() {
  return `<div class="head"><div><h1>Products</h1><p class="soft">Keep product details and photos from every angle together.</p></div><button class="go" data-do="product">Add a product</button></div>
  <div class="grid">${S.products.map(p => { const im = S.images.filter(i => i.product_id === p.id); return `<section class="card"><h2>${esc(p.name)}</h2>${p.price ? `<p class="small">${esc(p.price)}</p>` : ''}<p class="soft small">${esc(p.details) || 'No details yet.'}</p>
  <div class="imgs">${im.map(i => `<figure><img loading="lazy" src="/files/images/${i.id}" alt="${esc(p.name + ', ' + i.angle)}"><figcaption>${esc(i.angle)}</figcaption><button class="del" data-do="delimage" data-id="${i.id}" aria-label="Delete ${esc(i.angle)} photo">×</button></figure>`).join('')}</div>
  <div class="acts"><button data-do="photos" data-id="${p.id}">Add photos</button><button data-do="product" data-id="${p.id}">Edit</button><button class="del" data-do="delproduct" data-id="${p.id}">Delete</button></div></section>`; }).join('')}</div>
  ${S.products.length ? '' : '<div class="card empty"><p>No products yet. Add one with its photos, then make a video with any video tool.</p></div>'}`;
}
function videos() {
  return `<div class="head"><div><h1>Videos</h1><p class="soft">Make the video in any tool, then upload the finished file here.</p></div><button class="go" data-do="upload">Upload a video</button></div>
  <div class="grid">${S.videos.map(v => `<section class="card"><video controls playsinline preload="metadata" src="/files/videos/${v.id}#t=0.1"></video><h3>${esc(v.name)}</h3><p class="soft small">${esc(S.products.find(p => p.id === v.product_id)?.name || 'No product')} · ${size(v.size)}</p>
  <div class="acts"><button data-do="schedule" data-video="${v.id}">Schedule</button><button data-do="video" data-id="${v.id}">Edit</button><button class="del" data-do="delvideo" data-id="${v.id}">Delete</button></div></section>`).join('')}</div>
  ${S.videos.length ? '' : `<div class="card empty"><p>No videos yet. MP4, MOV and WebM files up to ${me.maxVideo} MB work here.</p></div>`}`;
}
function youtube() {
  return `<div class="head"><div><h1>YouTube</h1><p class="soft">Google asks for your permission. This site never sees your Google password.</p></div>${me.google ? '<button class="go" data-do="connect">Connect a channel</button>' : ''}</div>
  ${me.google ? '<p class="note">Until Google checks and approves this project, YouTube keeps every video uploaded through it <strong>private</strong>, whatever you choose. In Google\'s test mode, you also need to connect again every 7 days.</p>'
    : `<p class="note">YouTube is not set up on this site yet. The owner must add a Google client ID and secret (see the setup guide on GitHub). The return address to enter in Google Cloud is <code>${esc(me.redirect)}</code></p>`}
  <section class="card"><h2>Connected channels</h2>${S.channels.map(c => `<div class="post" style="grid-template-columns:1fr auto;align-items:center"><div><h3>${esc(c.title)}</h3><p class="soft small">${c.kind === 'demo' ? 'Practice only. Videos are never sent to YouTube.' : c.needs_reconnect ? 'Permission expired. Press Connect a channel.' : 'Connected ' + when(c.connected_at)}</p></div><button class="del" data-do="delchannel" data-id="${c.id}">Remove</button></div>`).join('') || '<p class="soft">No channels yet.</p>'}
  ${S.channels.some(c => c.kind === 'demo') ? '' : '<div class="acts"><button data-do="demo">Add a demo channel</button></div><p class="soft small" style="margin-top:8px">A demo channel lets you try scheduling without YouTube.</p>'}</section>`;
}

/* ---------- windows ---------- */
function open(html, submit) {
  const d = document.createElement('dialog'); d.innerHTML = `<form>${html}</form>`; document.body.append(d);
  d.addEventListener('close', () => d.remove()); d.showModal();
  $('[data-close]', d)?.addEventListener('click', () => d.close());
  $('form', d).onsubmit = e => { e.preventDefault(); const b = $('.go', d); if (b) busy(b, async () => { await submit(e.target, d); d.close(); await load(); }); };
  return d;
}
const foot = t => `<div class="acts"><button class="go">${t}</button><button type="button" data-close>Cancel</button></div>`;
const options = (list, sel, none) => (none ? `<option value="">${none}</option>` : '') + list.map(x => `<option value="${esc(x.id)}" ${x.id === sel ? 'selected' : ''}>${esc(x.name || x.title)}</option>`).join('');
const productField = sel => `<label>Product <small>optional</small><select name="product">${options(S.products, sel, 'No product')}</select></label>`;

const DO = {
  filter: id => { filter = filter === id ? '' : id; draw(); },
  product(id) { const p = S.products.find(p => p.id === id) || {};
    open(`<h2>${id ? 'Edit product' : 'Add a product'}</h2><label>Product name<input name="pname" required maxlength="120" value="${esc(p.name)}"></label><label>Price <small>optional</small><input name="price" maxlength="40" placeholder="Rs. 4,500" value="${esc(p.price)}"></label><label>Details <small>optional</small><textarea name="details" maxlength="2000">${esc(p.details)}</textarea></label>${foot('Save')}`,
      f => call(id ? 'PUT' : 'POST', 'products' + (id ? '/' + id : ''), { name: f.pname.value, price: f.price.value, details: f.details.value })); },
  photos(id) { const d = open(`<h2>Add photos</h2><label>Photos <small>JPG, PNG or WebP, up to 5 MB each</small><input name="files" type="file" accept="image/jpeg,image/png,image/webp" multiple required></label><div id="angles"></div><progress max="1" value="0" hidden></progress>${foot('Upload')}`, async f => {
      const files = [...f.files.files], bar = $('progress', f); bar.hidden = false;
      for (const [i, file] of files.entries()) { try { await send(`products/${id}/images?angle=${encodeURIComponent(f.elements['a' + i].value)}`, file, x => bar.value = (i + x) / files.length); } catch (e) { await load(); throw new Error(`${file.name}: ${e.message}`); } } });
    $('[type=file]', d).onchange = e => $('#angles', d).innerHTML = [...e.target.files].map((f, i) => `<label>${esc(f.name)}<select name="a${i}">${me.angles.map((a, j) => `<option ${j === i % me.angles.length ? 'selected' : ''}>${a}</option>`).join('')}</select></label>`).join(''); },
  upload() { const d = open(`<h2>Upload a video</h2><label>Video file <small>MP4, MOV or WebM, up to ${me.maxVideo} MB</small><input name="file" type="file" accept="video/mp4,video/quicktime,video/webm" required></label><label>Name<input name="vname" required maxlength="150"></label>${productField()}<progress max="1" value="0" hidden></progress>${foot('Upload')}`, async f => {
      const file = f.file.files[0]; if (file.size > me.maxVideo * 1048576) throw new Error(`This video is larger than ${me.maxVideo} MB. Please make it smaller first.`);
      const bar = $('progress', f); bar.hidden = false; await send(`videos?name=${encodeURIComponent(f.vname.value)}&product=${encodeURIComponent(f.product.value)}`, file, x => bar.value = x); toast('Video uploaded.'); });
    $('[type=file]', d).onchange = e => { const n = $('[name=vname]', d); if (!n.value && e.target.files[0]) n.value = e.target.files[0].name.replace(/\.\w+$/, '').slice(0, 150); }; },
  video(id) { const v = S.videos.find(v => v.id === id); open(`<h2>Edit video</h2><label>Name<input name="vname" required maxlength="150" value="${esc(v.name)}"></label>${productField(v.product_id)}${foot('Save')}`, f => call('PUT', 'videos/' + id, { name: f.vname.value, product_id: f.product.value })); },
  preview(id) { const v = S.videos.find(v => v.id === id); open(`<h2>${esc(v.name)}</h2><video controls autoplay playsinline src="/files/videos/${id}"></video><button type="button" data-close>Close</button>`); },
  schedule(_, el) {
    if (!S.videos.length || !S.channels.length) return toast(S.videos.length ? 'First add a channel on the YouTube page.' : 'First upload a video.', true);
    const p = S.posts.find(p => p.id === el.dataset.post) || {}, vid = p.video_id || el.dataset.video || S.videos[0].id;
    const thumbs = v => { const pid = S.videos.find(x => x.id === v)?.product_id; return S.images.filter(i => i.type !== 'image/webp' && i.size <= 2097152 && (!pid || i.product_id === pid)).map(i => ({ id: i.id, name: `${S.products.find(x => x.id === i.product_id)?.name}: ${i.angle}` })); };
    const d = open(`<h2>${p.id ? 'Edit schedule' : 'Schedule a video'}</h2><label>Video<select name="video">${options(S.videos, vid)}</select></label><video controls playsinline preload="metadata" src="/files/videos/${vid}"></video>
    <label>Channel<select name="channel">${options(S.channels, p.channel_id)}</select></label><label>Title<input name="vtitle" required maxlength="100" value="${esc(p.title)}"></label><label>Description <small>optional</small><textarea name="desc" maxlength="5000">${esc(p.description)}</textarea></label>
    <label>Tags <small>separate with commas</small><input name="tags" maxlength="500" placeholder="lawn suit, summer collection" value="${esc((p.tags || '').split(',').join(', '))}"></label>
    <div class="two"><label>Publish at<input name="at" type="datetime-local" required value="${local(p.scheduled_at || Date.now() + 3600000)}"></label><label>Who can see it<select name="vis">${['public', 'unlisted', 'private'].map(x => `<option value="${x}" ${x === (p.visibility || 'public') ? 'selected' : ''}>${x[0].toUpperCase() + x.slice(1)}</option>`).join('')}</select></label></div>
    <label>Thumbnail <small>a JPG or PNG product photo under 2 MB</small><select name="thumb">${options(thumbs(vid), p.thumb_id, 'Let YouTube choose')}</select></label>
    <label class="check"><input name="kids" type="checkbox" ${p.for_kids ? 'checked' : ''}><span>This video is made for children (YouTube requires an answer)</span></label>${foot(p.id ? 'Save' : 'Schedule')}`, async f => {
      await call(p.id ? 'PUT' : 'POST', 'posts' + (p.id ? '/' + p.id : ''), { video_id: f.video.value, channel_id: f.channel.value, title: f.vtitle.value, description: f.desc.value, tags: f.tags.value, visibility: f.vis.value, for_kids: f.kids.checked, thumb_id: f.thumb.value, scheduled_at: new Date(f.at.value).getTime() });
      filter = ''; location.hash = 'dashboard'; toast('Saved. It will publish at ' + when(new Date(f.at.value)) + '.'); });
    const fill = () => { const f = $('form', d), v = S.videos.find(x => x.id === f.video.value), pr = S.products.find(x => x.id === v.product_id); $('video', d).src = '/files/videos/' + v.id; f.thumb.innerHTML = options(thumbs(v.id), p.thumb_id, 'Let YouTube choose'); if (!f.vtitle.value) f.vtitle.value = (pr?.name || v.name).slice(0, 100); if (!f.desc.value && pr) f.desc.value = [pr.details, pr.price && 'Price: ' + pr.price].filter(Boolean).join('\n\n'); };
    $('[name=video]', d).onchange = fill; if (!p.id) fill();
  },
  connect: () => location.href = '/auth/google',
  demo: async () => { await call('POST', 'channels/demo'); await load(); },
  retry: async id => { await call('POST', `posts/${id}/retry`); toast('It will try again within a minute.'); await load(); },
};
for (const [k, path, q] of [['delpost', 'posts/', 'Delete this entry? A video already on YouTube stays there.'], ['delproduct', 'products/', 'Delete this product and its photos? Its videos stay.'], ['delimage', 'images/', 'Delete this photo?'], ['delvideo', 'videos/', 'Delete this video file?'], ['delchannel', 'channels/', 'Remove this channel?']])
  DO[k] = async id => { if (confirm(q)) { await call('DELETE', path + id); await load(); } };

app.addEventListener('click', e => { const b = e.target.closest('[data-do]'); if (b) busy(b, async () => DO[b.dataset.do](b.dataset.id, b)); });
addEventListener('hashchange', () => { draw(); scrollTo(0, 0); });
// Refresh the dashboard while it is open, but never while a window is open or a video is playing.
setInterval(() => { if (me?.user && S && page() === 'dashboard' && !document.hidden && !$('dialog')) load().catch(() => {}); }, 20000);

try {
  me = await call('GET', 'me');
  const q = new URLSearchParams(location.search);
  if (q.has('connected') || q.has('problem')) { history.replaceState(null, '', '/' + location.hash); q.has('connected') ? toast('Connected: ' + q.get('connected')) : toast(q.get('problem'), true); }
  me.user ? await load() : signIn();
} catch (e) { app.innerHTML = `<div class="auth"><p class="note bad">${esc(e.message)}</p></div>`; }
