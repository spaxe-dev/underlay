// Copies Excalidraw's fonts/locales into public/ so the app works fully offline.
import { cpSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const pkg = join(root, "node_modules", "@excalidraw", "excalidraw", "dist");
const destination = join(root, "public", "excalidraw-assets");

if (!existsSync(pkg)) {
  console.error("Excalidraw package not installed; run npm install first.");
  process.exit(1);
}

const candidates = [
  join(pkg, "excalidraw-assets"),
  join(pkg, "prod"),
  pkg,
];

let source = null;
for (const candidate of candidates) {
  if (existsSync(join(candidate, "fonts"))) {
    source = candidate;
    break;
  }
}

if (!source) {
  console.error("Could not locate Excalidraw fonts. Inspect node_modules/@excalidraw/excalidraw/dist.");
  process.exit(1);
}

rmSync(destination, { recursive: true, force: true });
mkdirSync(destination, { recursive: true });

for (const folder of ["fonts", "locales"]) {
  const from = join(source, folder);
  if (existsSync(from)) {
    cpSync(from, join(destination, folder), { recursive: true });
  }
}

console.log(`Copied Excalidraw assets from ${source} to ${destination}`);
