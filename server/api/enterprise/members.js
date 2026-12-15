import {db,ensureSchema} from '../_lib/db.js';
import {getSession,sendError} from '../_lib/session.js';
export default async function handler(req,res){
  try{
    await ensureSchema();const actor=await getSession(req);if(!actor)return sendError(res,401,'Please sign in.');
    const orgId=String(req.method==='GET'?req.query?.organisationId:req.body?.organisationId||'');
    if(!orgId)return sendError(res,400,'Organisation ID is required.');
    const client=db();
    const own=await client.query(`SELECT m.role FROM poultry_organisation_members m JOIN poultry_organisations o ON o.id=m.organisation_id WHERE m.organisation_id=$1 AND m.user_id=$2 AND o.status='active'`,[orgId,actor.id]);
    if(!own.rowCount)return sendError(res,403,'You are not a member of this organisation.');
    const actorRole=own.rows[0].role;
    if(req.method==='GET'){
      const r=await client.query(`SELECT u.id,u.email,m.role,m.created_at FROM poultry_organisation_members m JOIN poultry_users u ON u.id=m.user_id WHERE m.organisation_id=$1 ORDER BY m.created_at ASC`,[orgId]);
      return res.status(200).json({members:r.rows});
    }
    if(!['owner','admin'].includes(actorRole))return sendError(res,403,'Only organisation owners and administrators can manage members.');
    if(req.method==='POST'){
      const email=String(req.body?.email||'').trim().toLowerCase(),role=String(req.body?.role||'worker');
      if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))return sendError(res,400,'Enter a valid registered user email.');
      if(!['admin','farm_manager','worker'].includes(role))return sendError(res,400,'Choose admin, farm manager or worker.');
      if(actorRole!=='owner'&&role==='admin')return sendError(res,403,'Only the organisation owner can appoint an administrator.');
      const found=await client.query('SELECT id FROM poultry_users WHERE email=$1',[email]);
      if(!found.rowCount)return sendError(res,404,'No account exists with that email. Ask the person to register first.');
      const result=await client.query(`INSERT INTO poultry_organisation_members(organisation_id,user_id,role,is_default)
        VALUES($1,$2,$3,FALSE) ON CONFLICT(organisation_id,user_id) DO NOTHING RETURNING id`,[orgId,found.rows[0].id,role]);
      if(!result.rowCount)return sendError(res,409,'This user is already a member of the organisation.');
      await client.query('INSERT INTO poultry_audit_logs(organisation_id,actor_user_id,action,entity_type,entity_id,details) VALUES($1,$2,$3,$4,$5,$6::jsonb)',[orgId,actor.id,'member_added','user',found.rows[0].id,JSON.stringify({email,role})]);
      return res.status(201).json({ok:true});
    }
    if(req.method==='PATCH'){
      if(actorRole!=='owner')return sendError(res,403,'Only the organisation owner can change member roles.');
      const userId=String(req.body?.userId||''),role=String(req.body?.role||'');
      if(!['admin','farm_manager','worker'].includes(role))return sendError(res,400,'Invalid member role.');
      const r=await client.query(`UPDATE poultry_organisation_members SET role=$1 WHERE organisation_id=$2 AND user_id=$3 AND role<>'owner' RETURNING user_id`,[role,orgId,userId]);
      if(!r.rowCount)return sendError(res,404,'Member not found or the owner role is protected.');
      await client.query('INSERT INTO poultry_audit_logs(organisation_id,actor_user_id,action,entity_type,entity_id,details) VALUES($1,$2,$3,$4,$5,$6::jsonb)',[orgId,actor.id,'member_role_updated','user',userId,JSON.stringify({role})]);
      return res.status(200).json({ok:true});
    }
    if(req.method==='DELETE'){
      const userId=String(req.body?.userId||'');
      const target=await client.query('SELECT role FROM poultry_organisation_members WHERE organisation_id=$1 AND user_id=$2',[orgId,userId]);
      if(!target.rowCount)return sendError(res,404,'Member not found.');
      if(target.rows[0].role==='owner')return sendError(res,403,'The organisation owner cannot be removed.');
      if(actorRole!=='owner'&&target.rows[0].role==='admin')return sendError(res,403,'Only the owner can remove an administrator.');
      await client.query('DELETE FROM poultry_organisation_members WHERE organisation_id=$1 AND user_id=$2',[orgId,userId]);
      await client.query('INSERT INTO poultry_audit_logs(organisation_id,actor_user_id,action,entity_type,entity_id) VALUES($1,$2,$3,$4,$5)',[orgId,actor.id,'member_removed','user',userId]);
      return res.status(200).json({ok:true});
    }
    return res.status(405).json({error:'Method not allowed'});
  }catch(e){console.error('organisation members api error',e);return sendError(res,500,'Could not manage organisation members.');}
}
