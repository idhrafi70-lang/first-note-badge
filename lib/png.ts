// Minimal PNG decode/encode in pure Node (no dependencies).
// Decode: non-interlaced PNG, colour types 0/2/3/4/6, bit depths 1/2/4/8/16.
// Encode: RGBA8, filter 0, zlib level 9, no ancillary chunks -> deterministic bytes.
import { inflateSync, deflateSync } from "node:zlib";

export interface RgbaImage {
  width: number;
  height: number;
  /** RGBA, row-major, 4 bytes per pixel. */
  data: Buffer;
}

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

export function decodePng(buf: Buffer): RgbaImage {
  if (buf.length < 8 || !buf.subarray(0, 8).equals(PNG_SIG)) {
    throw new Error("not a PNG file (bad signature)");
  }
  let off = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 8;
  let colorType = 6;
  let interlace = 0;
  const idat: Buffer[] = [];
  let palette: Buffer | null = null;
  let trns: Buffer | null = null;
  while (off + 8 <= buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString("ascii", off + 4, off + 8);
    const data = buf.subarray(off + 8, off + 8 + len);
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
      interlace = data[12];
    } else if (type === "PLTE") {
      palette = Buffer.from(data);
    } else if (type === "tRNS") {
      trns = Buffer.from(data);
    } else if (type === "IDAT") {
      idat.push(Buffer.from(data));
    } else if (type === "IEND") {
      break;
    }
    off += 12 + len;
  }
  if (!width || !height) throw new Error("PNG has no IHDR");
  if (interlace !== 0) throw new Error("interlaced PNG not supported: re-save without interlacing");
  if (![0, 2, 3, 4, 6].includes(colorType)) throw new Error(`unsupported PNG colour type ${colorType}`);
  if (![1, 2, 4, 8, 16].includes(bitDepth)) throw new Error(`unsupported PNG bit depth ${bitDepth}`);

  const channels = colorType === 0 ? 1 : colorType === 2 ? 3 : colorType === 3 ? 1 : colorType === 4 ? 2 : 4;
  const raw = inflateSync(Buffer.concat(idat));
  // Bytes per pixel for filtering (1 for sub-byte depths, else channels * bytesPerSample).
  const bytesPerSample = bitDepth === 16 ? 2 : 1;
  const bpp = Math.max(1, Math.ceil((channels * bitDepth) / 8));
  const rowBytes = Math.ceil((width * channels * bitDepth) / 8);
  const expected = (rowBytes + 1) * height;
  if (raw.length < expected) throw new Error("PNG IDAT too short");

  // Unfilter into packed samples.
  const packed = Buffer.alloc(rowBytes * height);
  let src = 0;
  for (let y = 0; y < height; y++) {
    const filter = raw[src++];
    const row = packed.subarray(y * rowBytes, (y + 1) * rowBytes);
    const prev = y > 0 ? packed.subarray((y - 1) * rowBytes, y * rowBytes) : null;
    for (let x = 0; x < rowBytes; x++) {
      const v = raw[src++];
      const a = x >= bpp ? row[x - bpp] : 0;
      const b = prev ? prev[x] : 0;
      const c = prev && x >= bpp ? prev[x - bpp] : 0;
      if (filter === 0) row[x] = v;
      else if (filter === 1) row[x] = (v + a) & 0xff;
      else if (filter === 2) row[x] = (v + b) & 0xff;
      else if (filter === 3) row[x] = (v + ((a + b) >> 1)) & 0xff;
      else if (filter === 4) row[x] = (v + paeth(a, b, c)) & 0xff;
      else throw new Error(`unknown PNG filter ${filter}`);
    }
  }

  const out = Buffer.alloc(width * height * 4);
  const sample = (px: number, ch: number): number => {
    // Returns an 8-bit sample for pixel px, channel ch.
    if (bitDepth === 8) return packed[px * channels + ch];
    if (bitDepth === 16) return packed[(px * channels + ch) * 2]; // high byte
    // Sub-byte: 1/2/4-bit greyscale or palette index.
    const bits = bitDepth;
    const perByte = 8 / bits;
    const byte = packed[Math.floor((px * channels + ch) / perByte)];
    const shift = 8 - bits * (((px * channels + ch) % perByte) + 1);
    const v = (byte >> shift) & ((1 << bits) - 1);
    return Math.round((v / ((1 << bits) - 1)) * 255);
  };

  for (let px = 0; px < width * height; px++) {
    const o = px * 4;
    if (colorType === 0) {
      const g = sample(px, 0);
      out[o] = g; out[o + 1] = g; out[o + 2] = g; out[o + 3] = 255;
    } else if (colorType === 2) {
      out[o] = sample(px, 0); out[o + 1] = sample(px, 1); out[o + 2] = sample(px, 2); out[o + 3] = 255;
    } else if (colorType === 3) {
      const idx = sample(px, 0);
      if (!palette || idx * 3 + 2 >= palette.length) throw new Error("PNG palette index out of range");
      out[o] = palette[idx * 3]; out[o + 1] = palette[idx * 3 + 1]; out[o + 2] = palette[idx * 3 + 2];
      out[o + 3] = trns && idx < trns.length ? trns[idx] : 255;
    } else if (colorType === 4) {
      const g = sample(px, 0);
      out[o] = g; out[o + 1] = g; out[o + 2] = g; out[o + 3] = sample(px, 1);
    } else {
      out[o] = sample(px, 0); out[o + 1] = sample(px, 1); out[o + 2] = sample(px, 2); out[o + 3] = sample(px, 3);
    }
  }
  return { width, height, data: out };
}

