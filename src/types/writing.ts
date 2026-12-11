/**
 * 书写数据模型。
 *
 * Stroke / WriterMetrics：与 v1 TianZiGeWriter.vue 的运行时结构逐字段一致，
 * 保证 v1 零回归。
 * SessionCell / WritingSession：对齐 PRD-v2-多字篇章与素材集成 第 8 节数据模型。
 * P1 新增（对齐各自 PRD 第 8 节）：
 * - StrokeDiagnosis / StrokeAssessment / AssessmentResult：PRD-v2-AI笔迹评分与笔画顺序判定 第 8 节；
 * - SessionCell.assessment / SessionCell.activationMs / WritingSession.media：同上主题 D PRD 第 8 节；
 * - SessionManifest：FR-D-06 批量导出清单（PRD 未给 schema，前端定义并与
 *   src-tauri save_session 的 stroke 主键约定 {session_id}:{char_index}:{i} 对齐）。
 */

import type { PinyinResult } from '../utils/convertPinyin'

/** 书写点（Canvas 内坐标系，v1 getPoint 输出） */
export interface Point {
  x: number
  y: number
}

/** 单笔笔画（v1 currentStroke 结构：id=Date.now()，erased 标记撤销笔） */
export interface Stroke {
  id: number
  points: Point[]
  startTime: number
  endTime: number
  erased: boolean
}

/** v1 getMetrics 返回的指标结构 */
export interface WriterMetrics {
  strokeCount: number
  totalWriting: number
  avgWriting: number
  strokes: Stroke[]
}

/** 单格状态（PRD 第 8 节 CellStatus） */
export type CellStatus = 'written' | 'skipped'

// ===================== 主题 A：AI 笔迹评分（PRD-v2-AI 第 7.4/8 节）=====================

/**
 * 标准笔画模板（PRD 7.4 `standardStrokes: StrokeTemplate[]`，FR-AI-01）。
 * 每笔给出规范笔画名与归一化折线，折线同时承载起止点区域与书写方向。
 */
export interface StrokeTemplate {
  /** 笔画规范名（横/竖/撇/捺/点/提/横折/竖钩/横折钩/竖弯/竖弯钩/竖折/横撇/撇点/撇折/弯钩/卧钩…） */
  type: string
  /**
   * 归一化坐标折线，x∈[0,1] 左→右、y∈[0,1] 上→下（相对田字格书写区左上角）。
   * 与 gridSize / padding / DPI 无关（TC-AI-01 坐标归一化约束）。
   */
  points: Array<{ x: number; y: number }>
}

/** 逐笔诊断结论（PRD 第 8 节 StrokeDiagnosis，FR-AI-07） */
export type StrokeDiagnosis = 'ok' | 'order' | 'direction' | 'position' | 'missing' | 'extra'

/**
 * 逐笔诊断（PRD 第 8 节 StrokeAssessment）。
 * index 为「可见笔」序号（撤销笔剔除后 0 埅）；
 * diagnosis='missing' 的条目无对应可见笔，index 为缺失的标准笔序号。
 */
export interface StrokeAssessment {
  index: number
  diagnosis: StrokeDiagnosis
  note?: string
}

/** 评分结果（PRD 第 8 节 AssessmentResult） */
export interface AssessmentResult {
  /** 'scored'：给出确定性结论；'undetermined'：不给出确定性结论（FR-AI-09） */
  status: 'scored' | 'undetermined'
  /** undetermined 时为 null */
  orderCorrect: boolean | null
  /** 第一处错误笔在可见笔序列中的序号；undetermined / 无错时为 null */
  firstErrorStrokeIndex: number | null
  /** 字形相似度 0–100；assessmentMode='order' 或 undetermined 或缺笔时为 null（FR-AI-06） */
  shapeScore: number | null
  /** 置信度 0–1，低于 assessmentThreshold（默认 0.6）时 status='undetermined'（FR-AI-09） */
  confidence: number
  /** 逐笔诊断（FR-AI-07） */
  perStroke: StrokeAssessment[]
  /** 评分对象范字 */
  targetChar: string
  /**
   * P1 扩展（PRD 结构之外的附加说明字段）：'no-standard'（字库无此字）/
   * 'empty'（未书写）/ 'sparse-stroke'（轨迹异常稀疏）；status='scored' 时为 null。
   */
  reason?: 'no-standard' | 'empty' | 'sparse-stroke' | null
}

// ===================== 主题 D：批量导出 manifest（FR-D-06）=====================

