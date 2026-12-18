// Helper, not an endpoint: where the daily event snapshot lives in Vercel Blob,
// how to read it, and how to merge the sources into one list.

import { head } from '@vercel/blob';

export const SNAPSHOT_PATH = 'events/latest.json';

// Public Blob files live at https://<storeId>.public.blob.vercel-storage.com/<path>,
// and the store id is the 4th "_" part of BLOB_READ_WRITE_TOKEN (same as the SDK does).
// Building the URL ourselves avoids a paid Blob API call on every read.
function snapshotUrl() {
  const token = process.env.BLOB_READ_WRITE_TOKEN || '';
  const storeId = token.split('_')[3];
  return storeId ? 'https://' + storeId.toLowerCase() + '.public.blob.vercel-storage.com/' + SNAPSHOT_PATH : null;
}

// Returns the snapshot object, or null if none has been written yet.
export async function readSnapshot() {
  let url = snapshotUrl();
  if (url) {
    const r = await fetch(url + '?t=' + Date.now(), { cache: 'no-store' });
    if (r.ok) return r.json();
  }
  // Fallback: ask the Blob API where the file is.
  try {
    const meta = await head(SNAPSHOT_PATH);
    const r = await fetch(meta.url + '?t=' + Date.now(), { cache: 'no-store' });
    return r.ok ? r.json() : null;
  } catch (e) {
    return null; // not written yet
  }
}

// Today in Massachusetts as YYYY-MM-DD.
export function todayISO() {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
}

// Same name on the same day = the same event listed by two sources.
// Lists are given best-first (Ticketmaster first), so its copy wins.
export function mergeEvents(lists) {
  const seen = {};
  const out = [];
  lists.forEach(function(list) {
    (list || []).forEach(function(ev) {
      const key = (ev.name || '').toLowerCase().trim() + '|' + (ev.date || '');
      if (seen[key]) return;
      seen[key] = true;
      out.push(ev);
    });
  });
  return out;
}
