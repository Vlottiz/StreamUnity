// Turns public/logo.svg into icon.ico. Needs playwright; only run when the icon changes.
import { execSync } from 'node:child_process'; import fs from 'node:fs';
const svg = fs.readFileSync('public/logo.svg', 'utf8'); // letters are left out at 16 px, where they only blur
const { chromium } = await import((process.env.PLAYWRIGHT_ROOT || execSync('npm root -g').toString().trim()) + '/playwright/index.mjs');
const b = await chromium.launch(), p = await b.newPage({ viewport: { width: 256, height: 256 } }), pngs = [];
for (const s of [16, 32, 48, 64, 128, 256]) {
  await p.setViewportSize({ width: s, height: s });
  await p.setContent(`<body style="margin:0"><img src="data:image/svg+xml;base64,${Buffer.from(s < 32 ? svg.replace('</svg>', '<style>.t{display:none}</style></svg>') : svg).toString('base64')}" width="${s}" height="${s}" style="display:block">`);
  pngs.push([s, await p.screenshot({ omitBackground: true })]);
}
await b.close();
const head = Buffer.alloc(6 + 16 * pngs.length); head.writeUInt16LE(1, 2); head.writeUInt16LE(pngs.length, 4);
let at = head.length;
pngs.forEach(([s, d], i) => { const o = 6 + i * 16; head[o] = head[o + 1] = s % 256; head.writeUInt16LE(1, o + 4); head.writeUInt16LE(32, o + 6); head.writeUInt32LE(d.length, o + 8); head.writeUInt32LE(at, o + 12); at += d.length; });
if (process.argv[2]) for (const [s, d] of pngs) fs.writeFileSync(`${process.argv[2]}/icon-${s}.png`, d);
fs.writeFileSync('icon.ico', Buffer.concat([head, ...pngs.map((x) => x[1])]));
