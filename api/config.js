// Public, browser-safe settings for the frontend.
// Only put values here that are meant to be seen in the browser anyway.
// The CARTO basemaps key is one of those: it goes in every map tile URL.
// Never return Stripe, SerpApi, SearchApi or Ticketmaster keys from here.
export default function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET');
  res.setHeader('Cache-Control', 's-maxage=86400, stale-while-revalidate=604800');
  return res.status(200).json({
    cartoKey: process.env.CARTO_API_KEY || ''
  });
}
