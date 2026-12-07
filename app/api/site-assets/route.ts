import { uploadSiteAsset } from '@/lib/site-assets';
import { errorResponse } from '@/lib/event-service';
export const dynamic='force-dynamic';
export async function POST(request:Request) {
  try{return Response.json(await uploadSiteAsset(request),{status:201,headers:{'Cache-Control':'no-store'}});}
  catch(error){return errorResponse(error);}
}
