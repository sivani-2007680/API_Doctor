const express=require('express');
const {createServer}=require('node:http');
const path=require('node:path');
const {existsSync}=require('node:fs');
const {Server}=require('socket.io');
const {createDb}=require('./db');
const {probe}=require('./probe');
const {createWorker}=require('./worker');
const {authService}=require('./auth');
const {routes,limiter}=require('./routes');
async function createApp({db,secret,redisUrl,demoOrigin,autoStart=true,probeFn=probe}={}){
 db=db||await createDb();
 if(!secret||secret.length<32)throw new Error('JWT secret must be at least 32 characters');
 const app=express(), server=createServer(app), options={demoOrigin};
 const auth=authService(db,secret), io=new Server(server,{serveClient:false});
 io.use(async(socket,next)=>{try{const user=await auth.verify(socket.handshake.auth?.token);if(!user)return next(new Error('Unauthorized'));socket.data.uid=user.id;next();}catch{next(new Error('Unauthorized'));}});
 io.on('connection',socket=>socket.join('user:'+socket.data.uid));
 const worker=createWorker({db,redisUrl,run:async m=>{
   const result=await probeFn(m,options);
   const committed=await db.finish(m,result);
   if(committed){io.to('user:'+m.user_id).emit('check:complete',{monitorId:m.id,...result});return result;}
   return false;
 }});
 app.disable('x-powered-by');
 app.use((req,res,next)=>{
  res.set({'X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','X-Frame-Options':'DENY',
   'Content-Security-Policy':"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self' ws: wss:; font-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"});
  if(req.path.startsWith('/api/'))res.set('Cache-Control','no-store');next();
 });
 app.use(express.json({limit:'16kb'}));
 app.get('/api/health',(req,res)=>res.json({status:'ok',queue:redisUrl?'redis':'local',demo:!!demoOrigin}));
 if(demoOrigin){
  app.get('/demo/healthy',(req,res)=>res.json({status:'ok'}));
  app.get('/demo/slow',async(req,res)=>{await new Promise(r=>setTimeout(r,650));res.json({status:'ok'});});
  app.get('/demo/failure',(req,res)=>res.status(503).json({status:'unavailable'}));
 }
 app.use('/api',limiter(240,60000),routes({db,auth,worker,options}));
 const dist=path.resolve(__dirname,'../../frontend/dist');
 if(existsSync(dist)){app.use(express.static(dist));app.get('/{*path}',(req,res)=>res.sendFile(path.join(dist,'index.html')));}
 app.use((err,req,res,next)=>{
  if(res.headersSent)return next(err);
  const status=err.status>=400&&err.status<500?err.status:500;
  if(status===500)console.error(err);
  res.status(status).json({error:status===500?'Unexpected server error':err.type==='entity.parse.failed'?'Invalid JSON':err.message});
 });
 if(autoStart)worker.start();
 return {app,server,worker,db,async close(){await worker.stop();await new Promise(r=>io.close(r));await db.close();}};
}
module.exports={createApp};
