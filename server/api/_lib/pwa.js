const FALLBACK_LOGO_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" role="img" aria-labelledby="title desc">
<title id="title">M Nas AgriSphere</title><desc id="desc">Circular orange, black and green agricultural technology logo for M Nas AgriSphere.</desc>
<defs><linearGradient id="ring" x1="0" y1="0" x2="1" y2="1"><stop stop-color="#ff7900"/><stop offset=".52" stop-color="#f45100"/><stop offset="1" stop-color="#111"/></linearGradient></defs>
<circle cx="256" cy="256" r="242" fill="#fff" stroke="url(#ring)" stroke-width="18"/>
<circle cx="256" cy="256" r="222" fill="none" stroke="#e8e8e8" stroke-width="2"/>
<path d="M112 184h54l34 74 35-74h55v126h-48v-58l-42 83-42-83v58h-46z" fill="#ff6900"/>
<path d="M285 184h49l62 78v-78h49v126h-47l-64-79v79h-49z" fill="#111"/>
<path d="M94 273c68 48 111 40 169-4 65-49 107-58 161-16" fill="none" stroke="#fff" stroke-width="22"/>
<path d="M94 273c68 48 111 40 169-4 65-49 107-58 161-16" fill="none" stroke="#111" stroke-width="13"/>
<path d="M251 139c-31-8-44-30-40-55 27 4 44 19 48 43 8-28 29-43 57-42-3 29-21 49-53 56" fill="#48a52d"/>
<text x="256" y="348" font-family="Arial,sans-serif" font-size="32" font-weight="800" text-anchor="middle" fill="#111">M NAS</text>
<text x="256" y="388" font-family="Arial,sans-serif" font-size="39" font-weight="900" text-anchor="middle"><tspan fill="#ff6900">AGRI</tspan><tspan fill="#111">SPHERE</tspan></text>
<path d="M120 405h272" stroke="#ff6900" stroke-width="3" stroke-linecap="round"/>
<text x="256" y="429" font-family="Arial,sans-serif" font-size="12" font-weight="700" text-anchor="middle" fill="#111">ONE PLATFORM. EVERY FARM. WORLDWIDE.</text>
<g fill="#225c18"><path d="M112 466q26-27 52 0z"/><path d="M164 466q26-27 52 0z"/><path d="M216 466q26-27 52 0z"/><path d="M268 466q26-27 52 0z"/><path d="M320 466q26-27 52 0z"/></g>
<g fill="#111"><path d="M147 455l-8-18 10 4 7-10 4 17-5 7z"/><path d="M218 455q-7-16 5-22l8 4 9-7 3 9 10 2-5 8-12 3z"/><path d="M300 455q-8-17 5-23l8 4 8-8 5 12 10 5-8 8z"/></g>
</svg>`;
const FALLBACK_LOGO = 'data:image/svg+xml;base64,' + Buffer.from(FALLBACK_LOGO_SVG).toString('base64');

function escapeXmlAttribute(value) {
  return String(value).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function safeLogoSource(value) {
  const source = typeof value === 'string' ? value.trim() : '';
  if (/^data:image\/(?:png|jpeg|webp|svg\+xml)(?:;base64)?,[\s\S]*$/i.test(source)) return source;
  // The site UI stores uploaded logos as data URLs. Embed the built-in logo as
  // data as well so the SVG icon never depends on external resources.
  return FALLBACK_LOGO;
}

export function renderLogoSvg(value) {
  const href = escapeXmlAttribute(safeLogoSource(value));
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">
  <rect width="512" height="512" fill="#ffffff"/>
  <image href="${href}" x="0" y="0" width="512" height="512" preserveAspectRatio="xMidYMid meet"/>
</svg>`;
}

export function buildAppManifest(name, iconUrl) {
  const appName = String(name || 'M Nas AgriSphere').slice(0, 80);
  return {
    id: '/',
    name: appName,
    short_name: appName.slice(0, 30),
    description: 'Worldwide farm and livestock management platform',
    start_url: '/',
    scope: '/',
    display: 'standalone',
    orientation: 'portrait-primary',
    background_color: '#ffffff',
    theme_color: '#e98b2c',
    categories: ['business', 'productivity'],
    icons: [
      { src: iconUrl, sizes: '192x192', type: 'image/svg+xml', purpose: 'any' },
      { src: iconUrl, sizes: '512x512', type: 'image/svg+xml', purpose: 'any' }
    ]
  };
}
