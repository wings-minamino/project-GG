const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict'),path=require('node:path');
const root=path.resolve(__dirname,'..');
const helper=fs.readFileSync(root+'/supabase/functions/gg-api/helpers.js','utf8');
const eligible=helper.slice(helper.indexOf('function isRankingEligible('),helper.indexOf('// Preserve October balances'));
const coinsSource=fs.readFileSync(root+'/supabase/functions/gg-api/coins.js','utf8').replace(/^import[^\n]+\n/gm,'').replace(/export \{[^}]+\};/,'');
const api=fs.readFileSync(root+'/supabase/functions/gg-api/index.js','utf8');
const ctx=vm.createContext({structuredClone,Date,monthKey:s=>s?.slice(0,7),rewardMonth:()=> '2026-10',todayStr:()=> '2026-10-29',fail:()=>{throw Error('unauthorized');}});
vm.runInContext(eligible+coinsSource+api.slice(api.indexOf('function view('),api.indexOf('export async function handler(')),ctx);
// The request handler migrates legacy state before exposing a view. Support
// the historical fixture on both sides of the reward-shop API migration.
if(api.includes('function migrateRewardShop(')) {
  vm.runInContext(api.slice(api.indexOf('function migrateRewardShop('),api.indexOf('async function settleRewardShop('))+
    api.slice(api.indexOf('function rewardBalance('),api.indexOf('function validatePrize(')),ctx);
}
const data={students:[...Array.from({length:26},(_,i)=>({id:'s'+i,name:i===0?'test':'生徒',number:String(i+2)})),{id:'sirxz3gy',name:'renamed verification',number:'999'}],draws:[],prizeSuggestions:[],achievements:[],deliveries:{},
  halloweenCoins:{stampCost:5,loginDays:{s0:{date:'2026-10-29',streak:2}},entries:Array.from({length:24},(_,i)=>({id:'e'+i,studentId:'s'+i,source:i%2?'gacha':'exchange',deliveredAt:i%2?null:'2026-10-29'}))}};
assert.equal(ctx.coinCommunityGoal({students:data.students}).count,0,'legacy state starts at zero');
data.halloweenCoins.entries.push({studentId:'s0',source:'exchange'},{studentId:'s0',source:'gacha'},{studentId:'sirxz3gy',source:'gacha'},{studentId:'deleted',source:'exchange'},{studentId:'s24',source:'unknown'});
let goal=ctx.coinCommunityGoal(data);
assert.equal(goal.count,24,'count people once; exclude verification, deleted accounts and non-coin records');
assert.equal(goal.target,25);
assert.deepEqual(Object.keys(goal).sort(),['count','target'],'only aggregate counts can be shared');
data.halloweenCoins.entries.push({studentId:'s24',source:'exchange'});
assert.equal(ctx.coinCommunityGoal(data).count,25);
data.halloweenCoins.entries.push({studentId:'s25',source:'gacha'});
assert.equal(ctx.coinCommunityGoal(data).count,26,'keep actual count above target');
if(ctx.migrateRewardShop)ctx.migrateRewardShop(data);
const original=JSON.stringify(data);
const student=ctx.view({version:1,data},{role:'student',student_id:'s1'}).data.halloweenCoins;
const admin=ctx.view({version:1,data},{role:'admin'}).data.halloweenCoins;
assert.equal(student.communityGoal.count,26);assert.equal(admin.communityGoal.count,26);
assert.equal(student.entries.length,1);assert.equal(student.entries[0].studentId,'s1');
assert.equal(student.loginDays,undefined,'do not expose other students login streaks');
assert.equal(admin.entries.length,data.halloweenCoins.entries.length);
assert.equal(JSON.stringify(data),original,'view and aggregate must not change persisted state');

for(const file of ['index.html','admin/index.html']){
  const html=fs.readFileSync(root+'/'+file,'utf8');
  assert.ok(!html.includes('React.createElement(CoinCommunityGoal'),'retired coin targets must not be mounted');
  assert.ok(!html.includes('React.createElement(HalloweenCoinPanel'),'retired coin exchange must not be mounted');
  assert.ok(!html.includes('React.createElement(HalloweenCoinAdmin'),'retired coin settings must not be mounted');
}
console.log('PASS: historical coin accounting, verification exclusion, private API histories, read-only derived counts and retired coin displays');
