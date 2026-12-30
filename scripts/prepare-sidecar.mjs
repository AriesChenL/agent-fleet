import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, chmodSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const release = args.includes('--release');

let target = '';
const targetIdx = args.indexOf('--target');
if (targetIdx !== -1 && args[targetIdx + 1]) {
  target = args[targetIdx + 1];
}

const rustcInfo = execFileSync('rustc', ['-vV'], { encoding: 'utf8' });
const hostMatch = rustcInfo.match(/^host:\s*(.+)$/m);
const hostTriple = hostMatch ? hostMatch[1].trim() : '';
const triple = target || hostTriple;
if (!triple) {
  throw new Error('Unable to determine Rust target triple');
}

const cargoArgs = ['build', '-p', 'fleet-cli'];
if (release) cargoArgs.push('--release');
if (target) cargoArgs.push('--target', target);
if (args.includes('--offline')) cargoArgs.push('--offline');

console.log(`Building fleet-cli (${release ? 'release' : 'debug'}) for ${triple}...`);
execFileSync('cargo', cargoArgs, { cwd: root, stdio: 'inherit' });

const isWindows = triple.includes('windows');
const ext = isWindows ? '.exe' : '';
const profile = release ? 'release' : 'debug';
const srcBin = target
  ? join(root, 'target', target, profile, `fleet${ext}`)
  : join(root, 'target', profile, `fleet${ext}`);

const outDir = join(root, 'src-tauri', 'binaries');
mkdirSync(outDir, { recursive: true });
const destBin = join(outDir, `fleet-${triple}${ext}`);
copyFileSync(srcBin, destBin);
if (!isWindows) {
  chmodSync(destBin, 0o755);
}

console.log(`Prepared Tauri sidecar: ${destBin}`);
