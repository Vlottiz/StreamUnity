import { readFileSync } from 'node:fs';
import { build } from 'esbuild';
await build({
  entryPoints: ['src/main.js'], outfile: 'dist/all-chat.cjs', bundle: true, platform: 'node', format: 'cjs', target: 'node22',
  loader: { '.html': 'text', '.txt': 'text', '.svg': 'text' }, define: { VERSION: JSON.stringify(JSON.parse(readFileSync('package.json')).version), 'import.meta.url': '"file:///all-chat"' }, logLevel: 'info',
});
