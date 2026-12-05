// Play-2: a PS2 emulator in the browser.
// Emulator: Play! (https://github.com/jpd002/Play-, BSD 2-Clause), compiled to WebAssembly as
// Play.js + Play.wasm. This build adds pause/resume, save states and base-path bindings
// (see play-js-hooks.patch).
import * as store from './store.js';
import * as region from './region.js';

const $ = (sel) => document.querySelector(sel);

// File types Play! can boot from a single file. (.cue is accepted when it points to one .bin.)
const DISC_EXT = ['iso', 'cso', 'chd', 'isz', 'bin', 'img'];
const MAIN_EXT = ['cue', 'iso', 'cso', 'chd', 'isz', 'img', 'bin', 'elf'];
const GAME_EXT = ['cue', 'iso', 'cso', 'chd', 'isz', 'img', 'bin', 'elf']; // what we keep from a ZIP
const SINGLE_EXT = ['iso', 'cso', 'chd', 'isz', 'img', 'elf']; // one file = one game
const UNSUPPORTED_ARCHIVES = ['7z', 'rar', 'gz', 'xz', 'tgz', 'tar', 'bz2', 'zst'];

// PS2 button -> KeyboardEvent.code that Play! is bound to (Source/ui_js/Main.cpp).
// Touch controls and gamepads send these codes to the emulator's canvas.
const KEYMAP = {
  up: 'ArrowUp',
  down: 'ArrowDown',
  left: 'ArrowLeft',
  right: 'ArrowRight',
  cross: 'KeyZ',
  circle: 'KeyX',
  square: 'KeyA',
  triangle: 'KeyS',
  l1: 'Digit1',
  l2: 'Digit2',
  l3: 'Digit3',
  r1: 'Digit8',
  r2: 'Digit9',
  r3: 'Digit0',
  start: 'Enter',
  select: 'Backspace',
  'l-left': 'KeyF',
  'l-right': 'KeyH',
  'l-up': 'KeyT',
  'l-down': 'KeyG',
  'r-left': 'KeyJ',
  'r-right': 'KeyL',
  'r-up': 'KeyI',
  'r-down': 'KeyK',
};

