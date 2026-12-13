const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const ConsumetProvider = require('../src/providers/ConsumetProvider');

describe('ConsumetProvider', () => {
    it('configures axios client timeout to default 10000ms and respects custom timeoutMs', () => {
        const mockClient = { client: { defaults: {} } };
        const defaultProvider = new ConsumetProvider({ source: 'hianime', client: mockClient });
        assert.equal(defaultProvider._timeoutMs, 10000);
        assert.equal(mockClient.client.defaults.timeout, 10000);

        const customClient = { client: { defaults: {} } };
        const customProvider = new ConsumetProvider({ source: 'animepahe', timeoutMs: 2500, client: customClient });
        assert.equal(customProvider._timeoutMs, 2500);
        assert.equal(customClient.client.defaults.timeout, 2500);
    });

    it('fails fast when search exceeds timeoutMs', async () => {
        const hangingClient = {
            client: { defaults: {} },
            search: () => new Promise(() => {}),
        };
        const provider = new ConsumetProvider({ source: 'hianime', timeoutMs: 40, client: hangingClient });

        await assert.rejects(
            () => provider.search('naruto'),
            /timed out after 40ms/
        );
    });

    it('returns empty array when getLastAdded times out', async () => {
        const hangingClient = {
            client: { defaults: {} },
            fetchRecentlyAdded: () => new Promise(() => {}),
        };
        const provider = new ConsumetProvider({ source: 'hianime', timeoutMs: 40, client: hangingClient });

        const items = await provider.getLastAdded();
        assert.deepEqual(items, []);
    });

    it('falls back to fetchRecentEpisodes when fetchRecentlyAdded is absent', async () => {
        const animePaheLikeClient = {
            client: { defaults: {} },
            async fetchRecentEpisodes() {
                return {
                    results: [
                        {
                            id: 'session-123',
                            title: 'One Piece',
                            episodeNumber: 1122,
                            episodeImage: 'https://cdn.example/ep.jpg',
                        },
                    ],
                };
            },
        };
        const provider = new ConsumetProvider({ source: 'animepahe', client: animePaheLikeClient });

        const items = await provider.getLastAdded();
        assert.equal(items.length, 1);
        assert.deepEqual(items[0], {
            id: 'session-123',
            title: 'One Piece',
            episodeCount: 1122,
            type: 'Anime',
            image: 'https://cdn.example/ep.jpg',
        });
    });

    it('applies baseUrl override and keeps Headers authority aligned', () => {
        const client = {
            baseUrl: 'https://animepahe.si',
            client: { defaults: {} },
            Headers(id) {
                return { authority: 'animepahe.si', referer: `${this.baseUrl}/${id || ''}` };
            },
        };

        new ConsumetProvider({
            source: 'animepahe',
            baseUrl: 'https://animepahe.su///',
            client,
        });

        assert.equal(client.baseUrl, 'https://animepahe.su');
        assert.equal(client.Headers('abc').authority, 'animepahe.su');
        assert.equal(client.Headers('abc').referer, 'https://animepahe.su/abc');
    });
});

