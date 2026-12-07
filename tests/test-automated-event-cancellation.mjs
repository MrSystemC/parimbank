// Owner-controlled cancellation of automated events: queue stop, selective cancellation, refunds and immutable results.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFile,readdir } from 'node:fs/promises';
import ts from 'typescript';

const database=new DatabaseSync(':memory:');
database.exec('PRAGMA foreign_keys=ON');
for(const file of (await readdir(new URL('../drizzle/',import.meta.url))).filter(file=>file.endsWith('.sql')).sort())database.exec(await readFile(new URL('../drizzle/'+file,import.meta.url),'utf8'));
class Statement{
 constructor(sql,values=[]){this.sql=sql;this.values=values;}
 bind(...values){assert(values.length<=100,'D1 bound-parameter limit');return new Statement(this.sql,values);}
 async first(){return database.prepare(this.sql).get(...this.values)||null;}
 async all(){return{results:database.prepare(this.sql).all(...this.values)};}
 async run(){return{meta:{changes:Number(database.prepare(this.sql).run(...this.values).changes)}};}
}
const DB={prepare:sql=>new Statement(sql),async batch(statements){database.exec('BEGIN');try{const results=[];for(const statement of statements)results.push(await statement.run());database.exec('COMMIT');return results;}catch(error){database.exec('ROLLBACK');throw error;}}};
let identity={userId:'owner',email:'owner@example.test',displayName:'Owner',fullName:'Owner'};
const regionsSource=(await readFile(new URL('../lib/regions.ts',import.meta.url),'utf8')).replace("import citiesByRegion from './cities-by-region.json';",'const citiesByRegion='+await readFile(new URL('../lib/cities-by-region.json',import.meta.url),'utf8')+';');
const compile=source=>ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ES2022}}).outputText;
const load=source=>import('data:text/javascript;base64,'+Buffer.from(compile(source)).toString('base64'));
const regions=await load(regionsSource);
const categories=(await readFile(new URL('../lib/categories.ts',import.meta.url),'utf8')).replace(/^export /gm,'');
globalThis.__cancelTest={env:{DB,APP_OWNER_EMAIL:'owner@example.test'},getIdentity:async()=>identity,isValidLocation:regions.isValidLocation,REGIONS:regions.REGIONS};
const source=(await readFile(new URL('../lib/event-service.ts',import.meta.url),'utf8'))
 .replace("import { env } from 'cloudflare:workers';",'const env=globalThis.__cancelTest.env;')
 .replace("import { getChatGPTUser } from '@/app/chatgpt-auth';",'const getChatGPTUser=globalThis.__cancelTest.getIdentity;')
 .replace("import { MAX_CUSTOM_CATEGORIES, cleanCategoryName, categoryKey } from './categories';",categories)
 .replace("import { isValidLocation, REGIONS } from './regions';",'const isValidLocation=globalThis.__cancelTest.isValidLocation; const REGIONS=globalThis.__cancelTest.REGIONS;')
 .replaceAll('import.meta.env.DEV','false');
