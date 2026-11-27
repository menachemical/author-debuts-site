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

const READ_KEY = 'authorDebuts.read.v1';     // { "<author name>": { read, readAt? } } (older: true|false)
const IMG_KEY = 'authorDebuts.images.v2';    // { "<slug>": { cover, photo } }
const UI_KEY = 'authorDebuts.ui.v1';         // { filter, sort }

// ---------- State ----------

let authors = [];
let readMap = migrateReads(store.get(READ_KEY, {}));

// Older versions stored plain true/false; those ticks have no date.
function migrateReads(map) {
  const out = {};
  Object.entries(map || {}).forEach(([k, v]) => { out[k] = typeof v === 'object' && v ? v : { read: !!v }; });
  return out;
}
const ui = Object.assign({ filter: 'all', sort: 'author', view: 'covers', query: '' }, store.get(UI_KEY, {}), { query: '' });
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

const isRead = (a) => (a.name in readMap ? !!readMap[a.name].read : !!a.read);
const readAtOf = (a) => (readMap[a.name] && readMap[a.name].read && readMap[a.name].readAt) || null;

function setRead(a, value) { // local copy; saveReadToSheet() sends it on
  readMap[a.name] = value ? { read: true, readAt: new Date().toISOString() } : { read: false };
  store.set(READ_KEY, readMap);
}

// Keep a tick's date when the sheet (which only stores yes/no) agrees it's read.
function readEntryFromSheet(name, read) {
  const old = readMap[name];
  return read ? { read: true, readAt: old && old.read ? old.readAt : undefined } : { read: false };
}

const shown = (a) => a.displayName || a.name; // e.g. the pen name on her list instead of the legal name

const isNovel = (type) => !type || /^novel\b/i.test(type.trim());

// ---------- Icons (sizes set inline so an icon can never render huge if CSS is missing) ----------

const svg = (size, body, extra = '') => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" aria-hidden="true"${extra}>${body}</svg>`;
const icon = {
  check: (n = 18) => svg(n, '<path d="M5 12.5l4.5 4.5L19 7.5"/>'),
  chevron: svg(22, '<path d="m9 6 6 6-6 6"/>', ' class="chev"'),
  back: svg(24, '<path d="m15 6-6 6 6 6"/>'),
  ribbon: svg(18, '<circle cx="12" cy="9" r="6"/><path d="M8.5 14 7 22l5-3 5 3-1.5-8"/>'),
  info: svg(17, '<circle cx="12" cy="12" r="9"/><path d="M12 11v5"/><path d="M12 8h.01"/>'),
  bulb: svg(20, '<path d="M9 18h6"/><path d="M10 21h4"/><path d="M12 3a6 6 0 0 0-3.5 10.9c.6.4 1 1.1 1 1.8V16h5v-.3c0-.7.4-1.4 1-1.8A6 6 0 0 0 12 3z"/>'),
  trash: svg(18, '<path d="M4 7h16"/><path d="M10 11v6M14 11v6"/><path d="M6 7l1 13h10l1-13"/><path d="M9 7V4h6v3"/>'),
  star: svg(26, '<path d="M12 3l2.6 5.6 6 .8-4.4 4.2 1.1 6L12 16.7 6.7 19.6l1.1-6L3.4 9.4l6-.8z"/>'),
  search: svg(36, '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>', ' style="stroke-width:1.6"'),
  image: svg(22, '<rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="9" cy="10" r="1.6"/><path d="m21 16-5-5-8 8"/>', ' style="stroke-width:1.8"'),
};

// ---------- Rendering pieces shared by card + detail ----------

// "Book 1 of the Dublin Murder Squad series" (series names sometimes already end in "series").
const seriesPhrase = (name) => `Book 1 of the ${String(name).replace(/\s+series$/i, '')} series`;
const seriesTail = (s) => (s && s.started && s.name ? `, book 1 of the ${esc(String(s.name).replace(/\s+series$/i, ''))} series` : '');

function seriesHTML(a) {
  if (!(a.debut && a.debut.title)) return '';
  return a.series && a.series.started && a.series.name
    ? `<p class="line">${esc(seriesPhrase(a.series.name))}</p>`
    : '<p class="standalone">Standalone</p>';
}

const PLACEHOLDER_TITLE = /^\s*(none|n\/?a|unknown|no (books?|titles?)|not (known|found)|-+|—)\b/i;
const hasRealTitle = (f) => !!(f && f.title && !PLACEHOLDER_TITLE.test(f.title));

