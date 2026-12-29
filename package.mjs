// Usage on Windows, with Node 24: node package.mjs
// Elsewhere: node package.mjs <node.exe of the same version> [linux node, for testing]
// Builds one program file with Node and StreamUnity inside: dist/StreamUnity.exe
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { inject } from 'postject';
import { patchExe } from './pe-patch.mjs';

execFileSync(process.execPath, ['build.mjs'], { stdio: 'inherit' });
fs.writeFileSync('dist/sea.json', JSON.stringify({ main: 'dist/all-chat.cjs', output: 'dist/sea.blob', disableExperimentalSEAWarning: true }));
execFileSync(process.execPath, ['--experimental-sea-config', 'dist/sea.json'], { stdio: 'inherit' });
const blob = fs.readFileSync('dist/sea.blob');
const add = (file) => inject(file, 'NODE_SEA_BLOB', blob, { sentinelFuse: 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2' });

const nodeExe = process.argv[2] || (process.platform === 'win32' && process.execPath);
if (!nodeExe) throw new Error('Give the path of a Windows node.exe');
fs.copyFileSync(nodeExe, 'dist/StreamUnity.exe');
await add('dist/StreamUnity.exe');
const exe = fs.readFileSync('dist/StreamUnity.exe');
patchExe(exe, fs.readFileSync('icon.ico'), 'StreamUnity', JSON.parse(fs.readFileSync('package.json')).version);
fs.writeFileSync('dist/StreamUnity.exe', exe);
if (process.argv[3]) { fs.copyFileSync(process.argv[3], 'dist/all-chat-linux'); fs.chmodSync('dist/all-chat-linux', 0o755); await add('dist/all-chat-linux'); }
