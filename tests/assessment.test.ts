/**
 * P1 评分核心测试（纯函数 + 字库，无 DOM）。
 * 对齐 PRD-v2-AI笔迹评分与笔画顺序判定 附录 A 验收用例表：
 * 正确笔顺 / 颠倒笔顺 / 方向错误 / 笔画不足 / 撤销笔 / 字库缺失 / 尺寸无关。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import {
  getStandardStrokes,
  hasStandardStrokes,
  registerStrokes,
  registerStrokeLibrary,
  removeStandardStrokes,
  clearExternalStrokes,
  getBuiltinChars,
  getStrokeLibrarySize,
} from '../src/utils/strokeLibrary'
import {
  assessStrokes,
  normalizePoints,
  resamplePolyline,
  strokeSimilarity,
  STROKE_MATCH_THRESHOLD,
} from '../src/utils/strokeAssessment'
import type { Stroke, StrokeTemplate, Point } from '../src/types/writing'

// 归一化 → Canvas 坐标基准（gridSize=420, padding=20，与 v1 默认一致）
const B = { x: 20, y: 20, width: 420, height: 420 }

function mkStroke(points: Point[], id = 1, erased = false): Stroke {
  const t0 = performance.now()
  return { id, points, startTime: t0, endTime: t0 + 100, erased }
}

/** 把字库模板的归一化点映射回 Canvas 坐标（模拟用户按标准轨迹书写） */
function fromNorm(tpl: StrokeTemplate, bounds = B): Point[] {
  return tpl.points.map((p) => ({
    x: bounds.x + p.x * bounds.width,
    y: bounds.y + p.y * bounds.height,
  }))
}

function assess(
  targetChar: string,
  strokes: Stroke[],
  opts: Partial<Parameters<typeof assessStrokes>[0]> = {},
) {
  return assessStrokes({
    targetChar,
    strokes,
    standard: getStandardStrokes(targetChar),
    bounds: B,
    mode: 'order',
    confidenceThreshold: 0.6,
    ...opts,
  })
}

describe('FR-AI-01 标准笔画序列字库', () => {
  beforeEach(() => clearExternalStrokes())

  it('内置常用字查询：十 → [横, 竖]，好 → 6 笔（验收第 1 条：非空序列）', () => {
    const shi = getStandardStrokes('十')
    expect(shi).not.toBeNull()
    expect(shi!.map((s) => s.type)).toEqual(['横', '竖'])
    expect(getStandardStrokes('好')!.length).toBe(6)
    expect(getStandardStrokes('田')!.length).toBe(5)
  })

  it('字库无此字返回 null 而非异常（验收第 2 条）', () => {
    expect(getStandardStrokes('龘')).toBeNull()
    expect(hasStandardStrokes('龘')).toBe(false)
    expect(hasStandardStrokes('十')).toBe(true)
    expect(getBuiltinChars().length).toBeGreaterThanOrEqual(30)
    expect(getStrokeLibrarySize()).toBeGreaterThanOrEqual(30)
  })

  it('外部注入：registerStrokes 注入「龘」后可查，removeStandardStrokes 后回落 null', () => {
    expect(getStandardStrokes('龘')).toBeNull()
    registerStrokes('龘', [{ type: '横', points: [{ x: 0.2, y: 0.5 }, { x: 0.8, y: 0.5 }] }])
    expect(getStandardStrokes('龘')!.length).toBe(1)
    expect(removeStandardStrokes('龘')).toBe(true)
    expect(getStandardStrokes('龘')).toBeNull()
  })

  it('外部注入覆盖内置（教材笔顺差异裁决入口）+ registerStrokeLibrary 批量计数', () => {
    registerStrokes('一', [{ type: '竖', points: [{ x: 0.5, y: 0.2 }, { x: 0.5, y: 0.8 }] }])
    expect(getStandardStrokes('一')![0].type).toBe('竖')
    const n = registerStrokeLibrary({
      甲: [{ type: '横', points: [{ x: 0.2, y: 0.5 }, { x: 0.8, y: 0.5 }] }],
      乙: [{ type: '竖', points: [{ x: 0.5, y: 0.2 }, { x: 0.5, y: 0.8 }] }],
    })
    expect(n).toBe(2)
    clearExternalStrokes()
    expect(getStandardStrokes('一')![0].type).toBe('横')
  })

  it('无效注入（空序列）被忽略并告警，不进入字库', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    registerStrokes('丙', [])
    expect(getStandardStrokes('丙')).toBeNull()
    expect(warn).toHaveBeenCalled()
    warn.mockRestore()
  })
})

