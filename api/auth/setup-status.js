import {db,ensureSchema} from '../_lib/db.js';
export default async function handler(req,res){
 if(req.method!=='GET')return res.status(405).json({error:'Method not allowed'});
 try{await ensureSchema();const r=await db().query('SELECT COUNT(*)::int AS count FROM poultry_users');return res.status(200).json({setupComplete:r.rows[0].count>0});}
 catch(e){console.error('setup status error',e);return res.status(500).json({error:'Could not check account setup.'});}
}
