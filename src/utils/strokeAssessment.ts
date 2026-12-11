/**
 * 本地笔迹评分核心（FR-AI-02/04/06/07/09）——纯函数、零 DOM 依赖、零网络请求（FR-AI-04）。
 *
 * 判定口径（FR-AI-02）：
 * - 输入全量 strokes（含撤销笔），函数内部过滤 erased=true —— 撤销笔排除的唯一实现点，
 *   与 countOnlyVisible 口径一致；firstErrorStrokeIndex 均为「可见笔」序号（0 基）。
 * - 比对同时考虑笔数与起笔位置 / 方向：相似度 = 位置形状项（归一化绝对坐标，
 *   平移不占便宜）× 0.65 + 方向项 × 0.35，不做「形状相似就算对」的宽松匹配。
 * - 笔顺颠倒但字形接近：DP 匹配按单调对齐回溯，颠倒笔配到错误序号 → orderCorrect=false，
 *   不因字形相似给高分（FR-AI-06 验收第 2 条）；shapeScore 上限 60（不判为优秀）。
 *
 * 相似度（FR-AI-06，TC-AI-01）：
 * - 坐标先归一化到田字格书写区 [0,1]²，与 gridSize / padding / DPI 无关；
 * - 每笔按弧长等距重采样 RESAMPLE_POINTS 点，取双向平均最近点距离（modified Hausdorff）；
 * - shapeSim = clamp01(1 - dist / SHAPE_D0)；dirSim = max(0, cosθ)²（θ 为首→尾方向夹角）。
 *
 * 已知几何局限：同形近距笔画（如「三」「王」内部的平行等形横）交换顺序不可判——
 * 相似度无法区分两笔谁先谁后，此时按恒等映射判「正确」。此为纯坐标匹配的固有边界，
 * 教材级裁决需外部注入更细的分区模板（strokeLibrary.registerStrokes）。
 *
 * 置信度（FR-AI-09）：无字库数据 / 未书写 → confidence 0；每个「点数不足」笔 −0.45；
 * 笔数不匹配 −0.25；低于 assessmentThreshold（默认 0.6）→ status='undetermined'，
 * 不给出确定性结论（orderCorrect / firstErrorStrokeIndex / shapeScore 置 null）。
 */

import type { Point, Stroke, StrokeTemplate, StrokeAssessment, AssessmentResult } from '../types/writing'

/** 田字格书写区（Canvas 内坐标），归一化基准 */
export interface NormalizedBounds {
  x: number
  y: number
  width: number
  height: number
}

export interface AssessInput {
  /** 评分对象范字 */
  targetChar: string
  /** 全量笔画（含撤销笔；函数内部过滤 erased —— FR-AI-02 撤销笔排除） */
  strokes: Stroke[]
  /** 标准笔画序列；null = 字库无此字（FR-AI-01「无数据」标记） */
  standard: StrokeTemplate[] | null
  /** 田字格书写区（Canvas 内坐标） */
  bounds: NormalizedBounds
  /** 'order' 只判笔顺（shapeScore=null）；'full' 含字形相似度（PRD 7.4 assessmentMode） */
  mode: 'order' | 'full'
  /** 置信度阈值（默认 0.6，低于则 undetermined） */
  confidenceThreshold: number
}

/** 每笔重采样点数（弧长等距） */
export const RESAMPLE_POINTS = 16
/** 形状相似度归一距离：dist ≥ SHAPE_D0 → shapeSim=0 */
export const SHAPE_D0 = 0.4
/** 两笔视为「同一笔」的相似度门槛（DP 对齐门槛） */
export const STROKE_MATCH_THRESHOLD = 0.5
/** 该笔与期望标准笔相似度 ≥ 此值才算 'ok'，否则 'position' */
export const OK_SHAPE_SIMILARITY = 0.75
/** 方向判定：cosθ < 此值视为方向相反（FR-AI-07 'direction'） */
export const DIRECTION_COS_LIMIT = -0.5
/** 笔顺错误时 shapeScore 上限（不判为优秀，FR-AI-06） */
export const SHAPE_SCORE_CAP_ON_ORDER_ERROR = 60
/** 每个「点数不足」笔对置信度的扣减 */
export const SPARSE_STROKE_CONFIDENCE_PENALTY = 0.45
/** 笔数不匹配对置信度的扣减 */
export const COUNT_MISMATCH_CONFIDENCE_PENALTY = 0.25

