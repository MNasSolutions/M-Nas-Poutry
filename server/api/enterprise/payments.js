import {db,ensureSchema} from '../_lib/db.js';
import {getSession,sendError} from '../_lib/session.js';

const textValue=(v,max=180)=>String(v??'').trim().slice(0,max);
const money=v=>Number.isFinite(Number(v))&&Number(v)>=0;
const periodEndSql="NOW() + (billing_duration_value::text || ' ' || billing_interval)::interval";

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
   const accounts=[];
   if(user.role==='super_admin'){
    const [payments,plans,subscriptions,autoSetting,revenue,notifications]=await Promise.all([
     pool.query(`SELECT pay.*,COALESCE(s.billing_interval,active_sub.billing_interval) AS billing_interval,
      COALESCE(s.status,active_sub.status) AS subscription_status,o.name AS organisation_name,u.email AS customer_email,
      COALESCE(p.name,active_plan.name) AS plan_name,
      COALESCE(NULLIF(pay.gateway_response->>'verifiedAmountKobo','')::numeric/100,pay.amount_ngn) AS amount_ngn,
      COALESCE(s.id,active_sub.id) AS linked_subscription_id,
      CASE WHEN active_sub.id IS NOT NULL AND pay.status='verified' AND pay.id=(
       SELECT current_pay.id FROM poultry_payments current_pay
       WHERE current_pay.gateway='paystack' AND current_pay.status='verified'
        AND (current_pay.subscription_id=active_sub.id OR
          (current_pay.organisation_id=o.id AND current_pay.created_at>=active_sub.created_at-INTERVAL '5 minutes'))
       ORDER BY current_pay.verified_at DESC NULLS LAST,current_pay.created_at DESC LIMIT 1
      ) THEN TRUE ELSE FALSE END AS is_current_subscription_payment
      FROM poultry_payments pay JOIN poultry_organisations o ON o.id=pay.organisation_id
      LEFT JOIN poultry_users u ON u.id=o.created_by
      LEFT JOIN poultry_subscriptions s ON s.id=pay.subscription_id
      LEFT JOIN poultry_inventory_plans p ON p.id=s.plan_id
      LEFT JOIN LATERAL (
       SELECT sub.id,sub.status,sub.billing_interval,sub.plan_id,sub.created_at
       FROM poultry_subscriptions sub
       WHERE sub.organisation_id=o.id AND sub.status='active'
       ORDER BY sub.updated_at DESC,sub.created_at DESC LIMIT 1
      ) active_sub ON TRUE
      LEFT JOIN poultry_inventory_plans active_plan ON active_plan.id=active_sub.plan_id
      WHERE pay.gateway IS DISTINCT FROM 'demo'
      ORDER BY pay.created_at DESC LIMIT 500`),
     pool.query("SELECT id,code,name,monthly_price_ngn,discount_price_ngn,discount_label,duration_value,duration_unit,max_items,max_warehouses,features FROM poultry_inventory_plans WHERE is_active=TRUE ORDER BY sort_order,monthly_price_ngn"),
     pool.query(`SELECT s.id,s.status,s.billing_interval,s.monthly_price_ngn,s.starts_at,s.current_period_ends_at,s.created_at,EXISTS(SELECT 1 FROM poultry_payments vp WHERE vp.subscription_id=s.id AND vp.gateway='paystack' AND vp.status='verified') AS has_verified_payment,latest_pay.payment_reference AS latest_paystack_reference,latest_pay.status AS latest_paystack_status,o.id AS organisation_id,o.name AS organisation_name,u.email AS customer_email,p.name AS plan_name FROM poultry_subscriptions s JOIN poultry_organisations o ON o.id=s.organisation_id LEFT JOIN poultry_users u ON u.id=o.created_by LEFT JOIN poultry_inventory_plans p ON p.id=s.plan_id LEFT JOIN LATERAL (SELECT payment_reference,status FROM poultry_payments WHERE subscription_id=s.id AND gateway='paystack' ORDER BY created_at DESC LIMIT 1) latest_pay ON TRUE ORDER BY s.created_at DESC LIMIT 300`),
     pool.query("SELECT setting_value FROM poultry_site_settings WHERE setting_key='autoApproveSubscriptions'"),
     pool.query(`WITH current_paid AS (
      SELECT DISTINCT ON (s.id) s.id,
       COALESCE(NULLIF(pay.gateway_response->>'verifiedAmountKobo','')::numeric/100,pay.amount_ngn) AS amount_ngn,
       pay.verified_at
      FROM poultry_subscriptions s
      JOIN LATERAL (
       SELECT amount_ngn,verified_at,gateway_response FROM poultry_payments
       WHERE organisation_id=s.organisation_id AND gateway='paystack' AND status='verified'
        AND (subscription_id=s.id OR created_at>=s.created_at-INTERVAL '5 minutes')
       ORDER BY verified_at DESC NULLS LAST,created_at DESC LIMIT 1
      ) pay ON TRUE
      WHERE s.status='active'
      ORDER BY s.id,pay.verified_at DESC NULLS LAST
     )
     SELECT COALESCE(SUM(amount_ngn),0) AS total_revenue,COUNT(*)::int AS successful_payments,
      COALESCE(SUM(amount_ngn) FILTER (WHERE verified_at >= date_trunc('month',NOW())),0) AS this_month
     FROM current_paid`),
      pool.query(`SELECT id,'subscription'::text AS type,'New subscription activated'::text AS title,
       COALESCE(NULLIF(customer_email,''),'A customer') || ' subscribed to ' ||
       COALESCE(NULLIF(plan_name,''),'a plan') || ' at ₦' ||
       to_char(amount_ngn,'FM999,999,999,990.00') || ' · ' || organisation_name AS message,
       created_at,read_at
      FROM poultry_subscription_notifications
      UNION ALL
      SELECT id,type,title,message,created_at,read_at
      FROM poultry_admin_activity_notifications
      ORDER BY created_at DESC LIMIT 100`)
    ]);
        // After 9:00 PM Africa/Lagos, create one alert per active farm/day
    // when a farm with registered batches has no daily record for that date.
    const lagosParts=Object.fromEntries(new Intl.DateTimeFormat('en-GB',{
     timeZone:'Africa/Lagos',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'
    }).formatToParts(new Date()).filter(part=>part.type!=='literal').map(part=>[part.type,part.value]));
    const localRecordDate=lagosParts.year+'-'+lagosParts.month+'-'+lagosParts.day;
    const currentLagosHour=Number(lagosParts.hour);
    // Check the last seven calendar days so an admin who was offline can
    // still see recent missed-record alerts when they next open the dashboard.
    const recordDates=[];
    for(let offset=0;offset<7;offset++){
     if(offset===0&&currentLagosHour<21)continue;
     const date=new Date(Date.UTC(Number(lagosParts.year),Number(lagosParts.month)-1,Number(lagosParts.day)-offset));
     recordDates.push(date.toISOString().slice(0,10));
    }
    if(recordDates.length){
     const farmData=await pool.query(`SELECT f.id AS farm_id,f.name AS farm_name,f.created_at AS farm_created_at,
       o.id AS organisation_id,o.name AS organisation_name,u.email AS customer_email,
       COALESCE(fd.data,legacy.data,'{}'::jsonb) AS data
      FROM poultry_farms f
      JOIN poultry_organisations o ON o.id=f.organisation_id
      LEFT JOIN poultry_users u ON u.id=o.created_by
      LEFT JOIN poultry_farm_data fd ON fd.farm_id=f.id AND fd.organisation_id=o.id
      LEFT JOIN poultry_user_data legacy ON legacy.user_id=o.created_by AND f.is_default=TRUE
      WHERE o.status='active' AND COALESCE(u.is_active,TRUE)=TRUE`);
     for(const farm of farmData.rows){
      const data=farm.data&&typeof farm.data==='object'?farm.data:{};
      const batches=Array.isArray(data.batches)?data.batches:[];
      const logs=Array.isArray(data.logs)?data.logs:[];
      if(!batches.length)continue;
      const firstBatchDate=batches.map(batch=>String(batch?.date||'').slice(0,10)).filter(value=>/^\\d{4}-\\d{2}-\\d{2}$/.test(value)).sort()[0]
       ||String(farm.farm_created_at||'').slice(0,10);
      for(const recordDate of recordDates){
       if(firstBatchDate&&recordDate<firstBatchDate)continue;
       if(logs.some(record=>String(record?.date||'').slice(0,10)===recordDate))continue;
       await pool.query(`INSERT INTO poultry_admin_activity_notifications(event_key,type,title,message,organisation_id,farm_id)
        VALUES($1,'missing_daily_record',$2,$3,$4,$5) ON CONFLICT(event_key) DO NOTHING`,[
        'missing-daily-record:'+farm.farm_id+':'+recordDate,
        'Missing daily farm record',
        (farm.customer_email||'A customer')+' has not submitted a daily record for '+farm.farm_name+' ('+farm.organisation_name+') on '+recordDate+'.',
        farm.organisation_id,farm.farm_id
       ]);
      }
     }
    }
return res.status(200).json({accounts,payments:payments.rows,plans:plans.rows,subscriptions:subscriptions.rows,notifications:notifications.rows,notificationUnread:notifications.rows.filter(n=>!n.read_at).length,autoApproveSubscriptions:true,revenue:revenue.rows[0]});
   }
   const orgId=textValue(req.query?.organisationId,80);
   const membership=await pool.query("SELECT role FROM poultry_organisation_members WHERE organisation_id=$1 AND user_id=$2",[orgId,user.id]);
   if(!membership.rowCount)return sendError(res,403,'You are not a member of this organisation.');
   const [plans,subscription,payments]=await Promise.all([
    pool.query("SELECT id,code,name,monthly_price_ngn,discount_price_ngn,discount_label,duration_value,duration_unit,max_items,max_warehouses,features FROM poultry_inventory_plans WHERE is_active=TRUE ORDER BY sort_order,monthly_price_ngn"),
    pool.query(`SELECT s.*,p.name AS plan_name,p.code AS plan_code FROM poultry_subscriptions s JOIN poultry_inventory_plans p ON p.id=s.plan_id WHERE s.organisation_id=$1 AND NOT EXISTS (SELECT 1 FROM poultry_payments pay WHERE pay.subscription_id=s.id AND pay.gateway='demo') ORDER BY CASE WHEN s.status='active' THEN 0 WHEN s.status='pending' THEN 1 ELSE 2 END,s.created_at DESC LIMIT 1`,[orgId]),
    pool.query("SELECT id,subscription_id,gateway,payment_reference,amount_ngn,status,created_at,verified_at FROM poultry_payments WHERE organisation_id=$1 AND gateway='paystack' ORDER BY created_at DESC LIMIT 30",[orgId])
   ]);
   const currentSubscription=subscription.rows[0]||null;
   // Notify at a predictable lead time for each billing period:
   // weekly: 2 days; monthly: 5 days; yearly: 1 calendar month.
   // Short TEST plans use a 1-5 minute warning window; hour/day plans use
   // one hour/one day respectively. The same threshold drives the banner.
   const expiryLeadInterval = `CASE lower(COALESCE(s.billing_interval,'monthly'))
     WHEN 'weekly' THEN INTERVAL '2 days'
     WHEN 'week' THEN INTERVAL '2 days'
     WHEN 'weeks' THEN INTERVAL '2 days'
     WHEN 'monthly' THEN INTERVAL '5 days'
     WHEN 'month' THEN INTERVAL '5 days'
     WHEN 'months' THEN INTERVAL '5 days'
     WHEN 'yearly' THEN INTERVAL '1 month'
     WHEN 'year' THEN INTERVAL '1 month'
     WHEN 'years' THEN INTERVAL '1 month'
     WHEN 'minutes' THEN CASE WHEN COALESCE(s.billing_duration_value,1)<=1 THEN INTERVAL '1 minute' ELSE INTERVAL '5 minutes' END
     WHEN 'minute' THEN CASE WHEN COALESCE(s.billing_duration_value,1)<=1 THEN INTERVAL '1 minute' ELSE INTERVAL '5 minutes' END
     WHEN 'hours' THEN INTERVAL '1 hour'
     WHEN 'hour' THEN INTERVAL '1 hour'
     WHEN 'days' THEN INTERVAL '1 day'
     WHEN 'day' THEN INTERVAL '1 day'
     ELSE INTERVAL '5 days' END`;
   await pool.query(`INSERT INTO poultry_customer_subscription_notifications
    (organisation_id,subscription_id,type,title,message)
    SELECT s.organisation_id,s.id,'expiring','Subscription expiring soon',
     'Your '||p.name||' subscription expires in '||
     CASE
      WHEN EXTRACT(EPOCH FROM (s.current_period_ends_at-NOW()))>=86400 THEN CEIL(EXTRACT(EPOCH FROM (s.current_period_ends_at-NOW()))/86400)::int||' day(s)'
      WHEN EXTRACT(EPOCH FROM (s.current_period_ends_at-NOW()))>=3600 THEN CEIL(EXTRACT(EPOCH FROM (s.current_period_ends_at-NOW()))/3600)::int||' hour(s)'
      WHEN EXTRACT(EPOCH FROM (s.current_period_ends_at-NOW()))>=60 THEN CEIL(EXTRACT(EPOCH FROM (s.current_period_ends_at-NOW()))/60)::int||' minute(s)'
      ELSE GREATEST(1,CEIL(EXTRACT(EPOCH FROM (s.current_period_ends_at-NOW()))))::int||' second(s)'
     END||'. Renew before it expires to keep your premium access. Expiry: '||
     to_char(s.current_period_ends_at AT TIME ZONE 'UTC','DD Mon YYYY HH24:MI')||' UTC.'
    FROM poultry_subscriptions s JOIN poultry_inventory_plans p ON p.id=s.plan_id
    WHERE s.organisation_id=$1 AND s.status='active' AND s.current_period_ends_at>NOW()
     AND s.current_period_ends_at<=NOW()+(${expiryLeadInterval})
    ON CONFLICT(subscription_id,type) DO NOTHING`,[orgId]);
   await pool.query(`INSERT INTO poultry_customer_subscription_notifications
    (organisation_id,subscription_id,type,title,message)
    SELECT s.organisation_id,s.id,'expired','Subscription expired',
     'Your '||p.name||' subscription has expired. Premium features are now restricted. Choose an available plan and complete Paystack payment to restore access.'
    FROM poultry_subscriptions s JOIN poultry_inventory_plans p ON p.id=s.plan_id
    WHERE s.organisation_id=$1 AND s.status='expired'
    ON CONFLICT(subscription_id,type) DO NOTHING`,[orgId]);
   const alertResult=await pool.query(`SELECT s.id,s.status,s.billing_interval,s.billing_duration_value,
      s.current_period_ends_at,p.name AS plan_name,
      EXTRACT(EPOCH FROM (s.current_period_ends_at-NOW()))::int AS remaining_seconds,
      EXTRACT(EPOCH FROM (${expiryLeadInterval}))::int AS lead_seconds
    FROM poultry_subscriptions s JOIN poultry_inventory_plans p ON p.id=s.plan_id
    WHERE s.organisation_id=$1 AND s.status IN ('active','expired')
      AND s.current_period_ends_at IS NOT NULL
    ORDER BY CASE WHEN s.status='active' THEN 0 ELSE 1 END,
      s.current_period_ends_at DESC LIMIT 1`,[orgId]);
   const alertRow=alertResult.rows[0]||null;
   let expiryAlert=null;
   if(alertRow?.status==='expired'){
    expiryAlert={type:'expired',title:'Subscription expired',message:'Your '+alertRow.plan_name+' subscription has expired. Premium features are restricted. Renew your plan to restore access.',subscriptionId:alertRow.id};
   }else if(alertRow?.status==='active'&&Number(alertRow.remaining_seconds)>0&&Number(alertRow.remaining_seconds)<=Number(alertRow.lead_seconds)){
    const seconds=Number(alertRow.remaining_seconds);
    const remaining=seconds>=86400?Math.ceil(seconds/86400)+' day(s)':seconds>=3600?Math.ceil(seconds/3600)+' hour(s)':seconds>=60?Math.ceil(seconds/60)+' minute(s)':Math.max(1,seconds)+' second(s)';
    expiryAlert={type:'expiring',title:'Subscription expiring soon',message:'Your '+alertRow.plan_name+' subscription expires in '+remaining+'. Renew now to avoid interruption.',subscriptionId:alertRow.id,remainingSeconds:seconds,expiresAt:alertRow.current_period_ends_at};
   }
   const customerNotifications=await pool.query(`SELECT id,type,title,message,created_at,read_at
    FROM poultry_customer_subscription_notifications WHERE organisation_id=$1
    ORDER BY created_at DESC LIMIT 30`,[orgId]);
   return res.status(200).json({accounts,plans:plans.rows,subscription:currentSubscription,payments:payments.rows,notifications:customerNotifications.rows,notificationUnread:customerNotifications.rows.filter(n=>!n.read_at).length,expiryAlert,role:membership.rows[0].role});
  }
  if(req.method==='PUT'||req.method==='POST')return sendError(res,410,'Manual OPay and Moniepoint subscription payments have been disabled. Please use Paystack checkout.');
  if(req.method==='PATCH'){
   if(req.body?.action==='mark_customer_notifications_read'){
    const orgId=textValue(req.body?.organisationId,80);
    if(!orgId)return sendError(res,400,'Organisation is required.');
    const member=await pool.query('SELECT 1 FROM poultry_organisation_members WHERE organisation_id=$1 AND user_id=$2',[orgId,user.id]);
    if(!member.rowCount)return sendError(res,403,'You are not a member of this organisation.');
    await pool.query('UPDATE poultry_customer_subscription_notifications SET read_at=NOW() WHERE organisation_id=$1 AND read_at IS NULL',[orgId]);
    return res.status(200).json({ok:true});
   }
   if(user.role!=='super_admin')return sendError(res,403,'Only the Super Admin can review subscription payments.');
   if(req.body?.action==='mark_notifications_read'){
    await pool.query("UPDATE poultry_subscription_notifications SET read_at=NOW() WHERE read_at IS NULL");
    await pool.query('UPDATE poultry_admin_activity_notifications SET read_at=NOW() WHERE read_at IS NULL');
    return res.status(200).json({ok:true});
   }
   if(req.body?.action==='auto_approve_subscriptions'){
    // Automatic approval is mandatory for Paystack-verified successful payments.
    // Ignore attempts to disable it; the payment verifier independently confirms success.
    await pool.query("INSERT INTO poultry_site_settings(setting_key,setting_value) VALUES('autoApproveSubscriptions','true'::jsonb) ON CONFLICT(setting_key) DO UPDATE SET setting_value='true'::jsonb,updated_at=NOW()");
    return res.status(200).json({ok:true,autoApproveSubscriptions:true,activatedCount:0});
   }
   if(req.body?.action==='payment_delete'){
    const paymentId=textValue(req.body?.paymentId,80);
    if(!paymentId)return sendError(res,400,'Choose a payment submission to delete.');
    const client=await pool.connect();
    try{
     await client.query('BEGIN');
     const found=await client.query('SELECT id,status FROM poultry_payments WHERE id=$1 FOR UPDATE',[paymentId]);
     if(!found.rowCount){await client.query('ROLLBACK');return sendError(res,404,'Payment submission not found.');}
     if(found.rows[0].status==='verified'){
      await client.query('ROLLBACK');
      return sendError(res,409,'Verified payment history is protected and cannot be deleted.');
     }
     await client.query('DELETE FROM poultry_payments WHERE id=$1',[paymentId]);
     await client.query('COMMIT');
     return res.status(200).json({ok:true,deleted:true});
    }catch(e){await client.query('ROLLBACK');throw e;}finally{client.release();}
   }
   if(req.body?.action==='subscription_reset'){
    const subscriptionId=textValue(req.body?.subscriptionId,80);
    if(!subscriptionId)return sendError(res,400,'Choose a customer subscription to reset.');
    const client=await pool.connect();
    try{
     await client.query('BEGIN');
     const found=await client.query('SELECT id,organisation_id FROM poultry_subscriptions WHERE id=$1 FOR UPDATE',[subscriptionId]);
     if(!found.rowCount){await client.query('ROLLBACK');return sendError(res,404,'Customer subscription not found.');}
     const paid=await client.query("SELECT 1 FROM poultry_payments WHERE subscription_id=$1 AND gateway='paystack' AND status='verified' LIMIT 1",[subscriptionId]);
     if(paid.rowCount){await client.query('ROLLBACK');return sendError(res,409,'This subscription has a verified Paystack payment. Its paid access cannot be reset while keeping the payment record. Use Delete access if you intentionally want to remove the subscription access.');}
     const changed=await client.query("UPDATE poultry_subscriptions SET status='pending',starts_at=NULL,current_period_ends_at=NULL,next_billing_at=NULL,updated_at=NOW() WHERE id=$1 RETURNING id,status,starts_at,current_period_ends_at",[subscriptionId]);
     await client.query('COMMIT');
     return res.status(200).json({ok:true,subscription:changed.rows[0]});
    }catch(e){await client.query('ROLLBACK');throw e;}finally{client.release();}
   }
   if(req.body?.action==='subscription_delete'){
    const subscriptionId=textValue(req.body?.subscriptionId,80);
    if(!subscriptionId)return sendError(res,400,'Choose a customer subscription to delete.');
    const client=await pool.connect();
    try{
     await client.query('BEGIN');
     const found=await client.query('SELECT id FROM poultry_subscriptions WHERE id=$1 FOR UPDATE',[subscriptionId]);
     if(!found.rowCount){await client.query('ROLLBACK');return sendError(res,404,'Customer subscription not found.');}
     // Keep payment/audit history; the FK sets its subscription_id to NULL.
     await client.query('DELETE FROM poultry_subscriptions WHERE id=$1',[subscriptionId]);
     await client.query('COMMIT');
     return res.status(200).json({ok:true,deleted:true});
    }catch(e){await client.query('ROLLBACK');throw e;}finally{client.release();}
   }
   if(req.body?.action==='subscription_status'){
    const subscriptionId=textValue(req.body?.subscriptionId,80),status=textValue(req.body?.status,20);
    if(!subscriptionId||!['active','suspended'].includes(status))return sendError(res,400,'Choose a subscription and set it to active or suspended.');
    if(status==='active'){
     const paid=await pool.query("SELECT 1 FROM poultry_payments WHERE subscription_id=$1 AND gateway='paystack' AND status='verified' LIMIT 1",[subscriptionId]);
     if(!paid.rowCount)return sendError(res,409,'Cannot activate this subscription: Paystack has not verified a successful payment. Failed, abandoned or unpaid checkouts never grant access.');
    }
    const changed=await pool.query(`UPDATE poultry_subscriptions SET status=$1,starts_at=CASE WHEN $1='active' THEN COALESCE(starts_at,NOW()) ELSE starts_at END,current_period_ends_at=CASE WHEN $1='active' AND (current_period_ends_at IS NULL OR current_period_ends_at<=NOW()) THEN NOW() + (billing_duration_value::text || ' ' || billing_interval)::interval ELSE current_period_ends_at END,next_billing_at=CASE WHEN $1='active' AND (next_billing_at IS NULL OR next_billing_at<=NOW()) THEN NOW() + (billing_duration_value::text || ' ' || billing_interval)::interval ELSE next_billing_at END,updated_at=NOW() WHERE id=$2 RETURNING id,status,current_period_ends_at`,[status,subscriptionId]);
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
    // Paystack is the only supported subscription gateway. Never allow legacy
    // OPay, Moniepoint, demo, or other pending records to be manually approved.
    if(payment.gateway!=='paystack'){
     await client.query('ROLLBACK');
     return sendError(res,409,'Only Paystack payments are accepted. Legacy or manual payment records cannot grant subscription access.');
    }
    // Provider verification is authoritative. A pending/failed/abandoned
    // checkout cannot be approved, and a verified successful payment cannot
    // be manually rejected or downgraded by this review endpoint.
    if(payment.status!=='verified'){
     await client.query('ROLLBACK');
     return sendError(res,409,'Paystack has not verified a successful payment. Pending, failed or abandoned checkouts cannot grant access.');
    }
    if(decision!=='approve'){
     await client.query('ROLLBACK');
     return sendError(res,409,'A verified successful Paystack payment cannot be rejected manually.');
    }
    await client.query("UPDATE poultry_subscriptions SET status='cancelled',updated_at=NOW() WHERE organisation_id=$1 AND status='active' AND id<>$2",[payment.organisation_id,payment.subscription_id]);
    await client.query(`UPDATE poultry_subscriptions SET status='active',starts_at=COALESCE(starts_at,NOW()),current_period_ends_at=CASE WHEN current_period_ends_at IS NULL OR current_period_ends_at<=NOW() THEN ${periodEndSql} ELSE current_period_ends_at END,next_billing_at=CASE WHEN next_billing_at IS NULL OR next_billing_at<=NOW() THEN ${periodEndSql} ELSE next_billing_at END,updated_at=NOW() WHERE id=$1 AND status IN ('pending','suspended')`,[payment.subscription_id]);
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