const state = {
  game: [], // File[], main file first
  gameInfo: null, // region info of the game chosen from this device
  module: null, // the Play! WebAssembly module (one per page load)
  running: false,
  boot: null, // () => void, boots the current game again (used by Reset)
  gameKey: '',
  paused: false,
  mcTimer: 0,
  fpsTimer: 0,
  wakeLock: null,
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

// ---------- Gamepad guard ----------
// If the page is embedded somewhere that blocks the Gamepad API (Permissions-Policy),
// navigator.getGamepads() throws. Return "no gamepads" instead of crashing.
if (navigator.getGamepads) {
  const original = navigator.getGamepads.bind(navigator);
  navigator.getGamepads = () => {
    try {
      return original();
    } catch {
      return [];
    }
  };
}

// ---------- Audio on iOS/Android ----------
// An AudioContext created after an async step can stay "suspended".
// Keep every instance and wake them up when the screen is touched or a key is pressed.
const audioContexts = [];
for (const name of ['AudioContext', 'webkitAudioContext']) {
  const Base = window[name];
  if (!Base) continue;
  window[name] = class extends Base {
    constructor(...args) {
      super(...args);
      audioContexts.push(this);
    }
  };
}
const wakeAudio = () => audioContexts.forEach((ctx) => ctx.state === 'suspended' && ctx.resume());
document.addEventListener('pointerdown', wakeAudio, true);
document.addEventListener('keydown', wakeAudio, true);

// ---------- Browser checks ----------
// The fast engine (Play.js) needs SharedArrayBuffer, i.e. a cross-origin isolated page. Pages that
// can't be isolated (inside the chat's multi-file loader, school filters blocking the service
// worker…) use the single-thread engine (Play-st.js) instead.
const threadsAvailable = () => window.crossOriginIsolated === true && typeof SharedArrayBuffer === 'function';

// Play! runs on several threads, which needs SharedArrayBuffer, which needs a
// "cross-origin isolated" page (COOP/COEP headers, added by coi-serviceworker.js on GitHub Pages).
function environment() {
  let webgl2 = false;
  try {
    webgl2 = Boolean(document.createElement('canvas').getContext('webgl2'));
  } catch {
    // ignore
  }
  let wasm = typeof WebAssembly === 'object';
  const framed = window.top !== window.self;
  const checks = [
    {
      ok: wasm,
      text: 'WebAssembly',
      help: 'This browser cannot run WebAssembly. Use a recent Chrome, Edge, Firefox or Safari.',
    },
    {
      // Without it Play-2 uses its single-thread engine (Play-st.js), which works anywhere but is slower.
      ok: true,
      warn: !threadsAvailable(),
      text: threadsAvailable() ? 'Multi-threading (fast engine)' : 'No multi-threading here: using the single-thread engine (slower)',
      help:
        'Games still run, but everything happens on one processor core, so they are slower than in a ' +
        'cross-origin isolated page (Play-2 in its own tab on GitHub Pages, or in a frame on desktop Chrome/Edge 137+).',
    },
    { ok: webgl2, text: 'WebGL 2 graphics', help: 'WebGL 2 is off or not supported. Enable hardware acceleration or try another browser.' },
  ];
  return { ready: checks.every((c) => c.ok), checks };
}

function renderChecks(ul) {
  const env = environment();
  ul.replaceChildren(
    ...env.checks.map((c) => {
      const li = document.createElement('li');
      li.className = !c.ok ? 'bad' : c.warn ? 'warn' : 'ok';
      li.textContent = c.text;
      if (!c.ok || c.warn) {
        const small = document.createElement('small');
        small.textContent = c.help;
        li.append(small);
      }
      return li;
    }),
  );
  const extra = document.createElement('li');
  extra.className = isTouch() ? 'warn' : 'ok';
  extra.textContent = isTouch()
    ? 'Phones and tablets work, but PS2 emulation is heavy: expect many games to run slowly.'
    : 'Desktop browser';
  ul.append(extra);
  return env;
}

function renderEnv() {
  const env = renderChecks($('#frChecks'));
  renderChecks($('#envList'));
  setPill('#frCheckStatus', env.ready ? 'Ready' : 'Problem found', env.ready);
  if (!env.ready) {
    const bad = env.checks.filter((c) => !c.ok);
    showError('#envError', `This browser can't start the emulator yet: ${bad.map((c) => `${c.text}. ${c.help}`).join(' ')}`);
  } else hideError('#envError');
  return env;
}

// ---------- Screens and tabs ----------
function showScreen(name) {
  $('#firstRun').hidden = name !== 'firstRun';
  $('#setup').hidden = name !== 'setup';
}

function setTab(name) {
  for (const b of document.querySelectorAll('.tab')) b.setAttribute('aria-selected', String(b.dataset.tab === name));
  for (const p of document.querySelectorAll('[data-panel]')) p.hidden = p.dataset.panel !== name;
  if (name === 'github') refreshInstalledMarks();
  if (name === 'settings') renderMemcards();
}
$('.tabs').addEventListener('click', (e) => {
  const tab = e.target.closest('[data-tab]');
  if (tab) setTab(tab.dataset.tab);
});

// ---------- First run ----------
async function finishFirstRun(tab = 'games') {
  await store.set('setupDone', true).catch(() => {});
  showScreen('setup');
  setTab(tab);
}
$('#frContinue').addEventListener('click', () => finishFirstRun('games'));
$('#frFromGh').addEventListener('click', async () => {
  await finishFirstRun('github');
  $('#ghRepo').focus();
});
$('#frAddGame').addEventListener('click', () => $('#frGameInput').click());
$('#frGameInput').addEventListener('change', async (e) => {
  const files = [...e.target.files];
  e.target.value = '';
  await finishFirstRun('games');
  pickGameFiles(files);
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
  if (!main) return 'No PS2 game files recognized. Choose .iso, .cso, .chd, .isz, .bin or .elf.';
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
    return 'Region not detected (compressed .chd/.isz images and .elf files can only be recognised by a region tag in the file name).';
  }
  const bits = [];
  if (info.region) bits.push(`Region: ${region.REGION_LABEL[info.region]}`);
  if (info.serial) bits.push(info.serial);
  if (info.videoMode) bits.push(`${info.videoMode} video`);
  let text = bits.join(' · ') + '.';
  if (info.platform === 'PS1') text += ' This looks like a PS1 disc: Play! only runs PS2 games, so use Play-1 for it.';
  else if (info.region === 'PAL' || info.videoMode === 'PAL') text += ' PAL games run at 50 Hz, a bit slower than NTSC versions.';
  text += ' The built-in BIOS runs every region, no BIOS file needed (an optional BIOS of your own can be added in Settings).';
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

// ---------- The emulator (Play! WebAssembly) ----------
const playUrl = (path) => new URL(path, document.baseURI).href;

// Disc reads come from C++ through Module.discImageDevice (same interface as Play!'s own web UI).
// Reads are served straight from the Blob, so a game stored in IndexedDB is never copied into memory.
class DiscImageDevice {
  constructor(module, sync) {
    this.module = module;
    this.sync = sync; // single-thread engine: C++ waits for the data inside the same call
    this.file = null;
    this.url = null;
    this.cache = new Map();
    this.done = false;
  }
  read(dstPtr, offset, size) {
    if (!this.file) throw new Error('No disc image set.');
    if (this.sync) {
      try {
        this.readSync(dstPtr, offset, size);
      } catch (err) {
        console.error('Disc read failed', err);
      }
      this.done = true;
      return;
    }
    this.done = false;
    this.file
      .slice(offset, offset + size)
      .arrayBuffer()
      .then((buf) => {
        this.module.HEAPU8.set(new Uint8Array(buf), dstPtr);
        this.done = true;
      })
      .catch((err) => {
        console.error('Disc read failed', err);
        this.done = true;
      });
  }
  // Synchronous read straight from the Blob (stored file), 256 KB blocks, last 32 blocks kept.
  readSync(dstPtr, offset, size) {
    const BLOCK = 256 * 1024;
    let done = 0;
    while (done < size) {
      const p = offset + done;
      const i = Math.floor(p / BLOCK);
      const from = p - i * BLOCK;
      const block = this.block(i, BLOCK);
      const n = Math.min(size - done, block.length - from);
      if (n <= 0) break; // past the end of the image
      this.module.HEAPU8.set(block.subarray(from, from + n), dstPtr + done);
      done += n;
    }
  }
  block(i, BLOCK) {
    let b = this.cache.get(i);
    if (b) {
      this.cache.delete(i);
      this.cache.set(i, b);
      return b;
    }
    const start = i * BLOCK;
    const end = Math.min(this.file.size, start + BLOCK) - 1;
    if (end < start) return new Uint8Array(0);
    const x = new XMLHttpRequest();
    x.open('GET', this.url, false); // synchronous on purpose
    x.overrideMimeType('text/plain; charset=x-user-defined');
    x.setRequestHeader('Range', `bytes=${start}-${end}`);
    x.send();
    const t = x.responseText;
    if (x.status !== 206 || t.length !== end - start + 1) throw new Error(`HTTP ${x.status}`);
    b = new Uint8Array(t.length);
    for (let k = 0; k < t.length; k++) b[k] = t.charCodeAt(k) & 255;
    this.cache.set(i, b);
    if (this.cache.size > 32) this.cache.delete(this.cache.keys().next().value);
    return b;
  }
  getFileSize() {
    if (!this.file) throw new Error('No disc image set.');
    return this.file.size;
  }
  isDone() {
    return this.done;
  }
  setFile(file) {
    if (this.url) URL.revokeObjectURL(this.url);
    this.file = file;
    this.cache.clear();
    this.url = this.sync ? URL.createObjectURL(file) : null;
  }
}

async function loadEmulator() {
  if (state.module) return state.module;
  const threaded = threadsAvailable();
  const script = threaded ? 'Play.js' : 'Play-st.js';
  const { default: Play } = await import(playUrl(script));
  // The fast engine starts helper threads from Play.js. Browsers only allow that from the page's own
  // site, so when the files come from elsewhere (e.g. jsDelivr through the chat's loader, inside a
  // chat page that is itself cross-origin isolated) the script is handed over as a Blob instead.
  let mainScript = playUrl('Play.js');
  if (threaded && new URL(mainScript).origin !== location.origin) {
    mainScript = new Blob([await (await fetch(mainScript)).text()], { type: 'text/javascript' });
  }
  const module = await Play({
    locateFile: (path) => playUrl(!threaded && path === 'Play.wasm' ? 'Play-st.wasm' : path),
    ...(threaded ? { mainScriptUrlOrBlob: mainScript } : {}),
    print: (t) => {
      console.log('[Play!]', t);
      onPlayMessage(t);
      // Play! reports boot problems only on its console; show them to the player too.
      if (/^Failed to start/.test(t)) {
        $('#loading').hidden = false;
        $('#loadingText').textContent = `${t} Check that this is a working PS2 disc image (menu ☰ → Exit to go back).`;
        $('.spinner').hidden = true;
      }
    },
    printErr: (t) => console.warn('[Play!]', t),
  });
  module.FS.mkdir('/work');
  module.discImageDevice = new DiscImageDevice(module, !threaded);
  module.ccall('initVm', '', [], []);
  module.singleThread = !threaded;
  if (!threaded) startFrameLoop(module);
  applyEeSpeed(module);
  applyFrameSkip(module);
  applyFbWriteback(module);
  applyDebug(module);
  state.module = module;
  return module;
}

// Single-thread engine: the page runs the emulator one frame at a time, paced to ~60 frames per
// second (it can't keep its own thread running in the background).
// ---------- PS2 BIOS (optional) ----------
// Play! can't boot a real BIOS: its PS2 kernel and its main IOP drivers (pads, memory cards, disc) are
// built in (HLE). What a real BIOS adds is the rest of its rom0: files (IOP driver modules such as
// LIBSD or MODHSYN, plus ROMVER), which some games load by name. Play! reads rom0: from a folder, so
// the BIOS is unpacked into that folder before the game starts.
function parseBios(u8) {
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const isEntry = (p, name) => {
    for (let i = 0; i < 10; i++) if (u8[p + i] !== (i < name.length ? name.charCodeAt(i) : 0)) return false;
    return true;
  };
  let dir = -1;
  for (let p = 0; p + 32 <= Math.min(u8.length, 0x100000); p += 16) {
    if (isEntry(p, 'RESET') && isEntry(p + 16, 'ROMDIR')) {
      dir = p;
      break;
    }
  }
  if (dir < 0) throw new Error("This doesn't look like a PS2 BIOS (no ROMDIR found). Use the 4 MB BIOS dump of a PS2, not a PS1 BIOS.");
  const files = [];
  let off = 0;
  for (let p = dir; p + 16 <= u8.length; p += 16) {
    if (u8[p] === 0) break;
    let name = '';
    for (let i = 0; i < 10 && u8[p + i]; i++) name += String.fromCharCode(u8[p + i]);
    const size = dv.getUint32(p + 12, true);
    if (off + size > u8.length) break;
    if (name !== '-' && /^[\w.-]+$/.test(name)) files.push({ name, data: u8.subarray(off, off + size) });
    off += (size + 15) & ~15;
  }
  const romverFile = files.find((f) => f.name === 'ROMVER');
  const romver = romverFile ? new TextDecoder().decode(romverFile.data).trim() : '';
  const REG = { J: 'Japan', A: 'USA', E: 'Europe', H: 'Asia', C: 'China', T: 'TOOL' };
  const label = /^\d{4}/.test(romver) ? `v${+romver.slice(0, 2)}.${romver.slice(2, 4)}${REG[romver[4]] ? ' ' + REG[romver[4]] : ''}` : '';
  const modules = files.filter((f) => !['RESET', 'ROMDIR', 'EXTINFO', 'ROMVER'].includes(f.name)).length;
  if (modules < 5) throw new Error("This doesn't look like a complete PS2 BIOS (too few files inside).");
  return { files, romver, label, modules };
}

async function setBios(blob, name) {
  const info = parseBios(new Uint8Array(await blob.arrayBuffer()));
  await store.set('ps2bios', { name, blob, size: blob.size, label: info.label, modules: info.modules, time: Date.now() });
  return info;
}

async function renderBios() {
  const saved = await store.get('ps2bios').catch(() => null);
  const on = localStorageGet('biosOn') !== '0';
  $('#biosOn').checked = on;
  $('#biosRemove').hidden = !saved;
  if (saved) setPill('#biosStatus', `${saved.label || saved.name}${on ? '' : ' (off)'}`, on);
  else setPill('#biosStatus', 'Built-in');
}

// Unpacks the stored BIOS into Play!'s rom0: folder. Returns its info, or null when none is used.
async function installBios(module) {
  if (localStorageGet('biosOn') === '0') return null;
  const saved = await store.get('ps2bios').catch(() => null);
  if (!saved || !module.rom0Path) return null;
  const info = parseBios(new Uint8Array(await saved.blob.arrayBuffer()));
  const dir = module.rom0Path();
  module.FS.mkdirTree(dir);
  for (const f of info.files) module.FS.writeFile(`${dir}/${f.name}`, f.data);
  return { ...info, name: saved.name };
}

$('#biosInput').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  hideError('#biosError');
  try {
    if (file.size > 16 * 1024 * 1024) throw new Error('This file is too big for a PS2 BIOS (they are 4 MB).');
    const info = await setBios(file, file.name);
    toast(`BIOS added${info.label ? ` (${info.label})` : ''}: ${info.modules} drivers`);
  } catch (err) {
    showError('#biosError', err?.name === 'QuotaExceededError' ? 'Browser storage is full.' : err?.message || String(err));
  }
  renderBios();
});
$('#biosRemove').addEventListener('click', async () => {
  await store.del('ps2bios').catch(() => {});
  renderBios();
});
$('#biosOn').addEventListener('change', (e) => {
  localStorageSet('biosOn', e.target.checked ? '1' : '0');
  renderBios();
});

