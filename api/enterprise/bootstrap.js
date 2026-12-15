import {db,ensureSchema} from '../_lib/db.js';
import {getSession,sendError} from '../_lib/session.js';
export default async function handler(req,res){
 if(req.method!=='GET')return res.status(405).json({error:'Method not allowed'});
 try{
  await ensureSchema();const user=await getSession(req);if(!user)return sendError(res,401,'Please sign in.');
  const orgs=await db().query(`SELECT o.id,o.name,o.slug,m.role,m.permissions,m.is_default
   FROM poultry_organisation_members m JOIN poultry_organisations o ON o.id=m.organisation_id
   WHERE m.user_id=$1 AND o.status='active' ORDER BY m.is_default DESC,o.created_at ASC`,[user.id]);
  if(!orgs.rowCount)return sendError(res,409,'Your account has no active organisation. Contact support.');
  const orgId=String(req.query?.organisationId||orgs.rows[0].id);
  const permitted=orgs.rows.find(o=>o.id===orgId);if(!permitted)return sendError(res,403,'You do not belong to this organisation.');
  const farms=await db().query('SELECT id,name,location,phone,is_default FROM poultry_farms WHERE organisation_id=$1 ORDER BY is_default DESC,created_at ASC',[orgId]);
  if(!farms.rowCount)return sendError(res,409,'This organisation has no farm yet. Create a farm first.');
  const farmId=String(req.query?.farmId||farms.rows[0].id);
  if(!farms.rows.some(f=>f.id===farmId))return sendError(res,404,'Farm not found in this organisation.');
  const existing=await db().query('SELECT data,updated_at FROM poultry_farm_data WHERE farm_id=$1 AND organisation_id=$2',[farmId,orgId]);
  let data=existing.rows[0]?.data||{},migrated=false;
  if(!existing.rowCount&&permitted.is_default&&farms.rows.find(f=>f.id===farmId)?.is_default){
   const legacy=await db().query('SELECT data FROM poultry_user_data WHERE user_id=$1',[user.id]);
   if(legacy.rowCount&&legacy.rows[0].data&&Object.keys(legacy.rows[0].data).length){
    data=legacy.rows[0].data;
    await db().query(`INSERT INTO poultry_farm_data(farm_id,organisation_id,data,updated_by)
      VALUES($1,$2,$3::jsonb,$4) ON CONFLICT(farm_id) DO NOTHING`,[farmId,orgId,JSON.stringify(data),user.id]);
    migrated=true;
   }
  }
  const members=await db().query(`SELECT u.id,u.email,m.role,m.created_at FROM poultry_organisation_members m
   JOIN poultry_users u ON u.id=m.user_id WHERE m.organisation_id=$1 ORDER BY m.created_at ASC`,[orgId]);
  return res.status(200).json({organisation:permitted,organisations:orgs.rows,farms:farms.rows,activeFarmId:farmId,data,updatedAt:existing.rows[0]?.updated_at||null,migratedLegacy:migrated,members:members.rows});
 }catch(e){console.error('enterprise bootstrap error',e);return sendError(res,500,'Could not load enterprise farm workspace.');}
}
