import crypto from 'node:crypto';
import {db,ensureSchema} from '../_lib/db.js';
import {getSession,sendError} from '../_lib/session.js';

const text=v=>String(v??'').trim();
const periodEndSql="CASE billing_interval WHEN 'weekly' THEN NOW()+INTERVAL '1 week' WHEN 'yearly' THEN NOW()+INTERVAL '1 year' ELSE NOW()+INTERVAL '1 month' END";
const json=(res,status,data)=>res.status(status).json(data);

async function activateVerifiedPayment(pool,reference,verified){
  if(verified.status!=='success'||verified.currency!=='NGN') return {ignored:true};
  const client=await pool.connect();
  try{
    await client.query('BEGIN');
    const found=await client.query("SELECT * FROM poultry_payments WHERE payment_reference=$1 AND gateway='paystack' FOR UPDATE",[reference]);
    if(!found.rowCount){await client.query('ROLLBACK');return {ignored:true};}
    const payment=found.rows[0];
    if(payment.status==='verified'){await client.query('COMMIT');return {alreadyProcessed:true};}
    const expected=Math.round(Number(payment.amount_ngn)*100);
    if(Number(verified.amount)!==expected){await client.query("UPDATE poultry_payments SET status='failed',gateway_response=COALESCE(gateway_response,'{}'::jsonb)||$2::jsonb WHERE id=$1",[payment.id,JSON.stringify({verificationError:'Amount mismatch',receivedAmount:verified.amount})]);await client.query('COMMIT');return {amountMismatch:true};}
    await client.query("UPDATE poultry_payments SET status='verified',verified_at=NOW(),gateway_response=COALESCE(gateway_response,'{}'::jsonb)||$2::jsonb WHERE id=$1",[payment.id,JSON.stringify({verifiedChannel:verified.channel,verifiedAt:verified.paid_at,providerStatus:verified.status})]);
    await client.query("UPDATE poultry_subscriptions SET status='cancelled',updated_at=NOW() WHERE organisation_id=$1 AND status='active' AND id<>$2",[payment.organisation_id,payment.subscription_id]);
    await client.query(`UPDATE poultry_subscriptions SET status='active',starts_at=NOW(),current_period_ends_at=${periodEndSql},next_billing_at=${periodEndSql},updated_at=NOW() WHERE id=$1 AND status='pending'`,[payment.subscription_id]);
    await client.query('COMMIT');
    return {activated:true};
  }catch(e){await client.query('ROLLBACK');throw e;}finally{client.release();}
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
  const result=await pool.query("SELECT setting_value FROM poultry_site_settings WHERE setting_key='paystackMode'");
  return result.rows[0]?.setting_value==='live'?'live':'test';
}
async function verifyWithPaystack(reference,mode='test'){
  const secret=secretForMode(mode);
  const response=await fetch('https://api.paystack.co/transaction/verify/'+encodeURIComponent(reference),{headers:{Authorization:'Bearer '+secret}});
  const result=await response.json();
  if(!response.ok||!result.status||!result.data)throw new Error(result.message||'Paystack could not verify this transaction.');
  return result.data;
}

