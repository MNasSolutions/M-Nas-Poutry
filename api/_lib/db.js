import pg from 'pg';
const { Pool } = pg;
let pool;
export function db(){
  if(!process.env.POSTGRES_URL) throw new Error('POSTGRES_URL is not configured in Vercel.');
  if(!pool) pool=new Pool({connectionString:process.env.POSTGRES_URL,ssl:{rejectUnauthorized:false},max:2,idleTimeoutMillis:10000,connectionTimeoutMillis:10000});
  return pool;
}
export async function ensureSchema(){
  const p=db();
  await p.query(`CREATE TABLE IF NOT EXISTS poultry_users (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('admin','user')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`);
  await p.query(`CREATE TABLE IF NOT EXISTS poultry_user_data (
    user_id UUID PRIMARY KEY REFERENCES poultry_users(id) ON DELETE CASCADE,
    data JSONB NOT NULL DEFAULT '{}'::jsonb,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`);
}
