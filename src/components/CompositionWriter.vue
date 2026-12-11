<template>
  <div class="composition-root">
    <!-- FR-D-05 会话级示范媒体：音频/视频以 ended 事件记录播完时间戳（媒体播完后落笔 → activationMs）；
         加载/播放失败仅 console.warn（activationMs=null，无错误弹窗、不阻塞书写） -->
    <div v-if="mediaSrc && mediaKind !== 'image'" class="composition-media">
      <video
        v-if="mediaKind === 'video'"
        :src="mediaSrc"
        controls
        class="composition-media-el"
        @ended="onMediaEnded"
        @error="onMediaError"
      ></video>
      <audio
        v-else
        :src="mediaSrc"
        controls
        class="composition-media-el"
        @ended="onMediaEnded"
        @error="onMediaError"
      ></audio>
    </div>
    <img
      v-else-if="mediaSrc && mediaKind === 'image'"
      :src="mediaSrc"
      class="composition-media-img"
      alt="示范图"
    />

    <div class="composition-writer" :class="`layout-${layout}`">
      <!-- 单格模式：text 为空时保持 v1 单格自由书写（FR-D-01 验收第 2 条） -->
      <TianZiGeWriter
        v-if="cells.length === 0"
        ref="singleRef"
        v-bind="$attrs"
        :enable-assessment="enableAssessment"
        :assessment-mode="assessmentMode"
        :assessment-threshold="assessmentThreshold"
        @first-stroke="onCellFirstStroke(0, $event.time)"
      />

      <!-- 多格模式：每格独立 TianZiGeWriter 实例，strokes/metrics 为组件私有状态，
           结构性防串格（FR-D-03）；v1 样式类 props 经 $attrs 透传到每一格；
           focusCell 激活时未获焦格禁写（FR-D-07），默认 null 全部可写 = v1 行为 -->
      <template v-else>
        <div
          v-for="(char, index) in cells"
          :key="`${index}-${char}`"
          class="composition-cell"
        >
          <TianZiGeWriter
            :ref="(el: unknown) => setCellRef(el, index)"
            v-bind="$attrs"
            :character="char"
            :show-pinyin="showPinyin"
            :pinyin-tone-type="pinyinToneType"
            :pinyin-position="pinyinPosition"
            :pinyin-source="cellPinyinSources[index] ?? null"
            :enable-assessment="enableAssessment"
            :assessment-mode="assessmentMode"
            :assessment-threshold="assessmentThreshold"
            :disabled="isCellDisabled(index) || attrsDisabled"
            @stroke="(stroke: Stroke) => emit('cellStroke', { index, stroke })"
            @change="(strokes: Stroke[]) => emit('cellChange', { index, strokes })"
            @first-stroke="onCellFirstStroke(index, $event.time)"
          />
        </div>
      </template>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, watch, onMounted, useAttrs } from 'vue'
import TianZiGeWriter from './TianZiGeWriter.vue'
import { splitChars } from '../utils/splitChars'
import { createSessionId } from '../utils/sessionId'
import { convertPinyin } from '../utils/convertPinyin'
import type { PinyinResult, PinyinToneType } from '../utils/convertPinyin'
import type {
  SessionCell,
  Stroke,
  WriterMetrics,
  WritingSession,
  CellStatus,
  WriterExposed,
  SessionManifest,
  ManifestFileEntry,
  BatchExport,
} from '../types/writing'

