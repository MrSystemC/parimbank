import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { createWebhookWorker, validateMiniAppInitData } from './worker.mjs';
import { createHandler } from './handler.mjs';

const token='123456:ABCDEFGHIJKLMNOPQRSTUVWXYZ_0123456789';
const secret='miniapp-session-secret-with-at-least-32-characters';
const env={
  BOT_ENABLED:'true',TELEGRAM_BOT_USERNAME:'parimbank_bot',TELEGRAM_BOT_TOKEN:token,
  SITE_URL:'https://site.example',SITES_SERVICE_TOKEN:'service-private-secret',
  TELEGRAM_BRIDGE_SECRET:'bridge-secret-that-is-at-least-32-characters',
  MINIAPP_SESSION_SECRET:secret,
};
let now=1_795_000_000_000;
function signedInitData(id='123456789',authDate=Math.floor(now/1000)){
  const fields={auth_date:String(authDate),query_id:'AAEAAAE',user:JSON.stringify({id:Number(id),first_name:'Test',username:'test_user'})};
  const check=Object.entries(fields).sort(([a],[b])=>a<b?-1:a>b?1:0).map(([key,value])=>key+'='+value).join('\n');
  const secretKey=createHmac('sha256','WebAppData').update(token).digest();
  const hash=createHmac('sha256',secretKey).update(check).digest('hex');
  return new URLSearchParams({...fields,hash}).toString();
}
const state={user:{id:'site-user-1',name:'Участник',balance:1200,status:'active'},events:[{id:'event-1',title:'Тестовый дроп',subtitle:'Описание',prizeName:'Приз',prizeType:'Товар',region:'Пермский край',city:'Пермь',totalTickets:100,soldTickets:2,ticketPrice:10,status:'active',startsAt:'2026-11-28T10:00:00Z',archived:false,myTickets:[4]}],transactions:[],requests:[],notifications:[],settings:{participationEnabled:true,coinRequestsEnabled:true},categories:[]};
const calls=[];
const fetchImpl=async(url,init={})=>{
  const target=String(url),method=target.split('/').at(-1);
  if(target.startsWith('https://api.telegram.org/')){
    assert.equal(method,'getMe');
    return Response.json({ok:true,result:{is_bot:true,username:'Parimbank_Bot'}});
  }
  if(target.startsWith('https://site.example/api/telegram/image?')) {
    assert.equal(init.headers['OAI-Sites-Authorization'],'Bearer '+env.SITES_SERVICE_TOKEN);
    assert.equal(init.headers.Authorization,'Bearer '+env.TELEGRAM_BRIDGE_SECRET);
    return new Response(new Uint8Array([137,80,78,71]),{headers:{'Content-Type':'image/png','Content-Length':'4'}});
  }
  assert.equal(target,'https://site.example/api/telegram/bridge');
  const body=JSON.parse(init.body);calls.push(body);
  if(body.kind==='status')return Response.json({linked:true});
  if(body.kind==='state')return Response.json(state);
  if(body.kind==='prepareBuy')return Response.json({intentId:'11111111-1111-4111-8111-111111111111',eventTitle:'Тестовый дроп',quantity:body.quantity,unitPrice:10,totalCost:body.quantity*10,expiresAt:'2026-11-28T23:59:00Z'});
  if(body.kind==='confirmBuy')return Response.json({user:state.user,events:state.events});
  if(body.kind==='requestCoins')return Response.json(state);
  throw new Error('Unexpected bridge operation: '+body.kind);
};
const worker=createWebhookWorker({fetchImpl,logger:{warn(){}},now:()=>now});
const request=(path,options={})=>new Request('https://miniapp.example'+path,{...options,headers:{...(options.headers||{})}});
const sessionResponse=await worker.fetch(request('/api/miniapp/session',{method:'POST',headers:{Origin:'https://miniapp.example','Content-Type':'application/json'},body:JSON.stringify({initData:signedInitData()})}),env,{});
assert.equal(sessionResponse.status,200);
const session=await sessionResponse.json();
assert.equal(session.linked,true);assert.equal(session.siteUrl,'https://site.example');assert.equal(session.state.user.balance,1200);assert.equal(typeof session.token,'string');
assert(!JSON.stringify(session).includes(secret));assert(!JSON.stringify(session).includes(env.TELEGRAM_BRIDGE_SECRET));
const auth={Authorization:'Bearer '+session.token,Origin:'https://miniapp.example','Content-Type':'application/json'};
const stateResponse=await worker.fetch(request('/api/miniapp/state',{headers:auth}),env,{});
assert.equal(stateResponse.status,200);assert.equal((await stateResponse.json()).state.user.id,'site-user-1');
const image=await worker.fetch(request('/api/miniapp/image/11111111-1111-4111-8111-111111111111',{headers:auth}),env,{});
assert.equal(image.status,200);assert.equal(image.headers.get('Content-Type'),'image/png');assert.equal((await image.arrayBuffer()).byteLength,4);
const prepare=await worker.fetch(request('/api/miniapp/prepare-buy',{method:'POST',headers:auth,body:JSON.stringify({eventId:'event-1',quantity:2,requestId:'miniapp-prepare-0001'})}),env,{});
assert.equal(prepare.status,200);assert.equal((await prepare.json()).totalCost,20);
const confirm=await worker.fetch(request('/api/miniapp/confirm-buy',{method:'POST',headers:auth,body:JSON.stringify({intentId:'11111111-1111-4111-8111-111111111111'})}),env,{});
assert.equal(confirm.status,200);
const coin=await worker.fetch(request('/api/miniapp/request-coins',{method:'POST',headers:auth,body:JSON.stringify({amount:500,message:'Хочу участвовать в новом дропе',requestId:'miniapp-coins-0001'})}),env,{});
assert.equal(coin.status,200);
assert.deepEqual(calls.filter(item=>['prepareBuy','confirmBuy','requestCoins'].includes(item.kind)).map(item=>item.kind),['prepareBuy','confirmBuy','requestCoins']);
const badOrigin=await worker.fetch(request('/api/miniapp/request-coins',{method:'POST',headers:{...auth,Origin:'https://evil.example'},body:JSON.stringify({amount:500,message:'test message',requestId:'miniapp-coins-0002'})}),env,{});
assert.equal(badOrigin.status,403);
const invalidAction=await worker.fetch(request('/api/miniapp/prepare-buy',{method:'POST',headers:auth,body:JSON.stringify({eventId:'event-1',quantity:21,requestId:'miniapp-prepare-0002'})}),env,{});
assert.equal(invalidAction.status,400);
const badHash=signedInitData().replace(/hash=[^&]+/,'hash='+('0'.repeat(64)));
const invalidSession=await worker.fetch(request('/api/miniapp/session',{method:'POST',headers:{Origin:'https://miniapp.example','Content-Type':'application/json'},body:JSON.stringify({initData:badHash})}),env,{});
assert.equal(invalidSession.status,401);
const staleData=await worker.fetch(request('/api/miniapp/session',{method:'POST',headers:{Origin:'https://miniapp.example','Content-Type':'application/json'},body:JSON.stringify({initData:signedInitData('123456789',Math.floor(now/1000)-86401)})}),env,{});
assert.equal(staleData.status,401);
const duplicate=signedInitData()+'&auth_date=1';
assert.equal((await validateMiniAppInitData(signedInitData(),token,Math.floor(now/1000))),'123456789');
await assert.rejects(()=>validateMiniAppInitData(duplicate,token,Math.floor(now/1000)));
const expiredNow=now+31*60*1000;
const expiredWorker=createWebhookWorker({fetchImpl,logger:{warn(){}},now:()=>expiredNow});
const expired=await expiredWorker.fetch(request('/api/miniapp/state',{headers:auth}),env,{});
assert.equal(expired.status,401);
const unlinkedFetch=async(url,init={})=>{
  if(String(url).startsWith('https://api.telegram.org/'))return Response.json({ok:true,result:{is_bot:true,username:'Parimbank_Bot'}});
  return Response.json({linked:false});
};
const unlinkedWorker=createWebhookWorker({fetchImpl:unlinkedFetch,logger:{warn(){}},now:()=>now});
const unlinked=await unlinkedWorker.fetch(request('/api/miniapp/session',{method:'POST',headers:{Origin:'https://miniapp.example','Content-Type':'application/json'},body:JSON.stringify({initData:signedInitData()})}),env,{});
assert.equal(unlinked.status,200);assert.equal((await unlinked.json()).linked,false);
const sent=[];
const handler=createHandler({clients:{telegram:async(method,payload)=>{sent.push({method,payload});return{};},bridge:async()=>({linked:true})},siteOrigin:'https://site.example',botUsername:'Parimbank_Bot',miniAppUrl:'https://miniapp.example'});
await handler.handle({update_id:1,message:{chat:{id:123,type:'private'},from:{id:123},text:'/help'}});
const markup=sent.find(item=>item.method==='sendMessage').payload.reply_markup;
assert(markup.inline_keyboard.flat().some(button=>button.web_app?.url==='https://miniapp.example'));
console.log('PASS Telegram initData HMAC, age checks, signed sessions, linked identity, protected read/actions, origin checks, input validation and Mini App launch button.');
