/**
 * 验证计划专项测试（P0+P1 交付验收，2026-11-28）。
 *
 * 对应验证计划 7 项中的项 1/2/3/5/6（项 4 离线扫描与项 7 构建由命令行执行，见提交说明）。
 * 时间源固定（mock performance.now / Date.now），保证「开/关拼音与评分」两组 metrics
 * 深比较完全一致（v1 getMetrics 真实结构 = 4 字段：strokeCount/totalWriting/avgWriting/strokes，
 * 已对照 v1 TianZiGeWriter.vue 的 getMetrics 原文）。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { VueWrapper } from '@vue/test-utils'
import TianZiGeWriter from '../src/components/TianZiGeWriter.vue'
import CompositionWriter from '../src/components/CompositionWriter.vue'
import { convertPinyin, clearPinyinCache } from '../src/utils/convertPinyin'
import { getStandardStrokes, clearExternalStrokes } from '../src/utils/strokeLibrary'
import { assessStrokes } from '../src/utils/strokeAssessment'
import type { Stroke, StrokeTemplate, AssessmentResult } from '../src/types/writing'

const GRID = 420
const PAD = 20

function stubCanvasRect(canvas: HTMLCanvasElement): void {
  Object.defineProperty(canvas, 'getBoundingClientRect', {
    configurable: true,
    value: () => ({ left: 0, top: 0, width: canvas.width, height: canvas.height }),
  })
}

function firePointer(canvas: HTMLCanvasElement, type: string, x: number, y: number): void {
  canvas.dispatchEvent(
    new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y }),
  )
}

function drawStrokeNorm(
  w: VueWrapper<any>,
  normPoints: Array<{ x: number; y: number }>,
  canvasIndex = 0,
): void {
  const canvas = w.findAll('canvas')[canvasIndex].element as HTMLCanvasElement
  stubCanvasRect(canvas)
  const pts = normPoints.map((p) => ({ x: PAD + p.x * GRID, y: PAD + p.y * GRID }))
  firePointer(canvas, 'pointerdown', pts[0].x, pts[0].y)
  for (let i = 1; i < pts.length; i++) firePointer(canvas, 'pointermove', pts[i].x, pts[i].y)
  firePointer(canvas, 'pointerup', pts[pts.length - 1].x, pts[pts.length - 1].y)
}

function exposed(w: VueWrapper<any>): any {
  return w.vm.$.exposed
}

/** 构造一笔（纯函数评分用）：norm 点序 → Stroke，时间戳取自固定序列 */
function mkStroke(normPoints: Array<{ x: number; y: number }>, start: number): Stroke {
  const pts = normPoints.map((p) => ({ x: PAD + p.x * GRID, y: PAD + p.y * GRID }))
  return {
    id: start,
    points: pts,
    startTime: start,
    endTime: start + 100,
    erased: false,
  }
}

const bounds = { x: PAD, y: PAD, width: GRID, height: GRID }

// ===================== 项 1：拼音转换准确率 =====================
describe('验证计划·项1 拼音转换准确率', () => {
  beforeEach(() => clearPinyinCache())
  afterEach(() => clearPinyinCache())

  it('好 → hǎo（text/items/status）', () => {
    const r = convertPinyin('好')
    expect(r.text).toBe('hǎo')
    expect(r.items[0]).toEqual({ char: '好', pinyin: 'hǎo', isHan: true })
    expect(r.status).toBe('ok')
  })

  it('银行 → yín háng（整句消歧，行=háng）', () => {
    const r = convertPinyin('银行')
    expect(r.text).toBe('yín háng')
    expect(r.items.map((i) => i.pinyin)).toEqual(['yín', 'háng'])
  })

  it('行走 → xíng zǒu（整句消歧）', () => {
    expect(convertPinyin('行走').text).toBe('xíng zǒu')
  })

  it('你好，Apple 2026 → nǐ hǎo，Apple 2026（非汉字透传、汉字间加空格）', () => {
    const r = convertPinyin('你好，Apple 2026')
    expect(r.text).toBe('nǐ hǎo，Apple 2026')
    expect(r.items.length).toBe(Array.from('你好，Apple 2026').length)
    expect(r.items[2]).toEqual({ char: '，', pinyin: '，', isHan: false })
  })

  it('空范字 → { text:"", items:[] }', () => {
    const r = convertPinyin('')
    expect(r.text).toBe('')
    expect(r.items).toEqual([])
    expect(r.status).toBe('ok')
  })

  it('生僻字 龘 → 不抛异常不崩溃（降级路径）', () => {
    expect(() => convertPinyin('龘')).not.toThrow()
    const r = convertPinyin('龘')
    expect(['ok', 'undetermined']).toContain(r.status)
    expect(r.items[0].char).toBe('龘')
  })
})

