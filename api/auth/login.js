import bcrypt from 'bcryptjs';
import { db,ensureSchema } from '../_lib/db.js';
import { setSession,sendError } from '../_lib/session.js';
export default async function handler(req,res){
  if(req.method!=='POST')return res.status(405).json({error:'Method not allowed'});
  try{
    await ensureSchema();
    const email=String(req.body?.email||'').trim().toLowerCase();
    const password=String(req.body?.password||'');
    const found=await db().query('SELECT id,email,password_hash,role,created_at FROM poultry_users WHERE email=$1',[email]);
    if(!found.rowCount||!(await bcrypt.compare(password,found.rows[0].password_hash)))return sendError(res,401,'Email or password is incorrect.');
    const user=found.rows[0];delete user.password_hash;
    await setSession(res,user);
    return res.status(200).json({user});
  }catch(e){console.error('login error',e);return sendError(res,500,'Sign in failed. Please try again.');}
}
