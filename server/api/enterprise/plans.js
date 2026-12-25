import {db,ensureSchema} from '../_lib/db.js';
import {getSession,sendError} from '../_lib/session.js';

const cleanText=(value,max=160)=>String(value??'').trim().slice(0,max);
const validMoney=value=>Number.isFinite(Number(value))&&Number(value)>=0;

export default async function handler(req,res){
 try{
  await ensureSchema();
  const user=await getSession(req);
  if(!user)return sendError(res,401,'Please sign in.');
  if(req.method==='GET'){
   const admin=user.role==='super_admin';
   const result=await db().query(`SELECT id,code,name,description,monthly_price_ngn,discount_price_ngn,discount_label,
    max_items,max_warehouses,is_custom,is_active,trial_days,duration_value,duration_unit,features,sort_order,created_at,updated_at
    FROM poultry_inventory_plans ${admin?'':'WHERE is_active=TRUE'} ORDER BY sort_order ASC,monthly_price_ngn ASC,name ASC`);
   let subscription=null;
   const orgId=String(req.query?.organisationId||'');
   if(orgId){
    const member=await db().query('SELECT 1 FROM poultry_organisation_members WHERE organisation_id=$1 AND user_id=$2',[orgId,user.id]);
    if(!member.rowCount&& !admin)return sendError(res,403,'You are not a member of this organisation.');
    const current=await db().query(`SELECT s.*,p.code AS plan_code,p.name AS plan_name
      FROM poultry_subscriptions s JOIN poultry_inventory_plans p ON p.id=s.plan_id
      WHERE s.organisation_id=$1 AND s.status IN ('active','pending','past_due')
      ORDER BY s.created_at DESC LIMIT 1`,[orgId]);
    subscription=current.rows[0]||null;
   }
   return res.status(200).json({plans:result.rows,subscription});
  }
  if(user.role!=='super_admin')return sendError(res,403,'Only the platform Super Admin can manage subscription plans.');
  if(req.method==='POST'){
   const b=req.body||{};
   const code=cleanText(b.code,40).toLowerCase().replace(/[^a-z0-9_-]/g,'-');
   const name=cleanText(b.name,100);
   const description=cleanText(b.description,1000);
   const price=Number(b.monthlyPrice);
   const discount=b.discountPrice===''||b.discountPrice===null||b.discountPrice===undefined?null:Number(b.discountPrice);
   const maxItems=b.maxItems===''||b.maxItems===null?null:Number(b.maxItems);
   const maxWarehouses=b.maxWarehouses===''||b.maxWarehouses===null?null:Number(b.maxWarehouses);
   const trialDays=Number(b.trialDays||0),durationValue=Number(b.durationValue||1),durationUnit=cleanText(b.durationUnit||'months',12),sortOrder=Number(b.sortOrder||0);
   const features=Array.isArray(b.features)?b.features.map(x=>cleanText(x,180)).filter(Boolean).slice(0,20):[];
   if(!code||!name||!validMoney(price)||!Number.isInteger(trialDays)||trialDays<0||trialDays>365||!Number.isInteger(durationValue)||durationValue<1||durationValue>36500||!['minutes','hours','days','weeks','months','years'].includes(durationUnit)||!Number.isInteger(sortOrder))return sendError(res,400,'Enter a plan code, name, valid monthly price and trial duration.');
   if(discount!==null&&(!validMoney(discount)||discount>price))return sendError(res,400,'Discounted price must be zero or greater and cannot exceed the normal monthly price.');
   if(maxItems!==null&&(!Number.isInteger(maxItems)||maxItems<1)||maxWarehouses!==null&&(!Number.isInteger(maxWarehouses)||maxWarehouses<1))return sendError(res,400,'Inventory and warehouse limits must be positive whole numbers or Unlimited.');
   const result=await db().query(`INSERT INTO poultry_inventory_plans
    (code,name,description,monthly_price_ngn,discount_price_ngn,discount_label,max_items,max_warehouses,is_custom,is_active,trial_days,duration_value,duration_unit,features,sort_order)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14::jsonb,$15) RETURNING *`,
    [code,name,description,price,discount,cleanText(b.discountLabel,60),maxItems,maxWarehouses,!!b.isCustom,b.isActive!==false,trialDays,durationValue,durationUnit,JSON.stringify(features),sortOrder]);
   return res.status(201).json({plan:result.rows[0]});
  }
  if(req.method==='PATCH'){
   const b=req.body||{},id=cleanText(b.id,80);
   if(!id)return sendError(res,400,'Plan ID is required.');
   const current=await db().query('SELECT * FROM poultry_inventory_plans WHERE id=$1',[id]);
   if(!current.rowCount)return sendError(res,404,'Subscription plan not found.');
   const old=current.rows[0];
   const price=b.monthlyPrice===undefined?Number(old.monthly_price_ngn):Number(b.monthlyPrice);
   const description=b.description===undefined?old.description:cleanText(b.description,1000);
   const discount=b.discountPrice===undefined?old.discount_price_ngn:(b.discountPrice===''||b.discountPrice===null?null:Number(b.discountPrice));
   const maxItems=b.maxItems===undefined?old.max_items:(b.maxItems===''||b.maxItems===null?null:Number(b.maxItems));
   const maxWarehouses=b.maxWarehouses===undefined?old.max_warehouses:(b.maxWarehouses===''||b.maxWarehouses===null?null:Number(b.maxWarehouses));
   const trialDays=b.trialDays===undefined?Number(old.trial_days):Number(b.trialDays);
   const durationValue=b.durationValue===undefined?Number(old.duration_value||1):Number(b.durationValue);
   const durationUnit=b.durationUnit===undefined?(old.duration_unit||'months'):cleanText(b.durationUnit,12);
   const sortOrder=b.sortOrder===undefined?Number(old.sort_order):Number(b.sortOrder);
   const features=b.features===undefined?old.features:(Array.isArray(b.features)?b.features.map(x=>cleanText(x,180)).filter(Boolean).slice(0,20):null);
   if(!validMoney(price)||discount!==null&&(!validMoney(discount)||discount>price)||!Number.isInteger(trialDays)||trialDays<0||trialDays>365||!Number.isInteger(durationValue)||durationValue<1||durationValue>36500||!['minutes','hours','days','weeks','months','years'].includes(durationUnit)||!Number.isInteger(sortOrder)||features===null)return sendError(res,400,'Check the monthly price, discount, trial, display order and feature list.');
   if(maxItems!==null&&(!Number.isInteger(Number(maxItems))||Number(maxItems)<1)||maxWarehouses!==null&&(!Number.isInteger(Number(maxWarehouses))||Number(maxWarehouses)<1))return sendError(res,400,'Limits must be positive whole numbers or Unlimited.');
   const result=await db().query(`UPDATE poultry_inventory_plans SET
    code=$1,name=$2,description=$3,monthly_price_ngn=$4,discount_price_ngn=$5,discount_label=$6,
    max_items=$7,max_warehouses=$8,is_custom=$9,is_active=$10,trial_days=$11,duration_value=$12,duration_unit=$13,
    features=$14::jsonb,sort_order=$15,updated_at=NOW()
    WHERE id=$14 RETURNING *`,
    [cleanText(b.code??old.code,40).toLowerCase().replace(/[^a-z0-9_-]/g,'-'),cleanText(b.name??old.name,100),description,price,discount,
     cleanText(b.discountLabel??old.discount_label,60),maxItems,maxWarehouses,
     b.isCustom===undefined?old.is_custom:!!b.isCustom,b.isActive===undefined?old.is_active:!!b.isActive,
     trialDays,durationValue,durationUnit,JSON.stringify(features),sortOrder,id]);
   return res.status(200).json({plan:result.rows[0]});
  }
  if(req.method==='DELETE'){
   const id=cleanText(req.body?.id,80);
   if(!id)return sendError(res,400,'Plan ID is required.');
   const result=await db().query('UPDATE poultry_inventory_plans SET is_active=FALSE,updated_at=NOW() WHERE id=$1 RETURNING id',[id]);
   if(!result.rowCount)return sendError(res,404,'Subscription plan not found.');
   return res.status(200).json({ok:true});
  }
  return res.status(405).json({error:'Method not allowed'});
 }catch(e){
  console.error('subscription plans error',e);
  return sendError(res,e.code==='23505'?409:500,e.code==='23505'?'That plan code already exists.':'Could not manage subscription plans.');
 }
}
