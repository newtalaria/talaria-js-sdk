import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { isSensitiveKey, scrubValue, setScrubFields } from '../src/utils/scrub.ts';

describe('scrubFields', () => {
  afterEach(() => setScrubFields([]));

  it('adds names on top of the defaults, case and separators ignored', () => {
    setScrubFields(['customerRef', 'ird_number']);
    assert.equal(isSensitiveKey('customer_ref'), true);
    assert.equal(isSensitiveKey('billing.IRD-Number'), true);
    assert.equal(isSensitiveKey('password'), true);
    assert.deepEqual(scrubValue({ customerRef: 'C1', plan: 'pro' }), { customerRef: '[Filtered]', plan: 'pro' });
  });

  it('a new list replaces the previous extras', () => {
    setScrubFields(['alpha']);
    setScrubFields(['beta']);
    assert.equal(isSensitiveKey('alpha'), false);
    assert.equal(isSensitiveKey('beta'), true);
  });

  it('ignores junk', () => {
    setScrubFields([1 as unknown as string, '', '--']);
    assert.equal(isSensitiveKey('anything'), false);
  });
});
