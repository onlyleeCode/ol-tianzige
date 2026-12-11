/**
 * 范字切分（FR-D-01 范字切分与格阵列生成）。
 *
 * P0 默认规则：按 Unicode 码点（Array.from，正确处理代理对）切分，仅剔除空白字符；
 * 标点、英文、数字默认占格。
 *
 * 注意：PRD-v2-多字篇章与素材集成 开放问题 Q3（"标点、英文、数字是否占格？如何占？"）
 * 状态为未决（非阻塞但影响切分）。P0 先按上述默认规则实现，规则集中在此单一函数，
 * Q3 决议后只改这一处即可，不影响调用方。
 */
export function splitChars(text: string): string[] {
  return Array.from(text).filter((c) => !/\s/.test(c))
}
