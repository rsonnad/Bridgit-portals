// The page and the card's data references, through the backend's real checker and renderer.
// Run: BRIDGIT_CLOUD_DIR=<backend checkout> node --test portals/dog-monitor/package/page.test.mjs   (skips without it)
// PAGE_OUT=<file.html> also writes the rendered page, for looking at it.
import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { page } from './src/page.mjs';
import { fill } from './src/definition.mjs';
import { sample } from './test-data.mjs';

const format = process.env.BRIDGIT_CLOUD_DIR && join(process.env.BRIDGIT_CLOUD_DIR, 'feedback/src/page-format.mjs');
const skip = !(format && existsSync(format)) && 'set BRIDGIT_CLOUD_DIR to a backend checkout';
const pkg = JSON.parse(readFileSync(new URL('applet.json', import.meta.url), 'utf8'));
const now = Date.parse('2026-12-24T18:00:00Z');
const config = { ...pkg.defaults, monitor_camera: 'lan:1', additional_cameras: ['front'], bowl_camera: 'lan:1', microphones: ['builtin', 'lan:1'], keep_photos: true, keep_moments: true };
const pixel = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 4 3"><rect width="4" height="3" fill="#a89"/></svg>');
const opts = { host: 'web', now, snapshot: sample(now, config), media: () => pixel };

test('the page is valid, fits its limits and shows live data, devices, steps and settings', { skip }, async () => {
  const { checkPage, renderPage } = await import(pathToFileURL(format));
  assert.deepEqual(checkPage(JSON.parse(readFileSync(new URL('page.json', import.meta.url)))).warnings, []);
  const { page: p, warnings } = checkPage(page(config, { names: { 'lan:1': 'Tapo <Cam> & Dog' }, host: 'Kitchen tablet' }), { applet: 'pkg.dog-monitor' });
  assert.deepEqual(warnings, []);
  const html = renderPage(p, opts);
  if (process.env.PAGE_OUT) writeFileSync(process.env.PAGE_OUT, html);
  for (const words of ['Kitchen tablet', 'Tapo &lt;Cam&gt; &amp; Dog', 'Running', 'Eaten from', 'Camera failed', 'Check the bowl if no meal by', 'Moments', '2 h 52 min', 'Last seen eating']) assert.ok(html.includes(words), words);
  assert.ok(!html.includes('<Cam>'), 'a camera name is text, never markup');
  assert.ok(!html.includes('undefined') && !html.includes('[object'));
});

test('the card’s references all resolve: drawn as a page with its settings filled in', { skip }, async () => {
  const { checkPage, renderPage } = await import(pathToFileURL(format));
  const card = fill(pkg.ui.card, config);
  const { page: p } = checkPage({ id: 'card-preview', title: card.title, sources: card.sources, states: card.states, blocks: card.pieces });
  const html = renderPage(p, opts);
  if (process.env.PAGE_OUT) writeFileSync(process.env.PAGE_OUT.replace(/(\.html)?$/, '.card.html'), html);
  assert.ok(!html.includes('undefined') && !html.includes('[object'));
  for (const words of ['Running', 'Stopped', '4 h', 'Eaten from', 'Front lens', 'Built-in microphone', '18:00', 'Seconds between moments', 'Dropped if one is running']) assert.ok(html.includes(words), words);
});

test('nothing recorded yet reads as nothing yet, not as zero or a fault', { skip }, async () => {
  const { checkPage, renderPage } = await import(pathToFileURL(format));
  const html = renderPage(checkPage(page(pkg.defaults)).page, { host: 'web', now });
  for (const words of ['Not yet', 'No photo yet', 'No checks yet.', 'No photos kept.']) assert.ok(html.includes(words), words);
});
