// The only code that spends paid search quota. Vercel Cron calls it once a day
// (see vercel.json); it fetches every source, merges them, and saves one file
// to Vercel Blob. Visitors read that file through /api/events and never reach
// SerpApi, however many of them there are.
//
// Protected by CRON_SECRET: Vercel Cron sends "Authorization: Bearer <CRON_SECRET>".
// Anyone else gets 401.

import { put } from '@vercel/blob';
import ticketmaster from './ticketmaster.js';
import serpapi from './_serpapi.js';
import { SNAPSHOT_PATH, readSnapshot, mergeEvents, todayISO } from './_snapshot.js';

// id prefix -> source name, in merge priority order.
const SOURCES = [
  { name: 'ticketmaster', prefix: 'tm_', handler: ticketmaster },
  { name: 'serpapi', prefix: 'serp_', handler: serpapi }
];

// One slow source must not stop the snapshot from being saved. After this long,
// refresh stops waiting for a source and keeps that source's events from the
// previous snapshot instead. Must stay well under maxDuration in vercel.json.
const SOURCE_DEADLINE_MS = 240 * 1000;

// Run an existing (req, res) handler in-process and capture its JSON, giving up
// after SOURCE_DEADLINE_MS. Also records how long the source took.
function runHandler(handler) {
  const started = Date.now();
  let timer;
  const deadline = new Promise(function(resolve) {
    timer = setTimeout(function() {
      resolve({ code: 504, body: { error: 'timed out after ' + (SOURCE_DEADLINE_MS / 1000) + ' s' } });
    }, SOURCE_DEADLINE_MS);
  });
  return Promise.race([runHandlerUntimed(handler), deadline]).then(function(r) {
    clearTimeout(timer);
    r.ms = Date.now() - started;
    return r;
  });
}

function runHandlerUntimed(handler) {
  return new Promise(function(resolve) {
    const res = {
      statusCode: 200,
      setHeader: function() {},
      status: function(code) { this.statusCode = code; return this; },
      json: function(body) { resolve({ code: this.statusCode, body: body }); return this; }
    };
    Promise.resolve(handler({ method: 'GET', query: {}, headers: {} }, res))
      .catch(function(err) { resolve({ code: 500, body: { error: String(err && err.message || err) } }); });
  });
}

export default async function handler(req, res) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.authorization !== 'Bearer ' + secret) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  const previous = await readSnapshot().catch(function() { return null; });
  const today = todayISO();
  const results = await Promise.all(SOURCES.map(function(s) { return runHandler(s.handler); }));

  const lists = [];
  const status = {};
  SOURCES.forEach(function(s, i) {
    const r = results[i];
    const fresh = r.body && Array.isArray(r.body.events) ? r.body.events : [];
    if (fresh.length) {
      lists.push(fresh);
      status[s.name] = { ok: true, count: fresh.length, ms: r.ms };
    } else {
      // Source failed or came back empty: keep yesterday's events from it
      // (minus ones already past) rather than dropping them from the map.
      const kept = previous && previous.events
        ? previous.events.filter(function(ev) {
            return (ev.id || '').indexOf(s.prefix) === 0 && !(ev.dateISO && ev.dateISO < today);
          })
        : [];
      lists.push(kept);
      status[s.name] = { ok: false, count: kept.length, keptPrevious: kept.length > 0, ms: r.ms,
        error: r.body && r.body.error ? String(r.body.error).slice(0, 200) : 'no events' };
    }
  });

  console.log('refresh sources', JSON.stringify(status));
  const events = mergeEvents(lists);
  if (events.length === 0) {
    // Never replace a good snapshot with an empty one.
    return res.status(502).json({ ok: false, sources: status });
  }

  const snapshot = { updatedAt: new Date().toISOString(), sources: status, events: events };
  await put(SNAPSHOT_PATH, JSON.stringify(snapshot), {
    access: 'public',
    addRandomSuffix: false,
    allowOverwrite: true,
    contentType: 'application/json',
    cacheControlMaxAge: 60 // Blob's default is a month; we overwrite daily
  });

  return res.status(200).json({ ok: true, updatedAt: snapshot.updatedAt, total: events.length, sources: status });
}