/** manifest 文件条目（文件命名遵循 FR-D-06：`{sessionId}-{index}-{type}.png`） */
export interface ManifestFileEntry {
  /** 相对文件名（与导出 File 的 name 一致） */
  file: string
  type: 'final' | 'traces' | 'stroke'
  cellIndex: number
  /** type='stroke' 时：该笔在原始 strokes 数组中的序号（与逐笔导出序号一致） */
  strokeIndex?: number
  /** type='stroke' 时：v1 Stroke.id（Date.now()，单字内唯一） */
  strokeId?: number
}

/** manifest 单格摘要 */
export interface ManifestCell {
  index: number
  char: string
  status: CellStatus
  strokeCount: number
  totalDurationMs: number
  /** FR-D-05：首笔相对媒体播完的时延 ms；无媒体/未书写/媒体失败为 null */
  activationMs?: number | null
  /** FR-AI-03：评分开启时携带 */
  assessment?: AssessmentResult
  /** 拼音开启时携带完整拼音串 */
  pinyinText?: string
}

/** 批量导出清单（session-manifest.json 内容） */
export interface SessionManifest {
  version: 1
  sessionId: string
  text: string
  createdAt: number
  exportedAt: number
  totalDurationMs: number
  /** FR-D-05 会话级示范媒体信息 */
  media?: { src: string; endedAt: number | null }
  cells: ManifestCell[]
  files: ManifestFileEntry[]
}

/** exportBatch 返回值 */
export interface BatchExport {
  /** 逐格图像 File（含 manifestFile 以外的全部 PNG；includeImages=false 时为空） */
  files: File[]
  /** 清单数据对象 */
  manifest: SessionManifest
  /** session-manifest.json 的 File */
  manifestFile: File
}

/** 逐笔导出明细（PRD 第 8 节 SessionCell.images.strokes） */
export interface StrokeExport {
  id: number
  durationMs: number
  erased: boolean
  file: File
}

/** 单格图像明细（PRD 第 8 节 SessionCell.images） */
export interface CellImages {
  /** 干净版整图（不含撤销笔） */
  final: File | null
  /** 痕迹版整图（含撤销笔，灰色显示） */
  traces: File | null
  /** 逐笔图像 */
  strokes: StrokeExport[]
}

/** 会话单格（PRD 第 8 节 SessionCell） */
export interface SessionCell {
  /** 与范字字符顺序一致 */
  index: number
  /** 该格范字（单格自由书写模式为 ''） */
  char: string
  status: CellStatus
  /** 复用 v1 getMetrics；未书写格 metrics 仍返回（strokeCount=0） */
  metrics: WriterMetrics | null
  images: CellImages
  /** 该格拼音结果（主题 E，showPinyin 开启时填充） */
  pinyin?: PinyinResult
  /** 该格评分结果（主题 A，FR-AI-03：enableAssessment 开启时填充；关闭时不带该字段） */
  assessment?: AssessmentResult
  /**
   * FR-D-05：首笔相对媒体播完时间戳的时延 ms（可为主笔早于媒体播完的负值）；
   * 无媒体 / 媒体失败 / 该格未落笔为 null，不阻塞书写。
   */
  activationMs?: number | null
}

/** 书写会话（PRD 第 8 节 WritingSession） */
export interface WritingSession {
  /** 全局唯一（TC-D-03，UUID v4） */
  sessionId: string
  text: string
  createdAt: number
  /** 各格 totalWriting 之和 */
  totalDurationMs: number
  cells: SessionCell[]
  /** FR-D-05：会话级示范媒体；未配置 mediaSrc 时缺省 */
  media?: { src: string; endedAt: number | null }
}

/** TianZiGeWriter 对外暴露的能力契约（v1 10 个 expose + v2 getPinyin + P1 getAssessment） */
export interface WriterExposed {
  undo(): void
  reset(): void
  clearCanvas(): void
  getMetrics(): WriterMetrics
  toDataURL(includeErased?: boolean): string
  exportImage(includeErased?: boolean): File
  exportStroke(index: number): File | null
  getStrokes(): Stroke[]
  setCanWrite(value: boolean): void
  redraw(): void
  /** v2 新增（FR-V2-04）：返回当前范字拼音结果 */
  getPinyin(): PinyinResult
  /** P1 新增（FR-AI-03，PRD 7.4）：主动获取评分结果；评分关闭 / 未计算时为 null */
  getAssessment(): AssessmentResult | null
}
