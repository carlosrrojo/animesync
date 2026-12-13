const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

/**
 * Open and initialize the local SQLite database for watch history and watchlist.
 * Uses Node.js 22 built-in `node:sqlite` (zero native compilation required).
 *
 * @param {string} [customDbPath] Optional override path (supports ':memory:' for tests)
 */
function createDatabase(customDbPath) {
    const dbPath = customDbPath || process.env.DB_PATH || path.join(process.cwd(), 'data', 'animesync.db');

    if (dbPath !== ':memory:') {
        fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    }

    const db = new DatabaseSync(dbPath);

    // Performance and concurrency pragmas
    db.exec(`
        PRAGMA journal_mode = WAL;
        PRAGMA busy_timeout = 5000;
    `);

    // Idempotent single-user schema creation
    db.exec(`
        CREATE TABLE IF NOT EXISTS watch_history (
            anime_id TEXT PRIMARY KEY,
            title TEXT NOT NULL,
            image TEXT,
            episode_id TEXT NOT NULL,
            episode_number TEXT NOT NULL,
            progress_sec REAL NOT NULL DEFAULT 0,
            duration REAL NOT NULL DEFAULT 0,
            updated_at INTEGER NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_watch_history_updated
            ON watch_history(updated_at DESC);

        CREATE TABLE IF NOT EXISTS watchlist (
            anime_id TEXT PRIMARY KEY,
            title TEXT NOT NULL,
            image TEXT,
            type TEXT,
            episode_count TEXT,
            added_at INTEGER NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_watchlist_added
            ON watchlist(added_at DESC);
    `);

    return {
        db,
        dbPath,
        close() {
            try {
                db.close();
            } catch (_) {
                // Ignore if already closed
            }
        },
    };
}

module.exports = { createDatabase };

