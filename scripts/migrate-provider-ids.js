#!/usr/bin/env node
/**
 * One-time / repeatable batch migration script that rewrites legacy provider
 * anime IDs (e.g. HiAnime slugs or AllAnime IDs) in `watchlist` and `watch_history`
 * to the active provider's IDs, refreshing cover images and normalizing episode IDs.
 *
 * Usage:
 *   node scripts/migrate-provider-ids.js [--dry-run] [--db ./data/animesync.db] [--provider miruro] [--delay 250]
 */

const path = require('path');
const fs = require('fs');
const dotenv = require('dotenv');
const { createDatabase } = require('../src/db/database');
const { LibraryStore } = require('../src/db/libraryStore');
const AnimeService = require('../src/animeService');
const { pickBestMatch } = require('../src/utils/animeTitleMatcher');

function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

/**
 * Migrate all distinct legacy anime entries in `libraryStore` to `provider`.
 * @param {LibraryStore} libraryStore
 * @param {{ search: Function, getEpisodes: Function, name?: string }} provider
 * @param {{ dryRun?: boolean, delayMs?: number, minScore?: number, logger?: Function }} [options]
 */
async function migrateDatabaseEntries(libraryStore, provider, options = {}) {
    const dryRun = Boolean(options.dryRun);
    const delayMs = Number.isFinite(Number(options.delayMs)) ? Math.max(0, Number(options.delayMs)) : 250;
    const minScore = Number.isFinite(Number(options.minScore)) ? Number(options.minScore) : 0.55;
    const log = options.logger || console.log;

    const entries = libraryStore.listDistinctAnimeEntries();
    const summary = {
        total: entries.length,
        alreadyValid: 0,
        migrated: 0,
        unmatched: 0,
        errors: 0,
        items: [],
    };

    for (let i = 0; i < entries.length; i++) {
        const entry = entries[i];
        if (i > 0 && delayMs > 0) {
            await sleep(delayMs);
        }

        // 1. Check if ID is already valid on the target provider
        let isAlreadyValid = false;
        try {
            const existingEps = await provider.getEpisodes(entry.id, 'sub');
            if (Array.isArray(existingEps) && existingEps.length > 0) {
                isAlreadyValid = true;
            }
        } catch {
            // Expected for legacy provider IDs
        }

        if (isAlreadyValid) {
            summary.alreadyValid++;
            summary.items.push({ status: 'valid', id: entry.id, title: entry.title });
            log(`[OK] Already valid: "${entry.title}" (${entry.id})`);
            continue;
        }

        // 2. Search target provider by saved title
        try {
            const candidates = await provider.search(entry.title, 'sub');
            const match = pickBestMatch(entry.title, candidates, minScore);

            if (!match) {
                summary.unmatched++;
                summary.items.push({ status: 'unmatched', id: entry.id, title: entry.title });
                log(`[SKIP] No confident match for "${entry.title}" (${entry.id})`);
                continue;
            }

            if (match.id === entry.id) {
                summary.alreadyValid++;
                summary.items.push({ status: 'valid', id: entry.id, title: entry.title });
                continue;
            }

            if (dryRun) {
                summary.migrated++;
                summary.items.push({
                    status: 'dry-run',
                    oldId: entry.id,
                    newId: match.id,
                    oldTitle: entry.title,
                    newTitle: match.title,
                });
                log(`[DRY-RUN] "${entry.title}" (${entry.id}) -> "${match.title}" (${match.id})`);
            } else {
                const res = libraryStore.migrateAnimeId(entry.id, match);
                summary.migrated++;
                summary.items.push({
                    status: 'migrated',
                    oldId: entry.id,
                    newId: match.id,
                    oldTitle: entry.title,
                    newTitle: match.title,
                    ...res,
                });
                log(`[MIGRATED] "${entry.title}" (${entry.id}) -> "${match.title}" (${match.id}) [watchlist: ${res.migratedWatchlist}, history: ${res.migratedHistory}]`);
            }
        } catch (err) {
            summary.errors++;
            summary.items.push({ status: 'error', id: entry.id, title: entry.title, error: err.message });
            log(`[ERROR] Failed to resolve "${entry.title}" (${entry.id}): ${err.message}`);
        }
    }

    return summary;
}

function parseArgs(argv) {
    const args = { dryRun: false, dbPath: null, provider: null, delayMs: 250 };
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];
        if (arg === '--dry-run') args.dryRun = true;
        else if (arg === '--db' && argv[i + 1]) args.dbPath = argv[++i];
        else if (arg === '--provider' && argv[i + 1]) args.provider = argv[++i];
        else if (arg === '--delay' && argv[i + 1]) args.delayMs = Number(argv[++i]);
    }
    return args;
}

async function runCli() {
    const nodeEnv = (process.env.NODE_ENV || 'development').toLowerCase();
    const envFile = path.resolve(process.cwd(), `.env.${nodeEnv}`);
    if (fs.existsSync(envFile)) {
        dotenv.config({ path: envFile, quiet: true });
    }
    dotenv.config({ quiet: true });

    const opts = parseArgs(process.argv.slice(2));
    const database = createDatabase(opts.dbPath || undefined);
    const libraryStore = new LibraryStore(database.db);
    const animeService = new AnimeService(opts.provider || undefined);
    const provider = animeService.primary;

    console.log(`Migrating saved watchlist & watch history in ${database.dbPath} -> ${provider.name}${opts.dryRun ? ' (DRY RUN)' : ''}`);

    try {
        const summary = await migrateDatabaseEntries(libraryStore, provider, {
            dryRun: opts.dryRun,
            delayMs: opts.delayMs,
        });
        console.log('\nMigration summary:', {
            total: summary.total,
            alreadyValid: summary.alreadyValid,
            migrated: summary.migrated,
            unmatched: summary.unmatched,
            errors: summary.errors,
        });
    } finally {
        database.close();
    }
}

if (require.main === module) {
    runCli().catch((err) => {
        console.error('Migration failed:', err);
        process.exit(1);
    });
}

module.exports = {
    migrateDatabaseEntries,
    parseArgs,
};

