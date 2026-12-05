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
let queue=Promise.resolve();
const DB={prepare:sql=>new Statement(sql),batch(statements){const result=queue.then(async()=>{database.exec('BEGIN');try{const output=[];for(const statement of statements)output.push(await statement.run());database.exec('COMMIT');return output;}catch(error){database.exec('ROLLBACK');throw error;}});queue=result.catch(()=>{});return result;}};
class AuthError extends Error {constructor(message,status=400){super(message);this.status=status;}}
const sessions=[];
const runtime={DB,TELEGRAM_LOGIN_CLIENT_ID:'123456789',TELEGRAM_LOGIN_CLIENT_SECRET:'test-client-secret-0123456789',TELEGRAM_LOGIN_REDIRECT_URI:'https://parimbank.mr-systemc.workers.dev/api/auth/telegram/callback'};
globalThis.__telegramOidcTest={env:runtime,AuthError,createAuthSession:async userId=>sessions.push(userId)};
const load=async source=>{const js=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ES2022}}).outputText;return import('data:text/javascript;base64,'+Buffer.from(js).toString('base64'));};
const auth=await load("export class AuthError extends Error { constructor(message,status=400){super(message);this.status=status;} } export async function createAuthSession(id){globalThis.__telegramOidcTest.sessions.push(id)}".replace("globalThis.__telegramOidcTest.sessions.push(id)","globalThis.__telegramOidcTest.createAuthSession(id)"));
globalThis.__telegramOidcTest.AuthError=auth.AuthError;
const source=(await readFile(new URL('../lib/telegram-login.ts',import.meta.url),'utf8'))
 .replace("import { env } from 'cloudflare:workers';",'const env=globalThis.__telegramOidcTest.env;')
 .replace("import { createAuthSession, AuthError } from './auth';",'const {createAuthSession,AuthError}=globalThis.__telegramOidcTest;');
const login=await load(source);
await DB.batch([
 DB.prepare("INSERT INTO users (id,name,balance,role,status,is_demo,created_at) VALUES ('owner','Owner',0,'owner','active',0,?)").bind(Date.now()),
 DB.prepare("INSERT INTO auth_credentials (user_id,username,password_hash,password_salt,created_at,updated_at) VALUES ('owner','owner','hash','salt',?,?)").bind(Date.now(),Date.now()),
 DB.prepare("INSERT INTO app_meta (key,value) VALUES ('admin_user_id','owner')")
]);

