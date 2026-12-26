import { createHash } from 'node:crypto';
import { closeSync, existsSync, openSync, readdirSync, readSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const sourceFile = /\.(mjs|js|py|swift|rp1|html|css)$/;
// The deployed canvas is executable implementation, not an incidental asset.
// Hash only the intentional binary and reproducible Rust sources, never Cargo target artifacts.
const canvasWasm = 'studio/web/wasm/zee_canvas_wasm.wasm';
const rustSource = file => file.startsWith('studio-rs/') && /(?:\.rs|\/Cargo\.toml|\/Cargo\.lock)$/.test(file);
const fingerprinted = file => file === canvasWasm || sourceFile.test(file) || rustSource(file);

export function listImplementationFiles(directory) {
  const path = join(root, directory);
  if (!existsSync(path)) return [];
  return readdirSync(path, { withFileTypes: true }).flatMap(entry => {
    const relative = `${directory}/${entry.name}`;
    if (entry.isDirectory() && !['node_modules', '__pycache__', 'target', '.git'].includes(entry.name)) {
      return listImplementationFiles(relative);
    }
    return entry.isFile() && fingerprinted(relative) ? [relative] : [];
  });
}

export function studioSourceFingerprint() {
  const hash = createHash('sha256');
  const scratch = Buffer.allocUnsafe(64 * 1024);
  for (const file of ['studio', 'studio-rs'].flatMap(listImplementationFiles).sort()) {
    hash.update(file).update('\0');
    updateFileHash(hash, join(root, file), scratch);
    hash.update('\0');
  }
  return hash.digest('hex');
}

export function updateFileHash(hash, path, scratch) {
  const fd = openSync(path, 'r');
  try {
    for (let bytes; (bytes = readSync(fd, scratch, 0, scratch.length, null)) > 0;) {
      hash.update(scratch.subarray(0, bytes));
    }
  } finally { closeSync(fd); }
  return hash;
}
