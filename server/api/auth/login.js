import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { db, ensureSchema } from '../_lib/db.js';
import { setSession, sendError } from '../_lib/session.js';

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  try {
    await ensureSchema();
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !password || password.length > 128) {
      return sendError(res, 400, 'Enter a valid email address and password.');
    }

    // Hash the client network identifier so raw IP addresses are not retained.
    const forwarded = String(req.headers?.['x-vercel-forwarded-for'] || req.headers?.['x-forwarded-for'] || '');
    const ip = forwarded.split(',')[0].trim() || String(req.socket?.remoteAddress || 'unknown');
    const bucket = crypto.createHash('sha256').update(email + '|' + ip).digest('hex');
    const rate = await db().query(
      `INSERT INTO poultry_auth_rate_limits(bucket_key,attempts,window_started_at,blocked_until)
       VALUES($1,1,NOW(),NULL)
       ON CONFLICT(bucket_key) DO UPDATE SET
         attempts=CASE WHEN poultry_auth_rate_limits.window_started_at < NOW()-INTERVAL '15 minutes' THEN 1 ELSE poultry_auth_rate_limits.attempts+1 END,
         window_started_at=CASE WHEN poultry_auth_rate_limits.window_started_at < NOW()-INTERVAL '15 minutes' THEN NOW() ELSE poultry_auth_rate_limits.window_started_at END,
         blocked_until=CASE
           WHEN poultry_auth_rate_limits.window_started_at < NOW()-INTERVAL '15 minutes' THEN NULL
           WHEN poultry_auth_rate_limits.attempts+1 >= 8 THEN NOW()+INTERVAL '15 minutes'
           ELSE poultry_auth_rate_limits.blocked_until
         END
       RETURNING attempts,blocked_until`,
      [bucket]
    );
    if (rate.rows[0].blocked_until && new Date(rate.rows[0].blocked_until).getTime() > Date.now()) {
      res.setHeader('Retry-After', '900');
      return sendError(res, 429, 'Too many sign-in attempts. Wait 15 minutes before trying again.');
    }

    const found = await db().query(
      'SELECT id,email,password_hash,role,is_active,created_at FROM poultry_users WHERE email=$1',
      [email]
    );
    if (!found.rowCount || !(await bcrypt.compare(password, found.rows[0].password_hash))) {
      return sendError(res, 401, 'Email or password is incorrect.');
    }

    const user = found.rows[0];
    if (!user.is_active) return sendError(res, 403, 'This account has been deactivated. Contact the M Nas AgriSphere administrator.');
    await db().query('DELETE FROM poultry_auth_rate_limits WHERE bucket_key=$1', [bucket]);
    delete user.password_hash;
    await setSession(res, user);
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    return res.status(200).json({ user });
  } catch (error) {
    console.error('login error', error);
    return sendError(res, 500, 'Sign in failed. Please try again.');
  }
}
