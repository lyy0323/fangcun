import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import assert from 'node:assert/strict';

const srcDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src');

const result = await build({
  stdin: {
    contents: `
      export * from './lib/textOt.ts';
      export * from './lib/lianjuScopes.ts';
      export * from './lib/lianjuFormat.ts';
      export { buildBoardMarkdown } from './lib/markdownRoundTrip.ts';
    `,
    resolveDir: srcDir,
    loader: 'ts',
  },
  bundle: true,
  write: false,
  format: 'esm',
  platform: 'node',
});

const code = result.outputFiles[0].text;
const mod = await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);

const {
  applyOp,
  composeOp,
  diffToOp,
  transformOp,
  transformCursor,
  utf16ToCodePointIndex,
  codePointToUtf16Index,
  TitleOtClient,
  computeLianjuRange,
  computeSegmentAvatarGroups,
  canRemoveLastCouplet,
  isLianjuBoard,
  formatLianjuText,
  computeLianjuFontConfig,
  buildBoardMarkdown,
} = mod;

// 1. OT: diff/apply + astral Unicode (𠀀 U+20000)
for (const [oldS, newS] of [
  ['', '五排联句'],
  ['五排联句', '秋日五排联句'],
  ['秋日五排联句', '秋日\n联句'],
  ['𠀀山海经', '𠀀山\n海经记'],
  ['旧题', ''],
]) {
  const op = diffToOp(oldS, newS);
  assert.equal(applyOp(oldS, op), newS);
}

// 2. UTF-16 <-> code point index conversion with astral char
{
  const s = '𠀀甲乙';
  assert.equal(utf16ToCodePointIndex(s, 0), 0);
  assert.equal(utf16ToCodePointIndex(s, 2), 1);
  assert.equal(utf16ToCodePointIndex(s, 3), 2);
  assert.equal(codePointToUtf16Index(s, 1), 2);
  assert.equal(codePointToUtf16Index(s, 2), 3);
}

// 3. OT TP1 convergence + TitleOtClient three-state machine
{
  const base = '五排联句';
  const aClient = new TitleOtClient(0);
  const bClient = new TitleOtClient(0);

  let aTitle = base;
  let bTitle = base;
  let serverTitle = base;
  let serverRev = 0;

  // A types "秋日" at front; B types "记" at end concurrently
  const opA = diffToOp(aTitle, '秋日五排联句');
  aTitle = applyOp(aTitle, opA);
  const sendA = aClient.applyClient(opA);

  const opB = diffToOp(bTitle, '五排联句记');
  bTitle = applyOp(bTitle, opB);
  const sendB = bClient.applyClient(opB);

  // Server receives A first
  serverTitle = applyOp(serverTitle, sendA.ops);
  serverRev = 1;
  aClient.serverAck(1);
  const bRemoteA = bClient.applyServer(sendA.ops, 1);
  bTitle = applyOp(bTitle, bRemoteA);

  // Server receives B (baseRev=0), transforms against A
  const [, bPrime] = transformOp(sendA.ops, sendB.ops);
  serverTitle = applyOp(serverTitle, bPrime);
  serverRev = 2;
  bClient.serverAck(2);
  const aRemoteB = aClient.applyServer(bPrime, 2);
  aTitle = applyOp(aTitle, aRemoteB);

  assert.equal(serverRev, 2);
  assert.equal(serverTitle, '秋日五排联句记');
  assert.equal(aTitle, serverTitle);
  assert.equal(bTitle, serverTitle);
}

// 4. Cursor transform & compose
{
  const op1 = diffToOp('联句', '秋日联句');
  const op2 = diffToOp('秋日联句', '秋日联句记');
  assert.equal(applyOp('联句', composeOp(op1, op2)), '秋日联句记');
  assert.equal(transformCursor(1, ['秋日', 2]), 3);
  assert.equal(transformCursor(3, [1, -2, 2]), 1);
}

