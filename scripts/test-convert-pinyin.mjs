/**
 * convertPinyin 验收测试（对齐 PRD-v2-拼音标注与识字辅助 附录 A + FR-V2-01 验收 + TC-V2-02）。
 * 运行方式：见下方 esbuild 打包命令（由验证命令执行）。
 */
import {
  convertPinyin,
  clearPinyinCache,
  getPinyinCacheSize,
} from '../src/utils/convertPinyin.ts'

let passed = 0
let failed = 0

function assert(label, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected)
  if (ok) {
    passed++
    console.log(`PASS  ${label}`)
  } else {
    failed++
    console.log(`FAIL  ${label}`)
    console.log(`      expected: ${JSON.stringify(expected)}`)
    console.log(`      actual:   ${JSON.stringify(actual)}`)
  }
}

// --- FR-V2-01 / 附录 A 用例 ---
const r1 = convertPinyin('好')
assert('好 → hǎo (text)', r1.text, 'hǎo')
assert('好 → items[0]', r1.items[0], { char: '好', pinyin: 'hǎo', isHan: true })
assert('好 → status ok', r1.status, 'ok')

const r2 = convertPinyin('银行')
assert('银行 → yín háng（词组消歧）', r2.text, 'yín háng')
assert('银行 → 行 isHan', [r2.items[0].pinyin, r2.items[1].pinyin, r2.items[1].isHan], ['yín', 'háng', true])

const r3 = convertPinyin('行走')
assert('行走 → xíng zǒu（词组消歧）', r3.text, 'xíng zǒu')

const mixed = '你好，Apple 2026'
const r4 = convertPinyin(mixed)
assert('你好，Apple 2026 → nǐ hǎo，Apple 2026', r4.text, 'nǐ hǎo，Apple 2026')
assert('你好，Apple 2026 → items 逐字符（13 项）', r4.items.length, Array.from(mixed).length)
assert('你好，Apple 2026 → 标点透传', r4.items[2], { char: '，', pinyin: '，', isHan: false })

// --- 空范字 ---
const r5 = convertPinyin('')
assert("'' → { text:'', items:[] }", { text: r5.text, items: r5.items, status: r5.status }, { text: '', items: [], status: 'ok' })

// --- 生僻字：不抛异常、不崩溃 ---
let r6 = null
try {
  r6 = convertPinyin('龘')
  assert('龘 → 不抛异常且 status ok', r6.status, 'ok')
} catch (e) {
  failed++
  console.log('FAIL  龘 → 不抛异常', String(e))
}

// --- toneType 三态（FR-V2-04 默认 symbol）---
assert('你好 toneType=num → ni3 hao3', convertPinyin('你好', 'num').text, 'ni3 hao3')
assert('你好 toneType=none → ni hao', convertPinyin('你好', 'none').text, 'ni hao')

// --- TC-V2-02 缓存 ---
assert('缓存：同输入同引用', convertPinyin('好') === r1, true)
assert('缓存条目数', getPinyinCacheSize() > 0, true)
clearPinyinCache()
assert('clearPinyinCache 后为 0', getPinyinCacheSize(), 0)

// --- 快乐（FR-V2-05 用例，P0 顺带验证词组消歧）---
assert('快乐 → kuài lè', convertPinyin('快乐').text, 'kuài lè')

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
