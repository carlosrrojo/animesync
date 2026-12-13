const BaseProvider = require('./BaseProvider');

const BASE_URL = 'https://hianime.at';
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';
const XOR_KEY = Buffer.from('otaku-embed-v1', 'utf8');

function decodeEntities(str) {
    if (!str) return '';
    return str
        .replace(/&#039;/g, "'")
        .replace(/&quot;/g, '"')
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>');
}

function deobfuscateBlob(base64Blob) {
    const rawBytes = Buffer.from(base64Blob, 'base64');
    const decrypted = Buffer.alloc(rawBytes.length);
    for (let i = 0; i < rawBytes.length; i++) {
        decrypted[i] = rawBytes[i] ^ XOR_KEY[i % XOR_KEY.length];
    }
    return decrypted.toString('utf8');
}

/**
 * HiAnimeProvider — Scrapes HiAnime (Japanese audio, English & Spanish subtitles).
 * Based on ani-cli v5.1.4 high-speed scraper architecture.
 */
class HiAnimeProvider extends BaseProvider {
    get name() {
        return 'HiAnime (JP Audio / EN+ES Sub)';
    }

    // ── Search ──────────────────────────────────────────────────────

    async search(query, mode = 'sub') {
        const url = `${BASE_URL}/search?keyword=${encodeURIComponent(query)}`;
        const resp = await fetch(url, {
            headers: { 'User-Agent': USER_AGENT },
            signal: AbortSignal.timeout(10000),
        });

        if (!resp.ok) {
            throw new Error(`HiAnime search failed: HTTP ${resp.status}`);
        }

        const html = await resp.text();
        const main = html.split('id="main-sidebar"')[0];
        const cards = main.split('<div class="film-poster">').slice(1);
        const results = [];

        for (const card of cards) {
            const slugMatch = card.match(/href="https?:\/\/[^\/]+\/(?:watch\/)?([^"?]+)"/);
            const titleMatch = card.match(/alt="([^"]+)"/) || card.match(/title="([^"]+)"/);
            const posterMatch = card.match(/<img[^>]+src="([^"]+)"/);
            const subMatch = card.match(/tick-sub">.*?(\d+)<\/div>/);

            if (slugMatch && titleMatch) {
                const slug = slugMatch[1].replace(/^watch\//, '');
                results.push({
                    id: slug,
                    title: decodeEntities(titleMatch[1].trim()),
                    image: posterMatch ? posterMatch[1] : null,
                    episodeCount: subMatch ? parseInt(subMatch[1], 10) : 0,
                    type: 'Anime',
                });
            }
        }

        return results;
    }

    // ── Last Added ──────────────────────────────────────────────────

    async getLastAdded(mode = 'sub') {
        const parseCards = (html) => {
            const cards = html.split('<div class="flw-item').slice(1);
            const results = [];
            for (const card of cards) {
                const slugMatch = card.match(/href="https?:\/\/[^\/]+\/(?:watch\/)?([^"?]+)"/);
                const titleMatch = card.match(/title="([^"]+)"/) || card.match(/alt="([^"]+)"/);
                const posterMatch = card.match(/<img[^>]+src="([^"]+)"/);
                const subMatch = card.match(/tick-sub">.*?(\d+)<\/div>/);
                const typeMatch = card.match(/<span class="fdi-item">([^<]+)<\/span>/);

                if (slugMatch && titleMatch) {
                    const slug = slugMatch[1].replace(/^watch\//, '');
                    if (!results.some(r => r.id === slug)) {
                        results.push({
                            id: slug,
                            title: decodeEntities(titleMatch[1].trim()),
                            image: posterMatch ? posterMatch[1] : null,
                            episodeCount: subMatch ? parseInt(subMatch[1], 10) : 0,
                            type: typeMatch ? typeMatch[1].trim() : 'Anime',
                        });
                    }
                }
            }
            return results;
        };

        try {
            const url = `${BASE_URL}/new-anime`;
            const resp = await fetch(url, {
                headers: { 'User-Agent': USER_AGENT },
                signal: AbortSignal.timeout(10000),
            });
            if (resp.ok) {
                const html = await resp.text();
                const items = parseCards(html);
                if (items.length > 0) return items;
            }
        } catch (err) {
            console.warn(`[HiAnimeProvider] /new-anime failed (${err.message}), trying /home...`);
        }

        // Fallback: parse from home page
        try {
            const homeResp = await fetch(`${BASE_URL}/home`, {
                headers: { 'User-Agent': USER_AGENT },
                signal: AbortSignal.timeout(10000),
            });
            if (homeResp.ok) {
                const homeHtml = await homeResp.text();
                const items = parseCards(homeHtml);
                if (items.length > 0) return items;
            }
        } catch (err) {
            console.error(`[HiAnimeProvider] getLastAdded fallback failed: ${err.message}`);
        }

        return [];
    }

    // ── Episodes ────────────────────────────────────────────────────

    async getEpisodes(showId, mode = 'sub') {
        const idNumber = showId.split('-').pop();
        const url = `${BASE_URL}/api/theme/episode/list/${idNumber}`;
        const resp = await fetch(url, {
            headers: {
                'User-Agent': USER_AGENT,
                'Referer': `${BASE_URL}/watch/${showId}`,
            },
            signal: AbortSignal.timeout(10000),
        });

        if (!resp.ok) {
            throw new Error(`HiAnime getEpisodes failed: HTTP ${resp.status}`);
        }

        const json = await resp.json();
        if (!json || !json.html) return [];

        const matches = [...json.html.matchAll(/data-number="([^"]*)"[\s\S]*?data-id="([0-9]+)"[\s\S]*?title="([^"]*)"/g)];
        const sorted = matches
            .map(m => ({
                id: m[2],
                number: m[1],
                title: decodeEntities(m[3].trim()) || `Episode ${m[1]}`,
            }))
            .sort((a, b) => (parseFloat(a.number) || 0) - (parseFloat(b.number) || 0));

        return sorted;
    }

    // ── Stream Sources ──────────────────────────────────────────────

    async getStreamUrl(showId, episodeIdentifier, mode = 'sub') {
        let episodeId = episodeIdentifier;

        // If episodeIdentifier is an episode number (e.g. "1"), resolve it to its data-id
        if (!/^\d{4,}$/.test(episodeIdentifier)) {
            const episodes = await this.getEpisodes(showId, mode);
            const match = episodes.find(ep => ep.id === episodeIdentifier || ep.number === episodeIdentifier);
            if (match) {
                episodeId = match.id;
            }
        }

        // Fetch available servers for this episode
        const serversUrl = `${BASE_URL}/api/theme/episode/servers?episodeId=${episodeId}`;
        const servResp = await fetch(serversUrl, {
            headers: {
                'User-Agent': USER_AGENT,
                'Referer': `${BASE_URL}/watch/${showId}`,
            },
            signal: AbortSignal.timeout(10000),
        });

        if (!servResp.ok) {
            throw new Error(`HiAnime servers request failed: HTTP ${servResp.status}`);
        }

        const servJson = await servResp.json();
        if (!servJson || !servJson.html) {
            throw new Error('No streaming servers returned by HiAnime');
        }

        const serverItems = [...servJson.html.matchAll(/data-type="([^"]*)"[\s\S]*?data-server-name="([^"]*)"[\s\S]*?data-hash="([^"]*)"/g)]
            .map(m => ({
                type: m[1],
                name: m[2],
                hash: m[3],
            }));

        // Prioritize Japanese audio (sub) with ZokoAnime embed
        const zoko = serverItems.find(s => s.type === 'sub' && s.name.toLowerCase().includes('zoko'))
            || serverItems.find(s => s.type === 'sub');

        if (!zoko || !zoko.hash) {
            throw new Error('No compatible Japanese audio stream server found for this episode');
        }

        // Decode base64 embed URL
        const embedUrl = Buffer.from(zoko.hash, 'base64').toString('utf8');
        let embedOrigin = 'https://zokoanime.video/';
        try {
            embedOrigin = new URL(embedUrl).origin + '/';
        } catch {
            // fallback origin
        }

        // Fetch embed page to extract obfuscated player configuration
        const embResp = await fetch(embedUrl, {
            headers: {
                'User-Agent': USER_AGENT,
                'Referer': `${BASE_URL}/`,
            },
            signal: AbortSignal.timeout(10000),
        });

        if (!embResp.ok) {
            throw new Error(`Failed to load embed page: HTTP ${embResp.status}`);
        }

        const embHtml = await embResp.text();
        const blobMatch = embHtml.match(/window\.__P\s*=\s*"([^"]*)"/);
        if (!blobMatch) {
            throw new Error('Failed to extract encrypted stream payload from embed page');
        }

        const decryptedJson = deobfuscateBlob(blobMatch[1]);
        let parsed;
        try {
            parsed = JSON.parse(decryptedJson);
        } catch (err) {
            throw new Error(`Failed to parse decrypted stream payload: ${err.message}`);
        }

        const streamUrl = parsed.src || (Array.isArray(parsed.sources) ? parsed.sources[0]?.file : null);
        if (!streamUrl) {
            throw new Error('No valid video stream URL found in decrypted payload');
        }

        // Filter and normalize subtitles strictly to English and Spanish
        const rawSubtitles = parsed.subtitles || [];
        const filteredSubtitles = rawSubtitles
            .filter(sub => {
                const lang = (sub.lang || '').toLowerCase();
                const label = (sub.label || '').toLowerCase();
                return lang.includes('en') || label.includes('english') ||
                       lang.includes('es') || label.includes('spanish') || label.includes('español');
            })
            .map(sub => {
                const label = (sub.label || '').toLowerCase();
                const isEs = label.includes('spanish') || label.includes('español') || (sub.lang || '').startsWith('es');
                return {
                    url: sub.src || sub.url,
                    lang: isEs ? 'es' : 'en',
                    label: isEs ? 'Spanish' : 'English',
                    default: !!sub.default,
                };
            });

        const headers = { Referer: embedOrigin };

        return {
            sources: [
                {
                    url: streamUrl,
                    quality: 'auto',
                    format: 'hls',
                    headers,
                    subtitles: filteredSubtitles,
                }
            ],
            selectedUrl: streamUrl,
            format: 'hls',
            headers,
            subtitles: filteredSubtitles,
        };
    }
}

module.exports = HiAnimeProvider;
