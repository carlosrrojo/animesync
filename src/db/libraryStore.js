/**
 * LibraryStore — Single-user SQLite repository for watch history and watchlist.
 */

const MAX_HISTORY_ITEMS = 24;

function formatHistoryRow(row) {
    return {
        id: row.anime_id,
        title: row.title,
        image: row.image || null,
        episodeId: row.episode_id,
        episodeNumber: row.episode_number,
        currentTime: Number(row.progress_sec) || 0,
        duration: Number(row.duration) || 0,
        updatedAt: row.updated_at,
    };
}

function formatWatchlistRow(row) {
    return {
        id: row.anime_id,
        title: row.title,
        image: row.image || null,
        type: row.type || 'Anime',
        episodeCount: row.episode_count || null,
        addedAt: row.added_at,
    };
}

class LibraryStore {
    /**
     * @param {import('node:sqlite').DatabaseSync} db
     */
    constructor(db) {
        this.db = db;

        this._stmtListHistory = db.prepare(`
            SELECT anime_id, title, image, episode_id, episode_number, progress_sec, duration, updated_at
            FROM watch_history
            ORDER BY updated_at DESC
            LIMIT ?
        `);
        this._stmtGetHistoryItem = db.prepare(`
            SELECT anime_id, title, image, episode_id, episode_number, progress_sec, duration, updated_at
            FROM watch_history
            WHERE anime_id = ?
        `);
        this._stmtUpsertHistory = db.prepare(`
            INSERT INTO watch_history (
                anime_id, title, image, episode_id, episode_number, progress_sec, duration, updated_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(anime_id) DO UPDATE SET
                title = excluded.title,
                image = COALESCE(excluded.image, watch_history.image),
                episode_id = excluded.episode_id,
                episode_number = excluded.episode_number,
                progress_sec = excluded.progress_sec,
                duration = CASE WHEN excluded.duration > 0 THEN excluded.duration ELSE watch_history.duration END,
                updated_at = excluded.updated_at
        `);
        this._stmtImportHistory = db.prepare(`
            INSERT INTO watch_history (
                anime_id, title, image, episode_id, episode_number, progress_sec, duration, updated_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(anime_id) DO UPDATE SET
                title = excluded.title,
                image = COALESCE(excluded.image, watch_history.image),
                episode_id = excluded.episode_id,
                episode_number = excluded.episode_number,
                progress_sec = excluded.progress_sec,
                duration = CASE WHEN excluded.duration > 0 THEN excluded.duration ELSE watch_history.duration END,
                updated_at = excluded.updated_at
            WHERE excluded.updated_at > watch_history.updated_at
        `);
        this._stmtPruneHistory = db.prepare(`
            DELETE FROM watch_history
            WHERE anime_id NOT IN (
                SELECT anime_id FROM watch_history
                ORDER BY updated_at DESC
                LIMIT ?
            )
        `);
        this._stmtDeleteHistoryItem = db.prepare(`
            DELETE FROM watch_history WHERE anime_id = ?
        `);
        this._stmtClearHistory = db.prepare(`
            DELETE FROM watch_history
        `);

        this._stmtListWatchlist = db.prepare(`
            SELECT anime_id, title, image, type, episode_count, added_at
            FROM watchlist
            ORDER BY added_at DESC
        `);
        this._stmtGetWatchlistItem = db.prepare(`
            SELECT anime_id, title, image, type, episode_count, added_at
            FROM watchlist
            WHERE anime_id = ?
        `);
        this._stmtUpsertWatchlist = db.prepare(`
            INSERT INTO watchlist (anime_id, title, image, type, episode_count, added_at)
            VALUES (?, ?, ?, ?, ?, ?)
            ON CONFLICT(anime_id) DO UPDATE SET
                title = excluded.title,
                image = COALESCE(excluded.image, watchlist.image),
                type = COALESCE(excluded.type, watchlist.type),
                episode_count = COALESCE(excluded.episode_count, watchlist.episode_count)
        `);
        this._stmtDeleteWatchlistItem = db.prepare(`
            DELETE FROM watchlist WHERE anime_id = ?
        `);
        this._stmtListDistinctAnime = db.prepare(`
            SELECT anime_id, MAX(title) AS title, MAX(image) AS image
            FROM (
                SELECT anime_id, title, image FROM watchlist
                UNION ALL
                SELECT anime_id, title, image FROM watch_history
            )
            GROUP BY anime_id
            ORDER BY anime_id ASC
        `);
    }

    /**
     * List Keep Watching history ordered by most recently updated.
     */
    getWatchHistory(limit = MAX_HISTORY_ITEMS) {
        const safeLimit = Math.min(Math.max(Number(limit) || MAX_HISTORY_ITEMS, 1), 100);
        const rows = this._stmtListHistory.all(safeLimit);
        return rows.map(formatHistoryRow);
    }

