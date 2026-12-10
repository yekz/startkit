/** JSON.parse 的类型化边界：显式给出期望类型，解析失败返回 fallback，不把 any 漏进业务代码。 */
export function parseJson<T>(raw: string, fallback: T): T {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}