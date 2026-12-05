// Downloads the official Node.js binary for a Rust target triple, verifies it against nodejs.org SHASUMS256,
// and installs it as the Tauri sidecar: desktop/src-tauri/binaries/sentinel-node-<triple>[.exe]
//   node scripts/desktop/fetch-node.mjs [target-triple]   (default: this machine)
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const NODE_VERSION = 'v26.13.1';
const TARGETS = {
  'aarch64-apple-darwin': 'darwin-arm64',
  'x86_64-apple-darwin': 'darwin-x64',
  'x86_64-pc-windows-msvc': 'win-x64',
  'aarch64-pc-windows-msvc': 'win-arm64',
  'x86_64-unknown-linux-gnu': 'linux-x64',
  'aarch64-unknown-linux-gnu': 'linux-arm64',
};
const hostTriple = () => {
  const arch = process.arch === 'arm64' ? 'aarch64' : 'x86_64';
  return process.platform === 'darwin' ? `${arch}-apple-darwin` : process.platform === 'win32' ? `${arch}-pc-windows-msvc` : `${arch}-unknown-linux-gnu`;
};

const triple = process.argv[2] ?? hostTriple();
const plat = TARGETS[triple];
if (!plat) throw new Error(`unsupported target ${triple}; expected one of ${Object.keys(TARGETS).join(', ')}`);
const win = plat.startsWith('win');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const outDir = path.join(root, 'desktop/src-tauri/binaries');
const out = path.join(outDir, `sentinel-node-${triple}${win ? '.exe' : ''}`);
const stamp = `${out}.version`;
if (existsSync(out) && existsSync(stamp) && readFileSync(stamp, 'utf8') === NODE_VERSION) {
  console.log(`node ${NODE_VERSION} for ${triple} already present`);
  process.exit(0);
}

const base = `https://nodejs.org/dist/${NODE_VERSION}`;
const archive = `node-${NODE_VERSION}-${plat}.${win ? 'zip' : 'tar.gz'}`;
const sums = await (await fetch(`${base}/SHASUMS256.txt`)).text();
const expected = sums.split('\n').find((l) => l.endsWith(`  ${archive}`))?.split(/\s+/)[0];
if (!expected) throw new Error(`no checksum for ${archive}`);

console.log(`downloading ${base}/${archive}`);
const res = await fetch(`${base}/${archive}`);
if (!res.ok) throw new Error(`HTTP ${res.status} for ${archive}`);
const buf = Buffer.from(await res.arrayBuffer());
const actual = createHash('sha256').update(buf).digest('hex');
if (actual !== expected) throw new Error(`checksum mismatch for ${archive}: ${actual} != ${expected}`);

const tmp = mkdtempSync(path.join(os.tmpdir(), 'sentinel-node-'));
try {
  const file = path.join(tmp, archive);
  writeFileSync(file, buf);
  // bsdtar (macOS, Windows 10+ System32) and GNU tar handle these archives; on Windows avoid Git's GNU tar (no zip support).
  const member = `node-${NODE_VERSION}-${plat}/${win ? 'node.exe' : 'bin/node'}`;
  const tar = process.platform === 'win32' ? path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : 'tar';
  execFileSync(tar, ['-xf', file, '-C', tmp, member], { stdio: 'inherit' });
  mkdirSync(outDir, { recursive: true });
  copyFileSync(path.join(tmp, member), out);
  if (!win) chmodSync(out, 0o755);
  writeFileSync(stamp, NODE_VERSION);
  console.log(`installed ${path.relative(root, out)} (${(buf.length / 1e6).toFixed(1)} MB archive, sha256 ok)`);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
