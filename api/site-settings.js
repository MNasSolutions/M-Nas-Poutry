import {db,ensureSchema} from './_lib/db.js';
import {getSession,sendError} from './_lib/session.js';
export default async function handler(req,res){
 try{await ensureSchema();const user=await getSession(req);if(!user)return sendError(res,401,'Please sign in.');if(user.role!=='super_admin')return sendError(res,403,'Super Admin access required.');
  if(req.method==='GET'){const r=await db().query('SELECT setting_key,setting_value FROM poultry_site_settings ORDER BY setting_key');const settings=Object.fromEntries(r.rows.map(x=>[x.setting_key,x.setting_value]));return res.status(200).json({settings});}
  if(req.method==='PUT'){const input=req.body?.settings||{};const allowed=['siteName','tagline','supportEmail','announcement'];const settings={};for(const k of allowed)settings[k]=String(input[k]??'').slice(0,300);for(const [k,v] of Object.entries(settings))await db().query('INSERT INTO poultry_site_settings(setting_key,setting_value) VALUES($1,$2::jsonb) ON CONFLICT(setting_key) DO UPDATE SET setting_value=EXCLUDED.setting_value,updated_at=NOW()',[k,JSON.stringify(v)]);return res.status(200).json({ok:true,settings});}
  return res.status(405).json({error:'Method not allowed'});
 }catch(e){console.error('site settings error',e);return sendError(res,500,'Could not update website settings.');}
}
