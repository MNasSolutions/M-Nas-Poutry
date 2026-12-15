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

const routes = {
  'auth/login': authLogin,
  'auth/logout': authLogout,
  'auth/me': authMe,
  'auth/register': authRegister,
  'auth/setup-status': authSetupStatus,
  'data': legacyData,
  'enterprise/bootstrap': enterpriseBootstrap,
  'enterprise/capacity-requests': capacityRequests,
  'enterprise/data': enterpriseData,
  'enterprise/farms': farms,
  'enterprise/inventory': inventory,
  'enterprise/members': members,
  'enterprise/migration-status': migrationStatus,
  'enterprise/organisation': organisation,
  'site-settings': siteSettings,
  'users': users
};

export default async function handler(req, res) {
  const route = req.query?.path;
  const key = (Array.isArray(route) ? route : String(route || '').split('/'))
    .filter(Boolean)
    .join('/');
  const target = routes[key];
  if (!target) return res.status(404).json({ error: 'API route not found.' });
  return target(req, res);
}
