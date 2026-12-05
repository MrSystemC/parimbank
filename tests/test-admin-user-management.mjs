import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFile,readdir } from 'node:fs/promises';
import ts from 'typescript';

const database=new DatabaseSync(':memory:');database.exec('PRAGMA foreign_keys=ON');
for(const file of (await readdir(new URL('../drizzle/',import.meta.url))).filter(file=>file.endsWith('.sql')).sort())database.exec(await readFile(new URL('../drizzle/'+file,import.meta.url),'utf8'));
class Statement {
 constructor(sql,values=[]){this.sql=sql;this.values=values;}
 bind(...values){return new Statement(this.sql,values);}
 async first(){return database.prepare(this.sql).get(...this.values)||null;}
 async all(){return {results:database.prepare(this.sql).all(...this.values)};}
 async run(){return {meta:{changes:Number(database.prepare(this.sql).run(...this.values).changes)}};}
}
const DB={prepare:sql=>new Statement(sql),async batch(statements){database.exec('BEGIN');try{const out=[];for(const s of statements)out.push(await s.run());database.exec('COMMIT');return out;}catch(e){database.exec('ROLLBACK');throw e;}}};
class AppError extends Error{constructor(message,status=400){super(message);this.status=status;}}
let actorId='owner',actorRole='owner';
globalThis.__adminUserTest={env:{DB},AppError,hashPassword:async password=>({hash:'pbkdf2-test-'+password,salt:'test-salt'}),getAdministrativeContext:async()=>({db:DB,id:actorId,role:actorRole,status:'active'})};
const source=(await readFile(new URL('../lib/admin-user-management.ts',import.meta.url),'utf8'))
 .replace("import { env } from 'cloudflare:workers';",'const env=globalThis.__adminUserTest.env;')
 .replace("import { hashPassword } from './auth';",'const {hashPassword}=globalThis.__adminUserTest;')
 .replace("import { AppError } from './event-service';",'const {AppError}=globalThis.__adminUserTest;')
 .replace("import { getAdministrativeContext } from './event-service';",'const {getAdministrativeContext}=globalThis.__adminUserTest;');
