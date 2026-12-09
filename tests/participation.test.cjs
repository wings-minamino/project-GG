const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict'),path=require('node:path');
const html=fs.readFileSync(path.join(__dirname,'../index.html'),'utf8');
let focused=null,scrolled=null,openedPrizes=0;
const ctx=vm.createContext({Date,
  document:{getElementById:id=>({scrollIntoView:options=>scrolled={id,...options},focus:()=>focused=id})},
  window:{matchMedia:()=>({matches:true})},React:{createElement:(tag,props,...children)=>({tag,props:props||{},children})}});
vm.runInContext(html.slice(html.indexOf('function missionDeadlineLabel('),html.indexOf('function StudentMissionView(')),ctx);
const base={rewardShop:{balance:{availableTickets:0},exchanges:[]},myActive:[],canPull:true,limitReached:false,isAnimating:false,onOpenPrizes:()=>openedPrizes++};
assert.equal(ctx.participationNextStep(base).target,'gg-mission-draw');
const ticket={...base,rewardShop:{balance:{availableTickets:1},exchanges:[]}};
assert.equal(ctx.participationNextStep(ticket).target,'gg-reward-shop');
assert.match(ctx.participationNextStep(ticket).title,/チケット/);
const waiting={...base,rewardShop:{balance:{availableTickets:0},exchanges:[{id:'exchange',deliveredAt:null}]}};
assert.match(ctx.participationNextStep(waiting).title,/受け取ろう/);
assert.equal(ctx.participationNextStep(waiting).target,'gg-reward-shop');
waiting.rewardShop.exchanges[0].deliveredAt='2026-12-09';
assert.equal(ctx.participationNextStep(waiting).target,'gg-mission-draw');
const active=[{id:'later',status:'進行中',missionText:'後日の課題',deadline:'2026-12-11'},
  {id:'pending',status:'承認待ち',missionText:'報告済み',deadline:'2026-12-08'},
  {id:'today',status:'進行中',missionText:'今日の課題',deadline:'2026-12-09'},
  {id:'none',status:'進行中',missionText:'期限なし'}];
assert.deepEqual(Array.from(ctx.orderStudentMissions(active),draw=>draw.id),['today','later','none','pending']);
assert.equal(active[0].id,'later','sorting must not mutate the source data');
const step=ctx.participationNextStep({...ticket,myActive:active});
assert.equal(step.target,'gg-mission-today');assert.equal(step.description,'今日の課題');
assert.equal(ctx.missionDeadlineLabel('2026-12-09','2026-12-09'),'今日まで');
assert.equal(ctx.missionDeadlineLabel('2026-12-10','2026-12-09'),'明日まで');
assert.equal(ctx.missionDeadlineLabel('2027-01-01','2026-12-31'),'明日まで');
assert.equal(ctx.missionDeadlineLabel(null),'');
assert.match(ctx.participationNextStep({...base,myActive:[active[1]],canPull:false}).title,/先生の確認/);
assert.equal(ctx.participationNextStep({...base,myActive:[active[1]],canPull:false}).target,'gg-student-missions');
assert.match(ctx.participationNextStep({...base,canPull:false,limitReached:true}).title,/今日の抽選は完了/);
assert.match(ctx.participationNextStep({...ticket,canPull:false,isAnimating:true}).title,/抽選中/);
assert.match(ctx.participationNextStep({...base,canPull:false}).title,/準備中/);
const satan={id:'satan',status:'承認待ち',decemberOutcome:'satan',missionText:'サタン課題'};
assert.equal(ctx.participationNextStep({...ticket,myActive:[...active,satan]}).target,'gg-mission-satan');
const nodes=n=>Array.isArray(n)?n.flatMap(nodes):n&&typeof n==='object'?[n,...nodes(n.children)]:[];
const tree=ctx.StudentParticipationGuide({...base,myActive:active});
nodes(tree).find(n=>n.tag==='button').props.onClick();
assert.equal(focused,'gg-mission-today');assert.equal(scrolled.behavior,'auto');
assert.equal(nodes(tree).filter(n=>n.tag==='li').length,3);
assert.ok(JSON.stringify(tree).includes('スタンプで景品と交換'));
assert.ok(!JSON.stringify(tree).includes('コイン'));
nodes(ctx.StudentParticipationGuide(ticket)).find(n=>n.tag==='button').props.onClick();
assert.equal(openedPrizes,1,'reward guidance must switch to the prize page instead of searching a hidden element');
assert.equal(focused,'gg-mission-today');
console.log('PASS: participation guidance, ticket and delivery shortcuts, mission priority, deadlines, no source mutation, navigation and reduced motion');
