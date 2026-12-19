import {db,ensureSchema} from '../_lib/db.js';
import {getSession,sendError} from '../_lib/session.js';

const textValue=(v,max=180)=>String(v??'').trim().slice(0,max);
const money=v=>Number.isFinite(Number(v))&&Number(v)>=0;
const periodEndSql="CASE billing_interval WHEN 'weekly' THEN NOW() + INTERVAL '1 week' WHEN 'yearly' THEN NOW() + INTERVAL '1 year' ELSE NOW() + INTERVAL '1 month' END";

export default async function handler(req,res){
 try{
  await ensureSchema();
  const user=await getSession(req);
  if(!user)return sendError(res,401,'Please sign in.');
  const pool=db();
  // Retire legacy demo-only subscriptions so they cannot grant customer access or block real checkout.
  await pool.query(`UPDATE poultry_subscriptions s SET status='cancelled',updated_at=NOW()
    WHERE s.status IN ('pending','active')
      AND EXISTS (SELECT 1 FROM poultry_payments pay WHERE pay.subscription_id=s.id AND pay.gateway='demo')`);
  await pool.query("UPDATE poultry_subscriptions SET status='expired',updated_at=NOW() WHERE status='active' AND current_period_ends_at IS NOT NULL AND current_period_ends_at<=NOW()");
  if(req.method==='GET'){
   const setting=await pool.query("SELECT setting_value FROM poultry_site_settings WHERE setting_key='manualPaymentAccounts'");
   const accounts=setting.rows[0]?.setting_value||[];
   if(user.role==='super_admin'){
    const [payments,plans,subscriptions,autoSetting,revenue]=await Promise.all([
     pool.query(`SELECT pay.*,s.billing_interval,o.name AS organisation_name,u.email AS customer_email,p.name AS plan_name
      FROM poultry_payments pay JOIN poultry_organisations o ON o.id=pay.organisation_id
      LEFT JOIN poultry_users u ON u.id=o.created_by
      LEFT JOIN poultry_subscriptions s ON s.id=pay.subscription_id
      LEFT JOIN poultry_inventory_plans p ON p.id=s.plan_id
      ORDER BY pay.created_at DESC LIMIT 300`),
     pool.query("SELECT id,code,name,monthly_price_ngn,discount_price_ngn,discount_label,max_items,max_warehouses,features FROM poultry_inventory_plans WHERE is_active=TRUE ORDER BY sort_order,monthly_price_ngn"),
     pool.query(`SELECT s.id,s.status,s.billing_interval,s.monthly_price_ngn,s.starts_at,s.current_period_ends_at,s.created_at,o.id AS organisation_id,o.name AS organisation_name,u.email AS customer_email,p.name AS plan_name FROM poultry_subscriptions s JOIN poultry_organisations o ON o.id=s.organisation_id LEFT JOIN poultry_users u ON u.id=o.created_by LEFT JOIN poultry_inventory_plans p ON p.id=s.plan_id ORDER BY s.created_at DESC LIMIT 300`),
     pool.query("SELECT setting_value FROM poultry_site_settings WHERE setting_key='autoApproveSubscriptions'"),
     pool.query("SELECT COALESCE(SUM(amount_ngn),0) AS total_revenue,COUNT(*)::int AS successful_payments,COALESCE(SUM(amount_ngn) FILTER (WHERE verified_at >= date_trunc('month',NOW())),0) AS this_month FROM poultry_payments WHERE status='verified' AND gateway<>'demo'")
    ]);
    return res.status(200).json({accounts,payments:payments.rows,plans:plans.rows,subscriptions:subscriptions.rows,autoApproveSubscriptions:autoSetting.rows[0]?.setting_value!==false,revenue:revenue.rows[0]});
   }
   const orgId=textValue(req.query?.organisationId,80);
   const membership=await pool.query("SELECT role FROM poultry_organisation_members WHERE organisation_id=$1 AND user_id=$2",[orgId,user.id]);
   if(!membership.rowCount)return sendError(res,403,'You are not a member of this organisation.');
   const [plans,subscription,payments]=await Promise.all([
    pool.query("SELECT id,code,name,monthly_price_ngn,discount_price_ngn,discount_label,max_items,max_warehouses,features FROM poultry_inventory_plans WHERE is_active=TRUE ORDER BY sort_order,monthly_price_ngn"),
    pool.query(`SELECT s.*,p.name AS plan_name,p.code AS plan_code FROM poultry_subscriptions s JOIN poultry_inventory_plans p ON p.id=s.plan_id WHERE s.organisation_id=$1 AND NOT EXISTS (SELECT 1 FROM poultry_payments pay WHERE pay.subscription_id=s.id AND pay.gateway='demo') ORDER BY CASE WHEN s.status='active' THEN 0 WHEN s.status='pending' THEN 1 ELSE 2 END,s.created_at DESC LIMIT 1`,[orgId]),
    pool.query("SELECT id,subscription_id,gateway,payment_reference,amount_ngn,status,created_at,verified_at FROM poultry_payments WHERE organisation_id=$1 AND gateway IN ('manual_opay','manual_moniepoint','paystack') ORDER BY created_at DESC LIMIT 30",[orgId])
   ]);
   const currentSubscription=subscription.rows[0]||null;
   const customerPlans=currentSubscription?.status==='active'?plans.rows.filter(plan=>plan.id===currentSubscription.plan_id):plans.rows;
   return res.status(200).json({accounts,plans:customerPlans,subscription:currentSubscription,payments:payments.rows,role:membership.rows[0].role});
  }
  if(req.method==='PUT'){
   if(user.role!=='super_admin')return sendError(res,403,'Only the Super Admin can change payment account details.');
   const incoming=Array.isArray(req.body?.accounts)?req.body.accounts:[];
   const accounts=incoming.map(a=>({method:textValue(a.method,30),accountName:textValue(a.accountName,100),accountNumber:textValue(a.accountNumber,30)}))
    .filter(a=>['OPay','Moniepoint'].includes(a.method));
   if(accounts.some(a=>a.accountName.length<2||a.accountNumber.replace(/\D/g,'').length<10))return sendError(res,400,'Enter a valid account name and account number for each payment method.');
   await pool.query("INSERT INTO poultry_site_settings(setting_key,setting_value) VALUES('manualPaymentAccounts',$1::jsonb) ON CONFLICT(setting_key) DO UPDATE SET setting_value=EXCLUDED.setting_value,updated_at=NOW()",[JSON.stringify(accounts)]);
   return res.status(200).json({ok:true,accounts});
  }
  if(req.method==='POST'){
   const orgId=textValue(req.body?.organisationId,80),planId=textValue(req.body?.planId,80);
   const gateway=textValue(req.body?.gateway,30),reference=textValue(req.body?.paymentReference,120);
   const billingInterval=textValue(req.body?.billingInterval,20)||'monthly';
   if(!['weekly','monthly','yearly'].includes(billingInterval))return sendError(res,400,'Choose weekly, monthly or yearly billing.');
   const senderName=textValue(req.body?.senderName,100);
   if(!['opay','moniepoint'].includes(gateway))return sendError(res,400,'Customers can pay only by OPay or Moniepoint transfer.');
   if(reference.length<5||senderName.length<2)return sendError(res,400,'Enter the transfer sender name and transaction reference.');
   const membership=await pool.query("SELECT role FROM poultry_organisation_members WHERE organisation_id=$1 AND user_id=$2",[orgId,user.id]);
   if(!membership.rowCount||!['owner','admin'].includes(membership.rows[0].role))return sendError(res,403,'Only organisation owners or administrators can submit subscription payments.');
   const plan=await pool.query("SELECT * FROM poultry_inventory_plans WHERE id=$1 AND is_active=TRUE",[planId]);
   if(!plan.rowCount)return sendError(res,404,'This subscription plan is no longer available.');
   const currentActive=await pool.query(`SELECT plan_id FROM poultry_subscriptions WHERE organisation_id=$1 AND status='active' AND (current_period_ends_at IS NULL OR current_period_ends_at>NOW()) ORDER BY created_at DESC LIMIT 1`,[orgId]);
   if(currentActive.rowCount&&currentActive.rows[0].plan_id!==planId)return sendError(res,409,'Your organisation already has an active plan. You can renew only your current plan; contact the Super Admin if you need a plan change.');
   const p=plan.rows[0],base=Number(p.discount_price_ngn??p.monthly_price_ngn);
   const amount=billingInterval==='weekly'?Math.ceil(base/4):billingInterval==='yearly'?base*12:base;
   if(!money(amount))return sendError(res,400,'The selected plan has an invalid price.');
   const setting=await pool.query("SELECT setting_value FROM poultry_site_settings WHERE setting_key='manualPaymentAccounts'");
   const accounts=setting.rows[0]?.setting_value||[];
   if(!accounts.some(a=>String(a.method).toLowerCase()===gateway))return sendError(res,409,'This payment method is not configured yet. Please contact the platform administrator.');
   const existing=await pool.query("SELECT id FROM poultry_subscriptions WHERE organisation_id=$1 AND status='pending' ORDER BY created_at DESC LIMIT 1",[orgId]);
   if(existing.rowCount)return sendError(res,409,'Your organisation already has a subscription change awaiting review. Wait for the Super Admin to approve or reject it.');
   const client=await pool.connect();
   try{
    await client.query('BEGIN');
    const sub=await client.query(`INSERT INTO poultry_subscriptions(organisation_id,plan_id,status,billing_interval,monthly_price_ngn)
      VALUES($1,$2,'pending',$3,$4) RETURNING id`,[orgId,planId,billingInterval,amount]);
    const payment=await client.query(`INSERT INTO poultry_payments(organisation_id,subscription_id,gateway,payment_reference,amount_ngn,status,gateway_response)
      VALUES($1,$2,$3,$4,$5,'pending',$6::jsonb) RETURNING id,payment_reference,amount_ngn,status,created_at`,
      [orgId,sub.rows[0].id,'manual_'+gateway,reference,amount,JSON.stringify({senderName,submittedBy:user.id,method:gateway,demo:false})]);
    await client.query('COMMIT');
    return res.status(201).json({payment:payment.rows[0],message:'Request submitted for '+billingInterval+' billing. Super Admin approval activates the selected plan.'});
   }catch(e){await client.query('ROLLBACK');throw e;}finally{client.release();}
  }
  if(req.method==='PATCH'){
   if(user.role!=='super_admin')return sendError(res,403,'Only the Super Admin can review subscription payments.');
   if(req.body?.action==='auto_approve_subscriptions'){
    const enabled=req.body?.enabled;
    if(typeof enabled!=='boolean')return sendError(res,400,'Choose whether automatic subscription approval is on or off.');
    const client=await pool.connect();
    let activatedCount=0;
    try{
     await client.query('BEGIN');
     await client.query("INSERT INTO poultry_site_settings(setting_key,setting_value) VALUES('autoApproveSubscriptions',$1::jsonb) ON CONFLICT(setting_key) DO UPDATE SET setting_value=EXCLUDED.setting_value,updated_at=NOW()",[JSON.stringify(enabled)]);
     if(enabled){
      const waiting=await client.query(`SELECT pay.id AS payment_id,pay.subscription_id,pay.organisation_id
       FROM poultry_payments pay
       JOIN poultry_subscriptions sub ON sub.id=pay.subscription_id
       WHERE pay.gateway='paystack' AND pay.status='verified' AND sub.status='pending'
       ORDER BY pay.verified_at ASC NULLS LAST FOR UPDATE OF pay,sub`);
      for(const payment of waiting.rows){
       const changed=await client.query(`UPDATE poultry_subscriptions SET status='active',starts_at=COALESCE(starts_at,NOW()),current_period_ends_at=CASE WHEN current_period_ends_at IS NULL OR current_period_ends_at<=NOW() THEN CASE billing_interval WHEN 'weekly' THEN NOW()+INTERVAL '1 week' WHEN 'yearly' THEN NOW()+INTERVAL '1 year' ELSE NOW()+INTERVAL '1 month' END ELSE current_period_ends_at END,next_billing_at=CASE WHEN next_billing_at IS NULL OR next_billing_at<=NOW() THEN CASE billing_interval WHEN 'weekly' THEN NOW()+INTERVAL '1 week' WHEN 'yearly' THEN NOW()+INTERVAL '1 year' ELSE NOW()+INTERVAL '1 month' END ELSE next_billing_at END,updated_at=NOW() WHERE id=$1 AND organisation_id=$2 AND status='pending' RETURNING id`,[payment.subscription_id,payment.organisation_id]);
       if(changed.rowCount){
        await client.query("UPDATE poultry_subscriptions SET status='cancelled',updated_at=NOW() WHERE organisation_id=$1 AND status='active' AND id<>$2",[payment.organisation_id,payment.subscription_id]);
        activatedCount++;
       }
      }
     }
     await client.query('COMMIT');
    }catch(e){await client.query('ROLLBACK');throw e;}finally{client.release();}
    return res.status(200).json({ok:true,autoApproveSubscriptions:enabled,activatedCount});
   }
   if(req.body?.action==='subscription_status'){
    const subscriptionId=textValue(req.body?.subscriptionId,80),status=textValue(req.body?.status,20);
    if(!subscriptionId||!['active','suspended'].includes(status))return sendError(res,400,'Choose a subscription and set it to active or suspended.');
    const changed=await pool.query(`UPDATE poultry_subscriptions SET status=$1,starts_at=CASE WHEN $1='active' THEN COALESCE(starts_at,NOW()) ELSE starts_at END,current_period_ends_at=CASE WHEN $1='active' AND (current_period_ends_at IS NULL OR current_period_ends_at<=NOW()) THEN CASE billing_interval WHEN 'weekly' THEN NOW()+INTERVAL '1 week' WHEN 'yearly' THEN NOW()+INTERVAL '1 year' ELSE NOW()+INTERVAL '1 month' END ELSE current_period_ends_at END,next_billing_at=CASE WHEN $1='active' AND (next_billing_at IS NULL OR next_billing_at<=NOW()) THEN CASE billing_interval WHEN 'weekly' THEN NOW()+INTERVAL '1 week' WHEN 'yearly' THEN NOW()+INTERVAL '1 year' ELSE NOW()+INTERVAL '1 month' END ELSE next_billing_at END,updated_at=NOW() WHERE id=$2 RETURNING id,status,current_period_ends_at`,[status,subscriptionId]);
    if(!changed.rowCount)return sendError(res,404,'Subscription not found.');
    return res.status(200).json({subscription:changed.rows[0]});
   }
   const paymentId=textValue(req.body?.paymentId,80),decision=textValue(req.body?.decision,20);
   if(!paymentId||!['approve','reject'].includes(decision))return sendError(res,400,'Choose a payment and approve or reject it.');
   const client=await pool.connect();
   try{
    await client.query('BEGIN');
    const found=await client.query("SELECT * FROM poultry_payments WHERE id=$1 FOR UPDATE",[paymentId]);
    if(!found.rowCount){await client.query('ROLLBACK');return sendError(res,404,'Payment not found.');}
    const payment=found.rows[0];
    const paystackVerified=payment.gateway==='paystack'&&payment.status==='verified';
    if(payment.status!=='pending'&&!paystackVerified){await client.query('ROLLBACK');return sendError(res,409,'This payment has already been reviewed.');}
    if(payment.gateway==='paystack'&&!paystackVerified){await client.query('ROLLBACK');return sendError(res,409,'Paystack payments must first be verified by Paystack.');}
    if(decision==='approve'){
     if(!paystackVerified)await client.query("UPDATE poultry_payments SET status='verified',verified_at=NOW() WHERE id=$1",[paymentId]);
     await client.query("UPDATE poultry_subscriptions SET status='cancelled',updated_at=NOW() WHERE organisation_id=$1 AND status='active' AND id<>$2",[payment.organisation_id,payment.subscription_id]);
     await client.query(`UPDATE poultry_subscriptions SET status='active',starts_at=NOW(),current_period_ends_at=${periodEndSql},next_billing_at=${periodEndSql},updated_at=NOW() WHERE id=$1 AND status='pending'`,[payment.subscription_id]);
    }else{
     await client.query("UPDATE poultry_payments SET status='failed' WHERE id=$1",[paymentId]);
     await client.query("UPDATE poultry_subscriptions SET status='cancelled',updated_at=NOW() WHERE id=$1 AND status='pending'",[payment.subscription_id]);
    }
    await client.query('COMMIT');
    return res.status(200).json({ok:true,status:decision==='approve'?'verified':'failed'});
   }catch(e){await client.query('ROLLBACK');throw e;}finally{client.release();}
  }
  return res.status(405).json({error:'Method not allowed'});
 }catch(e){
  console.error('manual subscription payments error',e);
  return sendError(res,e.code==='23505'?409:500,e.code==='23505'?'That transfer reference has already been submitted.':'Could not process subscription payment.');
 }
}