// Play! prints "[play2] missing module: rom0:XXX" when a game asks for a BIOS driver it doesn't have.
function onPlayMessage(t) {
  const m = /^\[play2\] missing module: (\S+)/.exec(t);
  if (!m) return;
  state.missing = state.missing ?? new Set();
  if (state.missing.has(m[1])) return;
  state.missing.add(m[1]);
  if (!/^rom0:/i.test(m[1])) return;
  toast(state.bios ? `The game asked for ${m[1]}, which isn't in your BIOS either.` : `The game asked for ${m[1]} from a real PS2 BIOS. Add your BIOS in Settings, then restart the game.`);
}

// ---------- Performance ----------
const eeSpeed = () => Number(localStorageGet('eeSpeed')) || 100;
function applyEeSpeed(module = state.module) {
  module?.setEeSpeed?.(eeSpeed());
}
$('#eeSpeed').value = String(eeSpeed());
$('#eeSpeed').addEventListener('change', (e) => {
  localStorageSet('eeSpeed', e.target.value);
  applyEeSpeed();
  if (state.module) toast(`PS2 CPU speed ${e.target.value}%`);
});

const frameSkip = () => Number(localStorageGet('frameSkip')) || 0;
function applyFrameSkip(module = state.module) {
  module?.setFrameSkip?.(frameSkip());
}
$('#frameSkip').value = String(frameSkip());
$('#frameSkip').addEventListener('change', (e) => {
  localStorageSet('frameSkip', e.target.value);
  applyFrameSkip();
  if (state.module) toast(e.target.value === '0' ? 'Frame skip off' : `Drawing every ${e.target.value === '1' ? '2nd' : '3rd'} frame`);
});

// ---------- Compatibility ----------
const fbWriteback = () => localStorageGet('fbWriteback') !== 'off';
function applyFbWriteback(module = state.module) {
  module?.setFbWriteback?.(fbWriteback());
}
$('#fbWriteback').checked = fbWriteback();
$('#fbWriteback').addEventListener('change', (e) => {
  localStorageSet('fbWriteback', e.target.checked ? 'on' : 'off');
  applyFbWriteback();
  if (state.module) toast(`Accurate render-to-texture ${e.target.checked ? 'on' : 'off'}`);
});

