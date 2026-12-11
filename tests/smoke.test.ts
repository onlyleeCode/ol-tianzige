/**
 * P0 组件冒烟测试（jsdom；jsdom 无 Canvas 2D 实现，v1 initCanvas 在 ctx=null 时安全跳过绘制）。
 * 覆盖：
 * - FR-V2-02/04：拼音层显隐、实时更新、getPinyin/pinyinChange、metrics 与导出不受拼音影响
 * - FR-D-01：text 切分与格阵列生成、空文本单格模式
 * - FR-D-03：逐格实例隔离、会话聚合（未写格 status='skipped'）
 * - FR-D-08：逐格拼音（银行 → yín / háng）
 */
import { describe, it, expect } from 'vitest'
import { mount } from '@vue/test-utils'
import TianZiGeWriter from '../src/components/TianZiGeWriter.vue'
import CompositionWriter from '../src/components/CompositionWriter.vue'

describe('TianZiGeWriter · v1 行为保持（FR-D-04 / TC-V2-05）', () => {
  it('v1 默认渲染：不传任何 v2 props 时无拼音层', () => {
    const w = mount(TianZiGeWriter)
    expect(w.find('.pinyin-layer').exists()).toBe(false)
    // v1 props 默认值保持
    expect(w.props('gridSize')).toBe(420)
    expect(w.props('padding')).toBe(20)
    expect(w.props('strokeColor')).toBe('#1a1a1a')
    expect(w.props('showDiagonals')).toBe(true)
    expect(w.props('showPinyin')).toBe(false)
    // v1 事件通道存在：stroke/change/firstStroke 由书写交互触发，此处验证未误触发
    expect(w.emitted('stroke')).toBeUndefined()
    expect(w.emitted('change')).toBeUndefined()
  })

  it('v1 expose 完整保留（10 个）+ 新增 getPinyin', () => {
    const w = mount(TianZiGeWriter)
    const exposed = Object.keys(w.vm.$.exposed!)
    for (const name of [
      'undo', 'reset', 'clearCanvas', 'getMetrics', 'toDataURL',
      'exportImage', 'exportStroke', 'getStrokes', 'setCanWrite', 'redraw',
    ]) {
      expect(exposed, `expose ${name}`).toContain(name)
    }
    expect(exposed).toContain('getPinyin')
  })

  it('getMetrics 初始值与 v1 一致（未书写）', () => {
    const w = mount(TianZiGeWriter)
    const m = (w.vm.$.exposed as any).getMetrics()
    expect(m).toEqual({ strokeCount: 0, totalWriting: 0, avgWriting: 0, strokes: [] })
  })
})

describe('TianZiGeWriter · 拼音标注层（FR-V2-02/04）', () => {
  it('showPinyin=true + character=好 → 显示 hǎo', () => {
    const w = mount(TianZiGeWriter, {
      props: { character: '好', showPinyin: true },
    })
    const layer = w.find('.pinyin-layer')
    expect(layer.exists()).toBe(true)
    expect(layer.text()).toBe('hǎo')
  })

  it('不传 showPinyin 时即使传入 character 也无拼音层（默认关闭）', () => {
    const w = mount(TianZiGeWriter, { props: { character: '好' } })
    expect(w.find('.pinyin-layer').exists()).toBe(false)
  })

  it('范字变化拼音实时更新：好→学（FR-V2-02 验收第 3 条）', async () => {
    const w = mount(TianZiGeWriter, {
      props: { character: '好', showPinyin: true },
    })
    expect(w.find('.pinyin-layer').text()).toBe('hǎo')
    await w.setProps({ character: '学' })
    expect(w.find('.pinyin-layer').text()).toBe('xué')
    // pinyinChange 随变化触发（FR-V2-04）
    const events = w.emitted<{ text: string }[]>('pinyinChange')!
    expect(events.length).toBeGreaterThanOrEqual(2)
    expect(events[events.length - 1][0].text).toBe('xué')
  })

  it('范字清空时拼音层隐藏（FR-V2-02）', async () => {
    const w = mount(TianZiGeWriter, {
      props: { character: '好', showPinyin: true },
    })
    expect(w.find('.pinyin-layer').exists()).toBe(true)
    await w.setProps({ character: '' })
    expect(w.find('.pinyin-layer').exists()).toBe(false)
  })

  it('getPinyin() 返回 PinyinResult：好 → hǎo', () => {
    const w = mount(TianZiGeWriter, { props: { character: '好' } })
    const r = (w.vm.$.exposed as any).getPinyin()
    expect(r.text).toBe('hǎo')
    expect(r.items).toEqual([{ char: '好', pinyin: 'hǎo', isHan: true }])
  })

  it('拼音层不参与 metrics（TC-V2-04）', () => {
    const w = mount(TianZiGeWriter, {
      props: { character: '好', showPinyin: true },
    })
    const m = (w.vm.$.exposed as any).getMetrics()
    expect(m.strokeCount).toBe(0)
    expect(m.totalWriting).toBe(0)
    // 注：导出图内容级验证（图像不含拼音层）需真实 Canvas 实现（浏览器/Tauri WebView），
    // jsdom 无 2D context，属人工/集成验证项。拼音层为独立 DOM 且不在 canvas 内，
    // toDataURL/exportImage 只读取 canvas 内容，结构上不可能包含拼音。
  })

  it('pinyinSource 受控注入：外部拼音源优先于自动转换', () => {
    const source = { text: 'hào', items: [{ char: '好', pinyin: 'hào', isHan: true, overridden: true }], status: 'ok' as const }
    const w = mount(TianZiGeWriter, {
      props: { character: '好', showPinyin: true, pinyinSource: source },
    })
    expect(w.find('.pinyin-layer').text()).toBe('hào')
    expect((w.vm.$.exposed as any).getPinyin().text).toBe('hào')
  })
})

