import { env } from 'cloudflare:workers';
import { hashPassword } from './auth';
import { AppError } from './event-service';
import { getAdministrativeContext } from './event-service';

type Row = Record<string, unknown>;
const now = () => Date.now();
const USERNAME = /^[a-zа-яё][a-zа-яё0-9._-]{2,31}$/iu;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/u;

function db(): D1Database {
  if (!env.DB) throw new AppError('Хранилище ещё не подключено.', 503);
  return env.DB;
}
function text(value: unknown, label: string, min: number, max: number): string {
  if (typeof value !== 'string') throw new AppError(`Некорректное поле «${label}».`);
  const result = value.trim();
  if (result.length < min || result.length > max) throw new AppError(`Поле «${label}» должно содержать от ${min} до ${max} символов.`);
  return result;
}
async function body(request: Request): Promise<Record<string, unknown>> {
  if (!request.headers.get('content-type')?.toLowerCase().startsWith('application/json')) throw new AppError('Ожидается JSON.', 415);
  const declared = Number(request.headers.get('content-length') || 0);
  if (declared > 16_384) throw new AppError('Запрос слишком большой.', 413);
  const reader = request.body?.getReader();
  if (!reader) throw new AppError('Пустой запрос.');
  const chunks: Uint8Array[] = []; let length = 0;
  try {
    while (true) {
      const part = await reader.read(); if (part.done) break;
      length += part.value.byteLength;
      if (length > 16_384) { await reader.cancel(); throw new AppError('Запрос слишком большой.', 413); }
      chunks.push(part.value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(length); let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  try {
    const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('invalid');
    return parsed as Record<string, unknown>;
  } catch { throw new AppError('Передайте корректный JSON.'); }
}

export async function manageUserAccount(request: Request) {
  const ctx = await getAdministrativeContext();
  if (!['owner', 'admin'].includes(ctx.role) || ctx.status !== 'active') throw new AppError('Управление аккаунтами доступно владельцу и администратору.', 403);
  const input = await body(request);
  const allowed = new Set(['userId','name','username','email','newPassword','reason','revokeSessions','disconnectTelegram']);
  if (Object.keys(input).some(key => !allowed.has(key))) throw new AppError('Запрос содержит неизвестные поля.');
  const userId = text(input.userId, 'Пользователь', 1, 100);
  const name = text(input.name, 'Имя', 1, 80);
  const reason = text(input.reason, 'Причина', 3, 500);
  if (typeof input.revokeSessions !== 'boolean' || typeof input.disconnectTelegram !== 'boolean') throw new AppError('Некорректные параметры управления аккаунтом.');
  const emailRaw = typeof input.email === 'string' ? input.email.trim().toLowerCase() : '';
  if (emailRaw.length > 254 || (emailRaw && !EMAIL.test(emailRaw))) throw new AppError('Введите корректный контактный email.');
  const email = emailRaw || null;
  const usernameRaw = typeof input.username === 'string' ? input.username.trim().toLowerCase() : '';
  if (usernameRaw && !USERNAME.test(usernameRaw)) throw new AppError('Логин должен содержать от 3 до 32 символов и начинаться с буквы.');
  const newPassword = typeof input.newPassword === 'string' ? input.newPassword : '';
  if (newPassword && (newPassword.length < 8 || newPassword.length > 128)) throw new AppError('Новый пароль должен содержать от 8 до 128 символов.');
  const database = db(), timestamp = now();
  const owner = await database.prepare("SELECT value FROM app_meta WHERE key='admin_user_id'").first<Row>();
  if (String(owner?.value || '') === userId) throw new AppError('Главный владелец защищён от административного изменения.', 403);
  if (userId === ctx.id) throw new AppError('Нельзя изменять собственный аккаунт из этого раздела.', 403);
  const target = await database.prepare('SELECT id,name,role,status,is_demo FROM users WHERE id=?').bind(userId).first<Row>();
  if (!target || target.is_demo) throw new AppError('Пользователь не найден.', 404);
  const credential = await database.prepare('SELECT username,password_hash,password_salt,created_at FROM auth_credentials WHERE user_id=?').bind(userId).first<Row>();
  const profile = await database.prepare('SELECT email FROM user_profiles WHERE user_id=?').bind(userId).first<Row>();
  const currentUsername = credential?.username ? String(credential.username) : null;
  const username = usernameRaw || currentUsername;
  if (username && username !== currentUsername) {
    const duplicate = await database.prepare('SELECT user_id FROM auth_credentials WHERE username=? AND user_id<>?').bind(username,userId).first<Row>();
    if (duplicate) throw new AppError('Этот логин уже используется другим пользователем.',409);
  }
  if (email) {
    const duplicate = await database.prepare('SELECT user_id FROM user_profiles WHERE email=? AND user_id<>?').bind(email,userId).first<Row>();
    if (duplicate) throw new AppError('Этот email уже указан в другом аккаунте.',409);
  }
  const passwordChanged = !!newPassword;
  if (passwordChanged && !username) throw new AppError('Для установки пароля сначала задайте логин.');
  if (username && !credential && !passwordChanged) throw new AppError('Чтобы добавить логин новому аккаунту, одновременно задайте новый пароль.');
  if (input.disconnectTelegram && !credential && !passwordChanged) {
    const linked = await database.prepare('SELECT telegram_id FROM telegram_auth_identities WHERE user_id=? AND revoked_at IS NULL LIMIT 1').bind(userId).first<Row>();
    if (linked) throw new AppError('Перед отключением единственного способа входа задайте пользователю логин и новый пароль.',409);
  }
  const password = passwordChanged ? await hashPassword(newPassword) : null;
  const revokeSessions = input.revokeSessions || passwordChanged || input.disconnectTelegram;
  const details: string[] = [];
  if (String(target.name) !== name) details.push('изменено имя');
  if (username && username !== currentUsername) details.push('изменён логин');
  if ((profile?.email ? String(profile.email) : null) !== email) details.push('изменён контактный email');
  if (passwordChanged) details.push('установлен новый пароль');
  if (revokeSessions) details.push('отозваны сессии');
  if (input.disconnectTelegram) details.push('отключён Telegram');
  if (!details.length) throw new AppError('Нет изменений для сохранения.');

  const statements = [
    database.prepare(`UPDATE users SET name=? WHERE id=? AND name=? AND is_demo=0
      AND id<>COALESCE((SELECT value FROM app_meta WHERE key='admin_user_id'),'') AND id<>?
      AND EXISTS (SELECT 1 FROM users actor WHERE actor.id=? AND actor.status='active' AND actor.role IN ('owner','admin'))`)
      .bind(name,userId,String(target.name),ctx.id,ctx.id),
  ];
  if (username && (credential || passwordChanged)) {
    statements.push(database.prepare(`INSERT INTO auth_credentials (user_id,username,password_hash,password_salt,created_at,updated_at)
      SELECT ?,?,?,?,?,? WHERE EXISTS (SELECT 1 FROM users WHERE id=? AND name=?)
      ON CONFLICT(user_id) DO UPDATE SET username=excluded.username,password_hash=excluded.password_hash,password_salt=excluded.password_salt,updated_at=excluded.updated_at`)
      .bind(userId,username,password?.hash??String(credential?.password_hash),password?.salt??String(credential?.password_salt),Number(credential?.created_at)||timestamp,timestamp,userId,name));
  }
  statements.push(database.prepare(`INSERT INTO user_profiles (user_id,email,email_verified_at,updated_at,updated_by)
    SELECT ?,?,NULL,?,? WHERE EXISTS (SELECT 1 FROM users WHERE id=? AND name=?)
    ON CONFLICT(user_id) DO UPDATE SET email=excluded.email,
      email_verified_at=CASE WHEN user_profiles.email IS NOT excluded.email THEN NULL ELSE user_profiles.email_verified_at END,
      updated_at=excluded.updated_at,updated_by=excluded.updated_by`)
    .bind(userId,email,timestamp,ctx.id,userId,name));
  if (input.disconnectTelegram) {
    statements.push(database.prepare(`UPDATE telegram_auth_identities SET revoked_at=?,revoked_by=?,revocation_reason=?
      WHERE user_id=? AND revoked_at IS NULL AND EXISTS (SELECT 1 FROM users WHERE id=? AND name=?)`)
      .bind(timestamp,ctx.id,reason,userId,userId,name));
    statements.push(database.prepare('DELETE FROM telegram_links WHERE user_id=? AND EXISTS (SELECT 1 FROM users WHERE id=? AND name=?)').bind(userId,userId,name));
    statements.push(database.prepare('DELETE FROM telegram_link_requests WHERE user_id=? AND EXISTS (SELECT 1 FROM users WHERE id=? AND name=?)').bind(userId,userId,name));
    statements.push(database.prepare("DELETE FROM telegram_buy_intents WHERE user_id=? AND NOT EXISTS (SELECT 1 FROM purchases p WHERE p.user_id=telegram_buy_intents.user_id AND p.request_id='tgbuy_'||telegram_buy_intents.id) AND EXISTS (SELECT 1 FROM users WHERE id=? AND name=?)").bind(userId,userId,name));
  }
  if (revokeSessions) statements.push(database.prepare('DELETE FROM auth_sessions WHERE user_id=? AND EXISTS (SELECT 1 FROM users WHERE id=? AND name=?)').bind(userId,userId,name));
  statements.push(database.prepare(`INSERT INTO admin_audit (id,actor_id,action,target_id,details,created_at)
    SELECT ?,?,'user.account_managed',?,?,? WHERE EXISTS (SELECT 1 FROM users WHERE id=? AND name=?)
    AND EXISTS (SELECT 1 FROM users actor WHERE actor.id=? AND actor.status='active' AND actor.role IN ('owner','admin'))`)
    .bind(crypto.randomUUID(),ctx.id,userId,`${reason}; ${details.join('; ')}`,timestamp,userId,name,ctx.id));
  try {
    const result = await database.batch(statements);
    if (!result[0]?.meta.changes) throw new AppError('Профиль или ваши права изменились. Обновите страницу и повторите действие.',409);
  } catch (error) {
    if (error instanceof AuthError) throw error;
    if (String(error).toLowerCase().includes('unique')) throw new AppError('Логин или email уже используется другим аккаунтом.',409);
    throw new AppError('Не удалось безопасно обновить аккаунт. Изменения не сохранены.',503);
  }
  return { ok: true, userId, passwordChanged, sessionsRevoked: revokeSessions, telegramDisconnected: input.disconnectTelegram };
}
