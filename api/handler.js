import authLogin from '../server/api/auth/login.js';
import authLogout from '../server/api/auth/logout.js';
import authMe from '../server/api/auth/me.js';
import authRegister from '../server/api/auth/register.js';
import authSetupStatus from '../server/api/auth/setup-status.js';
import legacyData from '../server/api/data.js';
import enterpriseBootstrap from '../server/api/enterprise/bootstrap.js';
import capacityRequests from '../server/api/enterprise/capacity-requests.js';
import enterpriseData from '../server/api/enterprise/data.js';
import farms from '../server/api/enterprise/farms.js';
import inventory from '../server/api/enterprise/inventory.js';
import members from '../server/api/enterprise/members.js';
import migrationStatus from '../server/api/enterprise/migration-status.js';
import organisation from '../server/api/enterprise/organisation.js';
import siteSettings from '../server/api/site-settings.js';
import users from '../server/api/users.js';
import plans from '../server/api/enterprise/plans.js';
import payments from '../server/api/enterprise/payments.js';
import paystack from '../server/api/enterprise/paystack.js';
import aiChat from '../server/api/ai/chat.js';
import appIcon from '../server/api/app-icon.js';
import appManifest from '../server/api/app-manifest.js';
import push from '../server/api/push.js';
import notificationDispatch from '../server/api/notifications/dispatch.js';

// Disable automatic parsing so the Paystack signature can be checked against exact request bytes.
export const config = { api: { bodyParser: false } };

const routes = {
  'auth/login': authLogin,
  'auth/logout': authLogout,
  'auth/me': authMe,
  'auth/register': authRegister,
  'auth/setup-status': authSetupStatus,
  data: legacyData,
  'enterprise/bootstrap': enterpriseBootstrap,
  'enterprise/capacity-requests': capacityRequests,
  'enterprise/data': enterpriseData,
  'enterprise/farms': farms,
  'enterprise/inventory': inventory,
  'enterprise/members': members,
  'enterprise/migration-status': migrationStatus,
  'enterprise/organisation': organisation,
  'enterprise/plans': plans,
  'enterprise/payments': payments,
  'enterprise/paystack': paystack,
  'ai/chat': aiChat,
  'site-settings': siteSettings,
  'app-icon': appIcon,
  'app-manifest': appManifest,
  push,
  'notifications/dispatch': notificationDispatch,
  users
};

function resolveRoute(req) {
  const supplied = req.query?.path;
  let segments = Array.isArray(supplied)
    ? supplied
    : supplied
      ? String(supplied).split('/')
      : [];
  if (!segments.length) {
    const pathname = String(req.url || '/').split('?')[0];
    segments = pathname.split('/').filter(Boolean);
    if (segments[0] === 'api') segments = segments.slice(1);
  }
  return segments.map(part => decodeURIComponent(String(part))).filter(Boolean).join('/');
}

async function readApiRequestBody(req) {
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) return;
  const maxBytes = 5 * 1024 * 1024;
  const chunks = [];
  let totalBytes = 0;
  let oversized = false;
  await new Promise((resolve, reject) => {
    req.on('data', chunk => {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      totalBytes += buffer.length;
      if (totalBytes > maxBytes) {
        oversized = true;
        chunks.length = 0;
        return;
      }
      if (!oversized) chunks.push(buffer);
    });
    req.on('end', () => {
      if (oversized) {
        const error = new Error('Request body exceeds the 5 MB limit.');
        error.statusCode = 413;
        reject(error);
      } else resolve();
    });
    req.on('error', reject);
  });
  const raw = Buffer.concat(chunks);
  req.rawBody = raw;
  const contentType = String(req.headers?.['content-type'] || '').toLowerCase();
  if (!raw.length) {
    req.body = {};
  } else if (contentType.includes('application/json')) {
    req.body = JSON.parse(raw.toString('utf8'));
  } else if (contentType.includes('application/x-www-form-urlencoded')) {
    req.body = Object.fromEntries(new URLSearchParams(raw.toString('utf8')));
  } else {
    const error = new Error('Unsupported request content type.');
    error.statusCode = 415;
    throw error;
  }
}

export default async function handler(req, res) {
  let key;
  try {
    key = resolveRoute(req);
  } catch {
    return res.status(400).json({ error: 'Invalid API route path.' });
  }
  const target = routes[key];
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  const isMutation = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method);
  const isPaystackWebhook = key === 'enterprise/paystack' && req.query?.action === 'webhook';
  if (isMutation && !isPaystackWebhook) {
    const origin = String(req.headers?.origin || '');
    const host = String(req.headers?.host || '').toLowerCase();
    if (origin) {
      try {
        const parsedOrigin = new URL(origin);
        const secureOrigin = parsedOrigin.protocol === 'https:' ||
          (parsedOrigin.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(parsedOrigin.hostname));
        if (!secureOrigin || parsedOrigin.host.toLowerCase() !== host) {
          return res.status(403).json({ error: 'Cross-origin request blocked.' });
        }
      } catch {
        return res.status(403).json({ error: 'Invalid request origin.' });
      }
    } else if (String(req.headers?.['sec-fetch-site'] || '').toLowerCase() === 'cross-site') {
      return res.status(403).json({ error: 'Cross-site request blocked.' });
    }
  }
  if (!target) {
    console.warn('Unmatched API route:', { key, url: req.url, queryPath: req.query?.path });
    return res.status(404).json({ error: 'API route not found.', route: key || null });
  }
  try {
    await readApiRequestBody(req);
  } catch (error) {
    console.error('Could not read API request body:', error);
    return res.status(error.statusCode || 400).json({ error: error.statusCode === 413 ? error.message : 'Invalid or unreadable request body.' });
  }
  try {
    return await target(req, res);
  } catch (error) {
    console.error('API handler failed:', key, error);
    if (!res.headersSent) {
      return res.status(500).json({ error: 'The API request failed. Check the server logs for details.', route: key });
    }
  }
}
