// Scheduled city-wide raffle generation: queueing, deterministic idempotency and bounded processing.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFile,readdir } from 'node:fs/promises';
import ts from 'typescript';

const database=new DatabaseSync(':memory:');
database.exec('PRAGMA foreign_keys=ON');
for(const file of (await readdir(new URL('../drizzle/',import.meta.url))).filter(file=>file.endsWith('.sql')).sort())database.exec(await readFile(new URL('../drizzle/'+file,import.meta.url),'utf8'));
class Statement{
 constructor(sql,values=[]){this.sql=sql;this.values=values;}
 bind(...values){return new Statement(this.sql,values);}
 async first(){return database.prepare(this.sql).get(...this.values)||null;}
 async all(){return{results:database.prepare(this.sql).all(...this.values)};}
 async run(){return{meta:{changes:Number(database.prepare(this.sql).run(...this.values).changes)}};}
}
const DB={prepare:sql=>new Statement(sql),async batch(statements){database.exec('BEGIN');try{const results=[];for(const statement of statements)results.push(await statement.run());database.exec('COMMIT');return results;}catch(error){database.exec('ROLLBACK');throw error;}}};
const regionsSource=(await readFile(new URL('../lib/regions.ts',import.meta.url),'utf8')).replace("import citiesByRegion from './cities-by-region.json';",'const citiesByRegion='+await readFile(new URL('../lib/cities-by-region.json',import.meta.url),'utf8')+';');
const compile=source=>ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ES2022}}).outputText;
const load=source=>import('data:text/javascript;base64,'+Buffer.from(compile(source)).toString('base64'));
const regions=await load(regionsSource);
globalThis.__automationTest={getCities:regions.getCities};
const source=(await readFile(new URL('../lib/event-automation.ts',import.meta.url),'utf8'))
 .replace("import { getCities } from './regions';",'const getCities=globalThis.__automationTest.getCities;');
const automation=await load(source);
const cityCount=regions.getCities('Пермский край').length;
assert(cityCount>0);
const now=Date.now(),scheduledFor=now-1000;
const template={title:'Дроп — {city}',subtitle:'Розыгрыш в регионе {region}, дата {date}',category:'Электроника',prizeType:'Товар',prizeName:'Колонка',totalTickets:100,ticketPrice:25,imageId:null};
const config={enabled:true,mode:'once',intervalDays:7,scheduledAt:new Date(scheduledFor).toISOString(),nextRunAt:scheduledFor,regions:['Пермский край'],template};
database.prepare("INSERT INTO app_meta(key,value) VALUES('event_automation_config',?)").run(JSON.stringify(config));
const first=await automation.runScheduledEventAutomation(DB,now);
assert.equal(first.enqueued,cityCount,'The scheduler must enqueue every city in the selected region');
assert.equal(first.created,cityCount,'A small city queue should finish in one bounded scheduler tick');
assert.equal(first.failed,0);
assert.equal(database.prepare('SELECT COUNT(*) AS n FROM event_automation_runs').get().n,1);
assert.equal(database.prepare("SELECT status FROM event_automation_runs").get().status,'completed');
assert.equal(database.prepare('SELECT COUNT(*) AS n FROM event_automation_jobs WHERE status=\'created\'').get().n,cityCount);
assert.equal(database.prepare('SELECT COUNT(*) AS n FROM events WHERE region=?').get('Пермский край').n,cityCount);
assert.equal(database.prepare('SELECT COUNT(*) AS n FROM events WHERE is_demo<>0').get().n,0);
assert.equal(database.prepare('SELECT COUNT(*) AS n FROM tickets').get().n,0);
assert.equal(database.prepare('SELECT COUNT(*) AS n FROM ledger').get().n,0);
assert.equal(database.prepare("SELECT COUNT(*) AS n FROM events WHERE title NOT LIKE 'Дроп — %' OR subtitle NOT LIKE '%Пермский край%'").get().n,0);
const persisted=JSON.parse(database.prepare("SELECT value FROM app_meta WHERE key='event_automation_config'").get().value);
assert.equal(persisted.enabled,false,'A one-time schedule disables itself after enqueueing');
assert.equal(persisted.nextRunAt,null);
const second=await automation.runScheduledEventAutomation(DB,now+60_000);
assert.equal(second.enqueued,0);
assert.equal(database.prepare('SELECT COUNT(*) AS n FROM event_automation_runs').get().n,1);
assert.equal(database.prepare('SELECT COUNT(*) AS n FROM events').get().n,cityCount);
console.log('PASS one-time schedule, all selected cities, placeholder expansion, no duplicate runs, no tickets or ledger writes');

const intervalConfig={...config,mode:'interval',enabled:true,intervalDays:3,scheduledAt:new Date(scheduledFor).toISOString(),nextRunAt:scheduledFor};
database.prepare("UPDATE app_meta SET value=? WHERE key='event_automation_config'").run(JSON.stringify(intervalConfig));
const interval=await automation.runScheduledEventAutomation(DB,now);
assert.equal(interval.enqueued,cityCount);
const intervalSaved=JSON.parse(database.prepare("SELECT value FROM app_meta WHERE key='event_automation_config'").get().value);
assert.equal(intervalSaved.enabled,true);
assert(intervalSaved.nextRunAt>now);
assert.equal(database.prepare('SELECT COUNT(*) AS n FROM event_automation_runs').get().n,2);
assert.equal(database.prepare('SELECT COUNT(*) AS n FROM events').get().n,cityCount*2);
console.log('PASS recurring interval advances to the next future run and creates a separate city batch');

database.close();
console.log('Scheduled event automation checks passed.');
