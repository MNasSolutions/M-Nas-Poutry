import crypto from 'node:crypto';
import {db,ensureSchema} from '../_lib/db.js';
import {getSession,sendError} from '../_lib/session.js';
import {sendPushToRole,sendPushToUsers} from '../_lib/push.js';

const text=v=>String(v??'').trim();
const periodEndSql="NOW() + (billing_duration_value::text || ' ' || billing_interval)::interval";
const json=(res,status,data)=>res.status(status).json(data);

async function activateVerifiedPayment(pool,reference,verified,expectedMode){
  // Production must never grant access from a test-mode transaction.
  if(process.env.VERCEL_ENV==='production'&&expectedMode!=='live')return {ignored:true,wrongMode:true};
  if(verified.status!=='success'||verified.currency!=='NGN'||verified.reference!==reference||verified.domain!==expectedMode) return {ignored:true};
  const client=await pool.connect();
  try{
    await client.query('BEGIN');
    const found=await client.query("SELECT * FROM poultry_payments WHERE payment_reference=$1 AND gateway='paystack' FOR UPDATE",[reference]);
    if(!found.rowCount){await client.query('ROLLBACK');return {ignored:true};}
    const payment=found.rows[0];
    if(payment.status!=='pending'){await client.query('ROLLBACK');return {ignored:true,alreadyProcessed:payment.status==='verified'};}
    const recordedMode=payment.gateway_response?.mode||payment.gateway_response?.verifiedMode;
    if(recordedMode&&recordedMode!==expectedMode){await client.query('ROLLBACK');return {ignored:true};}
    const expected=Math.round(Number(payment.amount_ngn)*100);
    // Paystack's "amount" can include the customer-facing processing fee,
    // while "requested_amount" is the merchant's original checkout amount.
    // Match the subscription price against requested_amount when supplied.
    const requestedAmount=Number(verified.requested_amount);
    const amountToMatch=Number.isFinite(requestedAmount)&&requestedAmount>0?requestedAmount:Number(verified.amount);
    if(amountToMatch!==expected){if(payment.status==='pending'){await client.query("UPDATE poultry_payments SET status='failed',gateway_response=COALESCE(gateway_response,'{}'::jsonb)||$2::jsonb WHERE id=$1",[payment.id,JSON.stringify({verificationError:'Amount mismatch',expectedAmount:expected,receivedAmount:verified.amount,requestedAmount:verified.requested_amount??null})]);await client.query('COMMIT');}else{await client.query('ROLLBACK');}return {amountMismatch:true,expectedAmount:expected,receivedAmount:verified.amount,requestedAmount:verified.requested_amount??null};}
    // Paystack success is always auto-approved after server-side verification.
    const activated=await client.query(`UPDATE poultry_subscriptions SET status='active',starts_at=COALESCE(starts_at,NOW()),current_period_ends_at=CASE WHEN current_period_ends_at IS NULL OR current_period_ends_at<=NOW() THEN ${periodEndSql} ELSE current_period_ends_at END,next_billing_at=CASE WHEN next_billing_at IS NULL OR next_billing_at<=NOW() THEN ${periodEndSql} ELSE next_billing_at END,updated_at=NOW() WHERE id=$1 AND organisation_id=$2 AND status='pending' RETURNING id`,[payment.subscription_id,payment.organisation_id]);
    if(!activated.rowCount){await client.query('ROLLBACK');return {ignored:true};}
    await client.query("UPDATE poultry_payments SET status='verified',verified_at=COALESCE(verified_at,NOW()),gateway_response=COALESCE(gateway_response,'{}'::jsonb)||$2::jsonb WHERE id=$1",[payment.id,JSON.stringify({verifiedChannel:verified.channel,verifiedAt:verified.paid_at,providerStatus:verified.status,verifiedMode:expectedMode,verifiedAmountKobo:Number(verified.amount),requestedAmountKobo:Number.isFinite(requestedAmount)&&requestedAmount>0?requestedAmount:null,currency:verified.currency,recoveredFromPreviousStatus:payment.status})]);
    await client.query("UPDATE poultry_subscriptions SET status='cancelled',updated_at=NOW() WHERE organisation_id=$1 AND status='active' AND id<>$2",[payment.organisation_id,payment.subscription_id]);
    await client.query(`INSERT INTO poultry_subscription_notifications(payment_id,customer_email,organisation_name,plan_name,amount_ngn)
      SELECT pay.id,COALESCE(u.email,''),o.name,COALESCE(plan.name,'Subscription plan'),pay.amount_ngn
      FROM poultry_payments pay
      JOIN poultry_organisations o ON o.id=pay.organisation_id
      LEFT JOIN poultry_users u ON u.id=o.created_by
      LEFT JOIN poultry_subscriptions sub ON sub.id=pay.subscription_id
      LEFT JOIN poultry_inventory_plans plan ON plan.id=sub.plan_id
      WHERE pay.id=$1 AND pay.status='verified'
      ON CONFLICT(payment_id) DO NOTHING`,[payment.id]);
    await client.query('COMMIT');
    try{
      const notice=await pool.query(`SELECT n.id,n.customer_email,n.organisation_name,n.plan_name
        FROM poultry_subscription_notifications n
        WHERE n.payment_id=$1 LIMIT 1`,[payment.id]);
      if(notice.rowCount){
        const item=notice.rows[0];
        const adminBody=(item.customer_email||'A customer')+' successfully subscribed to '+(item.plan_name||'a plan')+'.';
        const eventKey='subscription:'+payment.id;
        await sendPushToRole(pool,'super_admin',{title:'New subscription activated',body:adminBody,url:'/?notifications=1#app',tag:eventKey},'admin:'+eventKey);
        const members=await pool.query('SELECT user_id FROM poultry_organisation_members WHERE organisation_id=$1',[payment.organisation_id]);
        await sendPushToUsers(pool,members.rows.map(row=>row.user_id),{title:'Subscription activated',body:'Your '+(item.plan_name||'subscription plan')+' is now active. Thank you for subscribing.',url:'/?notifications=1#app',tag:'customer-payment:'+payment.id},'customer-payment:'+payment.id);
      }
    }catch(pushError){console.warn('Verified-payment push notification could not be sent:',pushError.message);}
    return {activated:true,alreadyProcessed:payment.status==='verified'};
  }catch(e){await client.query('ROLLBACK');throw e;}finally{client.release();}
}


