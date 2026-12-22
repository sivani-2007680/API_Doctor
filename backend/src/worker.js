const {Queue,Worker}=require('bullmq');
const Redis=require('ioredis');
function createWorker({db,run,redisUrl,interval=2000}) {
 let stopped=false, ticking=false, queue, worker, producer, consumer, timer, pruneTimer;
 const active=new Set();
 async function perform(id,force=false) {
   if(stopped) return;
   const m=await db.claim(id,force);
   if(!m) return false;
   const result=await run(m);
   return result;
 }
 async function tick(){
   if(stopped||ticking)return; ticking=true;
   try{
     const due=await db.due();
     if(queue){
       await queue.addBulk(due.map(({id})=>({name:'check',data:{id},opts:{jobId:id,removeOnComplete:true,removeOnFail:true}})));
     }else{
       for(const {id} of due){
         if(active.size>=5)break;
         if(active.has(id))continue;
         const task=perform(id).catch(e=>console.error('Check job failed:',e.message)).finally(()=>active.delete(id));
         active.add(id); tasks.add(task);task.finally(()=>tasks.delete(task));
       }
     }
   }catch(e){console.error('Scheduler error:',e.message);}finally{ticking=false;}
 }
 const tasks=new Set();
 if(redisUrl){
   producer=new Redis(redisUrl,{maxRetriesPerRequest:1});
   consumer=new Redis(redisUrl,{maxRetriesPerRequest:null});
   producer.on('error',e=>console.error('Redis producer:',e.message));
   consumer.on('error',e=>console.error('Redis worker:',e.message));
   queue=new Queue('api-doctor-checks',{connection:producer});
   worker=new Worker('api-doctor-checks',job=>perform(job.data.id),{connection:consumer,concurrency:5});
   worker.on('error',e=>console.error('Worker error:',e.message));
   worker.on('failed',(_,e)=>console.error('Check failed:',e.message));
 }
 return {
   start(){timer=setInterval(tick,interval); pruneTimer=setInterval(()=>db.prune().catch(console.error),3600000);tick();},
   async manual(id){return perform(id,true);},
   async stop(){stopped=true;clearInterval(timer);clearInterval(pruneTimer);while(ticking)await new Promise(r=>setTimeout(r,50));await Promise.allSettled([...tasks]);if(worker)await worker.close();if(queue)await queue.close();producer?.disconnect();consumer?.disconnect();}
 };
}
module.exports={createWorker};
