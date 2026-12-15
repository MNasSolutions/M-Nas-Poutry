import {db,ensureSchema} from '../_lib/db.js';
import {getSession,sendError} from '../_lib/session.js';
const keys=['batches','logs','expenses','sales','profile','feeds'];
function clean(value){const out={};for(const key of keys){if(key==='profile')out.profile=value?.profile&&typeof value.profile==='object'?value.profile:{};else out[key]=Array.isArray(value?.[key])?value[key]:[];}return out;}
export default async function handler(req,res){
  try{
    await ensureSchema();const user=await getSession(req);if(!user)return sendError(res,401,'Please sign in.');
    const farmId=String(req.method==='GET'?req.query?.farmId:req.body?.farmId||'');
    if(!farmId)return sendError(res,400,'Farm ID is required.');
    const access=await db().query(`SELECT f.organisation_id,m.role,m.permissions
      FROM poultry_farms f JOIN poultry_organisation_members m ON m.organisation_id=f.organisation_id
      JOIN poultry_organisations o ON o.id=f.organisation_id
      WHERE f.id=$1 AND m.user_id=$2 AND o.status='active'`,[farmId,user.id]);
    if(!access.rowCount)return sendError(res,404,'Farm not found or you do not have access.');
    const {organisation_id:orgId,role,permissions={}}=access.rows[0];
    const canWrite=['owner','admin','farm_manager'].includes(role)||permissions?.farm_data?.write===true;
    if(req.method==='GET'){
      const r=await db().query('SELECT data,updated_at FROM poultry_farm_data WHERE farm_id=$1 AND organisation_id=$2',[farmId,orgId]);
      return res.status(200).json({data:r.rows[0]?.data||{},updatedAt:r.rows[0]?.updated_at||null,role});
    }
    if(req.method==='PUT'){
      if(!canWrite)return sendError(res,403,'Your organisation role is read-only for farm records.');
      const data=clean(req.body?.data||req.body),raw=JSON.stringify(data);
      if(raw.length>4_000_000)return sendError(res,413,'Your farm data is too large to save in one request.');
      await db().query(`INSERT INTO poultry_farm_data(farm_id,organisation_id,data,updated_by,updated_at)
        VALUES($1,$2,$3::jsonb,$4,NOW()) ON CONFLICT(farm_id) DO UPDATE
        SET data=EXCLUDED.data,updated_by=EXCLUDED.updated_by,updated_at=NOW()`,[farmId,orgId,raw,user.id]);
      await db().query('INSERT INTO poultry_audit_logs(organisation_id,actor_user_id,action,entity_type,entity_id) VALUES($1,$2,$3,$4,$5)',[orgId,user.id,'farm_data_saved','farm',farmId]);
      return res.status(200).json({ok:true,savedAt:new Date().toISOString()});
    }
    return res.status(405).json({error:'Method not allowed'});
  }catch(e){console.error('enterprise farm data api error',e);return sendError(res,500,'Could not access shared farm records.');}
}