// ---------- Debug mode ----------
// Records emulator warnings, GS / IPU counters and CPU positions (for freezes) inside the engine,
// shows a small overlay, and builds a text report the user can copy and send.
const debugOn = () => localStorageGet('dbgOn') === '1';
const gsOptions = () => ($('#gsNoTexCache').checked ? 1 : 0) | ($('#gsNoFbTex').checked ? 2 : 0) | ($('#gsNoFastPath').checked ? 4 : 0);
const debug = { log: [], cpu: [], freezes: [], timer: 0, startedAt: 0, frozenFor: 0 };
function applyDebug(module = state.module) {
  if (!module?.setDebugLog) return;
  module.setDebugLog(debugOn(), $('#dbgPrints').checked, $('#dbgFilter').value.replace(/\s+/g, ''));
  module.setGsOptions(gsOptions());
  clearInterval(debug.timer);
  $('#dbgHud').hidden = !debugOn();
  if (debugOn()) {
    debug.startedAt ||= Date.now();
    debug.timer = setInterval(debugTick, 1000);
  }
  updateMenuLabels?.();
}
function debugTick() {
  const m = state.module;
  if (!m || !state.running) return;
  const text = m.takeDebugLog();
  if (text) {
    debug.log.push(...text.trimEnd().split('\n'));
    if (debug.log.length > 3000) debug.log.splice(0, debug.log.length - 3000);
  }
  const cpu = m.cpuState();
  const t = ((Date.now() - debug.startedAt) / 1000).toFixed(0);
  debug.cpu.push(`${t}s fps=${state.lastFps ?? '?'} ${cpu}`);
  if (debug.cpu.length > 60) debug.cpu.shift();
  // Freeze watchdog: no new frames for 3 s while not paused.
  if (!state.paused && state.lastFps === 0) {
    debug.frozenFor++;
    if (debug.frozenFor === 3) {
      debug.freezes.push(`${t}s: no frames for 3 s. CPU samples:\n  ${debug.cpu.slice(-5).join('\n  ')}`);
      console.warn('[play2-debug] possible freeze', cpu);
    }
  } else {
    debug.frozenFor = 0;
  }
  const counters = parseSummary(m.debugSummary());
  const warns = debug.log.filter((l) => l.startsWith('W ')).slice(-6);
  $('#dbgHud').textContent = [
    `fps ${state.lastFps ?? '?'}  ${cpu}${debug.frozenFor >= 3 ? '  ⚠ FROZEN?' : ''}`,
    ...counters.top.slice(0, 8).map((c) => `${String(c.count).padStart(7)}  ${c.text}`),
    ...(warns.length ? ['-- warnings --', ...warns.map((w) => w.slice(2, 110))] : []),
  ].join('\n');
}
function parseSummary(text) {
  const out = { warnings: [], counters: [], top: [] };
  let section = '';
  for (const line of text.split('\n')) {
    if (line.startsWith('#')) { section = line.slice(1); continue; }
    if (!line) continue;
    const [count, ...rest] = line.split('\t');
    const item = { count: Number(count), text: rest.join(' ').replace(/\s+/g, ' ').trim() };
    (section === 'warnings' ? out.warnings : out.counters).push(item);
  }
  out.top = [...out.counters].sort((a, b) => b.count - a.count);
  return out;
}
function debugReport() {
  const m = state.module;
  if (m && state.running) debugTick();
  const sum = m?.debugSummary ? parseSummary(m.debugSummary()) : { warnings: [], counters: [] };
  return [
    `Play-2 debug report, ${new Date().toISOString()}`,
    `game: ${state.gameKey || '-'}  engine: ${m?.singleThread ? 'single-thread' : 'multi-thread'}  bios: ${state.bios?.label || (state.bios ? 'yes' : 'built-in HLE')}`,
    `settings: cpu ${eeSpeed()}%  frame skip ${frameSkip()}  write-back ${fbWriteback() ? 'on' : 'off'}  gs options ${gsOptions()}  detailed log ${$('#dbgPrints').checked ? $('#dbgFilter').value : 'off'}`,
    `browser: ${navigator.userAgent}`,
    `recording for ${((Date.now() - debug.startedAt) / 1000).toFixed(0)} s`,
    '',
    '== possible freezes ==',
    ...(debug.freezes.length ? debug.freezes : ['none']),
    '',
    '== emulator warnings (count, part, message) ==',
    ...(sum.warnings.length ? sum.warnings.map((w) => `${w.count}  ${w.text}`) : ['none']),
    '',
    '== GS / IPU counters ==',
    ...sum.counters.map((c) => `${c.count}  ${c.text}`),
    '',
    '== CPU positions, last 60 s ==',
    ...debug.cpu,
    '',
    '== last log lines ==',
    ...debug.log.slice(-400),
  ].join('\n');
}
function openDebugReport() {
  $('#dbgText').value = debugReport();
  $('#dbgReport').hidden = false;
}
$('#dbgCopy').addEventListener('click', async () => {
  const ta = $('#dbgText');
  try {
    await navigator.clipboard.writeText(ta.value);
    toast('Report copied');
  } catch {
    ta.focus();
    ta.select();
    const ok = document.execCommand?.('copy');
    toast(ok ? 'Report copied' : 'Select the text and copy it');
  }
});
$('#dbgSave').addEventListener('click', () => {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([$('#dbgText').value], { type: 'text/plain' }));
  a.download = `play2-debug-${(state.gameKey || 'game').replace(/[^\w.-]+/g, '_')}.txt`;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
});
$('#dbgClear').addEventListener('click', () => {
  state.module?.resetDebugLog?.();
  debug.log = []; debug.cpu = []; debug.freezes = []; debug.startedAt = Date.now();
  $('#dbgText').value = debugReport();
});
$('#dbgClose').addEventListener('click', () => {
  $('#dbgReport').hidden = true;
  $('#outputCanvas').focus();
});
$('#dbgOn').checked = debugOn();
$('#dbgPrints').checked = localStorageGet('dbgPrints') === '1';
$('#dbgFilter').value = localStorageGet('dbgFilter') || 'gs,ipu';
for (const [id, key] of [['gsNoTexCache', 'gsNoTexCache'], ['gsNoFbTex', 'gsNoFbTex'], ['gsNoFastPath', 'gsNoFastPath']]) $(`#${id}`).checked = localStorageGet(key) === '1';
for (const id of ['dbgOn', 'dbgPrints', 'gsNoTexCache', 'gsNoFbTex', 'gsNoFastPath']) {
  $(`#${id}`).addEventListener('change', (e) => {
    localStorageSet(id, e.target.checked ? '1' : '0');
    applyDebug();
    if (state.module) toast(`${e.target.closest('label').textContent.trim().split(/[:(]/)[0]}: ${e.target.checked ? 'on' : 'off'}`);
  });
}
$('#dbgFilter').addEventListener('change', (e) => {
  localStorageSet('dbgFilter', e.target.value);
  applyDebug();
});

// Time spent emulating (single-thread engine), visible as window.__play2.frameStats.
const frameStats = { frames: 0, ms: 0 };
function startFrameLoop(module) {
  // The game's own video rate: 50 Hz for PAL games, 60 for NTSC. Running a PAL game at 60 steps a
  // second made it 20% too fast and cost 20% more CPU.
  let FRAME_MS = 1000 / 60;
  let rateCheck = 0;
  let last = performance.now();
  let debt = 0;
  const tick = (now) => {
    requestAnimationFrame(tick);
    if (++rateCheck >= 30) {
      rateCheck = 0;
      const hz = module.getFrameRate?.();
      if (hz >= 25 && hz <= 75) FRAME_MS = 1000 / hz;
    }
    debt = Math.min(debt + (now - last), FRAME_MS * 3); // never try to catch up more than 3 frames
    last = now;
    let budget = 2; // at most 2 emulated frames per screen refresh
    while (debt >= FRAME_MS - 1 && budget-- > 0) {
      const t0 = performance.now();
      try {
        module.stepFrame();
      } catch (err) {
        console.error('[Play!] frame failed', err);
      }
      const spent = performance.now() - t0;
      frameStats.frames++;
      frameStats.ms += spent;
      debt -= FRAME_MS;
      if (spent > FRAME_MS) break; // slow device: keep the page responsive
    }
  };
  requestAnimationFrame(tick);
}

// ---------- Memory cards ----------
// Play! keeps each memory card as a folder (<base>/vfs/mc0 and mc1) in the emulator's in-memory
// file system. Its files are copied to IndexedDB (key 'memcards') and written back before a game boots.
function mcRoot(module) {
  return `${module.getBasePath()}/vfs`;
}

function walk(FS, dir, rel = '', out = []) {
  let names = [];
  try {
    names = FS.readdir(dir);
  } catch {
    return out;
  }
  for (const n of names) {
    if (n === '.' || n === '..') continue;
    const full = `${dir}/${n}`;
    const r = rel ? `${rel}/${n}` : n;
    const st = FS.stat(full);
    if (FS.isDir(st.mode)) walk(FS, full, r, out);
    else out.push({ path: r, data: FS.readFile(full) });
  }
  return out;
}

