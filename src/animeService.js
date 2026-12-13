const MiruroProvider = require('./providers/MiruroProvider');
const HiAnimeProvider = require('./providers/HiAnimeProvider');
const ConsumetProvider = require('./providers/ConsumetProvider');
const AllAnimeProvider = require('./providers/AllAnimeProvider');

const PROVIDER_REGISTRY = {
    miruro: MiruroProvider,
    hianime: HiAnimeProvider,
    consumet: ConsumetProvider,
    allanime: AllAnimeProvider,
};

class AnimeService {
    /**
     * @param {string} [providerKey] — key from PROVIDER_REGISTRY.
     */
    constructor(providerKey) {
        const primaryKey = (providerKey || process.env.ANIME_PROVIDER || 'miruro').toLowerCase();
        const fallbackKey = primaryKey === 'miruro' ? 'consumet' : 'miruro';

        const PrimaryClass = PROVIDER_REGISTRY[primaryKey] || MiruroProvider;
        const FallbackClass = PROVIDER_REGISTRY[fallbackKey] || ConsumetProvider;

        this.primary = new PrimaryClass();
        this.fallback = new FallbackClass();

        // In-memory TTL cache & metadata index
        this.cache = new Map();
        this.showMeta = new Map(); // showId -> { title }
        console.log(`[AnimeService] Primary provider: ${this.primary.name}, Fallback: ${this.fallback.name}`);
    }

    /**
     * Internal cache helper with TTL.
     */
    _getCached(key) {
        const entry = this.cache.get(key);
        if (!entry) return null;
        if (entry.exp < Date.now()) {
            this.cache.delete(key);
            return null;
        }
        return entry.data;
    }

    _setCached(key, data, ttlMs = 15 * 60 * 1000) {
        if (this.cache.size > 500) {
            const oldestKey = this.cache.keys().next().value;
            this.cache.delete(oldestKey);
        }
        this.cache.set(key, { data, exp: Date.now() + ttlMs });
    }

    /** Search anime by title with fallback and caching. */
    async search(query, mode = 'sub') {
        const cacheKey = `search:${query.toLowerCase().trim()}`;
        const cached = this._getCached(cacheKey);
        if (cached) return cached;

        try {
            const results = await this.primary.search(query, 'sub');
            if (results && results.length > 0) {
                // Index show titles for cross-provider resolution
                results.forEach(r => this.showMeta.set(r.id, { title: r.title }));
                this._setCached(cacheKey, results, 15 * 60 * 1000);
                return results;
            }
        } catch (err) {
            console.warn(`[AnimeService] Primary search failed (${err.message}), trying fallback...`);
        }

        // Try fallback provider
        try {
            const fallbackResults = await this.fallback.search(query, 'sub');
            if (fallbackResults && fallbackResults.length > 0) {
                fallbackResults.forEach(r => this.showMeta.set(r.id, { title: r.title }));
            }
            this._setCached(cacheKey, fallbackResults, 15 * 60 * 1000);
            return fallbackResults;
        } catch (err) {
            console.error(`[AnimeService] Fallback search also failed: ${err.message}`);
            throw new Error('Failed to search anime across all providers');
        }
    }

    /** Get last added / recent anime with fallback and caching. */
    async getLastAdded(mode = 'sub') {
        const cacheKey = 'catalog:last-added';
        const cached = this._getCached(cacheKey);
        if (cached) return cached;

        try {
            if (typeof this.primary.getLastAdded === 'function') {
                const results = await this.primary.getLastAdded('sub');
                if (results && results.length > 0) {
                    results.forEach(r => this.showMeta.set(r.id, { title: r.title }));
                    this._setCached(cacheKey, results, 15 * 60 * 1000);
                    return results;
                }
            }
        } catch (err) {
            console.warn(`[AnimeService] Primary getLastAdded failed (${err.message}), trying fallback...`);
        }

        try {
            if (typeof this.fallback.getLastAdded === 'function') {
                const fallbackResults = await this.fallback.getLastAdded('sub');
                if (fallbackResults && fallbackResults.length > 0) {
                    fallbackResults.forEach(r => this.showMeta.set(r.id, { title: r.title }));
                    this._setCached(cacheKey, fallbackResults, 15 * 60 * 1000);
                    return fallbackResults;
                }
            }
        } catch (err) {
            console.warn(`[AnimeService] Fallback getLastAdded failed: ${err.message}`);
        }

        return [];
    }

