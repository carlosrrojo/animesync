// ── State ──────────────────────────────────────────────────────────
let hls = null;

let currentShowId = null;
let currentShowTitle = '';
let currentShowImage = null;
let currentEpisode = null;
let currentEpisodeId = null;
let hasActiveMedia = false;

let activeView = 'home'; // 'home' | 'watchlist' | 'search' | 'player'
let modalAnime = null;
let lastAddedList = [];
let keepWatchingList = [];
let watchlistItems = [];
let watchlistIds = new Set();

// Debounce timer for search
let searchTimer = null;
// Throttle timer for server watch progress sync
let lastProgressSave = 0;

// ── DOM References ─────────────────────────────────────────────────
const homeView = document.getElementById('home-view');
const watchlistView = document.getElementById('watchlist-view');
const searchView = document.getElementById('search-view');
const playerView = document.getElementById('player-view');

const navBrowseBtn = document.getElementById('nav-browse-btn');
const navWatchlistBtn = document.getElementById('nav-watchlist-btn');
const navWatchlistCount = document.getElementById('nav-watchlist-count');
const navPlayerBtn = document.getElementById('nav-player-btn');
const brandLogoBtn = document.getElementById('brand-logo-btn');

const searchInput = document.getElementById('searchInput');
const searchClearBtn = document.getElementById('search-clear-btn');

const keepWatchingGrid = document.getElementById('keep-watching-grid');
const keepWatchingCount = document.getElementById('keep-watching-count');
const clearHistoryBtn = document.getElementById('clear-history-btn');

const lastAddedGrid = document.getElementById('last-added-grid');
const lastAddedCount = document.getElementById('last-added-count');
const refreshLastAddedBtn = document.getElementById('refresh-last-added-btn');

const watchlistGrid = document.getElementById('watchlist-grid');
const watchlistViewCount = document.getElementById('watchlist-view-count');
const closeWatchlistBtn = document.getElementById('close-watchlist-btn');

const searchResultsGrid = document.getElementById('search-results-grid');
const searchViewTitle = document.getElementById('search-view-title');
const searchViewCount = document.getElementById('search-view-count');
const closeSearchBtn = document.getElementById('close-search-btn');

const backToBrowseBtn = document.getElementById('back-to-browse-btn');
const playerEpisodesBtn = document.getElementById('player-episodes-btn');
const nowPlayingBadge = document.getElementById('now-playing-badge');
const npBadgeTitle = document.getElementById('np-badge-title');
const npBadgeEp = document.getElementById('np-badge-ep');
const videoContainer = document.getElementById('video-container');
const video = document.getElementById('video');

const episodesModal = document.getElementById('episodes-modal');
const modalBackdrop = document.getElementById('episodes-modal-backdrop');
const modalCloseBtn = document.getElementById('modal-close-btn');
const modalWatchlistBtn = document.getElementById('modal-watchlist-btn');
const modalPoster = document.getElementById('modal-poster');
const modalAnimeTitle = document.getElementById('modal-anime-title');
const modalAnimeMeta = document.getElementById('modal-anime-meta');
const modalEpisodeGrid = document.getElementById('modal-episode-grid');

// ── View Switching Navigation ──────────────────────────────────────
function showView(view) {
    activeView = view;

    homeView.classList.toggle('hidden', view !== 'home');
    watchlistView.classList.toggle('hidden', view !== 'watchlist');
    searchView.classList.toggle('hidden', view !== 'search');
    playerView.classList.toggle('hidden', view !== 'player');

    navBrowseBtn.classList.toggle('active', view === 'home');
    navWatchlistBtn.classList.toggle('active', view === 'watchlist');
    navPlayerBtn.classList.toggle('active', view === 'player');

    if (view === 'home') {
        renderKeepWatching();
    } else if (view === 'watchlist') {
        renderWatchlist();
    }

    if (hasActiveMedia) {
        navPlayerBtn.style.display = 'inline-flex';
    }
}

if (navBrowseBtn) navBrowseBtn.addEventListener('click', () => showView('home'));
if (navWatchlistBtn) navWatchlistBtn.addEventListener('click', () => showView('watchlist'));
if (brandLogoBtn) brandLogoBtn.addEventListener('click', () => showView('home'));
if (navPlayerBtn) navPlayerBtn.addEventListener('click', () => showView('player'));
if (backToBrowseBtn) backToBrowseBtn.addEventListener('click', () => showView('home'));
if (closeWatchlistBtn) closeWatchlistBtn.addEventListener('click', () => showView('home'));

