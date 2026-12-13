const BaseProvider = require('./BaseProvider');

const DEFAULT_BASE_URL = 'https://miruro.cx';
const DEFAULT_TIMEOUT_MS = 10000;
const PROBE_TIMEOUT_MS = 6000;
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

/**
 * Unflatten a SvelteKit __data.json (devalue) flat-indexed array into a plain JS value.
 * @param {any[]} table
 * @returns {any}
 */
function unflattenDevalue(table) {
    if (!Array.isArray(table) || table.length === 0) return table;
    const cache = new Map();

    function hydrate(idx) {
        if (idx === -1) return undefined;
        if (idx === -2) return NaN;
        if (idx === -3) return Infinity;
        if (idx === -4) return -Infinity;
        if (idx === -5) return -0;
        if (idx === -6) return null;
        if (idx < 0 || idx >= table.length) return undefined;
        if (cache.has(idx)) return cache.get(idx);

        const raw = table[idx];
        if (raw === null || typeof raw !== 'object') return raw;

        if (Array.isArray(raw)) {
            const arr = [];
            cache.set(idx, arr);
            for (const item of raw) {
                arr.push(typeof item === 'number' ? hydrate(item) : item);
            }
            return arr;
        }

        const obj = {};
        cache.set(idx, obj);
        for (const [k, v] of Object.entries(raw)) {
            obj[k] = typeof v === 'number' ? hydrate(v) : v;
        }
        return obj;
    }

    return hydrate(0);
}

/**
 * Parse a SvelteKit `__data.json` response (either plain JSON or NDJSON `text/sveltekit-data`).
 * @param {string} text
 * @returns {{ type: string, location?: string, nodes: any[], chunks: Record<string, any> }}
 */
function parseSvelteKitData(text) {
    const lines = String(text || '')
        .split('\n')
        .map(l => l.trim())
        .filter(Boolean);

    if (lines.length === 0) {
        throw new Error('Empty SvelteKit data response');
    }

    const first = JSON.parse(lines[0]);
    if (first.type === 'redirect') {
        return { type: 'redirect', location: first.location, nodes: [], chunks: {} };
    }

    const nodes = (first.nodes || []).map(node => {
        if (!node || node.type !== 'data' || !Array.isArray(node.data)) return null;
        return unflattenDevalue(node.data);
    });

    const chunks = {};
    for (let i = 1; i < lines.length; i++) {
        try {
            const chunk = JSON.parse(lines[i]);
            if (chunk && chunk.type === 'chunk' && Array.isArray(chunk.data)) {
                chunks[String(chunk.id)] = unflattenDevalue(chunk.data);
            }
        } catch {
            // Skip malformed trailing chunks
        }
    }

    return { type: first.type || 'data', nodes, chunks };
}

function pickTitle(title) {
    if (!title) return '';
    if (typeof title === 'string') return title.trim();
    return String(title.english || title.romaji || title.native || '').trim();
}

function normalizeSubtitleLabel(rawLabel, isEs) {
    const label = String(rawLabel || '').trim();
    if (isEs) {
        if (/espa[ñn]a|spain|es-es/i.test(label)) return 'Spanish (Spain)';
        if (/latin|latam|es-419|es-la/i.test(label)) return 'Spanish (Latin America)';
        return 'Spanish';
    }
    if (/signs|songs|forced/i.test(label)) return 'English (Signs)';
    return 'English';
}

/**
 * Filter and normalize Miruro subtitle entries strictly to WebVTT English & Spanish tracks.
 */
