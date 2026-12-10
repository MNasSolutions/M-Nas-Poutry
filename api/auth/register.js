import bcrypt from 'bcryptjs';
import { db,ensureSchema } from '../_lib/db.js';
import { setSession,sendError } from '../_lib/session.js';
export default async function handler(req,res){
  if(req.method!=='POST')return res.status(405).json({error:'Method not allowed'});
  try{
    await ensureSchema();
    const email=String(req.body?.email||'').trim().toLowerCase();
    const password=String(req.body?.password||'');
    if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))return sendError(res,400,'Enter a valid email address.');
    if(password.length<10)return sendError(res,400,'Use a password with at least 10 characters.');
    const client=await db().connect();
    try{
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock(918273645)');
      const count=await client.query('SELECT COUNT(*)::int AS count FROM poultry_users');
      const role=count.rows[0].count===0?'admin':'user';
      const hash=await bcrypt.hash(password,12);
      const created=await client.query('INSERT INTO poultry_users(email,password_hash,role) VALUES($1,$2,$3) RETURNING id,email,role,created_at',[email,hash,role]);
      await client.query('INSERT INTO poultry_user_data(user_id,data) VALUES($1,$2::jsonb)',[created.rows[0].id,JSON.stringify({})]);
      await client.query('COMMIT');
      await setSession(res,created.rows[0]);
      return res.status(201).json({user:created.rows[0]});
    }catch(e){await client.query('ROLLBACK');if(e.code==='23505')return sendError(res,409,'An account with this email already exists. Sign in instead.');throw e;}finally{client.release();}
  }catch(e){console.error('register error',e);return sendError(res,500,'Account registration failed. Check the Neon database connection.');}
}
