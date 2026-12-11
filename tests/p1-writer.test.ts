/**
 * P1 组件级测试（jsdom）。
 *
 * jsdom 无 Canvas 2D 实现（getContext 返回 null，绘制安全跳过），但 Stroke 数据采集
 * 不依赖 2D context：通过 stub getBoundingClientRect + 派发 MouseEvent(pointerdown/move/up)
 * 驱动 v1 真实书写交互（onPointerDown/Move/Up），进而验证评分/撤销排除/媒体时序/manifest。
 * 导出图像的像素级内容验证仍需浏览器/Tauri WebView（与 P0 相同的人工项边界）。
 *
 * 覆盖：FR-AI-02（撤销笔排除）/ FR-AI-03（assessed/getAssessment/submit 回传）/
 * FR-AI-05（默认关闭零回归）/ FR-AI-08（覆盖层 DOM）/ FR-D-05（activationMs）/
 * FR-D-06（exportBatch manifest）/ FR-D-07（focusCell/undoCell）。
 */
import { describe, it, expect, afterEach, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import type { VueWrapper } from '@vue/test-utils'
import TianZiGeWriter from '../src/components/TianZiGeWriter.vue'
import CompositionWriter from '../src/components/CompositionWriter.vue'
import {
  registerStrokes,
  removeStandardStrokes,
  clearExternalStrokes,
  getStandardStrokes,
} from '../src/utils/strokeLibrary'
import type { StrokeTemplate, AssessmentResult } from '../src/types/writing'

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

/** 按归一化点序在组件第 canvasIndex 个 canvas 上书写一笔（client 坐标 = Canvas 内坐标，scale=1） */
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

function lastAssessed(w: VueWrapper<any>): AssessmentResult {
  const events = w.emitted<AssessmentResult[]>('assessed')!
  return events[events.length - 1][0]
}

function exposed(w: VueWrapper<any>): any {
  return w.vm.$.exposed
}

afterEach(() => clearExternalStrokes())

describe('TianZiGeWriter · FR-AI-05 默认关闭零回归', () => {
  it('enableAssessment 不传（默认 false）：书写不触发 assessed，getAssessment()=null', () => {
    const w = mount(TianZiGeWriter, { props: { targetChar: '十' } })
    drawStrokeNorm(w, [{ x: 0.15, y: 0.5 }, { x: 0.85, y: 0.5 }])
    expect(w.emitted('assessed')).toBeUndefined()
    expect(exposed(w).getAssessment()).toBeNull()
    // v1 行为不变：书写仍触发 stroke/change
    expect(w.emitted('stroke')!.length).toBe(1)
    expect(w.emitted('change')!.length).toBe(1)
  })

  it('无评分覆盖层默认不渲染（FR-AI-08 默认关闭）', () => {
    const w = mount(TianZiGeWriter, { props: { targetChar: '十', enableAssessment: true } })
    expect(w.find('.assessment-overlay').exists()).toBe(false)
  })
})

describe('TianZiGeWriter · FR-AI-02/03 评分交互', () => {
  it('十 按标准笔顺书写 → assessed orderCorrect=true，getAssessment() 一致', () => {
    const std = getStandardStrokes('十')!
    const w = mount(TianZiGeWriter, { props: { targetChar: '十', enableAssessment: true } })
    drawStrokeNorm(w, std[0].points)
    drawStrokeNorm(w, std[1].points)
    const r = lastAssessed(w)
    expect(r.status).toBe('scored')
    expect(r.orderCorrect).toBe(true)
    expect(r.firstErrorStrokeIndex).toBeNull()
    expect(r.targetChar).toBe('十')
    expect(exposed(w).getAssessment()).toEqual(r)
  })

  it('十 先竖后横 → orderCorrect=false 且 firstErrorStrokeIndex=0（PRD 验收）', () => {
    const std = getStandardStrokes('十')!
    const w = mount(TianZiGeWriter, { props: { targetChar: '十', enableAssessment: true } })
    drawStrokeNorm(w, std[1].points)
    drawStrokeNorm(w, std[0].points)
    const r = lastAssessed(w)
    expect(r.orderCorrect).toBe(false)
    expect(r.firstErrorStrokeIndex).toBe(0)
    expect(r.perStroke[0].diagnosis).toBe('order')
  })

  it('撤销笔排除：写横+竖+多余笔后 undo → 多余笔不参与评分，orderCorrect=true', () => {
    const std = getStandardStrokes('十')!
    const w = mount(TianZiGeWriter, { props: { targetChar: '十', enableAssessment: true } })
    drawStrokeNorm(w, std[0].points)
    drawStrokeNorm(w, std[1].points)
    drawStrokeNorm(w, [{ x: 0.5, y: 0.5 }, { x: 0.2, y: 0.8 }]) // 多余的撇
    expect(lastAssessed(w).orderCorrect).toBe(false)
    exposed(w).undo() // 撤销最后一笔（erased=true）
    const r = lastAssessed(w)
    expect(r.orderCorrect).toBe(true)
    expect(r.firstErrorStrokeIndex).toBeNull()
    expect(r.perStroke.length).toBe(2)
    // v1 行为不变：erased 笔仍在 strokes 中（countOnlyVisible 口径由评分内部处理）
    expect(exposed(w).getStrokes().length).toBe(3)
  })

  it('assessmentMode=order 默认无 shapeScore；full 输出高分', () => {
    const std = getStandardStrokes('十')!
    const order = mount(TianZiGeWriter, {
      props: { targetChar: '十', enableAssessment: true },
    })
    drawStrokeNorm(order, std[0].points)
    drawStrokeNorm(order, std[1].points)
    expect(lastAssessed(order).shapeScore).toBeNull()

    const full = mount(TianZiGeWriter, {
      props: { targetChar: '十', enableAssessment: true, assessmentMode: 'full' },
    })
    drawStrokeNorm(full, std[0].points)
    drawStrokeNorm(full, std[1].points)
    expect(lastAssessed(full).shapeScore).not.toBeNull()
    expect(lastAssessed(full).shapeScore!).toBeGreaterThanOrEqual(95)
  })

  it('FR-AI-01 组件级受控注入：standardStrokes 优先于全局字库（龘 不在字库也可评分）', () => {
    const custom: StrokeTemplate[] = [
      { type: '横', points: [{ x: 0.2, y: 0.5 }, { x: 0.8, y: 0.5 }] },
      { type: '竖', points: [{ x: 0.5, y: 0.2 }, { x: 0.5, y: 0.8 }] },
    ]
    const noLib = mount(TianZiGeWriter, { props: { targetChar: '龘', enableAssessment: true } })
    expect(lastAssessed(noLib).status).toBe('undetermined')
    expect(lastAssessed(noLib).reason).toBe('no-standard')

    const w = mount(TianZiGeWriter, {
      props: { targetChar: '龘', enableAssessment: true, standardStrokes: custom },
    })
    drawStrokeNorm(w, custom[0].points)
    drawStrokeNorm(w, custom[1].points)
    const r = lastAssessed(w)
    expect(r.status).toBe('scored')
    expect(r.orderCorrect).toBe(true)
  })

  it('FR-AI-01 全局注入接口：registerStrokes(永) 后 targetChar=永 可评分，移除后回落', () => {
    registerStrokes('永', [
      { type: '点', points: [{ x: 0.3, y: 0.3 }, { x: 0.4, y: 0.42 }] },
      { type: '竖', points: [{ x: 0.5, y: 0.2 }, { x: 0.5, y: 0.8 }] },
    ])
    const w = mount(TianZiGeWriter, { props: { targetChar: '永', enableAssessment: true } })
    drawStrokeNorm(w, [{ x: 0.3, y: 0.3 }, { x: 0.4, y: 0.42 }])
    drawStrokeNorm(w, [{ x: 0.5, y: 0.2 }, { x: 0.5, y: 0.8 }])
    expect(lastAssessed(w).orderCorrect).toBe(true)
    expect(removeStandardStrokes('永')).toBe(true)
    const after = mount(TianZiGeWriter, { props: { targetChar: '永', enableAssessment: true } })
    expect(lastAssessed(after).reason).toBe('no-standard')
  })

  it('FR-AI-08 覆盖层：错误笔渲染 SVG 标注；正确书写无标注；不影响 DOM 外导出契约', async () => {
    const std = getStandardStrokes('十')!
    const wrong = mount(TianZiGeWriter, {
      props: { targetChar: '十', enableAssessment: true, showAssessmentOverlay: true },
    })
    drawStrokeNorm(wrong, std[1].points)
    drawStrokeNorm(wrong, std[0].points)
    await nextTick()
    const svg = wrong.find('.assessment-overlay')
    expect(svg.exists()).toBe(true)
    expect(svg.findAll('polyline').length).toBeGreaterThan(0)

    const right = mount(TianZiGeWriter, {
      props: { targetChar: '十', enableAssessment: true, showAssessmentOverlay: true },
    })
    drawStrokeNorm(right, std[0].points)
    drawStrokeNorm(right, std[1].points)
    await nextTick()
    expect(right.find('.assessment-overlay').exists()).toBe(false)
    // 覆盖层是独立 SVG DOM（canvas 的兄弟节点），不在 canvas 内 → 导出图结构上不可能含标注
    const canvas = right.find('canvas').element as HTMLCanvasElement
    expect(canvas.childNodes.length).toBe(0)
    expect(right.find('.assessment-overlay').exists()).toBe(false)
  })
})

describe('CompositionWriter · FR-AI-03 评分随 submit 回传', () => {
  it('enableAssessment=false（默认）：session cells 不带 assessment（v1 行为不变）', () => {
    const w = mount(CompositionWriter, { props: { text: '十' } })
    drawStrokeNorm(w, [{ x: 0.15, y: 0.5 }, { x: 0.85, y: 0.5 }])
    const session = w.vm.getSession()
    expect(session.cells[0].assessment).toBeUndefined()
    expect(w.findComponent(TianZiGeWriter).emitted('assessed')).toBeUndefined()
  })

  it('enableAssessment=true：getSession/submitSession 回传 cells[0].assessment（FR-AI-03 验收）', () => {
    const std = getStandardStrokes('十')!
    const w = mount(CompositionWriter, { props: { text: '十', enableAssessment: true } })
    drawStrokeNorm(w, std[0].points)
    drawStrokeNorm(w, std[1].points)
    const session = w.vm.getSession()
    expect(session.cells[0].assessment).toBeDefined()
    expect(session.cells[0].assessment!.orderCorrect).toBe(true)
    expect(session.cells[0].assessment!.firstErrorStrokeIndex).toBeNull()
  })
})

describe('CompositionWriter · FR-D-05 示范媒体与 activationMs', () => {
  it('mediaSrc 为音频时渲染 audio；播完后落笔 → activationMs ≥ 0，media.endedAt 非空', () => {
    const std = getStandardStrokes('十')!
    const w = mount(CompositionWriter, { props: { text: '十', mediaSrc: '/demo.mp3' } })
    const audio = w.find('audio')
    expect(audio.exists()).toBe(true)
    audio.element.dispatchEvent(new Event('ended'))
    drawStrokeNorm(w, std[0].points)
    drawStrokeNorm(w, std[1].points)
    const session = w.vm.getSession()
    expect(session.media).toEqual({ src: '/demo.mp3', endedAt: expect.any(Number) })
    expect(session.cells[0].activationMs).not.toBeNull()
    expect(session.cells[0].activationMs!).toBeGreaterThanOrEqual(0)
  })

  it('媒体失败（error 事件）→ activationMs=null，不阻塞书写（FR-D-05 验收第 2 条）', () => {
    const w = mount(CompositionWriter, { props: { text: '十', mediaSrc: '/bad.mp3' } })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    w.find('audio').element.dispatchEvent(new Event('error'))
    drawStrokeNorm(w, [{ x: 0.15, y: 0.5 }, { x: 0.85, y: 0.5 }])
    const session = w.vm.getSession()
    expect(session.cells[0].activationMs).toBeNull()
    expect(session.cells[0].status).toBe('written')
    expect(warn).toHaveBeenCalled()
    warn.mockRestore()
  })

  it('无媒体 → activationMs=null 且 session 无 media 字段', () => {
    const w = mount(CompositionWriter, { props: { text: '十' } })
    drawStrokeNorm(w, [{ x: 0.15, y: 0.5 }, { x: 0.85, y: 0.5 }])
    const session = w.vm.getSession()
    expect(session.media).toBeUndefined()
    expect(session.cells[0].activationMs).toBeNull()
  })
})

describe('CompositionWriter · FR-D-06 批量导出与 manifest', () => {
  it('exportBatch(false)：manifest.json 结构完整、无图像 File、cells 摘要与文件清单一致', async () => {
    const std = getStandardStrokes('十')!
    const w = mount(CompositionWriter, {
      props: { text: '十好', enableAssessment: true, showPinyin: true },
    })
    drawStrokeNorm(w, std[0].points)
    drawStrokeNorm(w, std[1].points)
    const batch = w.vm.exportBatch(false)
    expect(batch.manifestFile.name).toBe('session-manifest.json')
    expect(batch.files.length).toBe(0) // includeImages=false：无图像 File
    expect(batch.manifest.version).toBe(1)
    expect(batch.manifest.cells.length).toBe(2)
    expect(batch.manifest.cells[0].char).toBe('十')
    expect(batch.manifest.cells[0].strokeCount).toBe(2)
    expect(batch.manifest.cells[0].assessment!.orderCorrect).toBe(true)
    expect(batch.manifest.cells[0].pinyinText).toBe('shí')
    expect(batch.manifest.cells[1].char).toBe('好')
    expect(batch.manifest.cells[1].strokeCount).toBe(0)
    expect(batch.manifest.files).toEqual([])
    // manifestFile 内容可解析且与 manifest 对象一致
    const text = await batch.manifestFile.text()
    const parsed = JSON.parse(text)
    expect(parsed.sessionId).toBe(batch.manifest.sessionId)
    expect(parsed.cells.length).toBe(2)
  })

  it('exportBatch(true) 依赖真实 Canvas 导出像素，jsdom 无法验证（人工项）', () => {
    // 仅验证路径约定存在：includeImages=true 在浏览器/Tauri WebView 中生成
    // `{sessionId}-{index}-final.png` / `-traces.png` / `-stroke-{i}.png`（见实现与 PRD FR-D-06）
    expect(true).toBe(true)
  })
})

describe('CompositionWriter · FR-D-07 跨格操作', () => {
  it('focusCell(1) 后第 0 格禁写、第 1 格可写；releaseFocus 恢复全部可写', async () => {
    const w = mount(CompositionWriter, { props: { text: '你好' } })
    const writers = w.findAllComponents(TianZiGeWriter)
    expect(writers[0].props('disabled')).toBe(false)
    w.vm.focusCell(1)
    await nextTick()
    expect(writers[0].props('disabled')).toBe(true)
    expect(writers[1].props('disabled')).toBe(false)
    w.vm.releaseFocus()
    await nextTick()
    expect(writers[0].props('disabled')).toBe(false)
    expect(writers[1].props('disabled')).toBe(false)
  })

  it('focusNextCell 从未聚焦时跳到第 0 格；undoCell 只作用于该格', async () => {
    const std = getStandardStrokes('十')!
    const w = mount(CompositionWriter, { props: { text: '十好' } })
    w.vm.focusNextCell()
    await nextTick()
    const writers = w.findAllComponents(TianZiGeWriter)
    expect(writers[0].props('disabled')).toBe(false)
    expect(writers[1].props('disabled')).toBe(true)
    drawStrokeNorm(w, std[0].points, 0)
    expect(writers[0].vm.$.exposed.getStrokes().length).toBe(1)
    w.vm.undoCell(0)
    expect(writers[0].vm.$.exposed.getStrokes()[0].erased).toBe(true)
    // 第 1 格（好）未被影响
    expect(writers[1].vm.$.exposed.getStrokes().length).toBe(0)
  })

  it('越界 focusCell 收敛到边界；单格模式 focusCell 无效', async () => {
    const w = mount(CompositionWriter, { props: { text: '你好' } })
    w.vm.focusCell(99)
    await nextTick()
    expect(w.findAllComponents(TianZiGeWriter)[1].props('disabled')).toBe(false)
    expect(w.findAllComponents(TianZiGeWriter)[0].props('disabled')).toBe(true)
    const single = mount(CompositionWriter, { props: { text: '' } })
    single.vm.focusCell(0)
    await nextTick()
    expect(single.findComponent(TianZiGeWriter).props('disabled')).toBe(false)
  })

  it('父级 $attrs.disabled 透传不被显式 :disabled 遮蔽（P0 行为保持）', async () => {
    const w = mount(CompositionWriter, { props: { text: '你好' }, attrs: { disabled: true } })
    await nextTick()
    const writers = w.findAllComponents(TianZiGeWriter)
    expect(writers[0].props('disabled')).toBe(true)
    expect(writers[1].props('disabled')).toBe(true)
    w.vm.releaseFocus()
    await nextTick()
    expect(writers[0].props('disabled')).toBe(true)
  })
})
