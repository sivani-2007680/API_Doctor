require('dotenv').config({quiet:true});
const {randomBytes}=require('node:crypto');
const fs=require('node:fs');
const {createApp}=require('./src/app');
(async()=>{
 const port=Number(process.env.PORT||5000);
 const host=process.env.HOST||'127.0.0.1';
 let secret=process.env.JWT_SECRET;
 if(!secret){
  if(process.env.NODE_ENV==='production')throw new Error('Set JWT_SECRET in production');
  secret=randomBytes(48).toString('hex');console.warn('Using an ephemeral JWT secret. Login sessions reset on restart; set JWT_SECRET in .env for persistence.');
 }
 if(!process.env.DATABASE_URL)fs.mkdirSync('data',{recursive:true});
 const demoOrigin=process.env.DEMO_MODE!=='false'&&host==='127.0.0.1'&&process.env.NODE_ENV!=='production'?`http://127.0.0.1:${port}`:undefined;
 const instance=await createApp({secret,redisUrl:process.env.REDIS_URL,demoOrigin});
 instance.server.listen(port,host,()=>console.log(`API Doctor running at http://${host}:${port} (${process.env.DATABASE_URL?'PostgreSQL':'local PGlite'}, ${process.env.REDIS_URL?'BullMQ':'local scheduler'})`));
 for(const signal of ['SIGINT','SIGTERM'])process.once(signal,()=>instance.close().then(()=>process.exit(0)).catch(e=>{console.error(e);process.exit(1);}));
})().catch(e=>{console.error(e);process.exit(1);});
