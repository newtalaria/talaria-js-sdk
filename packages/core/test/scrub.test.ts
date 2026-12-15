import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { FILTERED, isSensitiveKey, scrubJson, scrubValue } from '../src/utils/scrub.js';

describe('default scrubber (C30)', () => {
  it('matches credential key names, ignoring case and separators', () => {
    for (const key of ['password', 'X-Api-Key', 'api_key', 'Authorization', 'csrf_token', 'set-cookie', 'clientSecret', 'card_number', 'cvv']) {
      assert.equal(isSensitiveKey(key), true, key);
    }
    for (const key of ['gen_ai.usage.input_tokens', 'cache.key', 'author', 'service', 'route', 'sessionId']) {
      assert.equal(isSensitiveKey(key), false, key);
    }
  });

  it('filters nested values and keeps the rest', () => {
    const input = { user: { name: 'a', password: 'p' }, headers: [{ authorization: 'Bearer x' }], ok: 1 };
    assert.deepEqual(scrubValue(input), { user: { name: 'a', password: FILTERED }, headers: [{ authorization: FILTERED }], ok: 1 });
    const clean = { a: { b: 1 } };
    assert.equal(scrubValue(clean), clean);
  });

  it('scrubs extra JSON and leaves non-JSON alone', () => {
    assert.deepEqual(JSON.parse(scrubJson('{"token":"t","n":2}')), { token: FILTERED, n: 2 });
    assert.equal(scrubJson('not json'), 'not json');
  });
});
