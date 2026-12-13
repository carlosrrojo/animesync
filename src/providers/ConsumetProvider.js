const { ANIME } = require('@consumet/extensions');
const BaseProvider = require('./BaseProvider');

/**
 * ConsumetProvider — Uses @consumet/extensions library.
 * Configured strictly for Japanese audio with English and Spanish subtitles.
 *
 * Supported sub-providers:
 *   - Hianime    (Japanese audio, English/Spanish subtitles) [DEFAULT]
 *   - AnimePahe  (Japanese audio, English subtitles)
 *   - AnimeKai   (Japanese audio, English subtitles)
 */

const DEFAULT_TIMEOUT_MS = 10000;

const AVAILABLE_SOURCES = {
    hianime:    'Hianime',
    animepahe:  'AnimePahe',
    animekai:   'AnimeKai',
    animeunity: 'AnimeUnity',
};

class ConsumetProvider extends BaseProvider {
    constructor(options = {}) {
        super();

        const sourceKey = (options.source || process.env.CONSUMET_SOURCE || 'hianime').toLowerCase();
        const className = AVAILABLE_SOURCES[sourceKey];

        if (!options.client && (!className || !ANIME[className])) {
            const available = Object.keys(AVAILABLE_SOURCES).join(', ');
            throw new Error(`Unknown Consumet source "${sourceKey}". Available: ${available}`);
        }

        const parsedTimeout = Number(options.timeoutMs ?? process.env.CONSUMET_TIMEOUT_MS);
        this._timeoutMs = Number.isFinite(parsedTimeout) && parsedTimeout > 0
            ? parsedTimeout
            : DEFAULT_TIMEOUT_MS;

        this._sourceName = className || options.source || 'Custom';
        this._client = options.client || new ANIME[className]();

        // Enforce axios request timeout so unreachable upstream providers fail fast
        if (this._client?.client?.defaults) {
            this._client.client.defaults.timeout = this._timeoutMs;
        }

        // Optional base URL override for mirror/domain rotation
        const baseUrlOverride = (options.baseUrl || process.env.CONSUMET_BASE_URL || '').trim();
        if (baseUrlOverride) {
            const normalizedUrl = baseUrlOverride.replace(/\/+$/, '');
            this._client.baseUrl = normalizedUrl;

            // Keep AnimePahe's dynamic authority header aligned with the overridden host
            if (typeof this._client.Headers === 'function') {
                try {
                    const host = new URL(normalizedUrl).host;
                    const origHeaders = this._client.Headers.bind(this._client);
                    this._client.Headers = (...args) => ({
                        ...origHeaders(...args),
                        authority: host,
                    });
                } catch {
                    // Ignore invalid URL parse; underlying request will surface the error
                }
            }
        }

        console.log(`[ConsumetProvider] Using Japanese audio source: ${this._sourceName} (timeout: ${this._timeoutMs}ms)`);
    }

    get name() {
        return `Consumet/${this._sourceName} (JP Audio / EN+ES Sub)`;
    }

    _withTimeout(promise, operation) {
        let timer;
        return Promise.race([
            promise,
            new Promise((_, reject) => {
                timer = setTimeout(() => {
                    reject(new Error(`Consumet/${this._sourceName} ${operation} timed out after ${this._timeoutMs}ms`));
                }, this._timeoutMs);
            }),
        ]).finally(() => clearTimeout(timer));
    }

    // ── Search ──────────────────────────────────────────────────────

    async search(query, mode = 'sub') {
        const data = await this._withTimeout(this._client.search(query), 'search');
        const results = data.results || [];

        return results.map(r => ({
            id: r.id,
            title: r.title || r.name || r.id,
            episodeCount: r.totalEpisodes || r.episodes || 0,
            type: r.type || 'Anime',
            image: r.image || r.poster || null,
        }));
    }

    // ── Last Added ──────────────────────────────────────────────────