function pensHTML(a) {
  const list = (a.pseudonyms || []).filter((p) => p && p.name);
  if (!list.length) return '';
  return `<div class="pens">${list.map((p) => {
    const f = p.first || {};
    const tail = [f.year ? `(${esc(f.year)})` : '', seriesTail(p.series)].join('');
    if (!hasRealTitle(f)) {
      const bits = [f.type, f.year].filter(Boolean).map(esc).join(', ');
      return `<p class="pen muted">as ${esc(p.name)}${bits ? ` · ${bits}` : ''}</p>`;
    }
    return `<p class="pen"><strong>as ${esc(p.name)}:</strong> <em>${esc(f.title)}</em> ${tail}</p>`;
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

const UNVERIFIED = 'Not yet verified. Worth a double-check.';
const isUnverified = (a) => a.confidence && a.confidence !== 'high';
// Cards get a compact marker (it appears on many cards); the detail screen gets the full sentence.
const unverifiedHTML = (a) => (isUnverified(a)
  ? `<p class="unverified">${UNVERIFIED}</p>` : '');
const unverifiedChipHTML = (a) => (isUnverified(a)
  ? `<p class="unverified-chip" title="${UNVERIFIED}"><span class="visually-hidden">${UNVERIFIED}</span><span aria-hidden="true" class="chip-inner">${icon.info}Unverified</span></p>` : '');

const toggleLabel = (a, read) => (read ? `${shown(a)}: read. Tap to untick.` : `Mark ${shown(a)} as read`);

function toggleHTML(a, big = false) {
  const read = isRead(a);
  return `<button type="button" class="read-toggle${big ? ' big' : ''}" data-read="${esc(a.slug)}" aria-pressed="${read}" aria-label="${esc(toggleLabel(a, read))}">
    <span class="box">${icon.check(big ? 19 : 18)}</span><span class="read-label">${read ? 'Read' : 'I’ve read it'}</span>
  </button>`;
}

// ---------- List screen ----------

// Search matches from the START of a word (split on spaces and hyphens), case- and accent-insensitive:
// "nga" finds Ngaio, not Plantinga. Multi-word queries match consecutive words ("tana fr").
const searchForm = (s) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
  .replace(/[.'’]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
function matches(a, q) {
  if (!q) return true;
  const fields = [a.name, a.displayName, a.debut && a.debut.title, a.debut && a.debut.publishedAs,
    ...(a.pseudonyms || []).flatMap((p) => [p.name, p.first && p.first.title])];
  return fields.some((f) => { const w = ` ${searchForm(f)}`; return w.includes(` ${q}`); });
}

function visibleAuthors() {
  const q = searchForm(ui.query);
  const list = authors.filter((a) => matches(a, q)).filter((a) =>
    ui.filter === 'all' ? true : ui.filter === 'read' ? isRead(a) : !isRead(a));
  const byName = (x, y) => x.sortKey.localeCompare(y.sortKey);
  const pinned = (a) => (a.status === 'researching' || a.status === 'failed' ? 0 : 1); // lookups in progress stay on top
  list.sort((x, y) => pinned(x) - pinned(y) || (ui.sort === 'year'
    ? ((x.debut && x.debut.year) || 9999) - ((y.debut && y.debut.year) || 9999) || byName(x, y)
    : byName(x, y)));
  return list;
}

function statusHTML(a) {
  if (a.status === 'researching') return `<p class="researching"><span class="spinner" aria-hidden="true"></span>Looking this up…</p>`;
  if (a.status === 'failed') return `<p class="unverified">${icon.info}<span>Couldn’t find details yet.</span></p>
    <button type="button" class="outline-btn small" data-retry="${esc(a.name)}">Try again</button>`;
  return '';
}

// Cover for the list: the Open Library image if we have a cover id, over a cloth-bound fallback
// that also shows while the image loads or if it fails. The browser never searches for covers.
function coverThumbHTML(a) {
  const title = (a.debut && a.debut.title) || shown(a);
  const img = a.coverId
    ? `<img class="thumb-img" src="https://covers.openlibrary.org/b/id/${encodeURIComponent(a.coverId)}-M.jpg?default=false" alt="" loading="lazy" referrerpolicy="no-referrer">`
    : '';
  return `<span class="thumb" style="--cloth:${clothColor(title)}" aria-hidden="true">
    <span class="thumb-cloth"><span class="t-spine"></span><span class="t-rule"></span><span class="t-rule"></span>
      <span class="t-title">${esc(title)}</span><span class="t-line"></span><span class="t-author">${esc(shown(a))}</span></span>
    ${img}
  </span>`;
}

// The earlier text card: series, pen names, awards and the read toggle on the card.
function textCardHTML(a) {
  const read = isRead(a);
  if (a.status === 'researching' || a.status === 'failed') {
    return `<li class="card" data-slug="${esc(a.slug)}">
      <h3 class="card-heading"><span class="author">${esc(shown(a))}</span></h3>
      ${statusHTML(a)}
    </li>`;
  }
  return `<li class="card${read ? ' is-read' : ''}" data-slug="${esc(a.slug)}">
    <h3 class="card-heading">
      <button type="button" class="card-open" data-open="${esc(a.slug)}">
        <span class="stack">
          <span class="author">${esc(shown(a))}</span>
          <span>
            <span class="title">${esc((a.debut && a.debut.title) || 'Debut not found yet')}</span>
            ${metaHTML(a)}
          </span>
        </span>
        ${icon.chevron}
      </button>
    </h3>
    ${seriesHTML(a)}
    ${pensHTML(a)}
    ${awardsHTML(a)}
    ${unverifiedChipHTML(a)}
    <div class="card-foot">
      <div class="divider"></div>
      ${toggleHTML(a)}
    </div>
  </li>`;
}

function cardHTML(a) {
  if (ui.view === 'cards') return textCardHTML(a);
  const read = isRead(a);
  const d = a.debut || {};
  if (a.status === 'researching' || a.status === 'failed') {
    return `<li class="item is-pending" data-slug="${esc(a.slug)}">
      <div class="item-open">${coverThumbHTML(a)}
        <span class="item-text"><span class="author">${esc(shown(a))}</span>${statusHTML(a)}</span>
      </div>
    </li>`;
  }
  const meta = [d.year ? esc(d.year) : '', isNovel(d.type) ? '' : esc(d.type)].filter(Boolean).join(' · ');
  return `<li class="item${read ? ' is-read' : ''}" data-slug="${esc(a.slug)}">
    <button type="button" class="item-open" data-open="${esc(a.slug)}" aria-label="${esc(shown(a))}: ${esc(d.title || 'debut not found yet')}${d.year ? `, ${esc(d.year)}` : ''}. Open details">
      ${coverThumbHTML(a)}
      <span class="item-text">
        <span class="author">${esc(shown(a))}</span>
        <span class="title">${esc(d.title || 'Debut not found yet')}</span>
        <span class="item-meta">${meta}<span class="read-word">${meta ? ' · ' : ''}Read</span></span>
      </span>
    </button>
    <button type="button" class="item-check" data-read="${esc(a.slug)}" aria-pressed="${read}" aria-label="${esc(toggleLabel(a, read))}">
      <span class="box">${icon.check(18)}</span>
    </button>
  </li>`;
}

// A–Z sort with an empty search box: one section per surname initial, each with its own grid, so a
// heading always has a full row. Searching, or sorting by year, shows one plain grid without headings.
// Built from the visible list, so no heading is ever empty. Lookups in progress sit on top, ungrouped.
const letterOf = (a) => { const c = (a.sortKey || '').charAt(0).toUpperCase(); return /[A-Z]/.test(c) ? c : '#'; };
const grid = (items) => `<ul class="card-grid">${items.map(cardHTML).join('')}</ul>`;
function listHTML(list) {
  if (!list.length) return '';
  if (ui.sort !== 'author' || ui.query.trim()) return grid(list);
  const pending = list.filter((a) => a.status === 'researching' || a.status === 'failed');
  const groups = [];
  list.filter((a) => !pending.includes(a)).forEach((a) => {
    const l = letterOf(a);
    if (!groups.length || groups[groups.length - 1].letter !== l) groups.push({ letter: l, items: [] });
    groups[groups.length - 1].items.push(a);
  });
  return (pending.length ? grid(pending) : '') + groups.map((g) =>
    `<section class="letter-group" aria-labelledby="letter-${g.letter}"><h2 class="letter" id="letter-${g.letter}">${g.letter}</h2>${grid(g.items)}</section>`).join('');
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
  $('#cards').className = `list view-${ui.view}`;
  $('#cards').innerHTML = listHTML(list);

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

// Read stamp: "READ · NOV 27, 2026" (ticks from before dates were kept show just "READ").
function stampHTML(a, animate = false) {
  if (!isRead(a)) return '';
  const at = readAtOf(a);
  const date = at ? new Date(at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }).toUpperCase() : '';
  return `<span class="stamp${animate ? ' thunk' : ''}" role="img" aria-label="Read${date ? ` on ${date}` : ''}">READ${date ? ` · ${date}` : ''}</span>`;
}

function factsHTML(a) {
  const d = a.debut || {};
  const rows = [];
  if (d.title) {
    const bits = [`<span class="fact-title">${esc(d.title)}</span>`];
    if (d.year) bits.push(`<span>${esc(d.year)}</span>`);
    let v = bits.join('<span class="dot" aria-hidden="true"> · </span>');
    if (!isNovel(d.type)) v += ` <span class="pill">${esc(d.type)}</span>`;
    if (d.publishedAs) v += `<span class="fact-sub">published as ${esc(d.publishedAs)}</span>`;
    rows.push(['Debut', v]);
    rows.push(['Series', a.series && a.series.started && a.series.name ? esc(seriesPhrase(a.series.name)) : '<span class="muted">Standalone</span>']);
  }
  const pens = (a.pseudonyms || []).filter((p) => p && p.name);
  if (pens.length) {
    rows.push(['Also wrote as', pens.map((p) => {
      const f = p.first || {};
      if (!hasRealTitle(f)) {
        const bits = [f.type, f.year].filter(Boolean).map(esc).join(', ');
        return `<span class="fact-line muted">as ${esc(p.name)}${bits ? ` · ${bits}` : ''}</span>`;
      }
      const series = seriesTail(p.series);
      return `<span class="fact-line"><strong>${esc(p.name)}</strong> · <em>${esc(f.title)}</em>${f.year ? ` (${esc(f.year)})` : ''}${series}</span>`;
    }).join('')]);
  }
  const awards = (a.awards || []).filter(Boolean);
  if (awards.length) rows.push(['Awards', `<span class="gold">${awards.map((w) => `<span class="fact-line">${esc(w)}</span>`).join('')}</span>`]);
  if (!rows.length) return '';
  return `<dl class="facts">${rows.map(([k, v]) => `<div class="fact"><dt>${k}</dt><dd>${v}</dd></div>`).join('')}</dl>`;
}

function renderDetail(a) {
  const d = a.debut || {};
  const sh = a.sheet || {};
  const notes = [
    a.notes ? `<p class="notes">${esc(a.notes)}</p>` : '',
    sh.correct === false && sh.title
      ? `<p class="notes">Your spreadsheet had <em>${esc(sh.title)}</em>${sh.year ? ` (${esc(sh.year)})` : ''}.${sh.discrepancy ? ` ${esc(sh.discrepancy)}` : ''}</p>` : '',
  ].join('');
  const alias = a.displayName && a.displayName !== a.name ? `<p class="real-name">${esc(a.name)}</p>` : '';
  detailView.innerHTML = `
    <div class="detail${isRead(a) ? ' is-read' : ''}">
      <button type="button" class="back" data-action="back">${icon.back}All authors</button>
      <div class="detail-grid">
        <div class="visuals">
          <div class="cover-wrap">
            <div class="cover loading" id="cover" aria-hidden="true"></div>
            <div class="photo" id="photo" aria-hidden="true" hidden></div>
          </div>
          ${toggleHTML(a, true)}
        </div>
        <div class="info">
          <div class="heading-row">
            <h1 tabindex="-1">${esc(shown(a))}</h1>
            <span id="stamp-slot">${stampHTML(a)}</span>
          </div>
          ${alias}
          ${d.title ? '' : '<p class="title muted">Debut not found yet</p>'}
          ${factsHTML(a)}
          ${isUnverified(a) ? `<p class="unverified">${UNVERIFIED}</p>` : ''}
          ${notes}
          ${a.funFact ? `<aside class="fun-fact">${icon.bulb}<div><p class="fun-label">Did you know?</p><p>${esc(a.funFact)}</p></div></aside>` : ''}
          <button type="button" class="remove-link" data-remove="${esc(a.slug)}">${icon.trash}Remove from list</button>
        </div>
      </div>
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

async function wikiPhoto(title, requireWriter) {
  if (!title) return null;
  const r = await getJSON(`https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(title.replace(/ /g, '_'))}`);
  if (!r || r.type === 'disambiguation' || !r.thumbnail) return null;
  if (requireWriter && !/(author|writer|novelist|journalist|poet|memoirist)/i.test(`${r.description || ''} ${r.extract || ''}`)) return null;
  return r.thumbnail.source;
}

// Covers and author photos come only from ids saved in the data (tools/fetch_covers.py);
// the browser never searches Open Library or Google Books.
async function findCover(a) {
  const img = a.images || {};
  return firstLoadable([
    a.coverId && `${OL}/b/id/${a.coverId}-L.jpg?default=false`,
    img.isbn && `${OL}/b/isbn/${encodeURIComponent(img.isbn)}-L.jpg?default=false`,
  ]);
}

async function findPhoto(a) {
  const img = a.images || {};
  let url = await wikiPhoto(img.wikipediaTitle, false);
  if (url) return url;
  url = await firstLoadable([img.olAuthorKey && `${OL}/a/olid/${img.olAuthorKey}-M.jpg?default=false`]);
  if (url) return url;
  // Last resort: Wikipedia by name, only if the article is clearly about a writer.
  return img.wikipediaTitle ? null : wikiPhoto(a.name.split(/\s+(?:&|and)\s+/i)[0], true);
}

// No cover image: a cloth-bound library edition, colour picked from the title so it's stable.
const CLOTH = ['#6E2B2B', '#24344D', '#2F4A3A', '#8A6A22', '#3E4650', '#4A3046'];
function clothColor(title) {
  let h = 0;
  for (const ch of String(title || '')) h = (h * 31 + ch.codePointAt(0)) >>> 0;
  return CLOTH[h % CLOTH.length];
}
function clothCoverHTML(a) {
  return `<span class="cloth-spine"></span>
    <span class="cloth-body">
      <span class="cloth-title">${esc((a.debut && a.debut.title) || shown(a))}</span>
      <span class="cloth-rule"></span>
      <span class="cloth-author">${esc(shown(a))}</span>
    </span>`;
}

function paintCover(a, url) {
  const el = $('#cover');
  if (!el) return;
  if (url) {
    el.className = 'cover';
    el.style.removeProperty('--cloth');
    el.innerHTML = `<img src="${esc(url)}" alt="" referrerpolicy="no-referrer">`;
  } else {
    el.className = 'cover cloth';
    el.style.setProperty('--cloth', clothColor(a.debut && a.debut.title));
    el.innerHTML = clothCoverHTML(a);
  }
}

function paintPhoto(a, url) {
  const el = $('#photo');
  if (!el) return;
  if (url) {
    el.hidden = false;
    el.innerHTML = `<img src="${esc(url)}" alt="" referrerpolicy="no-referrer">`;
  } else {
    el.hidden = true; // no initials circle: just the cover
    el.innerHTML = '';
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
    document.title = `${shown(a)} · Mom’s Author Debut Tracker`;
    window.scrollTo(0, 0);
    const heading = $('h1', detailView);
    if (heading) heading.focus({ preventScroll: true });
  } else {
    const fromDetail = !detailView.hidden;
    detailView.hidden = true;
    detailView.innerHTML = '';
    delete detailView.dataset.slug;
    listView.hidden = false;
    document.title = 'Mom’s Author Debut Tracker';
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
  const hash = `#/author/${encodeURIComponent(slug)}`;
  // Previous/next replaces the history entry, so "All authors" (and the phone's back gesture) still returns to the list.
  if (!detailView.hidden) { location.replace(hash); return; }
  navigatedInApp = true;
  location.hash = hash;
}
function goBack() {
  if (navigatedInApp) history.back();
  else location.hash = '#/';
}

// ---------- CSV export ----------

// One table, shared by the CSV download and the Google Sheet sync, so both always match.
function exportTable() {
  const header = ['Author', 'Debut title', 'Year', 'Type', 'Published as', 'Started a series', 'Series',
    'Pen names', 'Awards', 'Notes', 'Fun fact', 'Confidence', 'Read'];
  // The sheet reads A–Z down the Author column as written (first name first), like her original list.
  const rows = [...authors].sort((x, y) => x.name.localeCompare(y.name, undefined, { sensitivity: 'base' })).map((a) => {
    const d = a.debut || {};
    const pens = (a.pseudonyms || []).map((p) => {
      const f = p.first || {};
      return `${p.name}: ${f.title || ''}${f.year ? ` (${f.year})` : ''}${p.series && p.series.started && p.series.name ? `, book 1 of the ${String(p.series.name).replace(/\s+series$/i, '')} series` : ''}`;
    }).join('; ');
    return [a.name, d.title || '', d.year || '', d.type || '', d.publishedAs || '', a.series && a.series.started ? 'Yes' : 'No',
      a.series && a.series.started ? seriesPhrase(a.series.name) : '', pens, (a.awards || []).join('; '), a.notes || '',
      a.funFact || '', a.confidence || '', isRead(a) ? 'Yes' : 'No'];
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

// ---------- Google Sheet backend ----------
// The sheet is the database (tools/apps-script/google-sheet-sync.gs). Its link and passcode are entered once and
// kept on this device only, never in the code, because the site itself is public.
// Without a connection the app still works from authors.json with ticks saved on the device.

const BACKEND_KEY = 'authorDebuts.backend.v1';     // { url, passcode }
const RECORDS_KEY = 'authorDebuts.records.v1';     // last list received from the sheet (offline copy)
const PENDING_KEY = 'authorDebuts.pendingReads.v1'; // { "<name>": true|false } ticks not yet saved to the sheet
const SHEET_URL_RE = /^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/;
// The family sheet's backend. Not a secret: every request also needs the passcode.
const DEFAULT_BACKEND_URL = 'https://script.google.com/macros/s/AKfycbw7NgwzboYl7AHYHfdldYyfsQmy0Uc2uHI32-hv1VTHESLrZsSkCiYDnsTYETKQBkzSdQ/exec';

let backend = store.get(BACKEND_KEY, null);
let pendingReads = store.get(PENDING_KEY, {});
const connected = () => !!(backend && backend.url && backend.passcode);

class BackendError extends Error {
  constructor(message, code) { super(message); this.code = code; }
}

async function api(action, data = {}) {
  let res;
  try {
    // text/plain keeps this a "simple" request, which Apps Script accepts without a CORS preflight.
    res = await fetch(backend.url, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(Object.assign({ action, passcode: backend.passcode }, data)),
    });
  } catch (err) {
    throw new BackendError(navigator.onLine === false
      ? 'You’re offline.'
      : 'Google didn’t let the app in. Check the deployment’s “Who has access” is set to Anyone.', 'network');
  }
  const out = await res.json().catch(() => null);
  if (!out) throw new BackendError(`Unexpected answer from Google (HTTP ${res.status}).`, 'http');
  if (!out.ok) throw new BackendError(out.error || 'Something went wrong.', out.code);
  return out;
}

function setStatus(text, kind = 'ok', withSettings = false) {
  const el = $('#sync-status');
  el.innerHTML = esc(text) + (withSettings ? ' <button type="button" data-action="settings" class="link-btn">Sheet settings</button>' : '');
  el.className = `sync-status${kind === 'error' ? ' is-error' : ''}`;
}

function setAuthors(list) {
  const seen = new Map();
  authors = (Array.isArray(list) ? list : []).filter((a) => a && a.name).map((a) => {
    let slug = slugify(a.name) || 'author';
    const n = (seen.get(slug) || 0) + 1;
    seen.set(slug, n);
    if (n > 1) slug += `-${n}`;
    return Object.assign({}, a, { slug, sortKey: surnameKey(a.displayName || a.name) });
  });
}

function rerender() {
  if (!detailView.hidden) {
    const slug = detailView.dataset.slug;
    if (authors.some((x) => x.slug === slug)) { renderProgress(); return; }
  }
  route();
}

// Pull the list from the sheet. First connection: copy this device's list and ticks into the empty sheet.
async function refreshFromSheet({ quiet = false } = {}) {
  if (!connected()) return;
  if (!quiet) setStatus('Checking your Google Sheet…');
  try {
    await flushPendingReads();
    let { records } = await api('list');
    if (!records.length) {
      setStatus('Copying your list into the Google Sheet (first time only)…');
      const seedList = authors.map((a) => {
        const r = Object.assign({}, a, { read: isRead(a) });
        delete r.slug; delete r.sortKey;
        return r;
      });
      await api('seed', { records: seedList });
      ({ records } = await api('list'));
    }
    // The sheet is the source of truth for ticks; local ticks not yet saved still win.
    const next = {};
    records.forEach((r) => { next[r.name] = readEntryFromSheet(r.name, !!r.read); });
    Object.entries(pendingReads).forEach(([n, v]) => { next[n] = readEntryFromSheet(n, v); if (v && readMap[n]) next[n] = readMap[n]; });
    readMap = next;
    store.set(READ_KEY, readMap);
    store.set(RECORDS_KEY, records);
    setAuthors(records);
    rerender();
    setStatus(quiet ? '' : `Up to date with your Google Sheet (${records.length} authors).`);
    resumeResearching();
  } catch (err) {
    setStatus(`Couldn’t reach your Google Sheet. ${err.message}`, 'error', err.code === 'passcode' || err.code === 'http');
  }
}

async function flushPendingReads() {
  if (!connected()) return;
  for (const [name, read] of Object.entries(pendingReads)) {
    await api('setRead', { name, read });
    delete pendingReads[name];
    store.set(PENDING_KEY, pendingReads);
  }
}

function saveReadToSheet(name, read) {
  if (!connected()) return;
  pendingReads[name] = read;
  store.set(PENDING_KEY, pendingReads);
  flushPendingReads().catch((err) => setStatus(`Tick saved on this phone; will reach the sheet later. (${err.message})`, 'error'));
}

window.addEventListener('online', () => refreshFromSheet({ quiet: true }));

// ----- Settings dialog (link + passcode)

function openSettings(afterSave) {
  const dlg = $('#sheet-dialog');
  $('#sheet-url').value = (backend && backend.url) || DEFAULT_BACKEND_URL;
  $('#sheet-advanced').open = !!(backend && backend.url && backend.url !== DEFAULT_BACKEND_URL);
  $('#sheet-pass').value = (backend && backend.passcode) || '';
  $('#sheet-error').hidden = true;
  $('#sheet-disconnect').hidden = !connected();
  dlg.dataset.after = afterSave || '';
  dlg.showModal();
  $('#sheet-pass').focus();
}

$('#sheet-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const url = $('#sheet-url').value.trim();
  const passcode = $('#sheet-pass').value;
  const err = $('#sheet-error');
  if (!SHEET_URL_RE.test(url)) { err.textContent = 'That doesn’t look right. The link starts with https://script.google.com/macros/s/ and ends with /exec.'; err.hidden = false; return; }
  if (!passcode) { err.textContent = 'Enter the passcode set in the sheet’s Script Properties.'; err.hidden = false; return; }
  const prev = backend;
  backend = { url, passcode };
  const submit = $('#sheet-save');
  submit.disabled = true;
  try {
    await api('list');
  } catch (ex) {
    backend = prev;
    err.textContent = ex.message;
    err.hidden = false;
    return;
  } finally {
    submit.disabled = false;
  }
  store.set(BACKEND_KEY, backend);
  const dlg = $('#sheet-dialog');
  const after = dlg.dataset.after;
  dlg.close();
  await refreshFromSheet();
  if (after === 'add') openAdd();
});

function disconnect() {
  backend = null;
  try { localStorage.removeItem(BACKEND_KEY); localStorage.removeItem(RECORDS_KEY); } catch { /* ignore */ }
  $('#sheet-dialog').close();
  setStatus('Disconnected from the Google Sheet. Ticks are saved on this phone only.');
}

// ----- Adding an author

function openAdd() {
  if (!connected()) { openSettings('add'); return; }
  $('#add-name').value = '';
  $('#add-hint').value = '';
  $('#add-error').hidden = true;
  $('#add-dialog').showModal();
  $('#add-name').focus();
}

$('#add-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const name = $('#add-name').value.trim().replace(/\s+/g, ' ');
  const hint = $('#add-hint').value.trim();
  const err = $('#add-error');
  if (name.length < 2) { err.textContent = 'Type the author’s name.'; err.hidden = false; return; }
  const dupe = authors.find((a) => fold(a.name) === fold(name));
  if (dupe) { err.textContent = `${dupe.name} is already on the list.`; err.hidden = false; return; }
  $('#add-dialog').close();
  research(name, 'add', { hint });
});

const researching = new Set();

// Add (or retry) an author. A placeholder card shows right away; research takes up to a minute or two.
async function research(name, action, extra = {}) {
  if (researching.has(fold(name))) return;
  researching.add(fold(name));
  if (!authors.some((a) => fold(a.name) === fold(name))) {
    setAuthors([...authors, { name, status: 'researching', debut: {}, series: {}, pseudonyms: [], awards: [] }]);
  } else {
    authors.forEach((a) => { if (fold(a.name) === fold(name)) a.status = 'researching'; });
  }
  ui.query = ''; searchInput.value = '';
  rerender();
  if (listView.hidden === false) window.scrollTo({ top: 0, behavior: 'smooth' });
  setStatus(`Looking up ${name}… this can take a minute or two.`);
  try {
    const out = await api(action, Object.assign({ name }, extra));
    const rec = out.record;
    setAuthors(authors.filter((a) => fold(a.name) !== fold(name)).concat(rec));
    store.set(RECORDS_KEY, authors.map(({ slug, sortKey, ...r }) => r));
    rerender();
    const added = authors.find((a) => fold(a.name) === fold(rec.name));
    if (added && listView.hidden === false) openAuthor(added.slug); // show what was found
    setStatus(`Added ${rec.name}: ${rec.debut && rec.debut.title ? `${rec.debut.title}${rec.debut.year ? ` (${rec.debut.year})` : ''}` : 'debut not found yet'}.`);
  } catch (err) {
    if (err.code === 'duplicate' || err.code === 'limit' || err.code === 'passcode') {
      setAuthors(authors.filter((a) => !(fold(a.name) === fold(name) && a.status === 'researching' && action === 'add')));
    } else {
      authors.forEach((a) => { if (fold(a.name) === fold(name)) a.status = 'failed'; });
    }
    rerender();
    setStatus(`Couldn’t look up ${name}. ${err.message}`, 'error', err.code === 'passcode');
  } finally {
    researching.delete(fold(name));
  }
}

// Authors still "researching" in the sheet (e.g. the phone went to sleep): the sheet's timer finishes them;
// check back in a minute.
let resumeTimer = null;
function resumeResearching() {
  clearTimeout(resumeTimer);
  if (authors.some((a) => a.status === 'researching' && !researching.has(fold(a.name)))) {
    resumeTimer = setTimeout(() => refreshFromSheet({ quiet: true }), 60000);
  }
}

// ----- Removing an author (with confirmation)

let removing = null;
function openRemove(slug) {
  const a = authors.find((x) => x.slug === slug);
  if (!a) return;
  if (!connected()) { openSettings(); return; }
  removing = a;
  $('#remove-title').textContent = `Remove ${shown(a)}?`;
  $('#remove-name').textContent = shown(a);
  $('#remove-error').hidden = true;
  $('#remove-confirm').disabled = false;
  $('#remove-dialog').showModal();
  $('#remove-dialog [data-action="close-dialog"]').focus(); // safe default
}

$('#remove-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const a = removing;
  if (!a) return;
  const btn = $('#remove-confirm');
  btn.disabled = true;
  try {
    await api('remove', { name: a.name });
  } catch (err) {
    if (!/not found/i.test(err.message)) { // already gone counts as removed
      $('#remove-error').textContent = `Couldn’t remove: ${err.message}`;
      $('#remove-error').hidden = false;
      btn.disabled = false;
      return;
    }
  }
  $('#remove-dialog').close();
  removing = null;
  setAuthors(authors.filter((x) => x.slug !== a.slug));
  store.set(RECORDS_KEY, authors.map(({ slug, sortKey, ...r }) => r));
  delete readMap[a.name]; delete pendingReads[a.name];
  store.set(READ_KEY, readMap); store.set(PENDING_KEY, pendingReads);
  setStatus(`Removed ${shown(a)} from the list.`);
  if (navigatedInApp) history.back(); else location.replace('#/');
});

// ----- Header menu

function toggleMenu(open) {
  const btn = $('#menu-btn');
  const menu = $('#menu');
  const show = open ?? menu.hidden;
  $('#sheet-link').hidden = !connected() || (backend.url !== DEFAULT_BACKEND_URL);
  $('#view-label').textContent = ui.view === 'cards' ? 'Show as book covers' : 'Show as text cards';
  menu.hidden = !show;
  btn.setAttribute('aria-expanded', String(show));
  if (show) $('button, a:not([hidden])', menu).focus();
}
document.addEventListener('click', (e) => {
  if (!$('#menu').hidden && (!e.target.closest('#menu, #menu-btn') || e.target.closest('#sheet-link'))) toggleMenu(false);
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('#menu').hidden) { toggleMenu(false); $('#menu-btn').focus(); } });

