#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { createCipheriv, createDecipheriv, createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { gzipSync, gunzipSync } from 'node:zlib';
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MAGIC = Buffer.from('PBDBK1');
const FORMAT_VERSION = 1;
const MAX_ARCHIVE_BYTES = 512 * 1024 * 1024;
const RETENTION_DAYS = 30;
const KDF = Object.freeze({ name: 'scrypt', N: 16_384, r: 8, p: 1, keyBytes: 32 });
const DEFAULT_DIR = path.join(homedir(), 'ParIMBANK-backups');

function sha256(buffer) { return createHash('sha256').update(buffer).digest('hex'); }
function safeEqualHex(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !/^[a-f0-9]{64}$/i.test(a) || !/^[a-f0-9]{64}$/i.test(b)) return false;
  return timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
}
function requirePassphrase(value = process.env.PARIMBANK_BACKUP_PASSPHRASE) {
  if (typeof value !== 'string' || value.length < 24 || value.length > 1024) {
    throw new Error('Задайте PARIMBANK_BACKUP_PASSPHRASE длиной не менее 24 символов. Пароль не хранится в архиве.');
  }
  return value;
}
function deriveKey(passphrase, salt) {
  return scryptSync(passphrase, salt, KDF.keyBytes, { N: KDF.N, r: KDF.r, p: KDF.p, maxmem: 64 * 1024 * 1024 });
}
export function createBackupArtifact(sqlInput, passphraseInput, metadata) {
  const passphrase = requirePassphrase(passphraseInput);
  const sql = Buffer.isBuffer(sqlInput) ? sqlInput : Buffer.from(sqlInput);
  if (!sql.length || sql.length > MAX_ARCHIVE_BYTES) throw new Error('SQL-экспорт пуст или превышает 512 МБ.');
  if (!metadata?.databaseName || !metadata?.databaseId) throw new Error('Не указаны имя и ID исходной D1.');
  const compressed = gzipSync(sql, { level: 9 });
  const salt = randomBytes(16), iv = randomBytes(12), key = deriveKey(passphrase, salt);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(compressed), cipher.final()]);
  const header = {
    formatVersion: FORMAT_VERSION,
    algorithm: 'AES-256-GCM',
    kdf: KDF,
    salt: salt.toString('base64'),
    iv: iv.toString('base64'),
    authTag: cipher.getAuthTag().toString('base64'),
    databaseName: String(metadata.databaseName),
    databaseId: String(metadata.databaseId),
    createdAt: new Date().toISOString(),
    sqlBytes: sql.length,
    compressedBytes: compressed.length,
    encryptedBytes: encrypted.length,
    sqlSha256: sha256(sql),
    compressedSha256: sha256(compressed),
  };
  const headerBytes = Buffer.from(JSON.stringify(header), 'utf8');
  const length = Buffer.alloc(4); length.writeUInt32BE(headerBytes.length);
  const file = Buffer.concat([MAGIC, length, headerBytes, encrypted]);
  const manifest = {
    format: 'parimbank-d1-backup-manifest-v1',
    fileName: '',
    sha256: sha256(file),
    databaseName: header.databaseName,
    databaseId: header.databaseId,
    createdAt: header.createdAt,
    encryptedBytes: file.length,
    sqlBytes: sql.length,
    sqlSha256: header.sqlSha256,
  };
  return { file, header, manifest };
}
export function openBackupArtifact(fileInput, passphraseInput, manifest = null) {
  const passphrase = requirePassphrase(passphraseInput);
  const file = Buffer.isBuffer(fileInput) ? fileInput : Buffer.from(fileInput);
  if (file.length < MAGIC.length + 4 || file.length > MAX_ARCHIVE_BYTES) throw new Error('Размер архива некорректен.');
  if (!file.subarray(0, MAGIC.length).equals(MAGIC)) throw new Error('Неизвестный формат резервной копии.');
  const headerLength = file.readUInt32BE(MAGIC.length);
  const headerStart = MAGIC.length + 4, payloadStart = headerStart + headerLength;
  if (!headerLength || headerLength > 16_384 || payloadStart >= file.length) throw new Error('Заголовок резервной копии повреждён.');
  let header;
  try { header = JSON.parse(file.subarray(headerStart, payloadStart).toString('utf8')); }
  catch { throw new Error('Заголовок резервной копии не читается.'); }
  if (header.formatVersion !== FORMAT_VERSION || header.algorithm !== 'AES-256-GCM' ||
      header.kdf?.name !== KDF.name || header.kdf?.N !== KDF.N || header.kdf?.r !== KDF.r || header.kdf?.p !== KDF.p) {
    throw new Error('Версия или параметры шифрования архива не поддерживаются.');
  }
  if (manifest && (!safeEqualHex(manifest.sha256, sha256(file)) || manifest.databaseId !== header.databaseId || manifest.sqlSha256 !== header.sqlSha256)) {
    throw new Error('Контрольная сумма или манифест резервной копии не совпадают.');
  }
  try {
    const key = deriveKey(passphrase, Buffer.from(header.salt, 'base64'));
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(header.iv, 'base64'));
    decipher.setAuthTag(Buffer.from(header.authTag, 'base64'));
    const compressed = Buffer.concat([decipher.update(file.subarray(payloadStart)), decipher.final()]);
    if (compressed.length !== header.compressedBytes || !safeEqualHex(sha256(compressed), header.compressedSha256)) throw new Error('compressed checksum mismatch');
    const sql = gunzipSync(compressed, { maxOutputLength: MAX_ARCHIVE_BYTES });
    if (sql.length !== header.sqlBytes || !safeEqualHex(sha256(sql), header.sqlSha256)) throw new Error('SQL checksum mismatch');
    return { sql, header };
  } catch {
    throw new Error('Не удалось расшифровать или проверить архив. Проверьте пароль и целостность файла.');
  }
}
function parseArgs(argv) {
  const [command, ...rest] = argv;
  const options = { command, positional: [] };
  for (let i = 0; i < rest.length; i++) {
    if (rest[i].startsWith('--')) {
      const key = rest[i].slice(2), next = rest[i + 1];
      if (next && !next.startsWith('--')) { options[key] = next; i++; }
      else options[key] = true;
    } else options.positional.push(rest[i]);
  }
  return options;
}
function runWrangler(args, { json = false } = {}) {
  const full = ['wrangler', ...args];
  const result = spawnSync('npx', full, { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, env: process.env });
  if (result.stdout) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`Команда Wrangler завершилась с кодом ${result.status}: ${full.join(' ')}`);
  return json ? parseCliJson(result.stdout || '') : result.stdout || '';
}
function parseCliJson(output) {
  for (let i = 0; i < output.length; i++) {
    if (output[i] !== '{' && output[i] !== '[') continue;
    try { return JSON.parse(output.slice(i)); } catch { /* Try the next JSON-looking position. */ }
  }
  throw new Error('Wrangler не вернул корректный JSON; операция остановлена без продолжения.');
}
function findString(value, keys, depth = 0) {
  if (!value || typeof value !== 'object' || depth > 8) return null;
  for (const key of keys) if (typeof value[key] === 'string' && value[key]) return value[key];
  for (const child of Object.values(value)) { const found = findString(child, keys, depth + 1); if (found) return found; }
  return null;
}
function findNumber(value, key, depth = 0) {
  if (!value || typeof value !== 'object' || depth > 8) return null;
  if (typeof value[key] === 'number') return value[key];
  for (const child of Object.values(value)) { const found = findNumber(child, key, depth + 1); if (found !== null) return found; }
  return null;
}
export function createBackupWranglerConfig(databaseName, databaseId) {
  if (databaseName !== 'parimbank-production') throw new Error('Резервирование разрешено только для подтверждённой Production D1 parimbank-production.');
  if (typeof databaseId !== 'string' || databaseId === '00000000-0000-4000-8000-000000000000' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(databaseId)) {
    throw new Error('PARIMBANK_D1_DATABASE_ID отсутствует или не является корректным UUID Production D1.');
  }
  return {
    name: 'parimbank-backup-manager',
    compatibility_date: '2026-05-15',
    d1_databases: [{ binding: 'DB', database_name: databaseName, database_id: databaseId }],
  };
}
async function getBuildConfig() {
  const databaseName = process.env.PARIMBANK_D1_DATABASE_NAME;
  const databaseId = process.env.PARIMBANK_D1_DATABASE_ID;
  if (!databaseName || !databaseId) {
    throw new Error('Укажите PARIMBANK_D1_DATABASE_NAME и PARIMBANK_D1_DATABASE_ID в локальном ~/.config/parimbank/backup.env. Сборка сайта использует site-creator-d1 и не является источником Production D1.');
  }
  const configPath = path.join(tmpdir(), `parimbank-backup-wrangler-${process.pid}-${randomBytes(5).toString('hex')}.json`);
  await writePrivate(configPath, JSON.stringify(createBackupWranglerConfig(databaseName, databaseId), null, 2) + '\n');
  return { configPath, databaseName, databaseId, cleanup: () => rm(configPath, { force: true }) };
}

