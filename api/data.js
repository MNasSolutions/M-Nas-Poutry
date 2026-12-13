import { db,ensureSchema } from './_lib/db.js';
import { getSession,sendError } from './_lib/session.js';
const keys=['batches','logs','expenses','sales','profile','feeds'];
function cleanData(value){const out={};for(const key of keys){if(key==='profile'){const p=value?.profile||{};out.profile={farm:String(p.farm||'M Nas Poultry Farm').slice(0,120),owner:String(p.owner||'').slice(0,120),location:String(p.location||'Kano, Nigeria').slice(0,180),phone:String(p.phone||'').slice(0,40)};}else out[key]=Array.isArray(value?.[key])?value[key]:[];}return out;}
export default async function handler(req,res){
  try{
    await ensureSchema();const user=await getSession(req);if(!user)return sendError(res,401,'Please sign in again.');if(user.role==='super_admin')return sendError(res,403,'The platform owner account does not have access to farm records.');
    if(req.method==='GET'){
      const r=await db().query('SELECT data,updated_at FROM poultry_user_data WHERE user_id=$1',[user.id]);
      return res.status(200).json({data:r.rows[0]?.data||{},hasData:!!r.rows[0]&&Object.keys(r.rows[0].data||{}).length>0,updatedAt:r.rows[0]?.updated_at||null});
    }
    if(req.method==='PUT'){
      const data=cleanData(req.body);
      const raw=JSON.stringify(data);
      if(raw.length>4_000_000)return sendError(res,413,'Your backup is too large to save in one request.');
      await db().query(`INSERT INTO poultry_user_data(user_id,data,updated_at) VALUES($1,$2::jsonb,NOW()) ON CONFLICT(user_id) DO UPDATE SET data=EXCLUDED.data,updated_at=NOW()`,[user.id,raw]);
      return res.status(200).json({ok:true,savedAt:new Date().toISOString()});
    }
    return res.status(405).json({error:'Method not allowed'});
  }catch(e){console.error('data api error',e);return sendError(res,500,'Could not access your farm records in Neon.');}
}