// ---------- Events ----------

function toggleRead(slug) {
  const a = authors.find((x) => x.slug === slug);
  if (!a) return;
  setRead(a, !isRead(a));
  saveReadToSheet(a.name, isRead(a));
  if (!detailView.hidden) {
    renderProgress();
    const read = isRead(a);
    const btn = $('[data-read]', detailView);
    btn.setAttribute('aria-pressed', String(read));
    btn.setAttribute('aria-label', toggleLabel(a, read));
    $('.read-label', btn).textContent = read ? 'Read' : 'I’ve read it';
    $('.detail', detailView).classList.toggle('is-read', read);
    $('#stamp-slot').innerHTML = stampHTML(a, true);
    return;
  }
  // In the list: update the card in place so the tap target doesn't jump,
  // unless the current filter means the card should now leave the list.
  if (ui.filter !== 'all') { renderList(); return; }
  const card = $(`#cards li[data-slug="${CSS.escape(slug)}"]`);
  if (!card) { renderList(); return; }
  const tmp = document.createElement('div');
  tmp.innerHTML = cardHTML(a);
  card.replaceWith(tmp.firstElementChild);
  const fresh = $(`#cards li[data-slug="${CSS.escape(slug)}"] [data-read]`);
  if (fresh) fresh.focus({ preventScroll: true });
  renderProgress();
  const total = authors.length;
  const done = authors.filter(isRead).length;
  if (total && done === total) renderList();
  else $('#banner').innerHTML = '';
}