// ── Keep Watching (SQLite-Backed) ──────────────────────────────────
async function loadKeepWatchingFromServer() {
    try {
        const resp = await fetch('/api/history');
        if (resp.ok) {
            const data = await resp.json();
            keepWatchingList = data.items || [];
        }
    } catch (err) {
        console.warn('[KeepWatching] Server load failed:', err);
    }
    renderKeepWatching();
}

function upsertLocalKeepWatching(entry) {
    if (!entry || !entry.id) return null;
    const existingIdx = keepWatchingList.findIndex(item => item.id === entry.id);

    const updated = {
        id: entry.id,
        title: entry.title || 'Anime',
        image: entry.image || null,
        episodeId: entry.episodeId || '1',
        episodeNumber: entry.episodeNumber || '1',
        currentTime: typeof entry.currentTime === 'number' ? entry.currentTime : 0,
        duration: typeof entry.duration === 'number' ? entry.duration : 0,
        updatedAt: Date.now(),
    };

    if (existingIdx !== -1) {
        const prev = keepWatchingList[existingIdx];
        updated.image = updated.image || prev.image;
        updated.currentTime = typeof entry.currentTime === 'number' ? entry.currentTime : (prev.currentTime || 0);
        updated.duration = updated.duration || prev.duration || 0;
        keepWatchingList.splice(existingIdx, 1);
    }

    keepWatchingList.unshift(updated);
    if (keepWatchingList.length > 24) keepWatchingList.length = 24;
    return updated;
}

