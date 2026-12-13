# ADR 0004: Pluggable Provider Abstraction & Content Neutrality

## Status
Accepted

## Context
AnimeSync aggregates anime catalogs and streams across pluggable providers (Miruro, Consumet, HiAnime, AllAnime). Upstream sites can change markup, rate-limit, or go offline. To keep the application maintainable, the web server and media proxy must remain decoupled from specific upstream sources.

## Decision
1. **Abstract Contract:** All providers subclass `BaseProvider` and adhere to normalized return types (`SearchResult`, `Episode`, `StreamResult`).
2. **Facade Isolation:** The `AnimeService` facade encapsulates TTL caching, provider selection, and automatic primary/fallback lookup. The Express server and proxy layer interact solely with `AnimeService`.
3. **Extensible Backends:** Alternative or private media backends (e.g. Jellyfin, Plex, or an S3-compatible HLS library) can be plugged in as a new `BaseProvider` subclass without modifying the UI or media proxy.
4. **Language Policy:** Providers target Japanese audio with English and Spanish subtitles (`mode = 'sub'`).

## Consequences
- **Positive:** Upstream provider breakage does not require frontend or server restructuring; easy integration of alternative media backends.
- **Negative:** Each provider must normalize its upstream schema into AnimeSync's standardized format.