describe('FR-AI-02 笔画顺序判定（附录 A 验收用例）', () => {
  beforeEach(() => clearExternalStrokes())

  it('正确笔顺：十 横→竖 → orderCorrect=true', () => {
    const std = getStandardStrokes('十')!
    const r = assess('十', [mkStroke(fromNorm(std[0]), 1), mkStroke(fromNorm(std[1]), 2)])
    expect(r.status).toBe('scored')
    expect(r.orderCorrect).toBe(true)
    expect(r.firstErrorStrokeIndex).toBeNull()
    expect(r.confidence).toBeGreaterThanOrEqual(0.6)
    expect(r.perStroke.map((p) => p.diagnosis)).toEqual(['ok', 'ok'])
    expect(r.reason).toBeNull()
  })

  it('颠倒笔顺：十 竖→横 → orderCorrect=false 且 firstErrorStrokeIndex=0', () => {
    const std = getStandardStrokes('十')!
    const r = assess('十', [mkStroke(fromNorm(std[1]), 1), mkStroke(fromNorm(std[0]), 2)])
    expect(r.orderCorrect).toBe(false)
    expect(r.firstErrorStrokeIndex).toBe(0)
    // 颠倒笔在标准序列后段找到同形笔 → 诊断 order（FR-AI-07），不因字形相似判 ok
    expect(r.perStroke[0].diagnosis).toBe('order')
    expect(r.perStroke.some((p) => p.diagnosis === 'missing')).toBe(true)
  })

  it('撤销笔排除：erased=true 不参与序列比对（验收第 3 条）', () => {
    const std = getStandardStrokes('十')!
    const strokes = [
      mkStroke(fromNorm(std[0]), 1),
      mkStroke(fromNorm(std[1]), 2),
      mkStroke([{ x: 250, y: 230 }, { x: 120, y: 340 }], 3, true), // 写错后撤销的一笔
    ]
    const r = assess('十', strokes)
    expect(r.orderCorrect).toBe(true)
    expect(r.firstErrorStrokeIndex).toBeNull()
    expect(r.perStroke.length).toBe(2)
  })

  it('方向反：十 第二笔反向书写 → diagnosis=direction（FR-AI-07 验收）', () => {
    const std = getStandardStrokes('十')!
    const reversed: Point[] = [...fromNorm(std[1])].reverse()
    const r = assess('十', [mkStroke(fromNorm(std[0]), 1), mkStroke(reversed, 2)])
    expect(r.orderCorrect).toBe(false)
    expect(r.perStroke[1].diagnosis).toBe('direction')
  })

  it('笔画不足：十 只写横 → 缺笔结论、不评形态（PRD 边界场景）', () => {
    const std = getStandardStrokes('十')!
    const r = assess('十', [mkStroke(fromNorm(std[0]), 1)])
    expect(r.orderCorrect).toBe(false)
    expect(r.firstErrorStrokeIndex).toBeNull() // 无写错的笔，只是缺笔
    const missing = r.perStroke.find((p) => p.diagnosis === 'missing')
    expect(missing?.index).toBe(1)
    expect(r.confidence).toBeCloseTo(0.75, 5)
    // full 模式下缺笔不评形态
    const full = assess('十', [mkStroke(fromNorm(std[0]), 1)], { mode: 'full' })
    expect(full.shapeScore).toBeNull()
  })

  it('多笔：三 写 4 笔 → firstErrorStrokeIndex=3，diagnosis=extra', () => {
    const std = getStandardStrokes('三')!
    const strokes = std.map((t, i) => mkStroke(fromNorm(t), i + 1))
    strokes.push(mkStroke([{ x: 230, y: 80 }, { x: 230, y: 360 }], 9))
    const r = assess('三', strokes)
    expect(r.orderCorrect).toBe(false)
    expect(r.firstErrorStrokeIndex).toBe(3)
    expect(r.perStroke[3].diagnosis).toBe('extra')
  })

  it('轨迹异常稀疏（单点笔）→ status=undetermined 不给确定性结论（FR-AI-09）', () => {
    const std = getStandardStrokes('十')!
    const r = assess('十', [mkStroke(fromNorm(std[0]), 1), mkStroke([{ x: 230, y: 83 }], 2)])
    expect(r.status).toBe('undetermined')
    expect(r.orderCorrect).toBeNull()
    expect(r.firstErrorStrokeIndex).toBeNull()
    expect(r.confidence).toBeLessThan(0.6)
    expect(r.reason).toBe('sparse-stroke')
  })

  it('字库缺失 → undetermined、confidence=0、不崩溃（FR-AI-01 验收第 2 条 / FR-AI-09）', () => {
    const r = assess('龘', [mkStroke([{ x: 100, y: 100 }, { x: 300, y: 300 }], 1)])
    expect(r.status).toBe('undetermined')
    expect(r.confidence).toBe(0)
    expect(r.orderCorrect).toBeNull()
    expect(r.reason).toBe('no-standard')
    expect(r.targetChar).toBe('龘')
  })

  it('未书写 → undetermined、reason=empty', () => {
    const r = assess('十', [])
    expect(r.status).toBe('undetermined')
    expect(r.reason).toBe('empty')
    expect(r.perStroke).toEqual([])
  })
})

