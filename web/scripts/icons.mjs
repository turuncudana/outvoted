// Draws the site's icon files from the same shape as the inline SVG icon in public/index.html
// (an ink rounded square with the brand's stamp in paper: a tilted box holding the letters O and V):
// public/favicon.ico (32 px, for browsers and unfurlers that ignore SVG icons) and
// public/apple-touch-icon.png (180 px, a full square: iOS rounds it itself). No dependencies. Run from web/: node scripts/icons.mjs
import { deflateSync } from "node:zlib";
import { writeFileSync } from "node:fs";

const BG = [0x16, 0x14, 0x0f];
const FG = [0xf5, 0xf2, 0xea];
// The SVG's 32-unit grid, turned -8 degrees around the centre (16, 16): a box 26 by 17 with
// corners of radius 3 and a line 2 wide; in it an O (a ring of radius 3.6 at x 10.2) and a V
// (two round-ended strokes meeting at (20.6, 19.6)), both with a line 2.4 wide.
const TILT = (-8 * Math.PI) / 180;
const BOX = [13, 8.5, 3, 2]; // half width, half height, corner radius, line width
const LETTER = 2.4;
const O = [10.2, 16, 3.6];
const V = [[17.2, 12.4], [20.6, 19.6], [24, 12.4]];
function toSegment(x, y, [ax, ay], [bx, by]) {
  const t = Math.min(1, Math.max(0, ((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / ((bx - ax) ** 2 + (by - ay) ** 2)));
  return Math.hypot(x - ax - t * (bx - ax), y - ay - t * (by - ay));
}
function inMark(u, v) {
  // undo the tilt
  const dx = u - 16, dy = v - 16;
  const x = 16 + dx * Math.cos(TILT) + dy * Math.sin(TILT);
  const y = 16 - dx * Math.sin(TILT) + dy * Math.cos(TILT);
  if (Math.abs(Math.hypot(x - O[0], y - O[1]) - O[2]) <= LETTER / 2) return true;
  if (Math.min(toSegment(x, y, V[0], V[1]), toSegment(x, y, V[1], V[2])) <= LETTER / 2) return true;
  // signed distance to the rounded box's centre line
  const qx = Math.abs(x - 16) - (BOX[0] - BOX[2]), qy = Math.abs(y - 16) - (BOX[1] - BOX[2]);
  const d = Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - BOX[2];
  return Math.abs(d) <= BOX[3] / 2;
}
const RADIUS = 8;


function inRoundedSquare(x, y) {
  const cx = Math.min(Math.max(x, RADIUS), 32 - RADIUS);
  const cy = Math.min(Math.max(y, RADIUS), 32 - RADIUS);
  return Math.hypot(x - cx, y - cy) <= RADIUS;
}

// RGBA pixels, 4x4 samples per pixel for smooth edges.
function draw(size, { rounded }) {
  const px = new Uint8Array(size * size * 4);
  const S = 4;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let inside = 0, mark = 0;
      for (let sy = 0; sy < S; sy++) {
        for (let sx = 0; sx < S; sx++) {
          const u = ((x + (sx + 0.5) / S) / size) * 32;
          const v = ((y + (sy + 0.5) / S) / size) * 32;
          if (rounded && !inRoundedSquare(u, v)) continue;
          inside++;
          if (inMark(u, v)) mark++;
        }
      }
      const i = (y * size + x) * 4;
      const a = inside / (S * S);
      const m = inside ? mark / inside : 0;
      for (let c = 0; c < 3; c++) px[i + c] = Math.round(BG[c] + (FG[c] - BG[c]) * m);
      px[i + 3] = Math.round(a * 255);
    }
  }
  return px;
}

const CRC = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const u32 = (n) => Buffer.from([(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]);
function chunk(type, data) {
  const td = Buffer.concat([Buffer.from(type, "latin1"), data]);
  return Buffer.concat([u32(data.length), td, u32(crc32(td))]);
}

export function png(size, opts) {
  const px = draw(size, opts);
  const raw = Buffer.alloc(size * (1 + size * 4));
  for (let y = 0; y < size; y++) Buffer.from(px.buffer, y * size * 4, size * 4).copy(raw, y * (1 + size * 4) + 1);
  const ihdr = Buffer.concat([u32(size), u32(size), Buffer.from([8, 6, 0, 0, 0])]);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw, { level: 9 })), chunk("IEND", Buffer.alloc(0)),
  ]);
}

// An .ico file holding one PNG image (every current browser reads that).
export function ico(size, image) {
  const head = Buffer.alloc(6 + 16);
  head.writeUInt16LE(0, 0);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(1, 4);
  head.writeUInt8(size, 6);
  head.writeUInt8(size, 7);
  head.writeUInt16LE(1, 10);
  head.writeUInt16LE(32, 12);
  head.writeUInt32LE(image.length, 14);
  head.writeUInt32LE(22, 18);
  return Buffer.concat([head, image]);
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, "/").split("/").pop())) {
  const out = new URL("../public/", import.meta.url);
  writeFileSync(new URL("favicon.ico", out), ico(32, png(32, { rounded: true })));
  writeFileSync(new URL("apple-touch-icon.png", out), png(180, { rounded: false }));
  console.log("wrote public/favicon.ico and public/apple-touch-icon.png");
}
