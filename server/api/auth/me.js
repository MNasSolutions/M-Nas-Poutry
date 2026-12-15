import { ensureSchema } from '../_lib/db.js';
import { getSession,sendError } from '../_lib/session.js';
export default async function handler(req,res){
  if(req.method!=='GET')return res.status(405).json({error:'Method not allowed'});
  try{await ensureSchema();const user=await getSession(req);if(!user)return sendError(res,401,'Not signed in.');return res.status(200).json({user});}
  catch(e){console.error('session error',e);return sendError(res,500,'Could not verify your session.');}
}
