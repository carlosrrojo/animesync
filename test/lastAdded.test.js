const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const AnimeService = require('../src/animeService');

describe('AnimeService Last Added', () => {
    it('returns an array of anime objects with required fields', async () => {
        // Create mock provider for unit testing
        const mockProvider = {
            name: 'MockProvider',
            async getLastAdded() {
                return [
                    { id: 'test-anime-1', title: 'Test Anime 1', episodeCount: 12, type: 'TV', image: 'https://example.com/img1.jpg' },
                    { id: 'test-anime-2', title: 'Test Anime 2', episodeCount: 24, type: 'Movie', image: 'https://example.com/img2.jpg' }
                ];
            }
        };

        const service = new AnimeService();
        service.primary = mockProvider;

        const results = await service.getLastAdded('sub');
        assert.ok(Array.isArray(results));
        assert.equal(results.length, 2);
        assert.equal(results[0].id, 'test-anime-1');
        assert.equal(results[0].title, 'Test Anime 1');
        assert.equal(results[0].episodeCount, 12);
        assert.equal(results[0].type, 'TV');

        // Test caching
        const cachedResults = await service.getLastAdded('sub');
        assert.deepEqual(cachedResults, results);
    });
});
