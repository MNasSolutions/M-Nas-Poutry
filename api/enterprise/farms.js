import {db,ensureSchema} from '../_lib/db.js';
import {getSession,sendError} from '../_lib/session.js';
export default async function handler(req,res){
  try{
    await ensureSchema();const user=await getSession(req);if(!user)return sendError(res,401,'Please sign in.');
    const orgId=String(req.method==='GET'?req.query?.organisationId:req.body?.organisationId||'');
    if(!orgId)return sendError(res,400,'Organisation ID is required.');
    const member=await db().query(`SELECT m.role FROM poultry_organisation_members m JOIN poultry_organisations o ON o.id=m.organisation_id WHERE m.organisation_id=$1 AND m.user_id=$2 AND o.status='active'`,[orgId,user.id]);
    if(!member.rowCount)return sendError(res,403,'You are not authorised to access this organisation.');
    if(req.method==='GET'){
      const r=await db().query('SELECT id,name,location,phone,is_default,created_at FROM poultry_farms WHERE organisation_id=$1 ORDER BY is_default DESC,created_at ASC',[orgId]);
      return res.status(200).json({farms:r.rows});
    }
    if(req.method==='POST'){
      if(!['owner','admin','farm_manager'].includes(member.rows[0].role))return sendError(res,403,'You do not have permission to create farms.');
      const name=String(req.body?.name||'').trim().slice(0,120),location=String(req.body?.location||'').trim().slice(0,180),phone=String(req.body?.phone||'').trim().slice(0,40);
      if(!name)return sendError(res,400,'Farm name is required.');
      const r=await db().query('INSERT INTO poultry_farms(organisation_id,name,location,phone,created_by) VALUES($1,$2,$3,$4,$5) RETURNING id,name,location,phone,is_default,created_at',[orgId,name,location,phone,user.id]);
      await db().query('INSERT INTO poultry_audit_logs(organisation_id,actor_user_id,action,entity_type,entity_id) VALUES($1,$2,$3,$4,$5)',[orgId,user.id,'farm_created','farm',r.rows[0].id]);
      return res.status(201).json({farm:r.rows[0]});
    }
    return res.status(405).json({error:'Method not allowed'});
  }catch(e){console.error('organisation farms api error',e);return sendError(res,500,'Could not access organisation farms.');}
}
