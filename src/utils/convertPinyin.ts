/**
 * 拼音转换工具（基于 pinyin-pro，npm 依赖构建期打包，运行期完全离线，无外部请求）。
 *
 * 对齐 PRD-v2-拼音标注与识字辅助：
 * - FR-V2-01：汉字→拼音，默认 toneType='symbol'；非汉字字符（标点/英文/数字/空白）原样保留，不参与转换；
 *   转换失败不抛异常、降级显示原字。
 * - TC-V2-02：按范字字符串缓存转换结果，避免高频输入重复转换。
 * - 第 8 节数据模型：PinyinResult.text 为完整拼音串（如 'nǐ hǎo，Apple 2026'），
 *   items 为逐字符结果；空范字返回 { text:'', items:[] }。
 *
 * 拼接规则（与 PRD 附录 A 验收用例一致）：
 * - 相邻两个汉字的拼音之间插入一个空格；
 * - 非汉字字符按原样直接拼接，不额外加空格。
 *   例：'你好，Apple 2026' -> 'nǐ hǎo，Apple 2026'。
 */

import { pinyin } from 'pinyin-pro'

/** 声调呈现方式（与 pinyin-pro toneType 及 PRD FR-V2-04 一致） */
export type PinyinToneType = 'symbol' | 'num' | 'none'

/** 逐字符拼音项（PRD 第 8 节 PinyinItem） */
export interface PinyinItem {
  /** 原字符 */
  char: string
  /** 拼音；非汉字时为原字符本身 */
  pinyin: string
  /** 是否为汉字 */
  isHan: boolean
  /** 是否被手动覆盖（P1 FR-V2-06 预留字段，P0 恒为 undefined） */
  overridden?: boolean
}

/** 拼音结果（PRD 第 8 节 PinyinResult + 降级状态扩展） */
export interface PinyinResult {
  /** 完整拼音串，如 'nǐ hǎo，Apple 2026'；空范字为 '' */
  text: string
  /** 逐字符结果，供按字对齐渲染 */
  items: PinyinItem[]
  /** 'ok'：正常转换；'undetermined'：异常降级（items 中拼音为原字） */
  status: 'ok' | 'undetermined'
  /** status='undetermined' 时的错误信息 */
  error?: string
}

/** CJK 统一表意文字码位判定（仅在 pinyin-pro 调用失败后的降级路径使用） */
function isHanChar(char: string): boolean {
  const code = char.codePointAt(0)
  if (code === undefined) return false
  return (
    (code >= 0x4e00 && code <= 0x9fff) ||
    (code >= 0x3400 && code <= 0x4dbf) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0x20000 && code <= 0x2ffff)
  )
}

/** 内存缓存：key = `${text}\0${toneType}`（TC-V2-02 按范字字符串缓存） */
const cache = new Map<string, PinyinResult>()

/** 由逐字符项拼接完整拼音串：相邻汉字拼音之间加空格，非汉字原样直拼 */
function joinPinyinItems(items: PinyinItem[]): string {
  let out = ''
  let prevWasHan = false
  for (const item of items) {
    if (item.isHan && prevWasHan) out += ' '
    out += item.pinyin
    prevWasHan = item.isHan
  }
  return out
}

/**
 * 将文本转换为拼音结果。
 *
 * @param text 待转换文本（范字）
 * @param toneType 声调呈现方式：'symbol'（hǎo，默认）、'num'（hao3）、'none'（hao）
 * @returns PinyinResult，异常时不抛出，返回 status='undetermined' 的降级结果
 */
export function convertPinyin(text: string, toneType: PinyinToneType = 'symbol'): PinyinResult {
  // 空范字：直接返回空结果（PRD 第 8 节：空范字返回 { text:'', items:[] }，不抛异常）
  if (text === '') {
    return { text: '', items: [], status: 'ok' }
  }

  const cacheKey = `${text}\0${toneType}`
  const cached = cache.get(cacheKey)
  if (cached) return cached

  const result = buildResult(text, toneType)
  cache.set(cacheKey, result)
  return result
}

/** 执行实际转换（缓存未命中路径） */
function buildResult(text: string, toneType: PinyinToneType): PinyinResult {
  try {
    // type:'all' 返回逐字符 AllData[]：origin/pinyin/num/inZhRange。
    // 整串输入让 pinyin-pro 分词消歧生效（银行→yín háng、行走→xíng zǒu）。
    const all = pinyin(text, { type: 'all', toneType })

    const items: PinyinItem[] = all.map((d) => {
      const isHan = d.inZhRange
      return {
        char: d.origin,
        // 汉字但无拼音结果（字库缺失等）时降级显示原字
        pinyin: isHan && d.pinyin ? d.pinyin : d.origin,
        isHan,
      }
    })

    return { text: joinPinyinItems(items), items, status: 'ok' }
  } catch (err) {
    // 异常降级：不抛出，逐字透传原字（FR-V2-01 验收第 3 条）
    const fallbackItems: PinyinItem[] = Array.from(text).map((char) => ({
      char,
      pinyin: char,
      isHan: isHanChar(char),
    }))
    return {
      text: joinPinyinItems(fallbackItems),
      items: fallbackItems,
      status: 'undetermined',
      error: err instanceof Error ? err.message : String(err),
    }
  }
}

/** 清空拼音缓存（测试或字库切换时使用） */
export function clearPinyinCache(): void {
  cache.clear()
}

/** 获取缓存条目数（测试断言用） */
export function getPinyinCacheSize(): number {
  return cache.size
}
