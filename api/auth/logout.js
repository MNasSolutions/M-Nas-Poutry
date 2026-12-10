import { clearSession } from '../_lib/session.js';
export default async function handler(req,res){if(req.method!=='POST')return res.status(405).json({error:'Method not allowed'});clearSession(res);return res.status(200).json({ok:true});}