async function syncKeepWatchingItemToServer(item, keepalive = false) {
    if (!item || !item.id) return;
    try {
        await fetch(`/api/history/${encodeURIComponent(item.id)}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            keepalive,
            body: JSON.stringify({
                title: item.title,
                image: item.image,
                episodeId: item.episodeId,
                episodeNumber: item.episodeNumber,
                currentTime: item.currentTime,
                duration: item.duration,
            }),
        });
    } catch (err) {
        console.warn('[KeepWatching] Server sync failed:', err);
    }
}

function saveKeepWatching(entry) {
    const updated = upsertLocalKeepWatching(entry);
    if (!updated) return;
    renderKeepWatching();
    syncKeepWatchingItemToServer(updated);
}

function updateProgress(currentTime, duration, force = false, keepalive = false) {
    if (!currentShowId) return;
    const now = Date.now();
    if (!force && now - lastProgressSave < 8000) return;
    lastProgressSave = now;

    const item = keepWatchingList.find(it => it.id === currentShowId);
    if (!item) return;

    item.currentTime = Number.isFinite(currentTime) ? currentTime : 0;
    if (Number.isFinite(duration) && duration > 0) item.duration = duration;
    item.updatedAt = now;

    syncKeepWatchingItemToServer(item, keepalive);
}

async function removeKeepWatching(showId, e) {
    if (e) e.stopPropagation();
    const prev = [...keepWatchingList];
    keepWatchingList = keepWatchingList.filter(it => it.id !== showId);
    renderKeepWatching();

    try {
        const resp = await fetch(`/api/history/${encodeURIComponent(showId)}`, { method: 'DELETE' });
        if (!resp.ok) throw new Error('Delete failed');
    } catch (err) {
        console.warn('[KeepWatching] Remove failed:', err);
        keepWatchingList = prev;
        renderKeepWatching();
    }
}

async function clearAllKeepWatching() {
    if (!confirm('Clear all items from your Keep Watching history?')) return;
    const prev = [...keepWatchingList];
    keepWatchingList = [];
    renderKeepWatching();

    try {
        const resp = await fetch('/api/history', { method: 'DELETE' });
        if (!resp.ok) throw new Error('Clear failed');
    } catch (err) {
        console.warn('[KeepWatching] Clear failed:', err);
        keepWatchingList = prev;
        renderKeepWatching();
    }
}

if (clearHistoryBtn) clearHistoryBtn.addEventListener('click', clearAllKeepWatching);

document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden' && currentShowId && video && video.currentTime > 0) {
        updateProgress(video.currentTime, video.duration, true, true);
    }
});

function formatTime(seconds) {
    if (!seconds || isNaN(seconds)) return '0:00';
    const m = Math.floor(seconds / 60);
    const s = Math.floor(seconds % 60);
    return `${m}:${s < 10 ? '0' : ''}${s}`;
}

function renderKeepWatching() {
    if (!keepWatchingGrid) return;
    const list = keepWatchingList;

    keepWatchingCount.textContent = `${list.length}`;
    if (clearHistoryBtn) {
        clearHistoryBtn.style.display = list.length > 0 ? 'inline-block' : 'none';
    }

    if (list.length === 0) {
        keepWatchingGrid.innerHTML = `
            <div class="empty-box" style="grid-column: 1 / -1;">
                <div class="empty-icon">📺</div>
                <h4>No anime in progress</h4>
                <p>Pick any anime from Last Added or search above to start watching!</p>
            </div>`;
        return;
    }

    keepWatchingGrid.innerHTML = '';
    list.forEach(item => {
        const card = document.createElement('article');
        card.className = 'anime-card keep-watching-card';
        card.setAttribute('data-id', item.id);

        const percent = (item.duration > 0 && item.currentTime > 0)
            ? Math.min(100, Math.round((item.currentTime / item.duration) * 100))
            : 0;

        const timeLabel = item.duration > 0
            ? `${formatTime(item.currentTime)} / ${formatTime(item.duration)}`
            : `Episode ${item.episodeNumber}`;

        const posterHtml = item.image
            ? `<img class="card-poster" src="${escapeHtml(item.image)}" alt="" loading="lazy" onerror="this.onerror=null;this.parentElement.innerHTML='<div class=\\\'card-poster-placeholder\\\'>🎬</div>'">`
            : `<div class="card-poster-placeholder">🎬</div>`;

        card.innerHTML = `
            <div class="card-poster-wrap">
                ${posterHtml}
                <div class="card-badges">
                    <span class="card-badge ep-count">Ep ${escapeHtml(item.episodeNumber || '1')}</span>
                </div>
                <div class="card-play-overlay">
                    <div class="play-icon-circle">▶</div>
                </div>
                <div class="card-progress-bar">
                    <div class="card-progress-fill" style="width: ${percent}%;"></div>
                </div>
                <button class="card-dismiss-btn" title="Remove from Keep Watching">✕</button>
            </div>
            <div class="card-info">
                <h3 class="card-title" title="${escapeHtml(item.title)}">${escapeHtml(item.title)}</h3>
                <div class="card-meta">
                    <span class="highlight">Resume Ep ${escapeHtml(item.episodeNumber || '1')}</span>
                    <span>${timeLabel}</span>
                </div>
            </div>`;

        card.addEventListener('click', () => resumeFromKeepWatching(item));

        const dismissBtn = card.querySelector('.card-dismiss-btn');
        if (dismissBtn) {
            dismissBtn.addEventListener('click', (ev) => removeKeepWatching(item.id, ev));
        }

        keepWatchingGrid.appendChild(card);
    });
}

function applyResolvedAnimeMigration(resolved) {
    if (!resolved || !resolved.oldId || !resolved.id || resolved.oldId === resolved.id) return;

    const oldId = resolved.oldId;
    const newId = resolved.id;

    // Update Watchlist in memory (deduplicating if newId already exists)
    const oldWatchIdx = watchlistItems.findIndex(it => it.id === oldId);
    if (oldWatchIdx !== -1) {
        const oldWatch = watchlistItems[oldWatchIdx];
        const existingNewIdx = watchlistItems.findIndex(it => it.id === newId);
        if (existingNewIdx !== -1) {
            watchlistItems[existingNewIdx] = {
                ...watchlistItems[existingNewIdx],
                image: resolved.image || watchlistItems[existingNewIdx].image || oldWatch.image,
                episodeCount: resolved.episodeCount || watchlistItems[existingNewIdx].episodeCount,
            };
            watchlistItems.splice(oldWatchIdx, 1);
        } else {
            watchlistItems[oldWatchIdx] = {
                ...oldWatch,
                id: newId,
                title: resolved.title || oldWatch.title,
                image: resolved.image || oldWatch.image,
                type: resolved.type || oldWatch.type,
                episodeCount: resolved.episodeCount || oldWatch.episodeCount,
            };
        }
        watchlistIds = new Set(watchlistItems.map(it => it.id));
        syncWatchlistUiState();
    }

    // Update Keep Watching in memory (deduplicating if newId already exists)
    const oldHistIdx = keepWatchingList.findIndex(it => it.id === oldId);
    if (oldHistIdx !== -1) {
        const oldHist = keepWatchingList[oldHistIdx];
        const existingNewIdx = keepWatchingList.findIndex(it => it.id === newId);
        if (existingNewIdx !== -1) {
            keepWatchingList[existingNewIdx] = {
                ...keepWatchingList[existingNewIdx],
                image: resolved.image || keepWatchingList[existingNewIdx].image || oldHist.image,
            };
            keepWatchingList.splice(oldHistIdx, 1);
        } else {
            keepWatchingList[oldHistIdx] = {
                ...oldHist,
                id: newId,
                title: resolved.title || oldHist.title,
                image: resolved.image || oldHist.image,
                episodeId: resolved.episodeId || oldHist.episodeNumber || oldHist.episodeId,
            };
        }
        renderKeepWatching();
    }

    if (currentShowId === oldId) {
        currentShowId = newId;
        if (resolved.title) currentShowTitle = resolved.title;
        if (resolved.image) currentShowImage = resolved.image;
        if (resolved.episodeId) currentEpisodeId = resolved.episodeId;
        if (resolved.episodeNumber) currentEpisode = resolved.episodeNumber;
    }

    if (modalAnime && modalAnime.id === oldId) {
        modalAnime = {
            ...modalAnime,
            id: newId,
            title: resolved.title || modalAnime.title,
            image: resolved.image || modalAnime.image,
            episodeCount: resolved.episodeCount || modalAnime.episodeCount,
            type: resolved.type || modalAnime.type,
        };
    }
}

async function resumeFromKeepWatching(item) {
    currentShowId = item.id;
    currentShowTitle = item.title;
    currentShowImage = item.image;
    currentEpisode = item.episodeNumber || '1';
    currentEpisodeId = item.episodeId || item.episodeNumber || '1';

    showView('player');
    showLoadingOverlay(`Resuming ${item.title} (Ep ${item.episodeNumber})...`);

    try {
        const streamParams = new URLSearchParams({
            ep: currentEpisodeId,
            title: item.title || '',
            epNum: item.episodeNumber || '1',
        });
        const resp = await fetch(`/api/anime/${encodeURIComponent(item.id)}/stream?${streamParams.toString()}`);
        const data = await resp.json();

        if (!resp.ok) throw new Error(data.error || 'Failed to resolve stream');
        if (!data.selectedUrl) throw new Error('No video stream source found');

        if (data.resolvedAnime) {
            applyResolvedAnimeMigration(data.resolvedAnime);
        }

        hasActiveMedia = true;
        updateNowPlaying(currentShowTitle || item.title, currentEpisode || item.episodeNumber);

        loadStream(data.selectedUrl, data.format || 'hls', () => {
            if (item.currentTime && item.currentTime > 5) {
                video.currentTime = item.currentTime;
            }
            video.play().catch(() => {});
        }, data.subtitles || []);

        hideLoadingOverlay();
    } catch (err) {
        console.error('[Resume] Error:', err);
        hideLoadingOverlay();
        showToastNotice(`Unable to resume: ${err.message}. Opening episode selector...`);
        openEpisodesModal({ id: item.id, title: item.title, image: item.image });
    }
}

// ── Personal Watchlist / Favorites ─────────────────────────────────
async function loadWatchlistFromServer() {
    try {
        const resp = await fetch('/api/watchlist');
        if (resp.ok) {
            const data = await resp.json();
            watchlistItems = data.items || [];
            watchlistIds = new Set(watchlistItems.map(it => it.id));
        }
    } catch (err) {
        console.warn('[Watchlist] Server load failed:', err);
    }
    syncWatchlistUiState();
}

function syncWatchlistUiState() {
    if (navWatchlistCount) navWatchlistCount.textContent = String(watchlistItems.length);
    if (watchlistViewCount) watchlistViewCount.textContent = `${watchlistItems.length} Saved`;

    document.querySelectorAll('.card-watchlist-btn[data-anime-id]').forEach((btn) => {
        const id = btn.getAttribute('data-anime-id');
        const saved = watchlistIds.has(id);
        btn.classList.toggle('saved', saved);
        btn.textContent = saved ? '★' : '☆';
        btn.title = saved ? 'Remove from Watchlist' : 'Add to Watchlist';
    });

    if (modalWatchlistBtn && modalAnime) {
        const saved = watchlistIds.has(modalAnime.id);
        modalWatchlistBtn.classList.toggle('saved', saved);
        modalWatchlistBtn.textContent = saved ? '★ In Watchlist' : '☆ Watchlist';
    }

    if (activeView === 'watchlist') {
        renderWatchlist();
    }
}

async function toggleWatchlist(anime, event) {
    if (event) event.stopPropagation();
    if (!anime || !anime.id) return;

    const alreadySaved = watchlistIds.has(anime.id);
    const prevItems = [...watchlistItems];
    const prevIds = new Set(watchlistIds);

    if (alreadySaved) {
        watchlistIds.delete(anime.id);
        watchlistItems = watchlistItems.filter(it => it.id !== anime.id);
    } else {
        watchlistIds.add(anime.id);
        watchlistItems.unshift({
            id: anime.id,
            title: anime.title || 'Anime',
            image: anime.image || null,
            type: anime.type || 'Anime',
            episodeCount: anime.episodeCount || null,
            addedAt: Date.now(),
        });
    }
    syncWatchlistUiState();

    try {
        const resp = alreadySaved
            ? await fetch(`/api/watchlist/${encodeURIComponent(anime.id)}`, { method: 'DELETE' })
            : await fetch(`/api/watchlist/${encodeURIComponent(anime.id)}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    title: anime.title,
                    image: anime.image,
                    type: anime.type,
                    episodeCount: anime.episodeCount,
                }),
            });

        if (!resp.ok) throw new Error('Watchlist update failed');
        showToastNotice(alreadySaved ? `Removed "${anime.title}" from Watchlist` : `Saved "${anime.title}" to Watchlist`);
    } catch (err) {
        console.warn('[Watchlist] Toggle failed:', err);
        watchlistItems = prevItems;
        watchlistIds = prevIds;
        syncWatchlistUiState();
        showToastNotice('Could not update watchlist. Please try again.');
    }
}

