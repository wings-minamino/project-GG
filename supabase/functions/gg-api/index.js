import {photoAction} from './photos.js';
import {coinSeason,coinState,coinCommunityGoal,coinSummary,recordCoinVisit,coinChance} from './coins.js';
import {computeRanking, rankPrizeEligibility, computeRankAwards, coinMilestonesPaused,settleStudentRanks, milestoneClaimOpen, computeEarnedPrizes, deliveryKey, deriveAdminPassword, todayStr, addDays, randomCapsuleColor, isMissionEligible, computePeriodKeysMet, currentAcademicYear, promoteStudentGrade} from './helpers.js';

// Bearer-token authentication, no ambient cookies: also supports VS Code Live Server.
const globalHeaders = {'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'content-type, authorization','Access-Control-Allow-Methods':'POST, OPTIONS','Content-Type':'application/json','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'};
const fail = (status,message) => { throw Object.assign(new Error(message),{status}); };
async function db(path,method='GET',body) {
  const key=Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  const r=await fetch(Deno.env.get('SUPABASE_URL')+'/rest/v1/'+path,{method,headers:{apikey:key,Authorization:'Bearer '+key,'Content-Type':'application/json',Prefer:'return=representation'},body:body===undefined?undefined:JSON.stringify(body)});
  if(!r.ok) fail(503,'保存先に接続できません。時間をおいて再試行してください。');
  return r.status===204?null:await r.json();
}
async function hash(s) {return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(s))),b=>b.toString(16).padStart(2,'0')).join('');}
const uid=()=>crypto.randomUUID();
async function settleCoinVisit(row,session){
  if(session.role!=='student'||!coinSeason())return row;
  for(let attempt=0;attempt<5;attempt++){
    const data=structuredClone(row.data);
    if(!data||!recordCoinVisit(data,session.student_id))return row;
    const saved=await db('gg_state?id=eq.1&version=eq.'+row.version,'PATCH',{version:row.version+1,data});
    if(saved.length)return saved[0];
    row=(await db('gg_state?id=eq.1'))[0];
  }
  fail(409,'ログイン記録を更新中です。もう一度お試しください。');
}
function migrateRewardShop(data) {
  if (!data || data.rewardShop?.schemaVersion === 1) return false;
  if (data.rewardShop) fail(503, '景品データの形式を確認する必要があります');
  const prizes = (data.milestonePrizes || []).filter(prize =>
    typeof prize.name === 'string' && prize.name.trim() &&
    Number.isSafeInteger(prize.threshold) && prize.threshold > 0
  ).map(prize => ({
    id: prize.id, name: prize.name.trim(), image: '', stampCost: prize.threshold,
    active: true, revision: 1
  }));
  const tickets = [];
  for (const entry of data.halloweenCoins?.entries || []) {
    if (entry.source !== 'santa' || entry.deliveredAt) continue;
    const ticket = {
      id: 'legacy-santa-' + entry.id, studentId: entry.studentId, source: 'santa',
      drawId: entry.drawId || null, createdAt: entry.createdAt,
      usedAt: null, exchangeId: null
    };
    tickets.push(ticket);
    entry.replacedByTicketId = ticket.id;
    const draw = data.draws.find(draw => draw.id === entry.drawId && draw.studentId === entry.studentId);
    if (draw) {
      delete draw.coinReward;
      Object.assign(draw, {ticketReward: true, status: 'チケット当選', missionText: '景品交換チケット1枚プレゼント！'});
    }
  }
  data.rewardShop = {schemaVersion: 1, prizes, tickets, exchanges: []};
  return true;
}
async function settleRewardShop(row) {
  for (let attempt = 0; attempt < 5; attempt++) {
    if (!row.data || row.data.rewardShop?.schemaVersion === 1) return row;
    const data = structuredClone(row.data);
    migrateRewardShop(data);
    const saved = await db('gg_state?id=eq.1&version=eq.' + row.version, 'PATCH', {version: row.version + 1, data});
    if (saved.length) return saved[0];
    row = (await db('gg_state?id=eq.1'))[0];
  }
  fail(409, '景品データを更新中です。もう一度お試しください。');
}
function rewardBalance(data, studentId) {
  const totalStamps = data.draws.filter(draw => draw.studentId === studentId && draw.status === '承認済み')
    .reduce((total, draw) => total + (draw.value || 1), 0);
  const pastSpending = (data.halloweenCoins?.entries || []).filter(entry => entry.studentId === studentId && entry.source === 'exchange')
    .reduce((total, entry) => total + entry.stampCost, 0);
  const shop = data.rewardShop;
  const spentStamps = pastSpending + shop.exchanges.filter(exchange => exchange.studentId === studentId)
    .reduce((total, exchange) => total + exchange.stampCost, 0);
  return {
    totalStamps, spentStamps, availableStamps: Math.max(0, totalStamps - spentStamps),
    availableTickets: shop.tickets.filter(ticket => ticket.studentId === studentId && !ticket.usedAt).length
  };
}
function validatePrize(name, image, stampCost) {
  const title = typeof name === 'string' ? name.trim() : '';
  if (!title || title.length > 200) fail(400, '景品名を1〜200文字で入力してください');
  if (!Number.isSafeInteger(stampCost) || stampCost < 1 || stampCost > 1000000) fail(400, '必要スタンプ数は1〜1000000の整数で入力してください');
  if (typeof image !== 'string' || image.length > 180000) fail(400, '景品画像のサイズを小さくして、もう一度選んでください');
  if (image) {
    const match = image.match(/^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/]+={0,2})$/);
    if (!match || match[2].length % 4 !== 0) fail(400, '景品画像はJPEG・PNG・WebPで登録してください');
    let bytes;
    try { bytes = atob(match[2]); } catch { fail(400, '景品画像を読み込めません。選び直してください'); }
    const valid = match[1] === 'jpeg' ? bytes.startsWith('\xff\xd8\xff') :
      match[1] === 'png' ? bytes.startsWith('\x89PNG\r\n\x1a\n') :
      bytes.startsWith('RIFF') && bytes.slice(8,12) === 'WEBP';
    if (!valid) fail(400, '景品画像の形式を確認してください');
  }
  return {name: title, image, stampCost};
}
async function credential(role) {
  const c=(await db('gg_credentials?role=eq.'+role))[0];
  if(!c)fail(503,'ログイン設定を準備中です');
  return c;
}
async function matches(password,c) {
  if(typeof password!=='string'||password.length>200)return false;
  const actual=await deriveAdminPassword(password,c.salt);
  let diff=actual.length^c.password_hash.length;
  for(let i=0;i<actual.length;i++)diff|=actual.charCodeAt(i)^c.password_hash.charCodeAt(i);
  return diff===0;
}
async function limit(key) {
  if(!await db('rpc/gg_login_attempt','POST',{bucket:await hash(key)}))fail(429,'操作回数が多いため、5分後にお試しください。');
}
function rewardMonth() {return new Date(Date.now()+9*3600000).toISOString().slice(0,7);}
function closeRankMonths(data,month=rewardMonth()) {
  data.rankPrizeHistory=data.rankPrizeHistory||{};
  data.rankPrizeMonth=data.rankPrizeMonth||month;
  while(data.rankPrizeMonth<month) {
    const old=data.rankPrizeMonth,prizes=structuredClone(data.rankPrizes);
    if(!data.rankPrizeHistory[old]) {
      const ranking = computeRanking(data.draws, data.students, old);
      const eligibility = rankPrizeEligibility(ranking, old);
      data.rankPrizeHistory[old] = {
        prizes, eligibility, earned: computeRankAwards(ranking, prizes, eligibility),
        finalizedAt: new Date().toISOString()
      };
    }
    const [y,m]=old.split('-').map(Number);
    data.rankPrizeMonth=m===12?(y+1)+'-01':y+'-'+String(m+1).padStart(2,'0');
    data.rankPrizes={'1':'','2':'','3':''};
  }
  return settleStudentRanks(data,month);
}
async function settleRankMonths(row) {
  for(let attempt=0;attempt<5;attempt++) {
    if(!row.data||(row.data.rankPrizeMonth===rewardMonth()&&(!row.data.rankRules||row.data.rankMonth===rewardMonth())))return row;
    const data=closeRankMonths(structuredClone(row.data));
    const saved=await db('gg_state?id=eq.1&version=eq.'+row.version,'PATCH',{version:row.version+1,data});
    if(saved.length)return saved[0];
    row=(await db('gg_state?id=eq.1'))[0];
  }
  fail(409,'月次更新中です。もう一度お試しください。');
}
function validate(data) {
  if(!data || typeof data!=='object') fail(400,'データの形式が違います');
  for(const k of ['students','missions','draws','milestonePrizes','hiddenMissions','testMissions','achievements','prizeSuggestions']) {
    if(!Array.isArray(data[k]) || data[k].length>50000 || data[k].some(x=>!x || typeof x.id!=='string') || new Set(data[k].map(x=>x.id)).size!==data[k].length) fail(400,'データの形式が違います: '+k);
  }
  if(data.students.some(s=>typeof s.name!=='string'||typeof s.number!=='string') || new Set(data.students.map(s=>s.number)).size!==data.students.length) fail(400,'生徒番号を確認してください');
  if(!data.rankPrizes||!data.deliveries||!Number.isFinite(data.dailyPullLimit)||data.dailyPullLimit<0) fail(400,'設定データを確認してください');
}
function validateMissionDays(days) {
  if (days !== null && (!Number.isSafeInteger(days) || days < 1 || Number.isNaN(new Date(Date.now()+86400000*days).getTime()))) fail(400,'期限は空欄、または1以上の整数で入力してください');
}
function validateMissionReward(reward) {
  if (!Number.isSafeInteger(reward) || reward < 1) fail(400,'シールの枚数は1以上の整数で入力してください');
}
function validateMissionDate(date) {
  if (date === null) return;
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) fail(400,'締切日を確認してください');
  const time=Date.parse(date+'T00:00:00Z');
  if (!Number.isFinite(time) || new Date(time).toISOString().slice(0,10)!==date) fail(400,'締切日を確認してください');
}
function validateMissionAudience(audience, students) {
  if (!audience || ![null,'elementary','juniorHigh','highSchool'].includes(audience.targetGroup)) fail(400,'ガチャの対象を選んでください');
  const {targetGroup, targetStudentIds} = audience;
  if (targetStudentIds === null) return {targetGroup, targetStudentIds:null};
  if (targetGroup !== null || !Array.isArray(targetStudentIds) || !targetStudentIds.length || targetStudentIds.length > students.length) fail(400,'対象の生徒を1人以上選んでください');
  const registered = new Set(students.map(s => s.id));
  if (targetStudentIds.some(id => !registered.has(id)) || new Set(targetStudentIds).size !== targetStudentIds.length) fail(400,'対象の生徒を選び直してください');
  return {targetGroup:null, targetStudentIds};
}
function derived(data) {
  const year=currentAcademicYear();
  if(!Number.isInteger(data.lastPromotionYear)||data.lastPromotionYear<2000) data.lastPromotionYear=year;
  if(data.lastPromotionYear<year){
    for(let y=data.lastPromotionYear;y<year;y++) data.students=data.students.map(promoteStudentGrade).filter(Boolean);
    data.lastPromotionYear=year;
  }
  for(const s of data.students) for(const hm of data.hiddenMissions) for(const periodKey of computePeriodKeysMet(data.draws,s.id,hm)) {
    if(data.achievements.some(a=>a.studentId===s.id&&a.hiddenMissionId===hm.id&&a.periodKey===periodKey)) continue;
    const reward=hm.stampReward||1;
    data.achievements.push({id:uid(),studentId:s.id,hiddenMissionId:hm.id,periodKey,achievedAt:todayStr(),seen:false,missionName:hm.name,reward});
    data.draws.push({id:uid(),studentId:s.id,missionId:hm.id,missionText:'[隠しミッション] '+hm.name,status:'承認済み',color:'#E8A93B',drawnAt:todayStr(),approvedAt:todayStr(),value:reward,hidden:true});
  }
  return data;
}
function view(row,session) {
  if(!row.data) return {version:row.version,data:null};
  const communityGoal=coinCommunityGoal(row.data);
  if(session.role==='admin') return {version:row.version,data:{...row.data,rewardShop:{...row.data.rewardShop,ticketStampValue:REWARD_TICKET_STAMP_VALUE},halloweenCoins:{...coinState(row.data),communityGoal}}};
  const allowed=['rewardShop','halloweenCoins','missions','draws','students','rankPrizes','rankPrizeMonth','rankPrizeHistory','rankRules','rankMonth','studentRanks','rankHistory','milestonePrizes','deliveries','prizeClaims','hiddenMissions','testMissions','achievements','prizeSuggestions','missionSuggestions','lastPromotionYear','dailyPullLimit'];
  const d=structuredClone(Object.fromEntries(allowed.filter(k=>Object.hasOwn(row.data,k)).map(k=>[k,row.data[k]]))),id=session.student_id;
  d.missionSuggestions=(d.missionSuggestions||[]).filter(x=>x.studentId===id);
  const student=d.students.find(s=>s.id===id);
  if(!student) fail(401,'生徒の登録が変更されました。ログインし直してください。');
  d.missions=(d.missions||[]).filter(m=>isMissionEligible(m,student.grade,id)).map(({targetStudentIds,...mission})=>mission);
  d.students=d.students.map(s=>s.id===id?s:{id:s.id,name:s.name,number:'',school:'',grade:''});
  // Ranking needs only other students' approved stamp totals, never their missions or login numbers.
  d.draws=d.draws.filter(x=>x.status==='承認済み'||(x.studentId===id&&!(x.deadline&&x.deadline<todayStr()))).map(x=>x.studentId===id?x:{id:x.id,studentId:x.studentId,status:x.status,approvedAt:x.approvedAt,value:x.value});
  d.prizeSuggestions=d.prizeSuggestions.filter(x=>x.studentId===id && Date.now()-(x.createdAtMs||Date.parse(x.createdAt))<7*86400000).map(({id,studentId,text,createdAt,createdAtMs})=>({id,studentId,text,createdAt,createdAtMs}));
  d.achievements=d.achievements.filter(x=>x.studentId===id);
  d.deliveries=Object.fromEntries(Object.entries(d.deliveries).filter(([key])=>key.startsWith(id+'|')));
  d.prizeClaims=Object.fromEntries(Object.entries(d.prizeClaims||{}).filter(([,claim])=>claim.studentId===id));
  d.studentRanks={[id]:d.studentRanks?.[id]||0};
  d.rankHistory=Object.fromEntries(Object.entries(d.rankHistory||{}).map(([month,h])=>[month,{...h,results:h.results?.[id]?{[id]:h.results[id]}:{}}]));
  const prizeMonth = d.rankPrizeMonth || rewardMonth();
  const eligibility = rankPrizeEligibility(computeRanking(d.draws, d.students, prizeMonth), prizeMonth);
  if (eligibility?.unlocked === false) d.rankPrizes = {};
  d.rankPrizeHistory = Object.fromEntries(Object.entries(d.rankPrizeHistory || {}).map(([month, history]) => [month, {
    prizes: history.eligibility?.unlocked === false ? {} : history.prizes,
    eligibility: history.eligibility ? {unlocked: history.eligibility.unlocked} : null,
    finalizedAt: history.finalizedAt,
    earned: (history.earned || []).filter(award => award.studentId === id)
  }]));
  d.halloweenCoins={stampCost:coinState(row.data).stampCost,entries:coinState(row.data).entries.filter(e=>e.studentId===id),communityGoal};
  d.rewardShop = {
    schemaVersion: 1,
    ticketStampValue: REWARD_TICKET_STAMP_VALUE,
    prizes: row.data.rewardShop.prizes.filter(prize => prize.active).map(({createdRequestId, ...prize}) => prize),
    tickets: row.data.rewardShop.tickets.filter(ticket => ticket.studentId === id),
    exchanges: row.data.rewardShop.exchanges.filter(exchange => exchange.studentId === id),
    balance: rewardBalance(row.data, id)
  };
  d.hiddenMissions=[]; d.testMissions=[];
  return {version:row.version,data:d};
}
const REWARD_TICKET_STAMP_VALUE = 5;
function decemberProbabilities(date) {
  if (typeof date !== 'string' || !/^2026-12-(0[1-9]|[12][0-9]|3[01])$/.test(date)) return null;
  const day = Number(date.slice(-2));
  // Japan-local calendar days from todayStr(). Santa gains share from Satan;
  // the normal share is fixed. The opening mix returns after Christmas Day.
  const santa = day <= 25 ? Math.round(5 + (day - 1) * 15 / 24) : 5;
  return {normal:60, santa, satan:40 - santa};
}