async function snapshotMemcards() {
  const m = state.module;
  if (!m) return null;
  const root = mcRoot(m);
  return [...walk(m.FS, `${root}/mc0`, 'mc0'), ...walk(m.FS, `${root}/mc1`, 'mc1')];
}

let lastMcSignature = '';
async function persistMemcards() {
  try {
    const files = await snapshotMemcards();
    if (!files) return;
    // Skip the write when nothing changed (cheap signature: paths, sizes and a sample of bytes).
    const sig = files.map((f) => `${f.path}:${f.data.length}:${f.data.reduce((h, b, i) => (i % 97 ? h : (h * 31 + b) >>> 0), 7)}`).join('|');
    if (sig === lastMcSignature) return;
    await store.set('memcards', { time: Date.now(), files: files.map((f) => ({ path: f.path, blob: new Blob([f.data]) })) });
    lastMcSignature = sig;
  } catch (err) {
    console.warn('Could not save the memory cards', err);
  }
}

async function restoreMemcards(module) {
  const saved = await store.get('memcards');
  const root = mcRoot(module);
  for (const card of ['mc0', 'mc1']) module.FS.mkdirTree(`${root}/${card}`);
  if (!saved?.files?.length) return;
  for (const f of saved.files) {
    const full = `${root}/${f.path}`;
    module.FS.mkdirTree(full.slice(0, full.lastIndexOf('/')));
    module.FS.writeFile(full, new Uint8Array(await f.blob.arrayBuffer()));
  }
}

async function renderMemcards() {
  const saved = await store.get('memcards');
  const files = saved?.files ?? [];
  const size = files.reduce((n, f) => n + f.blob.size, 0);
  const saves = new Set(files.map((f) => f.path.split('/').slice(0, 2).join('/')).filter((p) => p.includes('/')));
  setPill('#mcStatus', files.length ? `${saves.size} save${saves.size === 1 ? '' : 's'} · ${formatSize(size)}` : 'Empty', files.length > 0);
  $('#mcExport').disabled = !files.length;
  $('#mcClear').disabled = !files.length;
}

$('#mcExport').addEventListener('click', async () => {
  hideError('#mcError');
  if (state.module) await persistMemcards();
  const saved = await store.get('memcards');
  if (!saved?.files?.length) return;
  const zip = await makeZip(saved.files.map((f) => ({ name: f.path, blob: f.blob })));
  const a = document.createElement('a');
  a.href = URL.createObjectURL(zip);
  a.download = `play-2-memory-cards-${new Date().toISOString().slice(0, 10)}.zip`;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
});

$('#mcImport').addEventListener('change', async (e) => {
  hideError('#mcError');
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  try {
    const out = [];
    for (const en of await listZip(file)) {
      if (en.name.endsWith('/') || !/^mc[01]\//.test(en.name) || en.name.includes('..')) continue;
      out.push({ path: en.name, blob: await readZipEntry(file, en) });
    }
    if (!out.length) throw new Error('No memory card files (mc0/… or mc1/…) found in this ZIP. Use a ZIP exported by Play-2.');
    const had = (await store.get('memcards'))?.files?.length;
    if (had && !confirm('Replace the memory cards stored in this browser with the ones in this ZIP?')) return;
    await store.set('memcards', { time: Date.now(), files: out });
    lastMcSignature = '';
    renderMemcards();
  } catch (err) {
    showError('#mcError', err?.message || String(err));
  }
});

$('#mcClear').addEventListener('click', async () => {
  if (!confirm('Erase both memory cards? Every game save on them is lost (export them first to keep a copy).')) return;
  await store.del('memcards').catch(() => {});
  lastMcSignature = '';
  renderMemcards();
});

// ---------- Play ----------
// files: File[] (or { name, blob }) with the main file first. libraryId: set when started from the saved games list.
async function start(files, libraryId, known) {
  hideError('#setupError');
  const main = files[0];
  if (!main) return;
  const problem = gameProblem(files);
  if (problem) return showError('#setupError', problem);
  const env = renderEnv();
  if (!env.ready) {
    setTab('games');
    return showError('#setupError', $('#envError').textContent);
  }
  if (state.running) {
    // One game per page load: the WebAssembly VM can't be torn down cleanly.
    return showError('#setupError', 'Reload the page to start another game.');
  }

  const info = known?.region || known?.serial || known?.platform ? known : await region.detectGame(files);
  if (info.platform === 'PS1' && !confirm('This looks like a PS1 game. Play! only emulates the PS2, so it will most likely not start. Try anyway?')) return;

  state.gameKey = baseName(main.name);
  $('#setup').hidden = true;
  $('#player').hidden = false;
  $('#gameTitle').textContent = state.gameKey;
  $('#loading').hidden = false;
  $('#loadingText').textContent = 'Loading the PS2 emulator…';
  setPadVisible(isTouch() || localStorageGet('pad') === '1');

  let module;
  try {
    module = await loadEmulator();
    $('#loadingText').textContent = 'Starting the game…';
    await restoreMemcards(module);
    state.bios = await installBios(module).catch((err) => {
      console.error('BIOS not used:', err);
      return null;
    });
    const bootFile = bootFileOf(files);
    const blob = bootFile.blob ?? bootFile;
    const name = bootFile.name.replace(/[\\/]/g, '_');
    if (ext(name) === 'elf') {
      const path = `/work/${name}`;
      module.FS.writeFile(path, new Uint8Array(await blob.arrayBuffer()));
      state.boot = () => module.bootElf(path);
    } else {
      module.discImageDevice.setFile(blob);
      // Only the extension matters (it picks the image format); the data comes from discImageDevice.
      state.boot = () => module.bootDiscImage(`/work/${name}`);
    }
    state.boot();
  } catch (err) {
    console.error(err);
    $('#player').hidden = true;
    backToSetup();
    setTab('games');
    showError('#setupError', `Could not start the game: ${err?.message || err}`);
    return;
  }

  state.running = true;
  state.paused = false;
  updateMenuLabels();
  $('#outputCanvas').focus();
  // Hide the spinner once the first frames arrive (or after a few seconds anyway).
  waitForFrames(module).then(() => {
    if (!$('.spinner').hidden) $('#loading').hidden = true; // keep a boot error visible
  });
  state.mcTimer = setInterval(persistMemcards, 60_000);
  state.fpsTimer = setInterval(() => {
    const frames = module.getFrames();
    state.lastFps = frames;
    module.clearStats();
    $('#fps').textContent = state.paused ? 'paused' : `${frames} fps`;
  }, 1000);
  requestWakeLock();
  startGamepadLoop();
  const biosNote = state.bios ? ` · your BIOS${state.bios.label ? ` (${state.bios.label})` : ''}` : '';
  if (info.region === 'PAL' || info.videoMode === 'PAL') toast(`PAL game (50 Hz)${biosNote}`);
  else if (info.region) toast(`${info.region} game${info.serial ? ` · ${info.serial}` : ''}${biosNote}`);
  else if (biosNote) toast(`Using${biosNote.slice(2)}`);

  // Only save to the library once the game has been handed to the emulator.
  const meta = { region: info.region, serial: info.serial, videoMode: info.videoMode ?? null };
  if (libraryId) updateLibraryEntry(libraryId, { lastPlayed: Date.now(), ...meta });
  else if ($('#saveToLibrary').checked) saveToLibrary(files, meta);
}

async function waitForFrames(module) {
  module.clearStats();
  for (let i = 0; i < 100; i++) {
    await sleep(100);
    if (module.getFrames() > 0) return;
  }
}

function backToSetup() {
  $('#player').hidden = true;
  $('#setup').hidden = false;
  $('#menu').hidden = true;
  renderLibrary();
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
  const m = /^(.+\.(iso|cso|chd|bin|img|isz|zip))\.(\d{3})$/i.exec(name);
  return m ? { joined: m[1], part: Number(m[3]) } : null;
};

// Turns release assets into installable games: one file per game (iso, cso, chd, isz, bin, elf),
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

const KIND_LABEL = { iso: 'ISO', cso: 'CSO', chd: 'CHD', isz: 'ISZ', img: 'IMG', bin: 'BIN', elf: 'ELF', cuebin: 'CUE+BIN', zip: 'ZIP', bios: 'BIOS', parts: 'SPLIT', archive: 'ARCHIVE' };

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
    if (!files.length) throw new Error('No PS2 game files (.iso, .cso, .chd, .isz, .bin, .elf) were found inside this ZIP.');
    files = joinParts(files);
  }
  const ordered = orderGameFiles(files);
  if (!ordered.length) throw new Error('No PS2 game files found. Choose the .iso, .cso, .chd, .isz, .bin, .elf, the .zip, or all numbered parts.');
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
      const info = await setBios(downloaded[0].blob, downloaded[0].name);
      renderBios();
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

