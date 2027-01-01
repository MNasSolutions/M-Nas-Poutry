import test from 'node:test';
import assert from 'node:assert/strict';
import { buildAppManifest, renderLogoSvg, safeLogoSource } from '../server/api/_lib/pwa.js';

test('manifest advertises Chromium 192px and 512px icon variants', () => {
  const manifest = buildAppManifest('M Nas AgriSphere', '/api/app-icon?v=123');
  assert.deepEqual(manifest.icons.map(icon => icon.sizes), ['192x192', '512x512']);
  assert.ok(manifest.icons.every(icon => icon.type === 'image/svg+xml'));
  assert.ok(manifest.icons.every(icon => icon.src === '/api/app-icon?v=123'));
});

test('logo source accepts local, HTTPS and supported image data URLs', () => {
  assert.equal(safeLogoSource('/logo.svg'), '/logo.svg');
  assert.equal(safeLogoSource('https://cdn.example.com/logo.png'), 'https://cdn.example.com/logo.png');
  assert.equal(safeLogoSource('data:image/png;base64,abc'), 'data:image/png;base64,abc');
});

test('logo source rejects unsafe or unsupported schemes', () => {
  assert.equal(safeLogoSource('javascript:alert(1)'), '/mnas-agrisphere-logo.svg');
  assert.equal(safeLogoSource('//external.example/logo.png'), '/mnas-agrisphere-logo.svg');
});

test('dynamic SVG safely escapes an external logo URL', () => {
  const svg = renderLogoSvg('https://cdn.example.com/logo.svg?a=1&b=2');
  assert.match(svg, /viewBox="0 0 512 512"/);
  assert.match(svg, /a=1&amp;b=2/);
  assert.match(svg, /<image /);
});
