/**
 * BaseProvider — Abstract interface for anime streaming providers.
 *
 * Every provider must implement these methods and return data
 * in the standardised shapes defined below.
 *
 * Standardised return shapes
 * ──────────────────────────
 * SearchResult:
 *   { id: string, title: string, episodeCount: number, type: string, image?: string|null }
 *
 * EpisodeItem:
 *   { id: string, number: string, title?: string }
 *
 * StreamSource:
 *   { url: string, quality: string, format: 'hls'|'mp4', headers?: Record<string, string>, subtitles?: Array<{ url: string, lang: string }> }
 *
 * StreamResult:
 *   { sources: StreamSource[], selectedUrl: string, format: 'hls'|'mp4', headers?: Record<string, string>, subtitles?: Array<{ url: string, lang: string }> }
 */

class BaseProvider {
    /** Human-readable name for this provider (used in logs / UI). */
    get name() {
        throw new Error('Provider must implement get name()');
    }

    /**
     * Search anime by title.
     * @param {string} query   — search string
     * @param {string} [mode='sub']    — 'sub' (Japanese audio with subtitles)
     * @returns {Promise<Array<{ id: string, title: string, episodeCount: number, type: string, image?: string|null }>>}
     */
    async search(query, mode = 'sub') {
        throw new Error('Provider must implement search()');
    }

    /**
     * Get the list of available episodes for a show.
     * @param {string} showId
     * @param {string} [mode='sub']   — 'sub'
     * @returns {Promise<Array<{ id: string, number: string, title?: string }>>}
     */
    async getEpisodes(showId, mode = 'sub') {
        throw new Error('Provider must implement getEpisodes()');
    }

    /**
     * Resolve streaming URLs for a specific episode.
     * @param {string} showId
     * @param {string} episodeIdentifier
     * @param {string} [mode='sub']
     * @returns {Promise<{ sources: Array<any>, selectedUrl: string, format: 'hls'|'mp4', headers?: Record<string, string>, subtitles?: Array<{ url: string, lang: string }> }>}
     */
    async getStreamUrl(showId, episodeIdentifier, mode = 'sub') {
        throw new Error('Provider must implement getStreamUrl()');
    }

    /**
     * Get last added / newly released anime.
     * @param {string} [mode='sub']
     * @returns {Promise<Array<{ id: string, title: string, episodeCount: number, type: string, image?: string|null }>>}
     */
    async getLastAdded(mode = 'sub') {
        throw new Error('Provider must implement getLastAdded()');
    }
}

module.exports = BaseProvider;
