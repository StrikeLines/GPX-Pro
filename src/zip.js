// zip.js - just enough ZIP for KMZ files (Google Earth's zipped KML), for the main process (Node).
// Reading finds doc.kml (or the first .kml) through the central directory; writing makes a one-entry archive.
'use strict';
const zlib = require('zlib');
const fs = require('fs');

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** Entries of a ZIP archive: [{ name, data: Buffer }] (only those for which want(name) is true). */
function unzip(buf, want) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('The file is not a ZIP / KMZ archive.');
  const count = buf.readUInt16LE(eocd + 10);
  let at = buf.readUInt32LE(eocd + 16);
  const out = [];
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(at) !== 0x02014b50) throw new Error('The KMZ archive is damaged.');
    const method = buf.readUInt16LE(at + 10), csize = buf.readUInt32LE(at + 20);
    const nlen = buf.readUInt16LE(at + 28), xlen = buf.readUInt16LE(at + 30), clen = buf.readUInt16LE(at + 32);
    const local = buf.readUInt32LE(at + 42);
    const name = buf.toString('utf8', at + 46, at + 46 + nlen);
    at += 46 + nlen + xlen + clen;
    if (want && !want(name)) continue;
    if (buf.readUInt32LE(local) !== 0x04034b50) throw new Error('The KMZ archive is damaged.');
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const raw = buf.subarray(start, start + csize);
    if (method === 0) out.push({ name, data: Buffer.from(raw) });
    else if (method === 8) out.push({ name, data: zlib.inflateRawSync(raw) });
    else throw new Error('The KMZ archive uses an unsupported compression method (' + method + ').');
  }
  return out;
}

/** The KML text inside a KMZ: doc.kml at the top level if there is one, else the first .kml file. */
function kmlFromKmz(buf) {
  const kmls = unzip(buf, (n) => /\.kml$/i.test(n));
  if (!kmls.length) throw new Error('The KMZ archive holds no KML file.');
  const doc = kmls.find((e) => /^doc\.kml$/i.test(e.name)) || kmls.find((e) => !e.name.includes('/')) || kmls[0];
  return doc.data.toString('utf8');
}

// ---------------------------------------------------------------- random access (large KMZ image pyramids)

const U32 = 0xffffffff;

/**
 * Index of a ZIP file on disk, read without loading the whole archive: only its end record and central
 * directory are read. Returns Map(name -> { name, method, csize, usize, local }). ZIP64 is supported.
 */
