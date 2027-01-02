// Builds the pages for a server of one's own: `npm run web`. pythia-server serves
// them from a folder `web` beside itself, so that is where they go by default.
// Another place: `npm run web -- <folder>`.
//
// Texts are stored packed only. Every browser reads that, the folder is a third
// of the size, and the server never has to pack anything.

import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { build } from "vite";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = resolve(process.argv[2] ?? join(root, "target", "release", "web"));

// It is emptied first, so it has to be one of ours.
if (existsSync(out) && readdirSync(out).length && !existsSync(join(out, "manifest.webmanifest")) && !existsSync(join(out, "manifest.webmanifest.gz"))) {
  console.error(`${out} holds something else. Name an empty folder.`);
  process.exit(1);
}

process.env.VITE_PYTHIA_SERVER = "self";
await build({ root, logLevel: "error", build: { outDir: out, emptyOutDir: true } });

let bytes = 0;
for (const f of readdirSync(out, { recursive: true, withFileTypes: true })) {
  if (!f.isFile()) continue;
  const file = join(f.parentPath, f.name);
  const plain = readFileSync(file);
  if (!/\.(js|css|svg|wasm|json|html)$/.test(f.name)) {
    bytes += plain.length;
    continue;
  }
  const packed = gzipSync(plain, { level: 9 });
  writeFileSync(`${file}.gz`, packed);
  rmSync(file);
  bytes += packed.length;
}
console.log(`${out}: ${(bytes / 1e6).toFixed(1)} MB`);
