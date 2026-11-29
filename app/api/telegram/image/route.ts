import { readTelegramPrizeImage } from '@/lib/telegram-service';
import { errorResponse } from '@/lib/event-service';

export const dynamic='force-dynamic';

export async function GET(request:Request) {
  try { return await readTelegramPrizeImage(request); }
  catch(error) { return errorResponse(error); }
}
