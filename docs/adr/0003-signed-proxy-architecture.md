# ADR 0003: Signed Token Media Proxy & SSRF Defense

## Status
Accepted

## Context
Third-party anime CDNs restrict direct browser playback via CORS policies and referrer requirements (e.g. `Referer` header validation).

An open `/proxy/<url>` endpoint would:
1. Strip required referrers, breaking CDNs that enforce referer headers.
2. Act as an open proxy vulnerable to Server-Side Request Forgery (SSRF) and loopback/LAN exploitation.
3. Leave M3U8 child segment URLs and encryption key URLs unrewritten, causing browser CORS failures during HLS playback.

## Decision
1. **HMAC Signed URLs:** The proxy endpoint is restricted to `/proxy/v1?t=<token>`. Tokens are HMAC-SHA256 signatures over the target upstream URL, injected headers, and an expiration timestamp. Unsigned, tampered, or expired requests are rejected with `403 Forbidden`.
2. **SSRF & DNS Rebind Defense:** Hostnames are resolved through DNS and checked against all private, loopback, link-local (`169.254.169.254`), and carrier-grade NAT subnets before opening an upstream connection.
3. **M3U8 Body Rewriting:** The proxy parses `.m3u8` playlists and rewrites all segment lines, variant stream playlists, `#EXT-X-KEY:URI`, and `#EXT-X-MAP:URI` into child signed proxy tokens inheriting required headers.
4. **Range Requests & WebVTT Sniffing:** The proxy transparently forwards `Range` headers and exposes `Content-Range`, `Accept-Ranges`, and `Content-Length` for native seekable MP4 playback, while sniffing disguised WebVTT subtitle tracks so browsers render them properly.

## Consequences
- **Positive:** Immune to SSRF and open proxy abuse; guaranteed CDN referer injection; seamless CORS-free HLS and WebVTT playback; full byte-range MP4 seek support.
- **Negative:** Minor CPU overhead for parsing and rewriting M3U8 response bodies on initial playlist fetch.
