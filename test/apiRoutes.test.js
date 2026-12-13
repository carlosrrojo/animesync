const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { createAppServer } = require('../src/server');

describe('API Routes & Static Serving', () => {
    let instance;
    let baseUrl;

    before(async () => {
        const mockAnimeService = {
            async search(q) {
                return [
                    {
                        id: 'mock-show-1',
                        title: `Result for ${q}`,
                        image: 'https://example.com/poster.jpg',
                        type: 'TV',
                        episodeCount: 12,
                    },
                ];
            },
            async getLastAdded() {
                return [
                    {
                        id: 'recent-1',
                        title: 'Recent Anime',
                        image: 'https://example.com/recent.jpg',
                        type: 'TV',
                        episodeCount: 6,
                    },
                ];
            },
            async getEpisodes(id) {
                if (id === 'mock-show-1') {
                    return [{ id: 'ep-1', number: '1', title: 'Episode 1' }];
                }
                return [];
            },
            async getStreamUrl(id, ep) {
                if (id === 'mock-show-1' && ep === 'ep-1') {
                    return {
                        sources: [{ url: 'https://cdn.example/video.m3u8', quality: 'auto', format: 'hls' }],
                        selectedUrl: 'https://cdn.example/video.m3u8',
                        format: 'hls',
                        headers: { Referer: 'https://provider.example/' },
                        subtitles: [{ url: 'https://cdn.example/en.vtt', lang: 'en', label: 'English', default: true }],
                    };
                }
                return null;
            },
        };

        instance = createAppServer({
            dbPath: ':memory:',
            animeService: mockAnimeService,
        });

        await new Promise((resolve) => instance.server.listen(0, '127.0.0.1', resolve));
        baseUrl = `http://127.0.0.1:${instance.server.address().port}`;
    });

    after(async () => {
        await new Promise((resolve) => instance.server.close(resolve));
        instance.database.close();
    });

    it('serves index.html with no-store cache headers', async () => {
        const res = await fetch(`${baseUrl}/`);
        assert.equal(res.status, 200);
        assert.match(res.headers.get('cache-control') || '', /no-store/i);
        const html = await res.text();
        assert.match(html, /AnimeSync/);
        assert.doesNotMatch(html, /discord-sdk/i);
    });

    it('supports watch history CRUD via /api/history', async () => {
        const putRes = await fetch(`${baseUrl}/api/history/show-1`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                title: 'Show One',
                image: 'https://example.com/1.jpg',
                episodeId: 'ep-2',
                episodeNumber: '2',
                currentTime: 120,
                duration: 1400,
            }),
        });
        assert.equal(putRes.status, 200);
        const putBody = await putRes.json();
        assert.equal(putBody.item.id, 'show-1');
        assert.equal(putBody.item.currentTime, 120);

        const listRes = await fetch(`${baseUrl}/api/history`);
        assert.equal(listRes.status, 200);
        const listBody = await listRes.json();
        assert.equal(listBody.items.length, 1);
        assert.equal(listBody.items[0].id, 'show-1');

        const delRes = await fetch(`${baseUrl}/api/history/show-1`, { method: 'DELETE' });
        assert.equal(delRes.status, 200);
        assert.equal((await delRes.json()).removed, true);

        const emptyRes = await fetch(`${baseUrl}/api/history`);
        assert.equal((await emptyRes.json()).items.length, 0);
    });

    it('supports watchlist CRUD via /api/watchlist', async () => {
        const putRes = await fetch(`${baseUrl}/api/watchlist/show-2`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                title: 'Show Two',
                image: 'https://example.com/2.jpg',
                type: 'Movie',
                episodeCount: 1,
            }),
        });
        assert.equal(putRes.status, 200);
        assert.equal((await putRes.json()).item.title, 'Show Two');

        const listRes = await fetch(`${baseUrl}/api/watchlist`);
        assert.equal(listRes.status, 200);
        assert.equal((await listRes.json()).items.length, 1);

        const delRes = await fetch(`${baseUrl}/api/watchlist/show-2`, { method: 'DELETE' });
        assert.equal(delRes.status, 200);
        assert.equal((await delRes.json()).removed, true);
    });

    it('exposes catalog and signed stream endpoints without authentication', async () => {
        const searchRes = await fetch(`${baseUrl}/api/anime/search?q=naruto`);
        assert.equal(searchRes.status, 200);
        const searchBody = await searchRes.json();
        assert.equal(searchBody.results.length, 1);

        const lastAddedRes = await fetch(`${baseUrl}/api/anime/last-added`);
        assert.equal(lastAddedRes.status, 200);
        assert.equal((await lastAddedRes.json()).results[0].id, 'recent-1');

        const epRes = await fetch(`${baseUrl}/api/anime/mock-show-1/episodes`);
        assert.equal(epRes.status, 200);
        assert.equal((await epRes.json()).episodes[0].id, 'ep-1');

        const streamRes = await fetch(`${baseUrl}/api/anime/mock-show-1/stream?ep=ep-1`);
        assert.equal(streamRes.status, 200);
        const streamBody = await streamRes.json();
        assert.ok(streamBody.selectedUrl.startsWith('/proxy/v1?t='));
        assert.ok(streamBody.subtitles[0].url.startsWith('/proxy/v1?t='));
    });
});

