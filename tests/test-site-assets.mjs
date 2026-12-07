import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';

const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGPU3T6dgYGBiYGBgYGBAQARhAF/gwB8UAAAAABJRU5ErkJggg==','base64');
let imageData=null,queries=0;
const runtime={DB:{prepare(){queries++;return {bind(){return this;},async first(){return {content_type:'image/png',image_data:imageData};}};}}};
globalThis.__siteAssetsTest={env:runtime};
const source=(await readFile(new URL('../lib/site-assets.ts',import.meta.url),'utf8'))
  .replace("import { env } from 'cloudflare:workers';",'const env=globalThis.__siteAssetsTest.env;')
  .replace("import { AppError, getAdministrativeContext } from './event-service';",'class AppError extends Error {}');
const js=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ES2022}}).outputText;
const {readSiteAsset}=await import('data:text/javascript;base64,'+Buffer.from(js).toString('base64'));
const padded=new Uint8Array(png.length+8);
padded.set(png,4);

// Remote D1 byte arrays and local buffer views must produce the identical file.
for(const data of [Array.from(png),Uint8Array.from(png).buffer,padded.subarray(4,-4),new DataView(padded.buffer,4,png.length)]){
  imageData=data;
  const response=await readSiteAsset('logo');
  assert.equal(response.status,200);
  assert.equal(response.headers.get('Content-Type'),'image/png');
  assert.equal(response.headers.get('Content-Length'),String(png.length));
  assert.equal(response.headers.get('X-Content-Type-Options'),'nosniff');
  assert.deepEqual(Buffer.from(await response.arrayBuffer()),png);
}
for(const data of [null,[],[256],[-1],[1.5],['137'],'not image bytes']){
  imageData=data;
  assert.equal((await readSiteAsset('logo')).status,404);
}
const beforeUnknown=queries;
assert.equal((await readSiteAsset('unknown')).status,404);
assert.equal(queries,beforeUnknown);
runtime.DB=undefined;
assert.equal((await readSiteAsset('logo')).status,404);
delete globalThis.__siteAssetsTest;
console.log('PASS site asset responses preserve D1 byte arrays and offset views, reject missing/invalid data, and handle absent DB');