const service=await load(source);
const action=body=>service.performAction(new Request('https://app.test/api/actions',{method:'POST',headers:{'content-type':'application/json',origin:'https://app.test'},body:JSON.stringify(body)}));
const now=Date.now();
await service.getState();
database.prepare("INSERT INTO users(id,name,balance,is_demo,created_at,role,status) VALUES('participant','Участник',2000,0,?,'user','active')").run(now);
database.prepare("INSERT INTO app_meta(key,value) VALUES('event_automation_config',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(JSON.stringify({enabled:true,mode:'once',intervalDays:7,scheduledAt:new Date(now).toISOString(),nextRunAt:now+60_000,regions:['Пермский край'],template:{}}));
database.prepare("INSERT INTO event_automation_runs(id,scheduled_for,status,template_json,total_jobs,created_at) VALUES('auto-run-test',?,'running','{}',4,?)").run(now,now);
const insertEvent=database.prepare("INSERT INTO events(id,title,subtitle,region,city,category,image_key,total_tickets,sold_tickets,ticket_price,status,starts_at,created_at,is_demo,prize_type,prize_name,image_id) VALUES(?,?,?,?,?,?,?,?,0,?,'active',?,?,0,'Товар','Тестовый приз',NULL)");
const activeId='auto-11111111-1111-4111-8111-111111111111';
const completedId='auto-22222222-2222-4222-8222-222222222222';
const emptyId='auto-33333333-3333-4333-8333-333333333333';
insertEvent.run(activeId,'Авто — Пермь','Описание','Пермский край','Пермь','Электроника','none',10,100,now-1000,now);
insertEvent.run(completedId,'Авто — Карабаново','Описание','Владимирская область','Карабаново','Электроника','none',15,50,now-1000,now);
insertEvent.run(emptyId,'Авто — Кунгур','Описание','Пермский край','Кунгур','Электроника','none',10,100,now-1000,now);
insertEvent.run('manual-event','Обычный розыгрыш','Описание','Пермский край','Пермь','Электроника','none',10,100,now-1000,now);
const insertJob=database.prepare("INSERT INTO event_automation_jobs(id,run_id,region,city,status,event_id,created_at) VALUES(?,?,?,?,'created',?,?)");
insertJob.run('job-active','auto-run-test','Пермский край','Пермь',activeId,now);
insertJob.run('job-completed','auto-run-test','Владимирская область','Карабаново',completedId,now);
insertJob.run('job-empty','auto-run-test','Пермский край','Кунгур',emptyId,now);
database.prepare("INSERT INTO event_automation_jobs(id,run_id,region,city,status,created_at) VALUES('job-pending','auto-run-test','Пермский край','Березники','pending',?)").run(now);
database.prepare("INSERT INTO purchases(id,request_id,user_id,event_id,quantity,draw_number,created_at) VALUES('purchase-active','request-active','participant',?,2,1,?)").run(activeId,now);
database.prepare("INSERT INTO purchases(id,request_id,user_id,event_id,quantity,draw_number,created_at) VALUES('purchase-completed','request-completed','participant',?,15,2,?)").run(completedId,now+1);
assert.equal(database.prepare("SELECT status FROM events WHERE id=?").get(completedId).status,'completed');
assert.equal(database.prepare("SELECT balance FROM users WHERE id='participant'").get().balance,1050);
assert.equal(database.prepare('SELECT COUNT(*) AS n FROM tickets').get().n,17);
assert.equal(database.prepare('SELECT COUNT(*) AS n FROM purchases').get().n,2);
console.log('PASS fixtures: one partially sold event, one completed event, one empty event, one pending job and a non-automated event');

identity={userId:'owner',email:'owner@example.test',displayName:'Owner',fullName:'Owner'};
let state=await action({kind:'cancelAutomatedEvents',scope:'selected',eventIds:[activeId]});
assert.equal(database.prepare('SELECT status FROM events WHERE id=?').get(activeId).status,'cancelled');
assert.equal(database.prepare('SELECT status FROM events WHERE id=?').get(emptyId).status,'active','Selective cancellation must leave other generated events untouched');
assert.equal(database.prepare('SELECT status FROM events WHERE id=?').get(completedId).status,'completed','Selective cancellation must leave unselected completed events untouched');
assert.equal(database.prepare("SELECT balance FROM users WHERE id='participant'").get().balance,1250,'Refund the 200 coins paid for selected tickets');
assert.equal(database.prepare("SELECT COUNT(*) AS n FROM ledger WHERE reference_id='refund:purchase-active' AND amount=200").get().n,1);
assert.equal(database.prepare("SELECT COUNT(*) AS n FROM purchases WHERE id='purchase-active'").get().n,1,'Preserve purchase history');
assert.equal(database.prepare('SELECT COUNT(*) AS n FROM tickets WHERE event_id=?').get(activeId).n,2,'Preserve issued tickets as historical records');
assert.equal(database.prepare("SELECT cancelled_at FROM event_automation_runs WHERE id='auto-run-test'").get().cancelled_at,null,'A selective cancellation does not cancel the entire run');
assert.equal(state.events.find(event=>event.id===activeId).status,'cancelled');
console.log('PASS selective cancellation, exact refund, preserved purchase/ticket history and no collateral cancellation');

await action({kind:'cancelAutomatedEvents',scope:'all'});
assert.equal(database.prepare("SELECT value FROM app_meta WHERE key='event_automation_config'").get().value.includes('"enabled":false'),true);
assert.equal(JSON.parse(database.prepare("SELECT value FROM app_meta WHERE key='event_automation_config'").get().value).nextRunAt,null);
for(const id of [activeId,completedId,emptyId])assert.equal(database.prepare('SELECT status FROM events WHERE id=?').get(id).status,'cancelled');
assert.equal(database.prepare("SELECT status FROM events WHERE id='manual-event'").get().status,'active','Bulk cancellation must not touch manually created events');
const completed=database.prepare('SELECT status,winner_ticket,winner_user_id,drawn_at FROM events WHERE id=?').get(completedId);
assert.equal(completed.status,'cancelled');assert.equal(completed.winner_ticket,null);assert.equal(completed.winner_user_id,null);assert.equal(completed.drawn_at,null,'Owner cancellation voids a completed generated draw');
assert.equal(database.prepare("SELECT balance FROM users WHERE id='participant'").get().balance,2000,'All purchased ticket costs are returned exactly');
assert.equal(database.prepare("SELECT COUNT(*) AS n FROM ledger WHERE reference_id IN ('refund:purchase-active','refund:purchase-completed') AND amount>0").get().n,2,'Exactly one refund per purchase');
assert.equal(database.prepare('SELECT COUNT(*) AS n FROM purchases').get().n,2);
assert.equal(database.prepare('SELECT COUNT(*) AS n FROM tickets').get().n,17);
assert.equal(database.prepare("SELECT status,cancelled_at,cancelled_jobs,created_jobs,failed_jobs FROM event_automation_runs WHERE id='auto-run-test'").get().cancelled_jobs,4);
assert.equal(database.prepare("SELECT COUNT(*) AS n FROM event_automation_jobs WHERE cancelled_at IS NOT NULL").get().n,4);
assert.equal(database.prepare("SELECT COUNT(*) AS n FROM event_automation_jobs WHERE status IN ('pending','processing')").get().n,0);
assert.equal(database.prepare("SELECT COUNT(*) AS n FROM notifications WHERE title='Розыгрыш отменён'").get().n,2,'The buyer receives one cancellation/refund notification per purchased event');
assert.equal(database.prepare("SELECT COUNT(*) AS n FROM admin_audit WHERE action='event_automation.cancel_all'").get().n,1);
console.log('PASS bulk cancellation stops the queue, voids completed generated results, refunds exactly once and preserves history');

await action({kind:'cancelAutomatedEvents',scope:'all'});
assert.equal(database.prepare("SELECT COUNT(*) AS n FROM ledger WHERE reference_id IN ('refund:purchase-active','refund:purchase-completed') AND amount>0").get().n,2,'Repeated bulk cancellation must never duplicate refunds');
identity={userId:'participant',email:'participant@example.test',displayName:'Участник',fullName:'Участник'};
await assert.rejects(()=>action({kind:'cancelAutomatedEvents',scope:'all'}),error=>error.status===403);
console.log('PASS repeated cancellation is financially idempotent and non-admin users cannot cancel automated events');
database.close();
console.log('Automated event cancellation checks passed.');
