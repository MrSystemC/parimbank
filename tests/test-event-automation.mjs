// Scheduled city-wide raffle generation: D1 limits, transactions, retries and leases.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFile,readdir } from 'node:fs/promises';
import ts from 'typescript';

const migrations=await Promise.all((await readdir(new URL('../drizzle/',import.meta.url))).filter(file=>file.endsWith('.sql')).sort().map(file=>readFile(new URL('../drizzle/'+file,import.meta.url),'utf8')));
let database,requests=0,maxRequests=0,maxParameters=0,beforeBatch=null,failStatement=null;
function reset(){
 database?.close();
 database=new DatabaseSync(':memory:');
 database.exec('PRAGMA foreign_keys=ON');
 for(const migration of migrations)database.exec(migration);
 requests=0;beforeBatch=null;failStatement=null;
}
function countRequest(){
 requests++;
 maxRequests=Math.max(maxRequests,requests);
 assert(requests<=50,'A scheduler tick must stay within the D1 Free plan request limit');
}
class Statement{
 constructor(sql,values=[]){this.sql=sql;this.values=values;}
 bind(...values){
  maxParameters=Math.max(maxParameters,values.length);
  assert(values.length<=100,'A D1 statement must not bind more than 100 parameters');
  return new Statement(this.sql,values);
 }
 execute(){
  if(failStatement?.(this.sql))throw new Error('Injected statement failure');
  const results=database.prepare(this.sql).all(...this.values);
  return {results,meta:{changes:Number(database.prepare('SELECT changes() AS n').get().n)}};
 }
 async first(){countRequest();return this.execute().results[0]||null;}
 async all(){countRequest();return this.execute();}
 async run(){countRequest();return this.execute();}
}
const DB={
 prepare:sql=>new Statement(sql),
 async batch(statements){
  countRequest();
  beforeBatch?.(statements);
  database.exec('BEGIN');
  try{
   const results=statements.map(statement=>statement.execute());
   database.exec('COMMIT');
   return results;
  }catch(error){database.exec('ROLLBACK');throw error;}
 }
};
const regionsSource=(await readFile(new URL('../lib/regions.ts',import.meta.url),'utf8')).replace("import citiesByRegion from './cities-by-region.json';",'const citiesByRegion='+await readFile(new URL('../lib/cities-by-region.json',import.meta.url),'utf8')+';');
const compile=source=>ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ES2022}}).outputText;
const load=source=>import('data:text/javascript;base64,'+Buffer.from(compile(source)).toString('base64'));
const regions=await load(regionsSource);
globalThis.__automationTest={getCities:regions.getCities};
const source=(await readFile(new URL('../lib/event-automation.ts',import.meta.url),'utf8'))
 .replace("import { getCities } from './regions';",'const getCities=globalThis.__automationTest.getCities;');
