const fs=require('node:fs');
const vm=require('node:vm');
const assert=require('node:assert/strict');
const path=require('node:path');
const Date=class extends globalThis.Date {constructor(...args){super(...(args.length?args:['2026-09-06T12:00:00Z']));}static now(){return globalThis.Date.parse('2026-09-06T12:00:00Z');}};
const root=path.resolve(__dirname,'..');
const helpers=fs.readFileSync(root+'/supabase/functions/gg-api/helpers.js','utf8').replace(/export \{[^}]+\};/,'').replace(/function uid\(prefix\) \{[^}]+\}/,'');
const source=fs.readFileSync(root+'/supabase/functions/gg-api/index.js','utf8').replace(/^import[^\n]+\n/gm,'').replace('export async function handler','async function handler').replace('Deno.serve(handler);','');
const testPassword='Test-only-password-987654!';
const testSalt=Array(16).fill(12);
const testHash=require('node:crypto').pbkdf2Sync(testPassword,Buffer.from(testSalt),600000,32,'sha256').toString('hex');
let credentials=['admin','student'].map(role=>({role,salt:testSalt,password_hash:testHash,version:'test-version'}));
let row={id:1,version:0,data:null,requests:[]},sessions=[],collide=false;
async function dbFetch(url,opts){
  const u=new URL(url),table=u.pathname.split('/').at(-1),b=opts.body?JSON.parse(opts.body):null;
  let result;
  if(table==='gg_credentials'){const c=credentials.find(c=>c.role===u.searchParams.get('role').slice(3));if(opts.method==='PATCH'){if(u.searchParams.get('version').slice(3)!==c.version)result=[];else{Object.assign(c,b);result=[c];}}else result=c?[c]:[];}
  else if(table==='gg_login_attempt')result=true;
  else if(table==='gg_sessions'){
    if(opts.method==='POST'){sessions.push(b);result=[b];}
    else if(opts.method==='DELETE'){sessions=sessions.filter(s=>s.token_hash!==u.searchParams.get('token_hash').slice(3));result=[];}
    else result=sessions.filter(s=>s.token_hash===u.searchParams.get('token_hash').slice(3)&&s.expires_at>new Date().toISOString());
  }else if(table==='gg_state'){
    if(opts.method==='PATCH'){
      if(collide){collide=false;row.version++;row.data.rankPrizes['1']='別端末の景品';}
      if(Number(u.searchParams.get('version').slice(3))!==row.version) result=[];
      else{row={...row,...b};result=[row];}
    }else result=[row];
  }else throw Error(table);
  return Response.json(result);
}
const ctx=vm.createContext({crypto:{subtle:globalThis.crypto.subtle,randomUUID:()=>globalThis.crypto.randomUUID(),getRandomValues:a=>a instanceof Uint32Array&&a.length===1?a.fill(4294967295):globalThis.crypto.getRandomValues(a)},Uint32Array,TextEncoder,Response,Request,fetch:dbFetch,Deno:{env:{get:()=> 'https://example.test'}},structuredClone,Date,console});
const coins=fs.readFileSync(root+'/supabase/functions/gg-api/coins.js','utf8').replace(/^import[^\n]+\n/gm,'').replace(/export \{[^}]+\};/,'');
vm.runInContext(helpers+'\n'+coins+'\n'+source+'\nglobalThis.handle=handler;',ctx);
async function rawCall(body,token){const r=await ctx.handle(new Request('https://test/',{method:'POST',headers:token?{Authorization:'Bearer '+token}:{},body:JSON.stringify(body)}));return {status:r.status,...await r.json()};}
async function call(body,token){if(body.action==='login'&&body.number!==undefined)body={role:'student',...body};return rawCall(body,token);}
(async()=>{
 let clock=globalThis.Date.parse('2026-10-01T00:00:00+09:00'),roll=0xffffffff;
 ctx.Date=class extends globalThis.Date {constructor(...args){super(...(args.length?args:[clock]));}static now(){return clock;}};
 ctx.crypto.getRandomValues=a=>a instanceof Uint32Array&&a.length===1?a.fill(roll):globalThis.crypto.getRandomValues(a);
 row.data={students:[{id:'s1',name:'生徒A',number:'001',grade:'中1'},{id:'s2',name:'生徒B',number:'002',grade:'中1'}],missions:[{id:'m',text:'勉強',deadlineDays:3}],draws:[{id:'stamps',studentId:'s1',status:'承認済み',approvedAt:'2026-10-01',value:12}],milestonePrizes:[{id:'old',threshold:1,name:'旧景品'}],hiddenMissions:[],testMissions:[],achievements:[],prizeSuggestions:[],rankPrizes:{},deliveries:{},dailyPullLimit:3,rankPrizeMonth:'2026-10',lastPromotionYear:2026};
 const admin=(await call({action:'login',role:'admin',password:testPassword})).token;
 const student=(await call({action:'login',number:'001'})).token;
 const other=(await call({action:'login',number:'002'})).token;
 assert.equal(row.data.halloweenCoins.loginDays.s1.streak,1);
 await call({action:'get'},student);assert.equal(row.data.halloweenCoins.loginDays.s1.streak,1);
 assert.equal((await call({action:'exchange_coin',requestId:'unset',expectedCost:null,expectedSpent:0},student)).status,400);
 assert.equal((await call({action:'set_coin_cost',requestId:'student-setting',expectedCost:null,stampCost:5},student)).status,403);
 assert.equal((await call({action:'set_coin_cost',requestId:'invalid',expectedCost:null,stampCost:0},admin)).status,400);
 assert.equal((await call({action:'set_coin_cost',requestId:'setting',expectedCost:null,stampCost:5},admin)).status,200);
 const exchange={action:'exchange_coin',requestId:'one',expectedCost:5,expectedSpent:0};
 assert.equal((await call(exchange,student)).status,200);assert.equal((await call(exchange,student)).status,200);
 assert.equal(row.data.halloweenCoins.entries.length,1);
 assert.equal((await call({...exchange,requestId:'double'},student)).status,409);
 assert.equal((await call({...exchange,requestId:'two',expectedSpent:5},student)).status,200);
 assert.equal((await call({...exchange,requestId:'three',expectedSpent:10},student)).status,403);
 assert.equal(row.data.draws[0].value,12);
 const privateView=await call({action:'get'},other);assert.equal(privateView.data.halloweenCoins.entries.length,0);assert.equal(privateView.data.halloweenCoins.loginDays,undefined);
 assert.equal(privateView.data.halloweenCoins.communityGoal.count,1,'two exchanged coins count as one person, visible to other students');
 assert.equal((await call({action:'get'},admin)).data.halloweenCoins.communityGoal.count,1);
 const entryId=row.data.halloweenCoins.entries[0].id;
 assert.equal((await call({action:'deliver_coin',requestId:'bad-deliver',id:entryId},student)).status,403);
 assert.equal((await call({action:'deliver_coin',requestId:'deliver',id:entryId},admin)).status,200);
 assert.equal((await call({action:'deliver_coin',requestId:'deliver-again',id:entryId},admin)).status,200);
 assert.equal(row.data.halloweenCoins.entries.filter(e=>e.deliveredAt).length,1);
 assert.equal((await call({action:'set_coin_cost',requestId:'cost3',expectedCost:5,stampCost:3},admin)).status,200);
 assert.equal(row.data.halloweenCoins.entries.reduce((n,e)=>n+e.stampCost,0),10);
 assert.equal((await call({action:'claim_prize',requestId:'retired',month:'2026-10',type:'milestone',ref:'old'},student)).status,403);
 roll=Math.floor(.014*4294967296);assert.equal((await call({action:'draw',requestId:'base-miss'},student)).result.coinReward,undefined);
 for(let day=2;day<=10;day++){clock=globalThis.Date.parse(`2026-10-${String(day).padStart(2,'0')}T00:00:00+09:00`);await call({action:'get'},student);assert.equal(row.data.halloweenCoins.loginDays.s1.streak,day);}
 ctx.sample=row.data;assert.equal(vm.runInContext("coinChance(sample,'s1')",ctx),.05);
 clock=globalThis.Date.parse('2026-10-12T00:00:00+09:00');await call({action:'get'},student);ctx.sample=row.data;assert.equal(vm.runInContext("coinChance(sample,'s1')",ctx),.01);
 clock=globalThis.Date.parse('2026-10-13T00:00:00+09:00');await call({action:'get'},student);ctx.sample=row.data;assert.equal(vm.runInContext("coinChance(sample,'s1')",ctx),.015);
 roll=Math.floor(.014*4294967296);collide=true;
 const win=await call({action:'draw',requestId:'win'},student);assert.equal(win.status,200);assert.equal(win.result.coinReward,true);assert.equal(win.result.status,'コイン当選');
 const coinsCount=row.data.halloweenCoins.entries.length;
 assert.equal((await call({action:'draw',requestId:'win'},student)).result.id,win.result.id);assert.equal(row.data.halloweenCoins.entries.length,coinsCount);row.requests=[];assert.equal((await call({action:'draw',requestId:'win'},student)).result.id,win.result.id);assert.equal(row.data.halloweenCoins.entries.length,coinsCount);
 assert.equal((await call({action:'report',requestId:'report-coin',id:win.result.id},student)).status,409);
 assert.equal((await call({action:'get'},other)).data.draws.some(d=>d.id===win.result.id),false);
 ctx.sample=row.data;assert.equal(vm.runInContext("coinSummary(sample,'s1').total",ctx),12);
 await call({action:'draw',requestId:'win2'},student);await call({action:'draw',requestId:'win3'},student);
 assert.equal((await call({action:'draw',requestId:'limit'},student)).status,400);
 const oldSave=structuredClone(row.data);delete oldSave.halloweenCoins;oldSave.draws=oldSave.draws.filter(d=>!d.coinReward);
 assert.equal((await call({action:'save',requestId:'old-save',version:row.version,data:oldSave},admin)).status,200);
 assert.equal(row.data.halloweenCoins.entries.length,coinsCount+2);assert.equal(row.data.draws.filter(d=>d.coinReward).length,3);
 clock=globalThis.Date.parse('2026-10-31T23:59:59+09:00');await call({action:'get'},student);ctx.sample=row.data;assert.equal(vm.runInContext("coinChance(sample,'s1')",ctx),.01);
 clock+=1000;
 assert.equal(row.data.halloweenCoins.entries[0].id,entryId);
 row.data.draws.push({id:'nov-stamps',studentId:'s1',status:'承認済み',approvedAt:'2026-11-01',value:4});
 ctx.sample=row.data;
 assert.equal(vm.runInContext("coinSummary(sample,'s1').available",ctx),6);
 assert.equal((await call({action:'exchange_coin',requestId:'nov-exchange',expectedCost:3,expectedSpent:10},student)).status,200);
 assert.equal((await call({action:'claim_prize',requestId:'nov-no-double-reward',month:'2026-11',type:'milestone',ref:'old'},student)).status,403);
 const november=await call({action:'draw',requestId:'november'},student);assert.equal(november.status,200);assert.equal(november.result.coinReward,true);
 ctx.sample=row.data;
 assert.equal(vm.runInContext("coinSpentForMonth(sample.draws,sample.halloweenCoins,'s1','2026-10')",ctx),12);
 assert.equal(vm.runInContext("coinSpentForMonth(sample.draws,sample.halloweenCoins,'s1','2026-11')",ctx),1);
 assert.equal(vm.runInContext("stampsForStudentMonth(sample.draws,'s1','2026-11')",ctx),4);
 clock=globalThis.Date.parse('2026-11-25T23:59:59+09:00');
 assert.equal((await call({action:'set_coin_cost',requestId:'final-day-setting',expectedCost:3,stampCost:3},admin)).status,200);
 assert.equal((await call({action:'exchange_coin',requestId:'final-day-exchange',expectedCost:3,expectedSpent:13},student)).status,200);
 clock+=1000;roll=0;
 assert.equal((await call({action:'exchange_coin',requestId:'closed',expectedCost:3,expectedSpent:16},student)).status,403);
 assert.equal((await call({action:'set_coin_cost',requestId:'closed-setting',expectedCost:3,stampCost:3},admin)).status,403);
 const closed=await call({action:'draw',requestId:'after-campaign'},student);assert.equal(closed.status,200);assert.equal(closed.result.coinReward,undefined);
 assert.equal((await call({action:'claim_prize',requestId:'nov-stamps-still-excluded',month:'2026-11',type:'milestone',ref:'old'},student)).status,403);
 row.data.draws.push({id:'after-campaign-stamp',studentId:'s1',status:'承認済み',approvedAt:'2026-11-26',value:1});
 assert.equal((await call({action:'claim_prize',requestId:'normal-prize-resumed',month:'2026-11',type:'milestone',ref:'old'},student)).status,200);
 ctx.sample=row.data;
 assert.equal(vm.runInContext("coinSummary(sample,'s1').total",ctx),16);
 assert.equal(vm.runInContext("stampsForStudentMonth(sample.draws,'s1','2026-11')",ctx),5);
 assert.equal((await call({action:'deliver_coin',requestId:'after-end-delivery',id:row.data.halloweenCoins.entries.at(-1).id},admin)).status,200);
 // The December event grants a prize ticket through the same authenticated API and daily limit.
 const counts={normal:0,santa:0,satan:0};
 for(let bucket=0;bucket<100;bucket++)counts[ctx.decemberOutcome('2026-12-01',(bucket+.5)/100)]++;
 assert.deepEqual(counts,{normal:60,santa:5,satan:35});
 assert.equal(ctx.decemberOutcome('2026-12-01',.6),'santa');
 assert.equal(ctx.decemberOutcome('2026-12-01',.65),'satan');
 assert.equal(ctx.doubleMissionWork('eトレ１回分'),'eトレ2回分');
 assert.equal(ctx.doubleMissionWork('英単語を10個覚える'),'英単語を20個覚える');
 for(const task of ['第1問を解く','教科書の5ページを読む','英語を読んで要約する','問3を2回解く']){
   assert.equal(ctx.doubleMissionWork(task),'次の課題を2セット：'+task);
 }
 row.data.missions=[{id:'dec-m',text:'eトレを１回分やる',deadlineDays:1}];
 clock=globalThis.Date.parse('2026-11-30T23:59:59.999+09:00');
 roll=0xffffffff;
 const draw=(requestId,token=student)=>call({action:'draw',requestId},token);
 assert.equal((await draw('nov-last')).result.decemberOutcome,undefined);
 clock+=1;
 roll=0;
 const normal=await draw('dec-first');
 assert.equal(normal.result.decemberOutcome,'normal');
 assert.equal(normal.result.missionText,'eトレを１回分やる');
 assert.equal(normal.result.deadline,'2026-12-02');
 roll=Math.floor(.62*4294967296);collide=true;
 const santa=await draw('santa');
 assert.equal(santa.result.decemberOutcome,'santa');
 assert.equal(santa.result.status,'チケット当選');
 assert.equal(santa.result.ticketReward,true);
 assert.equal(santa.result.coinReward,undefined);
 row.requests=[];
 assert.equal((await draw('santa')).result.id,santa.result.id);
 const gifts=()=>row.data.rewardShop.tickets.filter(e=>e.source==='santa');
 assert.equal(gifts().length,1);
 assert.equal(gifts()[0].drawId,santa.result.id);
 assert.equal((await call({action:'get'},other)).data.rewardShop.tickets.some(e=>e.source==='santa'),false);
 assert.equal((await call({action:'get'},student)).data.rewardShop.balance.availableTickets,1);
 assert.equal(gifts()[0].usedAt,null);
 roll=0xffffffff;
 // A losing CAS must read back the lock before a second device can create another draw.
 const races=await Promise.all([draw('satan-a'),draw('satan-b')]);
 assert.deepEqual(races.map(r=>r.status).sort(),[200,409]);
 const satan=races.find(r=>r.status===200).result;
 assert.equal(satan.decemberOutcome,'satan');
 assert.equal(satan.missionText,'eトレを2回分やる');
 assert.equal(satan.deadline,null);
 assert.equal(row.data.draws.filter(d=>d.decemberOutcome==='satan').length,1);
 const relog=(await call({action:'login',number:'001'})).token;
 assert.equal((await draw('locked-on-relogin',relog)).status,409);
 assert.equal((await draw(satan.drawRequestId,relog)).result.id,satan.id);
 roll=0;
 assert.equal((await draw('other-free',other)).status,200);
 const adminSave=(key,change)=>{
   const updated=structuredClone(row.data);
   change(updated);
   return call({action:'save',requestId:key,version:row.version,data:updated},admin);
 };
 const storedSatan=()=>row.data.draws.find(d=>d.id===satan.id);
 await adminSave('legacy-omission',d=>{d.draws=d.draws.filter(x=>x.id!==satan.id);});
 assert.equal(storedSatan().status,'進行中');
 const report=id=>call({action:'report',id:satan.id,requestId:id},relog);
 assert.equal((await report('reported')).status,200);
 assert.equal((await draw('reported-still-locked',relog)).status,409);
 const review=(key,status)=>adminSave(key,d=>{d.draws.find(x=>x.id===satan.id).status=status;});
 await review('returned','進行中');
 assert.equal(storedSatan().status,'進行中');
 assert.equal((await draw('returned-still-locked',relog)).status,409);
 await report('reported-again');
 await review('approved','承認済み');
 assert.equal((await draw('unlocked-but-daily-limit',relog)).status,400);
 clock=globalThis.Date.parse('2026-12-31T23:59:59.999+09:00');roll=0xffffffff;
 const last=await draw('dec-last',relog);
 assert.equal(last.result.decemberOutcome,'satan');
 clock+=1;
 assert.equal((await draw('year-change-lock',relog)).status,409);
 assert.ok((await call({action:'get'},relog)).data.draws.some(d=>d.id===last.result.id));
 assert.equal((await call({action:'report',id:last.result.id,requestId:'jan-report'},relog)).status,200);
 await adminSave('jan-approve',d=>{d.draws.find(x=>x.id===last.result.id).status='承認済み';});
 const january=await draw('after-december',relog);
 assert.equal(january.result.decemberOutcome,undefined);assert.equal(january.result.coinReward,undefined);
 console.log('PASS: December odds, quantities, JST boundaries, Santa prize tickets, collision, retry, relogin, review, daily limit and January unlock');
 // Frontend uses the same period, carryover, and normal-prize rules as the server.
 const html=fs.readFileSync(root+'/index.html','utf8');
 const clientPolicy=html.slice(html.indexOf('// Preserve October balances'),html.indexOf('function computeEarnedPrizes('));
 const serverPolicy=helpers.slice(helpers.indexOf('// Preserve October balances'),helpers.indexOf('function computeEarnedPrizes('));
 assert.equal(clientPolicy,serverPolicy);
 assert.ok(html.includes('myMilestoneStampsThisMonth:')||html.includes('    myMilestoneStampsThisMonth,'));
 console.log('PASS: coin permissions, duplicate protection, preserved balances, November carryover and wins, monthly spent markers, JST November 25 expiry, normal prizes resume without double use, rankings and archive retained');
})().catch(e=>{console.error(e);process.exitCode=1;});