async function markUnpaidPayment(pool,reference,verified){
  const status=String(verified?.status||'').toLowerCase();
  if(!['failed','abandoned','timeout','reversed'].includes(status))return false;
  const client=await pool.connect();
  try{
    await client.query('BEGIN');
    const found=await client.query("SELECT id,subscription_id,status FROM poultry_payments WHERE payment_reference=$1 AND gateway='paystack' FOR UPDATE",[reference]);
    if(!found.rowCount){await client.query('ROLLBACK');return false;}
    const payment=found.rows[0];
    if(payment.status==='pending'){
      await client.query("UPDATE poultry_payments SET status='failed',gateway_response=COALESCE(gateway_response,'{}'::jsonb)||$2::jsonb WHERE id=$1",[payment.id,JSON.stringify({verificationStatus:status,verificationMessage:verified.gateway_response||verified.message||null,closedAfterVerification:true})]);
      await client.query("UPDATE poultry_subscriptions SET status='cancelled',updated_at=NOW() WHERE id=$1 AND status='pending'",[payment.subscription_id]);
    }
    await client.query('COMMIT');
    return true;
  }catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
}

function secretForMode(mode){
  const key=mode==='live'?'PAYSTACK_LIVE_SECRET_KEY':'PAYSTACK_TEST_SECRET_KEY';
  const legacy=process.env.PAYSTACK_SECRET_KEY||'';
  const secret=process.env[key]||(legacy.startsWith(mode==='live'?'sk_live_':'sk_test_')?legacy:'');
  if(!secret)throw new Error(key+' is not configured in Vercel.');
  if(!secret.startsWith(mode==='live'?'sk_live_':'sk_test_'))throw new Error('The configured '+mode+' Paystack secret key has the wrong key prefix.');
  return secret;
}
async function currentMode(pool){
  // Production defaults to LIVE, but the Super Admin may explicitly select TEST.
  // Test transactions in Production are never allowed to activate subscriptions.
  const result=await pool.query("SELECT setting_value FROM poultry_site_settings WHERE setting_key='paystackMode'");
  const value=result.rows[0]?.setting_value;
  if(value==='live'||value==='"live"')return 'live';
  if(value==='test'||value==='"test"')return 'test';
  return process.env.VERCEL_ENV==='production'?'live':'test';
}
async function verifyWithPaystack(reference,mode='test'){
  const secret=secretForMode(mode);
  const response=await fetch('https://api.paystack.co/transaction/verify/'+encodeURIComponent(reference),{headers:{Authorization:'Bearer '+secret},signal:AbortSignal.timeout(12000)});
  const result=await response.json();
  if(!response.ok||!result.status||!result.data)throw new Error(result.message||'Paystack could not verify this transaction.');
  return result.data;
}

