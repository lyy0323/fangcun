import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import assert from 'node:assert/strict';

const srcDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src');

const result = await build({
  stdin: {
    contents: `
      export * from './lib/validationCache.ts';
    `,
    resolveDir: srcDir,
    loader: 'ts',
  },
  bundle: true,
  write: false,
  format: 'esm',
  platform: 'node',
});

const mod = await import(
  `data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`
);

const {
  validationInputKey,
  templateCacheKey,
  deriveCiTemplate,
  materializeTemplate,
  rememberValidationSuccess,
  VALIDATION_CACHE_VERSION,
} = mod;

const input = {
  poemText: '春风花月',
  genre: 'Ci',
  ruleName: '测试词牌_龙谱_格一',
  charCount: 4,
  rhymeBookName: 'Cilinzhengyun',
  ensureLongpu: true,
};

const rule = {
  name: input.ruleName,
  genre: 'Ci',
  cipai: '测试词牌',
  char_count: 4,
};

const validation = {
  is_valid: false,
  closest_rule: rule,
  errors: [{ position: 1, character: '风', error_type: 'Tone', message: '测试错误' }],
  warnings: [],
  display_segments: [
    {
      start_index: 0,
      text_chars: ['春', '风'],
      rule_items: [
        { tone: 'P', comment: null },
        { tone: 'Z', comment: '句' },
      ],
    },
    {
      start_index: 2,
      text_chars: ['花', '月'],
      rule_items: [
        { tone: 'Z', comment: null },
        { tone: 'P', comment: '叶' },
      ],
    },
  ],
  rhyme_name: '测试韵部',
  rhyme_positions: [3],
  rhyme_chars: ['月'],
  rhyme_groups: [{ positions: [3], type: 'same' }],
  rhyme_relations: [],
};

// 1. 缓存 key 覆盖所有会改变 checker 结果 / 模板的参数，且规范化 CJK 扩展 A。
const baseKey = validationInputKey(input);
assert.notEqual(baseKey, validationInputKey({ ...input, poemText: '秋雨花月' }));
assert.notEqual(baseKey, validationInputKey({ ...input, ruleName: '另一个词牌_龙谱_格一' }));
assert.notEqual(baseKey, validationInputKey({ ...input, rhymeBookName: 'Pingshuiyun' }));
assert.notEqual(baseKey, validationInputKey({ ...input, ensureLongpu: false }));
assert.notEqual(baseKey, validationInputKey({ ...input, charCount: 5 }));
assert.equal(
  validationInputKey({ ...input, poemText: '春\u3400花月' }),
  validationInputKey({ ...input, poemText: '春□花月' }),
);
assert.equal(baseKey, validationInputKey({ ...input }));

// 2. 模板 key 由 genre + ruleName + charCount 决定。
assert.equal(templateCacheKey('Ci', input.ruleName, 4), templateCacheKey('Ci', input.ruleName, 4));
assert.notEqual(templateCacheKey('Ci', input.ruleName, 4), templateCacheKey('Ci', input.ruleName, 5));
assert.ok(validationInputKey(input).includes(String(VALIDATION_CACHE_VERSION)));

// 3. 只从 Ci 的精确规则结果派生模板；正文被剥离，保留平仄 / 句读 / 韵位。
const template = deriveCiTemplate(input, validation, 12345);
assert.ok(template);
assert.equal(template.ruleName, input.ruleName);
assert.equal(template.charCount, 4);
assert.equal(template.savedAt, 12345);
assert.equal(template.segments.length, 2);
assert.deepEqual(template.segments[0].rule_items[1], { tone: 'Z', comment: '句' });
assert.equal('text_chars' in template.segments[0], false);
assert.equal(JSON.stringify(template).includes('text_chars'), false);
assert.deepEqual(template.rhyme_positions, [3]);
assert.equal(template.closest_rule.name, input.ruleName);

assert.equal(deriveCiTemplate({ ...input, genre: 'Shi' }, validation), null);
assert.equal(deriveCiTemplate(input, { ...validation, closest_rule: { ...rule, name: '其它' } }), null);
assert.equal(deriveCiTemplate({ ...input, charCount: 5 }, validation), null);

// 4. 用当前正文重建显示用 ValidationResult：断行/韵位/平仄来自模板，文字来自当前画板。
const newChars = ['春', '雨', '花', '月'];
const restoreKey = validationInputKey({ ...input, poemText: newChars.join('') });
const materialized = materializeTemplate(template, newChars, restoreKey);
assert.ok(materialized);
assert.deepEqual(materialized.display_segments.map(s => s.text_chars), [['春', '雨'], ['花', '月']]);
assert.deepEqual(materialized.display_segments.map(s => s.start_index), [0, 2]);
assert.equal(materialized.display_segments[0].rule_items[1].comment, '句');
assert.deepEqual(materialized.rhyme_positions, [3]);
assert.deepEqual(materialized.rhyme_chars, ['月']);
assert.equal(materialized.rhyme_name, null);
assert.deepEqual(materialized.errors, []);
assert.equal(materialized.__cache.source, 'template');
assert.equal(materialized.__cache.key, restoreKey);
assert.equal(materialized.__cache.savedAt, 12345);
assert.equal(materialized.is_valid, false);

// 5. 字数不匹配时模板不适用；不能拿 67 字词谱硬套到当前 64 字画板。
assert.equal(materializeTemplate(template, ['春', '雨'], restoreKey), null);

// 6. 无 IndexedDB 的环境（例如 Node）缓存读写静默降级，不抛错。
await rememberValidationSuccess(input, validation);

console.log('validation cache checks passed');