describe('FR-AI-06 字形相似度（shapeScore 0–100）', () => {
  beforeEach(() => clearExternalStrokes())

  it("mode='order' 恒不输出 shapeScore；mode='full' 正确书写接近满分", () => {
    const std = getStandardStrokes('十')!
    const strokes = [mkStroke(fromNorm(std[0]), 1), mkStroke(fromNorm(std[1]), 2)]
    expect(assess('十', strokes, { mode: 'order' }).shapeScore).toBeNull()
    const full = assess('十', strokes, { mode: 'full' })
    expect(full.shapeScore).not.toBeNull()
    expect(full.shapeScore!).toBeGreaterThanOrEqual(95)
  })

  it('尺寸无关：同一归一化轨迹在 gridSize 420 与 600 下 shapeScore 完全一致（验收第 1 条）', () => {
    const std = getStandardStrokes('十')!
    const small = { x: 20, y: 20, width: 420, height: 420 }
    const large = { x: 15, y: 15, width: 600, height: 600 }
    const mk = (bounds: typeof small) =>
      [mkStroke(fromNorm(std[0], bounds), 1), mkStroke(fromNorm(std[1], bounds), 2)]
    const a = assessStrokes({ targetChar: '十', strokes: mk(small), standard: std, bounds: small, mode: 'full', confidenceThreshold: 0.6 })
    const b = assessStrokes({ targetChar: '十', strokes: mk(large), standard: std, bounds: large, mode: 'full', confidenceThreshold: 0.6 })
    expect(a.shapeScore).toBe(b.shapeScore)
    expect(a.orderCorrect).toBe(b.orderCorrect)
  })

  it('笔顺错误但形状接近 → shapeScore 上限受约束（验收第 2 条：不判为优秀）', () => {
    const std = getStandardStrokes('十')!
    // 完全同形但顺序颠倒
    const strokes = [mkStroke(fromNorm(std[1]), 1), mkStroke(fromNorm(std[0]), 2)]
    const r = assess('十', strokes, { mode: 'full' })
    expect(r.orderCorrect).toBe(false)
    expect(r.shapeScore!).toBeLessThanOrEqual(60)
  })

  it('相似度区分横竖：十字交叉的横与竖相似度低于匹配门槛（不宽松匹配）', () => {
    const h: Point[] = [{ x: 0.15, y: 0.5 }, { x: 0.85, y: 0.5 }]
    const v: Point[] = [{ x: 0.5, y: 0.15 }, { x: 0.5, y: 0.85 }]
    expect(strokeSimilarity(h, v)).toBeLessThan(STROKE_MATCH_THRESHOLD)
    expect(strokeSimilarity(h, h)).toBe(1)
    // 平行横（相距 0.42）不匹配 → 二的两横交换可判
    const h2: Point[] = [{ x: 0.15, y: 0.92 }, { x: 0.85, y: 0.92 }]
    expect(strokeSimilarity(h, h2)).toBeLessThan(STROKE_MATCH_THRESHOLD)
  })
})

describe('几何工具（TC-AI-01 归一化）', () => {
  it('normalizePoints：相对田字格书写区归一化，与 gridSize/padding 无关', () => {
    const a = normalizePoints([{ x: 70, y: 230 }], { x: 20, y: 20, width: 420, height: 420 })
    expect(a[0].x).toBeCloseTo(0.1190476, 6)
    expect(a[0].y).toBeCloseTo(0.5, 6)
    const b = normalizePoints([{ x: 70, y: 230 }], { x: 20, y: 20, width: 840, height: 840 })
    expect(b[0].x).toBeCloseTo(0.0595238, 6)
  })

  it('resamplePolyline：等距重采样保留首尾点', () => {
    const line = resamplePolyline([{ x: 0, y: 0 }, { x: 1, y: 0 }], 16)
    expect(line.length).toBe(16)
    expect(line[0].x).toBe(0)
    expect(line[15].x).toBe(1)
    // 等距：相邻点间距一致
    const gaps = line.slice(1).map((p, i) => p.x - line[i].x)
    for (const g of gaps) expect(g).toBeCloseTo(1 / 15, 6)
    // 退化输入：单点/零长原样返回
    expect(resamplePolyline([{ x: 1, y: 2 }], 8).length).toBe(1)
  })
})
