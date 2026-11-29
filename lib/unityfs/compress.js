const zlib = require('zlib');
const lzma = require('lzma');

/**
 * Pure-JS LZ4 block decompressor (used by UnityFS LZ4 / LZ4HC blocks).
 */
function decompressLZ4Block(src, uncompressedSize) {
  const dst = Buffer.alloc(uncompressedSize);
  let sp = 0;
  let dp = 0;
  const srcLen = src.length;

  while (sp < srcLen) {
    const token = src[sp++];
    let literalLen = token >> 4;
    if (literalLen === 15) {
      let b;
      do {
        if (sp >= srcLen) break;
        b = src[sp++];
        literalLen += b;
      } while (b === 255);
    }

    if (literalLen > 0) {
      if (dp + literalLen > uncompressedSize || sp + literalLen > srcLen) {
        const copyLen = Math.min(literalLen, uncompressedSize - dp, srcLen - sp);
        if (copyLen > 0) src.copy(dst, dp, sp, sp + copyLen);
        dp += copyLen;
        sp += copyLen;
        break;
      }
      src.copy(dst, dp, sp, sp + literalLen);
      sp += literalLen;
      dp += literalLen;
    }

    if (sp >= srcLen || dp >= uncompressedSize) break;

    if (sp + 2 > srcLen) break;
    const offset = src[sp] | (src[sp + 1] << 8);
    sp += 2;
    if (offset === 0) break;

    let matchLen = (token & 0x0f) + 4;
    if ((token & 0x0f) === 15) {
      let b;
      do {
        if (sp >= srcLen) break;
        b = src[sp++];
        matchLen += b;
      } while (b === 255);
    }

    let matchPos = dp - offset;
    if (matchPos < 0) {
      throw new Error(`Invalid LZ4 match offset: ${offset} at dst=${dp}`);
    }
    const end = Math.min(dp + matchLen, uncompressedSize);
    // Byte-by-byte copy handles overlapping RLE matches properly
    while (dp < end) {
      dst[dp++] = dst[matchPos++];
    }
  }

  return dst;
}

/**
 * Decompress Unity LZMA block (5-byte props header + raw LZMA stream, no 8-byte size field).
 */
function decompressLZMA(src, uncompressedSize) {
  if (src.length < 5) throw new Error('LZMA data too short');
  // Standard .lzma format: 5 bytes props + 8 bytes LE uncompressed size + stream
  const header = Buffer.alloc(13);
  src.copy(header, 0, 0, 5);
  header.writeUInt32LE(uncompressedSize >>> 0, 5);
  header.writeUInt32LE(Math.floor(uncompressedSize / 0x100000000) >>> 0, 9);
  const full = Buffer.concat([header, src.subarray(5)]);

  return new Promise((resolve, reject) => {
    lzma.decompress(full, (result, err) => {
      if (err) return reject(err);
      if (Buffer.isBuffer(result)) return resolve(result);
      if (result instanceof Uint8Array || Array.isArray(result)) {
        return resolve(Buffer.from(result));
      }
      return resolve(Buffer.from(String(result), 'binary'));
    });
  });
}

async function decompressBlock(src, uncompressedSize, compressionType) {
  switch (compressionType) {
    case 0: // None
      return src.subarray(0, uncompressedSize);
    case 1: // LZMA
      return decompressLZMA(src, uncompressedSize);
    case 2: // LZ4
    case 3: // LZ4HC
      return decompressLZ4Block(src, uncompressedSize);
    default:
      throw new Error(`Unsupported UnityFS compression type: ${compressionType}`);
  }
}

// CRC32 table for PNG encoding
const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  }
  CRC_TABLE[n] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

/**
 * Pure-JS PNG encoder from RGBA buffer (flips Y by default for Unity Texture2D).
 */