/** 坐标归一化（TC-AI-01）：Canvas 内坐标 → 田字格书写区 [0,1]² */
export function normalizePoints(
  points: Point[],
  bounds: NormalizedBounds,
): Point[] {
  const { x, y, width, height } = bounds
  return points.map((p) => ({ x: (p.x - x) / width, y: (p.y - y) / height }))
}

/** 折线总长（归一化坐标系） */
function polylineLength(points: Point[]): number {
  let len = 0
  for (let i = 1; i < points.length; i++) {
    len += Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y)
  }
  return len
}

/** 按弧长等距重采样为 n 点（保留首尾点；n<2 或点数<2 时原样返回） */
export function resamplePolyline(points: Point[], n = RESAMPLE_POINTS): Point[] {
  if (points.length < 2 || n < 2) return points
  const total = polylineLength(points)
  if (total <= 0) return points
  const out: Point[] = [{ x: points[0].x, y: points[0].y }]
  let seg = 1
  let acc = 0
  for (let k = 1; k < n; k++) {
    const target = (total * k) / (n - 1)
    while (seg < points.length) {
      const dx = points[seg].x - points[seg - 1].x
      const dy = points[seg].y - points[seg - 1].y
      const segLen = Math.hypot(dx, dy)
      if (acc + segLen >= target - 1e-12 || seg === points.length - 1) {
        const t = segLen === 0 ? 0 : (target - acc) / segLen
        out.push({
          x: points[seg - 1].x + dx * Math.min(1, Math.max(0, t)),
          y: points[seg - 1].y + dy * Math.min(1, Math.max(0, t)),
        })
        break
      }
      acc += segLen
      seg += 1
    }
  }
  // 保证末点为原始末点（浮点累计误差兜底）
  out[n - 1] = { x: points[points.length - 1].x, y: points[points.length - 1].y }
  return out
}

/** 双向平均最近点距离（modified Hausdorff，归一化坐标） */
export function shapeDistance(a: Point[], b: Point[]): number {
  const ra = resamplePolyline(a)
  const rb = resamplePolyline(b)
  const meanNearest = (from: Point[], to: Point[]): number => {
    let sum = 0
    for (const p of from) {
      let best = Infinity
      for (const q of to) {
        const d = Math.hypot(p.x - q.x, p.y - q.y)
        if (d < best) best = d
      }
      sum += best
    }
    return from.length ? sum / from.length : 0
  }
  return (meanNearest(ra, rb) + meanNearest(rb, ra)) / 2
}

/** 两笔首→尾方向向量的夹角余弦（归一化坐标） */
export function directionCos(a: Point[], b: Point[]): number {
  if (a.length < 2 || b.length < 2) return 0
  const ax = a[a.length - 1].x - a[0].x
  const ay = a[a.length - 1].y - a[0].y
  const bx = b[b.length - 1].x - b[0].x
  const by = b[b.length - 1].y - b[0].y
  const la = Math.hypot(ax, ay)
  const lb = Math.hypot(bx, by)
  if (la === 0 || lb === 0) return 0
  return (ax * bx + ay * by) / (la * lb)
}

/** 两笔综合相似度 ∈ [0,1]：0.65 × 位置形状 + 0.35 × 方向（FR-AI-02 判定口径） */
export function strokeSimilarity(a: Point[], b: Point[]): number {
  const shapeSim = Math.min(1, Math.max(0, 1 - shapeDistance(a, b) / SHAPE_D0))
  const cos = directionCos(a, b)
  const dirSim = Math.max(0, cos) * Math.max(0, cos)
  return Math.min(1, Math.max(0, 0.65 * shapeSim + 0.35 * dirSim))
}

interface StrokeMatch {
  user: number
  std: number
  score: number
}

/**
 * 单调对齐 DP：把用户有效笔与标准笔做保持顺序的最大得分匹配。
 * 只允许相似度 ≥ STROKE_MATCH_THRESHOLD 的笔配对（宽松匹配会掩盖笔顺错误，FR-AI-02）。
 */
