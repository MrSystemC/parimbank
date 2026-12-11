// Run the actual Worker modules in workerd. Every outbound request is mocked;
// no account, credential, Telegram API or Site is contacted by this test.
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { readFile } from 'node:fs/promises';
import miniflareModule from 'miniflare';
const { Miniflare, Log, LogLevel } = miniflareModule;
import { eventRef } from './handler.mjs';

const bindings={
  BOT_ENABLED:'true', TELEGRAM_BOT_TOKEN:'123456:FAKE_RUNTIME_TOKEN_01234567890123456789',
  TELEGRAM_BOT_USERNAME:'parimbank_bot', TELEGRAM_WEBHOOK_SECRET:'runtime_test_webhook_secret_0123456789',
  SITE_URL:'https://site.example', SITES_SERVICE_TOKEN:'fake-runtime-site-service-token',
  TELEGRAM_BRIDGE_SECRET:'fake-runtime-bridge-secret-0123456789',
};
const calls=[];
let redirectBridge=false;
const outboundService={
  type:'fetcher',
  handler:async request=>{
    const url=new URL(request.url);
    const rawBody=request.body?await request.clone().text():'';
    const body=rawBody?JSON.parse(rawBody):null;
    calls.push({origin:url.origin,path:url.pathname,headers:new Headers(request.headers),body});
    if(url.origin==='https://api.telegram.org'){
      const method=url.pathname.split('/').at(-1);
      assert(['getMe','sendMessage','answerCallbackQuery'].includes(method),'Unexpected Telegram API method');
      return Response.json({ok:true,result:method==='getMe'?{id:123456,is_bot:true,username:'Parimbank_Bot'}:{message_id:1}});
    }
    if(url.origin===bindings.SITE_URL){
      assert.equal(url.pathname,'/api/telegram/bridge');
      if(redirectBridge)return new Response(null,{status:302,headers:{location:'https://credential-sink.invalid/collect'}});
      assert(['status','state','requestCoins'].includes(body?.kind));
      return Response.json(body.kind==='status'?{linked:true}:body.kind==='state'?state:{state});
    }
    throw new Error('Unexpected outbound request origin');
  },
};
const state={
  user:{id:'participant',name:'Участник',balance:1500,status:'active',role:'user',isAdmin:false,isOwner:false},
  events:[{id:'runtime-event',title:'Приз из общего каталога',subtitle:'Описание',prizeName:'Подарочный набор',prizeType:'Товар',region:'Пермский край',city:'Пермь',category:'Для дома',totalTickets:100,soldTickets:0,ticketPrice:100,status:'active',startsAt:'2026-01-01T00:00:00.000Z',archived:false,myTickets:[]}],
  transactions:[],requests:[],notifications:[],settings:{participationEnabled:true,coinRequestsEnabled:true},categories:['Для дома'],
};
const moduleNames=['worker.mjs','client.mjs','handler.mjs','miniapp/ticket-number.mjs'];
const modules=Object.fromEntries(await Promise.all(moduleNames.map(async name=>[
  name,{type:'esm',contents:await readFile(new URL(`./${name}`,import.meta.url),'utf8')},
])));
const modulesRoot=fileURLToPath(new URL('./',import.meta.url));
const envBindings=values=>Object.fromEntries(Object.entries(values).map(([name,value])=>[name,{type:'text',value}]));
const workerOptions={
  config:{
    name:'telegram-runtime-test',
    compatibilityDate:'2026-05-15',
    compatibilityFlags:['nodejs_compat'],
    env:envBindings({BOT_ENABLED:'false'}),
    manifest:{
      mainModule:'worker.mjs',
      modulesRoot,
      modules,
    },
  },
  dev:{outboundService},
};
const options={cf:false,log:new Log(LogLevel.NONE),workers:[workerOptions]};
const miniflare=new Miniflare(options);
const update=(text,id)=>({update_id:id,message:{message_id:id,chat:{id:123,type:'private'},from:{id:123,is_bot:false},text}});
const request=(body,secret=bindings.TELEGRAM_WEBHOOK_SECRET)=>miniflare.dispatchFetch('https://worker.example/webhook',{method:'POST',headers:{'Content-Type':'application/json','X-Telegram-Bot-Api-Secret-Token':secret},body:JSON.stringify(body)});
try{
  let response=await miniflare.dispatchFetch('https://worker.example/health');
  assert.equal(response.status,200);assert.deepEqual(await response.json(),{ok:true,enabled:false});
  response=await request(update('/events',1));assert.equal(response.status,503);assert.equal(calls.length,0);
  await miniflare.setOptions({
    ...options,
    workers:[{
      ...workerOptions,
      config:{...workerOptions.config,env:envBindings(bindings)},
    }],
  });
  response=await miniflare.dispatchFetch('https://worker.example/health');assert.deepEqual(await response.json(),{ok:true,enabled:true});
  response=await request(update('/events',2),'not-the-secret');assert.equal(response.status,401);assert.equal(calls.length,0);
  console.log('PASS workerd module import, credential-free paused default, health and webhook header authentication');

  response=await request(update('/events',3));assert.equal(response.status,200);assert.deepEqual(await response.json(),{ok:true});
  let sent=calls.filter(call=>call.path.endsWith('/sendMessage')).at(-1);
  assert.match(sent.body.text,/Приз из общего каталога/);
  assert.equal(sent.body.reply_markup.inline_keyboard[0][0].callback_data,`event:${eventRef('runtime-event')}`,'The shared handler must execute node:crypto hashing inside workerd');
  response=await request(update('/coins',4));assert.equal(response.status,200);
  sent=calls.filter(call=>call.path.endsWith('/sendMessage')).at(-1);
  assert.match(sent.body.text,/бесплатные игровые монеты/);
  const amounts=sent.body.reply_markup.inline_keyboard[0].map(item=>item.callback_data);
  assert(amounts.every(value=>/^coinsAmount:(500|1000|2000):[A-Za-z0-9_-]{11}$/.test(value)),'Node randomBytes and Buffer must work in the deployed handler');
  response=await request(update('/coins 700 Хочу участвовать',5));assert.equal(response.status,200);
  const requested=calls.filter(call=>call.origin===bindings.SITE_URL&&call.body?.kind==='requestCoins').at(-1);
  assert.deepEqual(requested.body,{amount:700,message:'Хочу участвовать',requestId:'tg-coins-update-5',telegramId:'123',kind:'requestCoins',chatType:'private'});
  assert.equal(calls.filter(call=>call.path.endsWith('/getMe')).length,1,'Completed identity checks may be cached within an isolate');
  for(const call of calls){
    if(call.origin===bindings.SITE_URL){assert.equal(call.headers.get('authorization'),`Bearer ${bindings.TELEGRAM_BRIDGE_SECRET}`);assert.equal(call.headers.get('oai-sites-authorization'),`Bearer ${bindings.SITES_SERVICE_TOKEN}`);}
    else{assert.equal(call.origin,'https://api.telegram.org');assert.equal(call.headers.get('authorization'),null);assert.equal(call.headers.get('oai-sites-authorization'),null);}
  }
  console.log('PASS workerd /events and /coins through the real shared handler, Node crypto, stable request keys and separated credentials');

  redirectBridge=true;
  const before=calls.length;response=await request(update('/events',6));assert.equal(response.status,503);
  const rejectedCalls=calls.slice(before);
  assert.equal(rejectedCalls.length,1);assert.equal(rejectedCalls[0].origin,bindings.SITE_URL);
  assert.equal(calls.some(call=>call.origin==='https://credential-sink.invalid'),false,'Manual redirect handling must refuse credential forwarding before a second outbound request');
  assert.equal(response.headers.get('Retry-After'),'5');
  console.log('PASS workerd manual redirect refusal and retry response without credentials leaving the configured origins');

  const bound = new Miniflare({ log:new Log(LogLevel.NONE), workers:[
    { ...options, name:'telegram-worker', bindings:{ ...bindings, MINIAPP_SESSION_SECRET:'fake-runtime-miniapp-secret-0123456789' }, serviceBindings:{ PARIMBANK_SITE:'parimbank' } },
    {
      name:'parimbank', modules:true, compatibilityDate:options.compatibilityDate,
      bindings:{
        SITE_URL:bindings.SITE_URL,
        BRIDGE_SECRET:bindings.TELEGRAM_BRIDGE_SECRET,
        SERVICE_TOKEN:bindings.SITES_SERVICE_TOKEN,
        STATE_JSON:JSON.stringify(state),
      },
      script:`export default { async fetch(request, env) {
        const url = new URL(request.url);
        if (url.origin !== env.SITE_URL || request.headers.get('Authorization') !== 'Bearer ' + env.BRIDGE_SECRET ||
            request.headers.get('OAI-Sites-Authorization') !== 'Bearer ' + env.SERVICE_TOKEN) return new Response(null, { status:401 });
        if (request.method === 'POST' && url.pathname === '/api/telegram/bridge') {
          if (request.headers.get('Content-Type') !== 'application/json') return new Response(null, { status:415 });
          const body = await request.json();
          if (body.telegramId !== '123' || body.chatType !== 'private') return new Response(null, { status:400 });
          if (body.kind === 'status') return Response.json({ linked:true });
          if (body.kind === 'state') return Response.json(JSON.parse(env.STATE_JSON));
        }
        if (request.method === 'GET' && url.pathname === '/api/telegram/image' && url.searchParams.get('telegramId') === '123') {
          if (url.searchParams.get('imageId') === '11111111-1111-4111-8111-111111111111') {
            return new Response(new Uint8Array([137,80,78,71]), { headers:{ 'Content-Type':'image/png' } });
          }
          return Response.redirect('https://credential-sink.invalid/collect', 302);
        }
        return new Response(null, { status:404 });
      } };`,
    },
  ] });
  try {
    const outerCalls = calls.length;
    response = await bound.dispatchFetch('https://worker.example/webhook', {
      method:'POST', headers:{ 'Content-Type':'application/json', 'X-Telegram-Bot-Api-Secret-Token':bindings.TELEGRAM_WEBHOOK_SECRET },
      body:JSON.stringify(update('/events',7)),
    });
    assert.equal(response.status,200);
    assert.match(calls.at(-1).body.text,/Приз из общего каталога/);

    const fields = { auth_date:String(Math.floor(Date.now()/1000)), user:JSON.stringify({ id:123 }) };
    const signed = Object.entries(fields).map(([key,value])=>key+'='+value).join('\n');
    const secret = createHmac('sha256','WebAppData').update(bindings.TELEGRAM_BOT_TOKEN).digest();
    const hash = createHmac('sha256',secret).update(signed).digest('hex');
    response = await bound.dispatchFetch('https://worker.example/api/miniapp/session', {
      method:'POST', headers:{ 'Content-Type':'application/json' }, body:JSON.stringify({ initData:new URLSearchParams({ ...fields, hash }).toString() }),
    });
    assert.equal(response.status,200);
    const session = await response.json();
    assert.equal(session.linked,true);
    assert.equal(session.siteUrl,bindings.SITE_URL);
    assert.deepEqual(session.state,state);
    const image = id => bound.dispatchFetch('https://worker.example/api/miniapp/image/'+id, { headers:{ Authorization:'Bearer '+session.token } });
    response = await image('11111111-1111-4111-8111-111111111111');
    assert.equal(response.status,200);
    assert.equal(response.headers.get('Content-Type'),'image/png');
    assert.deepEqual(new Uint8Array(await response.arrayBuffer()),new Uint8Array([137,80,78,71]));
    response = await image('22222222-2222-4222-8222-222222222222');
    assert.equal(response.status,502);

    const allowed = calls.slice(outerCalls);
    assert(allowed.some(call=>call.path.endsWith('/getMe')));
    assert(allowed.some(call=>call.path.endsWith('/sendMessage')));
    assert(allowed.every(call=>call.origin==='https://api.telegram.org' && !call.headers.has('authorization') && !call.headers.has('oai-sites-authorization')));
    console.log('PASS workerd service binding for webhook bridge, Mini App session and images, with only Telegram API using outbound fetch');
  } finally {
    await bound.dispose();
  }
}finally{
  await miniflare.dispose();
}
console.log('Worker runtime smoke passed using mocked outbound APIs only; it does not measure production CPU usage.');