const pair=await crypto.subtle.generateKey({name:'RSASSA-PKCS1-v1_5',modulusLength:2048,publicExponent:new Uint8Array([1,0,1]),hash:'SHA-256'},true,['sign','verify']);
const badPair=await crypto.subtle.generateKey({name:'RSASSA-PKCS1-v1_5',modulusLength:2048,publicExponent:new Uint8Array([1,0,1]),hash:'SHA-256'},true,['sign','verify']);
const jwk=await crypto.subtle.exportKey('jwk',pair.publicKey);jwk.kid='oidc-test-key';jwk.alg='RS256';jwk.use='sig';
const enc=value=>Buffer.from(JSON.stringify(value)).toString('base64url');
const sign=async (nonce,signingKey=pair.privateKey,overrides={})=>{
 const now=Math.floor(Date.now()/1000);
 const header=enc({alg:'RS256',kid:'oidc-test-key',typ:'JWT'});
 const claims={iss:'https://oauth.telegram.org',aud:runtime.TELEGRAM_LOGIN_CLIENT_ID,sub:'1234123412341234123',id:9001001,iat:now,exp:now+300,nonce,name:'Test Telegram User',given_name:'Test',family_name:'Telegram',preferred_username:'test_user',picture:'https://cdn.example.test/avatar.jpg',...overrides};
 const payload=enc(claims),input=header+'.'+payload;
 const signature=await crypto.subtle.sign('RSASSA-PKCS1-v1_5',signingKey,new TextEncoder().encode(input));
 return input+'.'+Buffer.from(signature).toString('base64url');
};
let nextTokenFactory=null,tokenCalls=0,tokenVerifier='',activeNonce='',activeReturnTo='',stateCookie='';
globalThis.fetch=async (input,init)=>{
 const url=String(input);
 if(url==='https://oauth.telegram.org/.well-known/jwks.json')return Response.json({keys:[jwk]});
 if(url==='https://oauth.telegram.org/token'){
  tokenCalls++;
  const form=new URLSearchParams(init.body);
  tokenVerifier=form.get('code_verifier')||'';
  const id_token=await nextTokenFactory(activeNonce);
  return Response.json({access_token:'opaque-test-token',token_type:'Bearer',expires_in:3600,id_token});
 }
 throw new Error('Unexpected network request '+url);
};
async function begin(returnTo='/'){
 const response=await login.beginTelegramLogin(new Request('https://parimbank.mr-systemc.workers.dev/api/auth/telegram/start?return_to='+encodeURIComponent(returnTo)));
 assert.equal(response.status,302);
 stateCookie=response.headers.get('set-cookie').split(';')[0];
 assert.match(response.headers.get('set-cookie'),/HttpOnly; Secure; SameSite=Lax/);
 const authUrl=new URL(response.headers.get('location'));
 assert.equal(authUrl.origin,'https://oauth.telegram.org');
 assert.equal(authUrl.searchParams.get('client_id'),runtime.TELEGRAM_LOGIN_CLIENT_ID);
 assert.equal(authUrl.searchParams.get('response_type'),'code');
 assert.equal(authUrl.searchParams.get('code_challenge_method'),'S256');
 const stateHash=Buffer.from(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(authUrl.searchParams.get('state')))).toString('hex');
 const stateRow=database.prepare('SELECT nonce,return_to FROM telegram_login_states WHERE state_hash=?').get(stateHash);
 activeNonce=stateRow?.nonce||'';activeReturnTo=stateRow?.return_to||'';
 assert.ok(activeNonce);
 return authUrl;
}
async function callback(authUrl,code='one'){
 return login.finishTelegramLogin(new Request('https://parimbank.mr-systemc.workers.dev/api/auth/telegram/callback?code='+code+'&state='+encodeURIComponent(authUrl.searchParams.get('state')),{headers:{Cookie:stateCookie}}));
}
nextTokenFactory=nonce=>sign(nonce);
const first=await begin('/admin?tab=users');
const saved=database.prepare('SELECT code_verifier,nonce FROM telegram_login_states').get();
await assert.rejects(()=>login.finishTelegramLogin(new Request('https://parimbank.mr-systemc.workers.dev/api/auth/telegram/callback?code=missing-cookie&state='+encodeURIComponent(first.searchParams.get('state')))),error=>error.status===400);
assert.equal(Buffer.from(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(saved.code_verifier))).toString('base64url'),first.searchParams.get('code_challenge'),'PKCE challenge matches stored verifier');
const firstResponse=await callback(first);
assert.equal(firstResponse.status,303);
assert.equal(new URL(firstResponse.headers.get('location')).pathname,'/admin');
const created=database.prepare("SELECT id,name,role,status,balance FROM users WHERE id<>'owner'").get();
assert.ok(created.id);
assert.equal(created.role,'user');
assert.equal(created.status,'active');
assert.equal(created.balance,0);
assert.equal(database.prepare('SELECT COUNT(*) AS n FROM users').get().n,2);
assert.equal(database.prepare('SELECT COUNT(*) AS n FROM telegram_auth_identities').get().n,1);
assert.equal(database.prepare('SELECT COUNT(*) AS n FROM telegram_links WHERE user_id=? AND expires_at>?').get(created.id,Date.now()).n,1);
assert.deepEqual(sessions,[created.id]);
const callsAfterFirst=tokenCalls;
await assert.rejects(()=>callback(first,'replay'),error=>error.status===400);
assert.equal(tokenCalls,callsAfterFirst,'Consumed OIDC state cannot be replayed');

const second=await begin('/');
const secondResponse=await callback(second,'two');
assert.equal(secondResponse.status,303);
assert.equal(database.prepare('SELECT COUNT(*) AS n FROM users').get().n,2,'Returning Telegram user must not create a duplicate account');
assert.equal(database.prepare('SELECT COUNT(*) AS n FROM telegram_auth_identities').get().n,1);
assert.equal(sessions.at(-1),created.id);

const invalidSignature=await begin('/');
nextTokenFactory=nonce=>sign(nonce,badPair.privateKey);
await assert.rejects(()=>callback(invalidSignature,'bad-signature'),error=>error.status===401);
nextTokenFactory=nonce=>sign(nonce);
const badNonce=await begin('/');
nextTokenFactory=nonce=>sign('wrong-nonce');
await assert.rejects(()=>callback(badNonce,'bad-nonce'),error=>error.status===401);
nextTokenFactory=nonce=>sign(nonce);
const invalidTelegramId=await begin('/');
nextTokenFactory=nonce=>sign(nonce,pair.privateKey,{id:'not-a-telegram-id'});
await assert.rejects(()=>callback(invalidTelegramId,'invalid-telegram-id'),error=>error.status===401);
nextTokenFactory=nonce=>sign(nonce);

await DB.batch([
 DB.prepare("INSERT INTO users (id,name,balance,role,status,is_demo,created_at) VALUES ('legacy','Legacy User',77,'user','active',0,?)").bind(Date.now()),
 DB.prepare("INSERT INTO telegram_links (id,user_id,telegram_id,username,linked_at,expires_at) VALUES ('legacy-link','legacy','9001002','legacy_user',?,?)").bind(Date.now(),Date.now()-1000)
]);
const legacyAuth=await begin('/');
nextTokenFactory=nonce=>sign(nonce,pair.privateKey,{id:9001002,preferred_username:'legacy_user',name:'Legacy Telegram'});
await callback(legacyAuth,'legacy');
assert.equal(database.prepare("SELECT COUNT(*) AS n FROM users WHERE id='legacy'").get().n,1);
assert.equal(database.prepare("SELECT user_id FROM telegram_auth_identities WHERE telegram_id='9001002'").get().user_id,'legacy');
assert.equal(database.prepare("SELECT balance FROM users WHERE id='legacy'").get().balance,77);
nextTokenFactory=nonce=>sign(nonce);