function encodePNG(rgba, width, height, flipY = true) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const rowStride = width * 4;
  const raw = Buffer.alloc((rowStride + 1) * height);
  for (let y = 0; y < height; y++) {
    const srcY = flipY ? (height - 1 - y) : y;
    const dstOffset = y * (rowStride + 1);
    raw[dstOffset] = 0; // filter None
    rgba.copy(raw, dstOffset + 1, srcY * rowStride, srcY * rowStride + rowStride);
  }

  const compressed = zlib.deflateSync(raw, { level: 6 });
  return Buffer.concat([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', compressed),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

// --- Texture2D Format Decoders ---

const TEXTURE_FORMATS = {
  1: 'Alpha8',
  2: 'ARGB4444',
  3: 'RGB24',
  4: 'RGBA32',
  5: 'ARGB32',
  7: 'RGB565',
  9: 'R16',
  10: 'DXT1',
  12: 'DXT5',
  13: 'RGBA4444',
  14: 'BGRA32',
  25: 'BC7',
  26: 'BC4',
  27: 'BC5',
  28: 'DXT1Crunched',
  29: 'DXT5Crunched',
  30: 'PVRTC_RGB2',
  31: 'PVRTC_RGBA2',
  32: 'PVRTC_RGB4',
  33: 'PVRTC_RGBA4',
  34: 'ETC_RGB4',
  45: 'ETC2_RGB',
  46: 'ETC2_RGBA1',
  47: 'ETC2_RGBA8',
  48: 'ASTC_4x4',
  49: 'ASTC_5x5',
  50: 'ASTC_6x6',
  51: 'ASTC_8x8',
  52: 'ASTC_10x10',
  53: 'ASTC_12x12',
  63: 'R8',
};

function rgb565ToRgb(c) {
  const r = ((c >> 11) & 31);
  const g = ((c >> 5) & 63);
  const b = (c & 31);
  return [(r << 3) | (r >> 2), (g << 2) | (g >> 4), (b << 3) | (b >> 2)];
}

function decodeDXT(src, width, height, isDXT5) {
  const out = Buffer.alloc(width * height * 4);
  const blockSize = isDXT5 ? 16 : 8;
  const blocksX = Math.max(1, Math.ceil(width / 4));
  const blocksY = Math.max(1, Math.ceil(height / 4));
  let offset = 0;

  for (let by = 0; by < blocksY; by++) {
    for (let bx = 0; bx < blocksX; bx++) {
      if (offset + blockSize > src.length) break;

      let alphas = null;
      let alphaBitsLo = 0;
      let alphaBitsHi = 0;
      let colorOffset = offset;

      if (isDXT5) {
        const a0 = src[offset];
        const a1 = src[offset + 1];
        alphas = [a0, a1, 0, 0, 0, 0, 0, 0];
        if (a0 > a1) {
          for (let i = 1; i <= 6; i++) alphas[i + 1] = Math.round(((7 - i) * a0 + i * a1) / 7);
        } else {
          for (let i = 1; i <= 4; i++) alphas[i + 1] = Math.round(((5 - i) * a0 + i * a1) / 5);
          alphas[6] = 0;
          alphas[7] = 255;
        }
        alphaBitsLo = src[offset + 2] | (src[offset + 3] << 8) | (src[offset + 4] << 16);
        alphaBitsHi = src[offset + 5] | (src[offset + 6] << 8) | (src[offset + 7] << 16);
        colorOffset = offset + 8;
      }

      const c0 = src.readUInt16LE(colorOffset);
      const c1 = src.readUInt16LE(colorOffset + 2);
      const rgb0 = rgb565ToRgb(c0);
      const rgb1 = rgb565ToRgb(c1);
      const colors = [
        [rgb0[0], rgb0[1], rgb0[2], 255],
        [rgb1[0], rgb1[1], rgb1[2], 255],
        [0, 0, 0, 255],
        [0, 0, 0, 255],
      ];

      if (isDXT5 || c0 > c1) {
        colors[2] = [Math.round((2 * rgb0[0] + rgb1[0]) / 3), Math.round((2 * rgb0[1] + rgb1[1]) / 3), Math.round((2 * rgb0[2] + rgb1[2]) / 3), 255];
        colors[3] = [Math.round((rgb0[0] + 2 * rgb1[0]) / 3), Math.round((rgb0[1] + 2 * rgb1[1]) / 3), Math.round((rgb0[2] + 2 * rgb1[2]) / 3), 255];
      } else {
        colors[2] = [(rgb0[0] + rgb1[0]) >> 1, (rgb0[1] + rgb1[1]) >> 1, (rgb0[2] + rgb1[2]) >> 1, 255];
        colors[3] = [0, 0, 0, 0];
      }

      const code = src.readUInt32LE(colorOffset + 4);
      for (let py = 0; py < 4; py++) {
        const y = by * 4 + py;
        if (y >= height) continue;
        for (let px = 0; px < 4; px++) {
          const x = bx * 4 + px;
          if (x >= width) continue;
          const idx = py * 4 + px;
          const ci = (code >>> (idx * 2)) & 3;
          const col = colors[ci];
          let a = col[3];
          if (isDXT5) {
            const bitPos = idx * 3;
            const ai = bitPos < 24
              ? ((alphaBitsLo >>> bitPos) & 7)
              : ((alphaBitsHi >>> (bitPos - 24)) & 7);
            a = alphas[ai];
          }
          const di = (y * width + x) * 4;
          out[di] = col[0];
          out[di + 1] = col[1];
          out[di + 2] = col[2];
          out[di + 3] = a;
        }
      }
      offset += blockSize;
    }
  }
  return out;
}

function clamp8(v) {
  return v < 0 ? 0 : v > 255 ? 255 : v;
}

// ETC1/ETC2 basic modifier tables
const ETC1_MODIFIERS = [
  [2, 8], [5, 17], [9, 29], [13, 42],
  [18, 60], [24, 80], [33, 106], [47, 183],
];

const ETC2_ALPHA_MODS = [
  [-3, -6, -9, -15, 2, 5, 8, 14],
  [-3, -7, -10, -13, 2, 6, 9, 12],
  [-2, -5, -8, -13, 1, 4, 7, 12],
  [-2, -4, -6, -13, 1, 3, 5, 12],
  [-3, -6, -8, -12, 2, 5, 7, 11],
  [-3, -7, -9, -11, 2, 6, 8, 10],
  [-4, -7, -8, -11, 3, 6, 7, 10],
  [-3, -5, -8, -11, 2, 4, 7, 10],
  [-2, -6, -8, -10, 1, 5, 7, 9],
  [-2, -5, -8, -10, 1, 4, 7, 9],
  [-2, -4, -8, -10, 1, 3, 7, 9],
  [-2, -5, -7, -10, 1, 4, 6, 9],
  [-3, -4, -7, -10, 2, 3, 6, 9],
  [-1, -2, -3, -10, 0, 1, 2, 9],
  [-4, -6, -8, -9, 3, 5, 7, 8],
  [-3, -5, -7, -9, 2, 4, 6, 8],
];

function decodeETCBlock(src, offset, out, width, height, bx, by, alphaBlockOffset) {
  const b0 = src[offset];
  const b1 = src[offset + 1];
  const b2 = src[offset + 2];
  const b3 = src[offset + 3];
  const hi = src.readUInt16BE(offset + 4);
  const lo = src.readUInt16BE(offset + 6);

  const diff = (b3 & 2) !== 0;
  const flip = (b3 & 1) !== 0;
  const t1 = (b3 >> 5) & 7;
  const t2 = (b3 >> 2) & 7;

  let r1, g1, b1c, r2, g2, b2c;
  if (diff) {
    const r = b0 >> 3;
    const dr = (b0 & 7) << 29 >> 29;
    const g = b1 >> 3;
    const dg = (b1 & 7) << 29 >> 29;
    const b = b2 >> 3;
    const db = (b2 & 7) << 29 >> 29;
    r1 = (r << 3) | (r >> 2);
    g1 = (g << 3) | (g >> 2);
    b1c = (b << 3) | (b >> 2);
    const rr = clamp8(r + dr) & 31;
    const gg = clamp8(g + dg) & 31;
    const bb = clamp8(b + db) & 31;
    r2 = (rr << 3) | (rr >> 2);
    g2 = (gg << 3) | (gg >> 2);
    b2c = (bb << 3) | (bb >> 2);
  } else {
    r1 = (b0 & 0xf0) | (b0 >> 4);
    r2 = ((b0 & 0x0f) << 4) | (b0 & 0x0f);
    g1 = (b1 & 0xf0) | (b1 >> 4);
    g2 = ((b1 & 0x0f) << 4) | (b1 & 0x0f);
    b1c = (b2 & 0xf0) | (b2 >> 4);
    b2c = ((b2 & 0x0f) << 4) | (b2 & 0x0f);
  }

  let baseAlpha = 255;
  let mul = 0;
  let aTable = null;
  let alphaBytes = null;
  if (alphaBlockOffset >= 0) {
    baseAlpha = src[alphaBlockOffset];
    mul = src[alphaBlockOffset + 1] >> 4;
    aTable = ETC2_ALPHA_MODS[src[alphaBlockOffset + 1] & 0x0f];
    alphaBytes = src.subarray(alphaBlockOffset + 2, alphaBlockOffset + 8);
  }

  for (let px = 0; px < 4; px++) {
    const x = bx * 4 + px;
    if (x >= width) continue;
    for (let py = 0; py < 4; py++) {
      const y = by * 4 + py;
      if (y >= height) continue;
      const pIdx = px * 4 + py;
      const lsb = (lo >> pIdx) & 1;
      const msb = (hi >> pIdx) & 1;
      const second = flip ? (py >= 2) : (px >= 2);
      const mod = ETC1_MODIFIERS[second ? t2 : t1][lsb] * (msb ? -1 : 1);
      const di = (y * width + x) * 4;
      out[di] = clamp8((second ? r2 : r1) + mod);
      out[di + 1] = clamp8((second ? g2 : g1) + mod);
      out[di + 2] = clamp8((second ? b2c : b1c) + mod);

      if (alphaBlockOffset >= 0) {
        const bitPos = 45 - pIdx * 3;
        const byteIdx = 5 - (bitPos >> 3);
        const shift = bitPos & 7;
        let bits = (alphaBytes[byteIdx] >> shift) & 7;
        if (shift > 5 && byteIdx > 0) {
          bits |= (alphaBytes[byteIdx - 1] << (8 - shift)) & 7;
        }
        const aMod = aTable[bits & 7];
        out[di + 3] = clamp8(baseAlpha + aMod * (mul === 0 ? 1 : mul));
      } else {
        out[di + 3] = 255;
      }
    }
  }
}

function decodeETC(src, width, height, hasAlpha8) {
  const out = Buffer.alloc(width * height * 4);
  const blockSize = hasAlpha8 ? 16 : 8;
  const blocksX = Math.max(1, Math.ceil(width / 4));
  const blocksY = Math.max(1, Math.ceil(height / 4));
  let offset = 0;
  for (let by = 0; by < blocksY; by++) {
    for (let bx = 0; bx < blocksX; bx++) {
      if (offset + blockSize > src.length) break;
      if (hasAlpha8) {
        decodeETCBlock(src, offset + 8, out, width, height, bx, by, offset);
      } else {
        decodeETCBlock(src, offset, out, width, height, bx, by, -1);
      }
      offset += blockSize;
    }
  }
  return out;
}

function decodeTexture2D(data, width, height, formatId) {
  const formatName = TEXTURE_FORMATS[formatId] || `Format_${formatId}`;
  if (!data || data.length === 0 || width <= 0 || height <= 0) {
    return { supported: false, formatName, rgba: null };
  }

  const pixelCount = width * height;
  let rgba = null;

  switch (formatId) {
    case 4: // RGBA32
      if (data.length >= pixelCount * 4) {
        rgba = Buffer.from(data.subarray(0, pixelCount * 4));
      }
      break;
    case 5: // ARGB32
      if (data.length >= pixelCount * 4) {
        rgba = Buffer.alloc(pixelCount * 4);
        for (let i = 0; i < pixelCount; i++) {
          const s = i * 4;
          rgba[s] = data[s + 1];
          rgba[s + 1] = data[s + 2];
          rgba[s + 2] = data[s + 3];
          rgba[s + 3] = data[s];
        }
      }
      break;
    case 14: // BGRA32
      if (data.length >= pixelCount * 4) {
        rgba = Buffer.alloc(pixelCount * 4);
        for (let i = 0; i < pixelCount; i++) {
          const s = i * 4;
          rgba[s] = data[s + 2];
          rgba[s + 1] = data[s + 1];
          rgba[s + 2] = data[s];
          rgba[s + 3] = data[s + 3];
        }
      }
      break;
    case 3: // RGB24
      if (data.length >= pixelCount * 3) {
        rgba = Buffer.alloc(pixelCount * 4);
        for (let i = 0; i < pixelCount; i++) {
          const s = i * 3;
          const d = i * 4;
          rgba[d] = data[s];
          rgba[d + 1] = data[s + 1];
          rgba[d + 2] = data[s + 2];
          rgba[d + 3] = 255;
        }
      }
      break;
    case 1: // Alpha8
    case 63: // R8
      if (data.length >= pixelCount) {
        rgba = Buffer.alloc(pixelCount * 4);
        for (let i = 0; i < pixelCount; i++) {
          const d = i * 4;
          rgba[d] = 255;
          rgba[d + 1] = 255;
          rgba[d + 2] = 255;
          rgba[d + 3] = data[i];
        }
      }
      break;
    case 7: // RGB565
      if (data.length >= pixelCount * 2) {
        rgba = Buffer.alloc(pixelCount * 4);
        for (let i = 0; i < pixelCount; i++) {
          const [r, g, b] = rgb565ToRgb(data.readUInt16LE(i * 2));
          const d = i * 4;
          rgba[d] = r;
          rgba[d + 1] = g;
          rgba[d + 2] = b;
          rgba[d + 3] = 255;
        }
      }
      break;
    case 13: // RGBA4444
      if (data.length >= pixelCount * 2) {
        rgba = Buffer.alloc(pixelCount * 4);
        for (let i = 0; i < pixelCount; i++) {
          const v = data.readUInt16LE(i * 2);
          const d = i * 4;
          rgba[d] = ((v >> 12) & 0xf) * 17;
          rgba[d + 1] = ((v >> 8) & 0xf) * 17;
          rgba[d + 2] = ((v >> 4) & 0xf) * 17;
          rgba[d + 3] = (v & 0xf) * 17;
        }
      }
      break;
    case 2: // ARGB4444
      if (data.length >= pixelCount * 2) {
        rgba = Buffer.alloc(pixelCount * 4);
        for (let i = 0; i < pixelCount; i++) {
          const v = data.readUInt16LE(i * 2);
          const d = i * 4;
          rgba[d + 3] = ((v >> 12) & 0xf) * 17;
          rgba[d] = ((v >> 8) & 0xf) * 17;
          rgba[d + 1] = ((v >> 4) & 0xf) * 17;
          rgba[d + 2] = (v & 0xf) * 17;
        }
      }
      break;
    case 10: // DXT1
      rgba = decodeDXT(data, width, height, false);
      break;
    case 12: // DXT5
      rgba = decodeDXT(data, width, height, true);
      break;
    case 34: // ETC_RGB4
    case 45: // ETC2_RGB
      rgba = decodeETC(data, width, height, false);
      break;
    case 47: // ETC2_RGBA8
      rgba = decodeETC(data, width, height, true);
      break;
    case 48: // ASTC 4x4
    case 49: // ASTC 5x5
    case 50: // ASTC 6x6
    case 51: // ASTC 8x8
    case 52: // ASTC 10x10
    case 53: { // ASTC 12x12
      const blockSize = [4, 5, 6, 8, 10, 12][formatId - 48];
      const levelSize = Math.ceil(width / blockSize) * Math.ceil(height / blockSize) * 16;
      if (data.length >= levelSize) {
        const { decodeASTC } = require('tex-decoder');
        rgba = decodeASTC(data.subarray(0, levelSize), width, height, blockSize, blockSize);
      }
      break;
    }
    default:
      return { supported: false, formatName, rgba: null };
  }

  return {
    supported: Boolean(rgba),
    formatName,
    rgba,
  };
}

module.exports = {
  decompressLZ4Block,
  decompressLZMA,
  decompressBlock,
  crc32,
  encodePNG,
  decodeTexture2D,
  TEXTURE_FORMATS,
};
