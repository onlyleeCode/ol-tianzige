<template>
  <div class="tianzige-container">
    <!-- 拼音标注层（FR-V2-02）：独立 DOM 层，位于书写区上方/下方，
         不进入 Canvas 笔画坐标系，不参与 stroke/metrics 计算；
         与 Canvas 不重叠（flex 布局），因此不遮挡书写区，也无需 z-index 竞争。 -->
    <div
      v-if="pinyinVisible && pinyinPosition === 'top'"
      class="pinyin-layer"
      :style="pinyinLayerStyle"
    >{{ pinyin.text }}</div>

    <div class="tianzige-surface">
      <canvas
        ref="canvasRef"
        :width="canvasSize"
        :height="canvasSize"
        class="tianzige-canvas"
        :class="{ 'disabled': disabled || !canWrite }"
        @pointerdown="onPointerDown"
        @pointermove="onPointerMove"
        @pointerup="onPointerUp"
        @pointerleave="onPointerUp"
      ></canvas>

      <div v-if="showReference && targetChar" class="reference-char">
        {{ targetChar }}
      </div>

      <!-- 评分可视化覆盖层（FR-AI-08）：独立 SVG DOM，淡色标注错误笔序/偏差位置，
           不写入 Canvas 像素 → toDataURL/exportImage 结构上不可能含评分标注 -->
      <svg
        v-if="overlayItems.length"
        class="assessment-overlay"
        :viewBox="`0 0 ${canvasSize} ${canvasSize}`"
        :width="canvasSize"
        :height="canvasSize"
        aria-hidden="true"
      >
        <g v-for="item in overlayItems" :key="item.key">
          <polyline
            :points="item.points"
            fill="none"
            :stroke="item.color"
            stroke-width="6"
            stroke-linecap="round"
            stroke-linejoin="round"
            opacity="0.45"
          ></polyline>
          <text :x="item.labelX" :y="item.labelY" :fill="item.color" font-size="20" font-weight="bold">
            {{ item.label }}
          </text>
        </g>
      </svg>
    </div>

    <div
      v-if="pinyinVisible && pinyinPosition === 'bottom'"
      class="pinyin-layer"
      :style="pinyinLayerStyle"
    >{{ pinyin.text }}</div>
  </div>
</template>

<script setup lang="ts">
import { ref, onMounted, watch, computed } from 'vue'
import { convertPinyin } from '../utils/convertPinyin'
import type { PinyinResult, PinyinToneType } from '../utils/convertPinyin'
import { getStandardStrokes } from '../utils/strokeLibrary'
import { assessStrokes } from '../utils/strokeAssessment'
import type { Point, Stroke, WriterMetrics, StrokeTemplate, AssessmentResult } from '../types/writing'

