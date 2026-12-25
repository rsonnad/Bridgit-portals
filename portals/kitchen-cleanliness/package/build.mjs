// Embeds card.html and its SHA-256 in applet.json. Run: node portals/kitchen-cleanliness/package/build.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const at = name => new URL(name, import.meta.url);
const text = readFileSync(at('card.html'), 'utf8');
const pkg = JSON.parse(readFileSync(at('applet.json'), 'utf8'));
pkg.assets['card.html'] = { media_type: 'text/html', text, sha256: createHash('sha256').update(text, 'utf8').digest('hex') };
writeFileSync(at('applet.json'), JSON.stringify(pkg, null, 1) + '\n');