// ===================== 项 2：多音字手动覆盖（FR-V2-06）=====================
describe('验证计划·项2 多音字 override（好 + override 位置1 → hào）', () => {
  it('守卫：convertPinyin 无 override 入口、TianZiGeWriter 无 pinyinOverrides prop（FR-V2-06 未实现，P1 边界声明）', () => {
    // convertPinyin 形参只有 (text, toneType) —— 不存在 overrides 参数
    expect(convertPinyin.length).toBeLessThanOrEqual(2)
    // 组件 props 不含 pinyinOverrides
    const w = mount(TianZiGeWriter, { props: { character: '好', showPinyin: true } })
    expect(Object.keys(w.vm.$props)).not.toContain('pinyinOverrides')
    // overridden 字段为预留、恒 undefined：当前任何路径都无法产生 override 结果
    const r = exposed(w).getPinyin()
    expect(r.text).toBe('hǎo')
    expect(r.items[0].pinyin).toBe('hǎo')
    expect(r.items[0].overridden).toBeUndefined()
    // 结论：验证计划项 2 的用例「好 + override 位置1 → hào」在本交付中无法执行——
    // 功能未实现（P0/P1 边界声明均将 pinyinOverrides 列为后续项）。此用例锁定该现状。
  })
})

// ===================== 项 3：v1 零回归（metrics 一致 + 导出结构）=====================
describe('验证计划·项3 v1 零回归', () => {
  let t: number
  beforeEach(() => {
    vi.spyOn(Date, 'now').mockReturnValue(1720000000000)
    t = 1000
    vi.spyOn(performance, 'now').mockImplementation(() => (t += 10))
  })
  afterEach(() => {
    vi.restoreAllMocks()
    clearExternalStrokes()
  })

  it('开/关拼音与评分：相同书写序列 → getMetrics() 4 字段深比较完全一致（v1 真实结构）', () => {
    const std = getStandardStrokes('十')!

    // 组 A：纯 v1（全部 v2 开关默认关闭）
    const wA = mount(TianZiGeWriter, { props: { targetChar: '十' } })
    t = 1000 // mount 后重置时间计数器（mount 本身的时间消耗丢弃，两组对称）
    drawStrokeNorm(wA, std[0].points)
    drawStrokeNorm(wA, std[1].points)
    const mA = exposed(wA).getMetrics()

    // 组 B：拼音 + 评分 + 覆盖层全开；mount 后重置时间计数器，
    // 使两组笔画时间戳序列完全一致（strokes 含绝对时间戳，深比较需要同一起点）
    const wB = mount(TianZiGeWriter, {
      props: {
        targetChar: '十',
        character: '十',
        showPinyin: true,
        enableAssessment: true,
        assessmentMode: 'full',
        showAssessmentOverlay: true,
      },
    })
    t = 1000
    drawStrokeNorm(wB, std[0].points)
    drawStrokeNorm(wB, std[1].points)
    const mB = exposed(wB).getMetrics()

    // v1 getMetrics 真实结构 = 4 字段（对质 v1 源码 getMetrics 返回对象）
    expect(Object.keys(mA).sort()).toEqual(['avgWriting', 'strokeCount', 'strokes', 'totalWriting'])
    // 开/关拼音与评分 metrics 完全一致（时间源固定后可深比较）
    expect(mB).toEqual(mA)
    expect(mB.strokeCount).toBe(2)
    expect(mB.strokes.length).toBe(2)
    // 评分开启不改变 change 事件契约（v1 事件照发）
    expect(wB.emitted('change')!.length).toBe(2)
  })

  it('导出结构：拼音层与评分覆盖层为独立 DOM，导出函数体不引用任何标注 DOM（像素级验证属人工项）', async () => {
    const w = mount(TianZiGeWriter, {
      props: {
        targetChar: '十',
        character: '十',
        showPinyin: true,
        enableAssessment: true,
        assessmentMode: 'full',
        showAssessmentOverlay: true,
      },
    })
    const std = getStandardStrokes('十')!
    // 书写颠倒序（先竖后横）→ perStroke 出现 order 诊断 → 覆盖层渲染；
    // 空笔迹时 status='undetermined'，覆盖层本就不渲染
    drawStrokeNorm(w, std[1].points)
    drawStrokeNorm(w, std[0].points)
    await (await import('vue')).nextTick()
    // 两个标注层都是独立 DOM 元素（不进入 Canvas 像素）
    expect(w.find('.pinyin-layer').exists()).toBe(true)
    expect(w.find('svg.assessment-overlay').exists()).toBe(true)
    expect(w.find('svg.assessment-overlay').findAll('polyline').length).toBeGreaterThan(0)

    // 静态结构断言：toDataURL/exportImage/exportStroke 函数体内不含拼音/覆盖层引用
    const sfc = readFileSync(resolve(process.cwd(), 'src/components/TianZiGeWriter.vue'), 'utf-8')
    const fnBodies = [
      extractFn(sfc, 'function toDataURL'),
      extractFn(sfc, 'function exportImage'),
      extractFn(sfc, 'function exportStroke'),
    ]
    for (const raw of fnBodies) {
      // 剥离注释后断言（注释中的说明文字不参与结构判断）
      const body = raw.replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '')
      // 三个导出函数都不引用拼音层/评分覆盖层（exportImage 委托 toDataURL）
      expect(body).not.toMatch(/pinyin/i)
      expect(body).not.toMatch(/assessment-overlay|overlayItems/i)
      // toDataURL/exportStroke 只从 strokes 画到临时 canvas，不读取任何 DOM 元素内容
      expect(body).not.toMatch(/querySelector|getElementById|getElementsByClassName/)
    }
    expect(extractFn(sfc, 'function toDataURL')).toContain('tempCanvas')
    expect(extractFn(sfc, 'function exportStroke')).toContain('tempCanvas')
  })
})

