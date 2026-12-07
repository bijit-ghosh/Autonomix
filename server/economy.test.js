import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { seedState,mutate,present } from './economy.js';
import { createStore } from './store.js';

test('seed balances reconcile to original capital and realized P&L',()=>{
 const s=present(seedState()); assert.equal(s.summary.totalBalance,s.treasury.initialBalance+s.summary.netProfit);
});
test('allocating capital moves funds without increasing portfolio value',()=>{
 const s=seedState(), before=present(s).summary.totalBalance;
 const next=mutate(s,'create',{name:'Test',strategy:'Research',budget:10000,dailyLimit:1000});
 assert.equal(present(next).summary.totalBalance,before);assert.equal(next.treasury.balance,s.treasury.balance-10000);
});
test('rejects invalid cents, insufficient treasury, reserve breaches and oversized strings',()=>{
 for(const budget of [-1,NaN,Infinity,1.5,'100',Number.MAX_SAFE_INTEGER]) assert.throws(()=>mutate(seedState(),'create',{name:'Test',strategy:'Research',budget,dailyLimit:1}));
 assert.throws(()=>mutate(seedState(),'create',{name:'Test',strategy:'Research',budget:13_000_000,dailyLimit:1}),/Insufficient/);
 assert.throws(()=>mutate(seedState(),'create',{name:'Test',strategy:'Research',budget:8_000_000,dailyLimit:1}),/reserve/);
 assert.throws(()=>mutate(seedState(),'create',{name:'X'.repeat(61),strategy:'Research',budget:100,dailyLimit:1}),/1–60/);
});
test('paused agents cannot execute and cumulative caps stop additional spending',()=>{
 let s=mutate(seedState(),'pause',{id:'agent-atlas'});s.agents[1].dailyLimit=2500;s.agents[2].dailyLimit=1;
 s=mutate(s,'simulate');s=mutate(s,'simulate');
 assert.equal(s.agents[0].spentToday,0);assert.equal(s.agents[1].spentToday,2500);assert.equal(s.agents[2].spentToday,0);
 assert.ok(s.events.some(e=>e.message.includes('blocked')));
});
test('global daily spending cap and insufficient balance are enforced before revenue',()=>{
 let s=seedState();s.settings.dailySpendLimit=1800;
 s=mutate(s,'simulate');assert.equal(s.agents.reduce((n,a)=>n+a.spentToday,0),1800);
 s=seedState();s.agents[0].balance=0;s=mutate(s,'simulate');assert.equal(s.agents[0].spentToday,0);assert.equal(s.agents[0].balance,0);
});
test('reserve prevents spending and caps reset on a new UTC day',()=>{
 let s=seedState();s.settings.reserveFloor=present(s).summary.totalBalance;
 s=mutate(s,'simulate');assert.equal(s.agents.reduce((n,a)=>n+a.spentToday,0),0);
 s=seedState();s.day='2020-01-01';s.agents[0].spentToday=s.agents[0].dailyLimit;
 s=mutate(s,'simulate');assert.equal(s.agents[0].spentToday,1800);
});
test('proposal approval applies once; rejection applies no improvement',()=>{
 let s=mutate(seedState(),'approve',{id:'proposal-atlas'});assert.equal(s.agents[0].version,2);
 assert.throws(()=>mutate(s,'approve',{id:'proposal-atlas'}),/already/);assert.throws(()=>mutate(s,'reject',{id:'proposal-atlas'}),/already/);
 s=mutate(s,'reject',{id:'proposal-nova'});assert.equal(s.agents[1].version,1);
});
test('durable store survives recreation and rejected mutations leave no changes',()=>{
 const dir=mkdtempSync(join(tmpdir(),'autonomix-'));const path=join(dir,'state.sqlite');let store=createStore(path);
 try { store.dispatch('pause',{id:'agent-atlas'});const before=store.get();assert.throws(()=>store.dispatch('create',{name:'Fail',strategy:'Research',budget:-10,dailyLimit:1}));assert.deepEqual(store.get(),before);store.close();store=createStore(path);assert.deepEqual(store.get(),before); } finally {store.close();rmSync(dir,{recursive:true,force:true});}
});
test('downturn scenario drives agents into losses, auto-pauses and demotes them; resume requires the operator',()=>{
 let s=seedState();
 for(let i=0;i<3;i++) s=mutate(s,'simulate',{scenario:'downturn'});
 for(const a of s.agents){assert.equal(a.status,'paused');assert.equal(a.autonomy,0);assert.ok(a.revenue-a.costs<a.revenue);}
 assert.equal(s.events.filter(e=>e.message.includes('paused automatically')).length,3);
 const frozen=s.ledger.length; s=mutate(s,'simulate',{scenario:'downturn'});assert.equal(s.ledger.length,frozen);
 s=mutate(s,'resume',{id:'agent-atlas'});assert.equal(s.agents[0].status,'active');
});
test('downturn keeps capital reconciled and a profitable cycle resets the loss streak',()=>{
 let s=seedState();const p=x=>present(x).summary;
 s=mutate(s,'simulate',{scenario:'downturn'});s=mutate(s,'simulate',{scenario:'downturn'});
 assert.equal(s.agents[0].lossStreak,2);assert.equal(p(s).totalBalance,s.treasury.initialBalance+p(s).netProfit);
 s=mutate(s,'simulate');assert.equal(s.agents[0].lossStreak,0);assert.equal(s.agents[0].status,'active');
});
test('unknown scenarios are rejected atomically; omitted scenario behaves as before',()=>{
 for(const scenario of ['chaos','',null,'__proto__','constructor']) assert.throws(()=>mutate(seedState(),'simulate',{scenario}),/Scenario must be one of/);
 const a=mutate(seedState(),'simulate'),b=mutate(seedState(),'simulate',{scenario:'normal'});
 assert.deepEqual(a.agents.map(x=>x.balance),b.agents.map(x=>x.balance));
});
test('operator freeze halts simulation and allocation atomically and is reversible',()=>{
 let s=mutate(seedState(),'freeze');assert.equal(present(s).summary.frozen,true);
 const before=structuredClone(s);
 assert.throws(()=>mutate(s,'simulate'),/freeze is active/);
 assert.throws(()=>mutate(s,'create',{name:'Late',strategy:'Research',budget:10000,dailyLimit:1000}),/freeze is active/);
 assert.throws(()=>mutate(s,'freeze'),/already frozen/);
 assert.deepEqual(s,before);
 s=mutate(s,'unfreeze');assert.equal(present(s).summary.frozen,false);
 assert.throws(()=>mutate(s,'unfreeze'),/already running/);
 s=mutate(s,'simulate');assert.ok(s.ledger.length>seedState().ledger.length);
});
test('snapshots persisted before the freeze flag existed load as running',()=>{
 const legacy=seedState();delete legacy.frozen;assert.equal(present(legacy).summary.frozen,false);
 assert.equal(present(mutate(legacy,'freeze')).summary.frozen,true);
});
