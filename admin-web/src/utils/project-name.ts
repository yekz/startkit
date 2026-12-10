/** 项目名称：运行时唯一源＝系统设置 system.project_name（默认见 canon.d/config.yaml）。 */
let current = '示例项目'

export function projectName(): string {
  return current
}

/** 登录页 / 会话刷新时用 admin.loginQr / admin.me 的 project_name 覆盖，缺省保持 canon 默认值。 */
export function setProjectName(v: unknown): void {
  if (typeof v === 'string' && v.trim()) current = v.trim()
}
