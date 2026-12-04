// Play-2 additions to the TabStationToo page (GPL-3.0, like the page):
// - the games panel (extras/panel.html: saved games, GitHub installs, BIOS files, settings) in a
//   same-origin frame over the page, which is the home page instead of the disc library;
// - on-screen touch controls, played through window.PCSX2WebExtras (app.js) as Player 1.
(() => {
  'use strict';
  const pref = (k, v) => {
    try {
      if (v === undefined) return localStorage.getItem(`play-2-tst:${k}`);
      localStorage.setItem(`play-2-tst:${k}`, v);
    } catch {
      return null;
    }
  };
  const lib = () => window.PCSX2WebLibrary;
  const extras = () => window.PCSX2WebExtras;

  // ---------- Games panel ----------
  const overlay = document.createElement('div');
  overlay.id = 'p2-overlay';
  const frame = document.createElement('iframe');
  frame.id = 'p2-panel';
  frame.title = 'Games';
  frame.src = 'extras/panel.html';
  overlay.append(frame);
  const openBtn = document.createElement('button');
  openBtn.id = 'p2-open';
  openBtn.type = 'button';
  openBtn.textContent = '🎮 Games';
  openBtn.title = 'Saved games, GitHub and settings';

  function open() {
    overlay.hidden = false;
    openBtn.hidden = true;
    document.body.classList.add('p2-panel-open');
    try {
      frame.contentWindow?.__p2tstShown?.();
    } catch {
      /* not loaded yet */
    }
  }
  function close() {
    overlay.hidden = true;
    openBtn.hidden = false;
    document.body.classList.remove('p2-panel-open');
    renderTouch();
  }
  openBtn.addEventListener('click', open);

  // ---------- Touch controls ----------
  const touch = document.createElement('div');
  touch.id = 'p2-touch';
  touch.hidden = true;
  const btn = (input, label, cls) => `<button type="button" class="p2-b ${cls || ''}" data-in="${input}" aria-label="${input}">${label}</button>`;
  touch.innerHTML = `
    <div class="p2-sh p2-l">${btn('L2', 'L2')}${btn('L1', 'L1')}</div>
    <div class="p2-sh p2-r">${btn('R1', 'R1')}${btn('R2', 'R2')}</div>
    <div class="p2-dpad">${btn('Up', '▲', 'u')}${btn('Left', '◀', 'l')}${btn('Right', '▶', 'r')}${btn('Down', '▼', 'd')}</div>
    <div class="p2-face">${btn('Triangle', '△', 'tri')}${btn('Square', '□', 'sq')}${btn('Circle', '○', 'ci')}${btn('Cross', '✕', 'cr')}</div>
    <div class="p2-stick" data-stick="L"><i></i></div>
    <div class="p2-stick p2-rs" data-stick="R"><i></i></div>
    <div class="p2-mid">${btn('Select', 'SELECT', 'sm')}${btn('Start', 'START', 'sm')}${btn('L3', 'L3', 'sm')}${btn('R3', 'R3', 'sm')}</div>`;
  const send = (input, v) => extras()?.touch(input, v);
  for (const b of touch.querySelectorAll('[data-in]')) {
    const input = b.dataset.in;
    const down = (e) => {
      e.preventDefault();
      b.setPointerCapture?.(e.pointerId);
      b.classList.add('on');
      send(input, 1);
      navigator.vibrate?.(8);
    };
    const up = (e) => {
      e.preventDefault();
      b.classList.remove('on');
      send(input, 0);
    };
    b.addEventListener('pointerdown', down);
    b.addEventListener('pointerup', up);
    b.addEventListener('pointercancel', up);
    b.addEventListener('contextmenu', (e) => e.preventDefault());
  }
  for (const st of touch.querySelectorAll('[data-stick]')) {
    const side = st.dataset.stick;
    const knob = st.firstElementChild;
    let id = null;
    const set = (x, y) => {
      send(`${side}Left`, Math.max(0, -x));
      send(`${side}Right`, Math.max(0, x));
      send(`${side}Up`, Math.max(0, -y));
      send(`${side}Down`, Math.max(0, y));
      knob.style.transform = `translate(${x * 30}px, ${y * 30}px)`;
    };
    const move = (e) => {
      if (e.pointerId !== id) return;
      const r = st.getBoundingClientRect();
      let x = (e.clientX - (r.left + r.width / 2)) / (r.width / 2);
      let y = (e.clientY - (r.top + r.height / 2)) / (r.height / 2);
      const len = Math.hypot(x, y);
      if (len > 1) {
        x /= len;
        y /= len;
      }
      set(x, y);
    };
    st.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      id = e.pointerId;
      st.setPointerCapture?.(id);
      move(e);
    });
    st.addEventListener('pointermove', move);
    const end = (e) => {
      if (e.pointerId !== id) return;
      id = null;
      set(0, 0);
    };
    st.addEventListener('pointerup', end);
    st.addEventListener('pointercancel', end);
  }

  const coarse = matchMedia('(pointer: coarse)');
  const touchMode = () => pref('touch') || 'auto';
  function renderTouch() {
    const mode = touchMode();
    const view = extras()?.view?.() ?? '';
    const playing = view === 'running' || view === 'starting' || view === 'paused';
    const show = overlay.hidden && playing && (mode === 'on' || (mode === 'auto' && (coarse.matches || navigator.maxTouchPoints > 0)));
    if (touch.hidden === show) {
      touch.hidden = !show;
      document.body.classList.toggle('p2-touch-on', show);
      if (!show) extras()?.touchRelease?.();
    }
  }
  // In TST's fullscreen only the theatre's subtree is drawn, so the touch layer moves into it.
  const placeTouch = () => {
    const fs = document.fullscreenElement || document.webkitFullscreenElement;
    const home = fs || document.body;
    if (touch.parentNode !== home) home.append(touch);
  };
  document.addEventListener('fullscreenchange', placeTouch);
  document.addEventListener('webkitfullscreenchange', placeTouch);

  // ---------- API for the panel ----------
  window.P2Host = Object.freeze({
    open,
    close,
    // Closes TabStationToo's own disc library dialog (a modal) when the panel starts a game.
    closeLibrary() {
      const d = document.getElementById('library');
      if (d?.open) d.close();
    },
    touchMode,
    setTouchMode(mode) {
      pref('touch', mode);
      renderTouch();
    },
    keyPreset: () => extras()?.keyPreset?.() ?? 'default',
    setKeyPreset: (name) => extras()?.setKeyPreset?.(name),
  });

  // The panel is the home page: it opens on load, and again when a game stops.
  let last = '';
  function watch() {
    const view = extras()?.view?.() ?? '';
    if ((last === 'running' || last === 'starting') && (view === 'stopped' || view === 'ready')) open();
    last = view;
    renderTouch();
  }

  function start() {
    document.body.append(overlay, openBtn, touch);
    open();
    setInterval(watch, 400);
    // Keys typed in the panel stay there (the page's own shortcuts listen on window).
    for (const type of ['keydown', 'keyup'])
      overlay.addEventListener(type, (e) => e.stopPropagation());
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