function renderWatchlist() {
    if (!watchlistGrid) return;
    if (watchlistViewCount) watchlistViewCount.textContent = `${watchlistItems.length} Saved`;

    if (watchlistItems.length === 0) {
        watchlistGrid.innerHTML = `
            <div class="empty-box" style="grid-column: 1 / -1;">
                <div class="empty-icon">⭐</div>
                <h4>Your Watchlist is empty</h4>
                <p>Click the ☆ icon on any anime card or episode dialog to save shows for later.</p>
            </div>`;
        return;
    }

    watchlistGrid.innerHTML = '';
    watchlistItems.forEach((anime) => {
        const card = createAnimeCard(anime, () => openEpisodesModal(anime));
        watchlistGrid.appendChild(card);
    });
}

if (modalWatchlistBtn) {
    modalWatchlistBtn.addEventListener('click', (e) => {
        if (modalAnime) toggleWatchlist(modalAnime, e);
    });
}

// ── Last Added (Backend API Integration) ───────────────────────────
async function fetchLastAdded() {
    lastAddedCount.textContent = 'Updating...';
    try {
        const resp = await fetch('/api/anime/last-added');
        const data = await resp.json();

        if (!resp.ok) throw new Error(data.error || 'Failed to fetch last added');

        lastAddedList = data.results || [];
        lastAddedCount.textContent = `${lastAddedList.length} Releases`;
        renderLastAdded(lastAddedList);
    } catch (err) {
        console.error('[LastAdded] Fetch error:', err);
        lastAddedCount.textContent = 'Error';
        lastAddedGrid.innerHTML = `
            <div class="empty-box" style="grid-column: 1 / -1;">
                <div class="empty-icon">⚠️</div>
                <h4>Could not load recent anime</h4>
                <p>${escapeHtml(err.message)}</p>
                <button id="retry-last-added-btn" class="player-action-btn" style="margin-top: 10px;">Retry</button>
            </div>`;
        const retryBtn = document.getElementById('retry-last-added-btn');
        if (retryBtn) retryBtn.addEventListener('click', fetchLastAdded);
    }
}

