const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { createDatabase } = require('../src/db/database');
const { LibraryStore, MAX_HISTORY_ITEMS } = require('../src/db/libraryStore');

describe('LibraryStore (SQLite)', () => {
    it('manages watch history with ordering, 24-item cap, import merge, and deletion', () => {
        const database = createDatabase(':memory:');
        const store = new LibraryStore(database.db);

        // Insert 26 items to verify 24-item cap keeps the most recent
        for (let i = 1; i <= 26; i++) {
            store.upsertWatchHistory({
                id: `anime-${i}`,
                title: `Anime ${i}`,
                image: `https://example.com/${i}.jpg`,
                episodeId: `ep-${i}`,
                episodeNumber: String(i),
                currentTime: i * 10,
                duration: 1400,
                updatedAt: 1700000000000 + i * 1000,
            });
        }

        const list = store.getWatchHistory();
        assert.equal(list.length, MAX_HISTORY_ITEMS);
        assert.equal(list[0].id, 'anime-26');
        assert.equal(list[list.length - 1].id, 'anime-3');

        // Import should not overwrite newer progress, but should update older progress
        store.importWatchHistory([
            {
                id: 'anime-26',
                title: 'Stale Title',
                episodeId: 'ep-1',
                episodeNumber: '1',
                currentTime: 5,
                duration: 1400,
                updatedAt: 1700000000001, // older than existing
            },
            {
                id: 'anime-25',
                title: 'Updated Anime 25',
                episodeId: 'ep-99',
                episodeNumber: '99',
                currentTime: 555,
                duration: 1440,
                updatedAt: 1700009999999, // newer than existing
            },
        ]);

        const afterImport = store.getWatchHistory();
        const a26 = afterImport.find(x => x.id === 'anime-26');
        const a25 = afterImport.find(x => x.id === 'anime-25');
        assert.equal(a26.title, 'Anime 26');
        assert.equal(a26.currentTime, 260);
        assert.equal(a25.title, 'Updated Anime 25');
        assert.equal(a25.currentTime, 555);
        assert.equal(afterImport[0].id, 'anime-25');

        // Remove one item
        assert.equal(store.removeWatchHistoryItem('anime-25'), true);
        assert.equal(store.removeWatchHistoryItem('nonexistent'), false);
        assert.equal(store.getWatchHistory().some(x => x.id === 'anime-25'), false);

        // Clear all
        store.clearWatchHistory();
        assert.equal(store.getWatchHistory().length, 0);

        database.close();
    });

    it('manages personal watchlist CRUD and metadata lookup', () => {
        const database = createDatabase(':memory:');
        const store = new LibraryStore(database.db);

        const saved = store.addToWatchlist({
            id: 'frieren-1',
            title: 'Frieren: Beyond Journey\'s End',
            image: 'https://example.com/frieren.jpg',
            type: 'TV',
            episodeCount: 28,
        });

        assert.equal(saved.id, 'frieren-1');
        assert.equal(saved.title, 'Frieren: Beyond Journey\'s End');
        assert.equal(saved.type, 'TV');
        assert.equal(saved.episodeCount, '28');

        const list = store.getWatchlist();
        assert.equal(list.length, 1);

        const meta = store.getSavedShowMetadata('frieren-1');
        assert.equal(meta.title, 'Frieren: Beyond Journey\'s End');
        assert.equal(meta.inWatchlist, true);
        assert.equal(meta.inHistory, false);

        assert.equal(store.removeFromWatchlist('frieren-1'), true);
        assert.equal(store.removeFromWatchlist('frieren-1'), false);
        assert.equal(store.getWatchlist().length, 0);

        database.close();
    });
});

