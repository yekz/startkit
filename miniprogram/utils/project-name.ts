/** 项目名称：运行时唯一源＝系统设置 system.project_name（默认见 canon.d/config.yaml）。 */
const STORAGE_KEY = 'project_name'
const FALLBACK = '示例项目'

export function getProjectName(): string {
  try {
    const v = wx.getStorageSync(STORAGE_KEY) as string
    return v || FALLBACK
  } catch {
    return FALLBACK
  }
}

export function setProjectName(v: string): void {
  try {
    if (v) wx.setStorageSync(STORAGE_KEY, v)
  } catch {
    /* storage 不可用时保留回退值 */
  }
}

/** 分享标题等需要拼接品牌位的场景统一走此函数，禁再写品牌字面量。 */
export function withProjectName(prefix: string, name?: string): string {
  const brand = getProjectName()
  if (name) return `${name} · ${brand}`
  return prefix ? `${prefix} · ${brand}` : brand
}