// ---- v1 的 10 个 props（默认值与 v1 TianZiGeWriter.vue 一致）----
const props = withDefaults(
  defineProps<{
    gridSize?: number
    padding?: number
    strokeColor?: string
    gridBorderColor?: string
    gridLineColor?: string
    strokeWidth?: number
    showDiagonals?: boolean
    disabled?: boolean
    showReference?: boolean
    targetChar?: string
    // ---- v2 P0 新增 props（FR-V2-04），全部默认关闭 ----
    /** 范字（汉字/词/句），拼音来源 */
    character?: string
    /** 拼音层显隐，默认 false（v1 行为零变化） */
    showPinyin?: boolean
    /** 声调呈现方式，默认 'symbol'（hǎo） */
    pinyinToneType?: PinyinToneType
    /** 标注层位置，默认 'top' */
    pinyinPosition?: 'top' | 'bottom'
    /**
     * 外部受控拼音源（可选，默认 null = 按 character 自动转换）。
     * 供多字篇章容器整句转换后按字对齐下发（FR-D-08：多音字按整句上下文消歧，
     * 如 '银行' 的 '行' 取 háng 而非单字默认 xíng）。
     */
    pinyinSource?: PinyinResult | null
    // ---- v2 P1 新增 props（PRD-v2-AI 7.4，全部默认关闭 → v1 零回归）----
    /** 评分总开关，外部受控（FR-AI-05：默认关闭） */
    enableAssessment?: boolean
    /** 只判笔顺 / 含字形相似度（FR-AI-06：'full' 时输出 shapeScore 0–100） */
    assessmentMode?: 'order' | 'full'
    /** 置信度阈值，低于则 status='undetermined'（FR-AI-09，默认 0.6） */
    assessmentThreshold?: number
    /**
     * 外部注入标准笔画序列（FR-AI-01 外部注入接口的组件级入口，PRD 7.4）；
     * null = 从全局字库按 targetChar（或 character）查询。
     */
    standardStrokes?: StrokeTemplate[] | null
    /** 评分可视化覆盖层（FR-AI-08，默认关闭）：淡色标注错误笔，不写入 Canvas 像素 */
    showAssessmentOverlay?: boolean
  }>(),
  {
    gridSize: 420,
    padding: 20,
    strokeColor: '#1a1a1a',
    gridBorderColor: '#b0402e',
    gridLineColor: '#c8a882',
    strokeWidth: 3,
    showDiagonals: true,
    disabled: false,
    showReference: false,
    targetChar: '',
    character: '',
    showPinyin: false,
    pinyinToneType: 'symbol',
    pinyinPosition: 'top',
    pinyinSource: null,
    enableAssessment: false,
    assessmentMode: 'order',
    assessmentThreshold: 0.6,
    standardStrokes: null,
    showAssessmentOverlay: false,
  },
)

// ---- v1 的 3 个事件（:34）+ v2 新增 pinyinChange（FR-V2-04）+ P1 assessed（FR-AI-03）----
const emit = defineEmits<{
  (e: 'stroke', stroke: Stroke): void
  (e: 'change', strokes: Stroke[]): void
  (e: 'firstStroke', payload: { time: number; x: number; y: number }): void
  (e: 'pinyinChange', result: PinyinResult): void
  (e: 'assessed', result: AssessmentResult): void
}>()

const canvasRef = ref<HTMLCanvasElement | null>(null)
const canvasSize = computed(() => props.gridSize + props.padding * 2)
const canWrite = ref(true)
let ctx: CanvasRenderingContext2D | null = null
let isDrawing = false
let currentStroke: Stroke | null = null
let strokes: Stroke[] = []
let firstStrokeEmitted = false
const gridRect = computed(() => ({
  x: props.padding,
  y: props.padding,
  width: props.gridSize,
  height: props.gridSize,
}))

// ===================== v2 拼音层（FR-V2-01/02/04）=====================
/** 当前范字的拼音结果；convertPinyin 为同步纯函数（含缓存），无加载态，不破坏 v1 同步渲染契约 */
const pinyin = ref<PinyinResult>({ text: '', items: [], status: 'ok' })

function refreshPinyin(): void {
  // 外部受控源优先（FR-D-08 整句消歧）；未传入时按 character 自动转换（FR-V2-01）
  pinyin.value = props.pinyinSource ?? convertPinyin(props.character, props.pinyinToneType)
  emit('pinyinChange', pinyin.value)
}

// 范字/声调形态/受控拼音源变化时实时更新（FR-V2-02：拼音层随范字变化实时更新）
watch(
  () => [props.character, props.pinyinToneType, props.pinyinSource] as const,
  refreshPinyin,
  { immediate: true },
)

/** 范字清空时拼音层隐藏（FR-V2-02）；showPinyin=false 时无拼音层（FR-V2-04 验收第 1 条） */
const pinyinVisible = computed(
  () => props.showPinyin && pinyin.value.text.trim() !== '',
)

/** 拼音层样式：宽度对齐 Canvas，字号随 gridSize 缩放；超长自动换行，不遮挡田字格 */
const pinyinLayerStyle = computed(() => ({
  fontSize: `${Math.max(14, Math.round(props.gridSize * 0.075))}px`,
  maxWidth: `${canvasSize.value}px`,
}))

/** FR-V2-04：返回当前范字的拼音结果 */
function getPinyin(): PinyinResult {
  return pinyin.value
}
// =====================================================================

