import { db, ensureSchema } from './_lib/db.js';
import { renderLogoSvg } from './_lib/pwa.js';

function readValue(value) {
  if (typeof value !== 'string') return value ?? '';
  try { return JSON.parse(value); } catch { return value; }
}

export default async function handler(req, res) {
  try {
    if (req.method !== 'GET' && req.method !== 'HEAD') return res.status(405).end();
    await ensureSchema();
    const result = await db().query(
      "SELECT setting_value FROM poultry_site_settings WHERE setting_key='logoUrl' LIMIT 1"
    );
    const svg = renderLogoSvg(readValue(result.rows[0]?.setting_value));
    res.setHeader('Content-Type', 'image/svg+xml; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Length', Buffer.byteLength(svg));
    if (req.method === 'HEAD') return res.status(200).end();
    return res.status(200).send(svg);
  } catch (error) {
    console.error('app icon error', error);
    res.setHeader('Cache-Control', 'no-store');
    return res.redirect(302, '/mnas-agrisphere-logo.svg');
  }
}
