const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');

const root = path.resolve(__dirname, '..');
function nodes(tree) {
  if (Array.isArray(tree)) return tree.flatMap(nodes);
  if (!tree || typeof tree !== 'object') return [];
  return [tree, ...nodes(tree.children)];
}
function text(tree) {
  if (Array.isArray(tree)) return tree.map(text).join('');
  return tree && typeof tree === 'object' ? text(tree.children) : tree ?? '';
}

for (const file of ['index.html', 'admin/index.html']) {
  const source = fs.readFileSync(path.join(root, file), 'utf8');
  for (const reduced of [false, true]) {
    const context = vm.createContext({
      React: {
        createElement(tag, props, ...children) {
          return typeof tag === 'function'
            ? tag(props || {})
            : {tag, props: props || {}, children};
        }
      },
      useState: value => [value, () => {}],
      useRef: value => ({current: value}),
      useEffect: () => {},
      window: {matchMedia: () => ({matches: reduced})},
      DECEMBER_SATAN_FILM: './assets/december/satan.mp4',
      DECEMBER_BINDING_FILM: './assets/december/chain-tug.mp4',
      isDecemberSeason: () => false,
      isNovemberSeason: () => false,
      isDrawOverdue: () => false
    });
    vm.runInContext(source.slice(source.indexOf('function PrizeTicketArtwork('), source.indexOf('function DecemberMachine(')), context);
    vm.runInContext(source.slice(source.indexOf('function GachaReveal('), source.indexOf('function SpecialMissionBadge(')), context);
    const result = {id: 'santa-ticket', decemberOutcome: 'santa', ticketReward: true, missionText: '景品交換チケット1枚プレゼント！'};
    const santa = context.DecemberStage({phase: 'done', result});
    assert.ok(text(santa).includes('景品交換チケット 1枚獲得！'));
    assert.ok(text(santa).includes('5スタンプ分'));
    assert.ok(text(santa).includes('スタンプと一緒に景品交換に使える'));
    assert.ok(!text(santa).includes('好きな景品'));
    assert.ok(nodes(santa).some(node => node.props.className?.includes('gg-dec-gift-ticket')));
    assert.equal(nodes(santa).filter(node => node.tag === 'video').length, 0, 'Santa must never play the old coin film');
    assert.ok(!text(santa).includes('コイン'));
    const fallback = context.GachaReveal({phase: 'done', result});
    assert.ok(text(fallback).includes('景品交換チケット1枚 当選！'));
    assert.ok(text(fallback).includes('5スタンプ分'));
    assert.ok(text(fallback).includes('スタンプと一緒に景品交換に使える'));
    assert.ok(!text(fallback).includes('好きな景品'));
    assert.ok(!text(fallback).includes('コイン'));
    const satanResult = {id: 'satan', decemberOutcome: 'satan', missionText: '課題を2セット'};
    const satan = context.DecemberStage({phase: 'done', result: satanResult, satanLock: satanResult});
    assert.equal(nodes(satan).filter(node => node.tag === 'video').length, reduced ? 0 : 1);
    assert.ok(!nodes(satan).some(node => node.props.className?.includes('gg-dec-gift-ticket')));
  }
  assert.ok(source.includes('santa-ticket-pose.webp'));
  assert.ok(!source.includes('DECEMBER_SANTA_FILM'));
}
assert.ok(fs.statSync(path.join(root, 'assets/december/santa-ticket-pose.webp')).size > 0);
console.log('PASS: Santa ticket art and copy, no coin film, normal/reduced motion and Satan presentation');
