// Crowd estimates from venue size.
//
// Files in /api that start with "_" are helpers, not endpoints, so Vercel
// does not expose this file as a URL.
//
// This is data about buildings, not events: how many people each venue holds.
// Estimate = venue capacity x typical fill rate for the kind of event.
// The fill rates are rough on purpose; the point is to rank a 19K arena above
// a 500-seat club, not to predict exact attendance.
//
// Capacities are approximate public seating figures (venue sites, Wikipedia,
// event-booking listings), checked December 2026. Where a venue changes size
// by event type, sports/concert give the two configurations.
//
// To add a venue: put a lowercase piece of its name in `match` (anything that
// appears in the Ticketmaster or Google venue name) and its capacity.

const VENUES = [
  // Stadiums and arenas
  { match: ['gillette stadium'], name: 'Gillette Stadium', capacity: 65878 },
  { match: ['alumni stadium'], name: 'Alumni Stadium (BC)', capacity: 44500 },
  { match: ['fenway park'], name: 'Fenway Park', capacity: 37755 },
  { match: ['harvard stadium'], name: 'Harvard Stadium', capacity: 30323 },
  { match: ['td garden'], name: 'TD Garden', capacity: 19580, sports: 17850 },
  { match: ['xfinity center'], name: 'Xfinity Center', capacity: 19900 },
  { match: ['dcu center'], name: 'DCU Center', capacity: 14800, sports: 12135 },
  { match: ['mullins center'], name: 'Mullins Center', capacity: 9493, sports: 8389 },
  { match: ['polar park'], name: 'Polar Park', capacity: 9508 },
  { match: ['conte forum'], name: 'Conte Forum', capacity: 8606 },
  { match: ['massmutual center'], name: 'MassMutual Center', capacity: 8300, sports: 6800 },
  { match: ['tsongas center'], name: 'Tsongas Center', capacity: 7800, sports: 6500 },
  { match: ['agganis arena'], name: 'Agganis Arena', capacity: 7200, sports: 6300 },
  { match: ['bright-landry'], name: 'Bright-Landry Hockey Center', capacity: 3095 },
  { match: ['lawler arena'], name: 'Lawler Arena', capacity: 2549 },
  { match: ['roof at the case center', 'case gym'], name: 'Case Gym', capacity: 1800 },

  // Large music halls and amphitheaters
  { match: ['koussevitzky', 'tanglewood'], name: 'Tanglewood Music Shed', capacity: 5100 },
  { match: ['mgm music hall'], name: 'MGM Music Hall at Fenway', capacity: 5000 },
  { match: ['leader bank pavilion'], name: 'Leader Bank Pavilion', capacity: 5000 },
  { match: ['roadrunner'], name: 'Roadrunner', capacity: 3500 },
  { match: ['wang theatre'], name: 'Wang Theatre', capacity: 3500 },
  { match: ['lowell memorial auditorium'], name: 'Lowell Memorial Auditorium', capacity: 2800 },
  { match: ['orpheum'], name: 'Orpheum Theatre', capacity: 2700 },
  { match: ['symphony hall'], name: 'Symphony Hall', capacity: 2625 },
  { match: ['citizens bank opera house', 'citizens opera house'], name: 'Citizens Bank Opera House', capacity: 2500 },
  { match: ['house of blues'], name: 'House of Blues Boston', capacity: 2425 },
  { match: ['hanover theatre'], name: 'Hanover Theatre', capacity: 2300 },
  { match: ['melody tent'], name: 'Cape Cod Melody Tent', capacity: 2300 },
  { match: ['palladium'], name: 'The Palladium', capacity: 2160 },
  { match: ['lynn auditorium', 'lynn memorial auditorium'], name: 'Lynn Auditorium', capacity: 2100 },

  // Theaters and mid-size clubs
  { match: ['emerson colonial'], name: 'Emerson Colonial Theatre', capacity: 1700 },
  { match: ['shubert theatre'], name: 'Shubert Theatre', capacity: 1600 },
  { match: ['mechanics hall'], name: 'Mechanics Hall', capacity: 1600 },
  { match: ['big night live'], name: 'Big Night Live', capacity: 1400 },
  { match: ['berklee performing arts center', 'berklee performance center'], name: 'Berklee Performance Center', capacity: 1200 },
  { match: ['cutler majestic'], name: 'Cutler Majestic Theatre', capacity: 1200 },
  { match: ['the wilbur'], name: 'The Wilbur', capacity: 1200 },
  { match: ['royale'], name: 'Royale', capacity: 1200 },
  { match: ['paradise rock club'], name: 'Paradise Rock Club', capacity: 933 },
  { match: ['somerville theatre'], name: 'Somerville Theatre', capacity: 900 },
  { match: ['blue ocean music hall'], name: 'Blue Ocean Music Hall', capacity: 800 },
  { match: ['the cabot'], name: 'The Cabot', capacity: 850 },
  { match: ['the grand (boston)', 'the grand boston'], name: 'The Grand', capacity: 800 },
  { match: ['middle east - downstairs'], name: 'Middle East Downstairs', capacity: 575 },
  { match: ['sinclair'], name: 'The Sinclair', capacity: 525 },
  { match: ['brighton music hall'], name: 'Brighton Music Hall', capacity: 476 },
  { match: ['middle east - upstairs'], name: 'Middle East Upstairs', capacity: 194 }
];

// Typical share of seats filled, by GospelMap category.
const FILL_RATE = {
  sports: 0.8,
  concert: 0.85,
  community: 0.75,
  festival: 0.7,
  market: 0.6
};

// When the venue is not in the table: a deliberately modest guess, because
// most unknown Ticketmaster venues are small clubs, bars and theaters.
const UNKNOWN_VENUE_GUESS = {
  sports: 1500,
  concert: 400,
  community: 400,
  festival: 1500,
  market: 800
};

export function findVenue(venueName) {
  const n = (venueName || '').toLowerCase();
  if (!n) return null;
  for (const v of VENUES) {
    if (v.match.some(m => n.includes(m))) return v;
  }
  return null;
}

// Returns { crowd, capacity, crowdBasis } where crowdBasis is a short,
// human-readable line saying where the number came from.
export function estimateFromVenue(venueName, category) {
  const v = findVenue(venueName);
  const cat = FILL_RATE[category] ? category : 'community';
  if (v) {
    const capacity = (cat === 'sports' && v.sports) ? v.sports : v.capacity;
    return {
      crowd: roundCrowd(capacity * FILL_RATE[cat]),
      capacity: capacity,
      crowdBasis: v.name + ' holds about ' + capacity.toLocaleString('en-US')
    };
  }
  return null;
}

export function unknownVenueGuess(category) {
  return {
    crowd: UNKNOWN_VENUE_GUESS[category] || 400,
    capacity: null,
    crowdBasis: 'Rough guess: venue size unknown'
  };
}

// Round to 2 significant figures so numbers don't look more precise than they are.
export function roundCrowd(n) {
  if (!n || n < 0) return 0;
  if (n < 100) return Math.round(n);
  const p = Math.pow(10, Math.floor(Math.log10(n)) - 1);
  return Math.round(n / p) * p;
}
