const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..');
const source=fs.readFileSync(path.join(root,'supabase/functions/gg-api/index.js'),'utf8');
const helpers=fs.readFileSync(path.join(root,'supabase/functions/gg-api/helpers.js'),'utf8');
let clock=globalThis.Date.parse('2026-12-01T00:00:00+09:00');
const Clock=class extends Date {static now(){return clock;}};
const ctx=vm.createContext({Date:Clock});
vm.runInContext(source.slice(source.indexOf('function decemberProbabilities('),source.indexOf('function doubleMissionWork('))+helpers.slice(helpers.indexOf('function todayStr('),helpers.indexOf('function addDays(')),ctx);
const count=date=>{
  const counts={normal:0,santa:0,satan:0};
  for(let i=0;i<10000;i++)counts[ctx.decemberOutcome(date,(i+.5)/10000)]++;
  return counts;
};
assert.deepEqual(count('2026-12-01'),{normal:7000,santa:1000,satan:2000});
assert.deepEqual(count('2026-12-13'),{normal:5000,santa:3000,satan:2000});
assert.deepEqual(count('2026-12-25'),{normal:3000,santa:5000,satan:2000});
let previous=0;
for(let day=1;day<=31;day++){
  const date='2026-12-'+String(day).padStart(2,'0');
  const odds=ctx.decemberProbabilities(date), counts=count(date);
  assert.equal(odds.normal+odds.santa+odds.satan,100);
  assert.equal(counts.satan,2000);
  if(day<=25){assert.ok(odds.santa>=previous);previous=odds.santa;}
  else assert.deepEqual(counts,{normal:7000,santa:1000,satan:2000});
  assert.equal(ctx.decemberOutcome(date,odds.normal/100-1e-8),'normal');
  assert.equal(ctx.decemberOutcome(date,odds.normal/100),'santa');
  assert.equal(ctx.decemberOutcome(date,.8-1e-8),'santa');
  assert.equal(ctx.decemberOutcome(date,.8),'satan');
}
for(const date of ['2026-11-30','2027-01-01','2026-12-00','2026-12-32','invalid',null])assert.equal(ctx.decemberOutcome(date,.5),null);
clock=Date.parse('2026-12-24T14:59:59.999Z');
assert.equal(ctx.todayStr(),'2026-12-24');assert.equal(ctx.decemberOutcome(ctx.todayStr(),.31),'normal');
clock++;
assert.equal(ctx.todayStr(),'2026-12-25');assert.equal(ctx.decemberOutcome(ctx.todayStr(),.31),'santa');
clock=Date.parse('2026-12-25T15:00:00Z');
assert.equal(ctx.todayStr(),'2026-12-26');assert.equal(ctx.decemberOutcome(ctx.todayStr(),.31),'normal');
for(const file of ['index.html','admin/index.html']){
  const html=fs.readFileSync(path.join(root,file),'utf8');
  const stage=html.slice(html.indexOf('function DecemberStage('),html.indexOf('function DecemberMachine('));
  assert.ok(!stage.includes('抽選確率'));
  assert.ok(!/\d+%/.test(stage));
  assert.ok(stage.includes('ガチャの内容'));
}
console.log('PASS: all December days, fixed Satan odds, Christmas ramp/reset, JST midnight, exact thresholds, no visible rates');
