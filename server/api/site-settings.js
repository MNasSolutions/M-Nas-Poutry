import {db,ensureSchema} from './_lib/db.js';
import {getSession,sendError} from './_lib/session.js';
export default async function handler(req,res){
 try{await ensureSchema();const user=await getSession(req);if(req.method==='PUT'&&(!user||user.role!=='super_admin'))return sendError(res,403,'Super Admin access required.');
  if(req.method==='GET'){const publicKeys=['siteName','tagline','supportEmail','announcement','logoUrl','accentColor'];const r=await db().query('SELECT setting_key,setting_value FROM poultry_site_settings WHERE setting_key=ANY($1::text[]) ORDER BY setting_key',[publicKeys]);const settings=Object.fromEntries(r.rows.map(x=>[x.setting_key,x.setting_value]));return res.status(200).json({settings});}
  if(req.method==='PUT'){const input=req.body?.settings||{};const allowed=['siteName','tagline','supportEmail','announcement','logoUrl','accentColor'];const settings={};for(const k of allowed){const value=String(input[k]??'');const max=k==='logoUrl'?2500000:500; if(value.length>max)return sendError(res,413,k==='logoUrl'?'Logo image is too large. Choose an image under 1.8 MB.':'A website setting is too long.');settings[k]=value;}for(const [k,v] of Object.entries(settings))await db().query('INSERT INTO poultry_site_settings(setting_key,setting_value) VALUES($1,$2::jsonb) ON CONFLICT(setting_key) DO UPDATE SET setting_value=EXCLUDED.setting_value,updated_at=NOW()',[k,JSON.stringify(v)]);return res.status(200).json({ok:true,settings});}
  return res.status(405).json({error:'Method not allowed'});
 }catch(e){console.error('site settings error',e);return sendError(res,500,'Could not update website settings.');}
}