function validWebhook(req){
  const raw=req.rawBody??req.bodyRaw??(Buffer.isBuffer(req.body)?req.body:null);
  if(!raw)return false;
  const signingSecret=process.env.PAYSTACK_WEBHOOK_SECRET;
  if(signingSecret){
    const header=String(req.headers['paystack-signature']||'');
    const parts=Object.fromEntries(header.split(',').map(part=>part.trim().split('=')));
    const timestamp=Number(parts.t);
    const signatures=header.split(',').filter(x=>x.trim().startsWith('v1=')).map(x=>x.trim().slice(3).split(':').pop());
    if(!timestamp||Math.abs(Date.now()/1000-timestamp)>300||!signatures.length)return false;
    const expected=crypto.createHmac('sha512',signingSecret).update(String(timestamp)+'.').update(raw).digest();
    return signatures.some(sig=>/^[a-f0-9]{128}$/i.test(sig)&&crypto.timingSafeEqual(expected,Buffer.from(sig,'hex')));
  }
  const signature=String(req.headers['x-paystack-signature']||'');
  if(!/^[a-f0-9]{128}$/i.test(signature))return null;
  for(const mode of ['test','live']){
    try{
      const secret=secretForMode(mode);
      const expected=crypto.createHmac('sha512',secret).update(raw).digest();
      if(crypto.timingSafeEqual(expected,Buffer.from(signature,'hex')))return mode;
    }catch{}
  }
  return null;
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
        await activateVerifiedPayment(pool,event.data.reference,data);
      }
      return json(res,200,{received:true});
    }
    if(req.method==='GET'&&!req.query?.reference){
      const user=await getSession(req);
      if(!user)return sendError(res,401,'Please sign in.');
      if(user.role!=='super_admin')return sendError(res,403,'Only the Super Admin can view payment mode settings.');
      const mode=await currentMode(pool);
      const testConfigured=!!(process.env.PAYSTACK_TEST_SECRET_KEY||((process.env.PAYSTACK_SECRET_KEY||'').startsWith('sk_test_')));
      const liveConfigured=!!(process.env.PAYSTACK_LIVE_SECRET_KEY||((process.env.PAYSTACK_SECRET_KEY||'').startsWith('sk_live_')));
      return json(res,200,{mode,testConfigured,liveConfigured});
    }
    if(req.method==='PATCH'){
      const user=await getSession(req);
      if(!user)return sendError(res,401,'Please sign in.');
      if(user.role!=='super_admin')return sendError(res,403,'Only the Super Admin can change payment mode.');
      const mode=text(req.body?.mode);
      if(!['test','live'].includes(mode))return sendError(res,400,'Choose Test Mode or Live Mode.');
      try{secretForMode(mode);}catch(error){return sendError(res,409,error.message);}
      await pool.query("INSERT INTO poultry_site_settings(setting_key,setting_value) VALUES('paystackMode',$1::jsonb) ON CONFLICT(setting_key) DO UPDATE SET setting_value=EXCLUDED.setting_value,updated_at=NOW()",[JSON.stringify(mode)]);
      return json(res,200,{ok:true,mode});
    }
    if(req.method==='POST'){
      const user=await getSession(req);
      if(!user)return sendError(res,401,'Please sign in.');
      const orgId=text(req.body?.organisationId),planId=text(req.body?.planId),interval=text(req.body?.billingInterval)||'monthly';
      if(!['weekly','monthly','yearly'].includes(interval))return sendError(res,400,'Choose a valid billing period.');
      if(!orgId||!planId)return sendError(res,400,'Choose your organisation and subscription plan.');
      const member=await pool.query("SELECT role FROM poultry_organisation_members WHERE organisation_id=$1 AND user_id=$2",[orgId,user.id]);
      if(!member.rowCount||!['owner','admin'].includes(member.rows[0].role))return sendError(res,403,'Only organisation owners or administrators can purchase a subscription.');
      const plan=await pool.query("SELECT * FROM poultry_inventory_plans WHERE id=$1 AND is_active=TRUE",[planId]);
      if(!plan.rowCount)return sendError(res,404,'This subscription plan is unavailable.');
      const active=await pool.query("SELECT plan_id FROM poultry_subscriptions WHERE organisation_id=$1 AND status='active' AND (current_period_ends_at IS NULL OR current_period_ends_at>NOW()) ORDER BY created_at DESC LIMIT 1",[orgId]);
      if(active.rowCount&&active.rows[0].plan_id!==planId)return sendError(res,409,'Your organisation already has an active plan. Contact the Super Admin to change plans.');
      const pending=await pool.query("SELECT id FROM poultry_subscriptions WHERE organisation_id=$1 AND status='pending' ORDER BY created_at DESC LIMIT 1",[orgId]);
      if(pending.rowCount)return sendError(res,409,'A subscription payment is already awaiting completion or review.');
      const base=Number(plan.rows[0].discount_price_ngn??plan.rows[0].monthly_price_ngn);
      const amount=interval==='weekly'?Math.ceil(base/4):interval==='yearly'?base*12:base;
      if(!Number.isFinite(amount)||amount<=0)return sendError(res,400,'The selected plan has an invalid price.');
      const mode=await currentMode(pool);
      const secret=secretForMode(mode);
      const email=text(user.email).toLowerCase();
      const reference='MNP-'+crypto.randomUUID().replace(/-/g,'').toUpperCase();
      const client=await pool.connect();
      let subscriptionId,paymentId;
      try{
        await client.query('BEGIN');
        const sub=await client.query("INSERT INTO poultry_subscriptions(organisation_id,plan_id,status,billing_interval,monthly_price_ngn) VALUES($1,$2,'pending',$3,$4) RETURNING id",[orgId,planId,interval,amount]);
        subscriptionId=sub.rows[0].id;
        const payment=await client.query("INSERT INTO poultry_payments(organisation_id,subscription_id,gateway,payment_reference,amount_ngn,status,gateway_response) VALUES($1,$2,'paystack',$3,$4,'pending',$5::jsonb) RETURNING id",[orgId,subscriptionId,reference,amount,JSON.stringify({provider:'paystack',mode})]);
        paymentId=payment.rows[0].id;
        await client.query('COMMIT');
      }catch(e){await client.query('ROLLBACK');throw e;}finally{client.release();}
      try{
        
        const callback='https://mnaspoultry.vercel.app/api/enterprise/paystack';
        const response=await fetch('https://api.paystack.co/transaction/initialize',{method:'POST',headers:{Authorization:'Bearer '+secret,'Content-Type':'application/json'},body:JSON.stringify({email,amount:String(Math.round(amount*100)),currency:'NGN',reference,callback_url:callback,channels:['card','bank','bank_transfer','ussd'],metadata:{organisationId:orgId,subscriptionId,paymentId,planName:plan.rows[0].name,billingInterval:interval,custom_fields:[{display_name:'M Nas Poultry Subscription',variable_name:'subscription',value:plan.rows[0].name+' '+interval}]}})});
        const initialized=await response.json();
        if(!response.ok||!initialized.status||!initialized.data?.authorization_url)throw new Error(initialized.message||'Paystack could not initialize checkout.');
        await pool.query("UPDATE poultry_payments SET gateway_response=COALESCE(gateway_response,'{}'::jsonb)||$2::jsonb WHERE id=$1",[paymentId,JSON.stringify({authorizationUrl:initialized.data.authorization_url,accessCode:initialized.data.access_code})]);
        return json(res,200,{authorizationUrl:initialized.data.authorization_url,reference});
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
      const verified=await verifyWithPaystack(reference,paymentMode.rows[0]?.mode==='live'?'live':'test');
      const outcome=await activateVerifiedPayment(pool,reference,verified);
      return res.redirect(302,'/?payment='+(outcome.activated||outcome.alreadyProcessed?'success':outcome.amountMismatch?'amount-mismatch':'pending'));
    }
    return res.status(405).json({error:'Method not allowed'});
  }catch(e){
    console.error('Paystack integration error',e);
    return sendError(res,500,e.message||'Paystack payment processing failed.');
  }
}
