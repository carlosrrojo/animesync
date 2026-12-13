const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { signProxyUrl, verifyProxyToken } = require('../src/proxyService');

describe('ProxyService Token Signing & Verification', () => {
    it('signs and verifies a valid proxy URL token', () => {
        const targetUrl = 'https://example.com/video/master.m3u8';
        const headers = { Referer: 'https://example.com/' };

        const signedUrl = signProxyUrl(targetUrl, headers, 3600);
        assert.ok(signedUrl.startsWith('/proxy/v1?t='));

        const token = new URLSearchParams(signedUrl.replace('/proxy/v1?', '')).get('t');
        assert.ok(token);

        const decoded = verifyProxyToken(token);
        assert.equal(decoded.targetUrl, targetUrl);
        assert.deepEqual(decoded.headers, headers);
        assert.ok(decoded.exp > Math.floor(Date.now() / 1000));
    });

    it('rejects tampered token signatures', () => {
        const targetUrl = 'https://example.com/video/segment.ts';
        const signedUrl = signProxyUrl(targetUrl, {}, 3600);
        const token = new URLSearchParams(signedUrl.replace('/proxy/v1?', '')).get('t');

        const [payload, sig] = token.split('.');
        const tamperedToken = `${payload}.${sig.slice(0, -2)}xx`;

        assert.throws(() => {
            verifyProxyToken(tamperedToken);
        }, /Invalid token signature/);
    });

    it('rejects expired tokens', () => {
        const targetUrl = 'https://example.com/video/segment.ts';
        // Token expired 10 seconds ago
        const signedUrl = signProxyUrl(targetUrl, {}, -10);
        const token = new URLSearchParams(signedUrl.replace('/proxy/v1?', '')).get('t');

        assert.throws(() => {
            verifyProxyToken(token);
        }, /Token has expired/);
    });
});