function indexZip(filePath) {
  const fd = fs.openSync(filePath, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    const tailLen = Math.min(size, 22 + 65535 + 20);
    const tail = Buffer.alloc(tailLen);
    fs.readSync(fd, tail, 0, tailLen, size - tailLen);
    let eocd = -1;
    for (let i = tailLen - 22; i >= 0; i--) if (tail.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
    if (eocd < 0) throw new Error('The file is not a ZIP / KMZ archive.');
    let count = tail.readUInt16LE(eocd + 10), cdSize = tail.readUInt32LE(eocd + 12), cdAt = tail.readUInt32LE(eocd + 16);
    // ZIP64: the end record points at a ZIP64 end record that has the real values
    if ((count === 0xffff || cdSize === U32 || cdAt === U32) && eocd >= 20 && tail.readUInt32LE(eocd - 20) === 0x07064b50) {
      const at64 = Number(tail.readBigUInt64LE(eocd - 20 + 8));
      const e64 = Buffer.alloc(56);
      fs.readSync(fd, e64, 0, 56, at64);
      if (e64.readUInt32LE(0) !== 0x06064b50) throw new Error('The KMZ archive is damaged.');
      count = Number(e64.readBigUInt64LE(32)); cdSize = Number(e64.readBigUInt64LE(40)); cdAt = Number(e64.readBigUInt64LE(48));
    }
    const cd = Buffer.alloc(cdSize);
    fs.readSync(fd, cd, 0, cdSize, cdAt);
    const entries = new Map();
    let at = 0;
    for (let i = 0; i < count && at + 46 <= cd.length; i++) {
      if (cd.readUInt32LE(at) !== 0x02014b50) throw new Error('The KMZ archive is damaged.');
      const flags = cd.readUInt16LE(at + 8), method = cd.readUInt16LE(at + 10);
      let csize = cd.readUInt32LE(at + 20), usize = cd.readUInt32LE(at + 24);
      const nlen = cd.readUInt16LE(at + 28), xlen = cd.readUInt16LE(at + 30), clen = cd.readUInt16LE(at + 32);
      let local = cd.readUInt32LE(at + 42);
      const name = cd.toString(flags & 0x800 ? 'utf8' : 'latin1', at + 46, at + 46 + nlen);
      // ZIP64 extra field: the values that were 0xffffffff above, in this order
      for (let x = at + 46 + nlen, end = x + xlen; x + 4 <= end;) {
        const id = cd.readUInt16LE(x), len = cd.readUInt16LE(x + 2);
        if (id === 1) {
          let q = x + 4;
          if (usize === U32) { usize = Number(cd.readBigUInt64LE(q)); q += 8; }
          if (csize === U32) { csize = Number(cd.readBigUInt64LE(q)); q += 8; }
          if (local === U32) { local = Number(cd.readBigUInt64LE(q)); q += 8; }
        }
        x += 4 + len;
      }
      at += 46 + nlen + xlen + clen;
      if (!name.endsWith('/')) entries.set(name, { name, method, csize, usize, local });
    }
    return entries;
  } finally {
    fs.closeSync(fd);
  }
}

function inflateEntry(e, raw) {
  if (e.method === 0) return raw;
  if (e.method === 8) return zlib.inflateRawSync(raw);
  throw new Error('The KMZ archive uses an unsupported compression method (' + e.method + ').');
}

/** One entry's bytes, read from the file on disk (entry from indexZip). */
function readEntrySync(filePath, e) {
  const fd = fs.openSync(filePath, 'r');
  try {
    const head = Buffer.alloc(30);
    fs.readSync(fd, head, 0, 30, e.local);
    if (head.readUInt32LE(0) !== 0x04034b50) throw new Error('The KMZ archive is damaged.');
    const raw = Buffer.alloc(e.csize);
    fs.readSync(fd, raw, 0, e.csize, e.local + 30 + head.readUInt16LE(26) + head.readUInt16LE(28));
    return inflateEntry(e, raw);
  } finally {
    fs.closeSync(fd);
  }
}

/** Async readEntrySync, for serving image tiles without blocking the main process. */
async function readEntry(filePath, e) {
  const fh = await fs.promises.open(filePath, 'r');
  try {
    const head = Buffer.alloc(30);
    await fh.read(head, 0, 30, e.local);
    if (head.readUInt32LE(0) !== 0x04034b50) throw new Error('The KMZ archive is damaged.');
    const raw = Buffer.alloc(e.csize);
    await fh.read(raw, 0, e.csize, e.local + 30 + head.readUInt16LE(26) + head.readUInt16LE(28));
    if (e.method === 8) return await new Promise((ok, fail) => zlib.inflateRaw(raw, (err, out) => (err ? fail(err) : ok(out))));
    return inflateEntry(e, raw);
  } finally {
    await fh.close();
  }
}

/** The main KML of a KMZ index: doc.kml at the top level if there is one, else a top-level .kml, else the first. */
function mainKmlName(entries) {
  const kmls = [...entries.keys()].filter((n) => /\.kml$/i.test(n));
  if (!kmls.length) throw new Error('The KMZ archive holds no KML file.');
  return kmls.find((n) => /^doc\.kml$/i.test(n)) || kmls.find((n) => !n.includes('/')) || kmls[0];
}

/** A ZIP archive of the given files: [{ name, data: Buffer | string }]. */
function zipMany(files) {
  const d = new Date();
  const dosTime = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
  const dosDate = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  const locals = [], centrals = [];
  let offset = 0;
  for (const f of files) {
    const data = Buffer.isBuffer(f.data) ? f.data : Buffer.from(f.data, 'utf8');
    const comp = zlib.deflateRawSync(data, { level: 9 });
    const nameBuf = Buffer.from(f.name, 'utf8');
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6); local.writeUInt16LE(8, 8);
    local.writeUInt16LE(dosTime, 10); local.writeUInt16LE(dosDate, 12); local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(comp.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(nameBuf.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(8, 10); central.writeUInt16LE(dosTime, 12); central.writeUInt16LE(dosDate, 14); central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(comp.length, 20); central.writeUInt32LE(data.length, 24); central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, nameBuf, comp);
    centrals.push(central, nameBuf);
    offset += local.length + nameBuf.length + comp.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

/** A ZIP archive holding one file. */
const zipOne = (name, data) => zipMany([{ name, data }]);

module.exports = { unzip, kmlFromKmz, zipOne, zipMany, crc32, indexZip, readEntry, readEntrySync, mainKmlName };
