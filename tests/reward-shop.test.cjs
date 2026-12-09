const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const test = require('node:test');
const {createHash, randomUUID, webcrypto} = require('node:crypto');

const root = path.resolve(__dirname, '..');
const helpers = fs.readFileSync(path.join(root, 'supabase/functions/gg-api/helpers.js'), 'utf8')
  .replace(/export \{[^}]+\};/, '')
  .replace(/function uid\(prefix\) \{[^}]+\}/, '');
const coins = fs.readFileSync(path.join(root, 'supabase/functions/gg-api/coins.js'), 'utf8')
  .replace(/^import[^\n]+\n/gm, '')
  .replace(/export \{[^}]+\};/, '');
const source = fs.readFileSync(path.join(root, 'supabase/functions/gg-api/index.js'), 'utf8')
  .replace(/^import[^\n]+\n/gm, '')
  .replace('export async function handler', 'async function handler')
  .replace('Deno.serve(handler);', '');
const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO/jMvsAAAAASUVORK5CYII=';

function initialData() {
  return {
    students: [
      {id: 's1', name: '生徒A', number: '001', grade: '中1'},
      {id: 's2', name: '生徒B', number: '002', grade: '中1'}
    ],
    missions: [{id: 'mission', text: '計算を10問解く', deadlineDays: 3, stampReward: 2}],
    draws: [
      {id: 'october-stamps', studentId: 's1', status: '承認済み', approvedAt: '2026-10-12', value: 12},
      {id: 'december-stamps', studentId: 's1', status: '承認済み', approvedAt: '2026-12-08', value: 18},
      {id: 'pending-stamps', studentId: 's1', status: '承認待ち', drawnAt: '2026-12-08', value: 100},
      {id: 'other-stamps', studentId: 's2', status: '承認済み', approvedAt: '2026-12-08', value: 100},
      {id: 'santa-open', studentId: 's1', status: 'コイン当選', drawnAt: '2026-12-02', decemberOutcome: 'santa', coinReward: true},
      {id: 'santa-delivered', studentId: 's1', status: 'コイン当選', drawnAt: '2026-12-03', decemberOutcome: 'santa', coinReward: true},
      {id: 'santa-other', studentId: 's2', status: 'コイン当選', drawnAt: '2026-12-04', decemberOutcome: 'santa', coinReward: true}
    ],
    milestonePrizes: [
      {id: 'old-prize', name: '消しゴム', threshold: 5},
      {id: 'zero-price', name: '無効な景品', threshold: 0},
      {id: 'negative-price', name: '無効な景品', threshold: -1},
      {id: 'blank-name', name: '   ', threshold: 10}
    ],
    halloweenCoins: {
      stampCost: 4,
      entries: [
        {id: 'old-exchange', studentId: 's1', source: 'exchange', stampCost: 4, createdAt: '2026-10-13T00:00:00Z', deliveredAt: '2026-10-13T01:00:00Z'},
        {id: 'old-gacha', studentId: 's1', source: 'gacha', stampCost: 0, createdAt: '2026-10-14T00:00:00Z', deliveredAt: null},
        {id: 'santa-open-entry', studentId: 's1', source: 'santa', stampCost: 0, drawId: 'santa-open', createdAt: '2026-12-02T00:00:00Z', deliveredAt: null},
        {id: 'santa-delivered-entry', studentId: 's1', source: 'santa', stampCost: 0, drawId: 'santa-delivered', createdAt: '2026-12-03T00:00:00Z', deliveredAt: '2026-12-03T01:00:00Z'},
        {id: 'santa-other-entry', studentId: 's2', source: 'santa', stampCost: 0, drawId: 'santa-other', createdAt: '2026-12-04T00:00:00Z', deliveredAt: null}
      ],
      loginDays: {}
    },
    hiddenMissions: [], testMissions: [], achievements: [], prizeSuggestions: [],
    rankPrizes: {}, rankPrizeMonth: '2026-12', rankPrizeHistory: {},
    deliveries: {'s1|2026-09|milestone|older': true},
    prizeClaims: {'s1|2026-09|milestone|older': {studentId: 's1', month: '2026-09', type: 'milestone', ref: 'older', label: '以前の景品'}},
    dailyPullLimit: 3, lastPromotionYear: 2026
  };
}

