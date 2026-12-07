import { env } from 'cloudflare:workers';
import { AppError, getAdministrativeContext } from './event-service';

const ALLOWED_KEYS = new Set(['logo','hero','favicon']);
const MAX_BYTES = 2_000_000;
function assertSameOrigin(request:Request):void {
  const origin=request.headers.get('origin');
  if(!origin||new URL(origin).origin!==new URL(request.url).origin)throw new AppError('Запрос отклонён: неверный источник.',403);
}
type Row = Record<string, unknown>;

function validImage(bytes:Uint8Array, type:string):boolean {
  if(type==='image/png')return bytes.length>=8&&[137,80,78,71,13,10,26,10].every((value,index)=>bytes[index]===value);
  if(type==='image/jpeg')return bytes.length>=3&&bytes[0]===0xff&&bytes[1]===0xd8&&bytes[2]===0xff;
  if(type==='image/webp')return bytes.length>=12&&String.fromCharCode(...bytes.slice(0,4))==='RIFF'&&String.fromCharCode(...bytes.slice(8,12))==='WEBP';
  if(type==='image/x-icon'||type==='image/vnd.microsoft.icon')return bytes.length>=6&&bytes[0]===0&&bytes[1]===0&&bytes[2]===1&&bytes[3]===0;
  return false;
}

export async function uploadSiteAsset(request:Request):Promise<{assetKey:string;url:string;size:number}> {
  assertSameOrigin(request);
  const ctx=await getAdministrativeContext();
  if(!['owner','admin'].includes(ctx.role))throw new AppError('Изменять оформление сайта может только владелец или администратор.',403);
  const form=await request.formData();
  const assetKey=String(form.get('assetKey')||'');
  const file=form.get('file');
  if(!ALLOWED_KEYS.has(assetKey))throw new AppError('Неизвестный тип изображения сайта.');
  if(!(file instanceof File)||file.size<1||file.size>MAX_BYTES)throw new AppError('Изображение должно быть не больше 2 МБ.');
  const bytes=new Uint8Array(await file.arrayBuffer());
  const contentType=file.type.toLowerCase();
  if(!validImage(bytes,contentType))throw new AppError('Формат изображения не поддерживается или содержимое файла не соответствует формату. Используйте PNG, JPEG, WebP или ICO.');
  if(assetKey==='favicon'&&bytes.length>512_000)throw new AppError('Favicon должен быть не больше 512 КБ.');
  const id=crypto.randomUUID(),timestamp=Date.now(),fileName=file.name.replace(/[^a-zA-Z0-9._-]/g,'_').slice(0,100)||assetKey;
  await ctx.db.prepare(`INSERT INTO site_assets(id,asset_key,content_type,file_name,size,image_data,created_by,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?)
    ON CONFLICT(asset_key) DO UPDATE SET id=excluded.id,content_type=excluded.content_type,file_name=excluded.file_name,size=excluded.size,image_data=excluded.image_data,created_by=excluded.created_by,updated_at=excluded.updated_at`)
    .bind(id,assetKey,contentType,fileName,bytes.length,bytes,ctx.id,timestamp,timestamp).run();
  await ctx.db.prepare('INSERT INTO admin_audit(id,actor_id,action,target_id,details,created_at) VALUES(?,?,?,?,?,?)')
    .bind(crypto.randomUUID(),ctx.id,'site_asset.upload',assetKey,`${fileName} (${bytes.length} bytes)`,timestamp).run();
  return {assetKey,url:`/api/site-assets/${assetKey}?v=${timestamp}`,size:bytes.length};
}

export async function deleteSiteAsset(assetKey:string,request:Request):Promise<void> {
  assertSameOrigin(request);
  const ctx=await getAdministrativeContext();
  if(!['owner','admin'].includes(ctx.role))throw new AppError('Изменять оформление сайта может только владелец или администратор.',403);
  if(!ALLOWED_KEYS.has(assetKey))throw new AppError('Неизвестный тип изображения сайта.');
  const result=await ctx.db.prepare('DELETE FROM site_assets WHERE asset_key=?').bind(assetKey).run();
  if(result.meta.changes)await ctx.db.prepare('INSERT INTO admin_audit(id,actor_id,action,target_id,details,created_at) VALUES(?,?,?,?,?,?)')
    .bind(crypto.randomUUID(),ctx.id,'site_asset.delete',assetKey,'Изображение сайта удалено',Date.now()).run();
}

export async function readSiteAsset(assetKey:string):Promise<Response> {
  if(!ALLOWED_KEYS.has(assetKey))return new Response('Not found',{status:404});
  const db=env.DB;
  if(!db)return new Response('Not found',{status:404});
  const row=await db.prepare('SELECT content_type,image_data FROM site_assets WHERE asset_key=?').bind(assetKey).first<Row>();
  const raw=row?.image_data;
  // D1 returns BLOBs as byte arrays; local adapters can return buffers or views.
  const body=raw instanceof ArrayBuffer?new Uint8Array(raw)
    :ArrayBuffer.isView(raw)?new Uint8Array(raw.buffer,raw.byteOffset,raw.byteLength)
    :Array.isArray(raw)&&raw.every(byte=>Number.isInteger(byte)&&byte>=0&&byte<=255)?Uint8Array.from(raw):null;
  if(!row||!body?.byteLength)return new Response('Not found',{status:404});
  const responseBody = new ArrayBuffer(body.byteLength);
  new Uint8Array(responseBody).set(body);
  return new Response(responseBody,{headers:{'Content-Type':String(row.content_type),'Content-Length':String(body.byteLength),'Cache-Control':'public, max-age=300','X-Content-Type-Options':'nosniff'}});
}
