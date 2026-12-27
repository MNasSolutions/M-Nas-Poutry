import crypto from 'node:crypto';

const b64url=value=>Buffer.from(value).toString('base64url');
const fromB64url=value=>Buffer.from(String(value||'').replace(/-/g,'+').replace(/_/g,'/'),'base64');
const hmac=(key,data)=>crypto.createHmac('sha256',key).update(data).digest();
function hkdfExtract(salt,ikm){return hmac(salt&&salt.length?salt:Buffer.alloc(32),ikm);}
function hkdfExpand(prk,info,length){
  let output=Buffer.alloc(0),previous=Buffer.alloc(0),counter=1;
  while(output.length<length){previous=hmac(prk,Buffer.concat([previous,info,Buffer.from([counter++])]));output=Buffer.concat([output,previous]);}
  return output.subarray(0,length);
}
function vapidConfig(){
  const publicKey=process.env.VAPID_PUBLIC_KEY||'',privateKey=process.env.VAPID_PRIVATE_KEY||'',subject=process.env.VAPID_SUBJECT||'mailto:mnassolutions007@gmail.com';
  if(!/^[A-Za-z0-9_-]{87}$/.test(publicKey)||!/^[A-Za-z0-9_-]{43}$/.test(privateKey))return null;
  return {publicKey,privateKey,subject};
}
function vapidToken(endpoint,config){
  const publicBytes=fromB64url(config.publicKey),d=fromB64url(config.privateKey);
  const jwk={kty:'EC',crv:'P-256',x:b64url(publicBytes.subarray(1,33)),y:b64url(publicBytes.subarray(33,65)),d:b64url(d)};
  const key=crypto.createPrivateKey({key:jwk,format:'jwk'});
  const header=b64url(JSON.stringify({typ:'JWT',alg:'ES256'}));
  const audience=new URL(endpoint).origin;
  const claims=b64url(JSON.stringify({aud:audience,exp:Math.floor(Date.now()/1000)+12*60*60,sub:config.subject}));
  const unsigned=header+'.'+claims;
  const signature=crypto.sign('sha256',Buffer.from(unsigned),{key,dsaEncoding:'ieee-p1363'});
  return unsigned+'.'+b64url(signature);
}
function encryptPayload(subscription,payload){
  const uaPublic=fromB64url(subscription.keys.p256dh),authSecret=fromB64url(subscription.keys.auth);
  if(uaPublic.length!==65||authSecret.length!==16)throw new Error('Invalid browser push encryption keys.');
  const ecdh=crypto.createECDH('prime256v1');ecdh.generateKeys();
  const serverPublic=ecdh.getPublicKey();
  const shared=ecdh.computeSecret(uaPublic);
  const authPrk=hkdfExtract(authSecret,shared);
  const keyInfo=Buffer.concat([Buffer.from('WebPush: info\0'),uaPublic,serverPublic]);
  const ikm=hkdfExpand(authPrk,keyInfo,32);
  const salt=crypto.randomBytes(16),prk=hkdfExtract(salt,ikm);
  const cek=hkdfExpand(prk,Buffer.from('Content-Encoding: aes128gcm\0'),16);
  const nonce=hkdfExpand(prk,Buffer.from('Content-Encoding: nonce\0'),12);
  const plain=Buffer.concat([Buffer.from(JSON.stringify(payload)),Buffer.from([2])]);
  const cipher=crypto.createCipheriv('aes-128-gcm',cek,nonce);
  const encrypted=Buffer.concat([cipher.update(plain),cipher.final(),cipher.getAuthTag()]);
  const recordSize=Buffer.alloc(4);recordSize.writeUInt32BE(4096,0);
  return Buffer.concat([salt,recordSize,Buffer.from([serverPublic.length]),serverPublic,encrypted]);
}
async function deliver(subscription,payload,config){
  const body=encryptPayload(subscription,payload);
  const response=await fetch(subscription.endpoint,{method:'POST',headers:{
    Authorization:'vapid t='+vapidToken(subscription.endpoint,config)+', k='+config.publicKey,
    'Content-Type':'application/octet-stream','Content-Encoding':'aes128gcm',
    TTL:'86400','Urgency':'normal'
  },body,signal:AbortSignal.timeout(12000)});
  if(response.status===404||response.status===410)return {expired:true};
  if(!response.ok)throw new Error('Push service returned HTTP '+response.status);
  return {sent:true};
}
export function pushIsConfigured(){return !!vapidConfig();}
export async function sendPushToUsers(pool,userIds,payload,eventKey){
  const config=vapidConfig();
  if(!config){console.warn('Web Push skipped: VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY are not configured.');return {sent:0,skipped:true};}
  const ids=[...new Set((userIds||[]).filter(Boolean))];let sent=0;
  for(const userId of ids){
    const rows=await pool.query('SELECT s.endpoint,s.p256dh,s.auth_secret FROM poultry_push_subscriptions s JOIN poultry_users u ON u.id=s.user_id WHERE s.user_id=$1 AND u.is_active=TRUE',[userId]);
    for(const row of rows.rows){
      try{
        const prior=await pool.query('SELECT 1 FROM poultry_push_deliveries WHERE event_key=$1 AND user_id=$2 AND endpoint=$3',[eventKey,userId,row.endpoint]);
        if(prior.rowCount)continue;
        const result=await deliver({endpoint:row.endpoint,keys:{p256dh:row.p256dh,auth:row.auth_secret}},payload,config);
        if(result.expired){await pool.query('DELETE FROM poultry_push_subscriptions WHERE endpoint=$1',[row.endpoint]);continue;}
        await pool.query('INSERT INTO poultry_push_deliveries(event_key,user_id,endpoint) VALUES($1,$2,$3) ON CONFLICT(event_key,user_id,endpoint) DO NOTHING',[eventKey,userId,row.endpoint]);
        sent++;
      }catch(error){console.warn('Web Push delivery failed:',error.message);}
    }
  }
  return {sent};
}
export async function sendPushToRole(pool,role,payload,eventKey){
  const result=await pool.query('SELECT id FROM poultry_users WHERE role=$1 AND is_active=TRUE',[role]);
  return sendPushToUsers(pool,result.rows.map(row=>row.id),payload,eventKey);
}