function createHarness(data = initialData()) {
  let row = {id: 1, version: 1, data: structuredClone(data), requests: []};
  let clock = Date.parse('2026-12-09T12:00:00+09:00');
  let roll = 0.1;
  let counter = 0;
  let collision = null;
  const tokens = {admin: 'a'.repeat(72), s1: 'b'.repeat(72), s2: 'c'.repeat(72)};
  const sessions = Object.entries(tokens).map(([id, token]) => ({
    token_hash: createHash('sha256').update(token).digest('hex'),
    role: id === 'admin' ? 'admin' : 'student',
    student_id: id === 'admin' ? null : id,
    credential_version: 'test-version',
    expires_at: '2028-01-01T00:00:00.000Z'
  }));
  const Clock = class extends Date {
    constructor(...args) { super(...(args.length ? args : [clock])); }
    static now() { return clock; }
  };
  async function dbFetch(url, options) {
    const parsed = new URL(url);
    const table = parsed.pathname.split('/').at(-1);
    const body = options.body ? JSON.parse(options.body) : null;
    let result;
    if (table === 'gg_credentials') {
      result = [{role: parsed.searchParams.get('role').slice(3), version: 'test-version'}];
    } else if (table === 'gg_login_attempt') {
      result = true;
    } else if (table === 'gg_sessions') {
      result = sessions.filter(session => session.token_hash === parsed.searchParams.get('token_hash').slice(3));
    } else if (table === 'gg_state') {
      if (options.method === 'PATCH') {
        if (collision) {
          const applyCollision = collision;
          collision = null;
          applyCollision(row);
          row.version++;
        }
        if (Number(parsed.searchParams.get('version').slice(3)) !== row.version) result = [];
        else {
          row = {...row, ...body};
          result = [row];
        }
      } else result = [row];
    } else throw new Error('Unexpected table ' + table);
    return Response.json(result);
  }
  const context = vm.createContext({
    crypto: {
      subtle: webcrypto.subtle,
      randomUUID,
      getRandomValues: values => values instanceof Uint32Array && values.length === 1
        ? values.fill(Math.floor(roll * 4294967296))
        : webcrypto.getRandomValues(values)
    },
    Uint32Array, TextEncoder, Response, Request, structuredClone, atob,
    fetch: dbFetch, Deno: {env: {get: () => 'https://example.test'}}, Date: Clock, console
  });
  vm.runInContext(helpers + '\n' + coins + '\n' + source + '\nglobalThis.handle = handler;', context);
  async function call(body, actor = 's1') {
    const request = {requestId: 'request-' + (++counter), ...body};
    const response = await context.handle(new Request('https://test/', {
      method: 'POST', headers: {Authorization: 'Bearer ' + tokens[actor]}, body: JSON.stringify(request)
    }));
    return {status: response.status, ...await response.json()};
  }
  return {
    call,
    state: () => row,
    setRoll: value => { roll = value; },
    setClock: value => { clock = Date.parse(value); },
    collide: apply => { collision = apply; }
  };
}

function assertOK(response) {
  assert.equal(response.status, 200, response.error);
  return response;
}

async function createPrize(app, overrides = {}) {
  const response = assertOK(await app.call({action: 'create_prize', name: 'シャープペン', image: png, stampCost: 10, ...overrides}, 'admin'));
  return response.data.rewardShop.prizes.find(prize => prize.name === (overrides.name || 'シャープペン'));
}

test('existing earned stamps and unreceived Santa rewards migrate once without duplicating fulfilled rewards', async () => {
  const app = createHarness();
  const first = assertOK(await app.call({action: 'get'}));
  const shop = first.data.rewardShop;
  assert.deepEqual(shop.balance, {totalStamps: 30, spentStamps: 4, availableStamps: 26, availableTickets: 1});
  assert.equal(shop.prizes.length, 1);
  assert.equal(shop.prizes[0].name, '消しゴム');
  assert.equal(shop.prizes[0].stampCost, 5);
  assert.equal(shop.prizes[0].revision, 1);
  assert.equal(shop.tickets.length, 1);
  assert.equal(shop.tickets[0].drawId, 'santa-open');
  assert.ok(!shop.tickets[0].usedAt);
  const repeated = assertOK(await app.call({action: 'get'}));
  assert.deepEqual(repeated.data.rewardShop, shop);
  const admin = assertOK(await app.call({action: 'get'}, 'admin'));
  assert.equal(admin.data.rewardShop.tickets.length, 2);
  assert.ok(!admin.data.rewardShop.tickets.some(ticket => ticket.drawId === 'santa-delivered'));
  assert.equal(admin.data.halloweenCoins.entries.find(entry => entry.id === 'old-exchange').stampCost, 4);
  assert.equal(admin.data.deliveries['s1|2026-09|milestone|older'], true);
  assert.equal(admin.data.prizeClaims['s1|2026-09|milestone|older'].label, '以前の景品');
  const legacyDelivery = await app.call({action: 'deliver_coin', id: 'santa-open-entry'}, 'admin');
  assert.equal(legacyDelivery.status, 409, 'a Santa reward converted to a ticket cannot also be delivered as a coin');
  assert.equal(app.state().data.halloweenCoins.entries.find(entry => entry.id === 'santa-open-entry').deliveredAt, null);

  const concurrentDelivery = createHarness();
  concurrentDelivery.collide(row => {
    row.data.halloweenCoins.entries.find(entry => entry.id === 'santa-open-entry').deliveredAt = '2026-12-09T03:00:00Z';
  });
  const settled = assertOK(await concurrentDelivery.call({action: 'get'}));
  assert.equal(settled.data.rewardShop.balance.availableTickets, 0, 'migration must recheck a concurrently fulfilled Santa reward');
});