function renderLastAdded(items) {
    if (!lastAddedGrid) return;

    if (!items || items.length === 0) {
        lastAddedGrid.innerHTML = `
            <div class="empty-box" style="grid-column: 1 / -1;">
                <div class="empty-icon">🎬</div>
                <h4>No recent anime available</h4>
                <p>Try searching for titles using the search bar above.</p>
            </div>`;
        return;
    }

    lastAddedGrid.innerHTML = '';
    items.forEach(anime => {
        const card = createAnimeCard(anime, () => openEpisodesModal(anime));
        lastAddedGrid.appendChild(card);
    });
}

if (refreshLastAddedBtn) {
    refreshLastAddedBtn.addEventListener('click', () => {
        lastAddedGrid.innerHTML = `
            <div class="skeleton-card"><div class="skeleton-poster"></div><div class="skeleton-text"></div></div>
            <div class="skeleton-card"><div class="skeleton-poster"></div><div class="skeleton-text"></div></div>
            <div class="skeleton-card"><div class="skeleton-poster"></div><div class="skeleton-text"></div></div>
            <div class="skeleton-card"><div class="skeleton-poster"></div><div class="skeleton-text"></div></div>`;
        fetchLastAdded();
    });
}

// ── Generic Anime Card Factory ─────────────────────────────────────
function createAnimeCard(anime, onClick) {
    const card = document.createElement('article');
    card.className = 'anime-card';
    card.setAttribute('data-id', anime.id);

    const saved = watchlistIds.has(anime.id);

    const posterHtml = anime.image
        ? `<img class="card-poster" src="${escapeHtml(anime.image)}" alt="" loading="lazy" onerror="this.onerror=null;this.parentElement.innerHTML='<div class=\\\'card-poster-placeholder\\\'>🎬</div>'">`
        : `<div class="card-poster-placeholder">🎬</div>`;

    card.innerHTML = `
        <div class="card-poster-wrap">
            ${posterHtml}
            <div class="card-badges">
                <span class="card-badge ep-count">📺 ${escapeHtml(anime.episodeCount || '?')} ep</span>
            </div>
            <button class="card-watchlist-btn ${saved ? 'saved' : ''}" data-anime-id="${escapeHtml(anime.id)}" type="button" title="${saved ? 'Remove from Watchlist' : 'Add to Watchlist'}">${saved ? '★' : '☆'}</button>
            <div class="card-play-overlay">
                <div class="play-icon-circle">▶</div>
            </div>
        </div>
        <div class="card-info">
            <h3 class="card-title" title="${escapeHtml(anime.title)}">${escapeHtml(anime.title)}</h3>
            <div class="card-meta">
                <span>JP Audio • Sub</span>
                <span class="highlight">${escapeHtml(anime.type || 'Anime')}</span>
            </div>
        </div>`;

    const wlBtn = card.querySelector('.card-watchlist-btn');
    if (wlBtn) {
        wlBtn.addEventListener('click', (ev) => toggleWatchlist(anime, ev));
    }

    card.addEventListener('click', onClick);
    return card;
}

