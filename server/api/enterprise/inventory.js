import {db,ensureSchema} from '../_lib/db.js';
import {getSession,sendError} from '../_lib/session.js';
const writer=['owner','admin','farm_manager'];
export default async function handler(req,res){
 let client;
 try{
  await ensureSchema();const user=await getSession(req);if(!user)return sendError(res,401,'Please sign in.');
  const orgId=String(req.method==='GET'?req.query?.organisationId:req.body?.organisationId||'');
  if(!orgId)return sendError(res,400,'Organisation ID is required.');
  const access=await db().query(`SELECT m.role FROM poultry_organisation_members m JOIN poultry_organisations o ON o.id=m.organisation_id WHERE m.organisation_id=$1 AND m.user_id=$2 AND o.status='active'`,[orgId,user.id]);
  if(!access.rowCount)return sendError(res,403,'You are not authorised for this organisation.');
  const role=access.rows[0].role;
  if(req.method==='GET'){
   const [warehouses,items,movements]=await Promise.all([
    db().query('SELECT id,name,location,farm_id,created_at FROM poultry_warehouses WHERE organisation_id=$1 ORDER BY created_at',[orgId]),
    db().query(`SELECT i.*,w.name AS warehouse_name FROM poultry_inventory_items i JOIN poultry_warehouses w ON w.id=i.warehouse_id WHERE i.organisation_id=$1 ORDER BY i.name`,[orgId]),
    db().query(`SELECT m.*,i.name AS item_name,w.name AS warehouse_name FROM poultry_stock_movements m JOIN poultry_inventory_items i ON i.id=m.item_id JOIN poultry_warehouses w ON w.id=m.warehouse_id WHERE m.organisation_id=$1 ORDER BY m.created_at DESC LIMIT 50`,[orgId])
   ]);
   return res.status(200).json({warehouses:warehouses.rows,items:items.rows,movements:movements.rows});
  }
  if(!writer.includes(role))return sendError(res,403,'Your role cannot change warehouse stock.');
  const action=String(req.body?.action||'');
  if(action==='warehouse'&&req.method==='POST'){
   const name=String(req.body?.name||'').trim().slice(0,120),location=String(req.body?.location||'').trim().slice(0,180),farmId=req.body?.farmId||null;
   if(!name)return sendError(res,400,'Warehouse name is required.');
   const activePlan=user.role==='super_admin'?{rowCount:1,rows:[{name:'Super Admin',max_items:null,max_warehouses:null}]}:await db().query(`SELECT p.name,p.max_items,p.max_warehouses FROM poultry_subscriptions s JOIN poultry_inventory_plans p ON p.id=s.plan_id WHERE s.organisation_id=$1 AND s.status='active' AND (s.current_period_ends_at IS NULL OR s.current_period_ends_at>NOW()) ORDER BY s.created_at DESC LIMIT 1`,[orgId]);
   if(!activePlan.rowCount)return sendError(res,402,'An active inventory subscription is required before adding warehouses. Open the Subscription tab to choose a plan and submit payment.');
   if(activePlan.rows[0].max_warehouses!==null){const count=await db().query('SELECT COUNT(*)::int AS total FROM poultry_warehouses WHERE organisation_id=$1',[orgId]);if(Number(count.rows[0].total)>=Number(activePlan.rows[0].max_warehouses))return sendError(res,409,'Your '+activePlan.rows[0].name+' plan allows '+activePlan.rows[0].max_warehouses+' warehouse(s). Upgrade your subscription to add another warehouse.');}
   if(farmId){const f=await db().query('SELECT id FROM poultry_farms WHERE id=$1 AND organisation_id=$2',[farmId,orgId]);if(!f.rowCount)return sendError(res,400,'Choose a farm belonging to this organisation.');}
   const r=await db().query('INSERT INTO poultry_warehouses(organisation_id,farm_id,name,location,created_by) VALUES($1,$2,$3,$4,$5) RETURNING *',[orgId,farmId,name,location,user.id]);
   return res.status(201).json({warehouse:r.rows[0]});
  }
  if(action==='item'&&req.method==='POST'){
   const warehouseId=String(req.body?.warehouseId||''),name=String(req.body?.name||'').trim().slice(0,120),category=String(req.body?.category||'Other').slice(0,60),unit=String(req.body?.unit||'pcs').slice(0,20),reorder=Number(req.body?.reorderLevel||0),cost=Number(req.body?.unitCost||0),supplier=String(req.body?.supplier||'').slice(0,120),expiryRaw=String(req.body?.expiryDate||''),expiry=expiryRaw||null;
   if(!warehouseId||!name||!Number.isFinite(reorder)||reorder<0||!Number.isFinite(cost)||cost<0||(expiry&&!/^\d{4}-\d{2}-\d{2}$/.test(expiry)))return sendError(res,400,'Enter a valid item, warehouse, reorder level, unit cost and expiry date.');
   const activePlan=user.role==='super_admin'?{rowCount:1,rows:[{name:'Super Admin',max_items:null}]}:await db().query(`SELECT p.name,p.max_items FROM poultry_subscriptions s JOIN poultry_inventory_plans p ON p.id=s.plan_id WHERE s.organisation_id=$1 AND s.status='active' AND (s.current_period_ends_at IS NULL OR s.current_period_ends_at>NOW()) ORDER BY s.created_at DESC LIMIT 1`,[orgId]);
   if(!activePlan.rowCount)return sendError(res,402,'An active inventory subscription is required before adding inventory items. Open the Subscription tab to choose a plan and submit payment.');
   if(activePlan.rows[0].max_items!==null){const count=await db().query('SELECT COUNT(*)::int AS total FROM poultry_inventory_items WHERE organisation_id=$1',[orgId]);if(Number(count.rows[0].total)>=Number(activePlan.rows[0].max_items))return sendError(res,409,'Your '+activePlan.rows[0].name+' plan allows '+activePlan.rows[0].max_items+' inventory item(s). Upgrade your subscription to add another item.');}
   const wh=await db().query('SELECT id FROM poultry_warehouses WHERE id=$1 AND organisation_id=$2',[warehouseId,orgId]);if(!wh.rowCount)return sendError(res,404,'Warehouse not found.');
   const r=await db().query('INSERT INTO poultry_inventory_items(organisation_id,warehouse_id,name,category,unit,reorder_level,unit_cost_ngn,supplier,expiry_date) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *',[orgId,warehouseId,name,category,unit,reorder,cost,supplier,expiry]);
   return res.status(201).json({item:r.rows[0]});
  }
  if(action==='movement'&&req.method==='POST'){
   const itemId=String(req.body?.itemId||''),type=String(req.body?.movementType||''),qty=Number(req.body?.quantity),reference=String(req.body?.reference||'').slice(0,100),note=String(req.body?.note||'').slice(0,500);
   if(!itemId||!['receive','issue'].includes(type)||!Number.isFinite(qty)||qty<=0)return sendError(res,400,'Choose receive or issue and enter a quantity greater than zero.');
   client=await db().connect();await client.query('BEGIN');
   const found=await client.query('SELECT id,warehouse_id,quantity FROM poultry_inventory_items WHERE id=$1 AND organisation_id=$2 FOR UPDATE',[itemId,orgId]);
   if(!found.rowCount){await client.query('ROLLBACK');return sendError(res,404,'Inventory item not found.');}
   const current=Number(found.rows[0].quantity),next=type==='receive'?current+qty:current-qty;
   if(next<0){await client.query('ROLLBACK');return sendError(res,409,'Insufficient stock. This issue would make inventory negative.');}
   await client.query('UPDATE poultry_inventory_items SET quantity=$1,updated_at=NOW() WHERE id=$2',[next,itemId]);
   await client.query('INSERT INTO poultry_stock_movements(organisation_id,warehouse_id,item_id,movement_type,quantity,reference,note,actor_user_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',[orgId,found.rows[0].warehouse_id,itemId,type,qty,reference,note,user.id]);
   await client.query('INSERT INTO poultry_audit_logs(organisation_id,actor_user_id,action,entity_type,entity_id,details) VALUES($1,$2,$3,$4,$5,$6::jsonb)',[orgId,user.id,'stock_'+type,'inventory_item',itemId,JSON.stringify({quantity:qty,previous:current,next})]);
   await client.query('COMMIT');return res.status(200).json({ok:true,quantity:next});
  }
  return res.status(405).json({error:'Method not allowed or unsupported inventory action.'});
 }catch(e){if(client)try{await client.query('ROLLBACK')}catch{}console.error('enterprise inventory error',e);return sendError(res,e.code==='23505'?409:500,e.code==='23505'?'That warehouse name already exists.':'Could not process warehouse inventory.');}
 finally{if(client)client.release();}
}
