import {db,ensureSchema} from '../_lib/db.js';
import {getSession,sendError} from '../_lib/session.js';
export default async function handler(req,res){
 try{
  await ensureSchema();const user=await getSession(req);if(!user)return sendError(res,401,'Please sign in.');
  if(req.method==='GET'){
   if(user.role==='super_admin'){
    const r=await db().query(`SELECT q.*,o.name AS organisation_name,u.email AS requester_email FROM poultry_custom_capacity_requests q JOIN poultry_organisations o ON o.id=q.organisation_id LEFT JOIN poultry_users u ON u.id=o.created_by ORDER BY q.created_at DESC LIMIT 200`);
    return res.status(200).json({requests:r.rows});
   }
   const orgId=String(req.query?.organisationId||'');
   const member=await db().query('SELECT role FROM poultry_organisation_members WHERE organisation_id=$1 AND user_id=$2',[orgId,user.id]);
   if(!member.rowCount)return sendError(res,403,'You are not a member of this organisation.');
   const r=await db().query('SELECT * FROM poultry_custom_capacity_requests WHERE organisation_id=$1 ORDER BY created_at DESC',[orgId]);
   return res.status(200).json({requests:r.rows});
  }
  if(req.method==='POST'){
   const orgId=String(req.body?.organisationId||'');
   const member=await db().query('SELECT role FROM poultry_organisation_members WHERE organisation_id=$1 AND user_id=$2',[orgId,user.id]);
   if(!member.rowCount||!['owner','admin'].includes(member.rows[0].role))return sendError(res,403,'Only organisation owners or administrators can request more capacity.');
   const items=Number(req.body?.requestedItems),warehouses=Number(req.body?.requestedWarehouses||1),note=String(req.body?.note||'').slice(0,1000);
   if(!Number.isInteger(items)||items<1||!Number.isInteger(warehouses)||warehouses<1)return sendError(res,400,'Enter valid item and warehouse quantities.');
   const r=await db().query('INSERT INTO poultry_custom_capacity_requests(organisation_id,requested_items,requested_warehouses,customer_note) VALUES($1,$2,$3,$4) RETURNING *',[orgId,items,warehouses,note]);
   await db().query('INSERT INTO poultry_audit_logs(organisation_id,actor_user_id,action,entity_type,entity_id) VALUES($1,$2,$3,$4,$5)',[orgId,user.id,'capacity_requested','capacity_request',r.rows[0].id]);
   return res.status(201).json({request:r.rows[0]});
  }
  if(req.method==='PATCH'){
   if(user.role!=='super_admin')return sendError(res,403,'Only the platform Super Admin can review capacity requests.');
   const requestId=String(req.body?.requestId||''),status=String(req.body?.status||''),quote=req.body?.quotedMonthlyPrice;
   if(!['under_review','quoted','approved','rejected'].includes(status))return sendError(res,400,'Invalid request status.');
   const price=quote===undefined||quote===null||quote===''?null:Number(quote);
   if(price!==null&&(!Number.isFinite(price)||price<0))return sendError(res,400,'Enter a valid monthly quote.');
   const r=await db().query(`UPDATE poultry_custom_capacity_requests SET status=$1,quoted_monthly_price_ngn=$2,reviewed_by=$3,reviewed_at=NOW(),updated_at=NOW() WHERE id=$4 RETURNING *`,[status,price,user.id,requestId]);
   if(!r.rowCount)return sendError(res,404,'Capacity request not found.');
   return res.status(200).json({request:r.rows[0]});
  }
  return res.status(405).json({error:'Method not allowed'});
 }catch(e){console.error('capacity requests error',e);return sendError(res,500,'Could not process capacity request.');}
}
