/**
 * 评分引擎 node 实跑验收（TC-AI-03 耗时基准 + FR-AI-01/02 验收用例复跑）。
 * 运行方式：npx esbuild scripts/bench-assessment.mjs --bundle --platform=node --format=esm --outfile=scripts/.bundle/bench-assessment.mjs && node scripts/.bundle/bench-assessment.mjs
 */
import {
  getStandardStrokes,
  getBuiltinChars,
  getStrokeLibrarySize,
} from '../src/utils/strokeLibrary.ts'
import { assessStrokes } from '../src/utils/strokeAssessment.ts'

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

// ---- FR-AI-01：字库随构建产物打包（node 环境实跑即证明无浏览器专属依赖）----
assert('内置字库覆盖 ≥ 30 字', getBuiltinChars().length >= 30, true)
assert('字库总条目 ≥ 30（TC-AI-04 体积观测入口）', getStrokeLibrarySize() >= 30, true)
assert('十 → [横, 竖]', getStandardStrokes('十').map((s) => s.type), ['横', '竖'])
assert('龘 → null（无数据标记）', getStandardStrokes('龘'), null)

// ---- FR-AI-02：验收用例复跑 ----
const B = { x: 20, y: 20, width: 420, height: 420 }
function mkStroke(points, id = 1, erased = false) {
  return { id, points, startTime: 0, endTime: 100, erased }
}
function fromNorm(tpl) {
  return tpl.points.map((p) => ({ x: B.x + p.x * B.width, y: B.y + p.y * B.height }))
}
function assess(char, strokes, mode = 'order') {
  return assessStrokes({
    targetChar: char,
    strokes,
    standard: getStandardStrokes(char),
    bounds: B,
    mode,
    confidenceThreshold: 0.6,
  })
}

const std10 = getStandardStrokes('十')
const r1 = assess('十', [mkStroke(fromNorm(std10[0])), mkStroke(fromNorm(std10[1]))])
assert('十 横→竖：orderCorrect=true', r1.orderCorrect, true)
assert('十 横→竖：firstErrorStrokeIndex=null', r1.firstErrorStrokeIndex, null)
assert('十 横→竖：status=scored', r1.status, 'scored')

const r2 = assess('十', [mkStroke(fromNorm(std10[1])), mkStroke(fromNorm(std10[0]))])
assert('十 竖→横：orderCorrect=false', r2.orderCorrect, false)
assert('十 竖→横：firstErrorStrokeIndex=0', r2.firstErrorStrokeIndex, 0)
assert('十 竖→横：perStroke[0]=order', r2.perStroke[0].diagnosis, 'order')

const r3 = assess('十', [
  mkStroke(fromNorm(std10[0])),
  mkStroke(fromNorm(std10[1])),
  mkStroke([{ x: 250, y: 230 }, { x: 120, y: 340 }], 3, true),
])
assert('撤销笔排除：orderCorrect=true', r3.orderCorrect, true)
assert('撤销笔排除：perStroke 只含可见笔', r3.perStroke.length, 2)

const r4 = assess('十', [mkStroke(fromNorm(std10[0]))])
assert('缺笔：orderCorrect=false', r4.orderCorrect, false)
assert('缺笔：firstError=null（无写错的笔）', r4.firstErrorStrokeIndex, null)
assert('缺笔：missing 条目 index=1', r4.perStroke.find((p) => p.diagnosis === 'missing')?.index, 1)

const r5 = assess('龘', [mkStroke([{ x: 100, y: 100 }, { x: 300, y: 300 }])])
assert('字库缺失：undetermined + confidence 0', [r5.status, r5.confidence], ['undetermined', 0])

// ---- TC-AI-03：评分耗时基准（P95 < 200ms）----
const allChars = getBuiltinChars()
const stdCache = new Map(allChars.map((c) => [c, getStandardStrokes(c)]))
// 模拟最重输入：对每个内置字构造「正确书写」与「全反序」两种输入，共 2×N 次评分 × 迭代
function buildStrokes(char, reversed) {
  const std = stdCache.get(char)
  const tpls = reversed ? [...std].reverse() : std
  return tpls.map((t, i) => mkStroke(fromNorm(t), i + 1))
}
const runs = []
const ITER = 50
for (let it = 0; it < ITER; it++) {
  for (const char of allChars) {
    for (const reversed of [false, true]) {
      const t0 = performance.now()
      assessStrokes({
        targetChar: char,
        strokes: buildStrokes(char, reversed),
        standard: stdCache.get(char),
        bounds: B,
        mode: 'full',
        confidenceThreshold: 0.6,
      })
      runs.push(performance.now() - t0)
    }
  }
}
runs.sort((a, b) => a - b)
const p50 = runs[Math.floor(runs.length * 0.5)]
const p95 = runs[Math.floor(runs.length * 0.95)]
const p99 = runs[Math.floor(runs.length * 0.99)]
console.log(`\nTC-AI-03 评分耗时：n=${runs.length}  p50=${p50.toFixed(3)}ms  p95=${p95.toFixed(3)}ms  p99=${p99.toFixed(3)}ms  max=${runs[runs.length - 1].toFixed(3)}ms`)
assert('P95 < 200ms（TC-AI-03）', p95 < 200, true)

console.log(`\n${passed} PASS / ${failed} FAIL`)
process.exit(failed === 0 ? 0 : 1)
