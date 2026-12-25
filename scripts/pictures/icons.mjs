// YL-090: the two icon files that cannot be an SVG, drawn from public/apple-icon.svg and public/icon.svg.
//   node scripts/pictures/icons.mjs
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const requireRoot = createRequire(path.resolve("package.json"));
const sharp = createRequire(requireRoot.resolve("next/package.json"))("sharp");
const file = (name) => path.resolve("public", name);

/** Both files as the two SVG files of today give them: name below public/ and bytes. */
export async function drawIcons() {
  // iOS rounds the corners itself and paints clear ones black, so the picture is a full square.
  const square = readFileSync(file("apple-icon.svg"), "utf8").replace(' rx="38"', "");
  if (square.includes("rx=")) throw new Error("apple-icon.svg has other corners than expected");
  const apple = await sharp(Buffer.from(square)).removeAlpha().png({ compressionLevel: 9 }).toBuffer();

  const picture = await sharp(readFileSync(file("icon.svg")), { density: 288 }).resize(32, 32).png({ compressionLevel: 9 }).toBuffer();
  const head = Buffer.alloc(22); // one picture: 6 bytes for the file, 16 for the picture
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(1, 4);
  head.set([32, 32], 6);
  head.writeUInt16LE(1, 10);
  head.writeUInt16LE(32, 12);
  head.writeUInt32LE(picture.length, 14);
  head.writeUInt32LE(head.length, 18);
  return { "brand/apple-icon.png": apple, "favicon.ico": Buffer.concat([head, picture]) };
}

if (process.argv[1]?.endsWith("icons.mjs")) {
  for (const [name, bytes] of Object.entries(await drawIcons())) writeFileSync(file(name), bytes);
}
