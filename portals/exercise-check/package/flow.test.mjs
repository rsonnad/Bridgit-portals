import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const html = readFileSync(new URL('card.html', import.meta.url), 'utf8');
const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];

test('a disconnected pose session stops polling and makes no judgment request', async () => {
  const calls = [], delays = [], nodes = new Map();
  const context = {
    document: {getElementById(id) {
      if (!nodes.has(id)) nodes.set(id, {});
      return nodes.get(id);
    }},
    window: {scrollTo() {}, Bridgit: {async act(request) {
      calls.push(request);
      throw Error('offline');
    }}},
    performance: {now: () => 0},
    setTimeout(callback, delay) { delays.push(delay); callback(); }
  };
  vm.createContext(context);
  vm.runInContext(script, context);
  context.S = {session_id: 'test'};
  context.phase = 'frame';
  await context.poll();
  assert.deepEqual(delays, [400, 800, 1600, 3200]);
  assert.equal(calls.filter(call => call.path.endsWith('/stop')).length, 1);
  assert.equal(calls.some(call => call.path === '/v1/judgment'), false);
  assert.equal(context.polling, false);
  assert.equal(nodes.get('err').textContent, 'The phone stopped answering.');
  assert.equal(nodes.get('start').disabled, false);
});