// ===================== v2 P1 评分（FR-AI-02/03/06/07/08/09）=====================
/** 最近一次评分结果；enableAssessment=false 时恒为 null（getAssessment 返回 null，PRD 7.4） */
const lastAssessment = ref<AssessmentResult | null>(null)

/** 评分范字：targetChar 优先（PRD 7.4 口径），未传时回落到 P0 拼音范字 character */
const assessChar = computed(() => props.targetChar || props.character)

/** 生效的标准笔画序列：组件级受控注入（standardStrokes）优先，否则查全局字库（FR-AI-01） */
const effectiveStandard = computed<StrokeTemplate[] | null>(
  () => props.standardStrokes ?? getStandardStrokes(assessChar.value),
)

/**
 * 重算评分。assessStrokes 为纯同步函数（本地执行，零网络，FR-AI-04），
 * 内部过滤撤销笔（FR-AI-02）；笔迹变化（落笔/撤销/清空）与范字/开关变化时调用。
 * @param emitEvent 是否触发 assessed 事件（笔迹变化为 true；挂载/prop 变化也触发，与 pinyinChange 同节奏）
 */
function recomputeAssessment(emitEvent: boolean): void {
  if (!props.enableAssessment) {
    lastAssessment.value = null
    return
  }
  lastAssessment.value = assessStrokes({
    targetChar: assessChar.value,
    strokes: [...strokes],
    standard: effectiveStandard.value,
    bounds: gridRect.value,
    mode: props.assessmentMode,
    confidenceThreshold: props.assessmentThreshold,
  })
  if (emitEvent) emit('assessed', lastAssessment.value)
}

// 开关/模式/阈值/范字/受控模板变化时重算（immediate：挂载即给出未书写态结果）
watch(
  () => [
    props.enableAssessment,
    props.assessmentMode,
    props.assessmentThreshold,
    props.targetChar,
    props.character,
    props.standardStrokes,
  ] as const,
  () => recomputeAssessment(true),
  { immediate: true },
)

/** FR-AI-03：主动获取评分结果；评分关闭 / 从未计算时为 null */
function getAssessment(): AssessmentResult | null {
  return lastAssessment.value
}

// ---- FR-AI-08 可视化覆盖层：把非 ok 诊断映射为 SVG 折线与序号标注 ----
interface OverlayItem {
  key: string
  points: string
  color: string
  label: string
  labelX: number
  labelY: number
}

const overlayItems = computed<OverlayItem[]>(() => {
  const a = lastAssessment.value
  if (!props.showAssessmentOverlay || !props.enableAssessment || !a || a.status !== 'scored') {
    return []
  }
  const eff = strokes.filter((s) => !s.erased)
  const { x, y, width, height } = gridRect.value
  const items: OverlayItem[] = []
  for (const d of a.perStroke) {
    if (d.diagnosis === 'ok') continue
    let pts: Point[]
    let label: string
    if (d.diagnosis === 'missing') {
      // 缺笔：无用户笔迹可标，用标准笔位置提示（归一化坐标映射回 Canvas）
      const std = effectiveStandard.value?.[d.index]
      if (!std) continue
      pts = std.points.map((p) => ({ x: x + p.x * width, y: y + p.y * height }))
      label = `缺${d.index + 1}`
    } else {
      const s = eff[d.index]
      if (!s || s.points.length === 0) continue
      pts = s.points
      label = `${d.index + 1}`
    }
    const warn = d.diagnosis === 'position' || d.diagnosis === 'missing'
    const color = warn ? '#e6a23c' : '#e02020'
    items.push({
      key: `${d.diagnosis}-${d.index}`,
      points: pts.map((p) => `${p.x},${p.y}`).join(' '),
      color,
      label,
      labelX: pts[0].x + 10,
      labelY: pts[0].y - 8,
    })
  }
  return items
})
// =====================================================================

function initCanvas(): void {
  const canvas = canvasRef.value
  if (!canvas) return
  ctx = canvas.getContext('2d')
  drawGrid()
}

