const jwt=require('jsonwebtoken');
const bcrypt=require('bcryptjs');
function authService(db,secret){
 const token=user=>jwt.sign({sub:user.id},secret,{expiresIn:'8h',algorithm:'HS256',issuer:'api-doctor',audience:'api-doctor-web'});
 const verify=async raw=>{
  const claims=jwt.verify(raw,secret,{algorithms:['HS256'],issuer:'api-doctor',audience:'api-doctor-web'});
  return db.getUser(claims.sub);
 };
 const register=async body=>{
  const name=typeof body?.name==='string'?body.name.trim():'';
  const email=typeof body?.email==='string'?body.email.trim().toLowerCase():'';
  const password=body?.password;
  if(name.length<2||name.length>80||email.length>254||!/^\S+@\S+\.\S+$/.test(email)||typeof password!=='string'||password.length<8||Buffer.byteLength(password)>72) throw Object.assign(new Error('Name, valid email, and a password of 8–72 bytes are required'),{status:400});
  try{
   const user=await db.createUser({name,email,passwordHash:await bcrypt.hash(password,12)});
   return {user,token:token(user)};
  }catch(e){if(e.code==='23505')throw Object.assign(new Error('An account with this email already exists'),{status:409});throw e;}
 };
 const login=async body=>{
  const email=typeof body?.email==='string'?body.email.trim().toLowerCase():'';
  const password=body?.password;
  if(typeof password!=='string'||Buffer.byteLength(password)>72)throw Object.assign(new Error('Invalid email or password'),{status:401});
  const row=await db.getUserByEmail(email);
  const valid=await bcrypt.compare(password,row?.password_hash||'$2b$12$EGnFydOlmB0ijmA6d2sAxe2kU/Nv2/9FqxG3S88QFodVY6aTv6y2C');
  if(!row||!valid)throw Object.assign(new Error('Invalid email or password'),{status:401});
  const {id,name}=row;const user={id,name,email:row.email};return {user,token:token(user)};
 };
 const middleware=async(req,res,next)=>{
  const raw=req.get('authorization')?.match(/^Bearer ([^ ]+)$/i)?.[1];
  if(!raw)return res.status(401).json({error:'Authentication required'});
  try{req.user=await verify(raw);if(!req.user)return res.status(401).json({error:'Account unavailable'});}
  catch(e){if(['JsonWebTokenError','TokenExpiredError','NotBeforeError'].includes(e.name))return res.status(401).json({error:'Invalid or expired token'});return next(e);}
  next();
 };
 return {register,login,verify,middleware};
}
module.exports={authService};
