import {db,ensureSchema} from '../_lib/db.js';
import {sendPushToRole,sendPushToUsers} from '../_lib/push.js';

const json=(res,status,data)=>res.status(status).json(data);
export default async function handler(req,res){
  try{
    const secret=process.env.CRON_SECRET||'';
    const authorization=String(req.headers.authorization||'');
    if(!secret||authorization!=='Bearer '+secret)return json(res,401,{error:'Unauthorized scheduled notification job.'});
    await ensureSchema();
    const pool=db();
    // Subscription warnings are generated centrally so customers receive them
    // even when neither their account nor the Super Admin dashboard is open.
    const lead=`CASE lower(COALESCE(s.billing_interval,'monthly'))
      WHEN 'weekly' THEN INTERVAL '2 days' WHEN 'week' THEN INTERVAL '2 days' WHEN 'weeks' THEN INTERVAL '2 days'
      WHEN 'monthly' THEN INTERVAL '5 days' WHEN 'month' THEN INTERVAL '5 days' WHEN 'months' THEN INTERVAL '5 days'
      WHEN 'yearly' THEN INTERVAL '1 month' WHEN 'year' THEN INTERVAL '1 month' WHEN 'years' THEN INTERVAL '1 month'
      WHEN 'minutes' THEN CASE WHEN COALESCE(s.billing_duration_value,1)<=1 THEN INTERVAL '1 minute' ELSE INTERVAL '5 minutes' END
      WHEN 'minute' THEN CASE WHEN COALESCE(s.billing_duration_value,1)<=1 THEN INTERVAL '1 minute' ELSE INTERVAL '5 minutes' END
      WHEN 'hours' THEN INTERVAL '1 hour' WHEN 'hour' THEN INTERVAL '1 hour'
      WHEN 'days' THEN INTERVAL '1 day' WHEN 'day' THEN INTERVAL '1 day' ELSE INTERVAL '5 days' END`;
    await pool.query("UPDATE poultry_subscriptions SET status='expired',updated_at=NOW() WHERE status='active' AND current_period_ends_at IS NOT NULL AND current_period_ends_at<=NOW()");
    await pool.query(`INSERT INTO poultry_customer_subscription_notifications(organisation_id,subscription_id,type,title,message)
      SELECT s.organisation_id,s.id,'expiring','Subscription expiring soon',
       'Your '||p.name||' subscription is approaching its expiry date. Renew before it expires to keep your premium access. Expiry: '||
       to_char(s.current_period_ends_at AT TIME ZONE 'UTC','DD Mon YYYY HH24:MI')||' UTC.'
      FROM poultry_subscriptions s JOIN poultry_inventory_plans p ON p.id=s.plan_id
      WHERE s.status='active' AND s.current_period_ends_at>NOW() AND s.current_period_ends_at<=NOW()+(${lead})
      ON CONFLICT(subscription_id,type) DO NOTHING`);
    await pool.query(`INSERT INTO poultry_customer_subscription_notifications(organisation_id,subscription_id,type,title,message)
      SELECT s.organisation_id,s.id,'expired','Subscription expired',
       'Your '||p.name||' subscription has expired. Premium features are restricted. Choose an available plan and complete Paystack payment to restore access.'
      FROM poultry_subscriptions s JOIN poultry_inventory_plans p ON p.id=s.plan_id
      WHERE s.status='expired' ON CONFLICT(subscription_id,type) DO NOTHING`);

    // Check today's and the previous six calendar days after 9 PM Nigeria time.
    const parts=Object.fromEntries(new Intl.DateTimeFormat('en-GB',{timeZone:'Africa/Lagos',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',hourCycle:'h23'}).formatToParts(new Date()).filter(x=>x.type!=='literal').map(x=>[x.type,x.value]));
    const dates=[];
    for(let offset=0;offset<7;offset++){
      if(offset===0&&Number(parts.hour)<21)continue;
      dates.push(new Date(Date.UTC(Number(parts.year),Number(parts.month)-1,Number(parts.day)-offset)).toISOString().slice(0,10));
    }
    if(dates.length){
      const farms=await pool.query(`SELECT f.id AS farm_id,f.name AS farm_name,f.created_at AS farm_created_at,o.id AS organisation_id,o.name AS organisation_name,u.email AS customer_email,COALESCE(fd.data,legacy.data,'{}'::jsonb) AS data
        FROM poultry_farms f JOIN poultry_organisations o ON o.id=f.organisation_id
        LEFT JOIN poultry_users u ON u.id=o.created_by
        LEFT JOIN poultry_farm_data fd ON fd.farm_id=f.id AND fd.organisation_id=o.id
        LEFT JOIN poultry_user_data legacy ON legacy.user_id=o.created_by AND f.is_default=TRUE
        WHERE o.status='active' AND COALESCE(u.is_active,TRUE)=TRUE`);
      for(const farm of farms.rows){
        const data=farm.data&&typeof farm.data==='object'?farm.data:{};
        const batches=Array.isArray(data.batches)?data.batches:[];
        const logs=Array.isArray(data.logs)?data.logs:[];
        if(!batches.length)continue;
        const batchDates=batches.map(batch=>String(batch?.date||'').slice(0,10)).filter(value=>/^\d{4}-\d{2}-\d{2}$/.test(value));
        const firstDate=batchDates.sort()[0]||String(farm.farm_created_at||'').slice(0,10);
        for(const date of dates){
          if(firstDate&&date<firstDate)continue;
          if(logs.some(record=>String(record?.date||'').slice(0,10)===date))continue;
          await pool.query(`INSERT INTO poultry_admin_activity_notifications(event_key,type,title,message,organisation_id,farm_id)
            VALUES($1,'missing_daily_record','Missing daily farm record',$2,$3,$4) ON CONFLICT(event_key) DO NOTHING`,
            ['missing-daily-record:'+farm.farm_id+':'+date,(farm.customer_email||'A customer')+' has not submitted a daily record for '+farm.farm_name+' ('+farm.organisation_name+') on '+date+'.',farm.organisation_id,farm.farm_id]);
        }
      }
    }

    let adminPushes=0,customerPushes=0;
    const adminEvents=await pool.query(`SELECT 'subscription:'||id::text AS event_key,'New subscription activated' AS title,
      COALESCE(NULLIF(customer_email,''),'A customer')||' successfully subscribed to '||COALESCE(NULLIF(plan_name,''),'a plan')||'.' AS message
      FROM poultry_subscription_notifications WHERE created_at>=NOW()-INTERVAL '7 days'
      UNION ALL SELECT 'activity:'||event_key,title,message FROM poultry_admin_activity_notifications WHERE created_at>=NOW()-INTERVAL '7 days'`);
    for(const event of adminEvents.rows){
      const result=await sendPushToRole(pool,'super_admin',{title:event.title,body:event.message,url:'/?notifications=1#app',tag:event.event_key},'admin:'+event.event_key);
      adminPushes+=result.sent||0;
    }
    const customerEvents=await pool.query(`SELECT c.id,c.organisation_id,c.type,c.title,c.message,m.user_id
      FROM poultry_customer_subscription_notifications c
      JOIN poultry_organisation_members m ON m.organisation_id=c.organisation_id
      WHERE c.created_at>=NOW()-INTERVAL '7 days'`);
    for(const event of customerEvents.rows){
      const result=await sendPushToUsers(pool,[event.user_id],{title:event.title,body:event.message,url:'/?notifications=1#app',tag:'customer:'+event.id},'customer:'+event.id);
      customerPushes+=result.sent||0;
    }
    return json(res,200,{ok:true,adminPushes,customerPushes,missingRecordDatesChecked:dates.length});
  }catch(error){console.error('Scheduled notification dispatch failed:',error);return json(res,500,{error:'Scheduled notification dispatch failed.'});}
}
