// Region helpers for PS2 games: read the disc's SYSTEM.CNF to find the game serial
// (e.g. SLUS-20312), the region it was sold in and its video mode (NTSC / PAL).
//
// Play! uses its own built-in (HLE) BIOS, which runs games from every region, so there is no
// BIOS to match. The region is shown so you know what you are installing, and PAL games are
// flagged because they run at 50 Hz.
//
// Regions: 'NTSC-U' (USA / Canada), 'PAL' (Europe / Australia), 'NTSC-J' (Japan / Asia). null = unknown.

export const REGION_LABEL = {
  'NTSC-U': 'USA / Canada (NTSC-U)',
  PAL: 'Europe / Australia (PAL)',
  'NTSC-J': 'Japan / Asia (NTSC-J)',
};

const lower = (s) => s.toLowerCase();
const extOf = (name) => (name.includes('.') ? lower(name.split('.').pop()) : '');

// ---------- Game serial -> region ----------
const SERIAL_PREFIX = {
  'NTSC-U': ['SLUS', 'SCUS', 'SLUD', 'SCUD', 'PUPX'],
  PAL: ['SLES', 'SCES', 'SLED', 'SCED', 'PEPX'],
  'NTSC-J': ['SLPS', 'SCPS', 'SLPM', 'SCPM', 'SIPS', 'SLPH', 'SCAJ', 'SLAJ', 'SLKA', 'SCKA', 'PAPX', 'PCPX', 'PBPX', 'SCCS', 'ESPM'],
};

// 'SLUS_203.12;1' / 'SLUS-20312' / 'SLUS20312' -> 'SLUS-20312'
export function normalizeSerial(text) {
  const m = /([A-Z]{4})[-_ ]?(\d{3})[._]?(\d{2})/i.exec(text ?? '');
  return m ? `${m[1].toUpperCase()}-${m[2]}${m[3]}` : null;
}

export function serialRegion(serial) {
  const prefix = (serial ?? '').slice(0, 4).toUpperCase();
  if (prefix.length < 4) return null;
  for (const [region, list] of Object.entries(SERIAL_PREFIX)) if (list.includes(prefix)) return region;
  // Unlisted prefixes: the third letter of S?xx codes names the region (U / E / P,A,K,J,C).
  if (prefix[0] === 'S') {
    if (prefix[2] === 'U') return 'NTSC-U';
    if (prefix[2] === 'E') return 'PAL';
    if ('PAKJC'.includes(prefix[2])) return 'NTSC-J';
  }
  return null;
}

// ---------- File-name hints: "(Europe)", "[SLES-50330]" ----------
const NAME_TAGS = [
  ['NTSC-U', /\((?:[^)]*\b)?(?:USA|US|NTSC-U|North America|Canada)\b[^)]*\)/i],
  ['PAL', /\((?:[^)]*\b)?(?:Europe|EUR?|PAL|Australia|Germany|France|Spain|Italy|Netherlands|Sweden|Norway|Denmark|Finland|UK|United Kingdom|Russia|Scandinavia)\b[^)]*\)/i],
  ['NTSC-J', /\((?:[^)]*\b)?(?:Japan|JP|JPN|NTSC-J|Asia|Korea|Taiwan|China|Hong Kong)\b[^)]*\)/i],
];

export function regionFromName(name) {
  const serial = normalizeSerial(/\[([^\]]+)\]/.exec(name)?.[1] ?? '');
  const bySerial = serialRegion(serial);
  if (bySerial) return bySerial;
  const found = NAME_TAGS.filter(([, re]) => re.test(name)).map(([r]) => r);
  return found.length === 1 ? found[0] : null; // "(USA, Europe)" is ambiguous -> unknown
}

// ---------- Reading a disc image ----------
const SYNC = [0x00, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x00];

async function bytes(blob, start, length) {
  return new Uint8Array(await blob.slice(start, start + length).arrayBuffer());
}
const ascii = (arr, from, to) => String.fromCharCode(...arr.subarray(from, to));
const u32 = (arr, i) => (arr[i] | (arr[i + 1] << 8) | (arr[i + 2] << 16) | (arr[i + 3] << 24)) >>> 0;

async function inflateRaw(data) {
  if (typeof DecompressionStream === 'undefined') throw new Error('no DecompressionStream');
  const out = await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer();
  return new Uint8Array(out);
}

// CSO (CISO v1, deflate): returns a function that reads `length` bytes of the uncompressed image.
async function openCso(blob) {
  const head = await bytes(blob, 0, 24);
  if (ascii(head, 0, 4) !== 'CISO') return null;
  const total = u32(head, 8) + u32(head, 12) * 4294967296;
  const blockSize = u32(head, 16);
  const align = head[21];
  if (!blockSize || !total) return null;
  const blocks = Math.ceil(total / blockSize);
  const cache = new Map();
  const indexAt = async (i) => u32(await bytes(blob, 24 + i * 4, 4), 0);
  async function block(i) {
    if (cache.has(i)) return cache.get(i);
    const a = await indexAt(i);
    const b = await indexAt(i + 1);
    const start = (a & 0x7fffffff) * 2 ** align;
    const end = (b & 0x7fffffff) * 2 ** align;
    const raw = await bytes(blob, start, Math.max(blockSize, end - start));
    const data = a & 0x80000000 ? raw.subarray(0, blockSize) : (await inflateRaw(raw.subarray(0, end - start))).subarray(0, blockSize);
    cache.set(i, data);
    return data;
  }
  return async (pos, length) => {
    const out = new Uint8Array(length);
    let done = 0;
    while (done < length) {
      const p = pos + done;
      const i = Math.floor(p / blockSize);
      if (i >= blocks) break;
      const data = await block(i);
      const from = p - i * blockSize;
      const n = Math.min(length - done, blockSize - from);
      out.set(data.subarray(from, from + n), done);
      done += n;
    }
    return out;
  };
}

