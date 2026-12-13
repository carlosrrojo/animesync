const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { createAppServer } = require('../src/server');

describe('Healthcheck Endpoint', () => {
    let instance;
    let baseUrl;

    before(async () => {
        instance = createAppServer({ dbPath: ':memory:' });
        await new Promise((resolve) => instance.server.listen(0, '127.0.0.1', resolve));
        baseUrl = `http://127.0.0.1:${instance.server.address().port}`;
    });

    after(async () => {
        await new Promise((resolve) => instance.server.close(resolve));
        instance.database.close();
    });

    it('returns HTTP 200 and status ok at /healthz', async () => {
        const res = await fetch(`${baseUrl}/healthz`);
        assert.equal(res.status, 200);

        const body = await res.json();
        assert.equal(body.status, 'ok');
        assert.equal(typeof body.uptime, 'number');
        assert.equal(typeof body.timestamp, 'number');
    });
});
