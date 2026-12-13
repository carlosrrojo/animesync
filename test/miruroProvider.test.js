const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const MiruroProvider = require('../src/providers/MiruroProvider');

function mockResponse(body, { status = 200 } = {}) {
    const text = typeof body === 'string' ? body : JSON.stringify(body);
    return {
        ok: status >= 200 && status < 300,
        status,
        async text() {
            return text;
        },
    };
}

describe('MiruroProvider', () => {
    it('unflattens SvelteKit devalue indexed arrays accurately', () => {
        const flat = [
            { items: 1, empty: -6 },
            [2],
            { id: 3, title: 4 },
            'show-1',
            { english: 5, romaji: 6 },
            'Naruto',
            'NARUTO',
        ];
        const hydrated = MiruroProvider.unflattenDevalue(flat);
        assert.deepEqual(hydrated, {
            items: [{ id: 'show-1', title: { english: 'Naruto', romaji: 'NARUTO' } }],
            empty: null,
        });
    });

    it('filters subtitles strictly to WebVTT English and Spanish tracks without false positives', () => {
        const raw = [
            { language: 'fr', label: 'French (- Francais(France))', file: 'https://cdn.example/fr.vtt', format: 'vtt', default: false },
            { language: 'ch', label: 'Chinese (Simplified)', file: 'https://cdn.example/zh.vtt', format: 'vtt', default: false },
            { language: 'ja', label: 'Japanese', file: 'https://cdn.example/ja.vtt', format: 'vtt', default: false },
            { language: 'po', label: 'Portuguese (Brasil)', file: 'https://cdn.example/pt.vtt', format: 'vtt', default: false },
            { language: 'en', label: 'English (ASS)', file: 'https://cdn.example/en.ass', format: 'ass', default: true },
            { language: 'sp', label: 'Spanish (- Espanol)', file: 'https://cdn.example/es-la.vtt', format: 'vtt', default: false },
            { language: 'sp', label: 'Spanish (- Espanol(Espana))', file: 'https://cdn.example/es-es.vtt', format: 'vtt', default: false },
            { language: 'en', label: 'English', file: 'https://cdn.example/en.vtt', format: 'vtt', default: true },
            { language: 'en', label: 'English (2)', file: 'https://cdn.example/en-mirror.vtt', format: 'vtt', default: false },
        ];

        const filtered = MiruroProvider.filterVttSubtitles(raw);
        assert.deepEqual(filtered, [
            { url: 'https://cdn.example/en.vtt', lang: 'en', label: 'English', default: true },
            { url: 'https://cdn.example/es-la.vtt', lang: 'es', label: 'Spanish', default: false },
            { url: 'https://cdn.example/es-es.vtt', lang: 'es', label: 'Spanish (Spain)', default: false },
        ]);
    });

    it('parses search results from /search/__data.json', async () => {
        const searchPayload = {
            type: 'data',
            nodes: [
                { type: 'data', data: [{ baseUrl: 1 }, 'https://miruro.cx'] },
                {
                    type: 'data',
                    data: [
                        { items: 1 },
                        [2],
                        { id: 3, title: 4, cover_url: 7, format: 8, episode_counts: 9 },
                        'abc123',
                        { english: 5, romaji: 6 },
                        'JUJUTSU KAISEN',
                        'Jujutsu Kaisen',
                        'https://img.example/jjk.jpg',
                        'TV',
                        { sub: 10 },
                        24,
                    ],
                },
            ],
        };

        const provider = new MiruroProvider({
            fetchImpl: async (url) => {
                assert.equal(url, 'https://miruro.cx/search/__data.json?q=jujutsu');
                return mockResponse(searchPayload);
            },
        });

        const results = await provider.search('jujutsu');
        assert.deepEqual(results, [
            {
                id: 'abc123',
                title: 'JUJUTSU KAISEN',
                altTitles: ['JUJUTSU KAISEN', 'Jujutsu Kaisen'],
                image: 'https://img.example/jjk.jpg',
                episodeCount: 24,
                type: 'TV',
            },
        ]);
    });

    it('parses getLastAdded from streamed /__data.json chunks', async () => {
        const ndjson = [
            JSON.stringify({ type: 'data', nodes: [{ type: 'data', data: [{}] }] }),
            JSON.stringify({
                type: 'chunk',
                id: 1,
                data: [
                    { sub: 1 },
                    [2, 2], // duplicate should be deduplicated
                    { animeId: 3, title: 4, coverUrl: 6, format: 7, episodeCounts: 8 },
                    'recent-1',
                    { romaji: 5 },
                    'New Seasonal Show',
                    'https://img.example/new.jpg',
                    'TV',
                    { sub: 9 },
                    11,
                ],
            }),
        ].join('\n');

        const provider = new MiruroProvider({
            fetchImpl: async () => mockResponse(ndjson),
        });

        const items = await provider.getLastAdded();
        assert.deepEqual(items, [
            {
                id: 'recent-1',
                title: 'New Seasonal Show',
                image: 'https://img.example/new.jpg',
                episodeCount: 11,
                type: 'TV',
            },
        ]);
    });

    it('follows SvelteKit watch redirects for getEpisodes and fails over to a healthy HLS stream with VTT subtitles', async () => {
        const watchNdjson = [
            JSON.stringify({ type: 'data', nodes: [{ type: 'data', data: [{}] }] }),
            JSON.stringify({
                type: 'chunk',
                id: 4,
                data: [
                    { episodes: 1 },
                    [2, 5],
                    { number: 3, title: 4 },
                    2,
                    'Second Ep',
                    { number: 6, title: 7 },
                    1,
                    'First Ep',
                ],
            }),
            JSON.stringify({
                type: 'chunk',
                id: 5,
                data: [
                    { tracks: 1 },
                    [2],
                    { track: 3, providers: 4 },
                    'ssub',
                    [5],
                    { provider: 6, servers: 7, subtitles: 18 },
                    'bee',
                    [8, 13],
                    { server: 9, headers: 10, streams: 11 },
                    'dead-srv',
                    { Referer: 12 },
                    [23],
                    'https://embed.example/',
                    { server: 14, headers: 15, streams: 16 },
                    'live-srv',
                    { Referer: 12, Origin: 17 },
                    [24],
                    'https://embed.example',
                    [19, 21],
                    { language: 20, label: 25, file: 26, format: 27, default: 28 },
                    'en',
                    { language: 22, label: 29, file: 30, format: 27, default: 31 },
                    'sp',
                    { url: 32, format: 33 },
                    { url: 34, format: 33 },
                    'English',
                    'https://subs.example/en.vtt',
                    'vtt',
                    true,
                    'Spanish',
                    'https://subs.example/es.vtt',
                    false,
                    'https://dead.example/master.m3u8',
                    'hls',
                    'https://live.example/master.m3u8',
                ],
            }),
        ].join('\n');

        const fetchImpl = async (url) => {
            if (url.includes('/watch/show1/x/__data.json')) {
                return mockResponse({ type: 'redirect', location: '/watch/show1/my-show?ep=1' });
            }
            if (url.includes('/watch/show1/my-show/__data.json')) {
                return mockResponse(watchNdjson);
            }
            if (url === 'https://dead.example/master.m3u8') {
                return mockResponse('error', { status: 502 });
            }
            if (url === 'https://live.example/master.m3u8') {
                return mockResponse('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000\nindex.m3u8');
            }
            if (url === 'https://subs.example/en.vtt') {
                return mockResponse('WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nHello');
            }
            return mockResponse('not found', { status: 404 });
        };

        const provider = new MiruroProvider({ fetchImpl });

        const episodes = await provider.getEpisodes('show1');
        assert.deepEqual(episodes, [
            { id: '1', number: '1', title: 'First Ep' },
            { id: '2', number: '2', title: 'Second Ep' },
        ]);

        const stream = await provider.getStreamUrl('show1', '1');
        assert.equal(stream.selectedUrl, 'https://live.example/master.m3u8');
        assert.equal(stream.format, 'hls');
        assert.deepEqual(stream.headers, {
            Referer: 'https://embed.example/',
            Origin: 'https://embed.example',
        });
        assert.equal(stream.subtitles.length, 2);
        assert.equal(stream.subtitles[0].lang, 'en');
        assert.equal(stream.subtitles[1].lang, 'es');
    });
});