document.addEventListener('click', (e) => {
  const t = e.target.closest('button');
  if (!t) return;
  const act = t.dataset.action;
  if (t.dataset.read) toggleRead(t.dataset.read);
  else if (t.dataset.open) openAuthor(t.dataset.open);
  else if (t.dataset.filter) { ui.filter = t.dataset.filter; saveUI(); renderList(); }
  else if (t.dataset.retry) research(t.dataset.retry, 'retry');
  else if (t.dataset.remove) openRemove(t.dataset.remove);
  else if (act === 'back') goBack();
  else if (act === 'clear-search' || t.id === 'search-clear') clearSearch();
  else if (act === 'add') openAdd();
  else if (act === 'menu') toggleMenu();
  else if (act === 'refresh') { toggleMenu(false); connected() ? refreshFromSheet() : openSettings(); }
  else if (act === 'export') { toggleMenu(false); exportCSV(); }
  else if (act === 'view') { toggleMenu(false); ui.view = ui.view === 'cards' ? 'covers' : 'cards'; saveUI(); renderList(); }
  else if (act === 'settings') { toggleMenu(false); openSettings(); }
  else if (act === 'disconnect') disconnect();
  else if (act === 'close-dialog') t.closest('dialog').close();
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
function saveUI() { store.set(UI_KEY, { filter: ui.filter, sort: ui.sort, view: ui.view }); }

window.addEventListener('hashchange', route);
document.addEventListener('error', (e) => { if (e.target.matches && e.target.matches('img.thumb-img')) e.target.remove(); }, true);


// ---------- Boot ----------
// Show something immediately (last sheet copy, else the bundled list), then refresh from the sheet.

(async function boot() {
  const cached = connected() ? store.get(RECORDS_KEY, null) : null;
  if (cached && cached.length) {
    setAuthors(cached);
    route();
  } else {
    try {
      const r = await fetch('authors.json', { cache: 'no-cache' });
      if (!r.ok) throw new Error(r.status);
      setAuthors(await r.json());
      route();
    } catch {
      $('#cards').innerHTML = '';
      $('#empty').innerHTML = '<section class="empty"><p class="big-line">Couldn’t load the list.</p><p class="sub">Check your connection and try again.</p><button type="button" class="outline-btn" onclick="location.reload()">Try again</button></section>';
      return;
    }
  }
  if (connected()) refreshFromSheet({ quiet: true });
})();

if ('serviceWorker' in navigator && location.protocol === 'https:') {
  navigator.serviceWorker.register('sw.js').catch(() => { /* offline support is a bonus */ });
}
