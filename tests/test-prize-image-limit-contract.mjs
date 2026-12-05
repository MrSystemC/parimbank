import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const [ui, server, guide] = await Promise.all([
  readFile(new URL("../components/prize-fields.tsx", import.meta.url), "utf8"),
  readFile(new URL("../lib/prize-images.ts", import.meta.url), "utf8"),
  readFile(new URL("../docs/ADMIN_GUIDE_RU.md", import.meta.url), "utf8"),
]);

const limit = 1_500_000;
assert.match(ui, /const MAX_SIZE=1_500_000;/, "browser-side picker must use the exact decimal 1.5 MB cap");
assert.match(ui, /Максимальный размер — 1,5 МБ \(1 500 000 байт\)\./, "browser validation must explain the exact cap");
assert.match(ui, /JPEG, PNG или WebP · до 1,5 МБ/, "upload helper text must show the same cap");
assert.match(server, /MAX_PRIZE_IMAGE_BYTES=1_500_000;/, "server must enforce the same cap");
assert.match(server, /Размер изображения не должен превышать 1,5 МБ \(1 500 000 байт\)\./, "server errors must explain the same cap");
assert.match(guide, /не более \*\*1,5 МБ\*\* \(1 500 000 байт\)/, "admin guide must document the same cap");
assert.match(guide, /Изображения хранятся в D1 как BLOB; подключение R2 для загрузки не требуется\./, "admin guide must describe the current D1 storage path");
assert(!ui.includes("до 5 МБ") && !guide.includes("5 МиБ"), "stale 5 MB guidance must be removed");
assert.equal(limit, 1_500_000);
console.log("PASS prize image limit contract: picker, API, error messages and admin guide all enforce/document 1.5 MB");