/** 从 SFC 文本提取从 fnMark 开始到下一个顶层 function 声明前的函数体 */
function extractFn(sfc: string, fnMark: string): string {
  const start = sfc.indexOf(fnMark)
  expect(start).toBeGreaterThan(-1)
  const next = sfc.indexOf('\nfunction ', start + 1)
  return sfc.slice(start, next === -1 ? sfc.length : next)
}

// ===================== 项 5：多字篇章 =====================
describe('验证计划·项5 多字篇章（你好世界）', () => {
  afterEach(() => clearExternalStrokes())

  it('你好世界 → 4 格，顺序一致', () => {
    const w = mount(CompositionWriter, { props: { text: '你好世界' } })
    expect(w.findAll('canvas').length).toBe(4)
    const session = exposed(w).getSession(false)
    expect(session.cells.length).toBe(4)
    expect(session.cells.map((c: any) => c.char)).toEqual(['你', '好', '世', '界'])
    expect(session.cells.every((c: any) => c.status === 'skipped')).toBe(true)
  })

  it('零串格：向格 0 与格 2 书写 → cellStroke 携带正确 index，其余格 strokeCount 恒为 0', () => {
    const w = mount(CompositionWriter, { props: { text: '你好世界' } })
    drawStrokeNorm(w, [{ x: 0.15, y: 0.5 }, { x: 0.85, y: 0.5 }], 0) // 格 0
    const idx0 = w.emitted<any[]>('cellStroke')!.map((e) => e[0].index)
    expect(idx0).toEqual([0])
    drawStrokeNorm(w, [{ x: 0.15, y: 0.5 }, { x: 0.85, y: 0.5 }], 2) // 格 2
    const idxAll = w.emitted<any[]>('cellStroke')!.map((e) => e[0].index)
    expect(idxAll).toEqual([0, 2]) // 无 index 1/3 的事件 = 零串格
    const session = exposed(w).getSession(false)
    expect(session.cells.map((c: any) => c.metrics.strokeCount)).toEqual([1, 0, 1, 0])
  })

  it('部分完成：写格 0/1 → 其余格标记 skipped，已写格 written', () => {
    const w = mount(CompositionWriter, { props: { text: '你好世界' } })
    drawStrokeNorm(w, [{ x: 0.15, y: 0.5 }, { x: 0.85, y: 0.5 }], 0)
    drawStrokeNorm(w, [{ x: 0.15, y: 0.5 }, { x: 0.85, y: 0.5 }], 1)
    const session = exposed(w).getSession(false)
    expect(session.cells.map((c: any) => c.status)).toEqual(['written', 'written', 'skipped', 'skipped'])
  })
})