test('only teachers create or edit prizes and image, cost, revision and publication inputs are validated', async () => {
  const app = createHarness();
  assert.equal((await app.call({action: 'create_prize', name: '不正登録', image: '', stampCost: 5})).status, 403);
  for (const stampCost of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, '2', null]) {
    assert.equal((await app.call({action: 'create_prize', name: '入力確認', image: '', stampCost}, 'admin')).status, 400);
  }
  for (const image of [
    'https://example.test/photo.png',
    'data:image/svg+xml;base64,PHN2Zy8+',
    'data:image/png;base64,abcd',
    png.replace('image/png', 'image/jpeg'),
    'data:image/png;base64,' + 'A'.repeat(180001)
  ]) {
    assert.equal((await app.call({action: 'create_prize', name: '画像確認', image, stampCost: 5}, 'admin')).status, 400);
  }
  assert.equal((await app.call({action: 'create_prize', name: '  ', image: '', stampCost: 5}, 'admin')).status, 400);
  const prize = await createPrize(app, {requestId: 'catalog-create'});
  assert.equal(prize.revision, 1);
  assert.equal(prize.image, png);
  app.state().requests = [];
  const retried = assertOK(await app.call({action: 'create_prize', requestId: 'catalog-create', name: 'シャープペン', image: png, stampCost: 10}, 'admin'));
  assert.equal(retried.result.id, prize.id);
  assert.equal(retried.result.image, undefined);
  assert.equal(retried.data.rewardShop.prizes.filter(item => item.id === prize.id).length, 1);
  const studentPrize = assertOK(await app.call({action: 'get'})).data.rewardShop.prizes.find(item => item.id === prize.id);
  assert.equal(studentPrize.createdRequestId, undefined);
  const edit = {action: 'edit_prize', id: prize.id, name: '新しいシャープペン', image: '', stampCost: 12, active: true, expectedRevision: prize.revision};
  assert.equal((await app.call(edit)).status, 403);
  assert.equal((await app.call({...edit, active: 'yes'}, 'admin')).status, 400);
  const edited = assertOK(await app.call(edit, 'admin')).data.rewardShop.prizes.find(item => item.id === prize.id);
  assert.equal(edited.name, '新しいシャープペン');
  assert.equal(edited.stampCost, 12);
  assert.equal(edited.revision, 2);
  assert.equal((await app.call({...edit, stampCost: 2}, 'admin')).status, 409);
  assertOK(await app.call({...edit, active: false, expectedRevision: 2}, 'admin'));
  const hiddenExchange = await app.call({action: 'exchange_prize', prizeId: prize.id, payment: 'stamps', expectedRevision: 3, expectedAvailableStamps: 26});
  assert.ok([403, 404, 409].includes(hiddenExchange.status), 'an unpublished prize must not be redeemable');
});

