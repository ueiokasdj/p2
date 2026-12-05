# Play-2

A PlayStation 2 emulator that runs in your browser (desktop and mobile), built the same way as Play-1 (the PS1 version).
Powered by **[Play!](https://github.com/jpd002/Play-)** by Jean-Philip Desjardins, compiled to WebAssembly twice:

- **Fast engine** (`Play.js` + `Play.wasm`): multi-threaded. Needs a "cross-origin isolated" page (see *Running*).
- **Single-thread engine** (`Play-st.js` + `Play-st.wasm`): no multi-threading, works on any page, including a page built inside another page (the chat's multi-file loader) and behind school filters that block the service worker. Everything runs on one processor core, so games are slower.

Play-2 picks the engine by itself. No build step for the app itself, just static files.

## Features (carried over from Play-1)

- **No BIOS needed.** Play! has its own built-in (HLE) PS2 BIOS that runs games from every region. The first-run screen checks that the browser can run the emulator instead of asking for BIOS files.
- **Optional PS2 BIOS** (Settings › PS2 BIOS, or a BIOS `.bin` in a GitHub release). Play! can't boot a
  real BIOS: its PS2 kernel and its pad, memory card and disc drivers are always built in. A BIOS you add
  is unpacked into Play!'s `rom0:` folder, so games that load other drivers from the BIOS chip by name
  (e.g. `rom0:LIBSD`, `rom0:MODHSYN`) get the real ones. When a game asks for a `rom0:` driver that
  isn't there, the page says so. It doesn't change graphics bugs, which come from the emulator.
- **Saved games.** Games you add (from the device or GitHub) are kept in the browser (IndexedDB). Tap a game to open its page, then press **Play**. **Delete from cache** frees the space; save states and memory card saves are kept.
- **GitHub tab.** Paste a repository (`owner/repo` or its URL). Play-2 reads every release and lists the PS2 games it finds: `.iso`, `.cso`, `.chd`, `.isz`, raw `.bin`, homebrew `.elf`, a `.cue` with its one `.bin`, a `.zip` (unpacked in the browser, ZIP64 supported for files over 4 GB), or a file **split into `.001`, `.002`… parts** (GitHub release files are limited to 2 GB, so big DVD games are often split). **Install** downloads through the download proxy with a progress bar; if downloads are blocked, the row shows the download links and an **Add downloaded file(s)** button.
- **Region recognition.** The disc's `SYSTEM.CNF` is read (ISO, raw BIN, CSO) to get the serial (e.g. `SLUS-20312`), region and video mode (NTSC / PAL). CHD/ISZ files fall back to tags in the file name like `(Europe)` or `[SLES-50330]`. Region badges appear on GitHub results, in the library and on the game page. PS1 discs are recognised and you are warned (Play! only runs PS2 games).
- **Player menu (☰):** save state, load state, pause/resume, reset, fullscreen, show/hide touch controls, exit.
- **Memory cards** (two, shared by all games like a real PS2) are saved in the browser every minute, when the tab is hidden and on exit. **Settings → Memory cards** can export them as a `.zip`, import them back, or erase them.
- **Touch controls** with D-pad, face buttons, L1/L2/R1/R2, L3/R3, Start/Select and two analog sticks; multi-touch, slide between buttons, minimum hold time, vibration feedback, landscape layout for phones.
- **Gamepads** (USB/Bluetooth, "standard" mapping) through the Gamepad API, including both sticks. Guarded against pages that block the Gamepad API.
- GitHub token and download proxy settings (same Cloudflare Worker as Play-1; the default is already set), wake lock, audio unlock on iOS/Android, everything in English.

## Using it

1. Host the folder (see *Running*), open the page. The first-run screen shows a browser check.
2. **Games** tab: choose a game file, or use the **GitHub** tab to install one from a repo's releases.
3. Tap the game, press **Play**.

The browser version of Play! is **experimental**: many games run slowly or not at all, and a recent desktop Chrome, Edge or Firefox gives the best results. Phones work but PS2 emulation is heavy. Check the [Play! compatibility list](https://github.com/jpd002/Play-Compatibility/issues).

## Keyboard

Two layouts, switch in **Settings → Keyboard & gamepad controls** ("Use WASD…"). It applies immediately, even during a game.

| PS2 | Arrow layout (default) | WASD layout |
| --- | --- | --- |
| D-pad | Arrow keys | `W` `A` `S` `D` |
| ✕ / ○ / □ / △ | `Z` / `X` / `A` / `S` | `K` / `L` / `J` / `I` |
| L1 / L2 / L3 | `1` / `2` / `3` | `Q` / `U` / `Z` |
| R1 / R2 / R3 | `8` / `9` / `0` | `E` / `O` / `X` |
| Left stick | `T` `F` `G` `H` | Arrow keys |
| Right stick | `I` `J` `K` `L` | Numpad `8` `4` `5` `6` |
| Start / Select | `Enter` / `Backspace` | `Enter` / `Backspace` |

Real key presses are translated by the page and sent to the emulator, so keys work even when the game screen doesn't have focus. The analog sticks are digital in this build (full tilt in 8 directions), for touch, keyboard and gamepads.

## Picture

The picture always keeps the PS2's 4:3 shape (black bars on wider screens), with or without the
on-screen controls.

## Low-end devices

- **Memory:** the web builds give the PS2 32 MB of main RAM (the real console's amount; the
  desktop build uses 64 MB for arcade boards) and 2 MB of IOP RAM, and the single-thread engine
  keeps one GS write buffer instead of two. Heap use dropped from 156 MB to 96 MB, and the browser
  tab uses about 75 MB less (+285 MB to +209 MB in our test).
- **CPU speed** (Settings, Performance): 100% / 85% / 75% / 60%. Lower values give the emulated
  CPU fewer cycles per frame, which cuts real CPU time about in proportion (9.0 ms to 5.5 ms per
  frame at 60%). Games that need the full speed may run slower or glitch; go back to 100% if so.
- WebGL is created without antialiasing, depth or stencil buffers (Play! draws into its own).
- Tried and dropped: a SIMD build made no measurable difference.

## Speed (Dec 5)

- PAL games are now stepped at 50 frames a second (they were stepped at 60: 20% too fast and 20%
  more work). NTSC games stay at 60.
- Removed two WebGL errors that fired on every texture change (texture swizzle isn't in WebGL 2,
  and parameters were set with no texture bound).
- **Frame skip** (Settings > Performance, opt-in): the game still runs at full speed but only every
  2nd or 3rd frame is drawn. Saves most of the graphics work; a few games lose effects with it.
- Measured on test programs in headless Chrome with software graphics (CPU of all Chrome
  processes): PAL drawing test 74% -> 62%, with frame skip 2nd 38%, 3rd 32%; NTSC drawing test
  74% -> 71%; CPU-heavy test 34% -> 31%.

## Compatibility (Settings > Compatibility)

- **Accurate render-to-texture** (on by default). Upstream Play!'s WebGL renderer keeps what a game
  draws only on the GPU. When a game then reads that memory another way (other buffer width, block
  offset, 16-bit view, palette, local-to-local copy, read back to the CPU), Play! used stale video
  memory, which shows as black, missing or scrambled tiles. Play-2 copies the drawn area back into
  PS2 video memory just before such a read, and does local-to-local copies in memory for every
  format (upstream skipped most of them). At most 8 copy-backs per frame, to bound the cost; turn
  it off if a game gets too slow and looks fine without it.
- **Per-game fixes**: Play!'s `GameConfig.xml` (patches, idle-loop and FPU fixes for 47 games) was
  never packaged in the web build, so those fixes didn't apply on the web. It is now built in.
- If a game freezes, set the PS2 CPU speed (Performance) back to 100% first.
- **IPU PACK**: the PS2 video decoder's PACK command (RGB32 to RGB16 / 4-bit) was missing in Play!
  (a null pointer, so a game using it crashed). Play-2 implements it.
- **Debug mode** (Settings > Compatibility > Debug mode and GS options): records emulator
  warnings (unhandled IOP/EE/GS/IPU calls), counters of what the GS and the video decoder are asked
  to do (texture formats, palettes, uploads, copies, read-backs, write-backs, IPU commands), and
  where the CPUs are every second; a freeze watchdog notes "no frames for 3 s" with CPU samples.
  An overlay shows it in the game, and ☰ → 🐞 Debug report gives a text report to copy or
  download. "Detailed log lines" adds per-part lines (default `gs,ipu`; other parts: e.g.
  `iop_sifman,iop_cdvdfsv,iop_padman,ps2os`). GS options for testing: texture cache off, never use a
  drawn image directly as a texture, no state shortcut.
- Still upstream Play! limits: some games freeze or glitch in Play! itself (also in the official
  Play! web build and desktop Play!). Those need fixes in Play!'s CPU/IOP emulation and can't be
  solved from the web page.

## Running

Any static host works: when the page can't be isolated, Play-2 simply uses the single-thread engine (the first-run screen says which one is in use). For the fast engine, the page must be **cross-origin isolated** (headers `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp`), because it uses `SharedArrayBuffer`.

- **Inside the chat's multi-file loader** (fetches the files through jsDelivr and builds the page inside the chat): single-thread engine. Push `Play-st.js` and `Play-st.wasm` with the rest.

- **GitHub Pages** can't set headers, so `coi-serviceworker.js` (MIT, by Guido Zuidhof) adds them through a service worker. The page reloads itself once on the first visit. Push all files and enable Pages for the repo.
- **Locally:** `python -m http.server 8775` and open `http://localhost:8775` (the service worker works on localhost too). `file://` does not work.
- **Inside an iframe** (e.g. a panel in the chat app): use a normal `<iframe src="https://YOUR-NAME.github.io/play-2/" allow="fullscreen; autoplay; gamepad; cross-origin-isolated">`, not the RawGit/srcdoc loader. The bundled service worker also adds the `Document-Isolation-Policy` header, which lets the page isolate itself inside a frame even when the outer page sends no special headers. This works in **desktop Chrome / Edge 137 and newer** (tested). Firefox and Safari don't support that header yet, and Android Chrome support wasn't confirmed: there the frame shows a "open it in its own tab" message, so give the panel an "Open in new tab" button too. If you host Play-2 somewhere that can set headers (Cloudflare Pages `_headers`, Netlify, your own server), send `Document-Isolation-Policy: isolate-and-require-corp` directly and the first-visit reload is skipped.

There is no single-file version: the engines (`.wasm`) and the service worker have to be separate files.

## Download proxy (Cloudflare Worker)

Same as Play-1. GitHub's release file host sends no CORS headers, so the browser can't download release files directly. `cloudflare-worker.js` is a tiny worker that only forwards to GitHub hosts and adds the CORS headers. The default address is `DEFAULT_PROXY` at the top of `app.js`; change it in **Settings** (or there) for your own copy. Big PS2 games go through the worker as a stream; they count as one request each.

## Files

| File | Purpose |
| --- | --- |
| `index.html` | First-run check, tabs (Games / GitHub / Settings), game sheet, player and touch controls |
| `style.css` | Styling |
| `app.js` | Emulator loader, library, GitHub release search + installer, ZIP reader/writer, memory cards, save states, touch + gamepad + keyboard input |
| `region.js` | PS2 disc reader (ISO / raw BIN / CSO), serial → region, video mode |
| `store.js` | IndexedDB helper (database `play-2`) |
| `Play.js`, `Play.wasm` | Play! compiled to WebAssembly, multi-threaded (see below) |
| `Play-st.js`, `Play-st.wasm` | Play! compiled to WebAssembly without threads (used when the page isn't isolated) |
| `coi-serviceworker.js` | Enables cross-origin isolation on GitHub Pages (COOP/COEP for a tab, Document-Isolation-Policy for an iframe) |
| `play-js-hooks.patch` | The changes made to Play!'s source for this build |
| `LICENSE-Play.txt` | Play!'s BSD 2-Clause licence (must stay with `Play.js`/`Play.wasm`) |
| `cloudflare-worker.js` | Download proxy |

## How Play.js / Play.wasm were built

From `jpd002/Play-` commit `1f272327` (Play! 0.77-17), Emscripten 4.0.1, with `play-js-hooks.patch` applied:

```bash
git clone --recursive https://github.com/jpd002/Play-.git && cd Play-
git apply ../play-js-hooks.patch
emcmake cmake --preset wasm-ninja
cmake --build --preset wasm-ninja-release
# output: build_cmake/build/wasm-ninja/Source/ui_js/Release/Play.js and Play.wasm

# single-thread engine (rename the output to Play-st.js / Play-st.wasm)
emcmake cmake -S . -B build_st -G Ninja -DCMAKE_BUILD_TYPE=Release -DBUILD_PSFPLAYER=OFF -DBUILD_TESTS=OFF -DUSE_QT=OFF -DPLAY_JS_SINGLE_THREAD=ON
cmake --build build_st --target Play
# output: build_st/Source/ui_js/Play.js and Play.wasm
```

The patch also adds the single-thread mode (`-DPLAY_JS_SINGLE_THREAD=ON`): no `-pthread`, cross-thread calls run immediately, the emulation loop is split so the page can run it one frame at a time (`stepFrame`), the GS renders on the same thread, sound uses OpenAL directly, and generated code imports a non-shared memory. Disc data is then read synchronously from the stored file (256 KB at a time), so big games are never loaded into memory.

It adds JavaScript bindings `pauseVm`, `resumeVm`, `isRunning`, `saveState`, `loadState`, `stateOpStatus`, `getBasePath` (used for the player menu and memory cards), and makes the number keys (`Digit1`…) work for L1/L2/L3/R1/R2/R3 (upstream only matched `Key1`…, which real keyboards never send).

## Legal

This project includes **no BIOS and no games**. Use only games you dumped from your own discs, or that are legally distributed. Play! is © Jean-Philip Desjardins, BSD 2-Clause licence (`LICENSE-Play.txt`).
