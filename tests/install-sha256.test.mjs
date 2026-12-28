import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { sha256 as sha256Hash } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
test('incremental file hashes match SHA-256 across padding and chunk boundaries', () => {
  for (const size of [0,1,55,56,63,64,65,127,128,1000000]) {
    const bytes = randomBytes(size), hash = sha256Hash.create();
    for (let i=0;i<size;i+=137) hash.update(bytes.subarray(i,i+137));
    assert.equal(bytesToHex(hash.digest()),createHash('sha256').update(bytes).digest('hex'));
  }
});

test('hash instances isolate state, respect byte offsets and finalize once', () => {
  const bytes = new TextEncoder().encode('prefix:abc:suffix');
  const a = sha256Hash.create(), b = sha256Hash.create();
  a.update(bytes.subarray(7, 9));
  b.update(new TextEncoder().encode('other'));
  a.update(bytes.subarray(9, 10));
  assert.equal(bytesToHex(a.digest()), createHash('sha256').update('abc').digest('hex'));
  assert.equal(bytesToHex(b.digest()), createHash('sha256').update('other').digest('hex'));
  assert.throws(() => bytesToHex(a.digest()));
  assert.throws(() => a.update(new Uint8Array([1])));
});
