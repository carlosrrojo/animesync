/**
 * Utilities for matching anime titles across streaming providers during
 * runtime self-healing or batch database migrations.
 */

/**
 * Normalize an anime title for provider-agnostic comparison.
 * @param {string} title
 * @returns {string}
 */
function normalizeTitle(title) {
    return String(title || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/['’`]/g, '')
        .replace(/[^a-z0-9]+/g, ' ')
        .trim();
}

/**
 * Extract explicit season number hints (e.g. "Season 2", "2nd Season", "S2") if present.
 * @param {string} normalized
 * @returns {number|null}
 */
function extractSeasonNumber(normalized) {
    const patterns = [
        /\bseason\s+(\d+)\b/,
        /\b(\d+)(?:st|nd|rd|th)\s+season\b/,
        /\bs(\d+)\b/,
        /\bpart\s+(\d+)\b/,
    ];
    for (const re of patterns) {
        const m = normalized.match(re);
        if (m) return parseInt(m[1], 10);
    }
    return null;
}

/**
 * Score how well `candidateTitle` matches `targetTitle` on a [0, 1] scale.
 * @param {string} targetTitle
 * @param {string} candidateTitle
 * @returns {number}
 */
function scoreTitleMatch(targetTitle, candidateTitle) {
    const a = normalizeTitle(targetTitle);
    const b = normalizeTitle(candidateTitle);
    if (!a || !b) return 0;
    if (a === b) return 1.0;

    const aSeason = extractSeasonNumber(a);
    const bSeason = extractSeasonNumber(b);
    if (aSeason !== null && bSeason !== null && aSeason !== bSeason) {
        return 0.1;
    }

    const aTokens = a.split(' ').filter(Boolean);
    const bTokens = b.split(' ').filter(Boolean);
    const aSet = new Set(aTokens);
    const bSet = new Set(bTokens);

    let intersection = 0;
    for (const tok of aSet) {
        if (bSet.has(tok)) intersection++;
    }
    if (intersection === 0) return 0;

    // Dice / F1 token overlap
    let score = (2 * intersection) / (aSet.size + bSet.size);

    // Slight boost when one is an exact prefix of the other (e.g., subtitle suffix)
    if (b.startsWith(`${a} `) || a.startsWith(`${b} `)) {
        score = Math.min(0.95, score + 0.12);
    }

    // Penalize matching a specific season against a base title (or vice versa)
    if ((aSeason === null) !== (bSeason === null)) {
        score *= 0.82;
    }

    return score;
}

/**
 * Pick the best matching candidate from provider search results for a saved title.
 * @param {string} targetTitle
 * @param {Array<{ id: string, title: string, image?: string|null, episodeCount?: number, type?: string }>} candidates
 * @param {number} [minScore=0.55]
 * @returns {object|null}
 */
function pickBestMatch(targetTitle, candidates, minScore = 0.55) {
    if (!targetTitle || !Array.isArray(candidates) || candidates.length === 0) {
        return null;
    }

    let best = null;
    let bestScore = -1;

    for (let i = 0; i < candidates.length; i++) {
        const cand = candidates[i];
        if (!cand || !cand.id || !cand.title) continue;

        const candidateTitles = [cand.title, ...(Array.isArray(cand.altTitles) ? cand.altTitles : [])];
        let baseScore = 0;
        for (const t of candidateTitles) {
            const s = scoreTitleMatch(targetTitle, t);
            if (s > baseScore) baseScore = s;
        }

        // Tiny tie-breaker favoring earlier search results from provider relevance ranking
        const tieBreak = Math.max(0, 0.01 - i * 0.001);
        const total = baseScore + tieBreak;

        if (baseScore >= minScore && total > bestScore) {
            bestScore = total;
            best = cand;
        }
    }

    return best;
}

module.exports = {
    normalizeTitle,
    extractSeasonNumber,
    scoreTitleMatch,
    pickBestMatch,
};