    /** Get episode list for a show. Returns { id, number, title? }[]. */
    async getEpisodes(showId, mode = 'sub') {
        const cacheKey = `episodes:${showId}`;
        const cached = this._getCached(cacheKey);
        if (cached) return cached;

        try {
            const episodes = await this.primary.getEpisodes(showId, 'sub');
            if (episodes && episodes.length > 0) {
                this._setCached(cacheKey, episodes, 30 * 60 * 1000);
                return episodes;
            }
        } catch (err) {
            console.warn(`[AnimeService] Primary getEpisodes failed (${err.message}), trying fallback...`);
        }

        try {
            // Direct fallback by showId
            const fallbackEpisodes = await this.fallback.getEpisodes(showId, 'sub');
            if (fallbackEpisodes && fallbackEpisodes.length > 0) {
                this._setCached(cacheKey, fallbackEpisodes, 30 * 60 * 1000);
                return fallbackEpisodes;
            }
        } catch {
            // If showId is specific to primary provider, try cross-provider search by title
            const meta = this.showMeta.get(showId);
            if (meta?.title) {
                try {
                    const searchResults = await this.fallback.search(meta.title, 'sub');
                    if (searchResults && searchResults.length > 0) {
                        const fallbackShowId = searchResults[0].id;
                        const crossEpisodes = await this.fallback.getEpisodes(fallbackShowId, 'sub');
                        if (crossEpisodes && crossEpisodes.length > 0) {
                            this._setCached(cacheKey, crossEpisodes, 30 * 60 * 1000);
                            return crossEpisodes;
                        }
                    }
                } catch (fallbackErr) {
                    console.warn(`[AnimeService] Cross-provider getEpisodes failed: ${fallbackErr.message}`);
                }
            }
        }

        throw new Error('Failed to fetch episodes across all providers');
    }

    /** Resolve streaming URL for an episode. Returns StreamResult. */
    async getStreamUrl(showId, episodeString, mode = 'sub') {
        try {
            const stream = await this.primary.getStreamUrl(showId, episodeString, 'sub');
            if (stream && stream.selectedUrl) {
                return stream;
            }
        } catch (err) {
            console.warn(`[AnimeService] Primary getStreamUrl failed (${err.message}), trying fallback...`);
        }

        // 1. Try fallback with direct showId
        try {
            const directStream = await this.fallback.getStreamUrl(showId, episodeString, 'sub');
            if (directStream && directStream.selectedUrl) {
                return directStream;
            }
        } catch {
            // Ignore direct fallback error and attempt cross-provider resolution by title
        }

        // 2. Cross-provider fallback resolution by title
        const meta = this.showMeta.get(showId);
        if (meta?.title) {
            try {
                console.log(`[AnimeService] Attempting cross-provider stream resolution for "${meta.title}"...`);
                const searchResults = await this.fallback.search(meta.title, 'sub');
                if (searchResults && searchResults.length > 0) {
                    const fallbackShowId = searchResults[0].id;
                    const fallbackEpisodes = await this.fallback.getEpisodes(fallbackShowId, 'sub');
                    const match = fallbackEpisodes.find(ep => ep.number === episodeString || ep.id === episodeString)
                        || fallbackEpisodes[0];

                    if (match) {
                        const resolvedStream = await this.fallback.getStreamUrl(fallbackShowId, match.id, 'sub');
                        if (resolvedStream && resolvedStream.selectedUrl) {
                            return resolvedStream;
                        }
                    }
                }
            } catch (crossErr) {
                console.warn(`[AnimeService] Cross-provider getStreamUrl failed: ${crossErr.message}`);
            }
        }

        throw new Error('Failed to resolve stream URL across all providers');
    }
}

module.exports = AnimeService;
