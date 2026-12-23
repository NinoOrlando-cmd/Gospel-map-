// Helper, not a public endpoint (underscore files aren't URLs). Only api/refresh.js
// runs this, once a day, so visitors can never spend SerpApi quota.
// It keeps the (req, res) handler shape so refresh.js can call it unchanged.
import { estimateFromVenue } from './_venues.js';
import { formatISODate, isoFromMonthDay, timeFromWhen } from './_dates.js';

// Module-level in-memory cache. Survives across warm invocations of the same
// serverless function instance. CDN s-maxage is the primary quota guard;
// this is the secondary guard for CDN misses and the lastGood fallback store.
const CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const CDN_CACHE = 's-maxage=86400, stale-while-revalidate=86400, stale-if-error=604800';
let _cache = { data: null, timestamp: 0, lastGood: null };

// Time limits so one slow answer can't hold up the whole daily refresh.
const SEARCH_TIMEOUT_MS = 20 * 1000;  // each SerpApi search
const GEOCODE_TIMEOUT_MS = 5 * 1000;  // each Nominatim lookup
const GEOCODE_BUDGET_MS = 90 * 1000;  // all lookups together; the rest use zone centers
const GEOCODE_GAP_MS = 1100;          // Nominatim's usage policy: at most 1 request a second

function fetchWithTimeout(url, options, ms) {
  return fetch(url, Object.assign({}, options, { signal: AbortSignal.timeout(ms) }));
}

function sleep(ms) {
  return new Promise(function(r) { setTimeout(r, ms); });
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET');

  const now = Date.now();

  // Serve in-memory cache if still fresh. (The public ?refresh=1 override was removed:
  // it let anyone force paid searches.)
  // This prevents any SerpAPI call when the same function instance handles the request.
  if (_cache.data && (now - _cache.timestamp) < CACHE_TTL_MS) {
    res.setHeader('Cache-Control', CDN_CACHE);
    return res.status(200).json(_cache.data);
  }

  const API_KEY = process.env.SERPAPI_KEY;

  if (!API_KEY) {
    if (_cache.lastGood) {
      res.setHeader('Cache-Control', CDN_CACHE);
      return res.status(200).json(_cache.lastGood);
    }
    return res.status(500).json({ error: 'SerpApi key not configured' });
  }

  const ZONES = [
    { name: 'Boston Core', query: 'events in Boston Cambridge Somerville Massachusetts' },
    { name: 'North Shore', query: 'events in Salem Lynn Gloucester Beverly Peabody Massachusetts' },
    { name: 'South Shore', query: 'events in Quincy Brockton Plymouth Weymouth Massachusetts' },
    { name: 'West MA', query: 'events in Worcester Springfield Lowell Lawrence Massachusetts' },
  ];

  try {
    var allEvents = [];
    var seen = {};

    // The four zone searches run at the same time (they used to run one after
    // another), each with its own time limit. Results are then read in zone order,
    // so de-duplication works the same as before.
    var zoneResults = await Promise.all(ZONES.map(async function(zone) {
      try {
        var url = 'https://serpapi.com/search.json' +
          '?engine=google_events' +
          '&q=' + encodeURIComponent(zone.query) +
          '&location=Massachusetts,United+States' +
          '&gl=us' +
          '&hl=en' +
          '&api_key=' + API_KEY;

        var response = await fetchWithTimeout(url, {}, SEARCH_TIMEOUT_MS);
        if (!response.ok) {
          console.warn('SerpAPI zone skipped:', zone.name, response.status);
          return [];
        }
        var data = await response.json();
        return data.events_results || [];
      } catch (zoneErr) {
        console.error('Zone error:', zone.name, zoneErr.message);
        return [];
      }
    }));

    for (var i = 0; i < ZONES.length; i++) {
      var zone = ZONES[i];
      var events = zoneResults[i];

        events.forEach(function(ev) {
          var dateISO = ev.date ? isoFromMonthDay(ev.date.start_date || ev.date.when) : null;
          // Same title on different days = different events; same title and day = duplicate.
          var key = (ev.title || '').toLowerCase().trim() + '|' + (dateISO || '');
          if (seen[key]) return;
          seen[key] = true;

          var address = ev.address ? ev.address.join(', ') : '';

          var category = guessCategory(ev.title || '');
          // Google usually names the venue in ev.venue.name or the first address line.
          var venueName = (ev.venue && ev.venue.name) || (Array.isArray(ev.address) ? ev.address[0] : '');
          var est = estimateFromVenue(venueName, category) || guessCrowd(ev.title || '', '');

          allEvents.push({
            id: 'serp_' + Math.random().toString(36).substr(2, 9),
            name: ev.title || 'Unnamed Event',
            category: category,
            date: dateISO ? formatISODate(dateISO) : 'TBD',
            dateISO: dateISO,
            time: ev.date ? timeFromWhen(ev.date.when) : 'TBD',
            location: address || zone.name,
            lat: null,
            lng: null,
            crowd: est.crowd,
            capacity: est.capacity,
            crowdBasis: est.crowdBasis,
            description: ev.description || '',
            source: 'Google Events',
            url: ev.link || '',
            address: address,
            zone: zone.name,
            needsGeocode: true
          });
        });
    }

    var geocoded = await geocodeEvents(allEvents);
    const responseData = { events: geocoded, total: geocoded.length };

    if (geocoded.length > 0) {
      // Fresh successful results — update both rolling cache and lastGood fallback.
      _cache.data = responseData;
      _cache.timestamp = now;
      _cache.lastGood = responseData;
    } else if (_cache.lastGood) {
      // SerpAPI returned nothing (quota exhausted, no events, etc.).
      // Serve last-good data and reset the timer so we don't hammer the API again
      // for another full TTL window.
      _cache.data = _cache.lastGood;
      _cache.timestamp = now;
      res.setHeader('Cache-Control', CDN_CACHE);
      return res.status(200).json(_cache.lastGood);
    } else {
      // No events and no lastGood yet — short TTL so the CDN retries soon
      // rather than locking in a blank map for 6 hours.
      _cache.data = responseData;
      _cache.timestamp = now;
      res.setHeader('Cache-Control', 's-maxage=300, stale-while-revalidate=60');
      return res.status(200).json(responseData);
    }

    res.setHeader('Cache-Control', CDN_CACHE);
    return res.status(200).json(_cache.data);

  } catch (err) {
    // On any unexpected error, serve lastGood rather than a blank map.
    if (_cache.lastGood) {
      res.setHeader('Cache-Control', CDN_CACHE);
      return res.status(200).json(_cache.lastGood);
    }
    return res.status(500).json({ error: err.message });
  }
}

