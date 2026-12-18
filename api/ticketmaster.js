import { estimateFromVenue, unknownVenueGuess } from './_venues.js';
import { formatISODate } from './_dates.js';

// Module-level in-memory cache. Survives across warm invocations of the same
// serverless function instance. CDN s-maxage is the primary quota guard;
// this is the secondary guard for CDN misses and the lastGood fallback store.
const CACHE_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours
const CDN_CACHE = 's-maxage=21600, stale-while-revalidate=86400, stale-if-error=604800';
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

  const API_KEY = process.env.TICKETMASTER_API_KEY;

  if (!API_KEY) {
    if (_cache.lastGood) {
      res.setHeader('Cache-Control', CDN_CACHE);
      return res.status(200).json(_cache.lastGood);
    }
    return res.status(500).json({ error: 'Ticketmaster API key not configured' });
  }

  try {
    const rawEvents = await fetchAllPages(API_KEY);
    // Today in Massachusetts, as YYYY-MM-DD.
    const todayISO = new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' });

    var events = collapseShowtimes(rawEvents.map(function(ev) {
        const venue = ev._embedded && ev._embedded.venues
          ? ev._embedded.venues[0]
          : {};

        const lat = venue.location ? parseFloat(venue.location.latitude) : null;
        const lng = venue.location ? parseFloat(venue.location.longitude) : null;

        const segment = ev.classifications && ev.classifications[0] && ev.classifications[0].segment
          ? ev.classifications[0].segment.name.toLowerCase()
          : 'community';
        const category = mapSegment(segment);

        // Crowd = venue capacity x fill rate (see api/_venues.js).
        // Ticketmaster's venue.upcomingEvents._total is a count of upcoming
        // events at the venue, not its size, so it is no longer used.
        const est = estimateFromVenue(venue.name, category) || unknownVenueGuess(category);
        const localDate = ev.dates && ev.dates.start ? ev.dates.start.localDate : null;

        return {
          id: 'tm_' + ev.id,
          name: ev.name,
          category: category,
          date: localDate ? formatISODate(localDate) : 'TBD',
          dateISO: localDate || null,
          time: ev.dates && ev.dates.start && ev.dates.start.localTime
            ? formatTime(ev.dates.start.localTime)
            : 'TBD',
          location: [venue.name, venue.city ? venue.city.name : ''].filter(Boolean).join(', '),
          venueName: venue.name || '',
          lat: lat,
          lng: lng,
          crowd: est.crowd,
          capacity: est.capacity,
          crowdBasis: est.crowdBasis,
          description: shorten(ev.info || ev.pleaseNote || ('Live event at ' + (venue.name || 'Massachusetts venue')), 200),
          source: 'Ticketmaster',
          url: ev.url || ''
        };
      }).filter(function(ev) {
        // Multi-day runs that started earlier come back with their first date; skip them.
        return ev.lat && ev.lng && !isAddOn(ev.name) && !(ev.dateISO && ev.dateISO < todayISO);
      }));

    const responseData = { events: events };

    if (events.length > 0) {
      _cache.data = responseData;
      _cache.timestamp = now;
      _cache.lastGood = responseData;
    } else if (_cache.lastGood) {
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

function mapSegment(segment) {
  if (segment.includes('sport')) return 'sports';
  if (segment.includes('music')) return 'concert';
  if (segment.includes('art') || segment.includes('theatre')) return 'community';
  if (segment.includes('family')) return 'festival';
  return 'community';
}

function formatTime(timeStr) {
  if (!timeStr) return 'TBD';
  var parts = timeStr.split(':');
  var h = parseInt(parts[0]);
  var m = parts[1];
  var ampm = h >= 12 ? 'PM' : 'AM';
  h = h % 12 || 12;
  return h + ':' + m + ' ' + ampm;
}

// Ticketmaster returns at most 200 events per page and 1,000 per search.
// 30 days of Massachusetts events can be more than that; we take the first
// 1,000 by date, which covers roughly the next few weeks.
const PAGE_SIZE = 200;
const MAX_PAGES = 5;
const WINDOW_DAYS = 30;

async function fetchAllPages(apiKey) {
  const start = new Date();
  const end = new Date(start.getTime() + WINDOW_DAYS * 24 * 60 * 60 * 1000);
  const fmt = function(d) { return d.toISOString().split('.')[0] + 'Z'; };

  const pageUrl = function(page) {
    return 'https://app.ticketmaster.com/discovery/v2/events.json' +
      '?apikey=' + apiKey +
      '&stateCode=MA' +
      '&size=' + PAGE_SIZE +
      '&page=' + page +
      '&sort=date,asc' +
      '&startDateTime=' + fmt(start) +
      '&endDateTime=' + fmt(end);
  };

  const first = await fetch(pageUrl(0));
  if (!first.ok) {
    throw new Error('Ticketmaster ' + first.status + ': ' + (await first.text()).slice(0, 200));
  }
  const firstData = await first.json();
  let events = (firstData._embedded && firstData._embedded.events) || [];
  const totalPages = Math.min(MAX_PAGES, (firstData.page && firstData.page.totalPages) || 1);

  // One page at a time with a short pause: Ticketmaster allows 5 requests a second.
  for (let p = 1; p < totalPages; p++) {
    await new Promise(function(r) { setTimeout(r, 250); });
    try {
      const r = await fetch(pageUrl(p));
      if (!r.ok) break;
      const d = await r.json();
      events = events.concat((d._embedded && d._embedded.events) || []);
    } catch (e) {
      break; // keep what we have
    }
  }
  return events;
}

// Same show, same venue, same day (matinee + evening, hourly tours) -> one card
// listing the times. Input must be sorted by date and time.
function collapseShowtimes(events) {
  const byKey = {};
  const out = [];
  events.forEach(function(ev) {
    const key = (ev.name || '').toLowerCase().trim() + '|' + ev.venueName.toLowerCase() + '|' + ev.date;
    const existing = byKey[key];
    if (!existing) {
      ev.times = [ev.time];
      byKey[key] = ev;
      out.push(ev);
    } else if (existing.times.indexOf(ev.time) === -1) {
      existing.times.push(ev.time);
    }
  });
  out.forEach(function(ev) {
    if (ev.times.length > 3) {
      ev.time = ev.times[0] + ' (+' + (ev.times.length - 1) + ' more)';
    } else {
      ev.time = ev.times.join(', ');
    }
    delete ev.times;
    delete ev.venueName;
  });
  return out;
}

// Parking passes, fan passes, merchandise and other add-ons are listed as
// events, but they aren't crowds; the main game or show is listed separately.
function isAddOn(name) {
  return /\bparking\b|\bpremium seating\b|\bsuite rental\b|\b(fan|court|vip|club) pass\b|\breplica\b|\bgame ball\b|\bupgrade\b|\badd-on\b|\bmeet (&|and) greet\b/i.test(name || '') ||
    // Building tours ("TD Garden Arena Tour", "Sports Museum Tour") are small groups,
    // not crowds. Concert tours ("Rivalry Tour") don't match.
    /\b(arena|stadium|ballpark|museum|backstage|building|venue) tour\b/i.test(name || '');
}

function shorten(text, max) {
  if (!text || text.length <= max) return text || '';
  return text.slice(0, max).replace(/\s+\S*$/, '') + '…';
}
