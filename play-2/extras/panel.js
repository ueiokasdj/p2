// Play-2 TST: the games panel (library, GitHub installs, BIOS files, controls) shown over the
// TabStationToo page (PCSX2 compiled to WebAssembly, GPL-3.0). It runs in a same-origin frame and
// hands games and BIOS files to the emulator page through window.parent.PCSX2WebLibrary.
import * as store from './store.js';
import * as region from './region.js';

const $ = (sel) => document.querySelector(sel);

// File types Play! can boot from a single file. (.cue is accepted when it points to one .bin.)
const DISC_EXT = ['iso', 'cso', 'zso', 'chd', 'bin', 'img', 'gz'];
const MAIN_EXT = ['cue', 'iso', 'cso', 'zso', 'chd', 'img', 'bin', 'gz'];
const GAME_EXT = ['cue', 'iso', 'cso', 'zso', 'chd', 'img', 'bin']; // what we keep from a ZIP
const SINGLE_EXT = ['iso', 'cso', 'zso', 'chd', 'img']; // one file = one game
const UNSUPPORTED_ARCHIVES = ['7z', 'rar', 'xz', 'tgz', 'tar', 'bz2', 'zst'];


const state = {
  game: [], // File[], main file first
  gameInfo: null, // region info of the game chosen from this device
  token: '', // optional GitHub token
  proxy: '', // download proxy for GitHub release files ('' = off)
};

// Default download proxy (a Cloudflare Worker). Users can change it, reset it or turn it off in Settings.
// Repository the GitHub tab starts with (editable in the tab).
const DEFAULT_GAME_REPO = 'https://github.com/ueiokasdj/p1g';
const DEFAULT_PROXY = 'https://p1relay.shlawgisnot90.workers.dev/?url={url}';

// ---------- Helpers ----------
const ext = (name) => (name.includes('.') ? name.split('.').pop().toLowerCase() : '');
const baseName = (name) => name.replace(/\.[^.]+$/, '');

function formatSize(bytes) {
  if (bytes > 1e9) return `${(bytes / 1e9).toFixed(2)} GB`;
  if (bytes > 1e6) return `${(bytes / 1e6).toFixed(1)} MB`;
  return `${Math.ceil(bytes / 1e3)} KB`;
}

