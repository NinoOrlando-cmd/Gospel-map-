# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Purpose

GospelMap is a ministry tool for street evangelists to find high-attendance events across Massachusetts — and eventually the entire US and world.

**Creator:** Sora (@ninoorlando744 on TikTok)
**Live URL:** https://gospelmap.org (also served at https://gospel-map.vercel.app)
**GitHub:** https://github.com/NinoOrlando-cmd/Gospel-map-

## Architecture

- **Frontend:** Single file `index.html` — all CSS, HTML, and JS in one file. No build step, no bundler.
- **Backend:** Vercel serverless functions in `api/`
- **Hosting:** Vercel — auto-deploys on every GitHub push to `main`
- **Map:** Leaflet.js with CARTO raster tiles: `dark_all` in dark mode, `voyager` in light mode (needs `CARTO_API_KEY`, see below)
- **PWA:** `manifest.json` + `service-worker.js`

## Development

```bash
vercel dev        # local dev server with API functions at localhost:3000
vercel deploy     # manual preview deploy
vercel --prod     # manual production deploy
```

No build step, no tests, no linter. Edit → push to `main` → live in ~60 seconds.

## API Functions

| File | Purpose | Env Variable |
|------|---------|-------------|
| `api/events.js` | **What the page loads.** Serves the daily snapshot from Vercel Blob (CDN-cached 1 h); hides past events | `BLOB_READ_WRITE_TOKEN` |
| `api/refresh.js` | Daily Vercel Schedule `daily-refresh` (`vercel.json`, 5:00 AM America/New_York). The **only** code that spends search quota: runs all sources, merges, writes the snapshot. 401 without `Authorization: Bearer $CRON_SECRET` | `CRON_SECRET`, `BLOB_READ_WRITE_TOKEN` |
| `api/ticketmaster.js` | Sports, concerts, major venues in MA. Still public: the page's fallback when no snapshot exists (Ticketmaster is free) | `TICKETMASTER_API_KEY` |
| `api/_serpapi.js` | Helper, not an endpoint: Google Events via SerpApi — 4 MA zones (run only by refresh.js) | `SERPAPI_KEY` |
| `api/_snapshot.js` | Helper, not an endpoint: snapshot path, read from Blob, merge/de-dupe | — |
| `api/create-donation.js` | Stripe Checkout session (POST). Stripe returns donors to `/?donation=success` or `/?donation=cancelled`; `showDonationResult()` in `index.html` shows the thank-you screen and cleans the address | `STRIPE_SECRET_KEY` |
| `api/config.js` | Browser-safe settings for the frontend (CARTO tile key) | `CARTO_API_KEY` |
| `api/_venues.js` | Helper, not an endpoint: MA venue capacity table + crowd estimate | — |
| `api/_dates.js` | Helper, not an endpoint: date formatting, adds the year to Google dates | — |

Files in `api/` starting with `_` are shared helpers; Vercel does not expose them as URLs.

All API keys are in Vercel environment variables — never hardcode them. `api/config.js` may only return values that are public by design (the CARTO key appears in every tile URL); never return Stripe, SerpApi or Ticketmaster keys from it.

**Daily snapshot (scaling + quota guarantee):** visitors only ever load `/api/events`, which reads one JSON file (`events/latest.json`) from the `gospelmap-events` Blob store. Paid searches happen only when the Vercel Schedule `daily-refresh` calls `/api/refresh` (GET, with `Authorization: Bearer $CRON_SECRET`) once a day at 5 AM Boston time; on Hobby it may start up to 15 minutes late (jitter). New schedules on Preview branches start inactive, so previews don't spend searches. If a source fails, refresh keeps that source's events from the previous snapshot; it never overwrites a good snapshot with an empty one. To refresh by hand: Vercel dashboard → Schedules → `daily-refresh` → Run (or `vercel schedules invoke daily-refresh`). Run history is under Schedules too. (Migrated from the legacy `crons` field, Dec 2026.) If no snapshot exists, the page falls back to `/api/ticketmaster` only.

