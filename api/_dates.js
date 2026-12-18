// Date helpers shared by the event functions. Helper file, not an endpoint.

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

// "2026-12-18" -> "Dec 18, 2026" (the format the app shows everywhere).
export function formatISODate(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso || '');
  if (!m) return 'TBD';
  return MONTHS[parseInt(m[2], 10) - 1].replace(/^./, c => c.toUpperCase()) +
    ' ' + parseInt(m[3], 10) + ', ' + m[1];
}

// Google Events gives "Dec 18" with no year. Pick the year that puts the date
// closest to today: an event listed in January for "Dec 30" is last year's,
// one listed in December for "Jan 4" is next year's.
// Returns "2026-12-18", or null if the text can't be read.
export function isoFromMonthDay(text, today) {
  const m = /([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2})/.exec(text || '');
  if (!m) return null;
  const month = MONTHS.indexOf(m[1].toLowerCase());
  if (month < 0) return null;
  const day = parseInt(m[2], 10);
  const now = today || new Date();
  let best = null;
  for (const y of [now.getFullYear() - 1, now.getFullYear(), now.getFullYear() + 1]) {
    const d = new Date(Date.UTC(y, month, day));
    const diff = Math.abs(d - now);
    if (!best || diff < best.diff) best = { diff, y };
  }
  return best.y + '-' + String(month + 1).padStart(2, '0') + '-' + String(day).padStart(2, '0');
}

// Google's "when" looks like "Thu, Dec 18, 7 – 10 PM" or, without the
// weekday, "Dec 24, 12:45 PM". Drop the weekday and date, which the card
// already shows, and keep "7 – 10 PM" / "12:45 PM".
export function timeFromWhen(when) {
  if (!when) return 'TBD';
  const rest = when.replace(/^(?:[A-Za-z]{3},\s+)?[A-Za-z]{3}\s+\d{1,2},?\s*/, '').trim();
  return rest || 'TBD';
}
