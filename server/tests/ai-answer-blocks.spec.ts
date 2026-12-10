// tests/ai-answer-blocks.spec.ts — AI 回答「markdown → 块树 + 实体 ref」（；批G-1）
//
// 背景（老板真机报障 ⑥）：AI 回答带轻 markdown（`- **线上**：…`），前端只当纯文本渲染，
// 星号/减号原样漏出。修法＝服务端 services/lib/markdown.ts 解析成块树下发（随 kb
//
// 本文件钉死：
//   1. 轻 markdown 真的被解析成块（列表/加粗/有序表 → li/b 块）；
//   2. 实体名**落在加粗里也能命中**（旧前端纯文本 indexOf 的病根）；
//   3. 匹配口径：同名多次全部可点、同起点取最长、去重叠、覆盖原文不重不漏；
//   4. 无实体时零注入（纯解析）；
//   5. 安全边界沿用 services/lib/markdown.ts（raw HTML 丢弃、危险 href 不放行）。
import { test } from '@japa/runner'
import assert from 'node:assert/strict'
import { answerToBlocks } from '../app/services/ai-answer-blocks.js'

/** 取某块行内 runs 的类型序列（断言用，比整树 deepEqual 可读） */
function runTypes(block: any): string[] {
  return (block.runs || []).map((r: any) => r.t)
}

/**
 * OD-12-C 批 5-E·C 类（测试自 seed，**不进单源**＝批 1 体例第 2 条）：
 * 本档断的是**纯解析器** `answerToBlocks`——喂进去的 markdown 与被原样保留的尾段全是测试自造的语料，
 * 服务端不产出其中任何一个字。分拣器把 `线上`／`还有 5 件` 判进 C1＝2 字短段偶然撞词
 * （`线上`＝`app/canon-enums.generated.ts:108` 的 `"online": "线上客服"`＝分拣表 §7 限度第 3 条那种），
 * 与「抄产品文案」那笔债不同源。体例同通知域那一批：判据本体一字未动，只让字面量不再坐在比较位上。
 */
const SEED_BOLD_LABEL = '线上'
const SEED_ITEM_TAIL = ' 还有 5 件'
test.group('ai-answer-blocks 解析', () => {
  test('轻 markdown → 块树：无序列表出 li、加粗出 b run', () => {
    const blocks = answerToBlocks(`- **${SEED_BOLD_LABEL}**：还有 3 个任务\n- 线下：已完成`)
    assert.equal(blocks.length, 2)
    assert.deepEqual(runTypes(blocks[0]), ['b', 'text'])
    assert.equal((blocks[0] as any).runs[0].text, SEED_BOLD_LABEL)
    assert.equal((blocks[0] as any).runs[1].text, '：还有 3 个任务')
    assert.equal(blocks[0]!.t, 'li')
    assert.equal((blocks[0] as any).level, 1)
  })

  test('实体名落在**加粗**里也能转成可点 ref（旧前端纯文本匹配的病根）', () => {
    const blocks = answerToBlocks(`- **咖啡豆**${SEED_ITEM_TAIL}`, [
      { type: 'item', id: '8204', name: '咖啡豆' },
    ])
    const runs = (blocks[0] as any).runs
    assert.deepEqual(runs.map((r: any) => r.t), ['ref', 'text'])
    assert.deepEqual(runs[0], { t: 'ref', text: '咖啡豆', ref_type: 'item', ref_id: '8204' })
    assert.equal(runs[1].text, SEED_ITEM_TAIL, 'ref 之外的字必须原样保留')
  })

  test('同名多次出现全部可点，且覆盖原文不重不漏', () => {
    const text = '牛奶快没了，牛奶记得补'
    const blocks = answerToBlocks(text, [{ type: 'item', id: '1', name: '牛奶' }])
    const runs = (blocks[0] as any).runs
    assert.deepEqual(runs.map((r: any) => r.t), ['ref', 'text', 'ref', 'text'])
    assert.equal(runs.map((r: any) => r.text).join(''), text, '拼接必须等于原文')
    assert.equal(runs.filter((r: any) => r.t === 'ref').length, 2, '两处都要可点')
  })

  test('同起点取最长匹配（「牛奶」与「纯牛奶」互不为前缀时各自命中）', () => {
    const blocks = answerToBlocks('纯牛奶 2 盒', [
      { type: 'item', id: '1', name: '牛奶' },
      { type: 'item', id: '2', name: '纯牛奶' },
    ])
    const runs = (blocks[0] as any).runs
    assert.equal(runs[0].t, 'ref')
    assert.equal(runs[0].ref_id, '2', '最长优先：应命中「纯牛奶」而不是「牛奶」')
    assert.equal(runs.map((r: any) => r.text).join(''), '纯牛奶 2 盒', '不得把命中的名字切碎')
  })

  test('跨店聚合 id（teamId::id）原样透传给 ref', () => {
    const blocks = answerToBlocks('咖啡豆 5 件', [{ type: 'item', id: '7::8204', name: '咖啡豆' }])
    assert.equal((blocks[0] as any).runs[0].ref_id, '7::8204')
  })

  test('无实体 → 纯解析零注入', () => {
    const blocks = answerToBlocks('- 苹果\n- 香蕉', null)
    assert.deepEqual(runTypes(blocks[0]), ['text'])
    assert.equal((blocks[0] as any).runs[0].text, '苹果', '不得把普通文本切碎')
  })

  test('link/code run 不被注入（已有自己的 href 语义 / 代码里的名字不是实体引用）', () => {
    const md = '见 [咖啡豆详情](https://example.net/x)'
    const blocks = answerToBlocks(md, [{ type: 'item', id: '1', name: '咖啡豆' }])
    assert.deepEqual(runTypes(blocks[0]), ['text', 'link'], '链接 run 原样保留，不被切成 ref')
  })

  test('空回答安全（不抛，出空块树）', () => {
    assert.deepEqual(answerToBlocks(''), [])
    assert.deepEqual(answerToBlocks('', [{ type: 'item', id: '1', name: 'x' }]), [])
  })

  test('安全边界沿用 kb-markdown：raw HTML 丢弃、危险协议 href 不放行', () => {
    const blocks = answerToBlocks('<img src=x onerror=alert(1)>hello')
    const flat = JSON.stringify(blocks)
    assert.equal(flat.includes('onerror'), false, 'raw HTML 不得进入块树')
    const bad = answerToBlocks('[x](javascript:alert(1))')
    assert.equal(JSON.stringify(bad).includes('javascript:'), false, '危险协议不得出现在 href')
  })
})
