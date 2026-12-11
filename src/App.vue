<template>
  <div class="page">
    <h1>田字格书写 v2 · P0（拼音标注 + 多字篇章）</h1>
    <p class="note">所有 v2 能力默认关闭；不传新 props 时组件行为与 v1 完全一致。</p>

    <!-- 1. v1 纯模式：不传任何 v2 props，零回归基线 -->
    <section class="panel">
      <h2>① 单格自由书写（v1 默认，无拼音层）</h2>
      <TianZiGeWriter :grid-size="280" />
    </section>

    <!-- 2. 单格 + 拼音标注（FR-V2-04：外部受控开关） -->
    <section class="panel">
      <h2>② 单格 + 拼音标注</h2>
      <div class="controls">
        <label>
          <input v-model="pinyinOn" type="checkbox" /> 显示拼音（默认关闭）
        </label>
        <label>
          位置
          <select v-model="pinyinPosition">
            <option value="top">top</option>
            <option value="bottom">bottom</option>
          </select>
        </label>
        <label>
          声调
          <select v-model="toneType">
            <option value="symbol">symbol</option>
            <option value="num">num</option>
            <option value="none">none</option>
          </select>
        </label>
        <input v-model="character" class="char-input" maxlength="8" placeholder="范字，如：好" />
      </div>
      <TianZiGeWriter
        ref="pinyinWriterRef"
        :grid-size="280"
        :character="character"
        :show-pinyin="pinyinOn"
        :pinyin-tone-type="toneType"
        :pinyin-position="pinyinPosition"
        show-reference
        @pinyin-change="lastPinyin = $event"
      />
      <div v-if="lastPinyin" class="debug">
        pinyinChange → text: {{ lastPinyin.text }}，status: {{ lastPinyin.status }}，items:
        {{ lastPinyin.items.length }}
      </div>
    </section>

    <!-- 3. 多字篇章（FR-D-01~04：切分、格阵列、逐格隔离、会话聚合；P1：FR-D-05/06/07） -->
    <section class="panel">
      <h2>③ 多字篇章容器</h2>
      <div class="controls">
        <input v-model="compositionText" class="text-input" placeholder="范字文本，如：你好世界" />
        <label>
          <input v-model="compositionPinyin" type="checkbox" /> 显示拼音（默认关闭）
        </label>
        <label>
          <input v-model="compositionAssess" type="checkbox" /> 笔顺评分（默认关闭）
        </label>
        <label>
          排列
          <select v-model="compositionLayout">
            <option value="auto">auto（换行）</option>
            <option value="row">row（单行）</option>
            <option value="scroll">scroll（横向滚动）</option>
          </select>
        </label>
        <input v-model="compositionMediaSrc" class="text-input" placeholder="示范媒体 URL（FR-D-05，可空）" />
        <button @click="onSubmitSession">提交会话</button>
        <button @click="onResetAll">重置全部</button>
        <button @click="onFocusNext">跳到下一格</button>
        <button @click="onReleaseFocus">释放焦点</button>
        <button @click="onExportBatch">导出批次（manifest）</button>
      </div>
      <CompositionWriter
        ref="compositionRef"
        :text="compositionText"
        :layout="compositionLayout"
        :show-pinyin="compositionPinyin"
        :enable-assessment="compositionAssess"
        :media-src="compositionMediaSrc || null"
        :grid-size="180"
        show-reference
        @session-submit="session = $event"
        @limit-exceeded="limitInfo = $event"
      />
      <div v-if="limitInfo" class="debug warn">
        范字数 {{ limitInfo.requested }} 超过上限 {{ limitInfo.maxChars }}，仅渲染前
        {{ limitInfo.maxChars }} 格（TC-D-02）
      </div>
      <pre v-if="session" class="debug">{{ sessionSummary }}</pre>
      <pre v-if="batchSummary" class="debug">{{ batchSummary }}</pre>
    </section>

    <!-- 4. 单格 AI 评分（FR-AI-02/03/06/07/08/09，全部默认关闭） -->
    <section class="panel">
      <h2>④ 单格 AI 笔顺评分</h2>
      <div class="controls">
        <input v-model="assessChar" class="char-input" maxlength="2" placeholder="范字，如：十" />
        <label>
          <input v-model="assessOn" type="checkbox" /> 开启评分（默认关闭）
        </label>
        <label>
          模式
          <select v-model="assessMode">
            <option value="order">order（只判笔顺）</option>
            <option value="full">full（含字形相似度）</option>
          </select>
        </label>
        <label>
          置信度阈值
          <input v-model.number="assessThreshold" type="number" min="0" max="1" step="0.05" class="num-input" />
        </label>
        <label>
          <input v-model="assessOverlay" type="checkbox" /> 错误笔可视化覆盖层（默认关闭）
        </label>
      </div>
      <TianZiGeWriter
        :grid-size="280"
        :target-char="assessChar"
        :enable-assessment="assessOn"
        :assessment-mode="assessMode"
        :assessment-threshold="assessThreshold"
        :show-assessment-overlay="assessOverlay"
        show-reference
        @assessed="lastAssessed = $event"
      />
      <pre v-if="lastAssessed" class="debug">{{ assessSummary }}</pre>
    </section>
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import TianZiGeWriter from './components/TianZiGeWriter.vue'
import CompositionWriter from './components/CompositionWriter.vue'
import type { PinyinResult, PinyinToneType } from './utils/convertPinyin'
import type { WritingSession, WriterExposed, AssessmentResult } from './types/writing'