// ---------- ZIP writer (stored, for memory card export) ----------
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(data) {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) c = CRC_TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

async function makeZip(files) {
  const enc = new TextEncoder();
  const parts = [];
  const central = [];
  let offset = 0;
  for (const f of files) {
    const data = new Uint8Array(await f.blob.arrayBuffer());
    const name = enc.encode(f.name);
    const crc = crc32(data);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint16(8, 0, true); // stored
    local.setUint32(14, crc, true);
    local.setUint32(18, data.length, true);
    local.setUint32(22, data.length, true);
    local.setUint16(26, name.length, true);
    parts.push(local, name, data);
    const cd = new DataView(new ArrayBuffer(46));
    cd.setUint32(0, 0x02014b50, true);
    cd.setUint16(4, 20, true);
    cd.setUint16(6, 20, true);
    cd.setUint32(16, crc, true);
    cd.setUint32(20, data.length, true);
    cd.setUint32(24, data.length, true);
    cd.setUint16(28, name.length, true);
    cd.setUint32(42, offset, true);
    central.push(cd, name);
    offset += 30 + name.length + data.length;
  }
  const cdSize = central.reduce((n, x) => n + x.byteLength, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, cdSize, true);
  end.setUint32(16, offset, true);
  return new Blob([...parts, ...central, end], { type: 'application/zip' });
}

// ---------- Player ----------
// The WebAssembly VM can't be shut down and restarted cleanly, so leaving a game saves the
// memory cards and reloads the page.
async function exitGame() {
  $('#loading').hidden = false;
  $('#loadingText').textContent = 'Saving memory cards…';
  await persistMemcards();
  state.wakeLock?.release().catch(() => {});
  if (document.fullscreenElement) await document.exitFullscreen().catch(() => {});
  sessionStorageSet('afterExit', '1');
  location.reload();
}

document.addEventListener('visibilitychange', () => {
  if (!state.running) return;
  if (document.visibilityState === 'hidden') {
    releaseAll();
    persistMemcards();
  } else {
    requestWakeLock();
  }
});
window.addEventListener('pagehide', () => state.running && persistMemcards());

async function requestWakeLock() {
  try {
    state.wakeLock = await navigator.wakeLock?.request('screen');
  } catch {
    // not supported or denied, ignore
  }
}

// ---------- Save states ----------
// The patched Play! build saves/loads a state file in its in-memory file system on the emulator
// thread; stateOpStatus() reports -1 idle, 0 busy, 1 ok, 2 failed.
async function waitStateOp(module) {
  for (let i = 0; i < 600; i++) {
    const s = module.stateOpStatus();
    if (s === 1) return true;
    if (s === 2) return false;
    if (s === -1) return false;
    await sleep(50);
  }
  throw new Error('timed out');
}

async function saveState() {
  const m = state.module;
  const dir = `${m.getBasePath()}/states`;
  m.FS.mkdirTree(dir);
  const path = `${dir}/play2.st`;
  m.pauseVm();
  m.saveState(path);
  const ok = await waitStateOp(m);
  if (!state.paused) m.resumeVm();
  if (!ok) throw new Error('the emulator could not save the state');
  const blob = new Blob([m.FS.readFile(path)]);
  m.FS.unlink(path);
  await store.set(`state:${state.gameKey}`, { blob, time: Date.now() });
  await persistMemcards();
}

async function loadState() {
  const saved = await store.get(`state:${state.gameKey}`);
  if (!saved) return null;
  const m = state.module;
  const dir = `${m.getBasePath()}/states`;
  m.FS.mkdirTree(dir);
  const path = `${dir}/play2-load.st`;
  m.FS.writeFile(path, new Uint8Array(await saved.blob.arrayBuffer()));
  m.pauseVm();
  m.loadState(path);
  const ok = await waitStateOp(m);
  if (!state.paused) m.resumeVm();
  m.FS.unlink(path);
  if (!ok) throw new Error('the emulator could not load this state (it may come from another version)');
  return saved;
}

// ---------- In-game menu ----------
$('#menuBtn').addEventListener('click', () => toggleMenu());
function toggleMenu(force) {
  const menu = $('#menu');
  const open = force ?? menu.hidden;
  menu.hidden = !open;
  $('#menuBtn').setAttribute('aria-expanded', String(open));
}

$('#menu').addEventListener('click', async (e) => {
  const cmd = e.target.closest('[data-cmd]')?.dataset.cmd;
  if (!cmd || !state.module) return;
  toggleMenu(false);
  const m = state.module;
  try {
    switch (cmd) {
      case 'save':
        toast('Saving…');
        await saveState();
        toast('State saved');
        break;
      case 'load': {
        const saved = await loadState();
        toast(saved ? `State loaded (${new Date(saved.time).toLocaleTimeString()})` : 'No saved state yet');
        break;
      }
      case 'pause':
        state.paused ? m.resumeVm() : m.pauseVm();
        state.paused = !state.paused;
        break;
      case 'reset':
        await persistMemcards();
        state.boot?.();
        state.paused = false;
        toast('Game restarted');
        break;
      case 'fullscreen':
        if (document.fullscreenElement) await document.exitFullscreen();
        else await $('#player').requestFullscreen?.({ navigationUI: 'hide' });
        break;
      case 'pad':
        setPadVisible($('#player').classList.contains('pad-off'));
        localStorageSet('pad', $('#player').classList.contains('pad-off') ? '0' : '1');
        break;
      case 'debug':
        openDebugReport();
        break;
      case 'exit':
        await exitGame();
        break;
    }
  } catch (err) {
    console.error(err);
    toast(`Failed: ${err?.message || err}`);
  }
  updateMenuLabels();
  $('#outputCanvas').focus();
});

function updateMenuLabels() {
  $('[data-cmd="pause"]').textContent = state.paused ? '▶ Resume' : '⏸ Pause';
  $('[data-cmd="pad"]').textContent = $('#player').classList.contains('pad-off') ? '🎮 Show controls' : '🎮 Hide controls';
  $('[data-cmd="fullscreen"]').hidden = !document.fullscreenEnabled;
  $('[data-cmd="debug"]').hidden = !debugOn();
}

