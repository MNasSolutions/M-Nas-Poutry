import {db,ensureSchema} from './_lib/db.js';

function readValue(value){if(typeof value!=='string')return value??'';try{return JSON.parse(value);}catch{return value;}}
export default async function handler(req,res){
 try{
  if(req.method!=='GET'&&req.method!=='HEAD')return res.status(405).end();
  await ensureSchema();
  const result=await db().query("SELECT setting_key,setting_value,updated_at FROM poultry_site_settings WHERE setting_key=ANY($1::text[])",[['logoUrl','siteName']]);
  const settings=Object.fromEntries(result.rows.map(row=>[row.setting_key,readValue(row.setting_value)]));
  const stamp=Math.max(0,...result.rows.map(row=>row.updated_at?new Date(row.updated_at).getTime():0));
  const icon='/api/app-icon?v='+stamp;
  const name=String(settings.siteName||'M Nas AgriSphere').slice(0,80);
  const manifest={id:'/',name,short_name:name.slice(0,30),description:'Worldwide farm and livestock management platform',start_url:'/',scope:'/',display:'standalone',orientation:'portrait-primary',background_color:'#ffffff',theme_color:'#e98b2c',categories:['business','productivity'],icons:[{src:icon+'&size=192',sizes:'192x192',type:'image/png',purpose:'any'},{src:icon+'&size=512',sizes:'512x512',type:'image/png',purpose:'any maskable'}]};
  res.setHeader('Content-Type','application/manifest+json; charset=utf-8');
  res.setHeader('Cache-Control','no-store, no-cache, must-revalidate, max-age=0');
  res.setHeader('Access-Control-Allow-Origin','*');
  if(req.method==='HEAD')return res.status(200).end();
  return res.status(200).json(manifest);
 }catch(error){console.error('app manifest error',error);return res.status(500).json({error:'Could not load the app manifest.'});}
}
