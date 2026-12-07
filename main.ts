// FIRST NOTE: Badge Presentation Sprint — entry program.
//
// Reads the entrant's own screenshot of the FIRST NOTE stamp in the Detail
// Passport section of their SYMPHONY Prelude profile page
// (assets/passport.png — a PNG screenshot, saved from the profile page),
// and frames it into a single 1024x1024 image at /output/entry.png:
//
//   - the badge screenshot is the unmistakable subject: it fills the frame,
//     scaled with bilinear filtering, never cropped, never distorted;
//   - a deep-navy mat with a thin gold frame puts the eye on the badge;
//   - a short gold caption names the badge, so the judge reads at a glance
//     what the stamp is.
//
// Pure Node, zero dependencies. Deterministic: two runs write byte-identical
// files. No network, no clock, no randomness.
//
// The screenshot itself is the entrant's own badge: register free for
// SYMPHONY Prelude with a Binance Agent ID on BNB Chain, check in once on
// Soundcheck to earn the FIRST NOTE badge, open the profile page, scroll to
// the Detail Passport section and save a PNG screenshot of the FIRST NOTE
// stamp showing the name, Prelude Pass number and 8-note melody, then drop
// it in as assets/passport.png and run this program.
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { decodePng, encodePng, resizeBilinear, type RgbaImage } from "./lib/png.ts";
import { drawText, textWidth } from "./lib/font.ts";

const ROOT = dirname(fileURLToPath(import.meta.url));
const SRC = process.env.FIRSTNOTE_SRC ?? join(ROOT, "assets", "passport.png");
const OUT = process.env.FIRSTNOTE_OUT ?? "/output/entry.png";
const MAX_BYTES = 1_048_576; // gate: at most 1 MiB
const MAX_SIDE = 1024; // gate: at most 1024 by 1024 pixels

const NAVY: [number, number, number, number] = [11, 16, 38, 255];
const NAVY_SOFT: [number, number, number, number] = [16, 23, 52, 255];
const GOLD: [number, number, number, number] = [212, 175, 55, 255];
const GOLD_SOFT: [number, number, number, number] = [232, 199, 102, 255];

function fill(img: RgbaImage, x0: number, y0: number, w: number, h: number, c: [number, number, number, number]): void {
  for (let y = y0; y < y0 + h; y++) {
    for (let x = x0; x < x0 + w; x++) {
      const o = (y * img.width + x) * 4;
      img.data[o] = c[0];
      img.data[o + 1] = c[1];
      img.data[o + 2] = c[2];
      img.data[o + 3] = c[3];
    }
  }
}

function frame(img: RgbaImage, x0: number, y0: number, w: number, h: number, t: number, c: [number, number, number, number]): void {
  fill(img, x0, y0, w, t, c);
  fill(img, x0, y0 + h - t, w, t, c);
  fill(img, x0, y0, t, h, c);
  fill(img, x0 + w - t, y0, t, h, c);
}

function paste(dst: RgbaImage, src: RgbaImage, dx: number, dy: number): void {
  for (let y = 0; y < src.height; y++) {
    for (let x = 0; x < src.width; x++) {
      const so = (y * src.width + x) * 4;
      const sa = src.data[so + 3] / 255;
      const doff = ((dy + y) * dst.width + (dx + x)) * 4;
      for (let c = 0; c < 3; c++) {
        dst.data[doff + c] = Math.round(src.data[so + c] * sa + dst.data[doff + c] * (1 - sa));
      }
      dst.data[doff + 3] = 255;
    }
  }
}

function compose(shot: RgbaImage, side: number): RgbaImage {
  const canvas: RgbaImage = {
    width: side,
    height: side,
    data: Buffer.alloc(side * side * 4),
  };
  fill(canvas, 0, 0, side, side, NAVY);

  const m = Math.round(side / 128); // outer margin unit (8 at 1024)
  const boxX = Math.round(side * 0.047); // 48 at 1024
  const boxY = Math.round(side * 0.035); // 36 at 1024
  const boxW = side - boxX * 2;
  const boxH = Math.round(side * 0.844); // 864 at 1024

  // Mat behind the screenshot, then the screenshot fitted inside (contain).
  fill(canvas, boxX, boxY, boxW, boxH, NAVY_SOFT);
  const scale = Math.min(boxW / shot.width, boxH / shot.height);
  const dw = Math.max(1, Math.round(shot.width * scale));
  const dh = Math.max(1, Math.round(shot.height * scale));
  const fitted = resizeBilinear(shot, dw, dh);
  paste(canvas, fitted, boxX + Math.round((boxW - dw) / 2), boxY + Math.round((boxH - dh) / 2));
  frame(canvas, boxX, boxY, boxW, boxH, Math.max(1, Math.round(side / 512)), GOLD);

  // Outer frame.
  frame(canvas, m, m, side - m * 2, side - m * 2, Math.max(1, Math.round(side / 512)), GOLD);

  // Caption, centred in the strip below the screenshot.
  const line1 = "FIRST NOTE";
  const line2 = "SYMPHONY PRELUDE • SOUNDCHECK";
  const s1 = Math.max(2, Math.round(side / 256)); // 4 at 1024
  const s2 = Math.max(1, Math.round(side / 512)); // 2 at 1024
  const y1 = boxY + boxH + Math.round(side * 0.02);
  const y2 = y1 + 7 * s1 + Math.round(side * 0.008);
  drawText(canvas.data, side, line1, Math.round((side - textWidth(line1, s1)) / 2), y1, s1, GOLD_SOFT);
  drawText(canvas.data, side, line2, Math.round((side - textWidth(line2, s2)) / 2), y2, s2, GOLD);
  return canvas;
}

function main(): void {
  if (!existsSync(SRC)) {
    throw new Error(
      `missing screenshot: ${SRC}\n` +
        "Save a PNG screenshot of your own FIRST NOTE stamp (Detail Passport section of your " +
        "SYMPHONY Prelude profile page, with name, Prelude Pass number and 8-note melody showing) " +
        "as assets/passport.png and run again.",
    );
  }
  const shot = decodePng(readFileSync(SRC));
  if (shot.width < 200 || shot.height < 200) {
    throw new Error(`screenshot too small (${shot.width}x${shot.height}): crop the Detail Passport, not a thumbnail`);
  }
  // Shrink the canvas until the encoded PNG fits the 1 MiB gate.
  let side = MAX_SIDE;
  let png: Buffer | null = null;
  while (side >= 512) {
    const img = compose(shot, side);
    const bytes = encodePng(img);
    if (bytes.length <= MAX_BYTES) {
      png = bytes;
      break;
    }
    side -= 64;
  }
  if (!png) throw new Error("could not fit the framed image under 1 MiB");
  mkdirSync(dirname(OUT), { recursive: true });
  writeFileSync(OUT, png);
  console.log(`source ${shot.width}x${shot.height} -> wrote ${OUT}: ${side}x${side} PNG, ${png.length} bytes (gate: <=1024x1024, <=1048576 bytes)`);
}

main();