// ---- props（PRD-v2-多字篇章 7.4 会话 API：P0 子集 + P1 FR-AI/FR-D 增强）----
const props = withDefaults(
  defineProps<{
    /** 范字文本；空则单字模式（FR-D-01） */
    text?: string
    /** 排列方式：auto 自动换行 / row 单行 / scroll 单行+横向滚动（FR-D-02） */
    layout?: 'auto' | 'row' | 'scroll'
    /** 拼音层显隐，逐格透传（FR-D-08），默认关闭 */
    showPinyin?: boolean
    /** 单次会话格数上限（TC-D-02，默认 50），超限截断并提示分批 */
    maxChars?: number
    /** 声调呈现方式（透传给每格） */
    pinyinToneType?: PinyinToneType
    /** 拼音层位置（透传给每格） */
    pinyinPosition?: 'top' | 'bottom'
    // ---- P1 新增（全部默认关闭 → v1 零回归）----
    /** 评分总开关（FR-AI-03：开启时 submit 回传 assessment；关闭时不带该字段） */
    enableAssessment?: boolean
    /** 只判笔顺 / 含字形相似度（FR-AI-06） */
    assessmentMode?: 'order' | 'full'
    /** 置信度阈值（FR-AI-09，默认 0.6） */
    assessmentThreshold?: number
    /** FR-D-05：会话级示范媒体（音频/视频 URL 或本地文件地址；图片按静态示范图处理） */
    mediaSrc?: string | null
  }>(),
  {
    text: '',
    layout: 'auto',
    showPinyin: false,
    maxChars: 50,
    pinyinToneType: 'symbol',
    pinyinPosition: 'top',
    enableAssessment: false,
    assessmentMode: 'order',
    assessmentThreshold: 0.6,
    mediaSrc: null,
  },
)

defineOptions({ inheritAttrs: false })

// 父组件经 $attrs 传入的 disabled（如 <CompositionWriter disabled>）：
// 与 focusCell 的逐格禁写合并，避免显式 :disabled 遮蔽父层透传（P0 行为保持）
const attrs = useAttrs()
const attrsDisabled = computed(() => {
  const v = (attrs as Record<string, unknown>).disabled
  return v !== undefined && v !== false
})

// v1 单格组件的 stroke/change 事件逐格冒泡并携带 index（父层可定位到格）；
// sessionSubmit 为整段提交（PRD 7.4）；limitExceeded 为 maxChars 超限提示（TC-D-02）
const emit = defineEmits<{
  (e: 'cellStroke', payload: { index: number; stroke: Stroke }): void
  (e: 'cellChange', payload: { index: number; strokes: Stroke[] }): void
  (e: 'sessionSubmit', session: WritingSession): void
  (e: 'limitExceeded', payload: { requested: number; maxChars: number }): void
}>()

// ===================== 范字切分与格阵列（FR-D-01 / TC-D-02）=====================
const allChars = computed(() => splitChars(props.text))
const cells = computed(() => allChars.value.slice(0, props.maxChars))

watch(
  () => allChars.value.length,
  (len) => {
    if (len > props.maxChars) {
      emit('limitExceeded', { requested: len, maxChars: props.maxChars })
      console.warn(
        `[CompositionWriter] 范字数 ${len} 超过 maxChars=${props.maxChars}，仅渲染前 ${props.maxChars} 格；请分批练习（TC-D-02）`,
      )
    }
  },
  { immediate: true },
)
// =====================================================================

// ===================== 逐格拼音对齐（FR-D-08）=====================
// 整句转换一次（convertPinyin 缓存生效），多音字按整句上下文消歧：
// '银行' → 银=yín、行=háng；逐格对齐 PinyinResult.items（PRD 第 8 节"供按字对齐渲染"）。
const contextPinyin = computed(() => convertPinyin(props.text, props.pinyinToneType))

const cellPinyinSources = computed<PinyinResult[]>(() => {
  // splitChars 与 items 的对齐规则一致：剔除空白项后按序对应
  const nonBlankItems = contextPinyin.value.items.filter((it) => !/\s/.test(it.char))
  return cells.value.map((char, i) => {
    const item = nonBlankItems[i]
    if (item && item.char === char) {
      return {
        text: item.pinyin,
        items: [item],
        status: contextPinyin.value.status,
      }
    }
    // 兜底：对齐失败（理论不可达）时退回单字转换
    return convertPinyin(char, props.pinyinToneType)
  })
})
// =====================================================================