function showError(sel, msg) {
  const el = $(sel);
  el.textContent = msg;
  el.hidden = false;
}
function hideError(sel) {
  $(sel).hidden = true;
}
function setPill(sel, text, ok = false) {
  const el = $(sel);
  el.textContent = text;
  el.classList.toggle('ok', ok);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- Screens and tabs ----------

function setTab(name) {
  for (const b of document.querySelectorAll('.tab')) b.setAttribute('aria-selected', String(b.dataset.tab === name));
  for (const p of document.querySelectorAll('[data-panel]')) p.hidden = p.dataset.panel !== name;
  if (name === 'github') refreshInstalledMarks();
  if (name === 'settings') renderBiosList();
}
$('.tabs').addEventListener('click', (e) => {
  const tab = e.target.closest('[data-tab]');
  if (tab) setTab(tab.dataset.tab);
});

// ---------- Download proxy ----------
// GitHub's release file host sends no CORS headers, so a browser cannot download release
// files directly. A proxy the user controls (e.g. a Cloudflare Worker) adds those headers.
function renderProxy() {
  const isDefault = state.proxy === DEFAULT_PROXY;
  setPill('#proxyStatus', !state.proxy ? 'Off' : isDefault ? 'Default' : 'Custom', Boolean(state.proxy));
  $('#proxyReset').hidden = isDefault;
  $('#proxyInput').value = state.proxy;
}
function proxyUrl(target) {
  const p = state.proxy;
  if (p.includes('{url}')) return p.replace('{url}', encodeURIComponent(target));
  return `${p}${p.includes('?') ? '&' : '?'}url=${encodeURIComponent(target)}`;
}
$('#proxySave').addEventListener('click', async () => {
  hideError('#proxyError');
  const value = $('#proxyInput').value.trim();
  if (value && !/^https:\/\//i.test(value) && !/^http:\/\/(localhost|127\.0\.0\.1)/i.test(value)) {
    return showError('#proxyError', 'The proxy address must start with https://');
  }
  state.proxy = value; // an empty value turns the proxy off
  await store.set('dlProxy', value).catch(() => {});
  renderProxy();
});
$('#proxyReset').addEventListener('click', async () => {
  hideError('#proxyError');
  state.proxy = DEFAULT_PROXY;
  await store.del('dlProxy').catch(() => {}); // nothing stored = use the default
  renderProxy();
});

// ---------- GitHub token ----------
function renderToken() {
  const has = Boolean(state.token);
  setPill('#tokenStatus', has ? 'Saved' : 'Not set', has);
  $('#tokenClear').hidden = !has;
  $('#tokenInput').value = '';
  $('#tokenInput').placeholder = has ? '•••••••• (saved)' : 'ghp_… or github_pat_…';
}
$('#tokenSave').addEventListener('click', async () => {
  const value = $('#tokenInput').value.trim();
  if (!value) return;
  state.token = value;
  await store.set('ghToken', value).catch(() => {});
  renderToken();
});
$('#tokenClear').addEventListener('click', async () => {
  state.token = '';
  await store.del('ghToken').catch(() => {});
  renderToken();
});

// ---------- Games tab: files from this device ----------
function orderGameFiles(files) {
  const list = [...files];
  for (const e of MAIN_EXT) {
    const i = list.findIndex((f) => ext(f.name) === e);
    if (i >= 0) {
      const [main] = list.splice(i, 1);
      return [main, ...list];
    }
  }
  return [];
}

// The file the emulator actually boots: the .bin behind a .cue, otherwise the main file.
function bootFileOf(files) {
  const main = files[0];
  if (ext(main.name) !== 'cue') return main;
  const bins = files.filter((f) => ['bin', 'img', 'iso'].includes(ext(f.name)));
  return bins.length === 1 ? bins[0] : null;
}

function gameProblem(files) {
  const main = files[0];
  if (!main) return 'No PS2 game files recognized. Choose .iso, .cso, .zso, .chd, .bin or .gz.';
  if (ext(main.name) === 'cue') {
    const bins = files.filter((f) => ['bin', 'img', 'iso'].includes(ext(f.name)));
    if (!bins.length) return 'A .cue file needs its .bin file too. Select the .cue and the .bin at once (multi-select), or just the .bin.';
    if (bins.length > 1) return 'This .cue uses several .bin tracks. The browser version of Play! reads one file per game: convert it to .chd (chdman) or use the data .bin alone.';
  }
  return '';
}

function renderGame() {
  const ul = $('#gameFiles');
  ul.replaceChildren(
    ...state.game.map((f, i) => {
      const li = document.createElement('li');
      li.className = i === 0 ? 'main' : '';
      const name = document.createElement('span');
      name.textContent = f.name;
      const size = document.createElement('span');
      size.textContent = formatSize(f.size);
      li.append(name, size);
      return li;
    }),
  );
  setPill('#gameStatus', state.game.length ? baseName(state.game[0].name) : 'Nothing selected', state.game.length > 0);
  $('#startBtn').disabled = state.game.length === 0 || Boolean(gameProblem(state.game));
}

function pickGameFiles(files) {
  hideError('#setupError');
  state.game = orderGameFiles(files);
  state.gameInfo = null;
  showGameRegion();
  if (files.length) {
    const problem = gameProblem(state.game);
    if (problem) showError('#setupError', problem);
  }
  renderGame();
}

$('#gameInput').addEventListener('change', (e) => {
  const files = [...e.target.files];
  e.target.value = '';
  pickGameFiles(files);
});

$('#startBtn').addEventListener('click', () => start(state.game, null, state.gameInfo));

function regionText(info) {
  if (!info?.region && !info?.serial) {
    return 'Region not detected (compressed .chd/.gz images can only be recognised by a region tag in the file name).';
  }
  const bits = [];
  if (info.region) bits.push(`Region: ${region.REGION_LABEL[info.region]}`);
  if (info.serial) bits.push(info.serial);
  if (info.videoMode) bits.push(`${info.videoMode} video`);
  let text = bits.join(' · ') + '.';
  if (info.platform === 'PS1') text += ' This looks like a PS1 disc: use Play-1 for PS1 games.';
  else if (info.region === 'PAL' || info.videoMode === 'PAL') text += ' PAL games run at 50 Hz, a bit slower than NTSC versions.';
  text += ' PCSX2 runs any region with your BIOS (a BIOS of the same region is safest).';
  return text;
}

// Region line under the chosen files (read from the disc image, or from the file name).
async function showGameRegion() {
  const el = $('#gameRegion');
  const files = state.game;
  if (!files.length) {
    el.hidden = true;
    return;
  }
  el.hidden = false;
  el.textContent = 'Checking region…';
  const info = await region.detectGame(files);
  if (state.game !== files) return; // another selection was made meanwhile
  state.gameInfo = info;
  el.textContent = regionText(info);
}

// ---------- Saved games (library) ----------
// Metadata lives under the key 'library'; the files live under 'gamedata:<id>' so the list
// can be shown without touching the big game files.
const gameId = (files) => `${baseName(files[0].name)}|${files.reduce((n, f) => n + (f.blob ?? f).size, 0)}`;
const loadLibrary = async () => (await store.get('library')) ?? [];
const asBlob = (f) => f.blob ?? f; // File (device) or { name, blob } (download)

// Stores the files and the list entry. Throws (e.g. QuotaExceededError) after cleaning up.
async function addToLibrary(id, files, meta = {}) {
  await navigator.storage?.persist?.().catch(() => {});
  try {
    await store.set(`gamedata:${id}`, files.map((f) => ({ name: f.name, blob: asBlob(f) })));
    const sizes = files.map((f) => asBlob(f).size);
    const entry = {
      id,
      title: meta.title ?? baseName(files[0].name),
      size: sizes.reduce((n, s) => n + s, 0),
      files: files.map((f, i) => ({ name: f.name, size: sizes[i] })),
      addedAt: Date.now(),
      lastPlayed: meta.lastPlayed ?? 0,
      source: meta.source,
      region: meta.region ?? null,
      serial: meta.serial ?? null,
      videoMode: meta.videoMode ?? null,
    };
    await store.set('library', [entry, ...(await loadLibrary()).filter((g) => g.id !== id)]);
    return entry;
  } catch (err) {
    await store.del(`gamedata:${id}`).catch(() => {});
    throw err;
  }
}

async function saveToLibrary(files, info = {}) {
  const id = gameId(files);
  if ((await loadLibrary()).some((g) => g.id === id)) {
    await updateLibraryEntry(id, { lastPlayed: Date.now() });
    return;
  }
  toast('Saving game to your library…');
  try {
    await addToLibrary(id, files, { lastPlayed: Date.now(), ...info });
    toast('Game saved, next time just tap it');
  } catch (err) {
    console.warn(err);
    toast(err?.name === 'QuotaExceededError' ? 'Browser storage is full, game not saved' : 'Could not save the game');
  }
  if (!$('#setup').hidden) renderLibrary();
}

async function updateLibraryEntry(id, patch) {
  const lib = await loadLibrary();
  await store.set('library', lib.map((g) => (g.id === id ? { ...g, ...patch } : g))).catch(() => {});
}

async function removeFromLibrary(id) {
  await store.del(`gamedata:${id}`).catch(() => {});
  await store.set('library', (await loadLibrary()).filter((g) => g.id !== id)).catch(() => {});
  renderLibrary();
}

async function playFromLibrary(id) {
  hideError('#setupError');
  const files = await store.get(`gamedata:${id}`);
  if (!files?.length) {
    setTab('games');
    showError('#setupError', 'This game is no longer stored in the browser (the browser may have cleared it to free space). Add it again.');
    removeFromLibrary(id);
    return;
  }
  const entry = (await loadLibrary()).find((g) => g.id === id);
  start(
    files.map((f) => new File([f.blob], f.name)),
    id,
    entry && { region: entry.region, serial: entry.serial, videoMode: entry.videoMode },
  );
}

const relTime = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });
function timeAgo(ts) {
  const min = Math.round((ts - Date.now()) / 60000);
  if (min > -60) return relTime.format(min, 'minute');
  if (min > -1440) return relTime.format(Math.round(min / 60), 'hour');
  return relTime.format(Math.round(min / 1440), 'day');
}
const whenText = (g) => (g.lastPlayed ? `played ${timeAgo(g.lastPlayed)}` : `added ${timeAgo(g.addedAt)}`);