function alignStrokes(userNorm: Point[][], stdNorm: Point[][]): StrokeMatch[] {
  const n = userNorm.length
  const m = stdNorm.length
  const score: number[][] = []
  for (let i = 0; i < n; i++) {
    score[i] = []
    for (let j = 0; j < m; j++) {
      score[i][j] = strokeSimilarity(userNorm[i], stdNorm[j])
    }
  }
  const NEG = -Infinity
  const dp: number[][] = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(NEG))
  const choice: number[][] = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(-1))
  dp[0][0] = 0
  for (let i = 0; i <= n; i++) {
    for (let j = 0; j <= m; j++) {
      if (i === 0 && j === 0) continue
      let best = NEG
      let ch = -1
      if (i > 0 && dp[i - 1][j] > best) {
        best = dp[i - 1][j]
        ch = 0 // 跳过用户笔 i-1（多余 / 无匹配）
      }
      if (j > 0 && dp[i][j - 1] > best) {
        best = dp[i][j - 1]
        ch = 1 // 跳过标准笔 j-1（缺笔）
      }
      // 笔配对（平局时优先配对，倾向恒等映射）
      if (i > 0 && j > 0 && score[i - 1][j - 1] >= STROKE_MATCH_THRESHOLD && dp[i - 1][j - 1] > NEG) {
        const cand = dp[i - 1][j - 1] + score[i - 1][j - 1]
        if (cand >= best) {
          best = cand
          ch = 2
        }
      }
      dp[i][j] = best
      choice[i][j] = ch
    }
  }
  const matches: StrokeMatch[] = []
  let i = n
  let j = m
  while (i > 0 || j > 0) {
    const ch = choice[i][j]
    if (ch === 2) {
      i -= 1
      j -= 1
      matches.push({ user: i, std: j, score: score[i][j] })
    } else if (ch === 0) {
      i -= 1
    } else if (ch === 1) {
      j -= 1
    } else {
      break
    }
  }
  matches.reverse()
  return matches
}