function setPadVisible(visible) {
  $('#player').classList.toggle('pad-off', !visible);
  updateMenuLabels();
}

let toastTimer = 0;
function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.hidden = true), 2600);
}

// ---------- Input: touch, gamepad and keyboard all end up as key events on the canvas ----------
// Play! listens for keydown/keyup on #outputCanvas and reads KeyboardEvent.code.
// Several sources may hold the same button, so each code is reference counted.
const held = new Map(); // source -> Set of buttons
const codeCount = new Map(); // code -> how many sources hold it

function sendKey(type, code) {
  const canvas = $('#outputCanvas');
  canvas.dispatchEvent(new KeyboardEvent(type, { code, key: code, bubbles: true, cancelable: true }));
}

function setHeld(source, buttons) {
  const before = held.get(source) ?? new Set();
  for (const b of buttons) {
    if (before.has(b)) continue;
    const code = KEYMAP[b];
    if (!code) continue;
    const n = (codeCount.get(code) ?? 0) + 1;
    codeCount.set(code, n);
    if (n === 1) sendKey('keydown', code);
  }
  for (const b of before) {
    if (buttons.has(b)) continue;
    const code = KEYMAP[b];
    if (!code) continue;
    const n = Math.max(0, (codeCount.get(code) ?? 0) - 1);
    codeCount.set(code, n);
    if (n === 0) sendKey('keyup', code);
  }
  held.set(source, new Set(buttons));
}

// Physical keyboard. Every real key press is translated through the chosen layout (arrow keys or
// WASD) into a PS2 button and sent to Play! as the key it is bound to. Real key events never reach
// Play! directly, so the layout can move keys around, and it works even when the canvas lost focus.
const KEY_LAYOUTS = {
  arrows: {
    ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right',
    KeyZ: 'cross', KeyX: 'circle', KeyA: 'square', KeyS: 'triangle',
    Digit1: 'l1', Digit2: 'l2', Digit3: 'l3', Digit8: 'r1', Digit9: 'r2', Digit0: 'r3',
    Enter: 'start', Backspace: 'select',
    KeyT: 'l-up', KeyG: 'l-down', KeyF: 'l-left', KeyH: 'l-right',
    KeyI: 'r-up', KeyK: 'r-down', KeyJ: 'r-left', KeyL: 'r-right',
  },
  // WASD moves; face buttons under the right hand (I/J/K/L), shoulders Q/E and U/O,
  // left stick on the arrow keys, right stick on the number pad.
  wasd: {
    KeyW: 'up', KeyS: 'down', KeyA: 'left', KeyD: 'right',
    KeyK: 'cross', KeyL: 'circle', KeyJ: 'square', KeyI: 'triangle',
    KeyQ: 'l1', KeyU: 'l2', KeyZ: 'l3', KeyE: 'r1', KeyO: 'r2', KeyX: 'r3',
    Enter: 'start', Backspace: 'select',
    ArrowUp: 'l-up', ArrowDown: 'l-down', ArrowLeft: 'l-left', ArrowRight: 'l-right',
    Numpad8: 'r-up', Numpad5: 'r-down', Numpad4: 'r-left', Numpad6: 'r-right',
  },
};
const KEY_HELP = {
  arrows: [['D-pad', '↑ ↓ ← →'], ['✕ / ○ / □ / △', 'Z X A S'], ['L1 / L2 / L3', '1 2 3'], ['R1 / R2 / R3', '8 9 0'], ['Left stick', 'T F G H'], ['Right stick', 'I J K L'], ['Start / Select', 'Enter Backspace']],
  wasd: [['D-pad', 'W A S D'], ['✕ / ○ / □ / △', 'K L J I'], ['L1 / L2 / L3', 'Q U Z'], ['R1 / R2 / R3', 'E O X'], ['Left stick', '↑ ↓ ← →'], ['Right stick', 'Num8 Num4 Num5 Num6'], ['Start / Select', 'Enter Backspace']],
};
let keyLayout = 'arrows';
const keysDown = new Set(); // physical codes currently held

function keyboardButtons() {
  const map = KEY_LAYOUTS[keyLayout];
  return new Set([...keysDown].map((c) => map[c]).filter(Boolean));
}

for (const type of ['keydown', 'keyup']) {
  window.addEventListener(
    type,
    (e) => {
      if (!e.isTrusted || !state.running || $('#player').hidden) return;
      if (e.target.closest?.('input, textarea, select')) return;
      const mapped = Boolean(KEY_LAYOUTS[keyLayout][e.code]);
      if (mapped) e.preventDefault();
      if (e.target === $('#outputCanvas') || mapped) e.stopImmediatePropagation(); // keep raw keys away from Play!
      if (!mapped) return;
      if (type === 'keydown') keysDown.add(e.code);
      else keysDown.delete(e.code);
      setHeld('keyboard', keyboardButtons());
    },
    true,
  );
}
window.addEventListener('blur', () => {
  keysDown.clear();
  if (state.running) setHeld('keyboard', new Set());
});

function renderKeyHelp() {
  $('#keyTable').replaceChildren(
    ...KEY_HELP[keyLayout].map(([what, keys]) => {
      const tr = document.createElement('tr');
      const a = document.createElement('td');
      a.textContent = what;
      const b = document.createElement('td');
      for (const k of keys.split(' ')) {
        const kbd = document.createElement('kbd');
        kbd.textContent = k;
        b.append(kbd, ' ');
      }
      tr.append(a, b);
      return tr;
    }),
  );
  $('#wasd').checked = keyLayout === 'wasd';
}
$('#wasd').addEventListener('change', (e) => {
  keyLayout = e.target.checked ? 'wasd' : 'arrows';
  keysDown.clear();
  renderKeyHelp();
  localStorageSet('keys', keyLayout);
});
$('#screen').addEventListener('pointerdown', () => $('#outputCanvas').focus());

// ---------- Touch controls ----------
// Every finger is tracked. A finger that starts on the D-pad or a stick stays there (direction comes
// from its position relative to the center, diagonals included). A finger on another button may
// slide to the next one, e.g. from ✕ to ○, without lifting.
const pad = $('#pad');
const dpad = $('#dpad');
const pointers = new Map(); // pointerId -> { kind, el, x, y }
let touchHeld = new Set();
// A tap shorter than a few frames can be missed by the emulator,
// so releasing a button is delayed until at least MIN_HOLD_MS has passed.
const MIN_HOLD_MS = 80;
const pressedAt = new Map(); // button -> timestamp
const releaseTimers = new Map(); // button -> timeout id
let touchOut = new Set(); // what the touch source currently reports to setHeld

function touchDown(b) {
  clearTimeout(releaseTimers.get(b));
  if (releaseTimers.delete(b)) return; // still held from the previous tap
  pressedAt.set(b, performance.now());
  touchOut.add(b);
  setHeld('touch', touchOut);
}

function touchUp(b) {
  const wait = MIN_HOLD_MS - (performance.now() - (pressedAt.get(b) ?? 0));
  const release = () => {
    releaseTimers.delete(b);
    touchOut.delete(b);
    setHeld('touch', touchOut);
  };
  if (wait > 0) releaseTimers.set(b, setTimeout(release, wait));
  else release();
}

