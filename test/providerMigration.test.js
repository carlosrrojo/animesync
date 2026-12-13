const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { createDatabase } = require('../src/db/database');
const { LibraryStore } = require('../src/db/libraryStore');
const { pickBestMatch } = require('../src/utils/animeTitleMatcher');
const { migrateDatabaseEntries } = require('../scripts/migrate-provider-ids');
const { createAppServer } = require('../src/server');

describe('Anime Title Matcher', () => {
    it('matches exact and differently-punctuated titles while distinguishing seasons', () => {
        const candidates = [
            { id: 'jjk-s2', title: 'JUJUTSU KAISEN Season 2' },
            { id: 'jjk-s1', title: 'JUJUTSU KAISEN' },
            { id: 'other', title: 'Attack on Titan' },
        ];

        assert.equal(pickBestMatch('Jujutsu Kaisen', candidates)?.id, 'jjk-s1');
        assert.equal(pickBestMatch('Jujutsu Kaisen 2nd Season', candidates)?.id, 'jjk-s2');
        assert.equal(pickBestMatch('Completely Different Show', candidates), null);

        // Matches romaji saved title against English primary title via altTitles
        const romajiCandidates = [
            { id: 'sword-s2', title: 'Reincarnated as a Sword Season 2', altTitles: ['Reincarnated as a Sword Season 2', 'Tensei shitara Ken deshita 2'] },
        ];
        assert.equal(pickBestMatch('Tensei Shitara Ken Deshita 2nd Season', romajiCandidates)?.id, 'sword-s2');
    });
});

describe('LibraryStore Provider ID Migration', () => {
    it('migrates watchlist and watch history while preserving progress and deduplicating collisions', () => {
        const database = createDatabase(':memory:');
        const store = new LibraryStore(database.db);

        // Legacy entry (newer progress) + already re-saved new entry (older progress)
        store.addToWatchlist({
            id: 'jujutsu-kaisen-534',
            title: 'Jujutsu Kaisen',
            image: 'https://hianime.at/old.jpg',
            type: 'TV',
            episodeCount: 24,
        });
        store.addToWatchlist({
            id: 'miruro-jjk',
            title: 'JUJUTSU KAISEN',
            image: 'https://anilist.example/jjk.jpg',
        });

        store.upsertWatchHistory({
            id: 'jujutsu-kaisen-534',
            title: 'Jujutsu Kaisen',
            episodeId: '10790',
            episodeNumber: '8',
            currentTime: 900,
            duration: 1440,
            updatedAt: 1700000500000,
        });
        store.upsertWatchHistory({
            id: 'miruro-jjk',
            title: 'JUJUTSU KAISEN',
            episodeId: '1',
            episodeNumber: '1',
            currentTime: 30,
            duration: 1440,
            updatedAt: 1700000100000,
        });

        const res = store.migrateAnimeId('jujutsu-kaisen-534', {
            id: 'miruro-jjk',
            title: 'JUJUTSU KAISEN',
            image: 'https://anilist.example/jjk.jpg',
            type: 'TV',
            episodeCount: 24,
        });

        assert.equal(res.migratedWatchlist, true);
        assert.equal(res.migratedHistory, true);

        const watch = store.getWatchlist();
        assert.equal(watch.length, 1);
        assert.equal(watch[0].id, 'miruro-jjk');
        assert.equal(watch[0].image, 'https://anilist.example/jjk.jpg');

        const hist = store.getWatchHistory();
        assert.equal(hist.length, 1);
        assert.equal(hist[0].id, 'miruro-jjk');
        assert.equal(hist[0].episodeNumber, '8');
        assert.equal(hist[0].currentTime, 900);

        database.close();
    });
});

describe('Batch Migration Script (migrateDatabaseEntries)', () => {
    it('supports dry-run and migrates only legacy IDs while skipping already-valid IDs', async () => {
        const database = createDatabase(':memory:');
        const store = new LibraryStore(database.db);

        store.addToWatchlist({ id: 'valid-miruro-id', title: 'One Piece', image: 'https://anilist.example/op.jpg' });
        store.addToWatchlist({ id: 'naruto-677', title: 'Naruto', image: 'https://hianime.at/naruto.jpg' });

        const mockProvider = {
            async getEpisodes(id) {
                if (id === 'valid-miruro-id') return [{ id: '1', number: '1' }];
                throw new Error('404');
            },
            async search(q) {
                if (q === 'Naruto') {
                    return [{ id: 'miruro-naruto', title: 'Naruto', image: 'https://anilist.example/naruto.jpg', episodeCount: 220, type: 'TV' }];
                }
                return [];
            },
        };

        // Dry run should not modify DB
        const drySummary = await migrateDatabaseEntries(store, mockProvider, { dryRun: true, delayMs: 0, logger: () => {} });
        assert.equal(drySummary.alreadyValid, 1);
        assert.equal(drySummary.migrated, 1);
        assert.ok(store.getWatchlist().some(w => w.id === 'naruto-677'));

        // Live run should migrate naruto-677 -> miruro-naruto
        const liveSummary = await migrateDatabaseEntries(store, mockProvider, { dryRun: false, delayMs: 0, logger: () => {} });
        assert.equal(liveSummary.alreadyValid, 1);
        assert.equal(liveSummary.migrated, 1);
        const ids = store.getWatchlist().map(w => w.id).sort();
        assert.deepEqual(ids, ['miruro-naruto', 'valid-miruro-id']);

        database.close();
    });
});