function drawGrid(): void {
  if (!ctx) return
  ctx.clearRect(0, 0, canvasSize.value, canvasSize.value)
  const { x, y, width, height } = gridRect.value
  ctx.strokeStyle = '#f5f0e8'
  ctx.lineWidth = 2
  ctx.fillRect(0, 0, canvasSize.value, canvasSize.value)
  ctx.strokeStyle = props.gridBorderColor
  ctx.lineWidth = 3
  ctx.strokeRect(x, y, width, height)
  ctx.strokeStyle = props.gridLineColor
  ctx.lineWidth = 1
  ctx.setLineDash([5, 5])
  ctx.beginPath()
  ctx.moveTo(x + width / 2, y)
  ctx.lineTo(x + width / 2, y + height)
  ctx.moveTo(x, y + height / 2)
  ctx.lineTo(x + width, y + height / 2)
  if (props.showDiagonals) {
    ctx.moveTo(x, y)
    ctx.lineTo(x + width, y + height)
    ctx.moveTo(x + width, y)
    ctx.lineTo(x, y + height)
  }
  ctx.stroke()
  ctx.setLineDash([])
}

function drawStroke(stroke: Stroke): void {
  if (!ctx || !stroke.points.length) return
  ctx.strokeStyle = stroke.erased ? '#ccc' : props.strokeColor
  ctx.lineWidth = props.strokeWidth
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  ctx.beginPath()
  ctx.moveTo(stroke.points[0].x, stroke.points[0].y)
  for (let i = 1; i < stroke.points.length; i++) {
    ctx.lineTo(stroke.points[i].x, stroke.points[i].y)
  }
  ctx.stroke()
}

function redraw(): void {
  drawGrid()
  strokes.forEach(drawStroke)
}

function getPoint(e: PointerEvent): { x: number; y: number } {
  const canvas = canvasRef.value!
  const rect = canvas.getBoundingClientRect()
  const scaleX = canvas.width / rect.width
  const scaleY = canvas.height / rect.height
  return {
    x: (e.clientX - rect.left) * scaleX,
    y: (e.clientY - rect.top) * scaleY,
  }
}

function onPointerDown(e: PointerEvent): void {
  if (props.disabled || !canWrite.value) return
  e.preventDefault()
  isDrawing = true
  const point = getPoint(e)
  const now = performance.now()
  currentStroke = {
    id: Date.now(),
    points: [point],
    startTime: now,
    endTime: now,
    erased: false,
  }
  if (!firstStrokeEmitted) {
    firstStrokeEmitted = true
    emit('firstStroke', { time: now, x: point.x, y: point.y })
  }
}

function onPointerMove(e: PointerEvent): void {
  if (!isDrawing || props.disabled || !canWrite.value) return
  e.preventDefault()
  const point = getPoint(e)
  currentStroke!.points.push(point)
  currentStroke!.endTime = performance.now()
  redraw()
  drawStroke(currentStroke!)
}

function onPointerUp(e: PointerEvent): void {
  if (!isDrawing || props.disabled) return
  e.preventDefault()
  isDrawing = false
  if (currentStroke) {
    currentStroke.endTime = performance.now()
    strokes.push(currentStroke)
    emit('stroke', currentStroke)
    emit('change', [...strokes])
    currentStroke = null
    // 评分开启时落笔即重评（FR-AI-03：评分完成触发 assessed）
    recomputeAssessment(true)
  }
}

function undo(): void {
  if (strokes.length > 0) {
    const last = strokes.pop()!
    last.erased = true
    strokes.push(last)
    redraw()
    emit('change', [...strokes])
    // 撤销笔标 erased → 下次评分自动排除（FR-AI-02 撤销笔排除）
    recomputeAssessment(true)
  }
}

function reset(): void {
  strokes = []
  firstStrokeEmitted = false
  redraw()
  emit('change', [])
  recomputeAssessment(true)
}

function clearCanvas(): void {
  strokes = []
  firstStrokeEmitted = false
  redraw()
  // v1 行为保持：clearCanvas 不 emit change；评分开启时仍同步重评（增量行为）
  recomputeAssessment(true)
}

