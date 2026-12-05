import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createBackupArtifact, openBackupArtifact, pruneBackups, verifyBackupFile, findOversizedSqlStatements, createBackupWranglerConfig } from '../scripts/backup-manager.mjs';

const passphrase='local-only-test-passphrase-32-chars';
const sql=Buffer.from("PRAGMA foreign_keys=OFF;\nCREATE TABLE users(id TEXT PRIMARY KEY, name TEXT);\nINSERT INTO users VALUES('u1','ParIMBANK');\nCREATE TABLE prize_images(id TEXT, image_data BLOB);\nINSERT INTO prize_images VALUES('img1',X'00FF10AA');\n");
const metadata={databaseName:'parimbank-production',databaseId:'test-d1-id'};
const artifact=createBackupArtifact(sql,passphrase,metadata);
assert.ok(artifact.file.subarray(0,6).equals(Buffer.from('PBDBK1')));
assert.equal(artifact.header.algorithm,'AES-256-GCM');
assert.equal(artifact.header.kdf.name,'scrypt');
const opened=openBackupArtifact(artifact.file,passphrase,artifact.manifest);
assert.deepEqual(opened.sql,sql);
assert.equal(opened.header.databaseId,'test-d1-id');
assert.throws(()=>openBackupArtifact(artifact.file,'wrong-passphrase-long-enough-to-be-valid',artifact.manifest),/Не удалось расшифровать/);
const tampered=Buffer.from(artifact.file);tampered[tampered.length-1]^=0x01;
assert.throws(()=>openBackupArtifact(tampered,passphrase,artifact.manifest),/контрольная сумма|расшифровать/i);
assert.throws(()=>createBackupArtifact(sql,'short',{databaseName:'x',databaseId:'y'}),/не менее 24/);
const productionConfig=createBackupWranglerConfig('parimbank-production','adae3cbe-0796-4307-84cb-ffee17f69811');
assert.equal(productionConfig.d1_databases[0].database_name,'parimbank-production');
assert.equal(productionConfig.d1_databases[0].database_id,'adae3cbe-0796-4307-84cb-ffee17f69811');
assert.throws(()=>createBackupWranglerConfig('site-creator-d1','00000000-0000-4000-8000-000000000000'),/только для подтверждённой Production D1/);
assert.throws(()=>createBackupWranglerConfig('parimbank-production','00000000-0000-4000-8000-000000000000'),/корректным UUID/);
const largeBlobSql="INSERT INTO prize_images(id,image_data) VALUES('large',X'"+'ab'.repeat(60_000)+"');";
assert.equal(findOversizedSqlStatements(largeBlobSql).length,1,'A BLOB literal exceeding the D1 SQL statement limit must be detected');
assert.equal(findOversizedSqlStatements("INSERT INTO notes VALUES('semi;colon');").length,0,'Semicolons inside quoted values are not statement boundaries');

const directory=await mkdtemp(path.join(os.tmpdir(),'parimbank-backup-test-'));
try{
 const current='parimbank-production-20261205T030000Z.pbbackup';
 const old='parimbank-production-20261001T030000Z.pbbackup';
 const unrelated='notes.txt';
 await writeFile(path.join(directory,current),artifact.file);
 const currentManifest={...artifact.manifest,fileName:current,sha256:(await import('node:crypto')).createHash('sha256').update(artifact.file).digest('hex')};
 await writeFile(path.join(directory,current+'.json'),JSON.stringify(currentManifest));
 const verified=await verifyBackupFile(path.join(directory,current),passphrase);
 assert.deepEqual(verified.sql,sql);
 await writeFile(path.join(directory,old),artifact.file);
 await writeFile(path.join(directory,old+'.json'),JSON.stringify(artifact.manifest));
 await writeFile(path.join(directory,unrelated),'keep');
 const removed=await pruneBackups(directory,30,new Date('2026-12-05T04:00:00Z').getTime());
 assert.deepEqual(removed,[old]);
 const remaining=await readdir(directory);
 assert(remaining.includes(current)&&remaining.includes(current+'.json')&&remaining.includes(unrelated));
 assert(!remaining.includes(old)&&!remaining.includes(old+'.json'));
}finally{await rm(directory,{recursive:true,force:true});}
console.log('PASS backup manager: AES-256-GCM, scrypt, gzip, manifest SHA-256, wrong-pass/tamper rejection and safe 30-day rotation');