async function geocodeEvents(events) {
  var results = [];

  var ZONE_COORDS = {
    'Boston Core': { lat: 42.3601, lng: -71.0589 },
    'North Shore': { lat: 42.5195, lng: -70.8967 },
    'South Shore': { lat: 42.2529, lng: -70.9773 },
    'West MA': { lat: 42.2626, lng: -71.8023 },
  };

  // Several events often share one venue address: look each address up once.
  var found = {};
  var started = Date.now();
  var lookups = 0;

  for (var i = 0; i < events.length; i++) {
    var ev = events[i];

    if (!ev.needsGeocode || !ev.address) {
      results.push(ev);
      continue;
    }

    var key = ev.address.toLowerCase().trim();
    if (!(key in found) && Date.now() - started < GEOCODE_BUDGET_MS) {
      found[key] = null;
      try {
        if (lookups > 0) await sleep(GEOCODE_GAP_MS);
        lookups++;
        var geoUrl = 'https://nominatim.openstreetmap.org/search' +
          '?q=' + encodeURIComponent(ev.address) +
          '&format=json&limit=1&countrycodes=us';

        var geoRes = await fetchWithTimeout(geoUrl, {
          headers: { 'User-Agent': 'GospelMap/1.0' }
        }, GEOCODE_TIMEOUT_MS);

        if (geoRes.ok) {
          var geoData = await geoRes.json();
          if (geoData && geoData[0]) {
            found[key] = { lat: parseFloat(geoData[0].lat), lng: parseFloat(geoData[0].lon) };
          }
        }
      } catch (e) {
        // Timed out or failed: fall through to zone fallback
      }
    }
    if (found[key]) {
      ev.lat = found[key].lat;
      ev.lng = found[key].lng;
    }

    if (!ev.lat || !ev.lng) {
      var fallback = ZONE_COORDS[ev.zone] || ZONE_COORDS['Boston Core'];
      ev.lat = fallback.lat + (Math.random() - 0.5) * 0.05;
      ev.lng = fallback.lng + (Math.random() - 0.5) * 0.05;
    }

    delete ev.needsGeocode;
    delete ev.address;
    delete ev.zone;
    results.push(ev);
  }

  return results;
}

function guessCategory(title) {
  var t = title.toLowerCase();
  if (t.includes('concert') || t.includes('music') || t.includes('band') || t.includes('live')) return 'concert';
  if (t.includes('game') || t.includes('match') || t.includes('vs') || t.includes('race') || t.includes('marathon') || t.includes('run')) return 'sports';
  if (t.includes('festival') || t.includes('fair') || t.includes('parade') || t.includes('carnival')) return 'festival';
  if (t.includes('market') || t.includes('farmers')) return 'market';
  return 'community';
}

function guessCrowd(title, description) {
  // Used only when the venue isn't in api/_venues.js. Keyword-based and rough,
  // so the card says so.
  var t = (title + ' ' + (description || '')).toLowerCase();
  var crowd = 300;
  if (t.includes('marathon') || t.includes('parade')) crowd = 10000;
  else if (t.includes('festival') || t.includes('fair') || t.includes('expo')) crowd = 3000;
  else if (t.includes('concert') || t.includes('game') || t.includes('match')) crowd = 1000;
  else if (t.includes('market') || t.includes('5k') || t.includes('run')) crowd = 800;
  return { crowd: crowd, capacity: null, crowdBasis: 'Rough guess from the event title' };
}