const js=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ES2022}}).outputText;
const service=await import('data:text/javascript;base64,'+Buffer.from(js).toString('base64'));
const timestamp=Date.now();
await DB.batch([
 DB.prepare("INSERT INTO users (id,name,balance,role,status,is_demo,created_at) VALUES ('owner','Owner',0,'owner','active',0,?)").bind(timestamp),
 DB.prepare("INSERT INTO users (id,name,balance,role,status,is_demo,created_at) VALUES ('member','Member',555,'user','active',0,?)").bind(timestamp),
 DB.prepare("INSERT INTO users (id,name,balance,role,status,is_demo,created_at) VALUES ('telegram_only','Telegram Only',77,'user','active',0,?)").bind(timestamp),
 DB.prepare("INSERT INTO app_meta (key,value) VALUES ('admin_user_id','owner')"),
 DB.prepare("INSERT INTO auth_credentials (user_id,username,password_hash,password_salt,created_at,updated_at) VALUES ('owner','owner','owner-hash','owner-salt',?,?)").bind(timestamp,timestamp),
 DB.prepare("INSERT INTO auth_credentials (user_id,username,password_hash,password_salt,created_at,updated_at) VALUES ('member','member','old-hash','old-salt',?,?)").bind(timestamp,timestamp),
 DB.prepare("INSERT INTO user_profiles (user_id,email,email_verified_at,updated_at,updated_by) VALUES ('member','old@example.test',?,?,'owner')").bind(timestamp,timestamp),
 DB.prepare("INSERT INTO auth_sessions (token_hash,user_id,created_at,last_seen_at,expires_at) VALUES ('session-member','member',?,?,?)").bind(timestamp,timestamp,timestamp+100000),
 DB.prepare("INSERT INTO auth_sessions (token_hash,user_id,created_at,last_seen_at,expires_at) VALUES ('session-telegram','telegram_only',?,?,?)").bind(timestamp,timestamp,timestamp+100000),
 DB.prepare("INSERT INTO telegram_auth_identities (telegram_id,user_id,username,created_at,last_login_at) VALUES ('9002001','member','member_tg',?,?)").bind(timestamp,timestamp),
 DB.prepare("INSERT INTO telegram_links (id,user_id,telegram_id,username,linked_at,expires_at) VALUES ('link-member','member','9002001','member_tg',?,?)").bind(timestamp,timestamp+100000),
 DB.prepare("INSERT INTO telegram_auth_identities (telegram_id,user_id,username,created_at,last_login_at) VALUES ('9002002','telegram_only','only_tg',?,?)").bind(timestamp,timestamp),
 DB.prepare("INSERT INTO telegram_links (id,user_id,telegram_id,username,linked_at,expires_at) VALUES ('link-telegram','telegram_only','9002002','only_tg',?,?)").bind(timestamp,timestamp+100000),
]);
const request=body=>new Request('https://site.test/api/admin/users/manage',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
const base={userId:'member',name:'Member Updated',username:'member_new',email:'new@example.test',newPassword:'StrongPassword123!',reason:'Плановое обновление данных',revokeSessions:false,disconnectTelegram:false};
const result=await service.manageUserAccount(request(base));
assert.equal(result.ok,true);
assert.equal(result.passwordChanged,true);
assert.equal(result.sessionsRevoked,true,'Password reset always revokes all sessions');
assert.equal(database.prepare("SELECT name,balance,role FROM users WHERE id='member'").get().name,'Member Updated');
assert.equal(database.prepare("SELECT balance FROM users WHERE id='member'").get().balance,555,'Balance is not changed by account management');
assert.equal(database.prepare("SELECT username,password_hash FROM auth_credentials WHERE user_id='member'").get().username,'member_new');
assert.equal(database.prepare("SELECT password_hash FROM auth_credentials WHERE user_id='member'").get().password_hash,'pbkdf2-test-StrongPassword123!');
assert.equal(database.prepare("SELECT email,email_verified_at FROM user_profiles WHERE user_id='member'").get().email,'new@example.test');
assert.equal(database.prepare("SELECT email_verified_at FROM user_profiles WHERE user_id='member'").get().email_verified_at,null,'Admin-set email is not marked verified');
assert.equal(database.prepare("SELECT COUNT(*) AS n FROM auth_sessions WHERE user_id='member'").get().n,0);
assert.equal(database.prepare("SELECT COUNT(*) AS n FROM admin_audit WHERE action='user.account_managed' AND target_id='member'").get().n,1);

await DB.prepare("INSERT INTO auth_sessions (token_hash,user_id,created_at,last_seen_at,expires_at) VALUES ('session-keep','member',?,?,?)").bind(timestamp,timestamp,timestamp+100000).run();
await service.manageUserAccount(request({...base,name:'Member Updated',username:'member_renamed',email:'new@example.test',newPassword:'',reason:'Изменение логина',revokeSessions:false,disconnectTelegram:false}));
assert.equal(database.prepare("SELECT username FROM auth_credentials WHERE user_id='member'").get().username,'member_renamed');
assert.equal(database.prepare("SELECT COUNT(*) AS n FROM auth_sessions WHERE user_id='member'").get().n,1,'Non-password profile edits keep sessions unless requested');

await service.manageUserAccount(request({...base,name:'Member Updated',username:'member_renamed',email:'new@example.test',newPassword:'',reason:'Отключение Telegram',revokeSessions:false,disconnectTelegram:true}));
assert.ok(database.prepare("SELECT revoked_at FROM telegram_auth_identities WHERE telegram_id='9002001'").get().revoked_at);
assert.equal(database.prepare("SELECT COUNT(*) AS n FROM telegram_links WHERE user_id='member'").get().n,0);
assert.equal(database.prepare("SELECT COUNT(*) AS n FROM auth_sessions WHERE user_id='member'").get().n,0,'Telegram unlink revokes sessions');

await assert.rejects(()=>service.manageUserAccount(request({userId:'telegram_only',name:'Telegram Only',username:'',email:'',newPassword:'',reason:'Отключить Telegram',revokeSessions:false,disconnectTelegram:true})),error=>error.status===409);
await service.manageUserAccount(request({userId:'telegram_only',name:'Telegram Only',username:'telegram_only',email:'only@example.test',newPassword:'AnotherStrong123!',reason:'Добавить резервный способ входа',revokeSessions:false,disconnectTelegram:true}));
assert.equal(database.prepare("SELECT username FROM auth_credentials WHERE user_id='telegram_only'").get().username,'telegram_only');
assert.ok(database.prepare("SELECT revoked_at FROM telegram_auth_identities WHERE telegram_id='9002002'").get().revoked_at);
assert.equal(database.prepare("SELECT COUNT(*) AS n FROM telegram_links WHERE user_id='telegram_only'").get().n,0);

await assert.rejects(()=>service.manageUserAccount(request({...base,userId:'owner'})),error=>error.status===403);
actorId='member';actorRole='admin';
await assert.rejects(()=>service.manageUserAccount(request({...base,userId:'telegram_only'})),error=>error.status===403,'An administrator cannot manage their own account');
actorId='owner';actorRole='owner';
await assert.rejects(()=>service.manageUserAccount(request({...base,userId:'telegram_only',username:'telegram_only',newPassword:'',email:'new@example.test'})),error=>error.status===409,'Duplicate contact email is rejected');
await assert.rejects(()=>service.manageUserAccount(request({...base,userId:'telegram_only',username:'member_renamed',newPassword:'AnotherStrong123!',email:'only2@example.test'})),error=>error.status===409,'Duplicate username is rejected');
console.log('PASS admin account management: profile/email/login updates, password reset, forced session revocation, Telegram unlink, Telegram-only recovery guard, owner/self protection, uniqueness and preserved balance');
