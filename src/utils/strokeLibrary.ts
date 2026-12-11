/**
 * 标准笔画序列字库访问层（FR-AI-01）。
 *
 * 双层数据源：
 * 1. 内置常用字库（src/data/builtinStrokes.ts，首版演示子集，随构建产物打包、离线可用、禁止运行时联网拉取）；
 * 2. 外部注入层（registerStrokes / registerStrokeLibrary）：教材 / 研究机构自带标准笔画数据，
 *    注入优先于内置，可覆盖内置条目（PRD Q3 教材笔顺差异的裁决机制）。
 *
 * 查找规则：外部注入 → 内置 → null（「无数据」标记而非异常，FR-AI-01 验收第 2 条）。
 */

import { BUILTIN_STROKE_LIBRARY } from '../data/builtinStrokes'
import type { StrokeTemplate } from '../types/writing'

/** 外部注入层：char → 标准笔画序列（覆盖内置） */
const externalLibrary = new Map<string, StrokeTemplate[]>()

/** 内置字库（模块加载后只读）：char → StrokeTemplate[] */
const builtinLibrary = new Map<string, StrokeTemplate[]>(Object.entries(BUILTIN_STROKE_LIBRARY))

/**
 * 查询范字的标准笔画序列。
 * @returns 有序笔画序列（数组顺序即规范笔顺）；字库无此字返回 null（不抛异常）
 */
export function getStandardStrokes(char: string): StrokeTemplate[] | null {
  if (!char) return null
  return externalLibrary.get(char) ?? builtinLibrary.get(char) ?? null
}

/** 范字是否在字库内（外部注入或内置） */
export function hasStandardStrokes(char: string): boolean {
  return getStandardStrokes(char) !== null
}

/**
 * 注入 / 覆盖单字标准笔画序列（FR-AI-01 外部注入接口）。
 * 注入数据不做合法性强校验，但空序列按无效处理（保持「无数据」语义）。
 */
export function registerStrokes(char: string, strokes: StrokeTemplate[]): void {
  if (!char || !Array.isArray(strokes) || strokes.length === 0) {
    console.warn(`[strokeLibrary] registerStrokes: '${char}' 注入无效（空字或空序列），已忽略`)
    return
  }
  externalLibrary.set(char, strokes)
}

/** 批量注入：返回实际注册的字数（无效条目跳过） */
export function registerStrokeLibrary(entries: Record<string, StrokeTemplate[]>): number {
  let count = 0
  for (const [char, strokes] of Object.entries(entries)) {
    const before = externalLibrary.has(char)
    registerStrokes(char, strokes)
    if (externalLibrary.has(char) && !before) count += 1
    else if (externalLibrary.has(char)) count += 1
  }
  return count
}

/**
 * 移除某字的外部注入（若有内置条目则回落到内置；无内置则回到「无数据」）。
 * @returns 是否移除了外部注入
 */
export function removeStandardStrokes(char: string): boolean {
  return externalLibrary.delete(char)
}

/** 清空全部外部注入（内置字库不受影响） */
export function clearExternalStrokes(): void {
  externalLibrary.clear()
}

/** 内置字库覆盖的字符列表（测试与调试用） */
export function getBuiltinChars(): string[] {
  return [...builtinLibrary.keys()]
}

/** 字库总条目数（内置 + 外部注入，测试与体积观测用，TC-AI-04） */
export function getStrokeLibrarySize(): number {
  return builtinLibrary.size + externalLibrary.size
}
