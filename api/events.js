// What visitors' browsers load: the latest snapshot written by api/refresh.js.
// It only reads a file from Vercel Blob, so it costs no search quota, and
// Vercel's CDN caches the answer for an hour, so most visits don't even run it.

import { readSnapshot, todayISO } from './_snapshot.js';

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET');

  try {
    const snap = await readSnapshot();
    if (snap && Array.isArray(snap.events) && snap.events.length) {
      const today = todayISO();
      // The snapshot is up to a day old; hide anything that has already happened.
      const events = snap.events.filter(function(ev) { return !(ev.dateISO && ev.dateISO < today); });
      res.setHeader('Cache-Control', 's-maxage=3600, stale-while-revalidate=86400, stale-if-error=604800');
      return res.status(200).json({ updatedAt: snap.updatedAt, events: events });
    }
  } catch (e) {
    console.error('events: snapshot read failed', e);
  }

  // No snapshot yet (before the first daily run). The page falls back to Ticketmaster.
  res.setHeader('Cache-Control', 's-maxage=60');
  return res.status(503).json({ error: 'Snapshot not ready', events: [] });
}