async function renderLibrary() {
  const lib = (await loadLibrary()).sort((a, b) => (b.lastPlayed || b.addedAt || 0) - (a.lastPlayed || a.addedAt || 0));
  $('#librarySection').hidden = lib.length === 0;
  $('#library').replaceChildren(
    ...lib.map((g) => {
      const li = document.createElement('li');
      const open = document.createElement('button');
      open.type = 'button';
      open.className = 'lib-play';
      open.dataset.open = g.id;
      const text = document.createElement('span');
      text.className = 'lib-text';
      const title = document.createElement('span');
      title.className = 'lib-title';
      title.textContent = g.title;
      const meta = document.createElement('span');
      meta.className = 'lib-meta';
      meta.textContent = `${formatSize(g.size)}${g.region ? ` · ${g.region}` : ''} · ${whenText(g)}${g.source ? ' · GitHub' : ''}`;
      text.append(title, meta);
      open.append(text);
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'lib-del';
      del.dataset.del = g.id;
      del.setAttribute('aria-label', `Delete ${g.title}`);
      del.textContent = '✕';
      li.append(open, del);
      return li;
    }),
  );
  const est = await navigator.storage?.estimate?.().catch(() => null);
  $('#storageInfo').textContent = est ? `${formatSize(est.usage)} used` : '';
  refreshInstalledMarks();
}

$('#library').addEventListener('click', async (e) => {
  const openId = e.target.closest('[data-open]')?.dataset.open;
  if (openId) return openSheet(openId);
  const delId = e.target.closest('[data-del]')?.dataset.del;
  if (!delId) return;
  const g = (await loadLibrary()).find((x) => x.id === delId);
  if (confirm(`Delete "${g?.title ?? delId}" from your library? Its save states and memory card saves are kept.`)) removeFromLibrary(delId);
});

// ---------- Game sheet: tap a saved game, then press Play ----------
let sheetId = null;

async function openSheet(id) {
  const g = (await loadLibrary()).find((x) => x.id === id);
  if (!g) return;
  sheetId = id;
  $('#sheetTitle').textContent = g.title;
  const bits = [formatSize(g.size), whenText(g)];
  if (g.source) bits.push(`from ${g.source.repo} (${g.source.tag})`);
  $('#sheetMeta').textContent = bits.join(' · ');
  $('#sheetRegion').textContent = g.region || g.serial ? regionText(g) : 'Region: not detected yet. It is checked when you press Play.';
  $('#sheetFiles').replaceChildren(
    ...(g.files ?? []).map((f, i) => {
      const li = document.createElement('li');
      li.className = i === 0 ? 'main' : '';
      const name = document.createElement('span');
      name.textContent = f.name;
      const size = document.createElement('span');
      size.textContent = formatSize(f.size);
      li.append(name, size);
      return li;
    }),
  );
  $('#sheet').hidden = false;
  $('#sheetPlay').focus();
}

function closeSheet() {
  $('#sheet').hidden = true;
  sheetId = null;
}

$('#sheetPlay').addEventListener('click', () => {
  const id = sheetId;
  closeSheet();
  if (id) playFromLibrary(id);
});
$('#sheetDelete').addEventListener('click', async () => {
  const id = sheetId;
  if (!id) return;
  const g = (await loadLibrary()).find((x) => x.id === id);
  if (confirm(`Delete "${g?.title ?? id}" from the cache? Its save states and memory card saves are kept.`)) {
    closeSheet();
    removeFromLibrary(id);
  }
});
$('#sheetClose').addEventListener('click', closeSheet);
$('#sheet').addEventListener('click', (e) => {
  if (e.target === $('#sheet')) closeSheet();
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !$('#sheet').hidden) closeSheet();
});

// ---------- GitHub releases ----------
let ghGames = new Map(); // game id -> game
let installing = null; // { id, abort }

