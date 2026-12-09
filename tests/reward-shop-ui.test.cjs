const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict'),path=require('node:path');
const root=path.resolve(__dirname,'..');
const nodes=n=>Array.isArray(n)?n.flatMap(nodes):n&&typeof n==='object'?[n,...nodes(n.children)]:[];
const text=n=>Array.isArray(n)?n.map(text).join(''):n&&typeof n==='object'?text(n.children):n==null?'':String(n);
const button=(tree,label)=>nodes(tree).find(n=>n.tag==='button'&&text(n)===label);
const submit=tree=>nodes(tree).find(n=>n.tag==='form').props.onSubmit({preventDefault(){}});
function harness(source,extra={}) {
  const hooks=[],portalTargets=[],documentBody={};let cursor=0,id=0,effects=[];
  const ctx=vm.createContext({Date,crypto:{randomUUID:()=> 'request-'+(++id)},
    React:{createElement:(tag,props,...children)=>({tag,props:props||{},children}),useId:()=> 'field'},
    ReactDOM:{createPortal:(tree,target)=>{portalTargets.push(target);return tree;}},document:{body:documentBody},
    useState:initial=>{const index=cursor++;if(!(index in hooks))hooks[index]=typeof initial==='function'?initial():initial;return [hooks[index],next=>hooks[index]=typeof next==='function'?next(hooks[index]):next];},
    useRef:initial=>{const index=cursor++;return hooks[index]||(hooks[index]={current:initial});},
    useEffect:effect=>effects.push(effect),LegacyPrizeView:()=>null,...extra});
  vm.runInContext(source.slice(source.indexOf('function rewardPhotoSource('),source.indexOf('function LegacyPrizeView(')),ctx);
  return {ctx,portalTargets,documentBody,render:(name,props)=>{cursor=0;effects=[];return ctx[name](props);},effects:()=>effects.forEach(effect=>effect())};
}
(async()=>{
for(const file of ['index.html','admin/index.html']) {
  const source=fs.readFileSync(path.join(root,file),'utf8');
  assert.doesNotMatch(source.match(/const snapshot = \{[^\n]+/)[0],/rewardShop/,'unrelated saves must not upload server-owned catalog images');
  const prize={id:'p1',name:'写真の景品',image:'data:image/jpeg;base64,/9j/AA==',stampCost:5,active:true,revision:7};
  const mixed={...prize,id:'p2',name:'12スタンプの景品',stampCost:12};
  const expensive={...prize,id:'p3',name:'高額な景品',stampCost:9000};
  const shop={ticketStampValue:5,prizes:[prize,mixed,expensive,{...prize,id:'hidden',name:'非公開の景品',active:false}],
    balance:{totalStamps:10,spentStamps:2,availableStamps:8,availableTickets:3},
    tickets:[{id:'used',usedAt:'2026-12-08'},{id:'t1',usedAt:null},{id:'t2',usedAt:null},{id:'t3',usedAt:null}],exchanges:[]};
  const page=harness(source),props={rewardShop:shop,syncPending:false,onRewardAction:()=>{throw Error('must confirm first');},onRewardRetry:()=>{}};
  const wallet=page.render('RewardWallet',{shop});
  assert.match(text(wallet),/1枚＝5スタンプ分/);assert.match(text(wallet),/合計 23 スタンプ分/);
  let tree=page.render('StudentPrizeView',props);
  assert.equal(nodes(tree).filter(n=>n.props.className==='gg-reward-card').length,3);
  assert.ok(!text(tree).includes('非公開の景品'));
  assert.equal(button(tree,'あと8977スタンプ').props.disabled,true,'tickets count as five stamps rather than unlimited value');
  button(tree,'交換する').props.onClick();tree=page.render('StudentPrizeView',props);
  const confirmation=nodes(tree).find(n=>n.tag===page.ctx.RewardExchangeDialog).props;
  assert.equal(confirmation.selection.ticketCount,0,'an owned ticket must never be spent automatically for an affordable prize');
  assert.equal(shop.balance.availableStamps,8,'selection alone cannot change the wallet');
  let release,calls=[],success=[];
  const dialog=harness(source),dialogProps={...confirmation,onAction:async(action,body)=>{calls.push({action,...body});return await new Promise(resolve=>release=resolve);},onSuccess:name=>success.push(name)};
  let dialogTree=dialog.render('RewardExchangeDialog',dialogProps);
  assert.equal(dialog.portalTargets[0],dialog.documentBody,'the modal must escape disabled ancestor fieldsets');
  assert.match(text(dialogTree),/スタンプ　8 → 3 スタンプ/);assert.match(text(dialogTree),/チケット　3 → 3 枚/);
  const first=submit(dialogTree);await submit(dialogTree);
  assert.equal(calls.length,1,'same-frame double click must submit only once');
  assert.equal(calls[0].action,'exchange_prize');assert.equal(calls[0].payment,'stamps');
  assert.equal(calls[0].expectedRevision,7);assert.equal(calls[0].expectedAvailableStamps,8);
  assert.equal(calls[0].ticketIds.length,0);assert.equal(calls[0].ticketId,undefined);assert.equal(calls[0].requestId,confirmation.selection.requestId);
  release({result:{id:'exchange'}});await first;assert.deepEqual(success,[prize.name]);
  button(tree,'チケットを使って交換').props.onClick();tree=page.render('StudentPrizeView',props);
  const ticketSelection=nodes(tree).find(n=>n.tag===page.ctx.RewardExchangeDialog).props.selection;
  assert.equal(ticketSelection.ticketCount,1,'when stamps are insufficient, default to only the minimum tickets needed');
  const ticketDialog=harness(source);calls=[];
  const ticketProps={selection:ticketSelection,shop,onClose(){},onSuccess(){},onAction:async(action,body)=>{calls.push({action,...body});return {};}};
  const renderTicket=()=>ticketDialog.render('RewardExchangeDialog',ticketProps);
  dialogTree=renderTicket();const ticketInput=()=>nodes(dialogTree).find(n=>n.tag==='input'&&n.props.type==='number');
  assert.equal(ticketInput().props.max,3);assert.equal(ticketInput().props.value,'1');
  assert.match(text(dialogTree),/チケット1枚 ＋ 7スタンプ/);
  ticketInput().props.onChange({target:{value:'2'}});dialogTree=renderTicket();
  assert.match(text(dialogTree),/チケット2枚 ＋ 2スタンプ/);assert.match(text(dialogTree),/スタンプ　8 → 6 スタンプ/);assert.match(text(dialogTree),/チケット　3 → 1 枚/);
  assert.doesNotMatch(text(dialogTree),/おつりは出ません/);
  await submit(dialogTree);assert.equal(calls[0].payment,'mixed');assert.deepEqual(Array.from(calls[0].ticketIds),['t1','t2']);assert.equal(calls[0].expectedAvailableStamps,8);
  const noChange=harness(source);calls=[];
  const noChangeProps={...ticketProps,selection:{...ticketSelection,ticketCount:3},onAction:async(action,body)=>{calls.push({action,...body});return {};}};
  dialogTree=noChange.render('RewardExchangeDialog',noChangeProps);
  assert.match(text(dialogTree),/チケット3枚 ＋ 0スタンプ/);assert.match(text(dialogTree),/差額3スタンプ分のおつりは出ません/);
  assert.match(text(dialogTree),/スタンプ　8 → 8 スタンプ/);assert.match(text(dialogTree),/チケット　3 → 0 枚/);
  await submit(dialogTree);assert.equal(calls[0].payment,'ticket');assert.deepEqual(Array.from(calls[0].ticketIds),['t1','t2','t3']);assert.equal(calls[0].expectedAvailableStamps,8);
  for(const count of [-1,1.5,4,NaN]) {
    const plan=page.ctx.rewardPaymentPlan(mixed,shop,count);assert.equal(plan.validTicketCount,false);assert.equal(plan.canConfirm,false);
  }
  assert.equal(page.ctx.rewardPaymentPlan(prize,shop,2).validTicketCount,false,'cannot use more tickets than the rounded-up price');
  const ticketsOnly={...shop,balance:{...shop.balance,availableStamps:0}};
  assert.equal(page.ctx.rewardPaymentPlan(mixed,ticketsOnly,2).canConfirm,false);
  assert.equal(page.ctx.rewardPaymentPlan(mixed,ticketsOnly,3).canConfirm,true);
  assert.equal(page.ctx.rewardPaymentPlan(mixed,ticketsOnly).minimumTickets,3);
  const stale=harness(source);calls=[];
  dialogTree=stale.render('RewardExchangeDialog',{...dialogProps,shop:{...shop,prizes:[{...prize,revision:8}]},onAction:()=>calls.push(1)});
  assert.match(text(dialogTree),/一覧から選び直してください/);assert.equal(button(dialogTree,'交換を確定する').props.disabled,true);
  await submit(dialogTree);assert.equal(calls.length,0);
  const spent=harness(source);
  dialogTree=spent.render('RewardExchangeDialog',{...noChangeProps,shop:{...shop,tickets:[],balance:{...shop.balance,availableTickets:0}}});
  assert.equal(button(dialogTree,'交換を確定する').props.disabled,true);assert.match(text(dialogTree),/0〜0枚/);
  const poor=harness(source);
  tree=poor.render('StudentPrizeView',{rewardShop:{...shop,tickets:[],balance:{...shop.balance,availableTickets:0,availableStamps:2}}});
  assert.equal(button(tree,'あと3スタンプ').props.disabled,true);assert.equal(button(tree,'あと10スタンプ').props.disabled,true);
  // Lost response: hold the exact ticket selection, and retry inside the modal.
  const retry=harness(source);let closedDialog=0,retryCalls=0,finishRetry;calls=[];
  const retryProps={...ticketProps,selection:{...ticketSelection,ticketCount:2},syncPending:false,syncBusy:false,onClose:()=>closedDialog++,
    onAction:async(action,body)=>{calls.push({action,...body});return null;},onRetry:async()=>{retryCalls++;return await new Promise(resolve=>finishRetry=resolve);}};
  const renderRetry=()=>retry.render('RewardExchangeDialog',retryProps);
  dialogTree=renderRetry();await submit(dialogTree);assert.equal(calls.length,1);
  retryProps.syncPending=true;dialogTree=renderRetry();
  const lockedInput=nodes(dialogTree).find(n=>n.tag==='input');assert.equal(lockedInput.props.disabled,true);
  lockedInput.props.onChange({target:{value:'3'}});
  nodes(dialogTree).find(n=>n.props['aria-label']==='使うチケットを1枚増やす').props.onClick();
  button(dialogTree,'戻る').props.onClick();dialogTree.props.onCancel({preventDefault(){}});
  await submit(dialogTree);assert.equal(calls.length,1);assert.equal(closedDialog,0);
  dialogTree=renderRetry();assert.equal(nodes(dialogTree).find(n=>n.tag==='input').props.value,'2');
  assert.equal(button(dialogTree,'交換結果を再確認').props.disabled,false,'retry stays usable despite the unresolved operation');
  const pendingRetry=button(dialogTree,'交換結果を再確認').props.onClick();await button(dialogTree,'交換結果を再確認').props.onClick();assert.equal(retryCalls,1);
  retryProps.syncBusy=true;dialogTree=renderRetry();assert.equal(button(dialogTree,'確認中…').props.disabled,true);
  finishRetry();await pendingRetry;
  assert.equal(calls[0].requestId,ticketSelection.requestId);assert.deepEqual(Array.from(calls[0].ticketIds),['t1','t2']);
  // A successful modal/global sync retry must reconcile the open confirmation.
  props.syncPending=true;tree=page.render('StudentPrizeView',props);
  assert.equal(nodes(tree).find(n=>n.tag===page.ctx.RewardExchangeDialog).props.syncPending,true);
  props.rewardShop={...shop,exchanges:[{id:'retry',requestId:ticketSelection.requestId}]};
  props.syncPending=false;
  page.render('StudentPrizeView',props);page.effects();tree=page.render('StudentPrizeView',props);
  assert.match(text(tree),/交換しました/);assert.equal(nodes(tree).filter(n=>n.tag===page.ctx.RewardExchangeDialog).length,0);
  assert.ok(nodes(tree).some(n=>n.tag===page.ctx.RewardHistory));
  const history=harness(source);
  const historyShop={...shop,exchanges:[{id:'a',prizeId:'p1',prizeName:'交換時の名前',payment:'stamps',stampCost:4,createdAt:'2026-12-08T00:00:00Z'},
    {id:'b',prizeId:'p2',prizeName:'併用景品',payment:'mixed',ticketIds:['t1','t2'],ticketCount:2,ticketStampValue:5,stampCost:2,prizeStampCost:12,createdAt:'2026-12-09T00:00:00Z',deliveredAt:'2026-12-09'},
    {id:'c',prizeId:'p2',prizeName:'チケット景品',payment:'ticket',ticketIds:['t1','t2','t3'],ticketCount:3,ticketStampValue:5,stampCost:0,prizeStampCost:12,createdAt:'2026-12-09T01:00:00Z',deliveredAt:'2026-12-09'},
    {id:'d',prizeId:'p3',prizeName:'以前の景品',payment:'ticket',ticketId:'old',stampCost:9000,createdAt:'2026-12-09T02:00:00Z',deliveredAt:'2026-12-09'}],tickets:[]};
  tree=history.render('RewardHistory',{shop:historyShop});
  assert.match(text(tree),/交換時の名前/);assert.match(text(tree),/4スタンプで交換/);
  assert.match(text(tree),/チケット2枚 ＋ 2スタンプで交換/);assert.match(text(tree),/チケット3枚で交換/);assert.match(text(tree),/チケット1枚で交換（旧制度）/);
  assert.doesNotMatch(text(tree),/9000スタンプで交換/,'historical universal-ticket redemptions must not gain retroactive stamp charges');
  assert.match(text(tree),/先生から受け取り待ち/);assert.match(text(tree),/受け取り済み/);
  assert.equal(nodes(tree).find(n=>n.tag===history.ctx.RewardPhoto&&n.props.name==='交換時の名前').props.image,prize.image);
  assert.equal(historyShop.exchanges[0].id,'a','history sorting cannot mutate persisted exchanges');
  const editor=harness(source);calls=[];let result=null,saved=[];
  const editorProps={prize:null,onClose(){},onSaved:message=>saved.push(message),onAction:async(action,body)=>{calls.push({action,...body});return result;}};
  const renderEditor=()=>editor.render('RewardPrizeEditor',editorProps);
  tree=renderEditor();const field=suffix=>nodes(tree).find(n=>n.tag==='input'&&n.props.id?.endsWith(suffix));
  field('-name').props.onChange({target:{value:'画像付き景品'}});field('-cost').props.onChange({target:{value:'0'}});
  tree=renderEditor();await submit(tree);assert.equal(calls.length,0);
  tree=renderEditor();field('-cost').props.onChange({target:{value:'1000000'}});
  tree=renderEditor();await submit(tree);assert.equal(calls.length,1);assert.equal(calls[0].stampCost,1000000);
  tree=renderEditor();assert.equal(field('-name').props.value,'画像付き景品','failed save must retain the draft');
  assert.equal(field('-name').props.maxLength,200);assert.equal(field('-cost').props.max,1000000);
  result={result:{id:'new'}};await submit(tree);
  assert.equal(calls[0].requestId,calls[1].requestId,'retrying a form must preserve its idempotency key');assert.equal(saved.length,1);
  saved=[];editorProps.shop={prizes:[{...prize,id:'new',createdRequestId:calls[0].requestId}]};
  renderEditor();editor.effects();assert.equal(saved.length,1,'a successful sync retry must also finish the open create form');
  const edit=harness(source);calls=[];
  tree=edit.render('RewardPrizeEditor',{...editorProps,prize,onAction:async(action,body)=>{calls.push({action,...body});return {};}});
  await submit(tree);assert.equal(calls[0].action,'edit_prize');assert.equal(calls[0].expectedRevision,7);assert.equal(calls[0].active,true);
  // A lost save response must freeze the original payload until the global
  // retry is resolved, including the photo picker and close action.
  const uncertain=harness(source);let closed=0,recovered=0;calls=[];
  const uncertainProps={prize,shop,syncPending:false,onClose:()=>closed++,onSaved:()=>recovered++,onAction:async(action,body)=>{calls.push({action,...body});return null;}};
  const renderUncertain=()=>uncertain.render('RewardPrizeEditor',uncertainProps);
  tree=renderUncertain();await submit(tree);assert.equal(calls.length,1);
  uncertainProps.syncPending=true;tree=renderUncertain();
  assert.equal(nodes(tree).find(n=>n.tag==='fieldset').props.disabled,true);
  assert.equal(nodes(tree).find(n=>n.props['aria-label']==='景品の編集を閉じる').props.disabled,true);
  nodes(tree).find(n=>n.props.id==='field-name').props.onChange({target:{value:'保存していない名前B'}});
  nodes(tree).find(n=>n.props.id==='field-cost').props.onChange({target:{value:'99'}});
  nodes(tree).find(n=>n.props.type==='checkbox').props.onChange({target:{checked:false}});
  await nodes(tree).find(n=>n.props.type==='file').props.onChange({target:{files:[{type:'image/jpeg',size:1}]}});
  nodes(tree).find(n=>n.props['aria-label']==='景品の編集を閉じる').props.onClick();
  await submit(tree);assert.equal(calls.length,1);assert.equal(closed,0);
  tree=renderUncertain();assert.equal(nodes(tree).find(n=>n.props.id==='field-name').props.value,prize.name);
  assert.equal(nodes(tree).find(n=>n.props.id==='field-cost').props.value,String(prize.stampCost));
  assert.equal(nodes(tree).find(n=>n.props.type==='checkbox').props.checked,true);
  assert.equal(nodes(tree).find(n=>n.tag===uncertain.ctx.RewardPhoto).props.image,prize.image);
  uncertainProps.syncPending=false;uncertainProps.shop={...shop,prizes:[{...prize,revision:8}]};
  renderUncertain();uncertain.effects();assert.equal(recovered,1,'the original saved payload completes after sync retry');
  assert.equal(editor.ctx.rewardPhotoSource('https://example.test/photo.jpg'),'');
  assert.equal(editor.ctx.rewardPhotoSource('data:image/svg+xml;base64,PHN2Zz4='),'');
  assert.equal(editor.ctx.rewardPhotoSource(prize.image),prize.image);
  await assert.rejects(()=>editor.ctx.readRewardPhoto({type:'image/svg+xml',size:10}),/JPEG・PNG・WebP/);
  await assert.rejects(()=>editor.ctx.readRewardPhoto({type:'image/jpeg',size:11*1024*1024}),/10MB以下/);
  let confirmDelivery=false;calls=[];
  const deliveries=harness(source,{window:{confirm:()=>confirmDelivery}}),deliveryProps={shop:historyShop,students:[{id:'s',name:'生徒'}],onAction:async(action,body)=>{calls.push({action,...body});return {};}};
  tree=deliveries.render('RewardDeliveries',deliveryProps);
  assert.equal(nodes(tree).filter(n=>n.tag==='article').length,1,'pending delivery list excludes already delivered rewards');
  nodes(tree).find(n=>n.props.type==='checkbox').props.onChange({target:{checked:true}});
  tree=deliveries.render('RewardDeliveries',deliveryProps);
  assert.match(text(tree),/チケット2枚 ＋ 2スタンプで交換/);assert.match(text(tree),/チケット3枚で交換/);assert.match(text(tree),/チケット1枚で交換（旧制度）/);
  await button(tree,'景品を渡した').props.onClick();assert.equal(calls.length,0);
  confirmDelivery=true;await button(tree,'景品を渡した').props.onClick();assert.equal(calls[0].action,'deliver_prize_exchange');assert.equal(calls[0].id,'a');
  // A definite rejection of the modal's pending retry must unlock the form;
  // a server/network uncertainty must keep the same request for another retry.
  const pendingRequest={action:'exchange_prize',requestId:'pending-request',ticketIds:['t1','t2']};
  let failureStatus=400;
  const sync=vm.createContext({cloud:{current:{pending:pendingRequest,token:'test-session',baseline:'{}',version:1,busy:false}},latest:{current:{}},
    isEditingInput:()=>false,setSyncBusy(){},setSyncMessage(){},setSaveError(){},applyCloud(){},
    api:async()=>{throw Object.assign(Error('request failed'),{status:failureStatus});},window:{alert(){}}});
  const saveStart=source.indexOf('  async function saveCloud()');
  vm.runInContext(source.slice(saveStart,source.indexOf('  useEffect(',saveStart)),sync);
  await sync.saveCloud();assert.equal(sync.cloud.current.pending,null,'terminal 400 retry must not leave the modal locked');
  sync.cloud.current.pending=pendingRequest;failureStatus=503;
  await sync.saveCloud();assert.equal(sync.cloud.current.pending,pendingRequest,'uncertain retries retain their original payload');assert.equal(sync.cloud.current.busy,false);
  console.log('PASS:',file,'five-stamp tickets, mixed payment, no-change totals, stale balances, portal retry recovery, historical payments, admin edit, images and delivery');
}
})().catch(error=>{console.error(error);process.exitCode=1;});
