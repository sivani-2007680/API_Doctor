const express=require('express');
const {parseTarget}=require('./probe');
const fail=(status,message)=>Object.assign(new Error(message),{status});
const validId=id=>/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);
function validate(body,options){
 const name=typeof body.name==='string'?body.name.trim():'';
 if(typeof body.url!=='string'||body.url.length>2048||!name||name.length>80)throw fail(400,'Name and URL are required (maximum 80 and 2048 characters)');
 const url=body.url.trim();try{parseTarget(url,options);}catch(e){throw fail(400,e.message);}
 const method=body.method||'GET', interval_seconds=Number(body.interval_seconds??60), timeout_ms=Number(body.timeout_ms??5000);
 if(!['GET','HEAD'].includes(method)||!Number.isInteger(interval_seconds)||interval_seconds<30||interval_seconds>3600||!Number.isInteger(timeout_ms)||timeout_ms<1000||timeout_ms>15000)throw fail(400,'Use GET or HEAD, an interval of 30–3600 seconds, and a timeout of 1000–15000 ms');
 if(body.enabled!==undefined&&typeof body.enabled!=='boolean')throw fail(400,'enabled must be boolean');
 return {name,url,method,interval_seconds,timeout_ms,enabled:body.enabled??true};
}
function limiter(max,windowMs,key=req=>req.ip){
 const entries=new Map();
 return (req,res,next)=>{
  const now=Date.now();for(const [k,v] of entries)if(v.until<=now)entries.delete(k);
  const k=key(req);let r=entries.get(k);
  if(!r){if(entries.size>=10000)return res.status(429).json({error:'Too many requests'});r={count:0,until:now+windowMs};entries.set(k,r);}
  if(++r.count>max){res.set('Retry-After',String(Math.ceil((r.until-now)/1000)));return res.status(429).json({error:'Too many requests. Try again shortly.'});}next();
 };
}
function routes({db,auth,worker,options}){
 const r=express.Router();
 const loginLimit=limiter(15,60000);
 r.post('/auth/register',loginLimit,async(req,res)=>res.status(201).json(await auth.register(req.body)));
 r.post('/auth/login',loginLimit,async(req,res)=>res.json(await auth.login(req.body)));
 r.use(auth.middleware);
 r.get('/me',(req,res)=>res.json(req.user));
 r.get('/dashboard',async(req,res)=>{
  const id=req.user.id;const [monitors,stats,incidents,recent]=await Promise.all([db.list(id),db.stats(id),db.incidents(id),db.recent(id)]);
  res.json({monitors,stats,incidents,recent,demoAvailable:!!options.demoOrigin});
 });
 r.get('/monitors',async(req,res)=>res.json(await db.list(req.user.id)));
 r.post('/monitors',limiter(30,60000,req=>req.user.id),async(req,res)=>{
  if((await db.list(req.user.id)).length>=30)throw fail(409,'Limit of 30 monitors reached');
  res.status(201).json(await db.add(req.user.id,validate(req.body||{},options)));
 });
 r.post('/demo',limiter(5,60000,req=>req.user.id),async(req,res)=>{
  if(!options.demoOrigin)throw fail(403,'Demo targets are disabled');
  const existing=await db.list(req.user.id);
  const examples=[['Payments API','/demo/healthy'],['Search service','/demo/slow'],['Notifications API','/demo/failure']];
  const created=[];
  for(const [name,path] of examples){
   const url=options.demoOrigin+path;
   if(!existing.some(m=>m.url===url)&&existing.length+created.length<30)created.push(await db.add(req.user.id,validate({name,url,interval_seconds:30},options)));
  }
  res.status(201).json(created);
 });
 r.param('id',async(req,res,next,id)=>{
  if(!validId(id))throw fail(400,'Invalid monitor ID');
  const monitor=await db.get(req.user.id,id);
  if(!monitor)throw fail(404,'Monitor not found');
  req.monitor=monitor;next();
 });
 r.get('/monitors/:id',async(req,res)=>res.json({monitor:req.monitor,checks:await db.history(req.user.id,req.monitor.id)}));
 r.patch('/monitors/:id',async(req,res)=>{
   const changed=await db.update(req.user.id,req.monitor.id,validate({...req.monitor,...req.body},options));
   if(!changed)throw fail(409,'A check is running. Try again shortly.');
   res.json(changed);
 });
 r.delete('/monitors/:id',async(req,res)=>{await db.remove(req.user.id,req.monitor.id);res.status(204).end();});
 r.post('/monitors/:id/check',limiter(10,60000,req=>req.user.id),async(req,res)=>{
  if(!req.monitor.enabled)throw fail(409,'Resume this monitor first');
  const result=await worker.manual(req.monitor.id);
  if(!result)throw fail(409,'A check is already running. Try again shortly.');
  res.json(result);
 });
 r.get('/incidents',async(req,res)=>res.json(await db.incidents(req.user.id)));
 r.use((req,res)=>res.status(404).json({error:'API route not found'}));
 return r;
}
module.exports={routes,validate,limiter};
