# Play-2 PCSX2 edition (play-2-tst)

Play-2's games panel on top of **TabStationToo**, which is **PCSX2** (the PS2 emulator) compiled to
WebAssembly. Play-2 (the Play! version) stays as it is; this is a separate folder.

## What you need

- **A BIOS dumped from your own PS2.** PCSX2 has no built-in BIOS. Add it in *Settings > BIOS*
  (from the device, or from a GitHub release: any `.bin`/`.rom` of 4 MB with a PS2 ROMDIR is
  offered as a BIOS). It is kept in this browser (IndexedDB) and re-used next time. Several can be
  stored; tap one to use it. Nothing is bundled.
- **Cross-origin isolation.** PCSX2 needs threads (SharedArrayBuffer). That only works on an
  `http(s)` page that is isolated:
  - served with `Cross-Origin-Opener-Policy: same-origin` + `Cross-Origin-Embedder-Policy:
    require-corp` (the `worker/play2-tst-worker.js` Cloudflare Worker does this), or
  - any static HTTPS host (GitHub Pages, Netlify, ...): the bundled `coi-serviceworker.js` adds the
    headers itself and reloads the page once.
  - It does **not** run from `file://` or inside the chat's srcdoc/RawGit loader.
- A desktop-class browser: Chrome/Edge 137+ is best (JSPI + WebGPU). About 512 MB of memory is
  reserved at start (can grow to 2 GB).

## Kept from Play-2

Game library (IndexedDB), add games from the device, GitHub fetch (default repo `ueiokasdj/p1g`,
token, download proxy, progress, cancel, ZIP, split `.001/.002` parts), region detection, touch
controls (Settings > Controls: auto/on/off, Player 1, two analog sticks), WASD key preset
(WASD = D-pad, arrows = left stick), gamepads. Disc formats: ISO, CHD, CSO, ZSO, GZ, single BIN/IMG.

## From TabStationToo (built in)

Save states (F1 save / F3 load, or STATE on the remote), memory cards (the slots on the console),
gamepad remapping and rumble, MENU (in-game menu), CLOCK (underclock for slow machines),
PICTURE/WIDE (4:3 or 16:9), fullscreen.

## Low-end devices

PCSX2 is much heavier than Play!. Use CLOCK (underclock) and keep the window small. 2D/light games
can be playable on a fast laptop; 3D games often run well below full speed even on fast CPUs.
Phones are not supported by TabStationToo.

## Licence and source

GPL-3.0 (see `COPYING.GPLv3`).

- PCSX2: https://github.com/PCSX2/pcsx2 (GPL-3.0+), (c) the PCSX2 team.
- TabStationToo: https://github.com/TabStationToo/TabStationToo, branch `wasm`, commit
  `d76ba9ff3e94093e6982408f08329b40cb553141`.
- Our changes: `source/play-2-tst.patch` (apply on that commit with `git apply`). It adds
  `pcsx2-wasm/web/extras/` (games panel, BIOS store, touch controls) and small hooks in `app.js`,
  `index.html`, `library/player-library.js`, plus updated download hashes in
  `tools/wasm/build-dependencies-wasm.sh`.
- Build: Emscripten 6.0.12, CMake 4.5,
  `tools/wasm/build-dependencies-wasm.sh`, then
  `emcmake cmake -B build-wasm -G Ninja -DCMAKE_BUILD_TYPE=Release -DENABLE_TESTS=OFF -DCMAKE_PREFIX_PATH=$PWD/deps-wasm -DCMAKE_FIND_ROOT_PATH=$PWD/deps-wasm`,
  `ninja -C build-wasm pcsx2-wasm-web`, `python3 tools/wasm/assemble-site.py --out site`.
- Third-party: coi-serviceworker (MIT), matter.js (MIT), Archivo and Chivo Mono fonts (OFL); their
  licence files are next to them.