// ── Search Anime Catalog ───────────────────────────────────────────
searchInput.addEventListener('input', () => {
    clearTimeout(searchTimer);
    const query = searchInput.value.trim();

    if (!query) {
        if (searchClearBtn) searchClearBtn.style.display = 'none';
        showView('home');
        return;
    }

    if (searchClearBtn) searchClearBtn.style.display = 'block';
    searchTimer = setTimeout(() => searchAnime(query), 320);
});

searchInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
        clearTimeout(searchTimer);
        const query = searchInput.value.trim();
        if (query) searchAnime(query);
    } else if (e.key === 'Escape') {
        clearSearch();
    }
});

function clearSearch() {
    searchInput.value = '';
    if (searchClearBtn) searchClearBtn.style.display = 'none';
    showView('home');
}

if (searchClearBtn) searchClearBtn.addEventListener('click', clearSearch);
if (closeSearchBtn) closeSearchBtn.addEventListener('click', clearSearch);

async function searchAnime(query) {
    showView('search');

    searchViewTitle.textContent = `Search: "${query}"`;
    searchViewCount.textContent = 'Searching...';

    searchResultsGrid.innerHTML = `
        <div class="skeleton-card"><div class="skeleton-poster"></div><div class="skeleton-text"></div></div>
        <div class="skeleton-card"><div class="skeleton-poster"></div><div class="skeleton-text"></div></div>
        <div class="skeleton-card"><div class="skeleton-poster"></div><div class="skeleton-text"></div></div>
        <div class="skeleton-card"><div class="skeleton-poster"></div><div class="skeleton-text"></div></div>`;

    try {
        const resp = await fetch(`/api/anime/search?q=${encodeURIComponent(query)}`);
        const data = await resp.json();

        if (!resp.ok) throw new Error(data.error || 'Search failed');

        const results = data.results || [];
        searchViewCount.textContent = `${results.length} Results`;

        if (results.length === 0) {
            searchResultsGrid.innerHTML = `
                <div class="empty-box" style="grid-column: 1 / -1;">
                    <div class="empty-icon">😕</div>
                    <h4>No anime found</h4>
                    <p>We couldn't find any results for "${escapeHtml(query)}". Try another spelling or title.</p>
                </div>`;
            return;
        }

        searchResultsGrid.innerHTML = '';
        results.forEach((anime) => {
            const card = createAnimeCard(anime, () => openEpisodesModal(anime));
            searchResultsGrid.appendChild(card);
        });
    } catch (err) {
        searchViewCount.textContent = 'Error';
        searchResultsGrid.innerHTML = `
            <div class="empty-box" style="grid-column: 1 / -1;">
                <div class="empty-icon">⚠️</div>
                <h4>Search Error</h4>
                <p>${escapeHtml(err.message)}</p>
            </div>`;
    }
}

