import {randomUUID} from 'node:crypto';
import {db,ensureSchema} from '../_lib/db.js';
import {getSession,sendError} from '../_lib/session.js';
export default async function handler(req,res){
 try{
  await ensureSchema();const user=await getSession(req);if(!user)return sendError(res,401,'Please sign in.');
  if(req.method==='GET'){
   const r=await db().query(`SELECT o.id,o.name,o.slug,o.status,m.role,m.permissions,m.is_default
    FROM poultry_organisation_members m JOIN poultry_organisations o ON o.id=m.organisation_id
    WHERE m.user_id=$1 ORDER BY m.is_default DESC,o.created_at ASC`,[user.id]);
   return res.status(200).json({organisations:r.rows,activeOrganisation:r.rows.find(x=>x.is_default)||r.rows[0]||null});
  }
  if(req.method==='POST'){
   if(user.role!=='super_admin')return sendError(res,403,'Creating additional organisations is restricted to the M Nas Poultry Super Admin. Your account already has its own private farm workspace.');
   const name=String(req.body?.name||'').trim().slice(0,120),farmName=String(req.body?.farmName||'').trim().slice(0,120)||'Main Farm',location=String(req.body?.location||'').trim().slice(0,180);
   if(!name)return sendError(res,400,'Organisation name is required.');
   const client=await db().connect();
   try{
    await client.query('BEGIN');
    const slug='org-'+randomUUID().replace(/-/g,'');
    const org=await client.query('INSERT INTO poultry_organisations(name,slug,created_by) VALUES($1,$2,$3) RETURNING id,name,slug',[name,slug,user.id]);
    await client.query(`INSERT INTO poultry_organisation_members(organisation_id,user_id,role,is_default) VALUES($1,$2,'owner',FALSE)`,[org.rows[0].id,user.id]);
    const farm=await client.query(`INSERT INTO poultry_farms(organisation_id,name,location,phone,is_default,created_by) VALUES($1,$2,$3,'',TRUE,$4) RETURNING id,name,location,is_default`,[org.rows[0].id,farmName,location,user.id]);
    await client.query('INSERT INTO poultry_audit_logs(organisation_id,actor_user_id,action,entity_type,entity_id) VALUES($1,$2,$3,$4,$5)',[org.rows[0].id,user.id,'organisation_created','organisation',org.rows[0].id]);
    await client.query('COMMIT');
    return res.status(201).json({organisation:{...org.rows[0],role:'owner',is_default:false},farm:farm.rows[0]});
   }catch(e){await client.query('ROLLBACK');throw e;}finally{client.release();}
  }
  return res.status(405).json({error:'Method not allowed'});
 }catch(e){console.error('organisation api error',e);return sendError(res,500,'Could not process your organisation request.');}
}