await DB.batch([
 DB.prepare("INSERT INTO users (id,name,balance,role,status,is_demo,created_at) VALUES ('blocked','Blocked',0,'user','blocked',0,?)").bind(Date.now()),
 DB.prepare("INSERT INTO telegram_auth_identities (telegram_id,user_id,created_at,last_login_at) VALUES ('9001003','blocked',?,?)").bind(Date.now(),Date.now()),
 DB.prepare("INSERT INTO users (id,name,balance,role,status,is_demo,created_at) VALUES ('revoked','Revoked',0,'user','active',0,?)").bind(Date.now()),
 DB.prepare("INSERT INTO telegram_auth_identities (telegram_id,user_id,created_at,last_login_at,revoked_at,revocation_reason) VALUES ('9001004','revoked',?,?,?,'admin revoked')").bind(Date.now(),Date.now(),Date.now())
]);
const blockedAuth=await begin('/');
nextTokenFactory=nonce=>sign(nonce,pair.privateKey,{id:9001003});
await assert.rejects(()=>callback(blockedAuth,'blocked'),error=>error.status===403);
const revokedAuth=await begin('/');
nextTokenFactory=nonce=>sign(nonce,pair.privateKey,{id:9001004});
await assert.rejects(()=>callback(revokedAuth,'revoked'),error=>error.status===403);
nextTokenFactory=nonce=>sign(nonce);

const unsafeReturn=await begin('https://evil.example');
assert.equal(activeReturnTo,'/','External return URLs are reduced to the local home page');
const originalFetch=globalThis.fetch;
const originalConsoleError=console.error;
const diagnosticLogs=[];
let observedTokenRedirectMode='';
let observedJwksRedirectMode='';
console.error=(...args)=>diagnosticLogs.push(args);
globalThis.fetch=async (input,init)=>{
  if(String(input)==='https://oauth.telegram.org/token') {
    observedTokenRedirectMode=init?.redirect||'';
    throw new TypeError('fetch failed');
  }
  return originalFetch(input,init);
};
const networkFailure=await begin('/');
await assert.rejects(()=>callback(networkFailure,'network-failure'),error=>error instanceof TypeError);
assert.ok(diagnosticLogs.some(args=>args[1]?.stage==='fetch-token-endpoint'),'Token endpoint network failures must identify the exact failing stage');
assert.ok(diagnosticLogs.some(args=>args[1]?.diagnostic==='fetch failed'),'Safe diagnostic should preserve a non-sensitive network error message');
assert.equal(observedTokenRedirectMode,'manual','Token exchange must never auto-follow redirects');
globalThis.fetch=async (input,init)=>{
  if(String(input)==='https://oauth.telegram.org/token') {
    observedTokenRedirectMode=init?.redirect||'';
    return new Response(null,{status:302,headers:{Location:'https://attacker.invalid/collect'}});
  }
  return originalFetch(input,init);
};
const redirectAttempt=await begin('/');
await assert.rejects(()=>callback(redirectAttempt,'redirect-attempt'),error=>error.status===502);
assert.equal(observedTokenRedirectMode,'manual','Redirect responses must be inspected without following them');
const originalDateNow=Date.now;
Date.now=()=>originalDateNow()+11*60*1000;
globalThis.fetch=async (input,init)=>{
  if(String(input)==='https://oauth.telegram.org/token') {
    return Response.json({id_token:await nextTokenFactory(activeNonce)});
  }
  if(String(input)==='https://oauth.telegram.org/.well-known/jwks.json') {
    observedJwksRedirectMode=init?.redirect||'';
    return new Response(null,{status:302,headers:{Location:'https://attacker.invalid/jwks'}});
  }
  throw new Error('Unexpected URL');
};
const jwksRedirectAttempt=await begin('/');
nextTokenFactory=nonce=>sign(nonce);
await assert.rejects(()=>callback(jwksRedirectAttempt,'jwks-redirect'),error=>error.status===502);
assert.equal(observedJwksRedirectMode,'manual','JWKS redirects must be rejected without following them');
Date.now=originalDateNow;
globalThis.fetch=originalFetch;
console.error=originalConsoleError;
console.log('PASS Telegram OIDC: PKCE/state/nonce, RS256/JWKS verification, single-use callback, safe return path, account provisioning, legacy link migration, session issuance, blocked and revoked identity guards');