function parseRepo(input) {
  const s = input.trim().replace(/^https?:\/\//i, '').replace(/^www\./i, '');
  let m;
  if (/^github\.com\//i.test(s)) m = s.match(/^github\.com\/([\w.-]+)\/([\w.-]+)/i);
  else m = s.match(/^([\w.-]+)\/([\w.-]+)(?:[/?#].*)?$/);
  return m ? `${m[1]}/${m[2].replace(/\.git$/i, '')}` : null;
}

const ghAuth = () => (state.token ? { Authorization: `Bearer ${state.token}` } : {});

async function ghError(res) {
  if (res.status === 401) return new Error('GitHub rejected the token. Check it in Settings.');
  if (res.status === 404) {
    return new Error('Repository not found, or it has no public releases. Private repos need a token (Settings).');
  }
  if ((res.status === 403 || res.status === 429) && res.headers.get('x-ratelimit-remaining') === '0') {
    const reset = Number(res.headers.get('x-ratelimit-reset')) * 1000;
    const when = reset ? new Date(reset).toLocaleTimeString() : 'later';
    return new Error(`GitHub API rate limit reached. It resets around ${when}. Adding a token (Settings) raises the limit.`);
  }
  return new Error(`GitHub returned HTTP ${res.status}.`);
}

// Walks all release pages (up to 500 releases).
async function fetchReleases(repo, onPage) {
  const all = [];
  for (let page = 1; page <= 5; page++) {
    const res = await fetch(`https://api.github.com/repos/${repo}/releases?per_page=100&page=${page}`, {
      headers: { Accept: 'application/vnd.github+json', ...ghAuth() },
    });
    if (!res.ok) throw await ghError(res);
    const batch = await res.json();
    all.push(...batch);
    onPage?.(all.length);
    if (batch.length < 100) break;
  }
  return all;
}

function makeGame(repo, rel, title, kind, assets, problem = '', joinedName = '') {
  return {
    id: `gh:${repo.toLowerCase()}:${rel.tag_name}:${assets[0].name}`,
    repo,
    title,
    kind,
    assets,
    joinedName, // for split files: the name of the joined file
    size: assets.reduce((n, a) => n + (a.size || 0), 0),
    problem,
    release: {
      tag: rel.tag_name,
      name: rel.name || rel.tag_name,
      date: rel.published_at || rel.created_at,
      prerelease: Boolean(rel.prerelease),
    },
  };
}

// "Game.iso.001", "Game.iso.002"… -> { joined: 'Game.iso', part: 1 }
const splitPart = (name) => {
  const m = /^(.+\.(iso|cso|zso|chd|bin|img|gz|zip))\.(\d{3})$/i.exec(name);
  return m ? { joined: m[1], part: Number(m[3]) } : null;
};

// Turns release assets into installable games: one file per game (iso, cso, zso, chd, bin),
// a .cue plus its .bin, a file split into numbered parts, or a .zip that is unpacked on install.
// A PS2 BIOS dump in a release: a .bin/.rom file of 2-8 MB named like a BIOS.
const isBiosAsset = (a) => ['bin', 'rom', 'rom0'].includes(ext(a.name)) && a.size >= 2 << 20 && a.size <= 8 << 20 && /scph|bios|dtl-|rom0/i.test(a.name);

function findGames(repo, releases) {
  const games = [];
  for (const rel of releases) {
    if (rel.draft) continue;
    const assets = rel.assets ?? [];
    const used = new Set();

    // Split files (GitHub release files are limited to 2 GB each).
    const groups = new Map();
    for (const a of assets) {
      const sp = splitPart(a.name);
      if (!sp) continue;
      if (!groups.has(sp.joined)) groups.set(sp.joined, []);
      groups.get(sp.joined).push({ a, part: sp.part });
    }
    for (const [joined, parts] of groups) {
      parts.sort((x, y) => x.part - y.part);
      parts.forEach((p) => used.add(p.a));
      const missing = parts.some((p, i) => p.part !== parts[0].part + i);
      const kind = ext(joined) === 'zip' ? 'zip' : 'parts';
      games.push(makeGame(repo, rel, baseName(joined), kind, parts.map((p) => p.a), missing ? 'Some numbered parts are missing in this release.' : '', joined));
    }

    for (const a of assets) {
      if (used.has(a) || !isBiosAsset(a)) continue;
      used.add(a);
      games.push(makeGame(repo, rel, baseName(a.name), 'bios', [a]));
    }

    const cues = assets.filter((a) => ext(a.name) === 'cue');
    const bins = assets.filter((a) => ext(a.name) === 'bin' && !used.has(a));
    for (const cue of cues) {
      const stem = baseName(cue.name).toLowerCase();
      let mine = bins.filter((b) => !used.has(b) && baseName(b.name).toLowerCase().startsWith(stem));
      if (!mine.length && cues.length === 1) mine = bins.filter((b) => !used.has(b));
      mine.forEach((b) => used.add(b));
      used.add(cue);
      const problem = !mine.length
        ? 'No matching .bin file in this release.'
        : mine.length > 1
          ? 'Multi-track CUE images (several .bin files) are not supported in the browser. Use a CHD.'
          : '';
      games.push(makeGame(repo, rel, baseName(cue.name), 'cuebin', [cue, ...mine], problem));
    }
    for (const a of assets) {
      if (used.has(a)) continue;
      const e = ext(a.name);
      if (SINGLE_EXT.includes(e) || e === 'bin') games.push(makeGame(repo, rel, baseName(a.name), e, [a]));
      else if (e === 'zip') games.push(makeGame(repo, rel, baseName(a.name), 'zip', [a]));
      else if (UNSUPPORTED_ARCHIVES.includes(e)) {
        games.push(makeGame(repo, rel, baseName(a.name), 'archive', [a], `.${e} archives can't be opened in the browser. Use CHD, CSO, ISO or ZIP.`));
      }
    }
  }
  return games;
}

const KIND_LABEL = { iso: 'ISO', cso: 'CSO', zso: 'ZSO', gz: 'GZ', chd: 'CHD', img: 'IMG', bin: 'BIN', elf: 'ELF', cuebin: 'CUE+BIN', zip: 'ZIP', bios: 'BIOS', parts: 'SPLIT', archive: 'ARCHIVE' };

function gameItem(g) {
  const li = document.createElement('li');
  li.className = 'gh-item';
  li.dataset.gid = g.id;
  const info = document.createElement('div');
  info.className = 'gh-info';
  const title = document.createElement('span');
  title.className = 'lib-title';
  title.textContent = g.title;
  const badge = document.createElement('span');
  badge.className = 'badge';
  badge.textContent = g.kind === 'zip' && g.assets.length > 1 ? 'ZIP SPLIT' : (KIND_LABEL[g.kind] ?? g.kind.toUpperCase());
  title.append(badge);
  const hint = region.regionFromName(g.joinedName || g.assets[0].name);
  if (hint) {
    const rb = document.createElement('span');
    rb.className = 'badge';
    rb.textContent = hint;
    title.append(rb);
  }
  const meta = document.createElement('span');
  meta.className = 'lib-meta';
  meta.textContent = `${formatSize(g.size)}${g.assets.length > 1 ? ` · ${g.assets.length} files` : ''}`;
  info.append(title, meta);
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'btn small';
  btn.dataset.act = 'install';
  btn.textContent = 'Install';
  const bar = document.createElement('div');
  bar.className = 'bar';
  bar.hidden = true;
  bar.append(document.createElement('i'));
  const msg = document.createElement('div');
  msg.className = 'msg';
  msg.hidden = !g.problem;
  msg.textContent = g.problem;
  // Shown when a download is blocked: plain links plus a picker to add the downloaded files by hand.
  const manual = document.createElement('div');
  manual.className = 'manual';
  manual.hidden = true;
  const lead = document.createElement('span');
  lead.textContent = 'Download by hand:';
  manual.append(lead);
  for (const a of g.assets) {
    const link = document.createElement('a');
    link.href = a.browser_download_url;
    link.target = '_blank';
    link.rel = 'noopener';
    link.textContent = a.name;
    manual.append(link);
  }
  const pick = document.createElement('label');
  pick.className = 'btn small';
  const input = document.createElement('input');
  input.type = 'file';
  input.multiple = true;
  input.hidden = true;
  input.dataset.manual = '1';
  pick.append(input, document.createTextNode('Add downloaded file(s)'));
  manual.append(pick);
  li.append(info, btn, bar, msg, manual);
  return li;
}

function renderResults(repo, games, releaseCount) {
  ghGames = new Map(games.map((g) => [g.id, g]));
  const root = $('#ghResults');
  if (!games.length) {
    const card = document.createElement('section');
    card.className = 'card';
    const p = document.createElement('p');
    p.className = 'hint';
    p.style.margin = '0';
    p.textContent = releaseCount
      ? `No PS2 game files found in the ${releaseCount} release${releaseCount === 1 ? '' : 's'} of ${repo}.`
      : `${repo} has no releases.`;
    card.append(p);
    root.replaceChildren(card);
    return;
  }
  const byRelease = new Map();
  for (const g of games) {
    if (!byRelease.has(g.release.tag)) byRelease.set(g.release.tag, []);
    byRelease.get(g.release.tag).push(g);
  }
  root.replaceChildren(
    ...[...byRelease.values()].map((list) => {
      const rel = list[0].release;
      const section = document.createElement('section');
      section.className = 'card rel';
      const head = document.createElement('div');
      head.className = 'rel-head';
      const h3 = document.createElement('h3');
      h3.textContent = rel.name + (rel.prerelease ? ' (pre-release)' : '');
      const date = document.createElement('span');
      date.textContent = rel.date ? new Date(rel.date).toLocaleDateString() : '';
      head.append(h3, date);
      const ul = document.createElement('ul');
      ul.className = 'gh-list';
      ul.append(...list.map(gameItem));
      section.append(head, ul);
      return section;
    }),
  );
  refreshInstalledMarks();
}

// Updates each row: Install / Open (already installed) / Cancel (installing) / disabled.
async function refreshInstalledMarks() {
  const rows = document.querySelectorAll('#ghResults .gh-item');
  if (!rows.length) return;
  const ids = new Set((await loadLibrary()).map((g) => g.id));
  for (const li of rows) {
    const g = ghGames.get(li.dataset.gid);
    const btn = li.querySelector('[data-act]');
    if (!g || !btn) continue;
    const badge = li.querySelector('.badge.ok');
    if (li.dataset.busy) {
      btn.textContent = 'Cancel';
      btn.dataset.act = 'cancel';
      btn.disabled = false;
    } else if (ids.has(g.id)) {
      li.querySelector('.manual').hidden = true;
      btn.textContent = 'Open';
      btn.dataset.act = 'open';
      btn.disabled = false;
      if (!badge) {
        const b = document.createElement('span');
        b.className = 'badge ok';
        b.textContent = 'Installed';
        li.querySelector('.lib-title').append(b);
      }
    } else {
      badge?.remove();
      const unavailable = Boolean(g.problem) || g.kind === 'archive';
      btn.textContent = unavailable ? 'Unavailable' : 'Install';
      btn.dataset.act = 'install';
      btn.disabled = unavailable || Boolean(installing);
    }
  }
}

let ghCache = null; // { repo, releases }

function renderFound() {
  if (!ghCache) return;
  const { repo, releases } = ghCache;
  const found = findGames(repo, releases);
  renderResults(repo, found, releases.length);
  setPill('#ghStatus', `${found.length} game${found.length === 1 ? '' : 's'}`, found.length > 0);
}

async function searchRepo() {
  hideError('#ghError');
  if (installing) return showError('#ghError', 'Wait for the current install to finish (or cancel it) before searching again.');
  const repo = parseRepo($('#ghRepo').value);
  if (!repo) {
    return showError('#ghError', 'Enter a repository like owner/repo or https://github.com/owner/repo.');
  }
  $('#ghRepo').value = repo;
  store.set('lastRepo2', repo).catch(() => {});
  const btn = $('#ghSearch');
  btn.disabled = true;
  setPill('#ghStatus', 'Searching…');
  $('#ghResults').replaceChildren();
  try {
    ghCache = { repo, releases: await fetchReleases(repo, (n) => setPill('#ghStatus', `${n} releases…`)) };
    renderFound();
  } catch (err) {
    console.error(err);
    ghCache = null;
    setPill('#ghStatus', 'Failed');
    showError('#ghError', err?.message || String(err));
  } finally {
    btn.disabled = false;
  }
}
$('#ghSearch').addEventListener('click', searchRepo);
$('#ghRepo').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') searchRepo();
});

$('#ghResults').addEventListener('click', (e) => {
  const btn = e.target.closest('[data-act]');
  if (!btn) return;
  const li = btn.closest('.gh-item');
  const g = ghGames.get(li.dataset.gid);
  if (!g) return;
  if (btn.dataset.act === 'install') installGame(g, li);
  else if (btn.dataset.act === 'cancel') installing?.abort.abort();
  else if (btn.dataset.act === 'open') openSheet(g.id);
});

$('#ghResults').addEventListener('change', (e) => {
  const input = e.target.closest('input[data-manual]');
  if (!input) return;
  const li = input.closest('.gh-item');
  const g = ghGames.get(li.dataset.gid);
  const files = [...input.files];
  input.value = '';
  if (g && files.length) importManual(g, li, files);
});

// Joins numbered parts (.001, .002…) into one file. Blobs are joined without copying.
function joinParts(files) {
  const parts = files
    .map((f) => ({ f, sp: splitPart(f.name) }))
    .filter((x) => x.sp)
    .sort((a, b) => a.sp.part - b.sp.part);
  if (!parts.length) return files;
  const joined = { name: parts[0].sp.joined, blob: new Blob(parts.map((x) => x.f.blob)) };
  return [joined, ...files.filter((f) => !splitPart(f.name))];
}

// Turns downloaded files into the files stored for a game: joins parts, unpacks a ZIP, orders them.
async function prepareGameFiles(files, onStep) {
  files = joinParts(files);
  if (files.length === 1 && ext(files[0].name) === 'zip') {
    onStep?.('Extracting ZIP…');
    files = await extractGameZip(files[0].blob);
    if (!files.length) throw new Error('No PS2 game files (.iso, .cso, .zso, .chd, .bin) were found inside this ZIP.');
    files = joinParts(files);
  }
  const ordered = orderGameFiles(files);
  if (!ordered.length) throw new Error('No PS2 game files found. Choose the .iso, .cso, .zso, .chd, .bin, the .zip, or all numbered parts.');
  const problem = gameProblem(ordered);
  if (problem) throw new Error(problem);
  return ordered;
}

// Adds files the user downloaded by hand as this game.
async function importManual(game, li, picked) {
  const msg = li.querySelector('.msg');
  msg.hidden = false;
  msg.classList.remove('err');
  msg.textContent = 'Adding files…';
  try {
    const files = await prepareGameFiles(picked.map((f) => ({ name: f.name, blob: f })), (t) => (msg.textContent = t));
    const info = await region.detectGame(files);
    await addToLibrary(game.id, files, {
      title: game.title,
      source: { type: 'github', repo: game.repo, tag: game.release.tag },
      region: info.region,
      serial: info.serial,
      videoMode: info.videoMode,
    });
    msg.hidden = true;
  } catch (err) {
    console.error(err);
    msg.classList.add('err');
    msg.textContent = err?.name === 'QuotaExceededError' ? 'Browser storage is full. Delete a game or free disk space, then try again.' : err?.message || String(err);
  } finally {
    renderLibrary();
  }
}

// Streams the response into Blobs in 8 MB steps so a multi-GB game never sits in one big array.
async function readBody(res, expected, onProgress) {
  if (!res.body) {
    const b = await res.blob();
    onProgress(b.size);
    return b;
  }
  const reader = res.body.getReader();
  let blob = new Blob([]);
  let pending = [];
  let pendingSize = 0;
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    pending.push(value);
    pendingSize += value.byteLength;
    got += value.byteLength;
    if (pendingSize >= 8 * 1024 * 1024) {
      blob = new Blob([blob, ...pending]);
      pending = [];
      pendingSize = 0;
    }
    onProgress(got);
  }
  if (pending.length) blob = new Blob([blob, ...pending]);
  if (expected && blob.size < expected * 0.99) throw new Error('The download ended early. Try again.');
  return blob;
}

// Downloads one release asset. With a download proxy configured it goes through the proxy
// (which follows GitHub's redirect and adds CORS headers). The direct attempts are kept as a
// fallback, but browsers normally cannot read GitHub's release file host directly.
async function downloadAsset(asset, onProgress, signal) {
  const auth = { Accept: 'application/octet-stream', ...ghAuth() };
  const attempts = [];
  if (state.proxy) {
    if (state.token && asset.url) attempts.push({ via: 'proxy', url: proxyUrl(asset.url), headers: auth });
    attempts.push({ via: 'proxy', url: proxyUrl(asset.browser_download_url), headers: {} });
  }
  attempts.push({ via: 'direct', url: asset.url, headers: auth });
  attempts.push({ via: 'direct', url: asset.browser_download_url, headers: {} });

  const failures = []; // { via, text, network }
  for (const at of attempts) {
    if (!at.url) continue;
    try {
      const res = await fetch(at.url, { headers: at.headers, signal });
      if (!res.ok) {
        const text = res.status === 403 || res.status === 429 ? 'GitHub rate limit reached' : `HTTP ${res.status}`;
        failures.push({ via: at.via, text, network: false });
        continue;
      }
      return await readBody(res, asset.size, onProgress);
    } catch (err) {
      if (err?.name === 'AbortError') throw err;
      failures.push({ via: at.via, text: err?.message ?? 'network error', network: err instanceof TypeError });
    }
  }
  const proxyFails = failures.filter((f) => f.via === 'proxy');
  const directFails = failures.filter((f) => f.via === 'direct');
  let text;
  if (proxyFails.length) {
    text = `The download proxy failed (${[...new Set(proxyFails.map((f) => f.text))].join(' / ')}). Check the address in Settings.`;
  } else if (directFails.length && directFails.every((f) => f.network)) {
    text = "GitHub doesn't let web pages download release files directly (its file host sends no CORS headers). Set a download proxy in Settings, or download the file yourself with the link below and add it here.";
  } else {
    text = `Download failed (${[...new Set(directFails.map((f) => f.text))].join(' / ') || 'unknown error'}). Use the link below to download it by hand and add it here.`;
  }
  const error = new Error(text);
  error.manual = true;
  throw error;
}

async function installGame(game, li) {
  if (installing) return;
  const abort = new AbortController();
  installing = { id: game.id, abort };
  li.dataset.busy = '1';
  const bar = li.querySelector('.bar');
  const fill = bar.firstElementChild;
  const msg = li.querySelector('.msg');
  bar.hidden = false;
  msg.hidden = false;
  msg.classList.remove('err');
  const progress = (frac, text) => {
    fill.style.width = `${Math.round(Math.min(1, frac) * 100)}%`;
    msg.textContent = text;
  };
  progress(0, 'Starting…');
  refreshInstalledMarks();
  try {
    await navigator.storage?.persist?.().catch(() => {});
    const total = game.size || 1;
    let done = 0;
    const downloaded = [];
    for (const asset of game.assets) {
      const blob = await downloadAsset(
        asset,
        (got) => progress((done + got) / total, `Downloading ${asset.name}… ${formatSize(done + got)} / ${formatSize(total)}`),
        abort.signal,
      );
      done += asset.size || blob.size;
      downloaded.push({ name: asset.name, blob });
    }
    if (game.kind === 'bios') {
      const info = await addBios(downloaded[0].blob, downloaded[0].name, true);
      renderBiosList();
      progress(1, `Installed as your PS2 BIOS${info.label ? ` (${info.label})` : ''}.`);
      bar.hidden = true;
      return;
    }
    const files = await prepareGameFiles(downloaded, (t) => progress(1, t));
    progress(1, 'Checking region and saving…');
    const info = await region.detectGame(files);
    await addToLibrary(game.id, files, {
      title: game.title,
      source: { type: 'github', repo: game.repo, tag: game.release.tag },
      region: info.region,
      serial: info.serial,
      videoMode: info.videoMode,
    });
    bar.hidden = true;
    msg.hidden = true;
  } catch (err) {
    bar.hidden = true;
    msg.hidden = false;
    if (err?.name === 'AbortError') msg.textContent = 'Cancelled.';
    else {
      console.error(err);
      msg.classList.add('err');
      msg.textContent = err?.name === 'QuotaExceededError' ? 'Browser storage is full. Delete a game or free disk space, then try again.' : err?.message || String(err);
      if (err?.manual) li.querySelector('.manual').hidden = false;
    }
  } finally {
    delete li.dataset.busy;
    installing = null;
    renderLibrary(); // also refreshes the Install / Open buttons
  }
}

// ---------- ZIP reader (stored + deflate, ZIP64 supported for big DVD images) ----------
const u64 = (dv, p) => dv.getUint32(p, true) + dv.getUint32(p + 4, true) * 4294967296;

async function listZip(blob) {
  const tailSize = Math.min(blob.size, 65557);
  const tailStart = blob.size - tailSize;
  const tail = new DataView(await blob.slice(tailStart).arrayBuffer());
  let eocd = -1;
  for (let i = tail.byteLength - 22; i >= 0; i--) {
    if (tail.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('This file is not a valid ZIP archive.');
  let count = tail.getUint16(eocd + 10, true);
  let cdSize = tail.getUint32(eocd + 12, true);
  let cdOffset = tail.getUint32(eocd + 16, true);
  if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    // ZIP64: the locator sits right before the classic end record.
    const loc = eocd - 20;
    if (loc < 0 || tail.getUint32(loc, true) !== 0x07064b50) throw new Error('Corrupt ZIP64 archive.');
    const at = u64(tail, loc + 8);
    const rec = new DataView(await blob.slice(at, at + 56).arrayBuffer());
    if (rec.getUint32(0, true) !== 0x06064b50) throw new Error('Corrupt ZIP64 archive.');
    count = u64(rec, 32);
    cdSize = u64(rec, 40);
    cdOffset = u64(rec, 48);
  }
  const cd = new DataView(await blob.slice(cdOffset, cdOffset + cdSize).arrayBuffer());
  const entries = [];
  let p = 0;
  for (let n = 0; n < count && p + 46 <= cd.byteLength; n++) {
    if (cd.getUint32(p, true) !== 0x02014b50) break;
    const flags = cd.getUint16(p + 8, true);
    const method = cd.getUint16(p + 10, true);
    let csize = cd.getUint32(p + 20, true);
    let usize = cd.getUint32(p + 24, true);
    const nameLen = cd.getUint16(p + 28, true);
    const extraLen = cd.getUint16(p + 30, true);
    const commentLen = cd.getUint16(p + 32, true);
    let offset = cd.getUint32(p + 42, true);
    const name = new TextDecoder().decode(new Uint8Array(cd.buffer, p + 46, nameLen));
    // ZIP64 extra field (id 1) holds the real sizes/offset for values stored as 0xffffffff.
    let e = p + 46 + nameLen;
    const end = e + extraLen;
    while (e + 4 <= end) {
      const id = cd.getUint16(e, true);
      const len = cd.getUint16(e + 2, true);
      if (id === 1) {
        let q = e + 4;
        if (usize === 0xffffffff) (usize = u64(cd, q)), (q += 8);
        if (csize === 0xffffffff) (csize = u64(cd, q)), (q += 8);
        if (offset === 0xffffffff) offset = u64(cd, q);
      }
      e += 4 + len;
    }
    if (flags & 1) throw new Error('Password-protected ZIP files are not supported.');
    entries.push({ name, method, csize, usize, offset });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

async function readZipEntry(zip, en) {
  const head = new DataView(await zip.slice(en.offset, en.offset + 30).arrayBuffer());
  if (head.getUint32(0, true) !== 0x04034b50) throw new Error('Corrupt ZIP (bad file header).');
  const start = en.offset + 30 + head.getUint16(26, true) + head.getUint16(28, true);
  const data = zip.slice(start, start + en.csize);
  if (en.method === 0) return data;
  if (en.method === 8) {
    if (typeof DecompressionStream === 'undefined') throw new Error('This browser cannot unzip files. Use a newer browser or a CHD/CSO file.');
    return new Response(data.stream().pipeThrough(new DecompressionStream('deflate-raw'))).blob();
  }
  throw new Error(`Unsupported ZIP compression (method ${en.method}). Re-zip it with normal "deflate" compression, or use CHD/CSO.`);
}

async function extractGameZip(blob) {
  const out = [];
  for (const en of await listZip(blob)) {
    if (en.name.endsWith('/') || /(^|\/)(__MACOSX\/|\._)/.test(en.name)) continue;
    const name = en.name.split('/').pop();
    if (!GAME_EXT.includes(ext(name)) && !splitPart(name)) continue;
    out.push({ name, blob: await readZipEntry(blob, en) });
  }
  return out;
}

// ---------- Util ----------
function isTouch() {
  return matchMedia('(pointer: coarse)').matches || navigator.maxTouchPoints > 0;
}
function localStorageGet(key) {
  try {
    return localStorage.getItem(`play-2-tst:${key}`);
  } catch {
    return null;
  }
}
function localStorageSet(key, value) {
  try {
    localStorage.setItem(`play-2-tst:${key}`, value);
  } catch {
    // ignore
  }
}
function sessionStorageSet(key, value) {
  try {
    sessionStorage.setItem(`play-2:${key}`, value);
  } catch {
    // ignore
  }
}
function sessionStorageTake(key) {
  try {
    const v = sessionStorage.getItem(`play-2:${key}`);
    sessionStorage.removeItem(`play-2:${key}`);
    return v;
  } catch {
    return null;
  }
}


// ---------- Messages ----------
let toastTimer = 0;
function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.hidden = true), 3500);
}

// ---------- The emulator page (parent) ----------
const host = () => window.parent?.PCSX2WebLibrary ?? null;
const hostExtras = () => window.parent?.P2Host ?? null;

// Starts a game: the disc file goes to the emulator page, which opens it and boots it.
// PCSX2 reads one file per disc (.iso, .bin, .img, .chd, .cso, .zso, .gz).
async function start(files, libraryId, known) {
  hideError('#setupError');
  const main = files[0];
  if (!main) return;
  const problem = gameProblem(files);
  if (problem) return showError('#setupError', problem);
  const lib = host();
  if (!lib) return showError('#setupError', 'The emulator page is not loaded around this panel. Open index.html (not extras/panel.html).');
  const why = lib.blocked();
  if (why) {
    if (!lib.bios().ok) {
      setTab('settings');
      showError('#biosError', 'Add your PS2 BIOS first (below): this emulator needs a real BIOS.');
    }
    return showError('#setupError', why);
  }
  const bootFile = main.name.toLowerCase().endsWith('.cue') ? files.find((f) => ['bin', 'img', 'iso'].includes(ext(f.name))) : main;
  const blob = bootFile.blob ?? bootFile;
  const file = blob instanceof File && blob.name === bootFile.name ? blob : new File([blob], bootFile.name);
  // Close the TabStationToo disc library dialog if it is open: our panel replaces it.
  hostExtras()?.closeLibrary?.();
  lib.insert(file, null, false);
  hostExtras()?.close?.();

  const info = known?.region || known?.serial ? known : await region.detectGame(files).catch(() => ({}));
  const meta = { region: info.region ?? null, serial: info.serial ?? null, videoMode: info.videoMode ?? null };
  if (libraryId) updateLibraryEntry(libraryId, { lastPlayed: Date.now(), ...meta });
  else if ($('#saveToLibrary').checked) saveToLibrary(files, meta);
}

// ---------- PS2 BIOS (required by PCSX2) ----------
// Kept in this browser (key 'bioses'), several allowed; the one in use is handed to the emulator page,
// which checks it and remembers it too.
const loadBioses = async () => (await store.get('bioses')) ?? [];

function biosInfo(u8) {
  // ROMDIR: 16-byte entries (name[10], extinfo size u16, size u32), starting with RESET then ROMDIR.
  const at = (p, name) => [...name.padEnd(10, '\0')].every((c, i) => u8[p + i] === c.charCodeAt(0));
  let dir = -1;
  for (let p = 0; p + 32 <= Math.min(u8.length, 0x100000); p += 16) {
    if (at(p, 'RESET') && at(p + 16, 'ROMDIR')) {
      dir = p;
      break;
    }
  }
  if (dir < 0) throw new Error("This doesn't look like a PS2 BIOS (no ROM directory). Use the 4 MB BIOS dump of a PS2, not a PS1 BIOS.");
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  let off = 0;
  let romver = '';
  for (let p = dir; p + 16 <= u8.length && u8[p]; p += 16) {
    let name = '';
    for (let i = 0; i < 10 && u8[p + i]; i++) name += String.fromCharCode(u8[p + i]);
    const size = dv.getUint32(p + 12, true);
    if (name === 'ROMVER') romver = new TextDecoder().decode(u8.subarray(off, off + size)).trim();
    off += (size + 15) & ~15;
  }
  if (!romver) throw new Error("This PS2 BIOS has no ROMVER entry, so PCSX2 won't accept it.");
  const REG = { J: 'Japan', A: 'USA', E: 'Europe', H: 'Asia', C: 'China', T: 'TOOL' };
  const label = /^\d{4}/.test(romver) ? `v${+romver.slice(0, 2)}.${romver.slice(2, 4)}${REG[romver[4]] ? ' ' + REG[romver[4]] : ''}` : romver;
  return { romver, label };
}

async function addBios(blob, name, use) {
  if (blob.size > 16 << 20) throw new Error('This file is too big for a PS2 BIOS (they are 4 MB).');
  const info = biosInfo(new Uint8Array(await blob.arrayBuffer()));
  const list = (await loadBioses()).filter((b) => b.name !== name);
  await store.set('bioses', [{ name, blob, size: blob.size, label: info.label, time: Date.now() }, ...list]);
  if (use) await useBios(name);
  toast(`BIOS added: ${info.label}`);
  return info;
}

async function useBios(name) {
  const b = (await loadBioses()).find((x) => x.name === name);
  const lib = host();
  if (!b || !lib) return;
  localStorageSet('bios', name);
  lib.takeBios(new File([b.blob], b.name));
  setTimeout(renderBiosList, 600);
}

async function renderBiosList() {
  const list = await loadBioses();
  const current = host()?.bios?.() ?? { ok: false, name: '' };
  setPill('#biosStatus', current.ok ? current.name : 'Needed', current.ok);
  $('#biosList').replaceChildren(
    ...list.map((b) => {
      const li = document.createElement('li');
      const name = document.createElement('span');
      name.textContent = `${b.name} · ${b.label}`;
      const act = document.createElement('span');
      act.className = 'row nowrap';
      if (current.name === b.name) {
        const tag = document.createElement('span');
        tag.className = 'pill ok';
        tag.textContent = 'In use';
        act.append(tag);
      } else {
        const use = document.createElement('button');
        use.type = 'button';
        use.className = 'btn small';
        use.dataset.use = b.name;
        use.textContent = 'Use';
        act.append(use);
      }
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'btn small ghost danger';
      del.dataset.forget = b.name;
      del.textContent = '✕';
      del.setAttribute('aria-label', `Remove ${b.name}`);
      act.append(del);
      li.append(name, act);
      return li;
    }),
  );
}

$('#biosInput').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  hideError('#biosError');
  try {
    await addBios(file, file.name, true);
  } catch (err) {
    showError('#biosError', err?.name === 'QuotaExceededError' ? 'Browser storage is full.' : err?.message || String(err));
  }
  renderBiosList();
});
$('#biosList').addEventListener('click', async (e) => {
  const use = e.target.closest('[data-use]')?.dataset.use;
  if (use) {
    hideError('#biosError');
    const why = host()?.status?.().view;
    if (why === 'running' || why === 'starting') return showError('#biosError', 'Stop the game first (Reset on the console) to change the BIOS.');
    return useBios(use);
  }
  const forget = e.target.closest('[data-forget]')?.dataset.forget;
  if (forget) {
    await store.set('bioses', (await loadBioses()).filter((b) => b.name !== forget));
    renderBiosList();
  }
});
$('#biosFromGh').addEventListener('click', () => {
  setTab('github');
  $('#ghRepo').focus();
});