async function refreshVerifiedPaystackAmounts(pool){
  // Backfill the original Paystack charge (including customer fees) for existing
  // active subscriptions. This runs only while the stored provider amount is missing.
  const result=await pool.query(`SELECT pay.id,pay.payment_reference,pay.amount_ngn,pay.gateway_response
    FROM poultry_subscriptions sub
    JOIN LATERAL (
      SELECT p.id,p.payment_reference,p.amount_ngn,p.gateway_response
      FROM poultry_payments p
      WHERE p.organisation_id=sub.organisation_id AND p.gateway='paystack' AND p.status='verified'
       AND (p.subscription_id=sub.id OR p.created_at>=sub.created_at-INTERVAL '5 minutes')
      ORDER BY p.verified_at DESC NULLS LAST,p.created_at DESC LIMIT 1
    ) pay ON TRUE
    WHERE sub.status='active'
      AND NOT (COALESCE(pay.gateway_response,'{}'::jsonb) ? 'verifiedAmountKobo')
    LIMIT 30`);
  for(const payment of result.rows){
    try{
      const recorded=payment.gateway_response?.verifiedMode||payment.gateway_response?.mode;
      const mode=process.env.VERCEL_ENV==='production'?'live':(recorded==='live'?'live':recorded==='test'?'test':await currentMode(pool));
      const verified=await verifyWithPaystack(payment.payment_reference,mode);
      if(verified.status!=='success'||verified.currency!=='NGN'||verified.reference!==payment.payment_reference||verified.domain!==mode)continue;
      const expected=Math.round(Number(payment.amount_ngn)*100);
      const requested=Number(verified.requested_amount);
      const matched=Number.isFinite(requested)&&requested>0?requested:Number(verified.amount);
      if(matched!==expected)continue;
      await pool.query(`UPDATE poultry_payments
        SET gateway_response=COALESCE(gateway_response,'{}'::jsonb)||$2::jsonb,
            verified_at=COALESCE(verified_at,NOW())
        WHERE id=$1 AND status='verified'`,[payment.id,JSON.stringify({
          verifiedAmountKobo:Number(verified.amount),
          requestedAmountKobo:Number.isFinite(requested)&&requested>0?requested:null,
          currency:verified.currency,verifiedMode:mode,providerStatus:verified.status,
          providerPaidAt:verified.paid_at||null
        })]);
    }catch(error){
      console.warn('Could not refresh verified Paystack amount:',payment.payment_reference,error.message);
    }
  }
}

function webhookSecretsForMode(mode){
  const prefix=mode==='live'?'PAYSTACK_LIVE':'PAYSTACK_TEST';
  return [
    process.env[prefix+'_WEBHOOK_SECRET']||'',
    process.env[prefix+'_WEBHOOK_SECRET_PREVIOUS']||''
  ].filter(Boolean);
}