function backupDir() { return path.resolve(process.env.PARIMBANK_BACKUP_DIR || DEFAULT_DIR); }
async function writePrivate(filePath, data) {
  await writeFile(filePath, data, { mode: 0o600, flag: 'wx' });
}
function timestampName(date = new Date()) {
  return date.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
}
export async function verifyBackupFile(filePath, passphrase = process.env.PARIMBANK_BACKUP_PASSPHRASE) {
  const info = await stat(filePath);
  if (!info.isFile() || info.size > MAX_ARCHIVE_BYTES) throw new Error('Файл резервной копии отсутствует или слишком велик.');
  const file = await readFile(filePath);
  const manifestPath = filePath + '.json';
  let manifest;
  try { manifest = JSON.parse(await readFile(manifestPath, 'utf8')); }
  catch { throw new Error('Не найден или повреждён файл манифеста .json.'); }
  if (manifest.format !== 'parimbank-d1-backup-manifest-v1' || !safeEqualHex(manifest.sha256, sha256(file))) throw new Error('SHA-256 архива не совпадает с манифестом.');
  const result = openBackupArtifact(file, passphrase, manifest);
  return { ...result, manifest, fileBytes: file.length };
}
export async function pruneBackups(directory, days = RETENTION_DAYS, now = Date.now()) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const cutoff = now - days * 24 * 60 * 60_000;
  const names = await readdir(directory);
  const removed = [];
  for (const name of names) {
    const match = /^parimbank-production-(\d{8}T\d{6}Z)\.pbbackup$/.exec(name);
    if (!match) continue;
    const stamp = match[1];
    const date = new Date(`${stamp.slice(0,4)}-${stamp.slice(4,6)}-${stamp.slice(6,8)}T${stamp.slice(9,11)}:${stamp.slice(11,13)}:${stamp.slice(13,15)}Z`).getTime();
    if (!Number.isFinite(date) || date >= cutoff) continue;
    await rm(path.join(directory, name), { force: true });
    await rm(path.join(directory, name + '.json'), { force: true });
    removed.push(name);
  }
  return removed;
}
async function createBackup() {
  const passphrase = requirePassphrase(), config = await getBuildConfig(), directory = backupDir();
  let tempDir;
  try {
    await mkdir(directory, { recursive: true, mode: 0o700 });
    tempDir = path.join(directory, `.tmp-${process.pid}-${randomBytes(4).toString('hex')}`);
    await mkdir(tempDir, { recursive: false, mode: 0o700 });
    const sqlPath = path.join(tempDir, 'production.sql');
    runWrangler(['d1','export',config.databaseName,'--remote',`--output=${sqlPath}`,'--skip-confirmation',`--config=${config.configPath}`]);
    await chmodPrivate(sqlPath);
    const sql = await readFile(sqlPath);
    if (!sql.length || sql.length > MAX_ARCHIVE_BYTES || !sql.toString('utf8',0,Math.min(sql.length,2_000_000)).includes('CREATE TABLE')) {
      throw new Error('D1 export не похож на полный SQL-экспорт. Архив не создан.');
    }
    const { file, manifest } = createBackupArtifact(sql, passphrase, config);
    const name = `parimbank-production-${timestampName()}.pbbackup`;
    const finalPath = path.join(directory, name), tempPath = path.join(tempDir, name);
    manifest.fileName = name;
    await writePrivate(tempPath, file);
    await rename(tempPath, finalPath);
    await writePrivate(finalPath + '.json', JSON.stringify(manifest, null, 2) + '\n');
    await verifyBackupFile(finalPath, passphrase);
    const removed = await pruneBackups(directory);
    console.log(`\nРезервная копия создана и проверена: ${finalPath}`);
    console.log(`D1: ${config.databaseName} · ${config.databaseId}`);
    console.log(`Размер архива: ${file.length} байт · SHA-256: ${manifest.sha256}`);
    console.log(`Ротация: 30 дней · удалено старых архивов: ${removed.length}`);
  } finally {
    if (tempDir) await rm(tempDir, { recursive: true, force: true });
    await config.cleanup();
  }
}