    /**
     * Upsert a single Keep Watching progress record and enforce the 24-item cap.
     */
    upsertWatchHistory(entry) {
        const animeId = String(entry.id || entry.animeId || '').trim().slice(0, 256);
        if (!animeId) {
            throw new Error('animeId is required');
        }

        const title = String(entry.title || 'Anime').trim().slice(0, 300);
        const image = entry.image ? String(entry.image).trim().slice(0, 1024) : null;
        const episodeId = String(entry.episodeId || entry.episodeNumber || '1').trim().slice(0, 256);
        const episodeNumber = String(entry.episodeNumber || '1').trim().slice(0, 64);
        const currentTime = Number.isFinite(Number(entry.currentTime)) && Number(entry.currentTime) >= 0
            ? Number(entry.currentTime)
            : 0;
        const duration = Number.isFinite(Number(entry.duration)) && Number(entry.duration) >= 0
            ? Number(entry.duration)
            : 0;
        const updatedAt = Number.isFinite(Number(entry.updatedAt)) && Number(entry.updatedAt) > 0
            ? Math.floor(Number(entry.updatedAt))
            : Date.now();

        this._stmtUpsertHistory.run(
            animeId,
            title,
            image,
            episodeId,
            episodeNumber,
            currentTime,
            duration,
            updatedAt
        );
        this._stmtPruneHistory.run(MAX_HISTORY_ITEMS);

        const row = this._stmtGetHistoryItem.get(animeId);
        return row ? formatHistoryRow(row) : null;
    }

    /**
     * Bulk import Keep Watching entries without overwriting newer server timestamps.
     */
    importWatchHistory(entries) {
        if (!Array.isArray(entries) || entries.length === 0) {
            return this.getWatchHistory();
        }

        const bounded = entries.slice(0, MAX_HISTORY_ITEMS);
        this.db.exec('BEGIN');
        try {
            for (const entry of bounded) {
                if (!entry || typeof entry !== 'object') continue;
                const animeId = String(entry.id || entry.animeId || '').trim().slice(0, 256);
                if (!animeId) continue;

                const title = String(entry.title || 'Anime').trim().slice(0, 300);
                const image = entry.image ? String(entry.image).trim().slice(0, 1024) : null;
                const episodeId = String(entry.episodeId || entry.episodeNumber || '1').trim().slice(0, 256);
                const episodeNumber = String(entry.episodeNumber || '1').trim().slice(0, 64);
                const currentTime = Number.isFinite(Number(entry.currentTime)) && Number(entry.currentTime) >= 0
                    ? Number(entry.currentTime)
                    : 0;
                const duration = Number.isFinite(Number(entry.duration)) && Number(entry.duration) >= 0
                    ? Number(entry.duration)
                    : 0;
                const updatedAt = Number.isFinite(Number(entry.updatedAt)) && Number(entry.updatedAt) > 0
                    ? Math.floor(Number(entry.updatedAt))
                    : Date.now();

                this._stmtImportHistory.run(
                    animeId,
                    title,
                    image,
                    episodeId,
                    episodeNumber,
                    currentTime,
                    duration,
                    updatedAt
                );
            }
            this._stmtPruneHistory.run(MAX_HISTORY_ITEMS);
            this.db.exec('COMMIT');
        } catch (err) {
            this.db.exec('ROLLBACK');
            throw err;
        }

        return this.getWatchHistory();
    }

    removeWatchHistoryItem(animeId) {
        const result = this._stmtDeleteHistoryItem.run(String(animeId));
        return result.changes > 0;
    }

    clearWatchHistory() {
        this._stmtClearHistory.run();
    }

    /**
     * List the saved watchlist / favorites.
     */
    getWatchlist() {
        const rows = this._stmtListWatchlist.all();
        return rows.map(formatWatchlistRow);
    }

    /**
     * Add or update an anime in the watchlist.
     */
    addToWatchlist(item) {
        const animeId = String(item.id || item.animeId || '').trim().slice(0, 256);
        if (!animeId) {
            throw new Error('animeId is required');
        }

        const title = String(item.title || 'Anime').trim().slice(0, 300);
        const image = item.image ? String(item.image).trim().slice(0, 1024) : null;
        const type = item.type ? String(item.type).trim().slice(0, 64) : 'Anime';
        const episodeCount = item.episodeCount != null ? String(item.episodeCount).trim().slice(0, 32) : null;
        const addedAt = Date.now();

        this._stmtUpsertWatchlist.run(animeId, title, image, type, episodeCount, addedAt);
        const row = this._stmtGetWatchlistItem.get(animeId);
        return row ? formatWatchlistRow(row) : null;
    }

    removeFromWatchlist(animeId) {
        const result = this._stmtDeleteWatchlistItem.run(String(animeId));
        return result.changes > 0;
    }

