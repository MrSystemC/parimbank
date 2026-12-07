import { deleteSiteAsset, readSiteAsset } from '@/lib/site-assets';
import { errorResponse } from '@/lib/event-service';
export const dynamic='force-dynamic';
export async function GET(_request:Request,{params}:{params:Promise<{key:string}>}) {
  try{return await readSiteAsset((await params).key);}
  catch(error){return errorResponse(error);}
}
export async function DELETE(request:Request,{params}:{params:Promise<{key:string}>}) {
  try{await deleteSiteAsset((await params).key,request);return Response.json({ok:true},{headers:{'Cache-Control':'no-store'}});}
  catch(error){return errorResponse(error);}
}
