import test from 'node:test';
import assert from 'node:assert/strict';
import { matchPlatform } from '../src/client/common/image-selection.js';

test('bulk architecture resolves to the actual platform including its variant', () => {
  const platforms = ['linux/amd64', 'linux/arm/v7', 'linux/arm64/v8', 'linux/s390x'];
  assert.equal(matchPlatform(platforms, 'linux/arm64'), 'linux/arm64/v8');
  assert.equal(matchPlatform(platforms, 'linux/amd64'), 'linux/amd64');
  assert.equal(matchPlatform(platforms, 'linux/arm/v7'), 'linux/arm/v7');
  assert.equal(matchPlatform(platforms, 'linux/s390x'), 'linux/s390x');
  assert.equal(matchPlatform(platforms, 'linux/arm64/v9'), '');
  assert.equal(matchPlatform(['linux/arm/v7'], 'linux/arm64'), '');
  assert.equal(matchPlatform(['windows/arm64'], 'linux/arm64'), '');
  assert.equal(matchPlatform([], 'linux/arm64'), '');
});

test('exact platform is preferred over a variant even when returned later', () => {
  assert.equal(matchPlatform(['linux/arm64/v8', 'linux/arm64'], 'linux/arm64'), 'linux/arm64');
});

test('copy all waits for the entire queue, including failed or unsupported rows', async () => {
  const { batchCommandStatus } = await import('../src/client/common/batch-selection.js');
  const ready = { ready: true };
  assert.equal(batchCommandStatus([ready, { resolving: true }]), 'loadingPlatforms');
  assert.equal(batchCommandStatus([ready, { ready: false }]), 'incompleteBatch');
  assert.equal(batchCommandStatus([ready, ready]), '');
});
