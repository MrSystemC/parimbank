import type { EventAutomationConfig, EventAutomationTemplate } from './event-types';
import { getCities } from './regions';

type Row = Record<string, unknown>;
const JOBS_PER_TICK = 33;
const JOB_LEASE_MS = 120_000;

function escapeText(value:string,city:string,region:string,scheduledFor:number):string {
  const date=new Date(scheduledFor).toLocaleDateString('ru-RU',{timeZone:'UTC'});
  return value.replaceAll('{city}',city||region).replaceAll('{region}',region).replaceAll('{date}',date);
}

function targets(config:EventAutomationConfig):{region:string;city:string}[] {
  const output:{region:string;city:string}[]=[];
  const seen=new Set<string>();
  for(const region of config.regions) {
    const cities=getCities(region);
    for(const city of cities.length?cities:['']) {
      const key=region+'\u0000'+city;
      if(!seen.has(key)){seen.add(key);output.push({region,city});}
    }
  }
  return output;
}

async function enqueueDueRun(db:D1Database,config:EventAutomationConfig,now:number):Promise<number> {
  if(!config.enabled||!config.nextRunAt||config.nextRunAt>now)return 0;
  const scheduledFor=config.nextRunAt,runId='auto-run-'+scheduledFor;
  const list=targets(config);
  await db.prepare(`INSERT OR IGNORE INTO event_automation_runs(id,scheduled_for,status,template_json,total_jobs,created_at)
    VALUES(?,?,'queued',?,?,?)`).bind(runId,scheduledFor,JSON.stringify(config.template),list.length,now).run();
  for(let offset=0;offset<list.length;offset+=100) {
    const chunk=list.slice(offset,offset+100),values:string[]=[];
    const params:unknown[]=[];
    for(const target of chunk) {
      values.push('(?,?,?,?,?)');
      params.push(crypto.randomUUID(),runId,target.region,target.city,now);
    }
    await db.prepare(`INSERT OR IGNORE INTO event_automation_jobs(id,run_id,region,city,created_at) VALUES ${values.join(',')}`).bind(...params).run();
  }
  const next=config.mode==='once'?null:(()=>{let value=scheduledFor+config.intervalDays*86_400_000;while(value<=now)value+=config.intervalDays*86_400_000;return value;})();
  const updated:EventAutomationConfig={...config,enabled:config.mode==='once'?false:config.enabled,scheduledAt:next?new Date(next).toISOString():config.scheduledAt,nextRunAt:next};
  await db.prepare("INSERT INTO app_meta(key,value) VALUES('event_automation_config',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").bind(JSON.stringify(updated)).run();
  return list.length;
}

