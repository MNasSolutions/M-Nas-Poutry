import { SignJWT, jwtVerify } from 'jose';
import { db } from './db.js';

const cookieName = 'mn_poultry_session';
const sessionIssuer = 'mnas-agrisphere';
const sessionAudience = 'mnas-agrisphere-web';

function secret() {
  const value = process.env.AUTH_SECRET || process.env.POSTGRES_URL;
  if (!value || value.length < 32) throw new Error('A strong AUTH_SECRET (at least 32 characters) or POSTGRES_URL is required.');
  return new TextEncoder().encode(value);
}

export async function setSession(res, user) {
  const token = await new SignJWT({ email: user.email, role: user.role })
    .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .setIssuer(sessionIssuer)
    .setAudience(sessionAudience)
    .setSubject(user.id)
    .setIssuedAt()
    .setExpirationTime('12h')
    .sign(secret());

  res.setHeader('Set-Cookie', `${cookieName}=${token}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=43200`);
}

export function clearSession(res) {
  res.setHeader('Set-Cookie', `${cookieName}=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0`);
}

export async function getSession(req) {
  const raw = req.headers.cookie || '';
  const token = raw.split(';').map(x => x.trim())
    .find(x => x.startsWith(cookieName + '='))?.slice(cookieName.length + 1);
  if (!token) return null;

  try {
    const { payload } = await jwtVerify(token, secret(), {
      issuer: sessionIssuer,
      audience: sessionAudience,
      algorithms: ['HS256']
    });
    if (typeof payload.sub !== 'string') return null;

    // Never trust a role embedded in a browser-held token. Read current account
    // status and permissions from the database on every authenticated request.
    const current = await db().query(
      'SELECT email, role, is_active FROM poultry_users WHERE id=$1',
      [payload.sub]
    );
    if (!current.rowCount || current.rows[0].is_active !== true) return null;

    return {
      id: payload.sub,
      email: current.rows[0].email,
      role: current.rows[0].role
    };
  } catch {
    return null;
  }
}

export function sendError(res, status, message) {
  return res.status(status).json({ error: message });
}
