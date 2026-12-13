const BaseProvider = require('./BaseProvider');
const {
    ALLANIME_REFR,
    ALLANIME_BASE,
    ALLANIME_API,
    USER_AGENT,
} = require('./allanime/allanimeConstants');
const {
    decodeHexUrl,
    decodeTobeParsed,
} = require('./allanime/allanimeCrypto');

// GraphQL queries (from ani-cli v4.12)
const SEARCH_GQL = `query(
    $search: SearchInput
    $limit: Int
    $page: Int
    $translationType: VaildTranslationTypeEnumType
    $countryOrigin: VaildCountryOriginEnumType
) {
    shows(
        search: $search
        limit: $limit
        page: $page
        translationType: $translationType
        countryOrigin: $countryOrigin
    ) {
        edges {
            _id
            name
            availableEpisodes
            __typename
        }
    }
}`;

const EPISODES_LIST_GQL = `query ($showId: String!) {
    show(_id: $showId) {
        _id
        availableEpisodesDetail
    }
}`;

const EPISODE_EMBED_GQL = `query (
    $showId: String!
    $translationType: VaildTranslationTypeEnumType!
    $episodeString: String!
) {
    episode(
        showId: $showId
        translationType: $translationType
        episodeString: $episodeString
    ) {
        episodeString
        sourceUrls
    }
}`;

class AllAnimeProvider extends BaseProvider {
    get name() {
        return 'AllAnime (Sub: JP Audio / EN+ES Sub)';
    }

    // ── Public interface ────────────────────────────────────────────

    async search(query, mode = 'sub') {
        const variables = {
            search: { allowAdult: false, allowUnknown: false, query },
            limit: 40,
            page: 1,
            translationType: 'sub', // Enforce Japanese audio with subtitles
            countryOrigin: 'ALL',
        };

        const data = await this._gqlPost(SEARCH_GQL, variables);
        const edges = data?.data?.shows?.edges || [];

        return edges
            .filter(e => {
                const eps = e.availableEpisodes?.sub;
                return eps && eps > 0;
            })
            .map(e => ({
                id: e._id,
                title: e.name,
                episodeCount: e.availableEpisodes?.sub || 0,
                type: e.__typename || 'Anime',
            }));
    }

    async getEpisodes(showId, mode = 'sub') {
        const data = await this._gqlPost(EPISODES_LIST_GQL, { showId });
        const detail = data?.data?.show?.availableEpisodesDetail;
        if (!detail || !detail.sub) return [];

        // detail.sub is an array like ["1","2","3.5",...]
        const sorted = [...detail.sub].sort((a, b) => parseFloat(a) - parseFloat(b));
        return sorted.map(ep => ({
            id: String(ep),
            number: String(ep),
        }));
    }

    async getStreamUrl(showId, episodeString, mode = 'sub') {
        const variables = { showId, translationType: 'sub', episodeString };
        const data = await this._gqlPost(EPISODE_EMBED_GQL, variables);
        const episode = data?.data?.episode;

        if (!episode?.sourceUrls) {
            return { sources: [], selectedUrl: null, format: 'hls', headers: {} };
        }

        // Parse raw sourceUrls — each has sourceName + sourceUrl (obfuscated)
        const rawSources = this._parseSourceUrls(episode.sourceUrls, data);

        // Resolve each provider into direct links (parallel, with timeout)
        const allLinks = [];
        const resolvePromises = rawSources.map(async (src) => {
            try {
                const links = await this._getLinks(src.url);
                allLinks.push(...links);
            } catch (err) {
                console.error(`[AllAnime] Failed to resolve ${src.name}:`, err.message);
            }
        });

        await Promise.allSettled(resolvePromises);

        // Sort by quality descending
        allLinks.sort((a, b) => (parseInt(b.quality) || 0) - (parseInt(a.quality) || 0));

        // Pick best source, preferring HLS
        const best = allLinks.find(l => l.format === 'hls') || allLinks[0] || null;

        return {
            sources: allLinks,
            selectedUrl: best?.url || null,
            format: best?.format || 'hls',
            headers: best?.headers || { Referer: ALLANIME_REFR },
            subtitles: best?.subtitles || [],
        };
    }

    // ── Private helpers ─────────────────────────────────────────────

