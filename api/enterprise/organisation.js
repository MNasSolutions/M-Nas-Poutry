import {db,ensureSchema} from '../_lib/db.js';
import {getSession,sendError} from '../_lib/session.js';
export default async function handler(req,res){
  if(req.method!=='GET')return res.status(405).json({error:'Method not allowed'});
  try{
    await ensureSchema();const user=await getSession(req);if(!user)return sendError(res,401,'Please sign in.');
    const r=await db().query(`SELECT o.id,o.name,o.slug,o.status,m.role,m.permissions,m.is_default
      FROM poultry_organisation_members m JOIN poultry_organisations o ON o.id=m.organisation_id
      WHERE m.user_id=$1 ORDER BY m.is_default DESC,o.created_at ASC`,[user.id]);
    return res.status(200).json({organisations:r.rows,activeOrganisation:r.rows.find(x=>x.is_default)||r.rows[0]||null});
  }catch(e){console.error('organisation api error',e);return sendError(res,500,'Could not load your organisation.');}
}