test('stamp exchange snapshots the prize and spends once across retries, conflicts and stale screens', async () => {
  const app = createHarness();
  const prize = await createPrize(app);
  const request = {action: 'exchange_prize', requestId: 'stamp-retry', prizeId: prize.id, payment: 'stamps', expectedRevision: prize.revision, expectedAvailableStamps: 26};
  const first = assertOK(await app.call(request));
  assert.equal(first.result.prizeName, prize.name);
  assert.equal(first.result.prizeImage, undefined);
  assert.equal(first.result.payment, 'stamps');
  assert.equal(first.data.rewardShop.balance.availableStamps, 16);
  assert.equal(first.data.rewardShop.balance.availableTickets, 1);
  assert.equal(assertOK(await app.call(request)).result.id, first.result.id);
  app.state().requests = [];
  assert.equal(assertOK(await app.call(request)).result.id, first.result.id, 'retry remains idempotent after the short request cache is pruned');
  assert.equal(app.state().data.rewardShop.exchanges.length, 1);
  assert.equal((await app.call({...request, requestId: 'stale-balance'})).status, 409);
  assert.equal((await app.call({...request, requestId: 'stale-price', expectedRevision: 999, expectedAvailableStamps: 16})).status, 409);
  const pricey = await createPrize(app, {name: 'ペンケース', stampCost: 30});
  assert.equal((await app.call({...request, requestId: 'insufficient', prizeId: pricey.id, expectedAvailableStamps: 16})).status, 403);
  const afterEditing = assertOK(await app.call({action: 'edit_prize', id: prize.id, name: '値段変更後', image: '', stampCost: 15, active: true, expectedRevision: 1}, 'admin'));
  assert.equal(afterEditing.data.rewardShop.exchanges[0].prizeName, 'シャープペン');
  assert.equal(afterEditing.data.rewardShop.exchanges[0].stampCost, 10);
  assert.equal(afterEditing.data.rewardShop.exchanges[0].prizeImage, undefined);
  assert.ok(app.state().requests.every(request => !request.result?.image && !request.result?.prizeImage), 'request replay metadata must not duplicate catalog images');

  const concurrent = createHarness();
  const item = await createPrize(concurrent, {stampCost: 20});
  const exchange = {action: 'exchange_prize', prizeId: item.id, payment: 'stamps', expectedRevision: 1, expectedAvailableStamps: 26};
  const replies = await Promise.all([
    concurrent.call({...exchange, requestId: 'parallel-a'}),
    concurrent.call({...exchange, requestId: 'parallel-b'})
  ]);
  assert.deepEqual(replies.map(reply => reply.status).sort(), [200, 409]);
  assert.equal(concurrent.state().data.rewardShop.exchanges.length, 1);
  assert.equal(assertOK(await concurrent.call({action: 'get'})).data.rewardShop.balance.availableStamps, 6);
});

test('one owned ticket covers any prize cost and cannot be reused or taken from another student', async () => {
  const app = createHarness();
  const prize = await createPrize(app, {name: '特別な景品', stampCost: 9000});
  const own = assertOK(await app.call({action: 'get'})).data.rewardShop;
  const other = assertOK(await app.call({action: 'get'}, 's2')).data.rewardShop;
  const request = {action: 'exchange_prize', requestId: 'ticket-retry', prizeId: prize.id, payment: 'ticket', expectedRevision: 1, ticketId: own.tickets[0].id};
  const stolen = await app.call({...request, requestId: 'foreign-ticket', ticketId: other.tickets[0].id});
  assert.ok([403, 404, 409].includes(stolen.status), 'the server must reject another student’s ticket');
  const first = assertOK(await app.call(request));
  assert.equal(first.result.payment, 'ticket');
  assert.equal(first.result.ticketId, own.tickets[0].id);
  assert.equal(first.data.rewardShop.balance.availableStamps, 26);
  assert.equal(first.data.rewardShop.balance.availableTickets, 0);
  assert.ok(first.data.rewardShop.tickets[0].usedAt);
  assert.equal(first.data.rewardShop.tickets[0].exchangeId, first.result.id);
  assert.equal(assertOK(await app.call(request)).result.id, first.result.id);
  app.state().requests = [];
  assert.equal(assertOK(await app.call(request)).result.id, first.result.id);
  const reused = await app.call({...request, requestId: 'ticket-reuse'});
  assert.ok([403, 409].includes(reused.status));
  const privateView = assertOK(await app.call({action: 'get'}, 's2')).data.rewardShop;
  assert.equal(privateView.exchanges.length, 0);
  assert.equal(privateView.balance.availableTickets, 1);
  assert.ok(privateView.tickets.every(ticket => ticket.studentId === 's2'));
  assert.equal((await app.call({action: 'deliver_prize_exchange', id: first.result.id})).status, 403);
  const delivered = assertOK(await app.call({action: 'deliver_prize_exchange', id: first.result.id}, 'admin'));
  const deliveredAt = delivered.data.rewardShop.exchanges.find(exchange => exchange.id === first.result.id).deliveredAt;
  assert.ok(deliveredAt);
  const repeated = assertOK(await app.call({action: 'deliver_prize_exchange', id: first.result.id}, 'admin'));
  assert.equal(repeated.data.rewardShop.exchanges.find(exchange => exchange.id === first.result.id).deliveredAt, deliveredAt);

  const concurrent = createHarness();
  const item = await createPrize(concurrent, {stampCost: 9000});
  const ticket = assertOK(await concurrent.call({action: 'get'})).data.rewardShop.tickets[0];
  const exchange = {action: 'exchange_prize', prizeId: item.id, payment: 'ticket', expectedRevision: 1, ticketId: ticket.id};
  const replies = await Promise.all([
    concurrent.call({...exchange, requestId: 'ticket-parallel-a'}),
    concurrent.call({...exchange, requestId: 'ticket-parallel-b'})
  ]);
  assert.deepEqual(replies.map(reply => reply.status).sort(), [200, 409]);
  assert.equal(concurrent.state().data.rewardShop.exchanges.length, 1);
  const balance = assertOK(await concurrent.call({action: 'get'})).data.rewardShop.balance;
  assert.equal(balance.availableTickets, 0);
  assert.equal(balance.availableStamps, 26);
});