// ---------- Controls (touch and keyboard layout, kept by the emulator page) ----------
function renderControls() {
  const x = hostExtras();
  $('#touchMode').value = x?.touchMode?.() ?? 'auto';
  $('#keyPreset').value = x?.keyPreset?.() ?? 'default';
}
$('#touchMode').addEventListener('change', (e) => hostExtras()?.setTouchMode?.(e.target.value));
$('#keyPreset').addEventListener('change', (e) => hostExtras()?.setKeyPreset?.(e.target.value));

$('#closePanel').addEventListener('click', () => hostExtras()?.close?.());

// Test hook (automated browser tests).
window.__p2tst = { state, findGames, biosInfo, addBios, loadBioses };

// ---------- Init ----------
(async () => {
  state.token = (await store.get('ghToken')) || '';
  const savedProxy = await store.get('dlProxy'); // undefined = never changed -> default
  state.proxy = savedProxy === undefined ? DEFAULT_PROXY : savedProxy;
  renderToken();
  renderProxy();
  renderGame();
  renderControls();
  $('#ghRepo').value = (await store.get('lastRepo2')) || DEFAULT_GAME_REPO;
  setTab('games');
  renderLibrary();
  // The emulator page forgets nothing, but make sure it has the BIOS chosen here last time.
  const wanted = localStorageGet('bios');
  const tryBios = async () => {
    const lib = host();
    if (!lib) return;
    const cur = lib.bios();
    if (!cur.ok && !cur.reading && wanted && (await loadBioses()).some((b) => b.name === wanted)) await useBios(wanted);
    renderBiosList();
    if (!cur.ok && !wanted) {
      $('#biosNeeded').hidden = false;
    }
  };
  setTimeout(tryBios, 800);
  setInterval(() => {
    const ok = host()?.bios?.().ok;
    $('#biosNeeded').hidden = ok !== false;
  }, 1500);
})();
