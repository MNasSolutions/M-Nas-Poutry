import test from 'node:test';
import assert from 'node:assert/strict';
import { buildAppManifest, renderLogoSvg, safeLogoSource } from '../server/api/_lib/pwa.js';

test('manifest advertises Chromium 192px and 512px icon variants', () => {
  const manifest = buildAppManifest('M Nas AgriSphere', '/api/app-icon?v=123');
  assert.deepEqual(manifest.icons.map(icon => icon.sizes), ['192x192', '512x512']);
  assert.ok(manifest.icons.every(icon => icon.type === 'image/svg+xml'));
  assert.ok(manifest.icons.every(icon => icon.src === '/api/app-icon?v=123'));
});

test('logo source accepts uploaded image data URLs', () => {
  assert.equal(safeLogoSource('data:image/png;base64,abc'), 'data:image/png;base64,abc');
  assert.equal(safeLogoSource('data:image/svg+xml;base64,abc'), 'data:image/svg+xml;base64,abc');
});

test('logo source falls back to the embedded built-in logo for external or unsupported URLs', () => {
  const fallback = safeLogoSource('/mnas-agrisphere-logo.svg');
  assert.match(fallback, /^data:image\/svg\+xml;base64,/);
  assert.equal(safeLogoSource('https://cdn.example.com/logo.png'), fallback);
  assert.equal(safeLogoSource('javascript:alert(1)'), fallback);
  assert.equal(safeLogoSource('//external.example/logo.png'), fallback);
});

test('dynamic SVG safely embeds data URLs and escapes XML attributes', () => {
  const svg = renderLogoSvg('data:image/svg+xml,abc&foo=bar');
  assert.match(svg, /viewBox="0 0 512 512"/);
  assert.match(svg, /abc&amp;foo=bar/);
  assert.match(svg, /<image /);
});