    async getLastAdded(mode = 'sub') {
        const recentMethod = typeof this._client.fetchRecentlyAdded === 'function'
            ? 'fetchRecentlyAdded'
            : typeof this._client.fetchRecentEpisodes === 'function'
                ? 'fetchRecentEpisodes'
                : typeof this._client.fetchRecentlyUpdated === 'function'
                    ? 'fetchRecentlyUpdated'
                    : null;

        if (!recentMethod) return [];

        try {
            const data = await this._withTimeout(this._client[recentMethod](), recentMethod);
            const results = data.results || [];
            if (results.length > 0) {
                return results.map(r => ({
                    id: r.id,
                    title: r.title || r.name || r.id,
                    episodeCount: r.totalEpisodes || r.episodes || r.episodeNumber || 0,
                    type: r.type || 'Anime',
                    image: r.image || r.poster || r.episodeImage || null,
                }));
            }
        } catch (err) {
            console.warn(`[ConsumetProvider] ${recentMethod} failed: ${err.message}`);
        }
        return [];
    }

    // ── Episodes ────────────────────────────────────────────────────

    async getEpisodes(showId, mode = 'sub') {
        const info = await this._withTimeout(this._client.fetchAnimeInfo(showId), 'fetchAnimeInfo');
        if (!info.episodes || info.episodes.length === 0) return [];

        // Return standardized episode objects, sorted by number
        const sorted = [...info.episodes].sort((a, b) => (parseFloat(a.number) || 0) - (parseFloat(b.number) || 0));
        return sorted.map(ep => ({
            id: String(ep.id),
            number: String(ep.number || ep.id),
            title: ep.title,
        }));
    }

    // ── Stream Sources ──────────────────────────────────────────────

    async getStreamUrl(showId, episodeIdentifier, mode = 'sub') {
        let episodeId = episodeIdentifier;

        // Resolve episode ID cleanly: first check if episodeIdentifier matches an episode's ID
        const episodes = await this.getEpisodes(showId, mode);
        const matchById = episodes.find(ep => ep.id === episodeIdentifier);

        if (matchById) {
            episodeId = matchById.id;
        } else {
            // If not found by ID, check if it matches an episode number (e.g. "1")
            const matchByNumber = episodes.find(ep => ep.number === episodeIdentifier);
            if (matchByNumber) {
                episodeId = matchByNumber.id;
            } else {
                return { sources: [], selectedUrl: null, format: 'hls', headers: {}, subtitles: [] };
            }
        }

        const data = await this._withTimeout(this._client.fetchEpisodeSources(episodeId), 'fetchEpisodeSources');
        const rawSources = data.sources || [];
        const referer = data.headers?.Referer || data.headers?.referer || undefined;
        const upstreamHeaders = referer ? { Referer: referer } : {};

        // Filter subtitles to English and Spanish only
        const rawSubtitles = data.subtitles || [];
        const filteredSubtitles = rawSubtitles
            .filter(sub => {
                const lang = (sub.lang || '').toLowerCase();
                return lang.includes('en') || lang.includes('english') ||
                       lang.includes('es') || lang.includes('spanish') || lang.includes('español');
            })
            .map(sub => ({
                url: sub.url,
                lang: sub.lang,
            }));

        const sources = rawSources
            .filter(s => s.url)
            .map(s => ({
                url: s.url,
                quality: s.quality || 'default',
                format: s.isM3U8 || s.url.includes('.m3u8') ? 'hls' : 'mp4',
                headers: upstreamHeaders,
                subtitles: filteredSubtitles,
            }));

        // Pick best: prefer non-default quality, then first HLS source
        const best = sources.find(s => s.quality !== 'default' && s.format === 'hls')
            || sources.find(s => s.format === 'hls')
            || sources[0]
            || null;

        return {
            sources,
            selectedUrl: best?.url || null,
            format: best?.format || 'hls',
            headers: best?.headers || upstreamHeaders,
            subtitles: filteredSubtitles,
        };
    }
}

module.exports = ConsumetProvider;
