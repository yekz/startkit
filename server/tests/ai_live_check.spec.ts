// server/tests/ai_live_check.spec.ts
// 待办 docs/system/待办.md「表单 AI 核验出口转 Data URL 后，真实 DashScope 侧接受度未经真连联验」行。
//
// 桩级规格（form_submission_inspect_image_url.spec.ts）锁的是「我们下发了什么形态」，
// 证不了「真实服务商照单全收了吗」——桩可以比真服务商宽容，也可以比它严格。本规格补的就是这一段：
// 拿真图字节走真出口（toAiImageInput → qwenVl → parseStructured），打真 DashScope。
//
// 默认 skip：不进门禁、不产生第三方计费、不外发任何图片。开闸三条件（同时满足才真跑）：
//   AI_LIVE_CHECK=1
//   AI_LIVE_IMAGE=<本地图片绝对路径>（jpeg/png/webp；真图由执行人自备，本仓库不内置样例图）
//   QWEN_API_KEY 非空（进程 env，或 system_configs 的 ai.qwen_api_key）
// 复验姿势（未来换图床后端 OSS/S3 时同一条命令）：
//   cd server && set -a && . ./.env && set +a \
//     && AI_LIVE_CHECK=1 AI_LIVE_IMAGE=/绝对路径/现场图.jpg node --import tsx tests/run_japa.ts
import { test } from '@japa/runner'
import assert from 'node:assert/strict'
import { copyFileSync, existsSync, mkdirSync, rmSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'

const LIVE_IMAGE = String(process.env.AI_LIVE_IMAGE ?? '').trim()
const LIVE_ON = process.env.AI_LIVE_CHECK === '1' && !!LIVE_IMAGE && existsSync(LIVE_IMAGE)

/** 与 inspectImages 默认口径同源的规则文本（真连只验接受度，不验规则判定质量）。 */
const RULE_TEXT = '场景整洁、无杂物、无明显污渍'

/** 联验证据打到终端（不落库、不入 git；跑一次留一次的现场记录）。 */
function evidence(msg: string): void {
  console.log(`[ai-live] ${msg}`)
}

test.group('表单 AI 核验出口 · 真连联验（默认 skip）', (group) => {
  /** 拷进 uploads 根后的相对 key，teardown 删除。 */
  let rel = ''

  group.teardown(async () => {
    if (!rel) return
    const { uploadDir } = await import('../app/services/upload.js')
    const abs = join(uploadDir(), rel)
    if (existsSync(abs)) rmSync(abs)
  })

  const t = test('真图 → Data URL → 真 DashScope：必须返回可解析 JSON 且非降级', async () => {
    const { toAiImageInput, inspectImages, qwenVl } = await import('../app/services/ai-shared.js')
    const { aiQwenApiKey, aiQwenVlModel } = await import('../app/services/ConfigService.js')
    const { uploadDir } = await import('../app/services/upload.js')

    assert.ok(await aiQwenApiKey(), 'QWEN_API_KEY 为空：真连无法发请求（env 或 system_configs 二选一给值）')

    const src = statSync(LIVE_IMAGE)
    assert.ok(src.isFile(), `AI_LIVE_IMAGE 不是文件：${LIVE_IMAGE}`)
    const ext = LIVE_IMAGE.slice(LIVE_IMAGE.lastIndexOf('.')).toLowerCase()
    assert.ok(['.jpg', '.jpeg', '.png', '.webp'].includes(ext), `出口 MIME 白名单外的扩展名不做真连：${ext}`)

    // 落进 uploads 根的独立探针名（不覆盖业务图，teardown 删）
    rel = `photos/ai-live-probe-${process.pid}${ext}`
    const abs = join(uploadDir(), rel)
    mkdirSync(dirname(abs), { recursive: true })
    copyFileSync(LIVE_IMAGE, abs)

    const dataUrl = await toAiImageInput(`/uploads/${rel}`)
    assert.ok(dataUrl, '出口归一返回 null：真图字节读不到或超预算，桩级之外的真实敞口')
    assert.match(dataUrl as string, /^data:image\/(jpeg|png|webp);base64,/, '出口形态必须是白名单 MIME 的 Data URL')
    evidence(`模型 ${await aiQwenVlModel()} · 图片字节 ${src.size} B → Data URL ${(dataUrl as string).length} B（编码后）· MIME 前缀 ${(dataUrl as string).slice(0, 25)}`)

    // 裸调用 qwenVl 而非走 inspectImages：后者对外只给短原因段（`HTTP 400 Arrearage`）、留痕只给归类后的 detail，
    // 真连要的是服务商应答原文（状态码之外的整段），只有这一层拿得到。
    let rawErr = ''
    const started = Date.now()
    try {
      const text = await qwenVl(dataUrl as string, `请根据规则「${RULE_TEXT}」审查照片，只输出 JSON：{"score":0-100整数,"passed":布尔,"issues":[{"desc":"","suggestion":""}],"summary":"一句话结论"}`)
      evidence(`qwenVl 成功 · 往返 ${Date.now() - started} ms · 原文 ${String(text).slice(0, 300)}`)
    } catch (e) {
      rawErr = String((e as Error).message)
      evidence(`qwenVl 抛错 · 往返 ${Date.now() - started} ms · ${rawErr}`)
    }

    const res = await inspectImages(`/uploads/${rel}`, RULE_TEXT, 80)
    evidence(`终态 ${JSON.stringify({ ok: res.ok, fallback: res.fallback, score: res.score, passed: res.passed, summary: res.summary, issues: res.issues.length, msg: res.msg })}`)

    assert.equal(res.fallback, false, `真连不得落降级人工（fallback=true 即服务商侧拒收/解析失败）：${res.msg ?? ''}${rawErr ? ` ｜服务商原文：${rawErr}` : ''}`)
    assert.equal(res.ok, true, `服务商应答须被 parseStructured 解成对象：${res.msg ?? ''}`)
    assert.ok(Number.isFinite(res.score) && res.score >= 0 && res.score <= 100, `score 须在 0..100：实测 ${res.score}`)
    assert.equal(typeof res.passed, 'boolean', 'passed 须为布尔（阈值口径依赖它）')
  })

  if (!LIVE_ON) t.skip(true, '真连未开闸（需 AI_LIVE_CHECK=1 ＋ AI_LIVE_IMAGE 指向本地真图）')
})