**Quota protection (inside each source):** each event function keeps an in-memory cache plus a `CDN_CACHE` header, and serves `lastGood` data on failure. SerpApi caches for 24 h (one refresh a day ≈ 120 SerpApi searches/month vs 250 free); Ticketmaster for 6 h (each refresh is up to 5 Ticketmaster calls — free tier allows 5,000/day). There is deliberately no public force-refresh parameter — don't add one.

**4 MA Zone Strategy** — Google Events (SerpApi) covers Massachusetts via 4 zone queries:
- **Boston Core** — Boston, Cambridge, Somerville, East Boston
- **North Shore** — Salem, Lynn, Gloucester, Beverly, Peabody
- **South Shore** — Quincy, Brockton, Plymouth, Weymouth
- **West MA** — Worcester, Springfield, Lowell, Lawrence

**SearchApi was removed (Dec 2026):** its free tier is 100 searches once, not monthly, and it was used up. SerpApi (`data.events_results`) is the only Google Events source. Old snapshots may still contain `sapi_` ids until those events pass.

**Ticketmaster** — fetches the next 30 days in pages of 200, up to 5 pages (Ticketmaster's 1,000-result limit), one page at a time 250 ms apart (5 requests/second limit). Returns events pre-geocoded (lat/lng from venue). Events with null coordinates and parking/add-on listings are filtered out. Same name + venue + day (matinee and evening shows, hourly tours) is collapsed into one event whose `time` lists the showtimes. Google Events (SerpApi) returns `null` coordinates and relies on Nominatim geocoding.

**Geocoding** — `_serpapi.js` calls Nominatim sequentially (Nominatim rate-limits parallel requests). Zone center coordinates are used as fallback with a small random offset to prevent pin stacking.

**Event ID prefixes:** `tm_` (Ticketmaster), `serp_` (SerpAPI). `sapi_` was SearchAPI (removed).

## Data Flow

1. `loadEvents()` checks localStorage for a cache ≤ 24 h old (`CACHE_KEY` / `CACHE_TIME_KEY` / `CACHE_MAX_AGE`)
2. If cached events exist, render them immediately (stale-while-revalidate); spinner stays up during background refresh
3. If no cache, show `showSkeletonList()` (5 animated placeholder cards) while fetching
4. Frontend fetches `/api/events` (the merged daily snapshot); if it's empty or fails, it fetches `/api/ticketmaster` instead
5. Merging and de-duplication happen in `api/refresh.js` (`mergeEvents()`): by name + date (`name.toLowerCase().trim() + '|' + date`); Ticketmaster is first, so its copy wins
6. Fresh results are saved to localStorage via `saveEventsCache()`; `renderAll()` replaces the stale view
7. If all APIs return nothing AND no cache exists, `showNoDataState()` renders an error message

**Event schema:** `{ id, name, category, date, dateISO, time, location, lat, lng, crowd, capacity, crowdBasis, description, source, url }`
- `date`: display string `"Dec 18, 2026"` (Google dates get their year from `isoFromMonthDay`); `dateISO`: `"2026-12-18"` or `null` — use it for sorting/filtering (`eventDay()` in `index.html`)
- `category`: `festival` | `sports` | `concert` | `community` | `market`
- `crowd`: integer estimated attendance — drives pin size, color, and sort order. Shown as `~6K`.
  - Venue in `api/_venues.js`: capacity × fill rate by category (sports 0.8, concert 0.85, community 0.75, festival 0.7, market 0.6), rounded to 2 significant figures
  - Unknown Ticketmaster venue: small fixed guess by category (most are clubs and bars)
  - Unknown Google venue: keyword guess from the title
  - Ticketmaster's `venue.upcomingEvents._total` is a count of upcoming events, **not** capacity — never use it as a crowd size
- `capacity`: venue capacity from the table, or `null`; `crowdBasis`: one line shown in the popup saying where `crowd` came from
- Crowd color scale (each has a dark-mode and a light-mode shade): green < 3K → blue < 10K → gold < 30K → orange < 100K → red ≥ 100K

## Frontend JS Structure (`index.html`)

Key globals:
- `map`, `markers[]` — Leaflet map instance and active marker array
- `allEvents[]` — merged event list from all APIs
- `activeFilter` — current category filter (`'all'` or a category string)
- `origin` — `{ lat, lng, label }` set by Near Me or the City dropdown (`setOrigin()`), or `null`; distances on cards/popups are straight-line miles from it
- `activeSort` — `'crowd'` (default), `'nearest'` (needs `origin`; picking it without one calls `locateMe()`), `'date'`, `'weekend'` (filters to Fri–Sun), or `'free'` (filters by empty URL or "free" in description). Note: `weekend` and `free` are filters, not sorts — they still sort by crowd.
- `loadingLive` — boolean; true while the background API fetch is in flight; keeps the spinner visible even when cached events are already displayed

Key functions:
- `loadEvents()` — checks localStorage cache, shows stale events or skeleton, fetches `/api/events` (falls back to `/api/ticketmaster`), saves and re-renders fresh results
- `showSkeletonList()` — renders 5 animated placeholder cards while waiting for first fetch
- `showNoDataState()` — renders an error message when APIs return nothing and no cache exists (also on the map)
- `setMapStatus(text, spinning)` — floating message at the top of the map (`#mapStatus`): "Loading events…", "Updating events…", or the error; `null` hides it
- `renderAll()` — clears markers and list, re-renders filtered+sorted events. Overlapping pins are stacked with the biggest crowd on top, and the soonest event on top when crowds tie
- `getFiltered()` — applies `activeFilter` and `activeSort` to `allEvents`
- `filterEvents(type, el)` / `sortEvents(type, el)` — update state and call `renderAll()`
- `focusEvent(ev)` — pans map to event, opens popup, scrolls sidebar card into view
- `makeIcon(crowd)` — returns a sized/colored Leaflet `DivIcon` based on crowd number
- `drawComingSoon()` — "Coming soon" labels on the other 49 states (`COMING_SOON_STATES`), shown at zoom 7 and below; overlapping labels are skipped. When a state goes live, remove it from the list
- `initMap()` — initializes Leaflet; `addBaseTiles()` / `tileUrl()` pick the map tiles for the current theme
- `locateMe()` — geolocation button handler; on success calls `setOrigin()` (switches to Nearest); if denied, the button says to pick a city
- `setOrigin(lat, lng, label)` — sets `origin`, updates the sidebar label, switches sort to Nearest
- `distanceMiles()` / `eventDistance(ev)` / `formatMiles()` — haversine distance helpers
- `changeCity(val)` — dropdown fallback for manual city selection; also calls `setOrigin()` from the city center
- `switchTab(tab)` — mobile tab toggle between list view and map view
- `openSettings()` / `setTheme(choice)` / `updateTheme()` — Settings panel and color theme (see Light and Dark)

CSS design tokens are in `:root` (dark mode); `[data-theme="light"]` right below overrides them for light mode.

### Light and Dark

Tapping the logo (top left, marked with a small gear) opens Settings, which offers Dark, Light and System. There is deliberately no Settings tab: Sora wants the phone tab bar uncrowded. The choice is saved in localStorage as `gospelmap_theme`; nothing saved = dark. The script at the top of `<head>` sets `data-theme` on `<html>` before anything paints, so the page never flashes the wrong colors.

- **Never write a fixed color in CSS or JS.** Use a token, and if you add one, give it a value in both blocks. Dark text on a gold button (`#0D0D0D`) is the exception: it works in both.
- Dark mode is black and gold; light mode is white and gold. `--gold` is for filled buttons in both. For **text and thin lines** use `--accent`, which is gold in dark mode and bronze in light mode: gold on white is only 2:1 contrast.
- Icons in the tab bar and Settings are inline SVGs with class `icon`, colored by `--icon` (gold on black, bronze on white). Don't use emoji there: they look different on every phone and ignore the theme.
- Light mode is for reading outside in the sun: keep text at 7:1 contrast or better.
- Pin and card colors are `--crowd-1` to `--crowd-5` (`crowdColor()` returns the token).
- A new page (e.g. `learn.html`) needs the same `<head>` script and both token blocks.

## Visitor Counting

Vercel Web Analytics: the script tag at the end of `index.html` loads `/_vercel/insights/script.js`, which Vercel serves on every deployment. Numbers are in the Vercel dashboard under gospel-map → Analytics (production only by default; previews are counted separately).

- **Every HTML page needs the tag.** A page without it is not counted.
- Free (Hobby) plan: 50,000 page views a month and 1 month of history. Over that, counting pauses; the site is not affected.
- No cookies. A visitor is an anonymous hash that resets daily, so someone who comes back on another day counts again.
- Button taps ("custom events", e.g. Near Me) need the Pro plan, so only page views are counted.
- The script skips automated browsers, so headless tests never show up in the numbers.
- `service-worker.js` must keep ignoring `/_vercel/`, or installed apps get stuck on an old copy of the script.

## Known Issues & Watch-outs

### API Base and Share URL

All fetches use `API_BASE + '/api/...'`. `API_BASE` is `''` (same origin) on gospelmap.org, `*.vercel.app` and `vercel dev`, and `https://gospel-map.vercel.app` on any other host. `APP_URL` (used by Share) is `https://gospelmap.org`. Visitors to the retired `ninoorlando-cmd.github.io` copy are redirected to gospelmap.org.

### Service Worker Cache

`service-worker.js` uses cache name `gospelmap-v2`. Strategy: page loads are network-first (cached page only when offline), so `index.html` changes reach installed apps without a bump; `/api/` calls are network-only; non-GET requests are not intercepted; other same-origin assets (icons, manifest) are cache-first — **bump `CACHE_NAME` when those change**; `/_vercel/` (visitor counting) is ignored; external resources (Leaflet, fonts) are network-with-cache-fallback; map tiles (`cartocdn`) are never cached.

### File Corruption (Critical)

When files are transferred via email or Microsoft Teams, backtick (`` ``` ``) and ellipsis (`...`) characters get inserted as standalone lines in JavaScript files. This breaks code silently.

**Fix:** Check for and remove any lines containing ONLY backticks or ellipsis. Use direct GitHub editing or Claude Code — never transfer JS files through Teams/email.

### iPhone Notch / Dynamic Island

`<meta name="viewport" content="..., viewport-fit=cover">` and `padding: env(safe-area-inset-top) 0 0 24px` on `header` extend the header background into the notch/Dynamic Island. The `html` element uses `var(--surface)` too, to fill any gap behind the status bar. In light mode the header keeps a dark strip there, because the installed iPhone app always draws a white clock and battery (`black-translucent`). `body` uses `height: 100dvh` (no padding-top). The mobile tab bar uses `padding-bottom: env(safe-area-inset-bottom)` for the home indicator. To change the header color, change `--surface`.

### Case Sensitivity

Vercel is case-sensitive. API files must be lowercase:
- `api/ticketmaster.js` ✅  `api/events.js` ✅  `api/_serpapi.js` ✅
- `api/Events.js` ❌ (will 404)

## Tech Stack

- **Frontend:** Vanilla JS, Leaflet.js, CARTO dark map tiles
- **Backend:** Node.js serverless functions on Vercel
- **APIs:** Ticketmaster, SerpApi (Google Events), Nominatim (geocoding)
- **Payments:** Stripe Checkout via `api/create-donation.js` (`STRIPE_SECRET_KEY` env var)
- **Database (planned):** Supabase (free tier)
- **Auth (planned):** Supabase Auth with Google OAuth

---

*"Go into all the world and preach the Gospel to every creature." — Mark 16:15*
