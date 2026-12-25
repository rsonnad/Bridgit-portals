import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const html = readFileSync(new URL('card.html', import.meta.url), 'utf8');
const pkg = JSON.parse(readFileSync(new URL('applet.json', import.meta.url), 'utf8'));
const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];

// Runs the card with [recipe] as its saved settings and an unreachable phone.
function card(recipe) {
  const nodes = new Map();
  const context = {
    document: { body: { dataset: {} }, hidden: false, getElementById(id) {
      if (!nodes.has(id)) nodes.set(id, { dataset: {}, style: {}, addEventListener() {} });
      return nodes.get(id);
    } },
    window: { Bridgit: { async act() { throw Error('offline'); } } },
    setInterval() {},
  };
  vm.createContext(context);
  vm.runInContext(script.replace('/*RECIPE*/{}/*END RECIPE*/', JSON.stringify(recipe)), context);
  return { context, node: id => nodes.get(id) };
}

test('the card shows every setting of the package with its saved value', () => {
  assert.deepEqual(Object.keys(pkg.config_schema.properties).filter(k => pkg.ui.card.data[k]?.$input !== k), [], 'every setting reaches the card');
  const { context, node } = card({ ...pkg.defaults, interval_s: 90, bedtime_notices: false });
  assert.equal(context.settingRows(pkg.defaults).length, Object.keys(pkg.config_schema.properties).length);
  assert.equal(node('setPanel').hidden, false);
  assert.match(node('set').innerHTML, /Every 90 seconds/);
  assert.match(node('set').innerHTML, /Bedtime notices<\/dt><dd>Off/);
  assert.match(node('foot').textContent, /every 90 seconds\./);
  context.showStatus({});
  assert.equal(node('sub').textContent, 'The first check runs within 90 seconds');
});

test('a missing setting is left out instead of guessed, and values are escaped', () => {
  const { context, node } = card({});
  assert.equal(node('setPanel').hidden, true);
  assert.deepEqual([context.span(3600), context.span(600), context.within(60)], ['hour', '10 minutes', 'a minute']);
  assert.match(card({ camera: '<b>x' }).node('set').innerHTML, /&lt;b&gt;x/);
});

test('the package embeds this card', () => {
  assert.equal(pkg.assets['card.html'].text, html);
  assert.equal(pkg.assets['card.html'].sha256, createHash('sha256').update(html, 'utf8').digest('hex'));
});