// 5. Lianju range & segment avatar grouping (主贡献者 > 更早出现, max 2 + overflow)
{
  assert.deepEqual(computeLianjuRange(0, 5, 60), [0, 4]);
  assert.deepEqual(computeLianjuRange(5, 5, 60), [5, 14]);
  assert.deepEqual(computeLianjuRange(14, 5, 60), [5, 14]);
  assert.deepEqual(computeLianjuRange(55, 5, 60), [55, 59]);

  const chars = Array(60).fill('□');
  const authors = Array(60).fill(null);
  const profiles = {
    A: { id: 'A', name: '甲', color: '#111111' },
    B: { id: 'B', name: '乙', color: '#222222' },
    C: { id: 'C', name: '丙', color: '#333333' },
  };
  // 起句 [0..4]：A 写 1 字 (idx 0)，B 写 2 字 (idx 1,2)，C 写 1 字 (idx 3)
  // 期望排序：B(2字) > A(1字, idx 0) > C(1字, idx 3) → 显示 [B, A], overflow=1
  chars[0] = '白'; authors[0] = 'A';
  chars[1] = '日'; authors[1] = 'B';
  chars[2] = '依'; authors[2] = 'B';
  chars[3] = '山'; authors[3] = 'C';

  // 段 1 [5..14]（第 1 联对句 + 第 2 联出句）：C 写 1 字 (idx 10)
  chars[10] = '欲'; authors[10] = 'C';

  const groups = computeSegmentAvatarGroups(chars, authors, profiles, 5, 60);
  assert.equal(groups.length, 7); // 6 couplets + 1
  assert.deepEqual(groups[0].avatars.map(p => p.id), ['B', 'A']);
  assert.equal(groups[0].overflowCount, 1);
  assert.deepEqual(groups[1].avatars.map(p => p.id), ['C']);
  assert.equal(groups[1].overflowCount, 0);
  assert.equal(groups[2].avatars.length, 0);

  // 删除末联权限校验
  const lastChars = Array(60).fill('□');
  lastChars[52] = '春';
  const scopes = [{ id: 's1', policy: 'lianju_turn', startIndex: 45, endIndex: 54, ownerId: 'A', lockedAt: 1000, expiresAt: 61000 }];
  assert.equal(canRemoveLastCouplet(scopes, lastChars, 5, 'B', false, 2000).allowed, false);
  assert.equal(canRemoveLastCouplet(scopes, lastChars, 5, 'A', false, 2000).allowed, true);
  assert.equal(canRemoveLastCouplet(scopes, lastChars, 5, 'B', true, 2000).allowed, true);
  assert.equal(canRemoveLastCouplet(scopes, lastChars, 5, 'B', false, 62000).allowed, true);
}

// 6. Title IME composition safety: remote op arrives while composing, local commit preserves both
{
  const preCompose = '五排联句';
  // Remote user inserts '秋日' at start while local user is composing '·同咏' at end
  const remoteOp = ['秋日', 4];
  const liveAfterRemote = applyOp(preCompose, remoteOp); // '秋日五排联句'

  // Local commits '五排联句·同咏'
  let localOp = diffToOp(preCompose, '五排联句·同咏');
  [, localOp] = transformOp(remoteOp, localOp);
  const merged = applyOp(liveAfterRemote, localOp);
  assert.equal(merged, '秋日五排联句·同咏');
}