    /**
     * Look up saved metadata (title, episode progress) for an anime across
     * watch history and watchlist. Used for self-healing provider ID resolution.
     */
    getSavedShowMetadata(animeId) {
        const aid = String(animeId || '').trim();
        if (!aid) return null;

        const hist = this._stmtGetHistoryItem.get(aid);
        const watch = this._stmtGetWatchlistItem.get(aid);
        if (!hist && !watch) return null;

        return {
            id: aid,
            title: hist?.title || watch?.title || null,
            image: hist?.image || watch?.image || null,
            episodeId: hist?.episode_id || null,
            episodeNumber: hist?.episode_number || null,
            currentTime: hist ? Number(hist.progress_sec) || 0 : 0,
            duration: hist ? Number(hist.duration) || 0 : 0,
            inHistory: Boolean(hist),
            inWatchlist: Boolean(watch),
        };
    }

    /**
     * List all distinct anime_id entries stored across watchlist and watch_history.
     */
    listDistinctAnimeEntries() {
        return this._stmtListDistinctAnime.all().map(row => ({
            id: row.anime_id,
            title: row.title,
            image: row.image || null,
        }));
    }

    /**
     * Atomically migrate saved watchlist and watch_history rows from a legacy
     * provider ID to a new provider ID, preserving progress and deduplicating collisions.
     */
    migrateAnimeId(oldAnimeId, replacement) {
        const oldId = String(oldAnimeId || '').trim();
        const newId = String(replacement?.id || '').trim().slice(0, 256);
        if (!oldId || !newId || newId === oldId) {
            return { migratedHistory: false, migratedWatchlist: false, oldId, newId: oldId };
        }

        const freshTitle = replacement.title ? String(replacement.title).trim().slice(0, 300) : null;
        const freshImage = replacement.image ? String(replacement.image).trim().slice(0, 1024) : null;
        const freshType = replacement.type ? String(replacement.type).trim().slice(0, 64) : null;
        const freshEpCount = replacement.episodeCount != null
            ? String(replacement.episodeCount).trim().slice(0, 32)
            : null;
        const explicitEpId = replacement.episodeId ? String(replacement.episodeId).trim().slice(0, 256) : null;

        let migratedWatchlist = false;
        let migratedHistory = false;

        this.db.exec('BEGIN');
        try {
            // 1. Watchlist migration (deduplicate if newId already exists)
            const oldWatch = this._stmtGetWatchlistItem.get(oldId);
            if (oldWatch) {
                const existingWatch = this._stmtGetWatchlistItem.get(newId);
                const mergedTitle = freshTitle || existingWatch?.title || oldWatch.title;
                const mergedImage = freshImage || existingWatch?.image || oldWatch.image || null;
                const mergedType = freshType || existingWatch?.type || oldWatch.type || 'Anime';
                const mergedEpCount = freshEpCount || existingWatch?.episode_count || oldWatch.episode_count || null;
                const mergedAddedAt = existingWatch
                    ? Math.min(existingWatch.added_at, oldWatch.added_at)
                    : oldWatch.added_at;

                this._stmtDeleteWatchlistItem.run(oldId);
                if (existingWatch) {
                    this._stmtDeleteWatchlistItem.run(newId);
                }
                this._stmtUpsertWatchlist.run(
                    newId,
                    mergedTitle,
                    mergedImage,
                    mergedType,
                    mergedEpCount,
                    mergedAddedAt
                );
                migratedWatchlist = true;
            }

            // 2. Watch history migration (keep newer progress if newId already exists)
            const oldHist = this._stmtGetHistoryItem.get(oldId);
            if (oldHist) {
                const existingHist = this._stmtGetHistoryItem.get(newId);
                const useExisting = existingHist && existingHist.updated_at > oldHist.updated_at;
                const winner = useExisting ? existingHist : oldHist;

                const mergedTitle = freshTitle || winner.title;
                const mergedImage = freshImage || existingHist?.image || oldHist.image || null;
                const mergedEpNum = winner.episode_number || '1';
                const mergedEpId = useExisting
                    ? (explicitEpId || existingHist.episode_id || mergedEpNum)
                    : (explicitEpId || mergedEpNum);
                const mergedProgress = Number(winner.progress_sec) || 0;
                const mergedDuration = Number(winner.duration) || 0;
                const mergedUpdatedAt = winner.updated_at;

                this._stmtDeleteHistoryItem.run(oldId);
                if (existingHist) {
                    this._stmtDeleteHistoryItem.run(newId);
                }
                this._stmtUpsertHistory.run(
                    newId,
                    mergedTitle,
                    mergedImage,
                    mergedEpId,
                    mergedEpNum,
                    mergedProgress,
                    mergedDuration,
                    mergedUpdatedAt
                );
                this._stmtPruneHistory.run(MAX_HISTORY_ITEMS);
                migratedHistory = true;
            }

            this.db.exec('COMMIT');
        } catch (err) {
            this.db.exec('ROLLBACK');
            throw err;
        }

        return { migratedHistory, migratedWatchlist, oldId, newId };
    }
}

module.exports = {
    LibraryStore,
    MAX_HISTORY_ITEMS,
};