// ---- 逐格实例引用（数据隔离的读取通道）----
const singleRef = ref<WriterExposed | null>(null)
const cellRefs = ref<(WriterExposed | null)[]>([])
function setCellRef(el: unknown, index: number): void {
  cellRefs.value[index] = (el as WriterExposed | null) ?? null
}

function writerAt(index: number): WriterExposed | null {
  if (cells.value.length === 0) return index === 0 ? singleRef.value : null
  return cellRefs.value[index] ?? null
}

// ===================== P1 · FR-D-05 示范媒体与时序对齐 =====================
/** 各格首笔时间戳（performance.now()，来自每格 firstStroke 事件） */
const firstStrokeAt = ref<Map<number, number>>(new Map())
/** 媒体播完时间戳（ended 事件）；未配置 / 未播完 / 失败为 null（activationMs 记 null，不阻塞书写） */
const mediaEndedAt = ref<number | null>(null)

/** 媒体类型推断：视频 / 音频以 ended 对齐；图片为静态示范图（无 ended，activationMs 记 null） */
const mediaKind = computed<'video' | 'audio' | 'image'>(() => {
  const src = (props.mediaSrc ?? '').toLowerCase()
  if (/^data:(video|audio|image)\//.test(src)) {
    return src.startsWith('data:video/') ? 'video' : src.startsWith('data:image/') ? 'image' : 'audio'
  }
  if (/\.(mp4|webm|mov|m4v|mkv)$/.test(src)) return 'video'
  if (/\.(png|jpe?g|gif|webp|svg|bmp)$/.test(src)) return 'image'
  // 其余（含 blob: / 无后缀 URL）默认按音频处理
  return 'audio'
})

function onMediaEnded(): void {
  mediaEndedAt.value = performance.now()
}

function onMediaError(): void {
  // FR-D-05 验收：媒体失败 activationMs=null，无错误弹窗，不阻塞书写
  mediaEndedAt.value = null
  console.warn(
    `[CompositionWriter] 示范媒体加载/播放失败：${props.mediaSrc}（activationMs 记 null，书写不受影响）`,
  )
}

function onCellFirstStroke(index: number, time: number): void {
  firstStrokeAt.value.set(index, time)
}

/** activationMs = 首笔时间 − 媒体播完时间（可为负：先落笔后媒体播完）；任一缺失为 null */
function computeActivationMs(first: number | null, ended: number | null): number | null {
  if (first === null || ended === null) return null
  return Math.round(first - ended)
}

watch(
  () => props.mediaSrc,
  () => {
    mediaEndedAt.value = null
    firstStrokeAt.value.clear()
  },
)
watch(
  () => props.text,
  () => firstStrokeAt.value.clear(),
)
// =====================================================================

// ===================== P1 · FR-D-07 跨格操作（focusCell / undoCell）=====================
/** 当前获焦格；null = 全部可写（默认，v1 行为）。获焦后其余格禁写（「跳到下一格」语义） */
const activeCellIndex = ref<number | null>(null)

function isCellDisabled(index: number): boolean {
  return activeCellIndex.value !== null && index !== activeCellIndex.value
}

/** 聚焦第 index 格（越界自动收敛）；单格模式无跨格焦点，调用无效 */
function focusCell(index: number): void {
  const max = cells.value.length - 1
  if (max < 0) return
  activeCellIndex.value = Math.min(Math.max(0, index), max)
}

/** 跳到下一格（从未聚焦时跳到第 0 格） */
function focusNextCell(): void {
  focusCell((activeCellIndex.value ?? -1) + 1)
}

/** 释放焦点：全部格恢复可写 */
function releaseFocus(): void {
  activeCellIndex.value = null
}

/** 单格撤销：撤销仅作用于该格（FR-D-07） */
function undoCell(index: number): void {
  writerAt(index)?.undo()
}
// =====================================================================

// ---- 会话 ID（TC-D-03：UUID v4 全局唯一；v1 stroke.id=Date.now() 保持原状）----
const sessionId = ref('')
onMounted(() => {
  sessionId.value = createSessionId()
})
function ensureSessionId(): string {
  if (!sessionId.value) sessionId.value = createSessionId()
  return sessionId.value
}