// Returns a function that reads the 2048 data bytes of a sector, for .iso (2048-byte sectors),
// .bin/.img (2352-byte raw sectors) and .cso, or null if the layout isn't recognised.
async function openDisc(blob, kind) {
  if (kind === 'cso') {
    const readCso = await openCso(blob);
    if (!readCso) return null;
    const pvd = await readCso(16 * 2048, 8);
    return ascii(pvd, 1, 6) === 'CD001' ? (lba) => readCso(lba * 2048, 2048) : null;
  }
  const iso = await bytes(blob, 16 * 2048, 8);
  if (ascii(iso, 1, 6) === 'CD001') return (lba) => bytes(blob, lba * 2048, 2048);

  const head = await bytes(blob, 0, 16);
  if (head.length === 16 && SYNC.every((v, i) => head[i] === v)) {
    const dataOffset = head[15] === 2 ? 24 : 16; // Mode 2 (XA) has an 8-byte sub-header
    const pvd = await bytes(blob, 16 * 2352 + dataOffset, 8);
    if (ascii(pvd, 1, 6) === 'CD001') return (lba) => bytes(blob, lba * 2352 + dataOffset, 2048);
  }
  return null;
}

// Reads SYSTEM.CNF from the root directory. PS2 discs use "BOOT2 = cdrom0:\SLUS_203.12;1" and
// "VMODE = NTSC|PAL"; PS1 discs (which Play! does not run) use "BOOT = cdrom:\...".
async function systemCnf(read) {
  const pvd = await read(16);
  const rootLba = u32(pvd, 156 + 2);
  const rootLen = u32(pvd, 156 + 10);
  let dir = new Uint8Array(0);
  for (let i = 0; i < Math.min(16, Math.ceil(rootLen / 2048)); i++) {
    const sector = await read(rootLba + i);
    const merged = new Uint8Array(dir.length + sector.length);
    merged.set(dir);
    merged.set(sector, dir.length);
    dir = merged;
  }
  let p = 0;
  while (p < dir.length && p < rootLen) {
    const len = dir[p];
    if (!len) {
      p = (Math.floor(p / 2048) + 1) * 2048; // records never straddle a sector
      continue;
    }
    const name = ascii(dir, p + 33, p + 33 + dir[p + 32]).toUpperCase();
    if (name.startsWith('SYSTEM.CNF')) {
      const file = await read(u32(dir, p + 2));
      return ascii(file, 0, Math.min(file.length, u32(dir, p + 10) || 2048));
    }
    p += len;
  }
  return null;
}

export function parseSystemCnf(text) {
  const boot2 = /BOOT2\s*=\s*cdrom0?:\\?([^;\s\r\n]+)/i.exec(text);
  const boot1 = /^\s*BOOT\s*=\s*cdrom:?\\?([^;\s\r\n]+)/im.exec(text);
  const vmode = /VMODE\s*=\s*(NTSC|PAL)/i.exec(text);
  return {
    serial: normalizeSerial((boot2 ?? boot1)?.[1] ?? ''),
    platform: boot2 ? 'PS2' : boot1 ? 'PS1' : null,
    videoMode: vmode ? vmode[1].toUpperCase() : null,
  };
}

async function mainBlob(files, main) {
  const find = (n) => files.find((f) => lower(f.name) === lower(n.replace(/^.*[\\/]/, '')));
  if (extOf(main.name) === 'cue') {
    const text = await (main.blob ?? main).text();
    const first = /FILE\s+(?:"([^"]+)"|(\S+))/i.exec(text);
    const target = first && find(first[1] ?? first[2]);
    return target ? (target.blob ?? target) : null;
  }
  return main.blob ?? main;
}

// files: [{ name, blob }] or File[], main file first.
// Returns { region, serial, videoMode, platform, source } where source is 'disc' or 'name'.
export async function detectGame(files) {
  const empty = { region: null, serial: null, videoMode: null, platform: null, source: null };
  const main = files[0];
  if (!main) return empty;
  let fromDisc = null;
  try {
    const kind = extOf(main.name);
    if (['iso', 'bin', 'img', 'cso', 'cue'].includes(kind)) {
      const disc = await mainBlob(files, main);
      const read = disc && (await openDisc(disc, kind === 'cue' ? 'bin' : kind));
      const text = read && (await systemCnf(read));
      if (text) fromDisc = parseSystemCnf(text);
    }
  } catch {
    // unreadable image: fall back to the file name below
  }
  if (fromDisc) {
    let region = serialRegion(fromDisc.serial);
    if (!region && fromDisc.videoMode === 'PAL') region = 'PAL';
    if (region || fromDisc.serial || fromDisc.platform) return { ...fromDisc, region, source: 'disc' };
  }
  for (const f of files) {
    const region = regionFromName(f.name);
    if (region) return { ...empty, region, serial: normalizeSerial(/\[([^\]]+)\]/.exec(f.name)?.[1] ?? ''), source: 'name' };
  }
  return empty;
}