    /**
     * POST a GraphQL query to AllAnime with timeout.
     */
    async _gqlPost(query, variables) {
        const resp = await fetch(`${ALLANIME_API}/api`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Referer': ALLANIME_REFR,
                'User-Agent': USER_AGENT,
            },
            body: JSON.stringify({ query, variables }),
            signal: AbortSignal.timeout(8000),
        });

        if (!resp.ok) {
            throw new Error(`AllAnime API returned ${resp.status}`);
        }

        return resp.json();
    }

    /**
     * Parse the sourceUrls array from the episode embed response.
     */
    _parseSourceUrls(sourceUrls, fullResponse) {
        const results = [];

        // Check if there's a "tobeparsed" blob in the raw JSON
        const rawStr = JSON.stringify(fullResponse);
        const tobeParsedMatch = rawStr.match(/"tobeparsed":"([^"]*)"/);

        if (tobeParsedMatch) {
            const decoded = decodeTobeParsed(tobeParsedMatch[1]);
            results.push(...decoded);
        } else {
            // Parse directly from the sourceUrls array
            for (const src of sourceUrls) {
                if (!src.sourceUrl) continue;
                const url = src.sourceUrl.startsWith('--')
                    ? decodeHexUrl(src.sourceUrl.substring(2))
                    : src.sourceUrl;
                results.push({ name: src.sourceName || 'unknown', url });
            }
        }

        return results;
    }

    /**
     * Fetch a provider endpoint and extract direct video links with timeout.
     */
    async _getLinks(providerPath) {
        const url = `https://${ALLANIME_BASE}${providerPath}`;

        const resp = await fetch(url, {
            headers: {
                'Referer': ALLANIME_REFR,
                'User-Agent': USER_AGENT,
            },
            signal: AbortSignal.timeout(8000),
        });

        if (!resp.ok) return [];

        const text = await resp.text();
        let json;
        try {
            json = JSON.parse(text);
        } catch {
            return [];
        }

        const links = [];
        const referer = this._extractReferer(json) || ALLANIME_REFR;

        if (json.links) {
            for (const link of json.links) {
                if (link.link) {
                    links.push({
                        url: link.link,
                        quality: link.resolutionStr || 'default',
                        format: link.link.includes('.m3u8') ? 'hls' : 'mp4',
                        headers: { Referer: referer },
                    });
                }
                if (link.hls) {
                    links.push({
                        url: link.hls,
                        quality: link.resolutionStr || 'default',
                        format: 'hls',
                        headers: { Referer: referer },
                    });
                }
            }
        }

        // Handle HLS master playlist with English or Spanish subtitles
        if (json.links && json.links.length > 0) {
            const preferredLink = json.links.find(l =>
                l.hls && (
                    l.hardsub_lang === 'en-US' ||
                    l.hardsub_lang === 'es-ES' ||
                    l.hardsub_lang === 'es-LA' ||
                    l.hardsub_lang === 'en' ||
                    l.hardsub_lang === 'es'
                )
            );
            if (preferredLink) {
                links.push({
                    url: preferredLink.hls,
                    quality: 'auto',
                    format: 'hls',
                    headers: { Referer: referer },
                });
            }
        }

        // If we got a single master m3u8, try to parse its sub-streams
        const masterLinks = links.filter(l => l.format === 'hls' && l.url.includes('master.m3u8'));
        for (const master of masterLinks) {
            try {
                const m3u8Links = await this._parseM3u8Master(master.url, referer);
                links.push(...m3u8Links);
            } catch {
                // master m3u8 parse failed; keep the master URL itself
            }
        }

        return links;
    }

    /**
     * Parse a master M3U8 playlist to extract quality-specific streams.
     */
    async _parseM3u8Master(masterUrl, referer) {
        const resp = await fetch(masterUrl, {
            headers: {
                'Referer': referer,
                'User-Agent': USER_AGENT,
            },
            signal: AbortSignal.timeout(8000),
        });

        if (!resp.ok) return [];

        const text = await resp.text();
        if (!text.includes('#EXTM3U')) return [];

        const baseUrl = masterUrl.substring(0, masterUrl.lastIndexOf('/') + 1);
        const lines = text.split('\n');
        const streams = [];

        for (let i = 0; i < lines.length; i++) {
            const line = lines[i].trim();
            if (line.startsWith('#EXT-X-STREAM-INF')) {
                const resMatch = line.match(/RESOLUTION=\d+x(\d+)/);
                const quality = resMatch ? resMatch[1] + 'p' : 'unknown';
                const nextLine = lines[i + 1]?.trim();
                if (nextLine && !nextLine.startsWith('#')) {
                    const streamUrl = nextLine.startsWith('http')
                        ? nextLine
                        : baseUrl + nextLine;
                    streams.push({
                        url: streamUrl,
                        quality,
                        format: 'hls',
                        headers: { Referer: referer },
                    });
                }
            }
        }

        return streams;
    }

    /**
     * Extract a referrer from the provider JSON response.
     */
    _extractReferer(json) {
        const str = JSON.stringify(json);
        const match = str.match(/"Referer":"([^"]*)"/);
        return match ? match[1] : null;
    }
}

module.exports = AllAnimeProvider;