/** 评分主入口：返回 PRD 第 8 节 AssessmentResult（含 reason 扩展字段） */
export function assessStrokes(input: AssessInput): AssessmentResult {
  const { targetChar, strokes, standard, bounds, mode, confidenceThreshold } = input

  // FR-AI-02：撤销笔排除（erased=true 不参与序列比对）
  const effective = strokes.filter((s) => !s.erased)
  const userNorm = effective.map((s) => normalizePoints(s.points, bounds))
  const stdNorm: Point[][] = standard
    ? standard.map((t) => t.points.map((p) => ({ x: p.x, y: p.y })))
    : []
  const n = userNorm.length
  const m = stdNorm.length

  // ---- 字库无数据 / 未书写：undetermined（FR-AI-01 验收第 2 条 / FR-AI-09）----
  if (!standard) {
    return {
      status: 'undetermined',
      orderCorrect: null,
      firstErrorStrokeIndex: null,
      shapeScore: null,
      confidence: 0,
      perStroke: [],
      targetChar,
      reason: 'no-standard',
    }
  }
  if (n === 0) {
    return {
      status: 'undetermined',
      orderCorrect: null,
      firstErrorStrokeIndex: null,
      shapeScore: null,
      confidence: 0,
      perStroke: [],
      targetChar,
      reason: 'empty',
    }
  }

  const matches = alignStrokes(userNorm, stdNorm)
  const matchOfUser = new Map<number, StrokeMatch>()
  for (const mt of matches) matchOfUser.set(mt.user, mt)
  const matchedStd = new Set(matches.map((mt) => mt.std))

  // ---- FR-AI-07：逐笔诊断（orderCorrect / firstError 依赖诊断结论，先算）----
  // 判定口径（FR-AI-02）：笔顺判定同时考虑笔数与起笔位置/方向——
  // - 方向反（direction）、顺序错（order）、多余（extra）、未命中任何标准笔的 position → 笔序判定失败；
  // - 已按位命中但形态偏差（position，单调对齐成立）→ 只扣形态，不算笔序错误（firstError 不指向它）；
  // - missing（缺笔）不是「写错的笔」→ firstError 不指向它。
  const perStroke: StrokeAssessment[] = []
  let sparseCount = 0
  let firstErrorStrokeIndex: number | null = null

  const markFirstError = (i: number): void => {
    if (firstErrorStrokeIndex === null) firstErrorStrokeIndex = i
  }

  for (let i = 0; i < n; i++) {
    const expected = i < m ? i : null
    const expectedType = expected !== null ? standard[expected].type : null
    const match = matchOfUser.get(i)

    // 点数不足：方向不可判定（置信度降级，FR-AI-09「轨迹异常稀疏」）
    if (userNorm[i].length < 2) {
      sparseCount += 1
      perStroke.push({ index: i, diagnosis: 'position', note: '点数不足，方向不可判定' })
      continue
    }

    if (expected === null) {
      perStroke.push({
        index: i,
        diagnosis: 'extra',
        note: `多余笔画（标准共 ${m} 笔）`,
      })
      markFirstError(i)
      continue
    }

    if (match && match.std === i) {
      // 位置对齐命中：先判方向反（FR-AI-07 验收），再按相似度分档
      if (directionCos(userNorm[i], stdNorm[i]) < DIRECTION_COS_LIMIT) {
        perStroke.push({ index: i, diagnosis: 'direction', note: `方向反：与标准第 ${i + 1} 笔（${expectedType}）书写方向相反` })
        markFirstError(i)
        continue
      }
      if (match.score >= OK_SHAPE_SIMILARITY) {
        perStroke.push({ index: i, diagnosis: 'ok', note: `与标准第 ${i + 1} 笔（${expectedType}）一致` })
      } else {
        // 形态偏但位置/方向对 → 只影响 shapeScore，不影响笔顺结论
        perStroke.push({ index: i, diagnosis: 'position', note: `位置/形态偏差：与标准第 ${i + 1} 笔（${expectedType}）不符` })
      }
      continue
    }

    // 未在期望位命中
    if (directionCos(userNorm[i], stdNorm[i]) < DIRECTION_COS_LIMIT) {
      perStroke.push({ index: i, diagnosis: 'direction', note: `方向反：与标准第 ${i + 1} 笔（${expectedType}）书写方向相反` })
      markFirstError(i)
      continue
    }
    // 找最佳匹配标准笔：命中其后序 → 顺序错（写快了 / 颠倒）；否则位置/形态不符
    let bestStd = -1
    let bestSim = -1
    for (let j = 0; j < m; j++) {
      const s = strokeSimilarity(userNorm[i], stdNorm[j])
      if (s > bestSim) {
        bestSim = s
        bestStd = j
      }
    }
    if (bestSim >= STROKE_MATCH_THRESHOLD && bestStd > i) {
      perStroke.push({
        index: i,
        diagnosis: 'order',
        note: `笔顺错误：该笔更像标准第 ${bestStd + 1} 笔（${standard[bestStd].type}）`,
      })
    } else {
      perStroke.push({
        index: i,
        diagnosis: 'position',
        note: `位置/形态偏差：与标准第 ${i + 1} 笔（${expectedType}）不符`,
      })
    }
    markFirstError(i)
  }
  // 缺笔条目（无对应可见笔，index = 标准笔序号）
  for (let j = 0; j < m; j++) {
    if (!matchedStd.has(j)) {
      perStroke.push({
        index: j,
        diagnosis: 'missing',
        note: `缺笔：标准第 ${j + 1} 笔（${standard[j].type}）未书写`,
      })
    }
  }

  // ---- FR-AI-02：orderCorrect（笔数 + 单调对齐 + 无方向/顺序失败笔）----
  const orderCorrect =
    n === m &&
    matches.length === n &&
    matches.every((mt) => mt.std === mt.user) &&
    firstErrorStrokeIndex === null

  // ---- FR-AI-09：置信度与降级 ----
  let confidence = 1
  confidence -= SPARSE_STROKE_CONFIDENCE_PENALTY * sparseCount
  if (n !== m) confidence -= COUNT_MISMATCH_CONFIDENCE_PENALTY
  confidence = Math.min(1, Math.max(0, confidence))
  const undetermined = confidence < confidenceThreshold

  // ---- FR-AI-06：字形相似度（0–100）----
  let shapeScore: number | null = null
  if (mode === 'full' && !undetermined && n >= m) {
    // 位置对位相似度均值（n>m 时多出笔不计入均值，由 shapeScore 上限约束兜底）
    let sum = 0
    for (let i = 0; i < m; i++) sum += strokeSimilarity(userNorm[i], stdNorm[i])
    let base = m > 0 ? (sum / m) * 100 : 0
    if (!orderCorrect) base = Math.min(base, SHAPE_SCORE_CAP_ON_ORDER_ERROR)
    shapeScore = Math.round(base)
  }
  // n < m：缺笔不评形态（PRD 边界场景），shapeScore 保持 null

  return {
    status: undetermined ? 'undetermined' : 'scored',
    orderCorrect: undetermined ? null : orderCorrect,
    firstErrorStrokeIndex: undetermined ? null : firstErrorStrokeIndex,
    shapeScore,
    confidence,
    perStroke,
    targetChar,
    reason: sparseCount > 0 ? 'sparse-stroke' : null,
  }
}
