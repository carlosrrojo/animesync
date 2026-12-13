const path = require('path');
const fs = require('fs');
const dotenv = require('dotenv');

// Determine runtime environment (defaults to 'development')
const nodeEnv = (process.env.NODE_ENV || 'development').toLowerCase();
process.env.NODE_ENV = nodeEnv;

// Load environment-specific file (.env.development or .env.production), then fallback to .env
const envFilePath = path.resolve(process.cwd(), `.env.${nodeEnv}`);
if (fs.existsSync(envFilePath)) {
    dotenv.config({ path: envFilePath, quiet: true });
}
dotenv.config({ quiet: true });

const express = require('express');
const http = require('http');
const AnimeService = require('./animeService');
const { handleProxyRequest, signProxyUrl } = require('./proxyService');
const createRateLimiter = require('./utils/rateLimiter');
const { pickBestMatch } = require('./utils/animeTitleMatcher');
const { createDatabase } = require('./db/database');
const { LibraryStore } = require('./db/libraryStore');

/**
 * Factory for creating an Express + SQLite server instance.
 * Supports dependency injection for isolated unit/integration tests.
 */
function createAppServer(options = {}) {
    const app = express();
    app.set('trust proxy', 1);

    const server = http.createServer(app);

    // Initialize persistence and core services
    const database = options.database || createDatabase(options.dbPath);
    const libraryStore = options.libraryStore || new LibraryStore(database.db);
    const animeService = options.animeService || new AnimeService();

    // Parse JSON bodies
    app.use(express.json({ limit: '64kb' }));

    // Serve static frontend files (prevent browsers from caching stale index.html)
    app.use(express.static(path.join(__dirname, 'public'), {
        setHeaders: (res, filePath) => {
            if (filePath.endsWith('.html')) {
                res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
                res.setHeader('Pragma', 'no-cache');
            }
        },
    }));

    // Rate limiters
    const animeRateLimiter = createRateLimiter({ windowMs: 60 * 1000, max: 60 });
    const proxyRateLimiter = createRateLimiter({ windowMs: 60 * 1000, max: 600 });
    const libraryRateLimiter = createRateLimiter({ windowMs: 60 * 1000, max: 120 });

    // ── Healthcheck ─────────────────────────────────────────────────────
    app.get('/healthz', (req, res) => {
        res.status(200).json({
            status: 'ok',
            uptime: process.uptime(),
            timestamp: Date.now(),
        });
    });

    // ── Watch History (Keep Watching) ───────────────────────────────────
    app.get('/api/history', libraryRateLimiter, (req, res) => {
        const items = libraryStore.getWatchHistory();
        res.json({ items });
    });

    app.put('/api/history/:animeId', libraryRateLimiter, (req, res) => {
        const animeId = String(req.params.animeId || '').trim();
        if (!animeId) {
            return res.status(400).json({ error: 'Missing animeId' });
        }

        const body = req.body || {};
        const item = libraryStore.upsertWatchHistory({
            id: animeId,
            title: body.title,
            image: body.image,
            episodeId: body.episodeId,
            episodeNumber: body.episodeNumber,
            currentTime: body.currentTime,
            duration: body.duration,
            updatedAt: Date.now(),
        });
        res.json({ item });
    });

    app.post('/api/history/import', libraryRateLimiter, (req, res) => {
        const rawItems = req.body && Array.isArray(req.body.items) ? req.body.items : [];
        const items = libraryStore.importWatchHistory(rawItems);
        res.json({ items });
    });

    app.delete('/api/history/:animeId', libraryRateLimiter, (req, res) => {
        const animeId = String(req.params.animeId || '').trim();
        const removed = libraryStore.removeWatchHistoryItem(animeId);
        res.json({ removed });
    });

    app.delete('/api/history', libraryRateLimiter, (req, res) => {
        libraryStore.clearWatchHistory();
        res.status(204).end();
    });

    // ── Personal Watchlist / Favorites ──────────────────────────────────
    app.get('/api/watchlist', libraryRateLimiter, (req, res) => {
        const items = libraryStore.getWatchlist();
        res.json({ items });
    });

    app.put('/api/watchlist/:animeId', libraryRateLimiter, (req, res) => {
        const animeId = String(req.params.animeId || '').trim();
        if (!animeId) {
            return res.status(400).json({ error: 'Missing animeId' });
        }

        const body = req.body || {};
        const item = libraryStore.addToWatchlist({
            id: animeId,
            title: body.title,
            image: body.image,
            type: body.type,
            episodeCount: body.episodeCount,
        });
        res.json({ item });
    });

    app.delete('/api/watchlist/:animeId', libraryRateLimiter, (req, res) => {
        const animeId = String(req.params.animeId || '').trim();
        const removed = libraryStore.removeFromWatchlist(animeId);
        res.json({ removed });
    });

    // ── Anime Catalog & Stream API ──────────────────────────────────────

    // Search anime by title
    app.get('/api/anime/search', animeRateLimiter, async (req, res) => {
        const { q } = req.query;
        if (!q) return res.status(400).json({ error: 'Missing query parameter "q"' });

        try {
            const results = await animeService.search(q, 'sub');
            res.json({ results });
        } catch (err) {
            console.error('[API] Search error:', err.message);
            res.status(502).json({ error: 'Failed to search anime' });
        }
    });

    // Get last added anime
    app.get('/api/anime/last-added', animeRateLimiter, async (req, res) => {
        try {
            const results = await animeService.getLastAdded('sub');
            res.json({ results });
        } catch (err) {
            console.error('[API] Last added error:', err.message);
            res.status(502).json({ error: 'Failed to fetch last added anime' });
        }
    });

    // Self-healing resolution for legacy provider IDs stored in watchlist / watch history
    const resolveLegacyShow = async (requestedId, hintTitle) => {
        const saved = libraryStore.getSavedShowMetadata(requestedId);
        const lookupTitle = String(saved?.title || hintTitle || '').trim();
        if (!lookupTitle) return null;

        try {
            const candidates = await animeService.search(lookupTitle, 'sub');
            const match = pickBestMatch(lookupTitle, candidates);
            if (!match || match.id === requestedId) return null;
            return { match, saved };
        } catch (err) {
            console.warn(`[API] Legacy show resolution failed for "${lookupTitle}": ${err.message}`);
            return null;
        }
    };

    // Get episodes for a show
    app.get('/api/anime/:id/episodes', animeRateLimiter, async (req, res) => {
        const { id } = req.params;
        let primaryErr = null;

        try {
            const episodes = await animeService.getEpisodes(id, 'sub');
            if (episodes && episodes.length > 0) {
                return res.json({ episodes });
            }
        } catch (err) {
            primaryErr = err;
        }

        // Self-healing fallback: resolve legacy provider ID by saved or hinted title
        try {
            const resolved = await resolveLegacyShow(id, req.query.title);
            if (resolved) {
                const episodes = await animeService.getEpisodes(resolved.match.id, 'sub');
                if (episodes && episodes.length > 0) {
                    libraryStore.migrateAnimeId(id, {
                        ...resolved.match,
                        episodeCount: resolved.match.episodeCount || episodes.length,
                    });
                    console.log(`[API] Auto-migrated legacy show "${id}" -> "${resolved.match.id}" (${resolved.match.title})`);
                    return res.json({
                        episodes,
                        resolvedAnime: {
                            oldId: id,
                            id: resolved.match.id,
                            title: resolved.match.title,
                            image: resolved.match.image || null,
                            episodeCount: resolved.match.episodeCount || episodes.length,
                            type: resolved.match.type || 'Anime',
                        },
                    });
                }
            }
        } catch (fallbackErr) {
            console.warn('[API] Legacy episodes migration failed:', fallbackErr.message);
        }

        if (primaryErr) {
            console.error('[API] Episodes error:', primaryErr.message);
            return res.status(502).json({ error: 'Failed to fetch episodes' });
        }
        return res.json({ episodes: [] });
    });

    // Get streaming URL for a specific episode
    app.get('/api/anime/:id/stream', animeRateLimiter, async (req, res) => {
        const { id } = req.params;
        const { ep } = req.query;
        if (!ep) return res.status(400).json({ error: 'Missing query parameter "ep"' });

        const sendSignedStream = (stream, resolvedAnime = null) => {
            const signedUrl = signProxyUrl(stream.selectedUrl, stream.headers || {});
            const signedSubtitles = (stream.subtitles || []).map(sub => ({
                ...sub,
                url: signProxyUrl(sub.url, stream.headers || {}),
            }));

            const payload = {
                ...stream,
                selectedUrl: signedUrl,
                rawUrl: stream.selectedUrl,
                subtitles: signedSubtitles,
            };
            if (resolvedAnime) {
                payload.resolvedAnime = resolvedAnime;
            }
            return res.json(payload);
        };

        let primaryErr = null;
        try {
            const stream = await animeService.getStreamUrl(id, ep, 'sub');
            if (stream && stream.selectedUrl) {
                return sendSignedStream(stream);
            }
        } catch (err) {
            primaryErr = err;
        }

        // Self-healing fallback: resolve legacy provider show + episode number
        try {
            const resolved = await resolveLegacyShow(id, req.query.title);
            if (resolved) {
                const targetEpNum = String(req.query.epNum || resolved.saved?.episodeNumber || ep).trim();
                let resolvedEpId = targetEpNum;
                let resolvedEpNumber = targetEpNum;

                try {
                    const episodes = await animeService.getEpisodes(resolved.match.id, 'sub');
                    const epMatch = episodes.find(e => String(e.number) === targetEpNum || String(e.id) === targetEpNum)
                        || episodes[0];
                    if (epMatch) {
                        resolvedEpId = String(epMatch.id);
                        resolvedEpNumber = String(epMatch.number || epMatch.id);
                    }
                } catch {
                    // Proceed directly with targetEpNum if episode listing fails
                }

                const stream = await animeService.getStreamUrl(resolved.match.id, resolvedEpId, 'sub');
                if (stream && stream.selectedUrl) {
                    libraryStore.migrateAnimeId(id, {
                        ...resolved.match,
                        episodeId: resolvedEpId,
                    });
                    console.log(`[API] Auto-migrated legacy stream "${id}" (ep ${ep}) -> "${resolved.match.id}" (ep ${resolvedEpId})`);
                    return sendSignedStream(stream, {
                        oldId: id,
                        id: resolved.match.id,
                        title: resolved.match.title,
                        image: resolved.match.image || null,
                        episodeId: resolvedEpId,
                        episodeNumber: resolvedEpNumber,
                    });
                }
            }
        } catch (fallbackErr) {
            console.warn('[API] Legacy stream migration failed:', fallbackErr.message);
        }

        if (primaryErr) {
            console.error('[API] Stream error:', primaryErr.message);
            return res.status(502).json({ error: 'Failed to resolve stream URL' });
        }
        return res.status(404).json({ error: 'No stream available for this episode' });
    });

    // ── Secure HLS / MP4 Media Proxy ────────────────────────────────────
    app.use('/proxy/v1', proxyRateLimiter, handleProxyRequest);

    // Clean up SQLite when HTTP server closes
    server.on('close', () => {
        if (!options.database) {
            database.close();
        }
    });

    // ── Global Error Handling Middleware (Express 5) ────────────────────
    app.use((err, req, res, next) => {
        console.error('[Server] Uncaught request error:', err);
        if (!res.headersSent) {
            res.status(err.status || 500).json({
                error: err.message || 'Internal Server Error',
            });
        }
    });

    function gracefulShutdown(signal) {
        console.log(`[Server] Received ${signal}, starting graceful shutdown...`);

        server.close((err) => {
            database.close();
            if (err) {
                console.error('[Server] Error while closing HTTP server:', err);
                process.exit(1);
            }
            console.log('[Server] HTTP server closed gracefully.');
            process.exit(0);
        });

        setTimeout(() => {
            console.error('[Server] Graceful shutdown timed out, force terminating.');
            database.close();
            process.exit(1);
        }, 10000).unref();
    }

    return {
        app,
        server,
        database,
        libraryStore,
        animeService,
        gracefulShutdown,
    };
}

const PORT = process.env.PORT || 3001;

if (require.main === module) {
    const { server, gracefulShutdown } = createAppServer();
    server.listen(PORT, () => {
        console.log(`[Server] AnimeSync running in [${process.env.NODE_ENV}] mode on port ${PORT}`);
    });
    process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
    process.on('SIGINT', () => gracefulShutdown('SIGINT'));
}

module.exports = {
    createAppServer,
};