describe('CompositionWriter · 多字篇章（FR-D-01~04）', () => {
  it("text='你好世界' → 4 格，顺序一致（FR-D-01 验收第 1 条）", () => {
    const w = mount(CompositionWriter, {
      props: { text: '你好世界' },
      attrs: { gridSize: 160 },
    })
    expect(w.findAll('.composition-cell').length).toBe(4)
    const session = w.vm.getSession()
    expect(session.cells.map((c) => c.char)).toEqual(['你', '好', '世', '界'])
    expect(session.cells.map((c) => c.index)).toEqual([0, 1, 2, 3])
  })

  it("text='' → 单格自由书写模式（FR-D-01 验收第 2 条）", () => {
    const w = mount(CompositionWriter, { props: { text: '' } })
    expect(w.findAll('.composition-cell').length).toBe(0)
    expect(w.find('.tianzige-container').exists()).toBe(true)
    const session = w.vm.getSession()
    expect(session.cells.length).toBe(1)
    expect(session.cells[0].char).toBe('')
  })

  it('逐格实例相互独立（FR-D-03 结构性隔离）', () => {
    const w = mount(CompositionWriter, {
      props: { text: '你好' },
      attrs: { gridSize: 160 },
    })
    const writers = w.findAllComponents(TianZiGeWriter)
    expect(writers.length).toBe(2)
    // 两个独立组件实例，各自私有 strokes 状态
    expect(writers[0].vm.$.uid).not.toBe(writers[1].vm.$.uid)
    expect((writers[0].vm.$.exposed as any).getStrokes()).toEqual([])
    expect((writers[1].vm.$.exposed as any).getStrokes()).toEqual([])
  })

  it('未书写格 getSession 标记 skipped（FR-D-03 验收第 3 条）', () => {
    const w = mount(CompositionWriter, {
      props: { text: '你好世界' },
      attrs: { gridSize: 160 },
    })
    const session = w.vm.getSession()
    expect(session.cells.length).toBe(4)
    expect(session.cells.every((c) => c.status === 'skipped')).toBe(true)
    expect(session.totalDurationMs).toBe(0)
    // 默认 includeImages=false：不生成 File
    expect(session.cells[0].images.final).toBeNull()
  })

  it('showPinyin=true + text=银行 → 两格分别显示 yín / háng（FR-D-08 验收）', () => {
    const w = mount(CompositionWriter, {
      props: { text: '银行', showPinyin: true },
      attrs: { gridSize: 160 },
    })
    const layers = w.findAll('.pinyin-layer')
    expect(layers.length).toBe(2)
    expect(layers[0].text()).toBe('yín')
    expect(layers[1].text()).toBe('háng')
  })

  it('maxChars 上限截断并触发 limitExceeded（TC-D-02）', () => {
    const w = mount(CompositionWriter, {
      props: { text: '一二三四五六七八九十', maxChars: 4 },
      attrs: { gridSize: 120 },
    })
    expect(w.findAll('.composition-cell').length).toBe(4)
    const events = w.emitted<{ requested: number; maxChars: number }[]>('limitExceeded')!
    expect(events[0][0]).toEqual({ requested: 10, maxChars: 4 })
  })

  it('gridSize 经 $attrs 透传到每一格（FR-D-02 验收第 3 条）', () => {
    const w = mount(CompositionWriter, {
      props: { text: '你好' },
      attrs: { gridSize: 200, strokeWidth: 5 },
    })
    const writers = w.findAllComponents(TianZiGeWriter)
    expect(writers[0].props('gridSize')).toBe(200)
    expect(writers[1].props('strokeWidth')).toBe(5)
  })

  it('resetCell 只清该格接口可用；sessionId 为 UUID 格式（TC-D-03）', () => {
    const w = mount(CompositionWriter, {
      props: { text: '你好' },
      attrs: { gridSize: 160 },
    })
    w.vm.resetCell(0)
    w.vm.resetAll()
    const session = w.vm.getSession()
    // UUID v4 形状（8-4-4-4-12 hex）
    expect(session.sessionId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    )
  })
})
