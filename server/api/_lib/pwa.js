const FALLBACK_LOGO = '/mnas-agrisphere-logo.svg';

function escapeXmlAttribute(value) {
  return String(value).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function safeLogoSource(value) {
  const source = typeof value === 'string' ? value.trim() : '';
  if (/^data:image\/(?:png|jpeg|webp|svg\+xml)(?:;base64)?,[\s\S]*$/i.test(source)) return source;
  if (source.startsWith('/') && !source.startsWith('//')) return source;
  if (/^https?:\/\//i.test(source)) return source;
  return FALLBACK_LOGO;
}

export function renderLogoSvg(value) {
  const href = escapeXmlAttribute(safeLogoSource(value));
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="512" height="512" viewBox="0 0 512 512">
  <rect width="512" height="512" fill="#ffffff"/>
  <image href="${href}" xlink:href="${href}" x="0" y="0" width="512" height="512" preserveAspectRatio="xMidYMid meet"/>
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
