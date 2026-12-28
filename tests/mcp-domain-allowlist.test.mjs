import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { domainAllowed } from '../mcp/domain-allowlist.js';

describe('domainAllowed', () => {
  it('matches a wildcard against the domain and any subdomain depth', () => {
    for (const hostname of ['example.com', 'a.example.com', 'a.b.example.com']) {
      assert.equal(domainAllowed(hostname, ['*.example.com']), true, hostname);
    }
  });

  it('does not match look-alike domains', () => {
    for (const hostname of ['evilexample.com', 'example.com.evil.test', 'exampleXcom']) {
      assert.equal(domainAllowed(hostname, ['*.example.com']), false, hostname);
    }
  });

  it('matches a plain pattern exactly', () => {
    assert.equal(domainAllowed('example.com', ['example.com']), true);
    assert.equal(domainAllowed('a.example.com', ['example.com']), false);
    assert.equal(domainAllowed('a.example.com', ['example.com', '*.example.com']), true);
  });
});