function validWebhook(req){
  const rawValue=req.rawBody??req.bodyRaw??(Buffer.isBuffer(req.body)?req.body:null);
  if(!rawValue)return false;
  const raw=Buffer.isBuffer(rawValue)?rawValue:Buffer.from(String(rawValue),'utf8');
  const headers=req.headers||{};
  const modern=String(headers['paystack-signature']||headers['Paystack-Signature']||'').trim();

  // Prefer Paystack's timestamped signing secret whenever that header is present.
  // Never fall back to the legacy header if a modern signature was supplied but invalid.
  if(modern){
    const parts=modern.split(',').map(part=>part.trim());
    const timestampPart=parts.find(part=>part.startsWith('t='));
    const timestamp=Number(timestampPart?.slice(2));
    if(!Number.isInteger(timestamp)||Math.abs(Math.floor(Date.now()/1000)-timestamp)>300)return false;
    const signatures=parts.filter(part=>part.startsWith('v1=')).map(part=>part.slice(3));
    if(!signatures.length)return false;
    for(const mode of ['test','live']){
      for(const secret of webhookSecretsForMode(mode)){
        try{
          const expected=crypto.createHmac('sha512',secret).update(String(timestamp)+'.').update(raw).digest();
          for(const item of signatures){
            const separator=item.indexOf(':');
            const supplied=separator>=0?item.slice(separator+1):item;
            if(!/^[a-f0-9]{128}$/i.test(supplied))continue;
            if(crypto.timingSafeEqual(expected,Buffer.from(supplied,'hex')))return mode;
          }
        }catch{}
      }
    }
    return false;
  }

  // Backward compatibility: Paystack sends this legacy header while the API
  // secret key remains enabled. Keep it until the new signing secret is active.
  const signature=String(headers['x-paystack-signature']||'');
  if(!/^[a-f0-9]{128}$/i.test(signature))return false;
  for(const mode of ['test','live']){
    try{
      const secret=secretForMode(mode);
      const expected=crypto.createHmac('sha512',secret).update(raw).digest();
      if(crypto.timingSafeEqual(expected,Buffer.from(signature,'hex')))return mode;
    }catch{}
  }
  return false;
}