// ── Episodes Selection Modal ───────────────────────────────────────
async function openEpisodesModal(anime) {
    modalAnime = anime;
    currentShowId = anime.id;
    currentShowTitle = anime.title;
    currentShowImage = anime.image;

    modalAnimeTitle.textContent = anime.title;
    modalAnimeMeta.textContent = 'Loading episodes...';

    if (modalWatchlistBtn) {
        const saved = watchlistIds.has(anime.id);
        modalWatchlistBtn.classList.toggle('saved', saved);
        modalWatchlistBtn.textContent = saved ? '★ In Watchlist' : '☆ Watchlist';
    }

    if (anime.image) {
        modalPoster.src = anime.image;
        modalPoster.style.display = 'block';
    } else {
        modalPoster.style.display = 'none';
    }

    modalEpisodeGrid.innerHTML = '<div class="spinner" style="margin: 30px auto; grid-column: 1 / -1;"></div>';
    episodesModal.classList.add('active');

    try {
        const epQuery = anime.title ? `?title=${encodeURIComponent(anime.title)}` : '';
        const resp = await fetch(`/api/anime/${encodeURIComponent(anime.id)}/episodes${epQuery}`);
        const data = await resp.json();

        if (!resp.ok) throw new Error(data.error || 'Failed to fetch episodes');

        let activeAnime = anime;
        if (data.resolvedAnime) {
            applyResolvedAnimeMigration(data.resolvedAnime);
            activeAnime = modalAnime || {
                ...anime,
                id: data.resolvedAnime.id,
                title: data.resolvedAnime.title || anime.title,
                image: data.resolvedAnime.image || anime.image,
            };
            modalAnimeTitle.textContent = activeAnime.title;
            if (activeAnime.image) {
                modalPoster.src = activeAnime.image;
                modalPoster.style.display = 'block';
            }
            if (modalWatchlistBtn) {
                const saved = watchlistIds.has(activeAnime.id);
                modalWatchlistBtn.classList.toggle('saved', saved);
                modalWatchlistBtn.textContent = saved ? '★ In Watchlist' : '☆ Watchlist';
            }
        }

        const episodes = data.episodes || [];
        modalAnimeMeta.textContent = `${episodes.length} Episodes • Japanese Audio • EN/ES Subtitles`;

        modalEpisodeGrid.innerHTML = '';
        if (episodes.length === 0) {
            modalEpisodeGrid.innerHTML = '<div class="empty-box" style="grid-column: 1 / -1; padding: 20px;"><p>No episodes available</p></div>';
            return;
        }

        episodes.forEach(ep => {
            const epNumber = typeof ep === 'object' ? ep.number : String(ep);
            const epId = typeof ep === 'object' ? ep.id : String(ep);

            const btn = document.createElement('button');
            btn.className = 'ep-btn';
            if (currentShowId === activeAnime.id && String(currentEpisode) === String(epNumber)) {
                btn.classList.add('active');
            }
            btn.innerHTML = `<span>Ep</span><strong>${escapeHtml(epNumber)}</strong>`;
            btn.title = `Watch Episode ${epNumber}`;
            btn.addEventListener('click', () => selectEpisode(epId, epNumber, activeAnime, btn));
            modalEpisodeGrid.appendChild(btn);
        });
    } catch (err) {
        modalAnimeMeta.textContent = 'Error loading episodes';
        modalEpisodeGrid.innerHTML = `<div class="empty-box" style="grid-column: 1 / -1; padding: 20px;"><p>⚠️ ${escapeHtml(err.message)}</p></div>`;
    }
}

function closeEpisodesModal() {
    episodesModal.classList.remove('active');
}

if (modalCloseBtn) modalCloseBtn.addEventListener('click', closeEpisodesModal);
if (modalBackdrop) modalBackdrop.addEventListener('click', closeEpisodesModal);
if (playerEpisodesBtn) {
    playerEpisodesBtn.addEventListener('click', () => {
        if (currentShowId && currentShowTitle) {
            openEpisodesModal({
                id: currentShowId,
                title: currentShowTitle,
                image: currentShowImage,
            });
        }
    });
}

// ── Select Episode & Load Stream ───────────────────────────────────
async function selectEpisode(epId, epNumber, anime, btnEl) {
    if (btnEl) {
        document.querySelectorAll('#modal-episode-grid .ep-btn.active').forEach(el => el.classList.remove('active'));
        btnEl.classList.add('active');
        btnEl.classList.add('loading');
    }

    currentEpisode = epNumber;
    currentEpisodeId = epId;
    closeEpisodesModal();
    showView('player');

    showLoadingOverlay(`Loading ${anime.title} — Episode ${epNumber}...`);
    hasActiveMedia = true;
    updateNowPlaying(anime.title, epNumber);

    saveKeepWatching({
        id: anime.id,
        title: anime.title,
        image: anime.image,
        episodeId: epId,
        episodeNumber: epNumber,
        currentTime: 0,
        duration: 0,
    });

    try {
        const resp = await fetch(`/api/anime/${encodeURIComponent(anime.id)}/stream?ep=${encodeURIComponent(epId)}`);
        const data = await resp.json();

        if (!resp.ok) throw new Error(data.error || 'Failed to resolve stream');
        if (!data.selectedUrl) throw new Error('No sources found for this episode');

        loadStream(data.selectedUrl, data.format || 'hls', () => {
            video.play().catch(() => {});
        }, data.subtitles || []);
        hideLoadingOverlay();
    } catch (err) {
        console.error('[Stream] Resolution error:', err);
        hideLoadingOverlay();
        showLoadingOverlay(`⚠️ ${err.message}`);
        setTimeout(hideLoadingOverlay, 3500);
    } finally {
        if (btnEl) btnEl.classList.remove('loading');
    }
}