function directions(el, x, y, dead = 0.22) {
  const r = el.getBoundingClientRect();
  const dx = (x - (r.left + r.width / 2)) / (r.width / 2);
  const dy = (y - (r.top + r.height / 2)) / (r.height / 2);
  if (Math.hypot(dx, dy) < dead) return { dirs: [], dx, dy };
  const angle = (Math.atan2(dy, dx) * 180) / Math.PI; // 0 = right, 90 = down
  const dirs = [];
  if (angle > -67.5 && angle < 67.5) dirs.push('right');
  if (angle > 112.5 || angle < -112.5) dirs.push('left');
  if (angle > 22.5 && angle < 157.5) dirs.push('down');
  if (angle < -22.5 && angle > -157.5) dirs.push('up');
  return { dirs, dx, dy };
}

function buttonsFor(p) {
  if (p.kind === 'dpad') return directions(dpad, p.x, p.y).dirs;
  if (p.kind === 'stick') {
    const side = p.el.dataset.stick;
    return directions(p.el, p.x, p.y, 0.3).dirs.map((d) => `${side}-${d}`);
  }
  const btn = document.elementFromPoint(p.x, p.y)?.closest('[data-btn]');
  return btn && pad.contains(btn) ? [btn.dataset.btn] : [];
}

function syncButtons() {
  const next = new Set();
  for (const p of pointers.values()) for (const b of buttonsFor(p)) next.add(b);

  let pressedNew = false;
  for (const b of next) {
    if (!touchHeld.has(b)) {
      touchDown(b);
      pressedNew = true;
    }
  }
  for (const b of touchHeld) if (!next.has(b)) touchUp(b);
  touchHeld = next;

  for (const el of pad.querySelectorAll('[data-btn]')) el.classList.toggle('on', touchHeld.has(el.dataset.btn));
  for (const dir of ['up', 'down', 'left', 'right']) dpad.querySelector(`.${dir}`).classList.toggle('on', touchHeld.has(dir));
  // Stick knobs follow the finger.
  for (const stick of pad.querySelectorAll('[data-stick]')) {
    const p = [...pointers.values()].find((q) => q.el === stick);
    const knob = stick.querySelector('.knob');
    if (p) {
      const { dx, dy } = directions(stick, p.x, p.y);
      const len = Math.min(1, Math.hypot(dx, dy)) / (Math.hypot(dx, dy) || 1);
      const r = stick.getBoundingClientRect().width * 0.27;
      knob.style.setProperty('--kx', `${dx * len * r}px`);
      knob.style.setProperty('--ky', `${dy * len * r}px`);
    } else {
      knob.style.setProperty('--kx', '0px');
      knob.style.setProperty('--ky', '0px');
    }
    stick.classList.toggle('on', Boolean(p));
  }
  if (pressedNew) navigator.vibrate?.(8);
}

function releaseAll() {
  pointers.clear();
  syncButtons();
  for (const source of [...held.keys()]) if (source !== 'touch') setHeld(source, new Set());
}

pad.addEventListener('pointerdown', (e) => {
  const stick = e.target.closest('[data-stick]');
  const kind = e.target.closest('[data-dpad]') ? 'dpad' : stick ? 'stick' : e.target.closest('[data-btn]') ? 'btn' : null;
  if (!kind) return;
  e.preventDefault();
  try {
    e.target.setPointerCapture(e.pointerId);
  } catch {
    // capture is optional
  }
  pointers.set(e.pointerId, { kind, el: stick, x: e.clientX, y: e.clientY });
  syncButtons();
});

pad.addEventListener('pointermove', (e) => {
  const p = pointers.get(e.pointerId);
  if (!p) return;
  p.x = e.clientX;
  p.y = e.clientY;
  syncButtons();
});

for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
  pad.addEventListener(type, (e) => {
    if (pointers.delete(e.pointerId)) syncButtons();
  });
}

// Prevent double-tap zoom, the long-press menu and scrolling while playing.
pad.addEventListener('touchstart', (e) => e.preventDefault(), { passive: false });
$('#player').addEventListener('contextmenu', (e) => e.preventDefault());
window.addEventListener('blur', releaseAll);

// ---------- Gamepads (Gamepad API, "standard" layout) ----------
const PAD_BUTTONS = ['cross', 'circle', 'square', 'triangle', 'l1', 'r1', 'l2', 'r2', 'select', 'start', 'l3', 'r3', 'up', 'down', 'left', 'right'];
let gamepadLoop = 0;
let gamepadSeen = false;

function readGamepads() {
  const next = new Set();
  for (const gp of navigator.getGamepads?.() ?? []) {
    if (!gp) continue;
    gp.buttons.forEach((b, i) => {
      if (PAD_BUTTONS[i] && (b.pressed || b.value > 0.5)) next.add(PAD_BUTTONS[i]);
    });
    const [lx = 0, ly = 0, rx = 0, ry = 0] = gp.axes;
    const T = 0.5;
    if (lx < -T) next.add('l-left');
    if (lx > T) next.add('l-right');
    if (ly < -T) next.add('l-up');
    if (ly > T) next.add('l-down');
    if (rx < -T) next.add('r-left');
    if (rx > T) next.add('r-right');
    if (ry < -T) next.add('r-up');
    if (ry > T) next.add('r-down');
    if (!gamepadSeen && next.size) {
      gamepadSeen = true;
      toast(`Gamepad connected: ${gp.id.slice(0, 40)}`);
    }
  }
  return next;
}

function startGamepadLoop() {
  if (gamepadLoop || !navigator.getGamepads) return;
  const tick = () => {
    if (state.running && document.visibilityState === 'visible') setHeld('gamepad', readGamepads());
    gamepadLoop = requestAnimationFrame(tick);
  };
  gamepadLoop = requestAnimationFrame(tick);
}

// ---------- Util ----------
function isTouch() {
  return matchMedia('(pointer: coarse)').matches || navigator.maxTouchPoints > 0;
}
function localStorageGet(key) {
  try {
    return localStorage.getItem(`play-2:${key}`);
  } catch {
    return null;
  }
}
function localStorageSet(key, value) {
  try {
    localStorage.setItem(`play-2:${key}`, value);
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

// Test hook (used by the automated browser tests; harmless otherwise).
window.__play2 = { state, region, findGames, parseBios, onPlayMessage, listZip, makeZip, readZipEntry, persistMemcards, environment, frameStats };

// ---------- Init ----------
(async () => {
  state.token = (await store.get('ghToken')) || '';
  const savedProxy = await store.get('dlProxy'); // undefined = never changed -> default
  state.proxy = savedProxy === undefined ? DEFAULT_PROXY : savedProxy;

  keyLayout = localStorageGet('keys') === 'wasd' ? 'wasd' : 'arrows';
  renderKeyHelp();
  renderEnv();
  renderToken();
  renderProxy();
  renderGame();
  renderMemcards();
  renderBios();
  // Starts on DEFAULT_GAME_REPO; a repo searched since then is remembered (key 'lastRepo2', so a repo
  // remembered by older versions doesn't hide the new default).
  $('#ghRepo').value = (await store.get('lastRepo2')) || DEFAULT_GAME_REPO;

  // First-run screen only when nothing was ever set up (no games, never continued).
  const setupDone = await store.get('setupDone');
  const hasGames = (await loadLibrary()).length > 0;
  if (!setupDone && !hasGames) {
    showScreen('firstRun');
  } else {
    if (!setupDone) store.set('setupDone', true).catch(() => {});
    showScreen('setup');
  }
  setTab('games');
  renderLibrary();
  if (sessionStorageTake('afterExit')) renderMemcards();
})();
