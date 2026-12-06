import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createEconomy } from '../../core/economy.js';
const { seedState, mutate, present } = createEconomy({ now: () => new Date().toISOString(), id: randomUUID });
export function createStore(path = 'data/autonomix.sqlite') {
  if(path!==':memory:') mkdirSync(dirname(path),{recursive:true});
  const db=new DatabaseSync(path);
  db.exec('PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS state (id INTEGER PRIMARY KEY CHECK (id = 1), body TEXT NOT NULL)');
  if(!db.prepare('SELECT id FROM state WHERE id=1').get()) db.prepare('INSERT INTO state (id,body) VALUES (1,?)').run(JSON.stringify(seedState()));
  const read=()=>JSON.parse(db.prepare('SELECT body FROM state WHERE id=1').get().body);
  return { get:()=>present(read()), dispatch(action,payload) { db.exec('BEGIN IMMEDIATE'); try { const next=mutate(read(),action,payload); db.prepare('UPDATE state SET body=? WHERE id=1').run(JSON.stringify(next)); db.exec('COMMIT'); return present(next); } catch(error) { db.exec('ROLLBACK'); throw error; } }, close:()=>db.close() };
}