describe('Self-Healing Runtime Legacy ID Resolution', () => {
    it('auto-migrates legacy watchlist & history entries on /episodes and /stream requests', async () => {
        const mockAnimeService = {
            async search(q) {
                if (q.toLowerCase().includes('jujutsu')) {
                    return [{ id: 'miruro-jjk', title: 'JUJUTSU KAISEN', image: 'https://anilist.example/jjk.jpg', episodeCount: 24, type: 'TV' }];
                }
                if (q.toLowerCase().includes('naruto')) {
                    return [{ id: 'miruro-naruto', title: 'Naruto', image: 'https://anilist.example/naruto.jpg', episodeCount: 220, type: 'TV' }];
                }
                return [];
            },
            async getEpisodes(showId) {
                if (showId === 'miruro-jjk') return [{ id: '1', number: '1', title: 'Ep 1' }];
                if (showId === 'miruro-naruto') {
                    return [
                        { id: '1', number: '1', title: 'Enter Naruto' },
                        { id: '4', number: '4', title: 'Pass or Fail' },
                    ];
                }
                throw new Error('Not found');
            },
            async getStreamUrl(showId, epId) {
                if (showId === 'miruro-naruto' && epId === '4') {
                    return {
                        sources: [{ url: 'https://cdn.example/ep4.m3u8', quality: 'auto', format: 'hls' }],
                        selectedUrl: 'https://cdn.example/ep4.m3u8',
                        format: 'hls',
                        headers: { Referer: 'https://embed.example/' },
                        subtitles: [{ url: 'https://subs.example/en.vtt', lang: 'en', label: 'English', default: true }],
                    };
                }
                throw new Error('Not found');
            },
        };

        const instance = createAppServer({
            dbPath: ':memory:',
            animeService: mockAnimeService,
        });

        // Seed legacy HiAnime watchlist and watch history rows
        instance.libraryStore.addToWatchlist({
            id: 'jujutsu-kaisen-534',
            title: 'Jujutsu Kaisen',
            image: 'https://hianime.at/jjk.jpg',
        });
        instance.libraryStore.upsertWatchHistory({
            id: 'naruto-677',
            title: 'Naruto',
            image: 'https://hianime.at/naruto.jpg',
            episodeId: '98765',
            episodeNumber: '4',
            currentTime: 333,
            duration: 1400,
        });

        await new Promise(resolve => instance.server.listen(0, '127.0.0.1', resolve));
        const baseUrl = `http://127.0.0.1:${instance.server.address().port}`;

        try {
            // 1. Legacy watchlist click -> /episodes auto-migrates
            const epRes = await fetch(`${baseUrl}/api/anime/jujutsu-kaisen-534/episodes`);
            assert.equal(epRes.status, 200);
            const epJson = await epRes.json();
            assert.equal(epJson.episodes.length, 1);
            assert.equal(epJson.resolvedAnime.oldId, 'jujutsu-kaisen-534');
            assert.equal(epJson.resolvedAnime.id, 'miruro-jjk');

            const updatedWatchlist = instance.libraryStore.getWatchlist();
            assert.equal(updatedWatchlist.length, 1);
            assert.equal(updatedWatchlist[0].id, 'miruro-jjk');
            assert.equal(updatedWatchlist[0].image, 'https://anilist.example/jjk.jpg');

            // 2. Legacy Keep Watching resume -> /stream auto-migrates using saved episodeNumber "4"
            const streamRes = await fetch(`${baseUrl}/api/anime/naruto-677/stream?ep=98765`);
            assert.equal(streamRes.status, 200);
            const streamJson = await streamRes.json();
            assert.ok(streamJson.selectedUrl.startsWith('/proxy/v1?t='));
            assert.equal(streamJson.resolvedAnime.oldId, 'naruto-677');
            assert.equal(streamJson.resolvedAnime.id, 'miruro-naruto');
            assert.equal(streamJson.resolvedAnime.episodeId, '4');

            const updatedHistory = instance.libraryStore.getWatchHistory();
            assert.equal(updatedHistory.length, 1);
            assert.equal(updatedHistory[0].id, 'miruro-naruto');
            assert.equal(updatedHistory[0].episodeId, '4');
            assert.equal(updatedHistory[0].episodeNumber, '4');
            assert.equal(updatedHistory[0].currentTime, 333);
        } finally {
            await new Promise((resolve) => instance.server.close(resolve));
            instance.database.close();
        }
    });
});