function filterVttSubtitles(rawSubtitles) {
    if (!Array.isArray(rawSubtitles)) return [];

    const seenKeys = new Set();
    const result = [];

    for (const sub of rawSubtitles) {
        if (!sub || !sub.file || typeof sub.file !== 'string') continue;

        const fmt = String(sub.format || '').toLowerCase();
        const isVtt = fmt === 'vtt' || /\.vtt(\?|$)/i.test(sub.file);
        if (!isVtt) continue;

        const lang = String(sub.language || sub.lang || '').trim().toLowerCase();
        const label = String(sub.label || '').trim();
        const labelLower = label.toLowerCase();

        // Skip secondary mirror duplicates like "English (2)" when we already have a track
        const isMirrorDuplicate = /\(\d+\)\s*$/.test(label);

        const isEn = /^(en|eng)(?:[-_]|$)/.test(lang) || /\benglish\b/i.test(labelLower);
        const isEs = /^(es|sp|spa)(?:[-_]|$)/.test(lang) || /\b(spanish|español|espanol)\b/i.test(labelLower);
        if (!isEn && !isEs) continue;

        const normalizedLang = isEs ? 'es' : 'en';
        const normalizedLabel = normalizeSubtitleLabel(label, isEs);
        const dedupKey = `${normalizedLang}:${normalizedLabel}`;

        if (seenKeys.has(dedupKey) || (isMirrorDuplicate && seenKeys.has(dedupKey))) {
            continue;
        }
        seenKeys.add(dedupKey);

        result.push({
            url: sub.file,
            lang: normalizedLang,
            label: normalizedLabel,
            default: Boolean(sub.default) && normalizedLang === 'en',
        });
    }

    // Ensure English tracks appear before Spanish, with a single default
    result.sort((a, b) => {
        if (a.lang !== b.lang) return a.lang === 'en' ? -1 : 1;
        if (a.default !== b.default) return a.default ? -1 : 1;
        return 0;
    });

    if (result.length > 0 && !result.some(s => s.default)) {
        const firstEn = result.find(s => s.lang === 'en') || result[0];
        firstEn.default = true;
    }

    return result;
}

function buildServerHeaders(rawHeaders) {
    const headers = {};
    if (rawHeaders && typeof rawHeaders === 'object') {
        const ref = rawHeaders.Referer || rawHeaders.referer;
        const origin = rawHeaders.Origin || rawHeaders.origin;
        if (ref) headers.Referer = ref;
        if (origin) {
            headers.Origin = origin;
        } else if (ref) {
            try {
                headers.Origin = new URL(ref).origin;
            } catch {
                // ignore malformed referer
            }
        }
    }
    return headers;
}

/**
 * MiruroProvider — Uses Miruro's SvelteKit `__data.json` endpoints
 * (Japanese audio with English & Spanish WebVTT subtitles).
 * Based on ani-cli v5.2.3 provider architecture.
 */
class MiruroProvider extends BaseProvider {
    constructor(options = {}) {
        super();
        const rawBase = options.baseUrl || process.env.MIRURO_BASE_URL || DEFAULT_BASE_URL;
        this._baseUrl = String(rawBase).trim().replace(/\/+$/, '');
        this._fetch = options.fetchImpl || global.fetch;
        this._timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : DEFAULT_TIMEOUT_MS;
        this._probeTimeoutMs = Number(options.probeTimeoutMs) > 0 ? Number(options.probeTimeoutMs) : PROBE_TIMEOUT_MS;
        this._skipStreamProbe = Boolean(options.skipStreamProbe);
    }

    get name() {
        return 'Miruro (JP Audio / EN+ES Sub)';
    }

    async _fetchKitData(path, maxRedirects = 3) {
        let currentPath = path;

        for (let hop = 0; hop <= maxRedirects; hop++) {
            const url = `${this._baseUrl}${currentPath}`;
            const resp = await this._fetch(url, {
                headers: {
                    'User-Agent': USER_AGENT,
                    'Accept': 'application/json',
                },
                signal: AbortSignal.timeout(this._timeoutMs),
            });

            if (!resp.ok) {
                throw new Error(`Miruro request failed: HTTP ${resp.status}`);
            }

            const text = await resp.text();
            if (text.includes('<title>Just a moment')) {
                throw new Error('Miruro blocked by Cloudflare challenge');
            }

            const parsed = parseSvelteKitData(text);
            if (parsed.type === 'redirect' && parsed.location) {
                const loc = new URL(parsed.location, this._baseUrl);
                currentPath = `${loc.pathname.replace(/\/$/, '')}/__data.json${loc.search}`;
                continue;
            }

            return parsed;
        }

        throw new Error('Miruro exceeded redirect limit');
    }

    // ── Search ──────────────────────────────────────────────────────

