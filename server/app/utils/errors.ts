// utils/errors.ts — 兼容层：re-export services/util.ts 的 ApiError + err
// 单一权威源在 services/util.ts，本文件仅为保持既有 import 路径兼容
export { ApiError, err } from '../services/util.js'
export type { ApiError as ApiErrorType } from '../services/util.js'
