// Helper, not a public endpoint (underscore files aren't URLs). Only api/refresh.js
// runs this, once a day, so visitors can never spend SearchApi quota.
// It keeps the (req, res) handler shape so refresh.js can call it unchanged.
import { estimateFromVenue } from './_venues.js';
import { formatISODate, isoFromMonthDay, timeFromWhen } from './_dates.js';

// Module-level in-memory cache. Survives across warm invocations of the same
// serverless function instance. CDN s-maxage is the primary quota guard;
// this is the secondary guard for CDN misses and the lastGood fallback store.
const CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const CDN_CACHE = 's-maxage=86400, stale-while-revalidate=86400, stale-if-error=604800';
let _cache = { data: null, timestamp: 0, lastGood: null };

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET');

  const now = Date.now();

  // Serve in-memory cache if still fresh. (The public ?refresh=1 override was removed:
  // it let anyone force paid searches.)
  if (_cache.data && (now - _cache.timestamp) < CACHE_TTL_MS) {
    res.setHeader('Cache-Control', CDN_CACHE);
    return res.status(200).json(_cache.data);
  }

  const API_KEY = process.env.SEARCHAPI_KEY;

  if (!API_KEY) {
    if (_cache.lastGood) {
      res.setHeader('Cache-Control', CDN_CACHE);
      return res.status(200).json(_cache.lastGood);
    }
    return res.status(500).json({ error: 'SearchApi key not configured' });
  }

  const ZONES = [
    { name: 'Boston Core', query: 'events in Boston Cambridge Somerville Massachusetts', location: 'Boston, Massachusetts' },
    { name: 'North Shore', query: 'events in Salem Lynn Gloucester Beverly Massachusetts', location: 'Salem, Massachusetts' },
    { name: 'South Shore', query: 'events in Quincy Brockton Plymouth Massachusetts', location: 'Quincy, Massachusetts' },
    { name: 'West MA', query: 'events in Worcester Springfield Lowell Massachusetts', location: 'Worcester, Massachusetts' },
  ];

  try {
    var allEvents = [];
    var seen = {};

    for (var i = 0; i < ZONES.length; i++) {
      var zone = ZONES[i];
      try {
        var url = 'https://www.searchapi.io/api/v1/search' +
          '?engine=google_events' +
          '&q=' + encodeURIComponent(zone.query) +
          '&location=' + encodeURIComponent(zone.location) +
          '&gl=us' +
          '&hl=en' +
          '&api_key=' + API_KEY;

        var response = await fetch(url);
        if (!response.ok) {
          console.warn('SearchAPI zone skipped:', zone.name, response.status);
          continue;
        }

        var data = await response.json();
        var events = data.events || [];

        events.forEach(function(ev) {
          var dateISO = ev.date ? isoFromMonthDay(ev.date.start_date || ev.date.when) : null;
          // Same title on different days = different events; same title and day = duplicate.
          var key = (ev.title || '').toLowerCase().trim() + '|' + (dateISO || '');
          if (seen[key]) return;
          seen[key] = true;

          var address = '';
          if (ev.address && Array.isArray(ev.address)) {
            address = ev.address.join(', ');
          } else if (ev.address && typeof ev.address === 'string') {
            address = ev.address;
          }


          var category = guessCategory(ev.title || '');
          // Google usually names the venue in ev.venue.name or the first address line.
          var venueName = (ev.venue && ev.venue.name) || (Array.isArray(ev.address) ? ev.address[0] : '');
          var est = estimateFromVenue(venueName, category) || guessCrowd(ev.title || '', ev.description || '');

          allEvents.push({
            id: 'sapi_' + Math.random().toString(36).substr(2, 9),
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
            description: ev.description ? ev.description.slice(0, 150) : '',
            source: 'Google Events',
            url: ev.link || '',
            address: address,
            zone: zone.name,
            needsGeocode: true
          });
        });

      } catch (zoneErr) {
        console.error('Zone error:', zone.name, zoneErr.message);
      }
    }

    var geocoded = await geocodeEvents(allEvents);
    const responseData = { events: geocoded, total: geocoded.length };

    if (geocoded.length > 0) {
      // Fresh successful results — update both rolling cache and lastGood fallback.
      _cache.data = responseData;
      _cache.timestamp = now;
      _cache.lastGood = responseData;
    } else if (_cache.lastGood) {
      // SearchAPI returned nothing — serve last-good data and reset timer.
      _cache.data = _cache.lastGood;
      _cache.timestamp = now;
      res.setHeader('Cache-Control', CDN_CACHE);
      return res.status(200).json(_cache.lastGood);
    } else {
      // No events and no lastGood yet — short TTL so the CDN retries soon.
      _cache.data = responseData;
      _cache.timestamp = now;
      res.setHeader('Cache-Control', 's-maxage=300, stale-while-revalidate=60');
      return res.status(200).json(responseData);
    }

    res.setHeader('Cache-Control', CDN_CACHE);
    return res.status(200).json(_cache.data);

  } catch (err) {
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

  for (var i = 0; i < events.length; i++) {
    var ev = events[i];

    if (!ev.needsGeocode || !ev.address) {
      results.push(ev);
      continue;
    }

    try {
      var geoUrl = 'https://nominatim.openstreetmap.org/search' +
        '?q=' + encodeURIComponent(ev.address + ', Massachusetts, USA') +
        '&format=json&limit=1&countrycodes=us';

      var geoRes = await fetch(geoUrl, {
        headers: { 'User-Agent': 'GospelMap/1.0' }
      });

      if (geoRes.ok) {
        var geoData = await geoRes.json();
        if (geoData && geoData[0]) {
          ev.lat = parseFloat(geoData[0].lat);
          ev.lng = parseFloat(geoData[0].lon);
        }
      }
    } catch (e) {
      // Fall through to zone fallback
    }

    if (!ev.lat || !ev.lng) {
      var fallback = ZONE_COORDS[ev.zone] || ZONE_COORDS['Boston Core'];
      ev.lat = fallback.lat + (Math.random() - 0.5) * 0.08;
      ev.lng = fallback.lng + (Math.random() - 0.5) * 0.08;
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
  if (t.includes('concert') || t.includes('music') || t.includes('band') || t.includes('live') || t.includes('show')) return 'concert';
  if (t.includes('game') || t.includes('match') || t.includes(' vs ') || t.includes('race') || t.includes('marathon') || t.includes('run') || t.includes('5k')) return 'sports';
  if (t.includes('festival') || t.includes('fair') || t.includes('parade') || t.includes('carnival') || t.includes('expo')) return 'festival';
  if (t.includes('market') || t.includes('farmers') || t.includes('bazaar')) return 'market';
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