    async search(query, mode = 'sub') {
        const kit = await this._fetchKitData(`/search/__data.json?q=${encodeURIComponent(query)}`);
        const pageNode = [...kit.nodes].reverse().find(n => n && Array.isArray(n.items));
        const items = pageNode?.items || [];

        return items
            .filter(item => item && item.id)
            .map(item => {
                const altTitles = item.title && typeof item.title === 'object'
                    ? [...new Set([item.title.english, item.title.romaji, item.title.native].filter(Boolean).map(t => String(t).trim()))]
                    : [];
                return {
                    id: String(item.id),
                    title: pickTitle(item.title) || String(item.id),
                    ...(altTitles.length > 1 ? { altTitles } : {}),
                    image: item.cover_url || item.coverUrl || null,
                    episodeCount: Number(item.episode_counts?.sub ?? item.episode_count ?? 0) || 0,
                    type: item.format || 'Anime',
                };
            });
    }

    // ── Last Added ──────────────────────────────────────────────────

    async getLastAdded(mode = 'sub') {
        const kit = await this._fetchKitData('/__data.json');
        const chunkValues = Object.values(kit.chunks);

        const recentChunk = chunkValues.find(c => c && Array.isArray(c.sub));
        const airingChunk = chunkValues.find(c => c && Array.isArray(c.airing));
        const homeNode = [...kit.nodes].reverse().find(n => n && Array.isArray(n.hero));

        const rawItems = recentChunk?.sub || airingChunk?.airing || homeNode?.hero || [];
        const seen = new Set();
        const results = [];

        for (const item of rawItems) {
            if (!item) continue;
            const id = String(item.animeId || item.id || '').trim();
            if (!id || seen.has(id)) continue;
            seen.add(id);

            results.push({
                id,
                title: pickTitle(item.title) || id,
                image: item.coverUrl || item.cover_url || null,
                episodeCount: Number(
                    item.episodeCounts?.sub ??
                    item.episode_counts?.sub ??
                    item.episode ??
                    item.episodeCount ??
                    item.episode_count ??
                    0
                ) || 0,
                type: item.format || 'Anime',
            });
        }

        return results;
    }

    // ── Episodes ────────────────────────────────────────────────────

    async getEpisodes(showId, mode = 'sub') {
        const kit = await this._fetchKitData(`/watch/${encodeURIComponent(showId)}/x/__data.json?ep=1`);
        const epChunk = Object.values(kit.chunks).find(c => c && Array.isArray(c.episodes));
        const rawEpisodes = epChunk?.episodes || [];

        return rawEpisodes
            .filter(ep => ep && (ep.number !== undefined || ep.id !== undefined))
            .map(ep => {
                const num = String(ep.number ?? ep.id);
                return {
                    id: num,
                    number: num,
                    title: ep.title ? String(ep.title).trim() : `Episode ${num}`,
                };
            })
            .sort((a, b) => (parseFloat(a.number) || 0) - (parseFloat(b.number) || 0));
    }

    // ── Stream Sources ──────────────────────────────────────────────

    async _probeStream(url, format, headers) {
        try {
            const resp = await this._fetch(url, {
                method: format === 'hls' ? 'GET' : 'HEAD',
                headers: {
                    'User-Agent': USER_AGENT,
                    ...headers,
                },
                signal: AbortSignal.timeout(this._probeTimeoutMs),
            });
            if (!resp.ok) return false;
            if (format === 'hls') {
                const text = await resp.text();
                return text.includes('#EXTM3U');
            }
            return true;
        } catch {
            return false;
        }
    }

    async _probeSubtitle(url, headers) {
        try {
            const resp = await this._fetch(url, {
                headers: {
                    'User-Agent': USER_AGENT,
                    ...headers,
                },
                signal: AbortSignal.timeout(this._probeTimeoutMs),
            });
            if (!resp.ok) return false;
            const text = await resp.text();
            return text.trimStart().replace(/^\uFEFF/, '').startsWith('WEBVTT');
        } catch {
            return false;
        }
    }

