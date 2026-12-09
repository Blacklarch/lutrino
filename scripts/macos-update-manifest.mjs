import { execFileSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';

const [bundleDirectory] = process.argv.slice(2);
if (!bundleDirectory) {
  throw new Error('Pass the macos directory of the universal release bundle.');
}

const { version } = JSON.parse(readFileSync(new URL('../src-tauri/tauri.conf.json', import.meta.url), 'utf8'));
const archiveName = 'Lutrino.app.tar.gz';
const archive = resolve(bundleDirectory, archiveName);
statSync(archive);
const executable = resolve(bundleDirectory, 'Lutrino.app', 'Contents', 'MacOS', 'Lutrino');
const architectures = execFileSync('lipo', ['-archs', executable], { encoding: 'utf8' }).trim().split(/\s+/);
if (!architectures.includes('arm64') || !architectures.includes('x86_64')) {
  throw new Error('The updater archive must come from a universal macOS build.');
}
const signature = readFileSync(`${archive}.sig`, 'utf8').trim();
const [, , trustedComment] = Buffer.from(signature, 'base64').toString('utf8').split('\n');
if (!trustedComment?.split('\t').includes(`version:${version}`)) {
  throw new Error(`The updater archive must be signed for Lutrino ${version}.`);
}

const download = {
  url: `https://github.com/Blacklarch/lutrino/releases/download/v${version}/${archiveName}`,
  signature,
};
const manifest = { version, platforms: { 'darwin-aarch64': download, 'darwin-x86_64': download } };
process.stdout.write(`${JSON.stringify(manifest, null, 2)}\n`);