// ===================== 会话聚合（FR-D-03 / PRD 第 8 节）=====================
function buildCell(
  index: number,
  char: string,
  writer: WriterExposed | null,
  includeImages: boolean,
): SessionCell {
  const metrics: WriterMetrics | null = writer ? writer.getMetrics() : null
  const status: CellStatus =
    metrics && metrics.strokeCount > 0 ? 'written' : 'skipped'

  const cell: SessionCell = {
    index,
    char,
    status,
    metrics,
    images: { final: null, traces: null, strokes: [] },
  }

  if (writer && includeImages) {
    cell.images.final = writer.exportImage(false)
    cell.images.traces = writer.exportImage(true)
    cell.images.strokes = writer
      .getStrokes()
      .map((s, si) => ({
        id: s.id,
        durationMs: s.endTime - s.startTime,
        erased: s.erased,
        file: writer.exportStroke(si) as File,
      }))
  }
  // SessionCell.pinyin（PRD 第 8 节，来自主题 E）：拼音开启时从每格 getPinyin() 取
  if (writer && props.showPinyin) {
    cell.pinyin = writer.getPinyin()
  }
  // SessionCell.assessment（PRD 第 8 节，来自主题 A / FR-AI-03）：
  // 评分开启时通过 submit（sessionSubmit）回传；关闭时不带该字段（v1 行为不变）
  if (writer && props.enableAssessment) {
    const a = writer.getAssessment()
    if (a) cell.assessment = a
  }
  // SessionCell.activationMs（FR-D-05）：首笔 − 媒体播完；无媒体/未落笔/媒体失败为 null
  cell.activationMs = computeActivationMs(
    firstStrokeAt.value.get(index) ?? null,
    mediaEndedAt.value,
  )
  return cell
}

function buildSession(includeImages: boolean): WritingSession {
  const sessionCells: SessionCell[] = []
  if (cells.value.length === 0) {
    sessionCells.push(buildCell(0, '', singleRef.value, includeImages))
  } else {
    cells.value.forEach((char, index) => {
      sessionCells.push(buildCell(index, char, writerAt(index), includeImages))
    })
  }
  const totalDurationMs = sessionCells.reduce(
    (sum, c) => sum + (c.metrics?.totalWriting ?? 0),
    0,
  )
  return {
    sessionId: ensureSessionId(),
    text: props.text,
    createdAt: Date.now(),
    totalDurationMs,
    cells: sessionCells,
    // WritingSession.media（FR-D-05）：会话级示范媒体与播完时间戳；未配置时缺省
    ...(props.mediaSrc ? { media: { src: props.mediaSrc, endedAt: mediaEndedAt.value } } : {}),
  }
}

/**
 * 主动获取会话数据（PRD 7.4 getSession）。
 * includeImages=false（默认）时不生成 File，适合高频轮询；
 * 提交/归档场景传 true，按 FR-D-03 输出整图与逐笔 File。
 */
function getSession(includeImages = false): WritingSession {
  return buildSession(includeImages)
}

/** 整段提交（FR-D-03 验收第 2、3 条）：携带图像明细 emit sessionSubmit */
function submitSession(): WritingSession {
  const session = buildSession(true)
  emit('sessionSubmit', session)
  return session
}

// ===================== P1 · FR-D-06 批量导出与清单（manifest）=====================
/** 按 FR-D-06 命名约定重命名导出文件：`{sessionId}-{index}-{type}.png` */
function renameToFile(file: File, name: string): File {
  return new File([file], name, { type: file.type || 'image/png' })
}

/**
 * 批量导出会话：逐格图像（按 `{sessionId}-{index}-{type}.png` 命名，type ∈ final|traces|stroke-N）
 * + `session-manifest.json`（含逐格指标、assessment/activationMs/pinyin 摘要与文件清单）。
 * 命名与 src-tauri save_session 的笔画主键约定 `{session_id}:{char_index}:{i}` 同源对齐（TC-D-04）。
 * @param includeImages false 时只生成 manifest（图像 File 为空），适合无 Canvas 环境轮询
 */
