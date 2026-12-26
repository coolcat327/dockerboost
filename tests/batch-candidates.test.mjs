import test from 'node:test';
import assert from 'node:assert/strict';
import { candidateKey } from '../src/client/common/batch-images.js';
import { batchUpdate } from '../src/client/common/batch-candidates.js';

test('candidate identity preserves explicit Compose platforms across queue changes', () => {
  const key = platform => candidateKey({ image: 'nginx', platform });
  assert.equal(key(), key(''));
  assert.notEqual(key(), key('linux/arm64'));
  assert.notEqual(key('linux/arm64'), key('linux/arm64/v8'));
  assert.notEqual(key(), candidateKey({ image: 'redis' }));
});

test('synchronous bulk changes render only the final state and later changes still render', async () => {
  const rendered = [];
  let count = 0;
  const update = batchUpdate(() => rendered.push(count));
  for (let i = 0; i < 1000; i++) { count++; update(); }
  await Promise.resolve();
  assert.deepEqual(rendered, [1000]);
  count--;
  update();
  await Promise.resolve();
  assert.deepEqual(rendered, [1000, 999]);
});

test('only changed rows are rendered once per synchronous batch', async () => {
  const seen = [];
  const update = batchUpdate(rows => seen.push([...rows]));
  const first = {}, second = {};
  update(first); update(); update(first); update(second);
  await Promise.resolve();
  update(second);
  await Promise.resolve();
  assert.deepEqual(seen, [[first, second], [second]]);
});
