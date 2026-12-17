import { SignJWT, jwtVerify } from 'jose';
import { db } from './db.js';
const cookieName='mn_poultry_session';
function secret(){const value=process.env.AUTH_SECRET||process.env.POSTGRES_URL;if(!value)throw new Error('POSTGRES_URL is not configured.');return new TextEncoder().encode(value);}
export async function setSession(res,user){
  const token=await new SignJWT({email:user.email,role:user.role}).setProtectedHeader({alg:'HS256'}).setSubject(user.id).setIssuedAt().setExpirationTime('7d').sign(secret());
  res.setHeader('Set-Cookie',`${cookieName}=${token}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=604800`);
}
export function clearSession(res){res.setHeader('Set-Cookie',`${cookieName}=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0`);}
export async function getSession(req){
  const raw=req.headers.cookie||'';
  const token=raw.split(';').map(x=>x.trim()).find(x=>x.startsWith(cookieName+'='))?.slice(cookieName.length+1);
  if(!token)return null;
  try{const {payload}=await jwtVerify(token,secret());const status=await db().query('SELECT is_active FROM poultry_users WHERE id=$1',[payload.sub]);if(!status.rowCount||status.rows[0].is_active!==true)return null;return{id:payload.sub,email:payload.email,role:payload.role};}catch{return null;}
}
export function sendError(res,status,message){res.status(status).json({error:message});}
