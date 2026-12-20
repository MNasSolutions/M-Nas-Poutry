import {db,ensureSchema} from './_lib/db.js';

const fallback='/mnas-agrisphere-logo.svg';
function readValue(value){if(typeof value!=='string')return value??'';try{return JSON.parse(value);}catch{return value;}}
export default async function handler(req,res){
 try{
  if(req.method!=='GET'&&req.method!=='HEAD')return res.status(405).end();
  await ensureSchema();
  const result=await db().query("SELECT setting_value FROM poultry_site_settings WHERE setting_key='logoUrl' LIMIT 1");
  const logo=readValue(result.rows[0]?.setting_value)||fallback;
  res.setHeader('Cache-Control','no-store, no-cache, must-revalidate, max-age=0');
  res.setHeader('Pragma','no-cache');
  res.setHeader('X-Content-Type-Options','nosniff');
  if(typeof logo==='string'&&logo.startsWith('data:')){
   const match=logo.match(/^data:(image\/(?:png|jpeg|webp|svg\+xml))(;base64)?,([\s\S]*)$/i);
   if(!match)return res.redirect(302,fallback);
   const mime=match[1].toLowerCase();
   const bytes=match[2]?Buffer.from(match[3],'base64'):Buffer.from(decodeURIComponent(match[3]));
   res.setHeader('Content-Type',mime);
   res.setHeader('Content-Length',bytes.length);
   if(req.method==='HEAD')return res.status(200).end();
   return res.status(200).send(bytes);
  }
  if(typeof logo==='string'&&(logo.startsWith('/')&&!logo.startsWith('//')||/^https?:\/\//i.test(logo)))return res.redirect(302,logo);
  return res.redirect(302,fallback);
 }catch(error){console.error('app icon error',error);res.setHeader('Cache-Control','no-store');return res.redirect(302,fallback);}
}
