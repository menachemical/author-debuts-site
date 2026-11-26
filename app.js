'use strict';

// ---------- Storage (all access guarded: private mode / blocked storage) ----------

const store = {
  get(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw == null ? fallback : JSON.parse(raw);
    } catch { return fallback; }
  },
  set(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* ignore */ }
  },
};

const READ_KEY = 'authorDebuts.read.v1';     // { "<author name>": true|false }
const IMG_KEY = 'authorDebuts.images.v1';    // { "<slug>": { cover, photo } }
const UI_KEY = 'authorDebuts.ui.v1';         // { filter, sort }

// ---------- State ----------

let authors = [];
let readMap = store.get(READ_KEY, {});
const ui = Object.assign({ filter: 'all', sort: 'author', query: '' }, store.get(UI_KEY, {}), { query: '' });
let listScrollY = 0;

const $ = (sel, root = document) => root.querySelector(sel);
const listView = $('#list-view');
const detailView = $('#detail-view');

// ---------- Helpers ----------

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const slugify = (s) => String(s).normalize('NFKD').replace(/[̀-ͯ]/g, '')
  .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

const fold = (s) => String(s ?? '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase();

const SUFFIXES = new Set(['jr', 'jr.', 'sr', 'sr.', 'ii', 'iii', 'iv', 'md', 'phd']);
function surnameKey(name) {
  const first = String(name).split(/\s+(?:&|and)\s+/i)[0].split(',')[0].trim();
  const parts = first.split(/\s+/).filter((p) => !SUFFIXES.has(p.toLowerCase()));
  const last = parts.length > 1 ? parts[parts.length - 1] : parts[0] || '';
  return fold(last + ' ' + parts.slice(0, -1).join(' '));
}

const initials = (name) => String(name).split(/\s+(?:&|and)\s+/i)[0].replace(/[^\p{L}\s.-]/gu, '')
  .split(/[\s.-]+/).filter(Boolean).filter((p) => !SUFFIXES.has(p.toLowerCase()))
  .map((p) => p[0].toUpperCase()).filter((_, i, a) => i === 0 || i === a.length - 1).join('');

const isRead = (a) => (a.name in readMap ? !!readMap[a.name] : !!a.read);

function setRead(a, value) {
  readMap[a.name] = value;
  store.set(READ_KEY, readMap);
}

const isNovel = (type) => !type || /^novel\b/i.test(type.trim());

// ---------- Icons (sizes set inline so an icon can never render huge if CSS is missing) ----------

const svg = (size, body, extra = '') => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" aria-hidden="true"${extra}>${body}</svg>`;
const icon = {
  check: (n = 18) => svg(n, '<path d="M5 12.5l4.5 4.5L19 7.5"/>'),
  chevron: svg(22, '<path d="m9 6 6 6-6 6"/>', ' class="chev"'),
  back: svg(24, '<path d="m15 6-6 6 6 6"/>'),
  ribbon: svg(18, '<circle cx="12" cy="9" r="6"/><path d="M8.5 14 7 22l5-3 5 3-1.5-8"/>'),
  info: svg(17, '<circle cx="12" cy="12" r="9"/><path d="M12 11v5"/><path d="M12 8h.01"/>'),
  star: svg(26, '<path d="M12 3l2.6 5.6 6 .8-4.4 4.2 1.1 6L12 16.7 6.7 19.6l1.1-6L3.4 9.4l6-.8z"/>'),
  search: svg(36, '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>', ' style="stroke-width:1.6"'),
  image: svg(22, '<rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="9" cy="10" r="1.6"/><path d="m21 16-5-5-8 8"/>', ' style="stroke-width:1.8"'),
};

// ---------- Rendering pieces shared by card + detail ----------

function seriesHTML(a) {
  if (!(a.debut && a.debut.title)) return '';
  return a.series && a.series.started && a.series.name
    ? `<p class="line"><span class="label">Starts:</span> ${esc(a.series.name)}</p>`
    : '<p class="standalone">Standalone</p>';
}

function pensHTML(a) {
  const list = (a.pseudonyms || []).filter((p) => p && p.name);
  if (!list.length) return '';
  return `<div class="pens">${list.map((p) => {
    const f = p.first || {};
    const tail = [f.year ? `(${esc(f.year)})` : '', p.series && p.series.started && p.series.name ? `, starts ${esc(p.series.name)}` : ''].join('');
    return `<p class="pen"><strong>as ${esc(p.name)}:</strong>${f.title ? ` <em>${esc(f.title)}</em> ${tail}` : ''}</p>`;
  }).join('')}</div>`;
}

function awardsHTML(a) {
  const list = (a.awards || []).filter(Boolean);
  return list.length ? `<p class="awards">${icon.ribbon}<span>${list.map(esc).join(' · ')}</span></p>` : '';
}

function metaHTML(a, prefix = '') {
  const d = a.debut || {};
  const bits = [];
  if (d.year) bits.push(`<span>${prefix}${esc(d.year)}</span>`);
  if (!isNovel(d.type)) bits.push(`<span class="pill">${esc(d.type)}</span>`);
  if (d.publishedAs) bits.push(`<span>as ${esc(d.publishedAs)}</span>`);
  return bits.length ? `<span class="meta">${bits.join('')}</span>` : '';
}

const unverifiedHTML = (a, withIcon = true) => (a.confidence && a.confidence !== 'high')
  ? `<p class="unverified">${withIcon ? icon.info : ''}<span>Not yet verified. Worth a double-check.</span></p>` : '';

const toggleLabel = (a, read) => (read ? `${a.name}: read. Tap to untick.` : `Mark ${a.name} as read`);

function toggleHTML(a, big = false) {
  const read = isRead(a);
  return `<button type="button" class="read-toggle${big ? ' big' : ''}" data-read="${esc(a.slug)}" aria-pressed="${read}" aria-label="${esc(toggleLabel(a, read))}">
    <span class="box">${icon.check(big ? 19 : 18)}</span><span class="read-label">${read ? 'Read' : 'I’ve read it'}</span>
  </button>`;
}

// ---------- List screen ----------

function matches(a, q) {
  if (!q) return true;
  const hay = [a.name, a.debut && a.debut.title, a.debut && a.debut.publishedAs,
    ...(a.pseudonyms || []).flatMap((p) => [p.name, p.first && p.first.title])].map(fold).join('\n');
  return hay.includes(q);
}

function visibleAuthors() {
  const q = fold(ui.query.trim());
  const list = authors.filter((a) => matches(a, q)).filter((a) =>
    ui.filter === 'all' ? true : ui.filter === 'read' ? isRead(a) : !isRead(a));
  const byName = (x, y) => x.sortKey.localeCompare(y.sortKey);
  list.sort(ui.sort === 'year'
    ? (x, y) => ((x.debut && x.debut.year) || 9999) - ((y.debut && y.debut.year) || 9999) || byName(x, y)
    : byName);
  return list;
}

function cardHTML(a) {
  const read = isRead(a);
  return `<li class="card${read ? ' is-read' : ''}" data-slug="${esc(a.slug)}">
    <h2 class="card-heading">
      <button type="button" class="card-open" data-open="${esc(a.slug)}">
        <span class="stack">
          <span class="author">${esc(a.name)}</span>
          <span>
            <span class="title">${esc((a.debut && a.debut.title) || 'Debut not found yet')}</span>
            ${metaHTML(a)}
          </span>
        </span>
        ${icon.chevron}
      </button>
    </h2>
    ${seriesHTML(a)}
    ${pensHTML(a)}
    ${awardsHTML(a)}
    ${unverifiedHTML(a)}
    <div class="divider"></div>
    ${toggleHTML(a)}
  </li>`;
}

function renderProgress() {
  const total = authors.length;
  const done = authors.filter(isRead).length;
  $('#progress-text').textContent = `${done} of ${total} debuts read`;
  const bar = $('#progress-bar');
  bar.setAttribute('aria-valuemax', String(total));
  bar.setAttribute('aria-valuenow', String(done));
  $('#progress-fill').style.width = total ? `${(done / total) * 100}%` : '0';
  return { total, done };
}

function renderList() {
  const { total, done } = renderProgress();
  const list = visibleAuthors();
  $('#cards').innerHTML = list.map(cardHTML).join('');

  $('#banner').innerHTML = total > 0 && done === total && !ui.query
    ? `<section class="banner" role="status"><span class="banner-icon">${icon.star}</span><div><h2>All done!</h2><p>You’ve read every debut on the list.</p></div></section>`
    : '';

  let empty = '';
  if (!list.length) {
    if (ui.query.trim()) {
      empty = `<section class="empty">${icon.search}
        <p class="big-line">No authors match “${esc(ui.query.trim())}”</p>
        <p class="sub">Check the spelling, or try a book title.</p>
        <button type="button" class="outline-btn" data-action="clear-search">Clear search</button></section>`;
    } else if (ui.filter === 'read') {
      empty = '<p class="quiet-empty">Nothing ticked off yet. Your first one will show up here.</p>';
    } else if (ui.filter === 'unread' && total && done < total) {
      empty = '<p class="quiet-empty">Nothing left to read. Every debut on the list is ticked off.</p>';
    } else if (!total) {
      empty = '<p class="quiet-empty">No authors yet. The list is still being put together.</p>';
    }
  }
  $('#empty').innerHTML = empty;

  document.querySelectorAll('[data-filter]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.filter === ui.filter)));
  $('#sort').value = ui.sort;
  $('#search-clear').hidden = !ui.query;
}

// ---------- Detail screen ----------

function renderDetail(a) {
  const d = a.debut || {};
  const sh = a.sheet || {};
  const notes = [
    a.notes ? `<p class="notes">${esc(a.notes)}</p>` : '',
    sh.correct === false && sh.title
      ? `<p class="notes">Your spreadsheet had <em>${esc(sh.title)}</em>${sh.year ? ` (${esc(sh.year)})` : ''}.${sh.discrepancy ? ` ${esc(sh.discrepancy)}` : ''}</p>` : '',
  ].join('');
  detailView.innerHTML = `
    <div class="detail${isRead(a) ? ' is-read' : ''}">
      <button type="button" class="back" data-action="back">${icon.back}All authors</button>
      <div class="visuals">
        <figure id="cover-fig"><div class="cover loading" id="cover" aria-hidden="true"></div></figure>
        <figure class="photo-fig" id="photo-fig"><div class="photo loading" id="photo" aria-hidden="true"></div></figure>
      </div>
      <div class="info">
        <h1 tabindex="-1">${esc(a.name)}</h1>
        <div>
          <p class="title">${esc(d.title || 'Debut not found yet')}</p>
          ${metaHTML(a, 'Debut, ')}
        </div>
        ${seriesHTML(a)}
        ${pensHTML(a)}
        ${awardsHTML(a)}
        ${unverifiedHTML(a, false)}
        ${notes}
      </div>
      ${toggleHTML(a, true)}
    </div>`;
  loadImages(a);
}

// ---------- Images (Open Library, then Wikipedia / Google Books fallbacks) ----------

let imgCache = store.get(IMG_KEY, {});
const saveImgCache = () => store.set(IMG_KEY, imgCache);

const OL = 'https://covers.openlibrary.org';
const getJSON = (url) => fetch(url).then((r) => (r.ok ? r.json() : null)).catch(() => null);

// Resolve to the first URL that actually loads as an image, or null.
function firstLoadable(urls) {
  return urls.reduce((p, url) => p.then((found) => found || new Promise((resolve) => {
    if (!url) return resolve(null);
    const img = new Image();
    img.referrerPolicy = 'no-referrer';
    img.onload = () => resolve(img.naturalWidth > 1 ? url : null);
    img.onerror = () => resolve(null);
    img.src = url;
  })), Promise.resolve(null));
}

let olSearchMemo = new Map();
function olSearch(a) {
  if (!olSearchMemo.has(a.slug)) {
    const d = a.debut || {};
    const author = d.publishedAs || a.name.split(/\s+(?:&|and)\s+/i)[0];
    const q = new URLSearchParams({ title: d.title || '', author, limit: '5', fields: 'key,title,cover_i,isbn,author_key' });
    olSearchMemo.set(a.slug, d.title ? getJSON(`https://openlibrary.org/search.json?${q}`).then((r) => (r && r.docs) || []) : Promise.resolve([]));
  }
  return olSearchMemo.get(a.slug);
}

async function wikiPhoto(title, requireWriter) {
  if (!title) return null;
  const r = await getJSON(`https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(title.replace(/ /g, '_'))}`);
  if (!r || r.type === 'disambiguation' || !r.thumbnail) return null;
  if (requireWriter && !/(author|writer|novelist|journalist|poet|memoirist)/i.test(`${r.description || ''} ${r.extract || ''}`)) return null;
  return r.thumbnail.source;
}

async function findCover(a) {
  const img = a.images || {};
  const d = a.debut || {};
  const direct = [
    img.coverId && `${OL}/b/id/${img.coverId}-L.jpg?default=false`,
    img.isbn && `${OL}/b/isbn/${encodeURIComponent(img.isbn)}-L.jpg?default=false`,
  ];
  let url = await firstLoadable(direct);
  if (url) return url;

  const docs = await olSearch(a);
  const withCover = docs.filter((x) => x.cover_i).slice(0, 2);
  url = await firstLoadable(withCover.map((x) => `${OL}/b/id/${x.cover_i}-L.jpg?default=false`));
  if (url) return url;

  if (d.title) {
    const q = `intitle:${d.title} inauthor:${(d.publishedAs || a.name).split(/\s+(?:&|and)\s+/i)[0]}`;
    const g = await getJSON(`https://www.googleapis.com/books/v1/volumes?maxResults=3&q=${encodeURIComponent(q)}`);
    const links = ((g && g.items) || []).map((it) => it.volumeInfo && it.volumeInfo.imageLinks).filter(Boolean);
    url = await firstLoadable(links.map((l) => (l.thumbnail || l.smallThumbnail || '').replace(/^http:/, 'https:').replace('&edge=curl', '')));
  }
  return url;
}

async function findPhoto(a) {
  const img = a.images || {};
  let url = await wikiPhoto(img.wikipediaTitle, false);
  if (url) return url;

  const keys = [img.olAuthorKey];
  const docs = await olSearch(a);
  docs.forEach((x) => (x.author_key || []).slice(0, 1).forEach((k) => keys.push(k)));
  url = await firstLoadable([...new Set(keys.filter(Boolean))].slice(0, 3).map((k) => `${OL}/a/olid/${k}-M.jpg?default=false`));
  if (url) return url;

  // Last resort: Wikipedia by name, only if the article is clearly about a writer.
  return img.wikipediaTitle ? null : wikiPhoto(a.name.split(/\s+(?:&|and)\s+/i)[0], true);
}

function setCaption(figId, text) {
  const fig = $('#' + figId);
  if (!fig) return;
  const old = $('figcaption', fig);
  if (old) old.remove();
  if (text) fig.insertAdjacentHTML('beforeend', `<figcaption>${text}</figcaption>`);
}

function paintCover(a, url) {
  const el = $('#cover');
  if (!el) return;
  if (url) {
    el.className = 'cover';
    el.innerHTML = `<img src="${esc(url)}" alt="" referrerpolicy="no-referrer">`;
    setCaption('cover-fig', '');
  } else {
    el.className = 'cover fallback';
    el.innerHTML = `<span class="cover-title">${esc((a.debut && a.debut.title) || '')}</span>
      <span class="cover-foot">${icon.image}<span>${esc(a.name)}</span></span>`;
    setCaption('cover-fig', 'No cover found');
  }
}

function paintPhoto(a, url) {
  const el = $('#photo');
  if (!el) return;
  if (url) {
    el.className = 'photo';
    el.innerHTML = `<img src="${esc(url)}" alt="" referrerpolicy="no-referrer">`;
    setCaption('photo-fig', '');
  } else {
    el.className = 'photo fallback';
    el.textContent = initials(a.name);
    setCaption('photo-fig', 'No photo found');
  }
}

async function loadImages(a) {
  const key = a.slug;
  const cached = imgCache[key] || {};
  const current = () => detailView.dataset.slug === key;

  const job = (field, finder, paint) => {
    if (field in cached) return paint(a, cached[field]);
    finder(a).then((url) => {
      imgCache[key] = Object.assign(imgCache[key] || {}, { [field]: url || null });
      saveImgCache();
      if (current()) paint(a, url);
    }).catch(() => current() && paint(a, null));
  };
  job('cover', findCover, paintCover);
  job('photo', findPhoto, paintPhoto);
}

// ---------- Routing (hash, so the phone's back gesture works) ----------

function route() {
  const m = location.hash.match(/^#\/author\/([^/?#]+)/);
  const a = m && authors.find((x) => x.slug === decodeURIComponent(m[1]));
  if (a) {
    if (!listView.hidden) listScrollY = window.scrollY;
    listView.hidden = true;
    detailView.hidden = false;
    detailView.dataset.slug = a.slug;
    renderDetail(a);
    document.title = `${a.name} · Author Debuts`;
    window.scrollTo(0, 0);
    const heading = $('h1', detailView);
    if (heading) heading.focus({ preventScroll: true });
  } else {
    const fromDetail = !detailView.hidden;
    detailView.hidden = true;
    detailView.innerHTML = '';
    delete detailView.dataset.slug;
    listView.hidden = false;
    document.title = 'Author Debuts';
    renderList();
    if (fromDetail) {
      window.scrollTo(0, listScrollY);
      const slug = sessionStorageGet('lastOpened');
      const btn = slug && $(`[data-open="${CSS.escape(slug)}"]`);
      if (btn) btn.focus({ preventScroll: true });
    }
  }
}

function sessionStorageGet(k) { try { return sessionStorage.getItem(k); } catch { return null; } }
function sessionStorageSet(k, v) { try { sessionStorage.setItem(k, v); } catch { /* ignore */ } }

let navigatedInApp = false;
function openAuthor(slug) {
  sessionStorageSet('lastOpened', slug);
  navigatedInApp = true;
  location.hash = `#/author/${encodeURIComponent(slug)}`;
}
function goBack() {
  if (navigatedInApp) history.back();
  else location.hash = '#/';
}

// ---------- CSV export ----------

// One table, shared by the CSV download and the Google Sheet sync, so both always match.
function exportTable() {
  const header = ['Author', 'Debut title', 'Year', 'Type', 'Published as', 'Started a series', 'Series',
    'Pen names', 'Awards', 'Notes', 'Confidence', 'Read'];
  // The sheet reads A–Z down the Author column as written (first name first), like her original list.
  const rows = [...authors].sort((x, y) => x.name.localeCompare(y.name, undefined, { sensitivity: 'base' })).map((a) => {
    const d = a.debut || {};
    const pens = (a.pseudonyms || []).map((p) => {
      const f = p.first || {};
      return `${p.name}: ${f.title || ''}${f.year ? ` (${f.year})` : ''}${p.series && p.series.started && p.series.name ? `, starts ${p.series.name}` : ''}`;
    }).join('; ');
    return [a.name, d.title || '', d.year || '', d.type || '', d.publishedAs || '', a.series && a.series.started ? 'Yes' : 'No',
      a.series && a.series.started ? a.series.name : '', pens, (a.awards || []).join('; '), a.notes || '',
      a.confidence || '', isRead(a) ? 'Yes' : 'No'];
  });
  return [header, ...rows];
}

function exportCSV() {
  const cell = (v) => {
    const s = String(v ?? '');
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const csv = '﻿' + exportTable().map((r) => r.map(cell).join(',')).join('\r\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = Object.assign(document.createElement('a'), { href: url, download: 'author-debuts.csv' });
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ---------- Google Sheet sync ----------
// The sheet side is tools/google-sheet-sync.gs, deployed from the sheet as a web app.
// Its URL is pasted once and kept on this device only (never in the code, since the site is public).

const SHEET_KEY = 'authorDebuts.sheetUrl.v1';
const SHEET_URL_RE = /^https:\/\/script\.google(usercontent)?\.com\/.+/;

function setSyncStatus(text, isError = false, withChange = false) {
  const el = $('#sync-status');
  el.innerHTML = esc(text) + (withChange ? ' <button type="button" id="sheet-change" class="link-btn">Change sheet</button>' : '');
  el.classList.toggle('is-error', isError);
}

function openSheetSetup() {
  const dlg = $('#sheet-dialog');
  $('#sheet-url').value = store.get(SHEET_KEY, '') || '';
  $('#sheet-url-error').hidden = true;
  dlg.showModal();
  $('#sheet-url').focus();
}

async function syncSheet() {
  const url = store.get(SHEET_KEY, '');
  if (!url) { openSheetSetup(); return; }
  const btn = $('#sync');
  btn.disabled = true;
  setSyncStatus('Updating your Google Sheet…');
  try {
    // text/plain keeps this a "simple" request, which Apps Script accepts without a CORS preflight.
    const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ rows: exportTable() }) });
    const out = await res.json().catch(() => null);
    if (!res.ok || !out || !out.ok) throw new Error((out && out.error) || `HTTP ${res.status}`);
    const when = new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    setSyncStatus(`Sheet updated at ${when}.`, false, true);
  } catch (err) {
    // A rejected fetch (TypeError) means the browser never got a readable answer: usually the
    // deployment isn't set to "Anyone", so Google answered with a sign-in page instead.
    const why = err instanceof TypeError
      ? 'Google didn’t let the app in. Make sure the deployment’s “Who has access” is set to Anyone.'
      : `Google said: ${err.message}`;
    console.error('Sheet sync failed:', err);
    setSyncStatus(`Couldn’t update the Google Sheet. ${why}`, true, true);
  } finally {
    btn.disabled = false;
  }
}

// ---------- Events ----------

function toggleRead(slug) {
  const a = authors.find((x) => x.slug === slug);
  if (!a) return;
  setRead(a, !isRead(a));
  if (!detailView.hidden) {
    renderProgress();
    const read = isRead(a);
    const btn = $('[data-read]', detailView);
    btn.setAttribute('aria-pressed', String(read));
    btn.setAttribute('aria-label', toggleLabel(a, read));
    $('.read-label', btn).textContent = read ? 'Read' : 'I’ve read it';
    $('.detail', detailView).classList.toggle('is-read', read);
    return;
  }
  // In the list: update the card in place so the tap target doesn't jump,
  // unless the current filter means the card should now leave the list.
  if (ui.filter !== 'all') { renderList(); return; }
  const card = $(`.card[data-slug="${CSS.escape(slug)}"]`);
  if (!card) { renderList(); return; }
  const tmp = document.createElement('div');
  tmp.innerHTML = cardHTML(a);
  card.replaceWith(tmp.firstElementChild);
  const fresh = $(`.card[data-slug="${CSS.escape(slug)}"] [data-read]`);
  if (fresh) fresh.focus({ preventScroll: true });
  renderProgress();
  const { total, done } = { total: authors.length, done: authors.filter(isRead).length };
  if (total && done === total) renderList();
  else $('#banner').innerHTML = '';
}

document.addEventListener('click', (e) => {
  const t = e.target.closest('button');
  if (!t) return;
  if (t.dataset.read) toggleRead(t.dataset.read);
  else if (t.dataset.open) openAuthor(t.dataset.open);
  else if (t.dataset.filter) { ui.filter = t.dataset.filter; saveUI(); renderList(); }
  else if (t.dataset.action === 'back') goBack();
  else if (t.dataset.action === 'clear-search' || t.id === 'search-clear') clearSearch();
  else if (t.id === 'export') exportCSV();
  else if (t.id === 'sync') syncSheet();
  else if (t.id === 'sheet-change') openSheetSetup();
  else if (t.id === 'sheet-cancel') $('#sheet-dialog').close();
});

const searchInput = $('#search');
searchInput.addEventListener('input', () => { ui.query = searchInput.value; renderList(); });
searchInput.addEventListener('keydown', (e) => { if (e.key === 'Escape') clearSearch(); });
$('#sort').addEventListener('change', (e) => { ui.sort = e.target.value; saveUI(); renderList(); });

function clearSearch() {
  ui.query = '';
  searchInput.value = '';
  renderList();
  searchInput.focus();
}
function saveUI() { store.set(UI_KEY, { filter: ui.filter, sort: ui.sort }); }

$('#sheet-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const url = $('#sheet-url').value.trim();
  if (!SHEET_URL_RE.test(url)) { $('#sheet-url-error').hidden = false; return; }
  store.set(SHEET_KEY, url);
  $('#sheet-dialog').close();
  syncSheet();
});

window.addEventListener('hashchange', route);

// ---------- Boot ----------

fetch('authors.json', { cache: 'no-cache' })
  .then((r) => { if (!r.ok) throw new Error(r.status); return r.json(); })
  .then((data) => {
    const seen = new Map();
    authors = (Array.isArray(data) ? data : []).filter((a) => a && a.name).map((a) => {
      let slug = slugify(a.name) || 'author';
      const n = (seen.get(slug) || 0) + 1;
      seen.set(slug, n);
      if (n > 1) slug += `-${n}`;
      return Object.assign({}, a, { slug, sortKey: surnameKey(a.name) });
    });
    route();
  })
  .catch(() => {
    $('#cards').innerHTML = '';
    $('#empty').innerHTML = '<div class="empty"><h2>Couldn’t load the list.</h2><p>Check your connection and try again.</p><button type="button" class="btn" onclick="location.reload()">Try again</button></div>';
  });