async function chmodPrivate(filePath) {
  const { chmod } = await import('node:fs/promises');
  await chmod(filePath, 0o600);
}
async function listBackups() {
  const directory = backupDir();
  let names = [];
  try { names = await readdir(directory); } catch { console.log('Папка резервных копий пока не создана.'); return; }
  const manifests = names.filter(name => /^parimbank-production-\d{8}T\d{6}Z\.pbbackup\.json$/.test(name)).sort().reverse();
  if (!manifests.length) { console.log('Резервных копий пока нет.'); return; }
  for (const name of manifests) {
    try {
      const item = JSON.parse(await readFile(path.join(directory,name),'utf8'));
      console.log(`${item.createdAt} · ${item.encryptedBytes} байт · ${item.databaseName} · ${name.replace(/\.json$/,'')}`);
    } catch { console.log(`Манифест повреждён: ${name}`); }
  }
}
async function verifyCommand(filePath) {
  if (!filePath) throw new Error('Укажите путь к .pbbackup архиву.');
  const result = await verifyBackupFile(path.resolve(filePath));
  console.log('PASS: AES-256-GCM, манифест, SHA-256, расшифровка и gzip-проверка.');
  console.log(`D1: ${result.header.databaseName} · ${result.header.databaseId}`);
  console.log(`SQL: ${result.sql.length} байт · SHA-256: ${result.header.sqlSha256}`);
}
export function findOversizedSqlStatements(sqlInput, limit = 100_000) {
  const sql = Buffer.isBuffer(sqlInput) ? sqlInput.toString('utf8') : String(sqlInput);
  const oversized = [];
  let start = 0, single = false, double = false, backtick = false, lineComment = false, blockComment = false;
  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i], next = sql[i+1];
    if (lineComment) { if (ch === '\n') lineComment = false; continue; }
    if (blockComment) { if (ch === '*' && next === '/') { blockComment = false; i++; } continue; }
    if (!single && !double && !backtick) {
      if (ch === '-' && next === '-') { lineComment = true; i++; continue; }
      if (ch === '/' && next === '*') { blockComment = true; i++; continue; }
    }
    if (single) { if (ch === "'" && next === "'") { i++; continue; } if (ch === "'") single = false; continue; }
    if (double) { if (ch === '"' && next === '"') { i++; continue; } if (ch === '"') double = false; continue; }
    if (backtick) { if (ch === '`' && next === '`') { i++; continue; } if (ch === '`') backtick = false; continue; }
    if (ch === "'") { single = true; continue; }
    if (ch === '"') { double = true; continue; }
    if (ch === '`') { backtick = true; continue; }
    if (ch === ';') {
      const statement = sql.slice(start, i + 1), bytes = Buffer.byteLength(statement);
      if (bytes > limit) oversized.push({ bytes, preview: statement.slice(0,120).replace(/\s+/g,' ') });
      start = i + 1;
    }
  }
  const tail = sql.slice(start).trim();
  if (tail) { const bytes=Buffer.byteLength(tail); if(bytes>limit)oversized.push({bytes,preview:tail.slice(0,120).replace(/\\s+/g,' ')}); }
  return oversized;
}
export function splitSqlStatements(sqlInput) {
  const sql = Buffer.isBuffer(sqlInput) ? sqlInput.toString('utf8') : String(sqlInput);
  const output = [];
  let start=0, single=false, double=false, backtick=false, bracket=false, lineComment=false, blockComment=false;
  let trigger=false, triggerBlock=0, caseDepth=0;
  const isTrigger = position => /^\\s*(?:(?:--[^\\n]*(?:\\n|$))|(?:\\/\\*[\\s\\S]*?\\*\\/\\s*))*CREATE\\s+(?:(?:TEMP|TEMPORARY)\\s+)?TRIGGER\\b/i.test(sql.slice(position));
  trigger = isTrigger(0);
  const push = end => { const value=sql.slice(start,end).trim(); if(value)output.push(value); start=end; trigger=isTrigger(start); triggerBlock=0; caseDepth=0; };
  for(let i=0;i<sql.length;i++){
    const ch=sql[i], next=sql[i+1];
    if(lineComment){if(ch==='\\n')lineComment=false;continue;}
    if(blockComment){if(ch==='*'&&next==='/'){blockComment=false;i++;}continue;}
    if(!single&&!double&&!backtick&&!bracket){if(ch==='-'&&next==='-'){lineComment=true;i++;continue;}if(ch==='/'&&next==='*'){blockComment=true;i++;continue;}}
    if(single){if(ch===\"'\"&&next===\"'\"){i++;continue;}if(ch===\"'\")single=false;continue;}
    if(double){if(ch==='\"'&&next==='\"'){i++;continue;}if(ch==='\"')double=false;continue;}
    if(backtick){if(ch.charCodeAt(0)===96&&next==='`'){i++;continue;}if(ch.charCodeAt(0)===96)backtick=false;continue;}
    if(bracket){if(ch===']')bracket=false;continue;}
    if(ch===\"'\"){single=true;continue;}if(ch==='\"'){double=true;continue;}if(ch.charCodeAt(0)===96){backtick=true;continue;}if(ch==='['){bracket=true;continue;}
    if(/[A-Za-z_]/.test(ch)){let j=i+1;while(j<sql.length&&/[A-Za-z0-9_]/.test(sql[j]))j++;const word=sql.slice(i,j).toUpperCase();if(trigger){if(word==='BEGIN'&&triggerBlock===0)triggerBlock=1;else if(triggerBlock>0&&word==='CASE')caseDepth++;else if(triggerBlock>0&&word==='END'){if(caseDepth>0)caseDepth--;else triggerBlock=0;}}i=j-1;continue;}
    if(ch===';'&&(!trigger||triggerBlock===0))push(i+1);
  }
  if(sql.slice(start).trim())push(sql.length);
  return output;
}

function classifySqlStatement(source,index){
  const clean=source.replace(/^(?:(?:--[^\\n]*(?:\\n|$))|(?:\\/\\*[\\s\\S]*?\\*\\/\\s*))*/,'').trim();
  const patterns=[[/^(CREATE\\s+TABLE)\\b/i,'CREATE TABLE'],[/^(INSERT(?:\\s+OR\\s+\\w+)?\\s+INTO)\\b/i,'INSERT INTO'],[/^(CREATE\\s+(?:UNIQUE\\s+)?INDEX)\\b/i,'CREATE INDEX'],[/^(CREATE\\s+(?:(?:TEMP|TEMPORARY)\\s+)?TRIGGER)\\b/i,'CREATE TRIGGER'],[/^(CREATE\\s+VIEW)\\b/i,'CREATE VIEW'],[/^(PRAGMA)\\b/i,'PRAGMA'],[/^(BEGIN)\\b/i,'BEGIN'],[/^(COMMIT)\\b/i,'COMMIT'],[/^(ROLLBACK)\\b/i,'ROLLBACK'],[/^(END)\\b/i,'END'],[/^(DELETE\\s+FROM)\\b/i,'DELETE FROM'],[/^(UPDATE)\\b/i,'UPDATE']];
  let kind='OTHER';for(const [pattern,label] of patterns){if(pattern.test(clean)){kind=label;break;}}
  const match=/^(?:CREATE\\s+TABLE(?:\\s+IF\\s+NOT\\s+EXISTS)?|INSERT(?:\\s+OR\\s+\\w+)?\\s+INTO|DELETE\\s+FROM|DROP\\s+TABLE(?:\\s+IF\\s+EXISTS)?)\\s+((?:\"[^\"]+\"|\\x60[^\\x60]+\\x60|\\[[^\\]]+\\]|[A-Za-z_][\\w$]*)(?:\\s*\\.\\s*(?:\"[^\"]+\"|\\x60[^\\x60]+\\x60|\\[[^\\]]+\\]|[A-Za-z_][\\w$]*))?)/i.exec(clean);
  const table=match?match[1].split('.').pop().replace(/^[\"\\x60[]|[\"\\x60\\]]$/g,''):null;
  const parents=kind==='CREATE TABLE'?[...clean.matchAll(/\\bREFERENCES\\s+(?:\"([^\"]+)\"|\\x60([^\\x60]+)\\x60|\\[([^\\]]+)\\]|([A-Za-z_][\\w$]*))/gi)].map(x=>(x[1]||x[2]||x[3]||x[4]).toLowerCase()):[];
  return {index,kind,table,parents:[...new Set(parents)],bytes:Buffer.byteLength(source),hasMainQualifier:/\\bmain\\s*\\./i.test(clean),source};
}

export function summarizeSqlStatements(sqlInput) {
  const statements=splitSqlStatements(sqlInput).map((source,index)=>classifySqlStatement(source,index+1));
  const created=new Set(),tableParents=new Map(),orderErrors=[],foreignKeyOrderErrors=[],createTableOrder=[],insertTableOrder=[];
  for(const item of statements){
    if(item.kind==='CREATE TABLE'&&item.table){created.add(item.table.toLowerCase());tableParents.set(item.table.toLowerCase(),item.parents);createTableOrder.push(item.table);}
    if(item.kind==='INSERT INTO'&&item.table){
      if(!insertTableOrder.includes(item.table))insertTableOrder.push(item.table);
      if(item.table.toLowerCase()!=='sqlite_sequence'&&!created.has(item.table.toLowerCase()))orderErrors.push({index:item.index,table:item.table,issue:'INSERT_BEFORE_CREATE'});
      for(const parent of tableParents.get(item.table.toLowerCase())||[])if(parent!==item.table.toLowerCase()&&!created.has(parent))foreignKeyOrderErrors.push({index:item.index,table:item.table,parent,issue:'INSERT_BEFORE_PARENT_CREATE'});
    }
  }
  return {statementCount:statements.length,createTableCount:createTableOrder.length,insertCount:statements.filter(x=>x.kind==='INSERT INTO').length,createTableOrder,insertTableOrder,foreignKeyOrderErrors:foreignKeyOrderErrors.slice(0,100),transactionStatements:statements.filter(x=>['BEGIN','COMMIT','END','ROLLBACK'].includes(x.kind)).map(x=>({index:x.index,kind:x.kind})),mainQualifiedStatements:statements.filter(x=>x.hasMainQualifier).map(x=>x.index),orderErrors,statements:statements.slice(0,100).map(({index,kind,table,parents,bytes,hasMainQualifier})=>({index,kind,table,parents,bytes,hasMainQualifier}))};
}

export function buildRestoreSql(sqlInput){
  const statements=splitSqlStatements(sqlInput).map((source,index)=>classifySqlStatement(source,index+1));
  const groups={pragma:[],begin:[],tables:[],deletes:[],inserts:[],sequence:[],indexes:[],triggers:[],views:[],updates:[],other:[],commit:[],postPragma:[]};
  let committed=false;
  for(const item of statements){
    if(item.kind==='PRAGMA'){if(committed||/^PRAGMA\\s+foreign_keys\\s*=\\s*ON/i.test(item.source))groups.postPragma.push(item.source);else groups.pragma.push(item.source);continue;}
    if(item.kind==='BEGIN'){groups.begin.push(item.source);continue;}
    if(item.kind==='COMMIT'||item.kind==='END'){groups.commit.push(item.source);committed=true;continue;}
    if(item.kind==='CREATE TABLE'){groups.tables.push(item.source);continue;}
    if(item.kind==='DELETE FROM'){groups.deletes.push(item.source);continue;}
    if(item.kind==='INSERT INTO'){if((item.table||'').toLowerCase()==='sqlite_sequence')groups.sequence.push(item.source);else groups.inserts.push(item.source);continue;}
    if(item.kind==='CREATE INDEX'){groups.indexes.push(item.source);continue;}
    if(item.kind==='CREATE TRIGGER'){groups.triggers.push(item.source);continue;}
    if(item.kind==='CREATE VIEW'){groups.views.push(item.source);continue;}
    if(item.kind==='UPDATE'){groups.updates.push(item.source);continue;}
    if(item.kind==='ROLLBACK')throw new Error('SQL-экспорт содержит ROLLBACK; безопасная перестройка импорта невозможна.');
    groups.other.push(item.source);
  }
  if(!groups.tables.length)throw new Error('В SQL-архиве не найдены CREATE TABLE.');
  if(groups.other.length)throw new Error('SQL-экспорт содержит неизвестные операторы; импорт не перестраивался. Запустите inspect и проверьте экспорт.');
  if(!groups.begin.length)groups.begin.push('BEGIN TRANSACTION;');
  if(!groups.commit.length)groups.commit.push('COMMIT;');
  return [...groups.pragma,...groups.begin,'PRAGMA defer_foreign_keys=ON;',...groups.tables,...groups.deletes,...groups.inserts,...groups.sequence,...groups.updates,...groups.indexes,...groups.triggers,...groups.views,...groups.commit,...groups.postPragma].join('\\n\\n')+'\\n';
}
async function inspectCommand(filePath) {
  if (!filePath) throw new Error('Укажите путь к .pbbackup архиву.');
  const backup = await verifyBackupFile(path.resolve(filePath));
  const report = summarizeSqlStatements(backup.sql);
  console.log('SQL-архив расшифрован; данные строк не выводятся.');
  console.log(JSON.stringify(report,null,2));
}
async function restoreCommand(filePath, targetName, confirmed) {
  if (!filePath) throw new Error('Укажите путь к .pbbackup архиву.');
  if (confirmed !== true) throw new Error('Для восстановления обязательно добавьте --confirm-target.');
  if (!/^parimbank-restore-test(?:-[a-z0-9-]{1,32})?$/.test(targetName || '')) throw new Error('Восстановление разрешено только в отдельную БД с именем parimbank-restore-test или parimbank-restore-test-…');
  const backup = await verifyBackupFile(path.resolve(filePath));
  const oversized = findOversizedSqlStatements(backup.sql, 100_000);
  if (oversized.length) throw new Error(`В SQL-архиве обнаружено ${oversized.length} выражений длиннее 100 000 байт. D1 не примет такой импорт. Архив сохранён и проверен, но восстановление остановлено до записи; требуется отдельный BLOB restore через D1 bindings.`);
  const config = await getBuildConfig();
  let tempDir;
  try {
    if (backup.header.databaseId !== config.databaseId) throw new Error('Архив относится к другой исходной базе; восстановление остановлено.');
    const safeFlags = ['--experimental-auto-create=false','--experimental-provision=false',`--config=${config.configPath}`];
    const info = runWrangler(['d1','info',targetName,'--json',...safeFlags],{json:true});
    const targetId = findString(info,['uuid','database_id','databaseId']);
    if (!targetId) throw new Error('Не удалось достоверно определить ID тестовой D1. Восстановление остановлено.');
    if (targetId === backup.header.databaseId) throw new Error('Целевая база совпадает с Production. Восстановление запрещено.');
    const tables = runWrangler(['d1','execute',targetName,'--remote','--json','--command',"SELECT COUNT(*) AS table_count FROM sqlite_schema WHERE type='table' AND name NOT LIKE '_cf_%'",...safeFlags],{json:true});
    const tableCount = findNumber(tables,'table_count');
    if (tableCount !== 0) throw new Error(`Тестовая база не пуста (таблиц: ${tableCount ?? 'неизвестно'}). Ничего не импортировано.`);
    tempDir = await import('node:fs/promises').then(fs=>fs.mkdtemp(path.join(tmpdir(),'parimbank-restore-')));
    const sqlPath = path.join(tempDir,'restore.sql');
    const restoreSql=buildRestoreSql(backup.sql);
    await writePrivate(sqlPath,restoreSql);
    runWrangler(['d1','execute',targetName,'--remote',`--file=${sqlPath}`,'--yes',...safeFlags]);
    const check = runWrangler(['d1','execute',targetName,'--remote','--json','--command',"SELECT (SELECT COUNT(*) FROM users) AS users,(SELECT COUNT(*) FROM tickets) AS tickets,(SELECT COUNT(*) FROM events) AS events,(SELECT COUNT(*) FROM ledger) AS ledger_entries,(SELECT COUNT(*) FROM prize_images) AS images",...safeFlags],{json:true});
    console.log('\\nPASS: архив восстановлен в отдельную тестовую D1.');
    console.log(JSON.stringify(check,null,2));
    console.log('Production D1 не изменялась.');
  } finally {
    if (tempDir) await rm(tempDir,{recursive:true,force:true});
    await config.cleanup();
  }
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.command === 'backup') return createBackup();
  if (options.command === 'list') return listBackups();
  if (options.command === 'verify') return verifyCommand(options.positional[0]);
  if (options.command === 'inspect') return inspectCommand(options.positional[0]);
  if (options.command === 'restore') return restoreCommand(options.positional[0],options['target-db'],options['confirm-target']);
  console.log('ParIMBANK D1 Backup Manager\n\nКоманды:\n  node scripts/backup-manager.mjs backup\n  node scripts/backup-manager.mjs list\n  node scripts/backup-manager.mjs verify <file.pbbackup>\n  node scripts/backup-manager.mjs restore <file.pbbackup> --target-db parimbank-restore-test --confirm-target');
  if (options.command) throw new Error('Неизвестная команда.');
}
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch(error => { console.error(error instanceof Error ? error.message : 'Backup Manager error'); process.exitCode = 1; });
}