async function processJobs(db:D1Database,now:number):Promise<{created:number;failed:number}> {
  const rows=(await db.prepare(`SELECT j.id,j.run_id,j.region,j.city,j.lease_until,r.scheduled_for,r.template_json
    FROM event_automation_jobs j JOIN event_automation_runs r ON r.id=j.run_id
    WHERE j.status='pending' OR (j.status='processing' AND COALESCE(j.lease_until,0)<?)
    ORDER BY r.scheduled_for,j.created_at,j.id LIMIT ?`).bind(now,JOBS_PER_TICK).all<Row>()).results;
  let created=0,failed=0;
  for(const row of rows) {
    const id=String(row.id),runId=String(row.run_id),region=String(row.region),city=String(row.city),scheduledFor=Number(row.scheduled_for);
    const token=crypto.randomUUID(),leaseUntil=now+JOB_LEASE_MS;
    const claim=await db.prepare(`UPDATE event_automation_jobs SET status='processing',lease_token=?,lease_until=?
      WHERE id=? AND (status='pending' OR (status='processing' AND COALESCE(lease_until,0)<?))`).bind(token,leaseUntil,id,now).run();
    if(!claim.meta.changes)continue;
    try {
      const template=JSON.parse(String(row.template_json)) as EventAutomationTemplate;
      const eventId='auto-'+id;
      const title=escapeText(template.title,city,region,scheduledFor).slice(0,100);
      const subtitle=escapeText(template.subtitle,city,region,scheduledFor).slice(0,500);
      const startsAt=scheduledFor;
      const status=startsAt>now?'scheduled':'active';
      const categoryKey=template.category.normalize('NFKC').trim().replace(/\s+/gu,' ').toLocaleLowerCase('ru').replace(/ё/g,'е');
      const imageId=template.imageId||null;
      await db.prepare(`INSERT OR IGNORE INTO events
        (id,title,subtitle,region,city,category,image_key,total_tickets,sold_tickets,ticket_price,status,starts_at,created_at,is_demo,prize_type,prize_name,image_id)
        SELECT ?,?,?,?,?,?,?,?,0,?,?,?,?,0,?,?,?
        WHERE EXISTS(SELECT 1 FROM category_registry WHERE normalized_name=?)
          AND (? IS NULL OR EXISTS(SELECT 1 FROM prize_images WHERE id=?))`)
        .bind(eventId,title,subtitle,region,city,template.category,imageId?'uploaded':'none',template.totalTickets,template.ticketPrice,status,startsAt,now,template.prizeType,template.prizeName,imageId,categoryKey,imageId,imageId).run();
      const finish=await db.prepare(`UPDATE event_automation_jobs SET status=CASE WHEN EXISTS(SELECT 1 FROM events WHERE id=?) THEN 'created' ELSE 'failed' END,
        event_id=CASE WHEN EXISTS(SELECT 1 FROM events WHERE id=?) THEN ? ELSE NULL END,
        error=CASE WHEN EXISTS(SELECT 1 FROM events WHERE id=?) THEN NULL ELSE 'Категория или изображение шаблона больше не существует' END,
        lease_token=NULL,lease_until=NULL
        WHERE id=? AND lease_token=?`).bind(eventId,eventId,eventId,eventId,id,token).run();
      if(finish.meta.changes) {
        const state=await db.prepare('SELECT status FROM event_automation_jobs WHERE id=?').bind(id).first<Row>();
        if(state?.status==='created')created++;else failed++;
      }
    } catch(error) {
      const message=(error instanceof Error?error.message:'Неизвестная ошибка').slice(0,300);
      await db.prepare(`UPDATE event_automation_jobs SET status='failed',error=?,lease_token=NULL,lease_until=NULL WHERE id=? AND lease_token=?`).bind(message,id,token).run();
      failed++;
    }
  }
  return {created,failed};
}

async function refreshRuns(db:D1Database,now:number):Promise<void> {
  await db.prepare(`UPDATE event_automation_runs SET
    created_jobs=(SELECT COUNT(*) FROM event_automation_jobs WHERE run_id=event_automation_runs.id AND status='created'),
    failed_jobs=(SELECT COUNT(*) FROM event_automation_jobs WHERE run_id=event_automation_runs.id AND status='failed'),
    status=CASE
      WHEN EXISTS(SELECT 1 FROM event_automation_jobs WHERE run_id=event_automation_runs.id AND status IN ('pending','processing')) THEN 'running'
      WHEN EXISTS(SELECT 1 FROM event_automation_jobs WHERE run_id=event_automation_runs.id AND status='failed') THEN 'partial'
      ELSE 'completed' END,
    completed_at=CASE WHEN NOT EXISTS(SELECT 1 FROM event_automation_jobs WHERE run_id=event_automation_runs.id AND status IN ('pending','processing')) THEN COALESCE(completed_at,?) ELSE NULL END
    WHERE status IN ('queued','running')`).bind(now).run();
}

export async function runScheduledEventAutomation(db:D1Database,now=Date.now()):Promise<{enqueued:number;created:number;failed:number}> {
  const configRow=await db.prepare("SELECT value FROM app_meta WHERE key='event_automation_config'").first<Row>();
  let enqueued=0;
  if(configRow?.value) {
    try { enqueued=await enqueueDueRun(db,JSON.parse(String(configRow.value)) as EventAutomationConfig,now); }
    catch(error){console.error('Event automation enqueue failed',error);}
  }
  const processed=await processJobs(db,now);
  await refreshRuns(db,now);
  return {enqueued,...processed};
}