function getMetrics(): WriterMetrics {
  const visibleStrokes = strokes.filter((s) => !s.erased)
  const totalWriting = visibleStrokes.reduce((sum, s) => sum + (s.endTime - s.startTime), 0)
  const strokeCount = visibleStrokes.length
  const avgWriting = strokeCount > 0 ? totalWriting / strokeCount : 0
  return {
    strokeCount,
    totalWriting,
    avgWriting,
    strokes: [...strokes],
  }
}

function toDataURL(includeErased = false): string {
  const tempCanvas = document.createElement('canvas')
  tempCanvas.width = canvasSize.value
  tempCanvas.height = canvasSize.value
  const tempCtx = tempCanvas.getContext('2d')!
  tempCtx.fillStyle = '#f5f0e8'
  tempCtx.fillRect(0, 0, canvasSize.value, canvasSize.value)
  const { x, y, width, height } = gridRect.value
  tempCtx.strokeStyle = props.gridBorderColor
  tempCtx.lineWidth = 3
  tempCtx.strokeRect(x, y, width, height)
  tempCtx.strokeStyle = props.gridLineColor
  tempCtx.lineWidth = 1
  tempCtx.setLineDash([5, 5])
  tempCtx.beginPath()
  tempCtx.moveTo(x + width / 2, y)
  tempCtx.lineTo(x + width / 2, y + height)
  tempCtx.moveTo(x, y + height / 2)
  tempCtx.lineTo(x + width, y + height / 2)
  if (props.showDiagonals) {
    tempCtx.moveTo(x, y)
    tempCtx.lineTo(x + width, y + height)
    tempCtx.moveTo(x + width, y)
    tempCtx.lineTo(x, y + height)
  }
  tempCtx.stroke()
  tempCtx.setLineDash([])
  const targetStrokes = includeErased ? strokes : strokes.filter((s) => !s.erased)
  targetStrokes.forEach((stroke) => {
    tempCtx.strokeStyle = stroke.erased ? '#ccc' : props.strokeColor
    tempCtx.lineWidth = props.strokeWidth
    tempCtx.lineCap = 'round'
    tempCtx.lineJoin = 'round'
    tempCtx.beginPath()
    tempCtx.moveTo(stroke.points[0].x, stroke.points[0].y)
    for (let i = 1; i < stroke.points.length; i++) {
      tempCtx.lineTo(stroke.points[i].x, stroke.points[i].y)
    }
    tempCtx.stroke()
  })
  // 导出图只含 Canvas 内容：拼音层是 DOM，天然不出现在导出图（FR-V2-02 验收第 2 条；
  // exportPinyin 写入导出图为 P1 FR-V2-07，P0 不实现）
  return tempCanvas.toDataURL('image/png')
}

function exportImage(includeErased = false): File {
  const dataUrl = toDataURL(includeErased)
  const blob = dataURItoBlob(dataUrl)
  return new File([blob], `tianzige-${Date.now()}.png`, { type: 'image/png' })
}

function exportStroke(index: number): File | null {
  if (index >= 0 && index < strokes.length) {
    const tempCanvas = document.createElement('canvas')
    tempCanvas.width = canvasSize.value
    tempCanvas.height = canvasSize.value
    const tempCtx = tempCanvas.getContext('2d')!
    tempCtx.fillStyle = '#f5f0e8'
    tempCtx.fillRect(0, 0, canvasSize.value, canvasSize.value)
    const { x, y, width, height } = gridRect.value
    tempCtx.strokeStyle = props.gridBorderColor
    tempCtx.lineWidth = 3
    tempCtx.strokeRect(x, y, width, height)
    tempCtx.strokeStyle = props.gridLineColor
    tempCtx.lineWidth = 1
    tempCtx.setLineDash([5, 5])
    tempCtx.beginPath()
    tempCtx.moveTo(x + width / 2, y)
    tempCtx.lineTo(x + width / 2, y + height)
    tempCtx.moveTo(x, y + height / 2)
    tempCtx.lineTo(x + width, y + height / 2)
    if (props.showDiagonals) {
      tempCtx.moveTo(x, y)
      tempCtx.lineTo(x + width, y + height)
      tempCtx.moveTo(x + width, y)
      tempCtx.lineTo(x, y + height)
    }
    tempCtx.stroke()
    tempCtx.setLineDash([])
    const stroke = strokes[index]
    tempCtx.strokeStyle = stroke.erased ? '#ccc' : props.strokeColor
    tempCtx.lineWidth = props.strokeWidth
    tempCtx.lineCap = 'round'
    tempCtx.lineJoin = 'round'
    tempCtx.beginPath()
    tempCtx.moveTo(stroke.points[0].x, stroke.points[0].y)
    for (let i = 1; i < stroke.points.length; i++) {
      tempCtx.lineTo(stroke.points[i].x, stroke.points[i].y)
    }
    tempCtx.stroke()
    const dataUrl = tempCanvas.toDataURL('image/png')
    const blob = dataURItoBlob(dataUrl)
    return new File([blob], `stroke-${index}-${Date.now()}.png`, { type: 'image/png' })
  }
  return null
}

