import { db,ensureSchema } from './_lib/db.js';
import { getSession,sendError } from './_lib/session.js';
export default async function handler(req,res){
  try{await ensureSchema();const user=await getSession(req);if(!user)return sendError(res,401,'Please sign in.');if(user.role!=='admin')return sendError(res,403,'Only the farm administrator can manage accounts.');
    if(req.method==='GET'){const r=await db().query('SELECT id,email,role,created_at FROM poultry_users ORDER BY created_at');return res.status(200).json({users:r.rows});}
    if(req.method==='PATCH'){const id=String(req.body?.userId||''),role=String(req.body?.role||'');if(!['admin','user'].includes(role))return sendError(res,400,'Invalid role.');if(id===user.id&&role!=='admin')return sendError(res,400,'You cannot remove your own administrator access.');const r=await db().query('UPDATE poultry_users SET role=$1 WHERE id=$2 RETURNING id,email,role,created_at',[role,id]);if(!r.rowCount)return sendError(res,404,'Account not found.');return res.status(200).json({user:r.rows[0]});}
    return res.status(405).json({error:'Method not allowed'});
  }catch(e){console.error('users api error',e);return sendError(res,500,'Could not manage accounts.');}
}