function exportBatch(includeImages = true): BatchExport {
  const session = buildSession(includeImages)
  const files: File[] = []
  const entries: ManifestFileEntry[] = []

  if (includeImages) {
    for (const cell of session.cells) {
      const base = `${session.sessionId}-${cell.index}`
      if (cell.images.final) {
        const name = `${base}-final.png`
        files.push(renameToFile(cell.images.final, name))
        entries.push({ file: name, type: 'final', cellIndex: cell.index })
      }
      if (cell.images.traces) {
        const name = `${base}-traces.png`
        files.push(renameToFile(cell.images.traces, name))
        entries.push({ file: name, type: 'traces', cellIndex: cell.index })
      }
      cell.images.strokes.forEach((s, si) => {
        const name = `${base}-stroke-${si}.png`
        files.push(renameToFile(s.file, name))
        entries.push({ file: name, type: 'stroke', cellIndex: cell.index, strokeIndex: si, strokeId: s.id })
      })
    }
  }

  const manifest: SessionManifest = {
    version: 1,
    sessionId: session.sessionId,
    text: session.text,
    createdAt: session.createdAt,
    exportedAt: Date.now(),
    totalDurationMs: session.totalDurationMs,
    ...(session.media ? { media: session.media } : {}),
    cells: session.cells.map((c) => ({
      index: c.index,
      char: c.char,
      status: c.status,
      strokeCount: c.metrics?.strokeCount ?? 0,
      totalDurationMs: c.metrics?.totalWriting ?? 0,
      activationMs: c.activationMs ?? null,
      ...(c.assessment ? { assessment: c.assessment } : {}),
      ...(c.pinyin ? { pinyinText: c.pinyin.text } : {}),
    })),
    files: entries,
  }
  const manifestFile = new File([JSON.stringify(manifest, null, 2)], 'session-manifest.json', {
    type: 'application/json',
  })
  return { files, manifest, manifestFile }
}
// =====================================================================

// ===================== 跨格操作（FR-D-07 的 P0 最小集）=====================
/** 重置单格：只清该格，不影响其他格（FR-D-07） */
function resetCell(index: number): void {
  writerAt(index)?.reset()
}

/** 重置全部并开启新会话（新 sessionId，TC-D-03） */
function resetAll(): void {
  if (cells.value.length === 0) {
    singleRef.value?.reset()
  } else {
    cellRefs.value.forEach((w) => w?.reset())
  }
  sessionId.value = createSessionId()
}
// =====================================================================

defineExpose({
  getSession,
  submitSession,
  resetCell,
  resetAll,
  // P1：FR-D-06 批量导出与清单
  exportBatch,
  // P1：FR-D-07 跨格操作
  focusCell,
  focusNextCell,
  releaseFocus,
  undoCell,
})
</script>

<style scoped>
/* FR-D-05 会话级示范媒体区：纵向排在格阵列上方，不遮挡书写区 */
.composition-root {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.composition-media-el {
  max-width: 320px;
  width: 100%;
}

.composition-media-img {
  max-width: 320px;
  max-height: 200px;
  object-fit: contain;
}

/* FR-D-02 多格布局：横向排列；auto 自动换行；scroll 单行横向滚动；
   每格上方拼音/标注区由 TianZiGeWriter 内部拼音层承担，不遮挡书写区 */
.composition-writer {
  display: flex;
  align-items: flex-start;
}

.composition-writer.layout-auto {
  flex-wrap: wrap;
  row-gap: 12px;
}

.composition-writer.layout-row {
  flex-wrap: nowrap;
}

.composition-writer.layout-scroll {
  flex-wrap: nowrap;
  overflow-x: auto;
  padding-bottom: 4px;
}

.composition-cell {
  display: inline-flex;
  flex: none;
}
</style>
