import bcrypt from 'bcryptjs';
import { db, ensureSchema, ensureUserOrganisation } from '../_lib/db.js';
import { setSession, sendError } from '../_lib/session.js';
import { sendPushToRole } from '../_lib/push.js';
import { isRegistrationAllowed } from '../_lib/registration-policy.js';

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  try {
    await ensureSchema();

    // Enforce the public registration switch on the server, not only in the UI.
    // The JSONB values may be returned as strings or booleans by the pg driver.
    const settingsResult = await db().query(
      "SELECT setting_key, setting_value FROM poultry_site_settings WHERE setting_key = ANY($1::text[])",
      [['allowRegistrations', 'maintenanceMode']]
    );
    const settings = Object.fromEntries(
      settingsResult.rows.map(row => [row.setting_key, row.setting_value])
    );
    if (!isRegistrationAllowed(settings)) {
      return sendError(
        res,
        403,
        'New account registration is currently unavailable. Please contact the M Nas AgriSphere administrator.'
      );
    }

    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');
    if (!/^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/.test(email)) {
      return sendError(res, 400, 'Enter a valid email address.');
    }
    if (password.length < 12) {
      return sendError(res, 400, 'Use a strong password with at least 12 characters.');
    }

    const client = await db().connect();
    try {
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock(918273645)');
      const hash = await bcrypt.hash(password, 12);
      const created = await client.query(
        "INSERT INTO poultry_users(email,password_hash,role) VALUES($1,$2,'user') RETURNING id,email,role,created_at",
        [email, hash]
      );
      await client.query(
        'INSERT INTO poultry_user_data(user_id,data) VALUES($1,$2::jsonb)',
        [created.rows[0].id, JSON.stringify({})]
      );
      await ensureUserOrganisation(client, created.rows[0].id);
      await client.query(
        `INSERT INTO poultry_admin_activity_notifications(event_key,type,title,message)
         VALUES($1,'new_user','New customer registration',$2)
         ON CONFLICT(event_key) DO NOTHING`,
        [
          'new-user:' + created.rows[0].id,
          created.rows[0].email + ' created a new M Nas AgriSphere account.'
        ]
      );
      await client.query('COMMIT');
      await setSession(res, created.rows[0]);

      try {
        await sendPushToRole(
          db(),
          'super_admin',
          {
            title: 'New customer registration',
            body: created.rows[0].email + ' created a new M Nas AgriSphere account.',
            url: '/?notifications=1#app',
            tag: 'new-user:' + created.rows[0].id
          },
          'admin:activity:new-user:' + created.rows[0].id
        );
      } catch (pushError) {
        console.warn('Registration push notification could not be sent:', pushError.message);
      }

      return res.status(201).json({ user: created.rows[0] });
    } catch (error) {
      await client.query('ROLLBACK');
      if (error.code === '23505') {
        return sendError(res, 409, 'An account with this email already exists. Please log in.');
      }
      throw error;
    } finally {
      client.release();
    }
  } catch (error) {
    console.error('register error', error);
    return sendError(res, 500, 'Account registration failed. Please try again.');
  }
}
