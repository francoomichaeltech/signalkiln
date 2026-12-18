// Generates the PNG favicons at build time: the mark alone in #171717 on a
// transparent background, at 32px and 180px. Pure Node: a small PNG encoder
// on top of zlib, no image library.

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";

const PUBLIC_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "public");

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c;
  }
  return table;
})();

function crc32(buffer) {
  let crc = -1;
  for (const byte of buffer) {
    crc = (crc >>> 8) ^ CRC_TABLE[(crc ^ byte) & 0xff];
  }
  return (crc ^ -1) >>> 0;
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

/** Encodes RGBA pixel rows as a PNG. */
function encodePng(width, height, pixels) {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // colour type: RGBA
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (width * 4 + 1)] = 0; // filter: none
    pixels.copy(raw, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4);
  }
  return Buffer.concat([
    signature,
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

// The mark in a 32-unit design space: three bars, 4 units wide and 2 apart,
// heights 9, 18 and 13 on the baseline y=25, skewed -12 degrees.
const TAN_12 = Math.tan((12 * Math.PI) / 180);
const BARS = [
  { x: 8, height: 9 },
  { x: 14, height: 18 },
  { x: 20, height: 13 },
];
const BASELINE = 25;

/** Draws the mark at the given pixel size in #171717 on transparent. */
function drawMark(size) {
  const scale = size / 32;
  const pixels = Buffer.alloc(size * size * 4);
  for (const bar of BARS) {
    const topY = BASELINE - bar.height;
    for (let unitY = topY; unitY < BASELINE; unitY += 1 / scale) {
      const y = Math.floor(unitY * scale);
      if (y < 0 || y >= size) {
        continue;
      }
      // A -12 degree skew shifts each row right by (baseline - y) * tan(12).
      const shift = (BASELINE - unitY) * TAN_12 * scale;
      const startX = Math.floor((bar.x + shift) * scale);
      const endX = Math.ceil((bar.x + 4 + shift) * scale);
      for (let x = startX; x < endX && x < size; x += 1) {
        if (x < 0) {
          continue;
        }
        const offset = (y * size + x) * 4;
        pixels[offset] = 0x17;
        pixels[offset + 1] = 0x17;
        pixels[offset + 2] = 0x17;
        pixels[offset + 3] = 0xff;
      }
    }
  }
  return pixels;
}

mkdirSync(PUBLIC_DIR, { recursive: true });
writeFileSync(join(PUBLIC_DIR, "favicon-32.png"), encodePng(32, 32, drawMark(32)));
writeFileSync(join(PUBLIC_DIR, "favicon-180.png"), encodePng(180, 180, drawMark(180)));
console.log("Generated favicon-32.png and favicon-180.png in apps/web/public");
