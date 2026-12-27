import {db,ensureSchema} from './_lib/db.js';
import {getSession,sendError} from './_lib/session.js';
import {pushIsConfigured} from './_lib/push.js';

export default async function handler(req,res){
  try{
    await ensureSchema();
    const user=await getSession(req);
    if(!user)return sendError(res,401,'Please sign in to manage notifications.');
    const pool=db();
    if(req.method==='GET'){
      const count=await pool.query('SELECT COUNT(*)::int AS devices FROM poultry_push_subscriptions WHERE user_id=$1',[user.id]);
      return res.status(200).json({available:pushIsConfigured(),publicKey:process.env.VAPID_PUBLIC_KEY||'',devices:count.rows[0]?.devices||0});
    }
    const endpoint=String(req.body?.endpoint||'').trim();
    if(req.method==='POST'){
      const keys=req.body?.keys||{};
      const p256dh=String(keys.p256dh||''),auth=String(keys.auth||'');
      if(!/^https:\/\//i.test(endpoint)||endpoint.length>4096||!/^[A-Za-z0-9_-]{80,100}$/.test(p256dh)||!/^[A-Za-z0-9_-]{20,30}$/.test(auth))return sendError(res,400,'The browser supplied an invalid push subscription.');
      if(!pushIsConfigured())return sendError(res,503,'Push notifications are not configured yet. Ask the Super Admin to finish the secure Vercel setup.');
      await pool.query(`INSERT INTO poultry_push_subscriptions(user_id,endpoint,p256dh,auth_secret,user_agent)
        VALUES($1,$2,$3,$4,$5)
        ON CONFLICT(endpoint) DO UPDATE SET user_id=EXCLUDED.user_id,p256dh=EXCLUDED.p256dh,auth_secret=EXCLUDED.auth_secret,user_agent=EXCLUDED.user_agent,updated_at=NOW()`,
        [user.id,endpoint,p256dh,auth,String(req.headers['user-agent']||'').slice(0,500)]);
      return res.status(200).json({ok:true});
    }
    if(req.method==='DELETE'){
      if(endpoint)await pool.query('DELETE FROM poultry_push_subscriptions WHERE user_id=$1 AND endpoint=$2',[user.id,endpoint]);
      else await pool.query('DELETE FROM poultry_push_subscriptions WHERE user_id=$1',[user.id]);
      return res.status(200).json({ok:true});
    }
    return res.status(405).json({error:'Method not allowed'});
  }catch(error){console.error('Push subscription API error:',error);return sendError(res,500,'Could not update notification settings.');}
}