export default async function handler(req,res){
  try{
    await ensureSchema();
    const pool=db();
    if(req.method==='POST'&&req.query?.action==='webhook'){
      const webhookMode=validWebhook(req);
      if(!webhookMode)return json(res,401,{error:'Invalid Paystack webhook signature.'});
      const raw=req.rawBody??req.bodyRaw??(Buffer.isBuffer(req.body)?req.body:null);
      const event=Buffer.isBuffer(raw)?JSON.parse(raw.toString('utf8')):typeof raw==='string'?JSON.parse(raw):req.body;
      if(event?.event==='charge.success'&&event?.data?.reference){
        const data=await verifyWithPaystack(event.data.reference,webhookMode);
        await activateVerifiedPayment(pool,event.data.reference,data,webhookMode);
      }
      return json(res,200,{received:true});
    }
    if(req.method==='GET'&&!req.query?.reference){
      const user=await getSession(req);
      if(!user)return sendError(res,401,'Please sign in.');
      if(user.role!=='super_admin')return sendError(res,403,'Only the Super Admin can view payment mode settings.');
      const mode=await currentMode(pool);
      await refreshVerifiedPaystackAmounts(pool);
      let testConfigured=false,liveConfigured=false,testKeyError=null,liveKeyError=null;
      try{secretForMode('test');testConfigured=true;}catch(e){testKeyError=e.message;}
      try{secretForMode('live');liveConfigured=true;}catch(e){liveKeyError=e.message;}
      res.setHeader('Cache-Control','no-store, max-age=0');
      return json(res,200,{mode,testConfigured,liveConfigured,testKeyError,liveKeyError,productionLocked:false,productionEnvironment:process.env.VERCEL_ENV==='production',checkoutModeLabel:mode==='live'?'LIVE — real customer payments':'TEST — no real customer charges'});
    }
    if(req.method==='PATCH'){
      const user=await getSession(req);
      if(!user)return sendError(res,401,'Please sign in.');
      if(user.role!=='super_admin')return sendError(res,403,'Only the Super Admin can change payment mode.');
      const mode=text(req.body?.mode);
      if(!['test','live'].includes(mode))return sendError(res,400,'Choose Test Mode or Live Mode.');
      // Production may be switched to TEST by the Super Admin. Test transactions
      // remain blocked from subscription activation by activateVerifiedPayment.
      try{secretForMode(mode);}catch(error){return sendError(res,409,error.message);}
      await pool.query("INSERT INTO poultry_site_settings(setting_key,setting_value) VALUES('paystackMode',$1::jsonb) ON CONFLICT(setting_key) DO UPDATE SET setting_value=EXCLUDED.setting_value,updated_at=NOW()",[JSON.stringify(mode)]);
      return json(res,200,{ok:true,mode});
    }
    if(req.method==='POST'){
      const user=await getSession(req);
      if(!user)return sendError(res,401,'Please sign in.');
      if(req.body?.action==='sync_all_pending'){
        if(user.role!=='super_admin')return sendError(res,403,'Only the Super Admin can reconcile all customer payments.');
        const pendingPayments=await pool.query("SELECT pay.payment_reference,pay.gateway_response FROM poultry_payments pay LEFT JOIN poultry_subscriptions sub ON sub.id=pay.subscription_id WHERE pay.gateway='paystack' AND pay.payment_reference IS NOT NULL AND pay.status='pending' ORDER BY pay.created_at DESC LIMIT 25");
        let checked=0,verifiedCount=0,activatedCount=0,failedCount=0;
        for(const item of pendingPayments.rows){
          checked++;
          const reference=text(item.payment_reference);
          if(!/^MNP-[A-F0-9]{32}$/i.test(reference))continue;
          const recordedMode=item.gateway_response?.mode||item.gateway_response?.verifiedMode;
          const modes=['live','test'].filter(mode=>!recordedMode||mode===recordedMode);
          for(const mode of modes){
            try{
              const result=await verifyWithPaystack(reference,mode);
              if(result.reference!==reference||result.domain!==mode)continue;
              if(await markUnpaidPayment(pool,reference,result)){failedCount++;break;}
              if(result.status==='success'){
                verifiedCount++;
                const outcome=await activateVerifiedPayment(pool,reference,result,mode);
                if(outcome.activated||outcome.alreadyProcessed)activatedCount++;
              }
              break;
            }catch(error){
              console.warn('Super Admin Paystack auto-verification failed:',reference,mode,error.message);
            }
          }
        }
        return json(res,200,{ok:true,checked,verifiedCount,activatedCount,failedCount});
      }
      if(req.body?.action==='reconcile_reference'){
        if(user.role!=='super_admin')return sendError(res,403,'Only the Super Admin can reconcile a payment reference.');
        const reference=text(req.body?.reference);
        if(!/^MNP-[A-F0-9]{32}$/i.test(reference))return sendError(res,400,'Enter a valid M Nas Paystack reference.');
        const record=await pool.query("SELECT id,organisation_id,subscription_id,status,amount_ngn,gateway_response FROM poultry_payments WHERE payment_reference=$1 AND gateway='paystack'",[reference]);
        if(!record.rowCount)return sendError(res,404,'No Paystack payment record was found for this reference.');
        const payment=record.rows[0];
        const sub=await pool.query("SELECT id,status,starts_at,current_period_ends_at,organisation_id FROM poultry_subscriptions WHERE id=$1",[payment.subscription_id]);
        const recordedMode=payment.gateway_response?.mode||payment.gateway_response?.verifiedMode;
        let verified=null,verifiedMode=null,lastError=null;
        const modes=['live','test'].filter(candidate=>!recordedMode||candidate===recordedMode);
        for(const candidate of modes){
          try{
            const data=await verifyWithPaystack(reference,candidate);
            if(data.reference===reference&&data.domain===candidate){verified=data;verifiedMode=candidate;break;}
            lastError='Paystack returned a transaction with a different reference or payment mode.';
          }catch(error){lastError=error.message;}
        }
        if(!verified)return json(res,200,{ok:false,reference,paymentStatus:payment.status,subscriptionStatus:sub.rows[0]?.status||'missing',recordedMode:recordedMode||null,verificationError:lastError||'Paystack did not confirm this transaction.'});
        if(await markUnpaidPayment(pool,reference,verified))return json(res,200,{ok:false,reference,verified:true,providerStatus:verified.status,paymentStatus:'failed',subscriptionStatus:'cancelled',message:'Payment was not completed. Subscription access was not granted.'});
        const outcome=await activateVerifiedPayment(pool,reference,verified,verifiedMode);
        const refreshed=await pool.query("SELECT status,starts_at,current_period_ends_at FROM poultry_subscriptions WHERE id=$1",[payment.subscription_id]);
        const paymentRefreshed=await pool.query("SELECT status FROM poultry_payments WHERE id=$1",[payment.id]);
        return json(res,200,{ok:!!refreshed.rows[0]&&refreshed.rows[0].status==='active',reference,verified:true,verifiedMode,providerStatus:verified.status,providerCurrency:verified.currency,providerAmount:verified.amount,expectedAmount:Number(payment.amount_ngn)*100,paymentStatus:paymentRefreshed.rows[0]?.status||'missing',subscriptionStatus:refreshed.rows[0]?.status||'missing',startsAt:refreshed.rows[0]?.starts_at||null,validUntil:refreshed.rows[0]?.current_period_ends_at||null,activationOutcome:outcome});
      }
      if(req.body?.action==='sync_pending'){
        const orgId=text(req.body?.organisationId);
        if(!orgId)return sendError(res,400,'Your organisation workspace is missing.');
        const member=await pool.query("SELECT 1 FROM poultry_organisation_members WHERE organisation_id=$1 AND user_id=$2",[orgId,user.id]);
        if(!member.rowCount)return sendError(res,403,'You are not a member of this organisation.');
        const pendingPayments=await pool.query("SELECT payment_reference,gateway_response FROM poultry_payments WHERE organisation_id=$1 AND gateway='paystack' AND status='pending' AND payment_reference IS NOT NULL ORDER BY created_at DESC LIMIT 10",[orgId]);
        let verifiedCount=0,activatedCount=0;
        for(const item of pendingPayments.rows){
          const recordedMode=item.gateway_response?.mode||item.gateway_response?.verifiedMode;
          const modes=['live','test'].filter(mode=>!recordedMode||mode===recordedMode);
          for(const mode of modes){
            try{
              const result=await verifyWithPaystack(item.payment_reference,mode);
              if(result.domain===mode&&await markUnpaidPayment(pool,item.payment_reference,result))break;
              if(result.status==='success'&&result.domain===mode){
                verifiedCount++;
                const outcome=await activateVerifiedPayment(pool,item.payment_reference,result,mode);
                if(outcome.activated)activatedCount++;
                break;
              }
            }catch(error){
              console.warn('Paystack pending-payment reconciliation failed:',item.payment_reference,mode,error.message);
            }
          }
        }
        return json(res,200,{ok:true,checked:pendingPayments.rowCount,verifiedCount,activatedCount});
      }
      const orgId=text(req.body?.organisationId),planId=text(req.body?.planId);
      if(!orgId||!planId)return sendError(res,400,'Choose your organisation and subscription plan.');
      const member=await pool.query("SELECT role FROM poultry_organisation_members WHERE organisation_id=$1 AND user_id=$2",[orgId,user.id]);
      if(!member.rowCount||!['owner','admin'].includes(member.rows[0].role))return sendError(res,403,'Only organisation owners or administrators can purchase a subscription.');
      const plan=await pool.query("SELECT * FROM poultry_inventory_plans WHERE id=$1 AND is_active=TRUE",[planId]);
      if(!plan.rowCount)return sendError(res,404,'This subscription plan is unavailable.');
      // Existing active access remains in place while a plan change is pending.
      // activateVerifiedPayment atomically activates the newly paid plan and
      // cancels the previous active subscription only after Paystack verification.
      const mode=await currentMode(pool);
      const secret=secretForMode(mode);
      const pending=await pool.query(`SELECT s.id AS subscription_id,
          pay.id AS payment_id,pay.gateway,pay.status AS payment_status,
          pay.payment_reference,pay.gateway_response
        FROM poultry_subscriptions s
        LEFT JOIN LATERAL (
          SELECT id,gateway,status,payment_reference,gateway_response
          FROM poultry_payments WHERE subscription_id=s.id
          ORDER BY created_at DESC LIMIT 1
        ) pay ON TRUE
        WHERE s.organisation_id=$1 AND s.status='pending'
        ORDER BY s.created_at DESC LIMIT 1`,[orgId]);
      if(pending.rowCount){
        const old=pending.rows[0];
        // A subscription with no payment row is an orphan left by an interrupted
        // checkout. It is safe to retire because no payment can be verified for it.
        if(!old.payment_id){
          await pool.query("UPDATE poultry_subscriptions SET status='cancelled',updated_at=NOW() WHERE id=$1 AND status='pending'",[old.subscription_id]);
        }else if(old.gateway==='paystack'&&old.payment_status==='pending'){
          const oldMode=old.gateway_response?.mode;
          const oldUrl=old.gateway_response?.authorizationUrl;
          if(oldMode===mode&&oldUrl){
            return json(res,200,{authorizationUrl:oldUrl,reference:old.payment_reference,resumed:true,mode,livePayment:mode==='live'});
          }
          if(oldMode&&old.payment_reference){
            // Production is LIVE-only. Retire stale preview TEST records without
            // calling Paystack's TEST API; production may intentionally have no test key.
            if(oldMode==='test'&&mode==='live'&&process.env.VERCEL_ENV==='production'){
              await pool.query("UPDATE poultry_payments SET status=CASE WHEN status='pending' THEN 'failed' ELSE status END,gateway_response=COALESCE(gateway_response,'{}'::jsonb)||$2::jsonb WHERE id=$1",[old.payment_id,JSON.stringify({testCheckoutRetired:true,retiredWhenStartingLiveCheckout:true,retirementReason:'Production checkout is LIVE-only.'})]);
              await pool.query("UPDATE poultry_subscriptions SET status='cancelled',updated_at=NOW() WHERE id=$1 AND status='pending'",[old.subscription_id]);
            }else{
              const previous=await verifyWithPaystack(old.payment_reference,oldMode);
              if(previous.status==='success'){
                const outcome=await activateVerifiedPayment(pool,old.payment_reference,previous,oldMode);
                if(outcome.activated)return sendError(res,409,'Your previous Paystack payment was successful. Refresh your dashboard to see the activated subscription.');
                return sendError(res,409,'The previous payment belongs to TEST mode and cannot activate a production subscription. Start a new LIVE checkout.');
              }else if(['abandoned','failed','timeout','reversed'].includes(String(previous.status||'').toLowerCase())){
                await pool.query("UPDATE poultry_payments SET status='failed',gateway_response=COALESCE(gateway_response,'{}'::jsonb)||$2::jsonb WHERE id=$1 AND status='pending'",[old.payment_id,JSON.stringify({verificationStatus:previous.status,closedAfterRetry:true})]);
                await pool.query("UPDATE poultry_subscriptions SET status='cancelled',updated_at=NOW() WHERE id=$1 AND status='pending'",[old.subscription_id]);
              }else if(oldMode!==mode){
                return sendError(res,409,'Your previous Paystack payment is still pending in '+oldMode+' mode. It must be resolved before a new Live checkout can start.');
              }else{
                return sendError(res,409,'Your existing Paystack payment is still pending, but its checkout link is missing. Contact the Super Admin to investigate this transaction before paying again.');
              }
            }
          }else{
            return sendError(res,409,'The previous Paystack payment is missing its payment-mode information. Contact the Super Admin before starting another payment.');
          }
        }else if(old.gateway&&old.gateway!=='paystack'){
          return sendError(res,409,'A bank-transfer subscription request is awaiting Super Admin review. It must be approved or rejected before another subscription can be started.');
        }else if(old.payment_status==='verified'){
          return sendError(res,409,'Your previous payment is verified. Refresh your dashboard to see your subscription status.');
        }else{
          return sendError(res,409,'A previous subscription payment needs Super Admin review. Ask the Super Admin to review it before starting another payment.');
        }
      }
      const billingInterval=text(req.body?.billingInterval)||'monthly';
      if(!['weekly','monthly','yearly'].includes(billingInterval))return sendError(res,400,'Choose weekly, monthly or yearly billing.');
      const configuredValue=Number(plan.rows[0].duration_value||1),configuredUnit=String(plan.rows[0].duration_unit||'months');
      if(!Number.isInteger(configuredValue)||configuredValue<1||configuredValue>36500||!['minutes','hours','days','weeks','months','years'].includes(configuredUnit))return sendError(res,400,'The selected plan has an invalid subscription duration.');
      // Short durations remain an internal TEST-mode tool for Super Admin checks;
      // customers only choose weekly, monthly or yearly billing.
      const useShortTestDuration=mode==='test'&&['minutes','hours','days'].includes(configuredUnit);
      const durationValue=useShortTestDuration?configuredValue:1;
      const interval=useShortTestDuration?configuredUnit:billingInterval;
      const baseAmount=Number(plan.rows[0].discount_price_ngn??plan.rows[0].monthly_price_ngn);
      const amount=billingInterval==='weekly'?Math.ceil(baseAmount/4):billingInterval==='yearly'?baseAmount*12:baseAmount;
      if(!Number.isFinite(amount)||amount<=0)return sendError(res,400,'The selected plan has an invalid price.');
      const email=text(user.email).toLowerCase();
      const reference='MNP-'+crypto.randomUUID().replace(/-/g,'').toUpperCase();
      const client=await pool.connect();
      let subscriptionId,paymentId;
      try{
        await client.query('BEGIN');
        const sub=await client.query("INSERT INTO poultry_subscriptions(organisation_id,plan_id,status,billing_interval,billing_duration_value,monthly_price_ngn) VALUES($1,$2,'pending',$3,$4,$5) RETURNING id",[orgId,planId,interval,durationValue,amount]);
        subscriptionId=sub.rows[0].id;
        const payment=await client.query("INSERT INTO poultry_payments(organisation_id,subscription_id,gateway,payment_reference,amount_ngn,status,gateway_response) VALUES($1,$2,'paystack',$3,$4,'pending',$5::jsonb) RETURNING id",[orgId,subscriptionId,reference,amount,JSON.stringify({provider:'paystack',mode})]);
        paymentId=payment.rows[0].id;
        await client.query('COMMIT');
      }catch(e){await client.query('ROLLBACK');throw e;}finally{client.release();}
      try{
        
        const callback='https://mnasagrisphere.vercel.app/api/enterprise/paystack';
        const response=await fetch('https://api.paystack.co/transaction/initialize',{method:'POST',headers:{Authorization:'Bearer '+secret,'Content-Type':'application/json'},body:JSON.stringify({email,amount:String(Math.round(amount*100)),currency:'NGN',reference,callback_url:callback,channels:['card','bank','bank_transfer','ussd'],metadata:{organisationId:orgId,subscriptionId,paymentId,planName:plan.rows[0].name,billingInterval:interval,custom_fields:[{display_name:'M Nas Poultry Subscription',variable_name:'subscription',value:plan.rows[0].name+' '+interval}]}}),signal:AbortSignal.timeout(12000)});
        const initialized=await response.json();
        if(!response.ok||!initialized.status||!initialized.data?.authorization_url)throw new Error(initialized.message||'Paystack could not initialize checkout.');
        await pool.query("UPDATE poultry_payments SET gateway_response=COALESCE(gateway_response,'{}'::jsonb)||$2::jsonb WHERE id=$1",[paymentId,JSON.stringify({authorizationUrl:initialized.data.authorization_url})]);
        return json(res,200,{authorizationUrl:initialized.data.authorization_url,reference,mode,livePayment:mode==='live'});
      }catch(e){
        await pool.query("UPDATE poultry_payments SET status='failed',gateway_response=COALESCE(gateway_response,'{}'::jsonb)||$2::jsonb WHERE id=$1",[paymentId,JSON.stringify({initializationError:String(e.message||e)})]);
        await pool.query("UPDATE poultry_subscriptions SET status='cancelled',updated_at=NOW() WHERE id=$1 AND status='pending'",[subscriptionId]);
        throw e;
      }
    }
    if(req.method==='GET'){
      const reference=text(req.query?.reference);
      if(!reference)return sendError(res,400,'Missing Paystack transaction reference.');
      const user=await getSession(req);
      if(!user)return res.redirect(302,'/?payment=signin');
      const owned=await pool.query("SELECT pay.id,pay.organisation_id FROM poultry_payments pay JOIN poultry_organisation_members m ON m.organisation_id=pay.organisation_id WHERE pay.payment_reference=$1 AND pay.gateway='paystack' AND m.user_id=$2",[reference,user.id]);
      if(!owned.rowCount)return res.redirect(302,'/?payment=not-found');
      const paymentMode=await pool.query("SELECT gateway_response->>'mode' AS mode FROM poultry_payments WHERE payment_reference=$1",[reference]);
      const recordedMode=paymentMode.rows[0]?.mode;
      let verified,mode;
      const modes=['live','test'].filter(candidate=>!recordedMode||candidate===recordedMode);
      for(const candidate of modes){
        try{
          const result=await verifyWithPaystack(reference,candidate);
          if(result.domain===candidate){verified=result;mode=candidate;break;}
        }catch(error){if(candidate===modes[modes.length-1])throw error;}
      }
      if(!verified)return res.redirect(302,'/?payment=pending');
      if(!/^MNP-[A-F0-9]{32}$/i.test(reference))return res.redirect(302,'/?payment=not-found');
      if(await markUnpaidPayment(pool,reference,verified))return res.redirect(302,'/?payment=failed');
      const outcome=await activateVerifiedPayment(pool,reference,verified,mode);
      return res.redirect(302,'/?payment='+(outcome.activated||outcome.alreadyProcessed?'success':outcome.amountMismatch?'amount-mismatch':'pending'));

    }
    return res.status(405).json({error:'Method not allowed'});
  }catch(e){
    console.error('Paystack integration error',e);
    return sendError(res,500,e.message||'Paystack payment processing failed.');
  }
}