const automation=await load(source);
const cityCount=regions.getCities('Пермский край').length;
assert(cityCount>20&&cityCount<=33,'The fixture must exercise two enqueue statements and one processing tick');
const now=Date.now(),scheduledFor=now-1000;
const template={title:'Дроп — {city}',subtitle:'Розыгрыш в регионе {region}, дата {date}',category:'Электроника',prizeType:'Товар',prizeName:'Колонка',totalTickets:100,ticketPrice:25,imageId:null};
const config={enabled:true,mode:'once',intervalDays:7,scheduledAt:new Date(scheduledFor).toISOString(),nextRunAt:scheduledFor,regions:['Пермский край'],template};
const save=value=>database.prepare("INSERT INTO app_meta(key,value) VALUES('event_automation_config',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(JSON.stringify(value));
const saved=()=>JSON.parse(database.prepare("SELECT value FROM app_meta WHERE key='event_automation_config'").get().value);
const count=table=>database.prepare('SELECT COUNT(*) AS n FROM '+table).get().n;
async function tick(time=now){requests=0;return automation.runScheduledEventAutomation(DB,time);}

reset();
save(config);
const first=await tick();
assert.equal(first.enqueued,cityCount,'The scheduler must enqueue every city in the selected region');
assert.equal(first.created,cityCount,'A small city queue should finish in one bounded scheduler tick');
assert.equal(first.failed,0);
assert.equal(count('event_automation_runs'),1);
assert.equal(database.prepare('SELECT status FROM event_automation_runs').get().status,'completed');
assert.equal(database.prepare("SELECT COUNT(*) AS n FROM event_automation_jobs WHERE status='created'").get().n,cityCount);
assert.equal(database.prepare('SELECT COUNT(*) AS n FROM events WHERE region=?').get('Пермский край').n,cityCount);
assert.equal(database.prepare('SELECT COUNT(*) AS n FROM events WHERE is_demo<>0').get().n,0);
assert.equal(count('tickets'),0);
assert.equal(count('ledger'),0);
assert.equal(database.prepare("SELECT COUNT(*) AS n FROM events WHERE title NOT LIKE 'Дроп — %' OR subtitle NOT LIKE '%Пермский край%'").get().n,0);
assert.equal(saved().enabled,false,'A one-time schedule disables itself after enqueueing');
assert.equal(saved().nextRunAt,null);
assert.equal((await tick(now+60_000)).enqueued,0);
assert.equal(count('event_automation_runs'),1);
assert.equal(count('events'),cityCount);
// A repeated delivery with the old due configuration must still be idempotent.
save(config);
assert.equal((await tick()).enqueued,0);
assert.equal(count('events'),cityCount);
console.log('PASS one-time schedule, all cities, placeholders, duplicate delivery, no tickets or ledger writes');

const intervalScheduledFor=scheduledFor+1;
const intervalConfig={...config,mode:'interval',intervalDays:3,scheduledAt:new Date(intervalScheduledFor).toISOString(),nextRunAt:intervalScheduledFor};
save(intervalConfig);
assert.equal((await tick()).enqueued,cityCount);
assert.equal(saved().enabled,true);
assert(saved().nextRunAt>now);
assert.equal(count('event_automation_runs'),2);
assert.equal(count('events'),cityCount*2);
console.log('PASS recurring interval advances to the next future run and creates a separate city batch');

reset();
save(config);
let inserts=0;
failStatement=sql=>sql.includes('INSERT OR IGNORE INTO event_automation_jobs')&&++inserts===2;
const enqueueErrors=[];
const originalError=console.error;
try{
 console.error=(...args)=>enqueueErrors.push(args);
 assert.deepEqual(await tick(),{enqueued:0,created:0,failed:0});
}finally{console.error=originalError;failStatement=null;}
assert.equal(enqueueErrors.length,1);
assert.equal(count('event_automation_runs'),0,'An enqueue failure rolls back the run and all earlier city chunks');
assert.equal(count('event_automation_jobs'),0);
assert.deepEqual(saved(),config,'A failed enqueue must leave the schedule due for retry');
assert.equal((await tick(now+60_000)).created,cityCount);
console.log('PASS atomic enqueue rollback and successful retry after a partial insert failure');

reset();
save(config);
const ownerEdit={...config,enabled:false,nextRunAt:now+86_400_000,template:{...template,title:'Изменённый шаблон — {city}'}};
beforeBatch=statements=>{
 if(statements[0].sql.includes('INSERT OR IGNORE INTO event_automation_runs')){
  beforeBatch=null;
  save(ownerEdit);
 }
};
assert.deepEqual(await tick(),{enqueued:0,created:0,failed:0});
assert.deepEqual(saved(),ownerEdit,'Completing an old schedule must not overwrite a concurrent owner edit');
assert.equal(count('event_automation_runs'),0,'A superseded schedule must not create a stale run');
assert.equal(count('event_automation_jobs'),0,'A superseded schedule must not queue stale jobs');
assert.equal(count('events'),0,'A superseded schedule must not create stale events');
console.log('PASS concurrent owner edits prevent stale run, job and event creation');

reset();
const largeConfig={...config,regions:['Московская область','Свердловская область','Московская область']};
const largeCount=regions.getCities('Московская область').length+regions.getCities('Свердловская область').length;
save(largeConfig);
const largeFirst=await tick();
assert.equal(largeFirst.enqueued,largeCount,'Duplicate regions must not duplicate jobs');
assert.equal(largeFirst.created,33,'Large queues must be processed in bounded ticks');
assert.equal(saved().enabled,false,'Existing pending jobs must keep draining after a one-time schedule disables');
assert.equal(database.prepare('SELECT status FROM event_automation_runs').get().status,'running');
const locked=database.prepare("SELECT id FROM event_automation_jobs WHERE status='pending' ORDER BY id LIMIT 1").get();
database.prepare("UPDATE event_automation_jobs SET status='processing',lease_token='other-worker',lease_until=? WHERE id=?").run(now+120_000,locked.id);
await tick(now+60_000);
assert.equal(database.prepare('SELECT status FROM event_automation_jobs WHERE id=?').get(locked.id).status,'processing','An unexpired lease must not be stolen');
// Simulate a prior worker creating the deterministic event before losing its lease.
database.prepare(`INSERT INTO events(id,title,subtitle,region,city,category,image_key,total_tickets,sold_tickets,ticket_price,status,starts_at,created_at,is_demo,prize_type,prize_name,image_id)
 SELECT ?,title,subtitle,region,city,category,image_key,total_tickets,0,ticket_price,status,starts_at,created_at,is_demo,prize_type,prize_name,image_id FROM events LIMIT 1`).run('auto-'+locked.id);
for(let attempt=0;attempt<10&&database.prepare("SELECT status FROM event_automation_runs").get().status==='running';attempt++)await tick(now+180_000+attempt*60_000);
assert.equal(count('events'),largeCount,'Expired-lease recovery must reuse the existing deterministic event');
assert.equal(count('event_automation_jobs'),largeCount);
assert.equal(database.prepare('SELECT status,created_jobs,failed_jobs FROM event_automation_runs').get().status,'completed');
assert.equal(database.prepare('SELECT created_jobs FROM event_automation_runs').get().created_jobs,largeCount);
assert.equal(database.prepare('SELECT status,lease_token FROM event_automation_jobs WHERE id=?').get(locked.id).lease_token,null);
assert.equal(count('tickets'),0);
assert.equal(count('ledger'),0);
console.log('PASS multiple regions, bounded D1 requests, active lease protection and expired-lease recovery');

reset();
save(config);
let stolenId;
beforeBatch=statements=>{
 if(statements[0].sql.includes("SET status='processing'")){
  beforeBatch=null;
  stolenId=statements[0].values[2];
  database.prepare("UPDATE event_automation_jobs SET status='processing',lease_token='other-worker',lease_until=? WHERE id=?").run(now+120_000,stolenId);
 }
};
assert.equal((await tick()).created,cityCount-1);
assert.equal(database.prepare('SELECT id FROM events WHERE id=?').get('auto-'+stolenId),undefined,'A worker that loses a claim must not create the event');
assert.equal((await tick(now+180_000)).created,1);
console.log('PASS concurrent lease acquisition cannot create or complete another worker\'s job');

reset();
save({...config,regions:['Московская область']});
failStatement=sql=>sql.includes('INSERT OR IGNORE INTO events');
const failureTick=await tick();
assert.equal(failureTick.created,0);
assert(failureTick.failed>0&&failureTick.failed<33,'Error handling must leave room within the D1 request limit');
assert.equal(count('events'),0,'A failed per-job transaction must roll back its event');
assert.equal(database.prepare('SELECT status FROM event_automation_runs').get().status,'running');
failStatement=null;
for(let attempt=0;attempt<10&&database.prepare('SELECT status FROM event_automation_runs').get().status==='running';attempt++)await tick(now+(attempt+1)*60_000);
assert.equal(database.prepare('SELECT status FROM event_automation_runs').get().status,'partial');
assert.equal(database.prepare('SELECT failed_jobs FROM event_automation_runs').get().failed_jobs,failureTick.failed);
console.log('PASS failing job transactions respect request limits and report partial runs');

database.close();
console.log(`Scheduled event automation checks passed (max ${maxParameters} bound parameters, ${maxRequests} D1 calls per tick).`);
