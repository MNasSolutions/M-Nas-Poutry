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

// Preserve the exact incoming bytes for Paystack webhook signature verification.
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
    // Avoid regex-based slash trimming: split/filter also handles encoded or
    // repeated separators consistently across Vercel runtime variants.
    const pathname = String(req.url || '/').split('?')[0];
    segments = pathname.split('/').filter(Boolean);
    if (segments[0] === 'api') segments = segments.slice(1);
  }

  return segments
    .map(part => decodeURIComponent(String(part)))
    .filter(Boolean)
    .join('/');
}

async function readApiRequestBody(req) {
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) return;
  const chunks = [];
  await new Promise((resolve, reject) => {
    req.on('data', chunk => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
    req.on('end', resolve);
    req.on('error', reject);
  });
  const raw = Buffer.concat(chunks);
  req.rawBody = raw;
  const contentType = String(req.headers?.['cont  try {
    await readApiRequestBody(req);
  } catch (error) {
    console.error('Could not read API request body:', error);
    return res.status(400).json({ error: 'Invalid or unreadable request body.' });
  }nsole.warn('Unmatched API route:', {
      key,
      url: req.url,
      queryPath: req.query?.path
    });
    return res.status(404).json({ error: 'API route not found.', route: key || null });
  }

  if (key === 'enterprise/paystack' && req.method === 'POST' && req.query?.action === 'webhook' && !req.rawBody) {
    try {
      const chunks = [];
      await new Promise((resolve, reject) => {
        req.on('data', chunk => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
        req.on('end', resolve);
        req.on('error', reject);
      });
      req.rawBody = Buffer.concat(chunks);
    } catch (error) {
      console.error('Could not read raw Paystack webhook body:', error);
      return res.status(400).json({ error: 'Could not read Paystack webhook payload.' });
    }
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