// ===================== 项 6：AI 评分（十 横→竖 / 竖→横）=====================
describe('验证计划·项6 AI 评分（十 笔顺判定）', () => {
  afterEach(() => clearExternalStrokes())

  it('纯函数：十 横→竖（标准序）orderCorrect=true', () => {
    const std = getStandardStrokes('十')!
    const strokes = [mkStroke(std[0].points, 1000), mkStroke(std[1].points, 2000)]
    const r = assessStrokes({
      targetChar: '十',
      strokes,
      standard: std,
      bounds,
      mode: 'order',
      confidenceThreshold: 0.6,
    })
    expect(r.status).toBe('scored')
    expect(r.orderCorrect).toBe(true)
    expect(r.firstErrorStrokeIndex).toBeNull()
  })

  it('纯函数：十 竖→横（颠倒）orderCorrect=false 且 firstErrorStrokeIndex=0、perStroke[0]=order', () => {
    const std = getStandardStrokes('十')!
    const strokes = [mkStroke(std[1].points, 1000), mkStroke(std[0].points, 2000)]
    const r = assessStrokes({
      targetChar: '十',
      strokes,
      standard: std,
      bounds,
      mode: 'order',
      confidenceThreshold: 0.6,
    })
    expect(r.status).toBe('scored')
    expect(r.orderCorrect).toBe(false)
    expect(r.firstErrorStrokeIndex).toBe(0)
    expect(r.perStroke[0].diagnosis).toBe('order')
  })

  it('组件级：真实指针交互驱动，横→竖 orderCorrect=true；竖→横 firstErrorStrokeIndex=0', () => {
    const std = getStandardStrokes('十')!
    const wOk = mount(TianZiGeWriter, { props: { targetChar: '十', enableAssessment: true } })
    drawStrokeNorm(wOk, std[0].points)
    drawStrokeNorm(wOk, std[1].points)
    const evOk = wOk.emitted<AssessmentResult[]>('assessed')!
    const rOk = evOk[evOk.length - 1][0]
    expect(rOk.orderCorrect).toBe(true)
    expect(rOk.firstErrorStrokeIndex).toBeNull()

    const wBad = mount(TianZiGeWriter, { props: { targetChar: '十', enableAssessment: true } })
    drawStrokeNorm(wBad, std[1].points) // 先竖
    drawStrokeNorm(wBad, std[0].points) // 后横
    const evBad = wBad.emitted<AssessmentResult[]>('assessed')!
    const rBad = evBad[evBad.length - 1][0]
    expect(rBad.orderCorrect).toBe(false)
    expect(rBad.firstErrorStrokeIndex).toBe(0)
  })
})