// ── Stream Loading & Subtitles ─────────────────────────────────────
function loadStream(url, format = 'hls', onReady = null, subtitles = []) {
    if (!url || typeof url !== 'string') return;

    if (hls) {
        hls.destroy();
        hls = null;
    }

    while (video.firstChild) {
        video.removeChild(video.firstChild);
    }

    if (subtitles && Array.isArray(subtitles)) {
        subtitles.forEach((sub, idx) => {
            if (!sub.url) return;
            const track = document.createElement('track');
            track.kind = 'subtitles';
            track.label = sub.label || (sub.lang === 'es' ? 'Spanish' : 'English');
            track.srclang = sub.lang || (track.label === 'Spanish' ? 'es' : 'en');
            track.src = sub.url;
            if (sub.default || idx === 0) {
                track.default = true;
            }
            video.appendChild(track);
        });
    }

    const isHls = format === 'hls' || url.includes('.m3u8');

    if (isHls && Hls.isSupported()) {
        hls = new Hls({
            enableWorker: true,
            lowLatencyMode: true,
        });
        hls.loadSource(url);
        hls.attachMedia(video);
        hls.on(Hls.Events.MANIFEST_PARSED, () => {
            if (onReady) onReady();
        });
    } else if (isHls && video.canPlayType('application/vnd.apple.mpegurl')) {
        video.src = url;
        if (onReady) {
            video.addEventListener('loadedmetadata', onReady, { once: true });
        }
    } else {
        video.src = url;
        if (onReady) {
            video.addEventListener('loadedmetadata', onReady, { once: true });
        }
    }
}

function updateNowPlaying(title, episodeNumber) {
    if (!title) return;
    if (npBadgeTitle) npBadgeTitle.textContent = title;
    if (npBadgeEp) npBadgeEp.textContent = episodeNumber ? `Ep ${episodeNumber}` : '';
    if (nowPlayingBadge) nowPlayingBadge.style.display = 'flex';

    if (navPlayerBtn) {
        navPlayerBtn.style.display = 'inline-flex';
        navPlayerBtn.innerHTML = `<span>▶ ${escapeHtml(title)} (Ep ${escapeHtml(episodeNumber || '1')})</span>`;
    }
}

// ── Playback Progress Listeners ────────────────────────────────────
video.addEventListener('pause', () => {
    updateProgress(video.currentTime, video.duration, true);
});

video.addEventListener('seeked', () => {
    updateProgress(video.currentTime, video.duration, true);
});

video.addEventListener('timeupdate', () => {
    updateProgress(video.currentTime, video.duration, false);
});

// ── UI Overlays & Notifications ────────────────────────────────────
function showLoadingOverlay(msg) {
    hideLoadingOverlay();
    const overlay = document.createElement('div');
    overlay.id = 'loading-overlay';
    overlay.className = 'loading-overlay';
    overlay.innerHTML = `
        <div class="spinner"></div>
        <div class="msg">${escapeHtml(msg)}</div>`;
    videoContainer.appendChild(overlay);
}

function hideLoadingOverlay() {
    const el = document.getElementById('loading-overlay');
    if (el) el.remove();
}

function showToastNotice(msg) {
    const d = document.createElement('div');
    d.style.cssText = 'position:fixed;top:16px;right:16px;background:rgba(26,27,42,0.95);border:1px solid #6c5ce7;color:#f0f0f8;padding:10px 16px;border-radius:8px;font:12px sans-serif;z-index:99999;box-shadow:0 4px 16px rgba(0,0,0,0.5);transition:opacity 0.4s ease';
    d.textContent = 'ℹ️ ' + msg;
    document.body.appendChild(d);
    setTimeout(() => {
        d.style.opacity = '0';
        setTimeout(() => d.remove(), 400);
    }, 4500);
}

function escapeHtml(str) {
    if (!str) return '';
    const div = document.createElement('div');
    div.textContent = String(str);
    return div.innerHTML;
}

// ── Bootstrapping ──────────────────────────────────────────────────
async function boot() {
    await Promise.all([
        loadKeepWatchingFromServer(),
        loadWatchlistFromServer(),
        fetchLastAdded(),
    ]);
}

boot();

