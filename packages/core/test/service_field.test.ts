import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { normalizeServiceField } from '../src/utils/service.ts';
import { serializeAnalyticsEvent } from '../src/transport/analytics.ts';

describe('normalizeServiceField', () => {
  it('trims, replaces invalid characters and caps at 128', () => {
    assert.equal(normalizeServiceField('  web '), 'web');
    assert.equal(normalizeServiceField('My App/v2'), 'My-App-v2');
    assert.equal(normalizeServiceField('-_x'), 'x');
    assert.equal(normalizeServiceField('a'.repeat(200))?.length, 128);
    assert.equal(normalizeServiceField('  '), undefined);
    assert.equal(normalizeServiceField(42), undefined);
  });

  it('analytics events carry serviceName and serviceVersion', () => {
    const wire = serializeAnalyticsEvent({
      name: 'signup', kind: 'track', anonymousId: 'a', sessionId: 's', timestamp: '2026-12-15T00:00:00Z',
      serviceName: 'web', serviceVersion: 'web@1',
    } as never);
    assert.equal(wire.serviceName, 'web');
    assert.equal(wire.serviceVersion, 'web@1');
  });
});