test('Santa awards one private ticket through CAS retries and generic saves cannot forge or erase it', async () => {
  const app = createHarness();
  assertOK(await app.call({action: 'get'}));
  app.setRoll(0.65);
  app.collide(row => { row.data.rankPrizes['1'] = '別端末の変更'; });
  const request = {action: 'draw', requestId: 'santa-draw'};
  const first = assertOK(await app.call(request));
  assert.equal(first.result.decemberOutcome, 'santa');
  assert.equal(first.result.status, 'チケット当選');
  assert.equal(first.result.ticketReward, true);
  assert.ok(!first.result.coinReward);
  assert.equal(first.data.rewardShop.balance.availableTickets, 2);
  assert.equal(first.data.rewardShop.balance.availableStamps, 26);
  assert.equal(first.data.halloweenCoins.entries.length, 4);
  assert.equal(assertOK(await app.call(request)).result.id, first.result.id);
  app.state().requests = [];
  assert.equal(assertOK(await app.call(request)).result.id, first.result.id);
  assert.equal(app.state().data.rewardShop.tickets.filter(ticket => ticket.drawId === first.result.id).length, 1);
  const otherView = assertOK(await app.call({action: 'get'}, 's2'));
  assert.ok(!otherView.data.draws.some(draw => draw.id === first.result.id));
  assert.ok(!otherView.data.rewardShop.tickets.some(ticket => ticket.drawId === first.result.id));

  const before = structuredClone(app.state().data.rewardShop);
  const oldSave = structuredClone(app.state().data);
  delete oldSave.rewardShop;
  oldSave.draws = oldSave.draws.filter(draw => !draw.ticketReward);
  oldSave.draws.push({id: 'forged-ticket', studentId: 's1', status: 'チケット当選', ticketReward: true, decemberOutcome: 'santa', drawnAt: '2026-12-09'});
  assertOK(await app.call({action: 'save', version: app.state().version, data: oldSave}, 'admin'));
  assert.deepEqual(app.state().data.rewardShop, before);
  assert.ok(app.state().data.draws.some(draw => draw.id === first.result.id && draw.ticketReward));
  assert.ok(!app.state().data.draws.some(draw => draw.id === 'forged-ticket'));

  const forgedSave = structuredClone(app.state().data);
  forgedSave.rewardShop = {schemaVersion: 1, prizes: [], tickets: [], exchanges: []};
  assertOK(await app.call({action: 'save', version: app.state().version, data: forgedSave}, 'admin'));
  assert.deepEqual(app.state().data.rewardShop, before);
  assertOK(await app.call({action: 'draw'}));
  assertOK(await app.call({action: 'draw'}));
  assert.equal((await app.call({action: 'draw'})).status, 400);
  assert.equal((await app.call({action: 'exchange_coin', expectedCost: 4, expectedSpent: 4})).status, 403);
  assert.equal((await app.call({action: 'set_coin_cost', expectedCost: 4, stampCost: 1}, 'admin')).status, 403);
  app.setClock('2027-01-01T12:00:00+09:00');
  app.setRoll(0);
  const january = assertOK(await app.call({action: 'draw'}));
  assert.ok(!january.result.coinReward);
  assert.ok(!january.result.ticketReward);
  assert.equal(january.result.status, '進行中');
});