function decemberOutcome(date, roll) {
  const odds = decemberProbabilities(date);
  if (!odds) return null;
  if (roll < odds.normal / 100) return 'normal';
  return roll < (odds.normal + odds.santa) / 100 ? 'santa' : 'satan';
}

function doubleMissionWork(text) {
  // Rewrite straightforward quantities only. Page references, scores and compound tasks
  // keep their original wording and become two complete sets.
  const unit = /([0-9０-９]+)(\s*)(回分|回|問|枚|単語|語|個|題|セット|分間|分|時間)(?=(?:分)?(?:を|やる|解く|する|行う|取り組む|勉強|練習|読む|覚える|完成|進める|以上|ずつ|[!！。\s]|$))/u;
  const match = text.match(unit);
  if (match && (text.match(/[0-9０-９]+/gu) || []).length === 1 &&
      !/(?:第|マイナス|[-−～〜~.．])\s*$/.test(text.slice(0, match.index))) {
    const amount = Number(match[1].normalize('NFKC')) * 2;
    if (Number.isSafeInteger(amount) && amount > 0) {
      return text.replace(unit, () => amount + match[2] + match[3]);
    }
  }
  return '次の課題を2セット：' + text;
}

function drawsAfterAdminSave(submitted, stored = []) {
  const submittedById = new Map(submitted.map(draw => [draw.id, draw]));
  const protectedDraws = stored.filter(d => d.coinReward || d.ticketReward || d.photoReward || d.decemberOutcome === 'satan');
  const protectedIds = new Set(protectedDraws.map(d => d.id));
  const ordinary = submitted.filter(d => !d.coinReward && !d.ticketReward && d.decemberOutcome !== 'santa' && !d.photoReward && !protectedIds.has(d.id));
  return ordinary.concat(protectedDraws.map(draw => {
    if (draw.decemberOutcome !== 'satan' || draw.status !== '承認待ち') return draw;
    const review = submittedById.get(draw.id);
    if (review?.status === '承認済み') return {...draw, status:'承認済み', approvedAt:todayStr()};
    if (review?.status === '進行中') return {...draw, status:'進行中'};
    return draw;
  }));
}
export async function handler(req) {
  const origin=req.headers.get('origin');
  const allowedOrigin=!origin||origin==='https://wings-minamino.github.io'||/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
  if(!allowedOrigin)return Response.json({error:'許可されていない接続元です'},{status:403,headers:{'Content-Type':'application/json','Cache-Control':'no-store'}});
  const headers={...globalHeaders,'Access-Control-Allow-Origin':origin||'https://wings-minamino.github.io','Vary':'Origin'};
  if(req.method==='OPTIONS') return new Response('ok',{headers});
  try {
    if(req.method!=='POST') fail(405,'POST required');
    const raw=await req.text(); if(raw.length>5000000) fail(413,'データが大きすぎます');
    let b;try{b=JSON.parse(raw);}catch{fail(400,'JSON形式を確認してください');}
    if(!b||typeof b!=='object'||Array.isArray(b))fail(400,'データ形式を確認してください');
    let row;
    if(b.action==='login') {
      if(!['admin','student'].includes(b.role))fail(400,'ログイン種別を確認してください');
      await limit('ip:'+ (req.headers.get('x-forwarded-for')||'unknown').split(',')[0]);
      // Account-level throttling also holds if a client spoofs its forwarded IP.
      await limit('account:'+b.role+':'+(b.role==='admin'?'admin':String(b.number).slice(0,100)));
      if(b.role==='student'&&(typeof b.number!=='string'||!b.number||b.number.length>100))fail(401,'生徒番号を確認してください');
      const c=await credential(b.role);
      if(b.role==='admin'&&!await matches(b.password,c))fail(401,'ログイン情報を確認してください');
      row=(await db('gg_state?id=eq.1'))[0];
      let session;
      if(b.role==='admin')session={role:'admin',student_id:null,credential_version:c.version};
      else {
        if(!row.data)fail(409,'先生がデータ共有を準備中です');
        const s=row.data.students.find(s=>s.number===b.number);
        if(!s)fail(401,'ログイン情報を確認してください');
        session={role:'student',student_id:s.id,credential_version:c.version};
      }
      const token=uid()+uid();
      row=await settleRewardShop(await settleCoinVisit(await settleRankMonths(row),session));
      await db('gg_sessions','POST',{...session,token_hash:await hash(token),expires_at:new Date(Date.now()+12*3600000).toISOString()});
      return Response.json({...(!b.sessionOnly?view(row,session):{}),token,role:session.role,studentId:session.student_id},{headers});
    }
    const token=(req.headers.get('authorization')||'').replace(/^Bearer /,'');
    if(!/^[0-9a-f-]{72}$/.test(token)) fail(401,'ログインしてください');
    const tokenHash=await hash(token);
    const session=(await db('gg_sessions?token_hash=eq.'+tokenHash+'&expires_at=gt.'+encodeURIComponent(new Date().toISOString())))[0];
    if(!session||!['admin','student'].includes(session.role)||session.credential_version!==(await credential(session.role)).version) fail(401,'ログインの有効期限が切れました。ログインし直してください。');
    if(b.action==='logout'){await db('gg_sessions?token_hash=eq.'+tokenHash,'DELETE');return Response.json({ok:true},{headers});}
    if(b.action==='change_password') {
      if(session.role!=='admin')fail(403,'管理者のみ操作できます');
      await limit('password-change:admin');
      const current=await credential('admin');
      if(!await matches(b.currentPassword,current))fail(401,'現在の管理者パスワードを確認してください');
      if(b.targetRole!=='admin'||typeof b.password!=='string'||b.password.length<16||b.password.length>128)fail(400,'新しいパスワードは16〜128文字で入力してください');
      const old=await credential(b.targetRole);
      const salt=Array.from(crypto.getRandomValues(new Uint8Array(16)));
      const changed=await db('gg_credentials?role=eq.'+b.targetRole+'&version=eq.'+old.version,'PATCH',{salt,password_hash:await deriveAdminPassword(b.password,salt),version:uid()});
      if(!changed.length)fail(409,'別の管理者が更新しました。もう一度ログインしてください');
      return Response.json({ok:true},{headers});
    }
    row=await settleRewardShop(await settleCoinVisit(await settleRankMonths((await db('gg_state?id=eq.1'))[0]),session));
    if(typeof b.action==='string'&&b.action.startsWith('photo_'))return Response.json(await photoAction(b,session,row,{db,limit,todayStr}),{headers});
    if(b.action==='get') return Response.json(session.role==='admin'&&b.version===row.version?{version:row.version,unchanged:true}:view(row,session),{headers});
    if(typeof b.requestId!=='string'||b.requestId.length>100) fail(400,'requestId required');
    const requestOwner=session.role+':'+(session.student_id||'admin');
    if(session.role==='student')await limit('mutation:'+session.student_id);
    const coinRoll=crypto.getRandomValues(new Uint32Array(1))[0]/4294967296;
    const missionRoll = b.action === 'draw' ? Math.random() : 0;
    for(let attempt=0;attempt<5;attempt++) {
      const previous=row.requests.find(x=>x.id===b.requestId&&x.owner===requestOwner&&x.action===b.action);
      if(previous)return Response.json({...view(row,session),result:previous.result},{headers});
      let data=structuredClone(row.data),result=null;
      if(b.action==='save'||b.action==='initialize') {
        if(session.role!=='admin') fail(403,'管理者のみ操作できます');
        if(b.action==='initialize'&&data) fail(409,'共有データはすでに作成されています');
        if(b.action==='save'&&(!data||b.version!==row.version)) fail(409,'別の端末で更新されました。最新情報を確認してもう一度操作してください。');
        validate(b.data);
        // This collection is managed by explicit actions; older clients must not erase it.
        data=derived({...b.data,rewardShop:data?.rewardShop,halloweenCoins:data?.halloweenCoins||{stampCost:null,entries:[],loginDays:{}},draws:drawsAfterAdminSave(b.data.draws,data?.draws),missionSuggestions:data?.missionSuggestions||[],prizeClaims:data?.prizeClaims||{},rankPrizeMonth:data?.rankPrizeMonth||rewardMonth(),rankPrizeHistory:data?.rankPrizeHistory||{},rankRules:data?.rankRules||null,rankMonth:data?.rankMonth||null,studentRanks:data?.studentRanks||{},rankHistory:data?.rankHistory||{}});
        migrateRewardShop(data);
      } else if (b.action === 'create_prize' || b.action === 'edit_prize') {
        if (session.role !== 'admin' || !data) fail(403, '管理者のみ操作できます');
        const priorPrize = b.action === 'create_prize' && data.rewardShop.prizes.find(prize => prize.createdRequestId === b.requestId);
        if (priorPrize) return Response.json({...view(row,session), result:{id:priorPrize.id, revision:priorPrize.revision}}, {headers});
        const fields = validatePrize(b.name, b.image, b.stampCost);
        const shop = data.rewardShop;
        if (b.action === 'create_prize') {
          if (shop.prizes.length >= 1000) fail(400, '景品の登録上限に達しています');
          const prize = {id: uid(), ...fields, active: true, revision: 1, createdRequestId:b.requestId};
          shop.prizes.push(prize);
          result = {id:prize.id, revision:prize.revision};
        } else {
          const prize = shop.prizes.find(prize => prize.id === b.id);
          if (!prize) fail(404, '景品が見つかりません。一覧を確認してください');
          if (b.expectedRevision !== prize.revision) fail(409, '景品が別の端末で変更されました。最新の内容で開き直してください');
          if (typeof b.active !== 'boolean') fail(400, '景品の表示設定を確認してください');
          Object.assign(prize, fields, {active: b.active, revision: prize.revision + 1});
          result = {id:prize.id, revision:prize.revision};
        }
      } else if (b.action === 'deliver_prize_exchange') {
        if (session.role !== 'admin' || !data) fail(403, '管理者のみ操作できます');
        const exchange = data.rewardShop.exchanges.find(exchange => exchange.id === b.id);
        if (!exchange) fail(404, '景品の交換記録が見つかりません');
        if (!exchange.deliveredAt) exchange.deliveredAt = new Date().toISOString();
        result = exchange;
      } else if(b.action==='create_gacha_mission') {
        if(session.role!=='admin'||!data)fail(403,'管理者のみ操作できます');
        const text=typeof b.text==='string'?b.text.trim():'';
        if(!text||text.length>2000)fail(400,'ミッションの内容を1〜2000文字で入力してください');
        validateMissionDays(b.deadlineDays);
        const stampReward=b.stampReward===undefined ? 1 : b.stampReward;
        validateMissionReward(stampReward);
        if(data.missions.length>=50000)fail(400,'ミッションの登録上限に達しています');
        const audience=validateMissionAudience(b.audience,data.students);
        const mission={id:uid(),text,deadlineDays:b.deadlineDays,stampReward,...audience};
        data.missions.push(mission);
        result={id:mission.id};
      } else if(b.action==='edit_mission') {
        if(session.role!=='admin'||!data)fail(403,'管理者のみ操作できます');
        if(!['normal','special','hidden'].includes(b.kind)||typeof b.id!=='string')fail(400,'ミッションの種類を確認してください');
        const collection={normal:'missions',special:'testMissions',hidden:'hiddenMissions'}[b.kind];
        const mission=data[collection].find(m=>m.id===b.id);
        if(!mission)fail(404,'このミッションは削除されています。一覧を確認してください');
        const field=b.kind==='hidden'?'name':'text';
        if(!b.expected||b.expected.text!==mission[field]||b.expected.stampReward!==(mission.stampReward||1))fail(409,'このミッションは別の端末で変更されました。編集をキャンセルし、最新の内容で開き直してください');
        const text=typeof b.text==='string'?b.text.trim():'';
        if(!text||text.length>2000)fail(400,'ミッションの内容を1〜2000文字で入力してください');
        validateMissionReward(b.stampReward);
        if(Object.hasOwn(b,'deadlineDays') || Object.hasOwn(b,'deadline')) {
          const dateField=b.kind==='normal'?'deadlineDays':'deadline';
          if(b.kind==='hidden' || !Object.hasOwn(b,dateField) || (Object.hasOwn(b,'deadlineDays') && Object.hasOwn(b,'deadline')))fail(400,'ミッションの期限設定を確認してください');
          if(b.expected.deadline!==(mission[dateField]||null))fail(409,'期限が別の端末で変更されました。最新の内容で開き直してください');
          if(b.kind==='normal')validateMissionDays(b.deadlineDays);
          else validateMissionDate(b.deadline);
          mission[dateField]=b[dateField];
        }
        if(Object.hasOwn(b,'audience')) {
          if(b.kind!=='normal')fail(400,'対象生徒は通常ミッションで指定してください');
          const previous=b.expected.audience;
          if(!previous||previous.targetGroup!==(mission.targetGroup||null)||JSON.stringify(previous.targetStudentIds)!==JSON.stringify(mission.targetStudentIds??null))fail(409,'対象の生徒が変更されました。最新の内容で開き直してください');
          Object.assign(mission,validateMissionAudience(b.audience,data.students));
        }
        // Update the template only. Draws and earned achievements retain their original rewards.
        mission[field]=text;mission.stampReward=b.stampReward;
        result={id:mission.id,kind:b.kind};
      } else if(b.action==='set_coin_cost') {
        if(session.role!=='admin'||!data)fail(403,'管理者のみ操作できます');
        if(!coinSeason())fail(403,'コイン制度の実施期間中のみ設定できます（11月25日まで）');
        const c=coinState(data);
        if(b.expectedCost!==c.stampCost)fail(409,'交換条件が変更されました。更新してやり直してください');
        if(!Number.isSafeInteger(b.stampCost)||b.stampCost<1||b.stampCost>10000)fail(400,'スタンプ数は1〜10000個の整数にしてください');
        data.halloweenCoins={...c,stampCost:b.stampCost};
      } else if(b.action==='deliver_coin') {
        if(session.role!=='admin'||!data)fail(403,'管理者のみ操作できます');
        const e=coinState(data).entries.find(e=>e.id===b.id);
        if(!e)fail(404,'コインの記録がありません');
        if(e.replacedByTicketId)fail(409,'景品交換チケットに引き継がれています。景品の交換履歴を確認してください');
        if(!e.deliveredAt)e.deliveredAt=new Date().toISOString();
      } else if(b.action==='import_students') {
        if(session.role!=='admin'||!data)fail(403,'管理者のみ操作できます');
        if(!Array.isArray(b.students)||!b.students.length||b.students.length>1000||data.students.length+b.students.length>50000)fail(400,'一度に登録できるのは1〜1000人までです');
        const seen=new Set(data.students.map(s=>s.number));
        const added=[];
        for(const [i,s] of b.students.entries()) {
          if(!s||['number','name','school','grade'].some(k=>typeof s[k]!=='string'))fail(400,'CSVの項目を確認してください');
          const {number,name,school,grade}=Object.fromEntries(['number','name','school','grade'].map(k=>[k,s[k].trim()]));
          if(!number||!name||number.length>100||name.length>100||school.length>200||!["小1","小2","小3","小4","小5","小6","中1","中2","中3","高1","高2","高3"].includes(grade)||[number,name,school,grade].some(x=>/[\x00-\x1f\x7f]/.test(x)))fail(400,(i+1)+'人目の入力を確認してください');
          if(seen.has(number))fail(409,(i+1)+'人目の生徒番号が登録済み、またはCSV内で重複しています');
          seen.add(number);added.push({id:uid(),number,name,school,grade});
        }
        data.students.push(...added);result={imported:added.length};
      } else if(b.action==='set_rank_rules') {
        if(session.role!=='admin'||!data)fail(403,'管理者のみ操作できます');
        if(b.month!==rewardMonth()||JSON.stringify(b.expectedRules)!==JSON.stringify(data.rankRules||null))fail(409,'基準が更新されました。最新の画面で設定し直してください');
        if(!Array.isArray(b.thresholds)||b.thresholds.length!==5||b.thresholds[0]!==0||b.thresholds.some((n,i)=>!Number.isSafeInteger(n)||n<0||n>100000||(i>0&&n<=b.thresholds[i-1])))fail(400,'基準はノーマル0個、以降は前のランクより大きい整数（10万個以下）にしてください');
        data.rankRules=[...b.thresholds];
        data.rankMonth=data.rankMonth||rewardMonth();
        data.studentRanks=data.studentRanks||{};data.rankHistory=data.rankHistory||{};
      } else if(b.action==='review_mission') {
        if(session.role!=='admin') fail(403,'管理者のみ操作できます');
        const proposal=data?.missionSuggestions?.find(x=>x.id===b.id);
        if(!proposal||proposal.status!=='検討中') fail(409,'この案はすでに処理済みか、見つかりません');
        if(!['accept','reject'].includes(b.decision)) fail(400,'採用または見送りを選んでください');
        if(b.decision==='accept') {
          if(typeof b.text!=='string'||!b.text.trim()||b.text.length>500) fail(400,'ミッションは1〜500文字で入力してください');
          validateMissionDays(b.deadlineDays);
          if(b.deadlineDays>365) fail(400,'期限は空欄または1〜365日で指定してください');
          if(![null,'elementary','juniorHigh','highSchool'].includes(b.targetGroup)) fail(400,'対象学年を選んでください');
          const mission={id:uid(),text:b.text.trim(),deadlineDays:b.deadlineDays,targetGroup:b.targetGroup,proposalId:proposal.id};
          data.missions.push(mission);proposal.missionId=mission.id;proposal.adoptedText=mission.text;
          const rewardId=uid(),date=todayStr();
          data.draws.push({id:rewardId,studentId:proposal.studentId,missionId:mission.id,
            missionText:'[ミッション案採用] '+proposal.text,status:'承認済み',
            color:'#E8A93B',drawnAt:date,approvedAt:date,value:1,hidden:true,
            proposalReward:true,proposalId:proposal.id});
          proposal.rewardDrawId=rewardId;proposal.stampReward=1;
        }
        proposal.status=b.decision==='accept'?'採用':'見送り';proposal.resolvedAt=todayStr();
      } else {
        if(!data || session.role!=='student') fail(403,'生徒としてログインしてください');
        const id=session.student_id,student=data.students.find(s=>s.id===id);
        if(!student) fail(401,'生徒の登録が変更されました');
        if(b.action==='draw') {
          const priorDraw=data.draws.find(d=>d.studentId===id&&d.drawRequestId===b.requestId);
          if(priorDraw)return Response.json({...view(row,session),result:priorDraw},{headers});
          if (data.draws.some(d => d.studentId === id && d.decemberOutcome === 'satan' && d.status !== '承認済み')) {
            fail(409, 'サタンミッションを達成して先生が承認すると、ガチャを回せます。');
          }
          const date=todayStr(), outcome=decemberOutcome(date,coinRoll);
          const missions=data.missions.filter(m=>isMissionEligible(m,student.grade,id));
          if(!missions.length) fail(400,'対象のミッションがありません');
          if(data.dailyPullLimit>0&&data.draws.filter(d=>d.studentId===id&&d.drawnAt===date&&!d.issuedByAdmin&&!d.hidden).length>=data.dailyPullLimit) fail(400,'今日のガチャ回数の上限です');
          if (outcome === 'santa') {
            result = {id:uid(), studentId:id, missionId:'december-santa', missionText:'景品交換チケット1枚プレゼント！', status:'チケット当選', ticketReward:true, color:'#e9aa21', drawnAt:date, approvedAt:null, deadline:null};
            data.rewardShop.tickets.push({id:uid(), studentId:id, source:'santa', drawId:result.id, createdAt:new Date().toISOString(), usedAt:null, exchangeId:null});
          } else if (!outcome && coinRoll < coinChance(data,id,date)) {
            result={id:uid(),studentId:id,missionId:'halloween-coin',missionText:'お菓子ガチャコイン1枚プレゼント！',status:'コイン当選',coinReward:true,color:'#e9aa21',drawnAt:date,approvedAt:null,deadline:null};
            const c=data.halloweenCoins ||= {stampCost:null,entries:[],loginDays:{}};
            c.entries.push({id:uid(),studentId:id,source:'gacha',stampCost:0,drawId:result.id,createdAt:new Date().toISOString(),deliveredAt:null});
          } else {
            const m=missions[Math.floor(missionRoll*missions.length)], satan=outcome==='satan';
            result={id:uid(),studentId:id,missionId:m.id,missionText:satan?doubleMissionWork(m.text):m.text,status:'進行中',color:satan?'#783f99':randomCapsuleColor(),drawnAt:date,deadline:!satan&&m.deadlineDays?addDays(date,m.deadlineDays):null,value:m.stampReward||1,approvedAt:null};
          }
          if(outcome)result.decemberOutcome=outcome;
          result.drawRequestId=b.requestId;
          data.draws.push(result);
        } else if (b.action === 'exchange_prize') {
          const shop = data.rewardShop;
          const previous = shop.exchanges.find(exchange => exchange.studentId === id && exchange.requestId === b.requestId);
          if (previous) return Response.json({...view(row,session), result:previous}, {headers});
          const prize = shop.prizes.find(prize => prize.id === b.prizeId && prize.active);
          if (!prize) fail(404, 'この景品は現在交換できません。一覧を確認してください');
          if (b.expectedRevision !== prize.revision) fail(409, '景品の内容が変更されました。最新の内容を確認してください');
          if (!['stamps','mixed','ticket'].includes(b.payment)) fail(400, '交換方法を選んでください');
          // Replay completed requests above before applying the new ticket value.
          // An older confirmation must never silently start charging stamps.
          if (b.payment === 'ticket' && b.ticketIds === undefined) fail(409, 'チケットは1枚でスタンプ5個分になりました。画面を再読み込みして、交換内容を確認してください');
          const ticketIds = b.ticketIds === undefined && b.payment === 'stamps' ? [] : b.ticketIds;
          if (!Array.isArray(ticketIds) || ticketIds.some(ticketId => typeof ticketId !== 'string' || !ticketId) || new Set(ticketIds).size !== ticketIds.length) fail(400, '使うチケットを重複なく選んでください');
          if (ticketIds.length > Math.ceil(prize.stampCost / REWARD_TICKET_STAMP_VALUE)) fail(400, 'この景品の交換に必要な枚数までチケットを選んでください');
          const stampCost = Math.max(0, prize.stampCost - REWARD_TICKET_STAMP_VALUE * ticketIds.length);
          const payment = ticketIds.length ? (stampCost ? 'mixed' : 'ticket') : 'stamps';
          if (b.payment !== payment) fail(400, 'チケットとスタンプの交換内容を確認してください');
          if (!Number.isSafeInteger(b.expectedAvailableStamps) || b.expectedAvailableStamps < 0) fail(400, '交換前のスタンプ数を確認できません。画面を再読み込みしてください');
          const balance = rewardBalance(data, id);
          if (b.expectedAvailableStamps !== balance.availableStamps) fail(409, 'スタンプ数が変わりました。最新の残数を確認してください');
          const selectedTicketIds = new Set(ticketIds);
          const tickets = shop.tickets.filter(ticket => ticket.studentId === id && selectedTicketIds.has(ticket.id) && !ticket.usedAt && !ticket.exchangeId);
          if (tickets.length !== ticketIds.length) fail(409, '選んだ景品交換チケットは使えません。最新の残数を確認してください');
          if (balance.availableStamps < stampCost) fail(403, '交換に使えるスタンプが足りません');
          const createdAt = new Date().toISOString();
          const exchange = {
            id:uid(), studentId:id, prizeId:prize.id, prizeName:prize.name,
            payment, stampCost, prizeStampCost:prize.stampCost,
            ticketIds:[...ticketIds], ticketCount:ticketIds.length, ticketStampValue:REWARD_TICKET_STAMP_VALUE,
            createdAt, deliveredAt:null, requestId:b.requestId
          };
          for (const ticket of tickets) Object.assign(ticket, {usedAt:createdAt, exchangeId:exchange.id});
          shop.exchanges.push(exchange);
          result = exchange;
        } else if(b.action==='exchange_coin') {
          if(!coinSeason())fail(403,'コインへの交換は11月25日までです');
          const c=coinState(data),summary=coinSummary(data,id);
          if(!Number.isSafeInteger(c.stampCost)||c.stampCost<1)fail(400,'先生が交換条件を準備中です');
          if(b.expectedCost!==c.stampCost||b.expectedSpent!==summary.spent)fail(409,'交換状況が変わりました。最新の画面を確認してください');
          if(summary.available<c.stampCost)fail(403,'交換に使えるスタンプが足りません');
          const entry={id:uid(),studentId:id,source:'exchange',stampCost:c.stampCost,createdAt:new Date().toISOString(),deliveredAt:null};
          c.entries.push(entry);data.halloweenCoins=c;result=entry;
        } else if(b.action==='report') {
          const d=data.draws.find(d=>d.id===b.id&&d.studentId===id);
          if(!d||d.status!=='進行中'||(d.deadline&&d.deadline<todayStr())) fail(409,'ミッションの状態が変わりました');
          d.status='承認待ち';
        } else if(b.action==='claim_prize') {
          if(typeof b.month!=='string'||!/^\d{4}-(0[1-9]|1[0-2])$/.test(b.month)||b.month>rewardMonth()) fail(400,'対象月を確認してください');
          if(!['rank','milestone'].includes(b.type)||typeof b.ref!=='string') fail(400,'景品を選んでください');
          if(b.type==='rank'&&b.month>=rewardMonth())fail(403,'ランキング景品は順位が確定した翌月から申請できます');
          const key=deliveryKey(id,b.month,b.type,b.ref);
          data.prizeClaims=data.prizeClaims||{};
          if(data.deliveries[key]) fail(409,'この景品は受け取り済みです');
          if(!data.prizeClaims[key]) {
            if(b.type==='milestone'&&b.month>='2026-12')fail(403,'景品ページでスタンプを使って交換してください');
            if(b.type==='milestone'&&coinMilestonesPaused(b.month))fail(403,'対象期間のスタンプ景品はお菓子ガチャコインに変更されています');
            if(b.type==='milestone'&&!milestoneClaimOpen(b.month))fail(403,'スタンプ景品の申請期限は翌月10日までです');
            const choices=b.type==='rank'?(data.rankPrizeHistory?.[b.month]?.earned||[]):computeEarnedPrizes(data.draws,data.students,{},data.milestonePrizes,b.month);
            const earned=choices.find(e=>e.studentId===id&&e.type===b.type&&e.ref===b.ref);
            if(!earned) fail(403,'まだこの景品の条件を達成していません');
            data.prizeClaims[key]={...earned,month:b.month,requestedAt:new Date().toISOString()};
          }
        } else if(b.action==='suggest_mission') {
          if(typeof b.text!=='string'||!b.text.trim()||b.text.length>500) fail(400,'ミッション案は1〜500文字で入力してください');
          data.missionSuggestions=data.missionSuggestions||[];
          data.missionSuggestions.push({id:uid(),studentId:id,studentName:student.name,text:b.text.trim(),status:'検討中',createdAt:todayStr(),createdAtMs:Date.now(),resolvedAt:null});
        } else if(b.action==='suggest') {
          if(typeof b.text!=='string'||!b.text.trim()||b.text.length>500) fail(400,'景品名は1〜500文字で入力してください');
          data.prizeSuggestions.push({id:uid(),studentId:id,text:b.text.trim(),status:'検討中',createdAt:todayStr(),createdAtMs:Date.now(),resolvedAt:null});
        } else if(b.action==='seen') {
          const a=data.achievements.find(a=>a.id===b.id&&a.studentId===id);if(a)a.seen=true;
        } else fail(400,'操作が不明です');
        derived(data);
      }
      if(data.rankPrizeMonth!==rewardMonth()) {row=await settleRankMonths((await db('gg_state?id=eq.1'))[0]);continue;}
      const saved=await db('gg_state?id=eq.1&version=eq.'+row.version,'PATCH',{version:row.version+1,data,requests:[...row.requests,{id:b.requestId,owner:requestOwner,action:b.action,result}].slice(-1000)});
      if(saved.length) return Response.json({...view(saved[0],session),result},{headers});
      row=await settleRankMonths((await db('gg_state?id=eq.1'))[0]);
    }
    fail(409,'他の端末が更新中です。もう一度操作してください。');
  } catch(e) {return Response.json({error:e.status?e.message:'処理できませんでした。再試行してください。'},{status:e.status||500,headers});}
}
Deno.serve(handler);

