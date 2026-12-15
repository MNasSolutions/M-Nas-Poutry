import plans from '../../server/api/enterprise/plans.js';

// Dedicated Vercel route for subscription plans.
// Keep this explicit endpoint alongside the catch-all router so that
// /api/enterprise/plans is always resolved by Vercel's file-system routing.
export default async function handler(req, res) {
  return plans(req, res);
}