function crc32(buf: Buffer): number {
  let table = (crc32 as unknown as { t?: Int32Array }).t;
  if (!table) {
    table = new Int32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      table[n] = c;
    }
    (crc32 as unknown as { t: Int32Array }).t = table;
  }
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = table[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, "ascii");
  data.copy(out, 8);
  const crcBuf = Buffer.concat([Buffer.from(type, "ascii"), data]);
  out.writeUInt32BE(crc32(crcBuf), 8 + data.length);
  return out;
}

export function encodePng(img: RgbaImage): Buffer {
  const { width, height, data } = img;
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // colour type RGBA
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace
  const rowBytes = width * 4;
  const raw = Buffer.alloc((rowBytes + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (rowBytes + 1)] = 0; // filter None
    data.copy(raw, y * (rowBytes + 1) + 1, y * rowBytes, (y + 1) * rowBytes);
  }
  const idat = deflateSync(raw, { level: 9 });
  return Buffer.concat([PNG_SIG, chunk("IHDR", ihdr), chunk("IDAT", idat), chunk("IEND", Buffer.alloc(0))]);
}

/** Bilinear resize of an RGBA image to (dw x dh). */
export function resizeBilinear(src: RgbaImage, dw: number, dh: number): RgbaImage {
  const out = Buffer.alloc(dw * dh * 4);
  const sx = src.width / dw;
  const sy = src.height / dh;
  for (let y = 0; y < dh; y++) {
    const fy = (y + 0.5) * sy - 0.5;
    const y0 = Math.max(0, Math.floor(fy));
    const y1 = Math.min(src.height - 1, y0 + 1);
    const wy = Math.min(1, Math.max(0, fy - y0));
    for (let x = 0; x < dw; x++) {
      const fx = (x + 0.5) * sx - 0.5;
      const x0 = Math.max(0, Math.floor(fx));
      const x1 = Math.min(src.width - 1, x0 + 1);
      const wx = Math.min(1, Math.max(0, fx - x0));
      const o = (y * dw + x) * 4;
      for (let c = 0; c < 4; c++) {
        const p00 = src.data[(y0 * src.width + x0) * 4 + c];
        const p10 = src.data[(y0 * src.width + x1) * 4 + c];
        const p01 = src.data[(y1 * src.width + x0) * 4 + c];
        const p11 = src.data[(y1 * src.width + x1) * 4 + c];
        const v = p00 * (1 - wx) * (1 - wy) + p10 * wx * (1 - wy) + p01 * (1 - wx) * wy + p11 * wx * wy;
        out[o + c] = Math.round(v);
      }
    }
  }
  return { width: dw, height: dh, data: out };
}