// ---- 单格拼音演示 ----
const pinyinOn = ref(false)
const character = ref('好')
const toneType = ref<PinyinToneType>('symbol')
const pinyinPosition = ref<'top' | 'bottom'>('top')
const pinyinWriterRef = ref<WriterExposed | null>(null)
const lastPinyin = ref<PinyinResult | null>(null)

// ---- 多字篇章演示 ----
const compositionText = ref('你好世界')
const compositionPinyin = ref(false)
const compositionAssess = ref(false)
const compositionMediaSrc = ref('')
const compositionLayout = ref<'auto' | 'row' | 'scroll'>('auto')
const compositionRef = ref<InstanceType<typeof CompositionWriter> | null>(null)
const session = ref<WritingSession | null>(null)
const limitInfo = ref<{ requested: number; maxChars: number } | null>(null)
const batchSummary = ref('')

const sessionSummary = computed(() => {
  const s = session.value
  if (!s) return ''
  return JSON.stringify(
    {
      sessionId: s.sessionId,
      text: s.text,
      createdAt: s.createdAt,
      totalDurationMs: Math.round(s.totalDurationMs),
      media: s.media ?? null,
      cells: s.cells.map((c) => ({
        index: c.index,
        char: c.char,
        status: c.status,
        strokeCount: c.metrics?.strokeCount ?? 0,
        activationMs: c.activationMs ?? null,
        orderCorrect: c.assessment?.orderCorrect ?? null,
        imageFiles: [
          c.images.final ? 'final.png' : null,
          c.images.traces ? 'traces.png' : null,
        ].filter(Boolean),
        strokeFileCount: c.images.strokes.length,
      })),
    },
    null,
    2,
  )
})

// ---- 单格 AI 评分演示（FR-AI，全部默认关闭）----
const assessChar = ref('十')
const assessOn = ref(false)
const assessMode = ref<'order' | 'full'>('full')
const assessThreshold = ref(0.6)
const assessOverlay = ref(false)
const lastAssessed = ref<AssessmentResult | null>(null)

const assessSummary = computed(() => {
  const a = lastAssessed.value
  if (!a) return ''
  return JSON.stringify(
    {
      status: a.status,
      orderCorrect: a.orderCorrect,
      firstErrorStrokeIndex: a.firstErrorStrokeIndex,
      shapeScore: a.shapeScore,
      confidence: Number(a.confidence.toFixed(2)),
      perStroke: a.perStroke.map((p) => ({ index: p.index, diagnosis: p.diagnosis, note: p.note })),
      targetChar: a.targetChar,
      reason: a.reason ?? null,
    },
    null,
    2,
  )
})

function onSubmitSession(): void {
  session.value = compositionRef.value?.submitSession() ?? null
}

function onResetAll(): void {
  compositionRef.value?.resetAll()
  session.value = null
}

function onFocusNext(): void {
  compositionRef.value?.focusNextCell()
}

function onReleaseFocus(): void {
  compositionRef.value?.releaseFocus()
}

function onExportBatch(): void {
  const batch = compositionRef.value?.exportBatch(false)
  if (!batch) return
  batchSummary.value = JSON.stringify(
    {
      manifestFile: batch.manifestFile.name,
      fileCount: batch.files.length,
      manifest: {
        version: batch.manifest.version,
        sessionId: batch.manifest.sessionId,
        cells: batch.manifest.cells.length,
        files: batch.manifest.files,
        media: batch.manifest.media ?? null,
      },
    },
    null,
    2,
  )
}
</script>

<style scoped>
.page {
  max-width: 1080px;
  margin: 0 auto;
  padding: 24px 16px;
  font-family: 'Microsoft YaHei', 'PingFang SC', sans-serif;
  color: #333;
}

.note {
  color: #888;
  font-size: 13px;
}

.panel {
  margin-top: 24px;
  padding: 16px;
  border: 1px solid #e5dfD2;
  border-radius: 8px;
  background: #fffdf8;
}

.panel h2 {
  margin: 0 0 12px;
  font-size: 16px;
  color: #b0402e;
}

.controls {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
  margin-bottom: 12px;
  font-size: 14px;
}

.char-input,
.text-input,
.num-input {
  padding: 4px 8px;
  border: 1px solid #d9d2c5;
  border-radius: 4px;
  font-size: 14px;
}

.char-input {
  width: 160px;
}

.text-input {
  width: 260px;
}

.num-input {
  width: 70px;
}

button {
  padding: 5px 14px;
  border: 1px solid #b0402e;
  border-radius: 4px;
  background: #fff;
  color: #b0402e;
  cursor: pointer;
}

button:hover {
  background: #b0402e;
  color: #fff;
}

.debug {
  margin-top: 10px;
  padding: 8px 10px;
  font-size: 12px;
  background: #f5f0e8;
  border-radius: 4px;
  white-space: pre-wrap;
  word-break: break-all;
}

.debug.warn {
  color: #b0402e;
  background: #fbeae6;
}
</style>