function dataURItoBlob(dataURI: string): Blob {
  const byteString = atob(dataURI.split(',')[1])
  const mimeString = dataURI.split(',')[0].split(':')[1].split(';')[0]
  const ab = new ArrayBuffer(byteString.length)
  const ia = new Uint8Array(ab)
  for (let i = 0; i < byteString.length; i++) {
    ia[i] = byteString.charCodeAt(i)
  }
  return new Blob([ab], { type: mimeString })
}

function setCanWrite(value: boolean): void {
  canWrite.value = value
}

function getStrokes(): Stroke[] {
  return [...strokes]
}

watch(() => props.gridSize, () => {
  initCanvas()
})
watch(() => props.showDiagonals, () => {
  redraw()
})
onMounted(() => {
  initCanvas()
})

// ---- v1 的 10 个 expose（:303-314）+ v2 getPinyin（FR-V2-04）+ P1 getAssessment（FR-AI-03）----
defineExpose({
  undo,
  reset,
  clearCanvas,
  getMetrics,
  toDataURL,
  exportImage,
  exportStroke,
  getStrokes,
  setCanWrite,
  redraw,
  getPinyin,
  getAssessment,
})
</script>

<style scoped>
/* v1：position:relative + inline-block。v2 改为 inline-flex 纵向排列以容纳拼音层；
   showPinyin=false 时拼音层不渲染，外观与 v1 完全一致。 */
.tianzige-container {
  position: relative;
  display: inline-flex;
  flex-direction: column;
  align-items: center;
}

/* 新增内层包裹：保持 canvas 与 reference-char 的相对定位关系与 v1 一致 */
.tianzige-surface {
  position: relative;
  display: inline-block;
}

.tianzige-canvas {
  cursor: crosshair;
  border-radius: 8px;
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.1);
}

.tianzige-canvas.disabled {
  cursor: not-allowed;
}

.reference-char {
  position: absolute;
  top: 50%;
  left: 50%;
  transform: translate(-50%, -50%);
  font-size: 180px;
  font-family: 'KaiTi', 'STKaiti', serif;
  color: rgba(184, 184, 184, 0.3);
  pointer-events: none;
  z-index: 1;
}

/* 评分可视化覆盖层（FR-AI-08）：独立 SVG DOM 覆盖在 canvas 之上，pointer-events:none
   不拦截书写；不在 Canvas 像素内 → toDataURL/exportImage/exportStroke 不含评分标注 */
.assessment-overlay {
  position: absolute;
  top: 0;
  left: 0;
  pointer-events: none;
  z-index: 2;
}

/* 拼音标注层（FR-V2-02）：独立 DOM 层，占独立流式高度，不与 Canvas 重叠；
   超长拼音自动换行（word-break），不遮挡田字格；禁用交互避免拦截书写指针事件 */
.pinyin-layer {
  color: #1a1a1a;
  font-family: 'KaiTi', 'STKaiti', serif;
  line-height: 1.35;
  letter-spacing: 0.5px;
  text-align: center;
  word-break: break-all;
  padding: 2px 4px;
  pointer-events: none;
  user-select: none;
}
</style>