// 7. Lianju copy-text & Markdown formatting (line-by-line, no padding spaces, tight brackets)
{
  const poem = [...'白日依山尽黄河入海流欲穷千里目更上一层楼千山鸟飞绝万径人踪灭'];
  // 3 couplets 五排 (30 chars):
  // seg 0 [0..4]: 甲
  // seg 1 [5..14]: 乙(6字) + 丙(4字) -> 乙、丙
  // seg 2 [15..24]: 甲
  // seg 3 [25..29]: 丙
  const charAuthors = [
    ...Array(5).fill('A'),
    ...Array(6).fill('B'),
    ...Array(4).fill('C'),
    ...Array(10).fill('A'),
    ...Array(5).fill('C'),
  ];
  const authorProfiles = {
    A: { id: 'A', name: '甲', color: '#111111' },
    B: { id: 'B', name: '乙', color: '#222222' },
    C: { id: 'C', name: '丙', color: '#333333' },
  };
  const sec = {
    id: 'sec-1',
    title: '',
    ruleName: '五排',
    charCount: 30,
    poemChars: poem,
    candidatesMap: {},
    immersive: false,
    charAuthors,
    authorProfiles,
  };
  const board = {
    id: 'b-lianju',
    title: '秋夜联句',
    genre: 'Shi',
    rhymeBookName: 'Pingshuiyun',
    sections: [sec],
    inspirationCards: [],
    createdAt: 1,
    updatedAt: 1,
    metadata: { author: '甲、乙、丙', date: '2026-12-16', preface: '同题联句', footnote: '注一' },
  };
  const plainPailv = {
    ...board,
    sections: [{ ...sec, charAuthors: undefined, authorProfiles: undefined }],
  };

  assert.equal(isLianjuBoard(board, false), true);
  assert.equal(isLianjuBoard(plainPailv, false), false);
  assert.equal(isLianjuBoard(plainPailv, true), true);

  const expectedBody = [
    '白日依山尽，（甲）',
    '黄河入海流。',
    '欲穷千里目，（乙、丙）',
    '更上一层楼。',
    '千山鸟飞绝，（甲）',
    '万径人踪灭。（丙）',
  ].join('\n');
  assert.equal(formatLianjuText(sec, null), expectedBody);

  const md = buildBoardMarkdown(board, { author: 'all', date: true }, [null]);
  assert.equal(
    md,
    [
      '### 秋夜联句',
      '',
      '> 同题联句',
      '',
      expectedBody,
      '',
      '> 注一',
      '> 2026-12-16',
    ].join('\n'),
  );
}

// 8. Lianju export font size: anchored to 44px like Wuyan/Qiyan Lvshi, gentle shrink for wide inline authors
{
  // 20-couplet 五排 (200 chars) with normal 2-3 char authors: stays full 44px / 96px (was 28px before!)
  const wupaiRows = [];
  for (let i = 0; i < 20; i++) {
    wupaiRows.push({ slot: 'out', text: '白日依山尽，', authorLabel: '苏轼' });
    wupaiRows.push({ slot: 'dui', text: '黄河入海流。', authorLabel: i === 19 ? '辛弃疾' : undefined });
  }
  assert.deepEqual(computeLianjuFontConfig(5, wupaiRows), { fontSize: 44, lineHeight: 96 });

  // 五排 with two 2-char authors on final dui: gently shrinks slightly so inline author fits cleanly
  const wupaiWideLast = [
    { slot: 'out', text: '白日依山尽，', authorLabel: '张三、李四' },
    { slot: 'dui', text: '黄河入海流。', authorLabel: '张三、李四' },
  ];
  const cfgWide = computeLianjuFontConfig(5, wupaiWideLast);
  assert.ok(cfgWide.fontSize >= 40 && cfgWide.fontSize < 44, `expected 40..43, got ${cfgWide.fontSize}`);

  // 五排 with extreme author string: clamps to floor 36px (never tiny)
  const wupaiExtreme = [
    { slot: 'out', text: '白日依山尽，', authorLabel: '甲' },
    { slot: 'dui', text: '黄河入海流。', authorLabel: '上官欧阳先生、司马相如居士' },
  ];
  assert.equal(computeLianjuFontConfig(5, wupaiExtreme).fontSize, 36);

  // 七排 with normal single-char last author: near 43px (was 28-38px before!)
  const qipaiRows = [
    { slot: 'out', text: '两个黄鹂鸣翠柳，', authorLabel: '杜甫' },
    { slot: 'dui', text: '一行白鹭上青天。', authorLabel: '甲' },
  ];
  const cfgQi = computeLianjuFontConfig(7, qipaiRows);
  assert.ok(cfgQi.fontSize >= 42 && cfgQi.fontSize <= 44, `expected 42..44, got ${cfgQi.fontSize}`);

  // 七排 with extreme last author: clamps to floor 34px
  const qipaiExtreme = [
    { slot: 'out', text: '两个黄鹂鸣翠柳，', authorLabel: '杜甫' },
    { slot: 'dui', text: '一行白鹭上青天。', authorLabel: '上官欧阳先生、司马相如居士' },
  ];
  assert.equal(computeLianjuFontConfig(7, qipaiExtreme).fontSize, 34);
}

console.log('✓ check-collab-core passed');