    async getStreamUrl(showId, episodeIdentifier, mode = 'sub') {
        const epNum = String(episodeIdentifier || '1').trim();
        const kit = await this._fetchKitData(`/watch/${encodeURIComponent(showId)}/x/__data.json?ep=${encodeURIComponent(epNum)}`);
        const sourcesChunk = Object.values(kit.chunks).find(c => c && Array.isArray(c.tracks));
        const tracks = sourcesChunk?.tracks || [];

        // Enforce Japanese audio: prefer soft-sub (ssub) for EN/ES VTT tracks, fallback to hardsub (sub)
        const wantedTracks = ['ssub', 'sub'];
        const candidates = [];

        for (const trackKind of wantedTracks) {
            const trackEntry = tracks.find(t => t && t.track === trackKind);
            if (!trackEntry || !Array.isArray(trackEntry.providers)) continue;

            for (const prov of trackEntry.providers) {
                if (!prov || !Array.isArray(prov.servers)) continue;
                const subtitles = filterVttSubtitles(prov.subtitles);
                const hasEn = subtitles.some(s => s.lang === 'en');
                const hasEs = subtitles.some(s => s.lang === 'es');
                const hasExplicitVttUrl = subtitles.some(s => /\.vtt(\?|$)/i.test(s.url));

                for (const srv of prov.servers) {
                    if (!srv || !Array.isArray(srv.streams)) continue;
                    const headers = buildServerHeaders(srv.headers);

                    for (const st of srv.streams) {
                        if (!st || !st.url || typeof st.url !== 'string') continue;
                        const format = String(st.format || '').toLowerCase() === 'hls' || st.url.includes('.m3u8')
                            ? 'hls'
                            : 'mp4';

                        // Score candidate so providers with working EN+ES WebVTT HLS streams are tried first
                        let priority = 0;
                        if (trackKind === 'ssub') priority += 100;
                        if (format === 'hls') priority += 50;
                        if (hasEn && hasEs) priority += 40;
                        else if (hasEn || hasEs) priority += 20;
                        if (hasExplicitVttUrl) priority += 15;
                        if (prov.provider === 'bun') priority -= 25; // bun subtitle CDN frequently 403s

                        candidates.push({
                            provider: prov.provider || 'unknown',
                            server: srv.server || 'unknown',
                            url: st.url,
                            quality: st.quality || 'auto',
                            format,
                            headers,
                            subtitles,
                            priority,
                        });
                    }
                }
            }
        }

        if (candidates.length === 0) {
            throw new Error('No compatible Japanese audio stream found on Miruro');
        }

        candidates.sort((a, b) => b.priority - a.priority);

        let selected = candidates[0];
        let validSubtitles = selected.subtitles;

        if (!this._skipStreamProbe) {
            selected = null;
            validSubtitles = [];
            let fallbackStreamOnly = null;
            const maxProbes = Math.min(candidates.length, 10);

            for (let i = 0; i < maxProbes; i++) {
                const cand = candidates[i];
                const streamOk = await this._probeStream(cand.url, cand.format, cand.headers);
                if (!streamOk) continue;

                if (cand.subtitles.length > 0) {
                    const subOk = await this._probeSubtitle(cand.subtitles[0].url, cand.headers);
                    if (subOk) {
                        selected = cand;
                        validSubtitles = cand.subtitles;
                        break;
                    }
                }

                if (!fallbackStreamOnly) {
                    fallbackStreamOnly = cand;
                }
            }

            if (!selected && fallbackStreamOnly) {
                selected = fallbackStreamOnly;
                validSubtitles = [];
            }

            if (!selected) {
                throw new Error('All Miruro stream servers failed reachability check');
            }
        }

        const sources = candidates
            .filter(c => c.provider === selected.provider)
            .map(c => ({
                url: c.url,
                quality: c.quality,
                format: c.format,
                headers: c.headers,
                subtitles: validSubtitles,
            }));

        return {
            sources: sources.length > 0 ? sources : [{
                url: selected.url,
                quality: selected.quality,
                format: selected.format,
                headers: selected.headers,
                subtitles: validSubtitles,
            }],
            selectedUrl: selected.url,
            format: selected.format,
            headers: selected.headers,
            subtitles: validSubtitles,
        };
    }
}

MiruroProvider.unflattenDevalue = unflattenDevalue;
MiruroProvider.parseSvelteKitData = parseSvelteKitData;
MiruroProvider.filterVttSubtitles = filterVttSubtitles;

module.exports = MiruroProvider;
