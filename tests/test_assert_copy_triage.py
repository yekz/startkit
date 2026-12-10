#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""U5 守卫：中文文案断言（OD-12-C）**分域分拣器**（2026-10-03·老板裁「甲·按域分批，先只迁日期类」）。

上游：分域分拣表由 `scripts/assert_copy_triage.py --roster` 现查产出（markdown 名册，口径陈述在该脚本
docstring 里单源）。该格**只分类不动码**（同 Q3 甲 那一格的体例），所以本守卫校的不是「改了多少枚断言」，
而是**这套判据本身可不可信**——一套会静默失真的分域读数，后面照着它逐批点杀的人要白跑好几趟。

三十八枚判据，分三组：
  A 判据保真（1—2）：合成样本反证在位；`ARITY` 方法名册与实仓出现名双向对账（漏名＝位置判据不可信）。
  B 表里那几个数是**判据在持续执法**，不是当初手看一遍的实绩（3—6）：
     ③ 实参位置互斥（被比较侧与消息位不得同时算一行）＋逐桶相加与去重合计的差额可解释；
     ④ 桶名闭集（每个出现的桶都在 `BUCKETS` 且有说明——桶名漂了名册就没人认得）；
     ⑤ 名册每桶表体行数与「行／支」计数逐字相合（防静默截断、防丢档）；
     ⑥ **订正的实证**：旧行级正则命中的行里，必须真的能找到「中文只在消息位（prose）」的行——
        这条不是复述结论，是把 §9.22 那个数为什么虚高再量一次；判据一旦不再区分位置，它先红。
     ⑦ **迁移方向棘轮·错误提示桶**（批 1 收口后新增）：只许 ≤ 基线，且「清零」必须是迁到单源的结果
        而不是判据或单源文件消失的结果。
     ⑧ **迁移方向棘轮·状态桶**（批 2 收口后新增）：只许 ≤ 基线，且「降」必须是改断 canon 枚举同源的结果
        而不是把同源 import 撤掉、字面量悄悄抄回 spec 的结果。
     ⑨ **迁移方向棘轮·金额＋混合两桶**（批 4 收口后新增）：只许 ≤ 基线；混合清零那一手必须还能被
        合成样本证出「多表命中仍判混合」，金额的降必须是迁进单源（单源面值枚数下限）而非删单源。
     ⑩ **迁移方向棘轮·label其他 桶**（批 5-A 箱子域收口后新增）：OD-12-C 最大面，只能逐域切小批，
        故钉方向＝一域收完不许回弹；兜底桶判据失效会让行全落这里或全消失，两种都用反证先红。
     ⑪ **迁移方向棘轮·通知域（批 5-B 收口后新增）**：钉的是**这一域**在 `label其他` 里的残留上限
        （＝判为 D 类不迁的那几枚），并绊住「真迁」的三个去向（A 类改断服务端同源常量、B₁′ 进单源、
        单源里那 10 枚键仍在）。域内残留数会随后续批次继续下压，故上限只作**方向**不作实绩。
     ⑫ **迁移方向棘轮·物品拆改与调拨域（批 5-C 收口后新增）**：本域 17 枚全走错误契约⇒残留钉 **0**
        （与 ⑪ 的区别＝没有须动 app 侧才收得掉的 D 类）。钉 0 的两种量歪手各有绊线：撤 import 抄回
        字面量（按语义名引用本批 12 枚键）、词表扩词把整桶代位收口（`bucket_of` 反向自证）。
     ⑬ **迁移方向棘轮·排班与打卡域（批 5-D 收口后新增）**：残留钉 ≤2＝两枚判为 D 类的（2 字短段「排班」
        与断言自己的说明句「应为 400」）。绊线三面：单源里本批 11 枚键在位、五支按语义名引用（含同处补／
        具名化的 `ERROR_CODES.badRequest`）、`bucket_of("免打卡班次")` 反向自证。
     ⑭ **迁移方向棘轮·AI 域（批 5-E 收口后新增）**：残留钉 ≤1＝那枚「周日」（app 用 `'日一二三四五六'[getUTCDay()]`
        单字表位拼词＝没有面值可收，改断形态类等于放宽）。本域第一次成批用 **C 类**（测试自 seed 提本文件具名
        常量），故额外钉两面绊线：那六枚 seed 面值**不许**出现在单源里（防止为清零把测试语料冒充产品文案），
        且四支的 `assert.` 出现数不许缩（防止靠删断言把字面量挪出比较位）。
     ⑮ **迁移方向棘轮·库存批次域（批 5-F 收口后新增）**：本域 12 枚全走单源（四枚 `upsertBatchRow` 拒绝语段
        ＋四枚 `zeroLabel` 派生的归零终态标签）⇒残留钉 **0**，体例同 ⑫。绊线＝单源里本批 7 枚键在位、
        两支按语义名引用（含复用箱子域 `COPY.box_qty_three_decimals` 那一枚与补上的 `ERROR_CODES.badRequest`）、
        两支 `assert.` 数不许缩、`bucket_of` 对四枚迁走串仍判 `label其他`（防扩词代位收口）。
     ⑯ **迁移方向棘轮·缺陷与售后域（批 5-G 收口后新增）**：defect 支 7 枚全走服务端串⇒残留钉 **0**（体例同 ⑫／⑮）；
        after_sale 支钉 **≤1**＝那枚 D 类负判据（断的是「派生姓名不许等于兜底串 `未填写`」，把兜底面值收进单源
        会让负判据变成「不等于一个可维护常量」＝语义漂移，§5.3 那一手）。本域第一次成批用 **A 类**
        （`reason_text` 改断 `DESC.defect_reason.color_diff`），故额外绊住同源 import 仍在位。
     ⑰ **迁移方向棘轮·审批域（批 5-H 收口后新增）**：六支 12 枚全有出处⇒残留钉 **0**（体例同 ⑫／⑮／⑯）。
        本链第一次**一批用满四个去向**＝五枚服务端串／落库字段面值进 `COPY_TEXT`（B₁）、两枚交替形进 `COPY_RE`
        （B₂）、三枚改断 canon 同源 `DESC`（A 类）、两枚测试自 seed 的 mock 节点名留本文件具名常量（C 类），
        故绊线四面：单源里本批 5＋2 枚键在位、六支按语义名引用、六支 `assert.` 数不许缩、
        C 类那枚 `店长` **不许**混进单源（进了＝把测试语料冒充产品契约，那个 0 就是假降）。
     ⑱ **迁移方向棘轮·任务域（批 5-I 收口后新增）**：八支 12 行全有出处⇒残留钉 **0**（体例同 ⑫／⑮／⑯／⑰）。
        本域构成＝清一色走 HTTP 错误契约或通知模板⇒**零枚 A 类**（本域文案在服务端全是调用点字面量、
        没有任何一处 `export`，不为了凑 A 类去扩 app 侧导出面）；去向三面＝八行进 `COPY_TEXT`（B₁，
        其中 `任务已关闭` 一枚键被三条腿共用＝「同值多站点只数一次」那一形）、一行进 `COPY_RE`（B₂，
        跨三条拒绝语共用的宽泛前缀 `负责人`，收成任一全串＝改判据强度须另裁）、三行提本文件具名常量
        （C 类 `打回重做`／`其他`／`全局模板V2`）。绊线四面＝单源里本批 6＋1 枚键在位、八支按语义名引用
        （含四处具名码 `ERROR_CODES.badRequest`／`conflict`）、八支 `assert.` 数不许缩、
        C 类那三枚面值**不许**混进单源，另加 `bucket_of` 对七枚迁走串**仍判 `label其他`** 的扩词反证。
     ⑲ **迁移方向棘轮·上传引用与缩略图域（批 5-J 收口后新增）**：两支 18 行⇒残留钉 **0**（体例同 ⑫／⑮／⑯／⑰／⑱）。
        本域第一次是**一支纯 C 类＋一支纯 B₁**的两件构成：`upload_refs_gate` 那 15 枚全是测试自己喂进闸的
        **字段名 label 入参**（`assertUploadRefs('商品图片', …)`），按体例留本文件具名常量、**不进单源**；
        本域唯一的服务端串＝`非法落盘路径: ${rel}`（B₁ 一枚键覆盖三支点的其中三站点），且该处抛的是**裸 `Error`**
        而非 `ApiError`＝无 `code` 可断⇒落单源头行「例外」条（体例同批 5-E 的 prompt 段）。
        **零枚 A／B₂／D 类**（闸的拒绝语由入参拼出，没有可改断的服务端同源常量；宽泛前缀形在本域不出现）。
        绊线四面＝单源里本批那枚键在位、两支按语义名引用、两支 `assert.` 数不许缩、
        C 类那五枚字段名 label **不许**混进单源（进了＝把测试语料冒充产品契约，那个 0 就是假降），
        另加 `bucket_of` 对六枚迁走串**仍判 `label其他`** 的扩词反证。
     ⑳ **迁移方向棘轮·绑号与限流域（批 5-K 收口后新增）**：三支 7 行⇒残留钉 **0**（体例同 ⑫／⑮／⑯／⑰／⑱／⑲）。
        去向两面＝**两枚**服务端产出串进 `COPY_TEXT`（B₁：`过于频繁` 一枚键覆盖 `user_bind_lock` 的**五站点同值**
        ＝「同值多站点只数一次」那一形，另加 `已绑定真实微信`）、**一枚**交替形进 `COPY_RE`（B₂：`店铺成员|绑定占位`
        ＝两条拒绝路径各一句，原判据本就允许任一）。**零枚 A／C／D 类**＝本域三支全是 `UserController` 的
        `err.badRequest` 拒绝语，既无 `export` 的同源常量可改断，也没有测试自 seed 的语料混在比较位。
        本域**没有** C 类，故 ⑰／⑱／⑲ 那面「C 类不许混进单源」的绊线在本条换成**防静默收紧**那一手＝
        钉死 `bind_attempt_rate_limited` 的中段面值恰为 `过于频繁` 四字（收成全串＝把原判据 `/过于频繁/` 换成
        「必须是这句」＝改判据强度；并进中间件那句 `请求过于频繁，请稍后再试`＝回 429 的另一条路径，同形不同句）。
        绊线四面＝单源里本批 2＋1 枚键在位、三支按语义名引用（含三处具名码 `ERROR_CODES.badRequest`）、
        三支 `assert.` 数不许缩（`user_bind_lock` 那支只可能**更长**＝本批在两处无码站点**新增**了码断言）、
        另加 `bucket_of` 对四枚迁走串**仍判 `label其他`** 的扩词反证。
     ㉑ **迁移方向棘轮·鸡腿（积分）域（批 5-L 收口后新增）**：一支 7 行⇒残留钉 **0**（体例同 ⑫／⑮／⑯／⑰／⑱／⑲／⑳）。
        本链第一次在**一支 spec 里用满三个去向**＝**A 类两行**（`reason_text` 改断服务端**已导出**的同源常量
        `PointsService.ts` 的 `AUTO_REASON_TEXT`，不新增 app 侧导出面）、**B₁ 两枚面值**（`扣本人`＝`PointsRules.ts`
        的 `TARGET_LABEL.assignee`，该表**未 export**⇒不为了凑 A 类去扩 app 面，按 B₁ 收面值；`连坐`＝动态拼装句
        `店长按 ${…}% 连坐（…）` 的单词段，判据本体是 `note.includes(...)`，体例同批 5-I 的宽泛前缀）、
        **零枚 B₂／D 类**。绊线五面＝单源里本批 2 枚键在位、本支按语义名引用（含 `AUTO_REASON_TEXT` 的同源 import
        仍在位）、`assert.` 数不许缩、**两类反向绊线**＝A 类那两枚串（`上班打卡迟到`／`下班打卡早退`）不许作为面值
        进单源（进了＝把「改断同源常量」降级成 B₁ 手抄，同源漂移不再让测试红）、C 类那两枚 seed 名不许进单源
        （进了＝把测试语料冒充产品契约，那个 0 是假降），另加 `bucket_of` 对四枚迁走串**仍判 `label其他`** 的扩词反证。
     ㉒ **迁移方向棘轮·库存编辑摘要域（批 5-M 收口后新增）**：一支 5 行⇒残留钉 **0**（体例同 ㉑）。本域的去向
        组合＝**B₁ 四枚面值**（`ItemService.ts` 的 `buildEditChangeSummary` 内联模板里的三个字段名 label
        `数量`／`位置`／`状态` 与空值占位 `无`；该函数**未 export** 任何 label 表⇒不为了凑 A 类去扩 app 侧导出面）、
        **B₂ 一枚形态类**（`/用途 /` 宽泛前缀，正则原文逐字搬、刻意不钉新旧用途名）、**A 类一面**（同处那两个状态标签
        改断 canon 生成物 `DESC.item_status`，这是本链第一次「**同一枚断言里 B₁ 与 A 类并存**」＝label 段接单源、
        标签段走同源枚举），另加 **C 类一枚**（自 seed 的货位名提 `SEED_LOCATION_PREFIX`，与建位 seed 位共用同一枚）。
        绊线六面＝单源里本批 4＋1 枚键在位（`COPY_RE` 那一枚按**正则原文**钉，防被收成全串）、本支按语义名引用
        （含 `COPY_RE.stock_edit_purpose_prefix`）、`DESC.item_status` 的同源 import 在位、**两类反向绊线**＝A 类那枚
        状态标签串不许作为面值进单源（进了＝同源漂移不再让测试红）、C 类那枚货位名不许进单源（进了＝测试语料冒充
        产品契约），`assert.` 数不许缩，另加 `bucket_of` 对四枚迁走串**仍判 `label其他`** 的扩词反证。
     ㉓ **迁移方向棘轮·HTTP 入口 action 校验域（批 5-N 收口后新增）**：两支 6 行⇒残留钉 **0**（体例同 ⑫／⑮／⑯／⑰／⑱／⑲／⑳／㉑／㉒）。
        本域的去向组合＝**B₁ 两枚面值**（`缺少 action 字段`＝`ApiController.ts:35` 的逐字全串、三站点共用一枚；
        `未知 action`＝`:54` 那句 `未知 action 前缀: ${prefix}` 的前段，后段是请求自带的动态前缀）＋**B₂ 两枚形态类**
        （`/缺少 action/` 宽泛前缀与 `/JSON|解析/i` 交替形，两枚都**正则原文逐字搬**）。**零枚 A 类／C 类／D 类**
        ＝`handle` 未 export 任何文案常量（不为了凑 A 类扩 app 面，体例同 ㉑／㉒），两支也没有测试自 seed 的中文语料。
        本域另有批 1 体例第 1 条的**码判据具名化**六处里的三处（那三对「断 code＋断 msg」同处的裸 `400`／`404`
        改成 `ERROR_CODES.badRequest`／`.notFound`＝语义只增不减），故绊线多一面＝码具名化引用数不许缩。
        绊线六面＝单源里本批 2 枚 B₁ 键在位、**两枚 B₂ 各按正则原文钉**（被收成全串＝静默收紧判据，原判据刻意
        只认前段／任一词）、两支按语义名引用（含 `COPY_TEXT.action_missing_field` 在三站点各在位）、
        `assert.` 数按支各设下限不许缩、`bucket_of` 对四枚迁走串**仍判 `label其他`** 的扩词反证。
     ㉔ **迁移方向棘轮·业绩考核与结算域（本链批 6 面收口后新增）**：两枚读数分开钉＝编辑侧三支（`perf_review_edit`
        ／`perf_aggregate`／`xprj_perf_card`）残留 **0**（那支 17 枚用例里有 **10 处**中文文案判据＝5 枚面值 +
        1 枚三腿交替形，全部走 HTTP 错误契约 `err.badRequest`／Vine 400，体例同 ⑫／⑮；另两支断的是数值与结构、
        **零处**文案判据⇒本域在 `label其他` 的**本链净贡献只有结算支那 2 行**，编辑侧的 0 是「施工时就直接接单源、
        从未进桶」量出来的，不是「迁走」量出来的），结算支
        `perf_settlement` 残留 **≤2**＝两枚 **D 类不迁**（断的是飞书告警模板正文「…本轮不结算、不补算（R6）」与
        「阈值倒置店（…）：${店名列表}」，非枚举非错误契约⇒按批 2 口径留手，体例同 ⑪ 通知域 ≤4／⑬ 排班打卡 ≤2）。
        本域特有的量歪方向不是抄回来，而是**为了把桶读数压好看上去像还了债**把 D 类正文塞进单源面值位＝读数照降、
        断言照多，但服务端改那句通知措辞时测试不再红⇒绊线＝单源里本批 5＋1 枚键在位（B₂ 那枚按**正则原文**钉，
        防收成全串＝改判据强度）、编辑支按语义名引用六枚、那两枚告警正文**不许**作为面值进单源（体例同 ⑯ 的
        `未填写`／㉑ 的 `上班打卡迟到`）、两支 `assert.` 数不许缩、`bucket_of` 对那两枚留手串**仍判 `label其他`** 的扩词反证。
     ㉕ **迁移方向棘轮·物品主档编辑报错域（批 5-O 收口后新增）**：一支 3 行⇒残留钉 **0**（体例同 ㉑／㉒／㉓）。
        本域去向**只有 B₁ 一面**＝两枚面值（`已被占用`＝`ItemService.ts:3287` 那句
        `分类名称已被占用（可能与已删除分类同名）` 的**中段**，两个撞名站点——撞在用档名／撞软删档名——**共用同一枚**；
        `没有要修改的字段`＝`:3335` 的逐字全串，与箱子域那枚 `box_update_nothing_to_change: '没有要修改的内容'`
        是同义不同字的**两条产出串**⇒各钉一枚、不许合并）。**零枚 A／B₂／C／D 类**＝该模块没 export 文案常量
        （不为了凑 A 类扩 app 面）、三条判据都是包含形所以面值就够（没有需要形态类的判据）、
        两支自造数据是英文档案名与 `team_id`（无中文语料）。批 1 体例第 1 条在本域**不触发**＝同处那句是
        `assert.notEqual(j.code, 0)`，而 `0` 是**成功码**、`ERROR_CODES` 里根本没有这一档⇒具名化无从下手（体例不适用，不是漏做）。
        绊线五面＝单源里本批 2 枚键在位（删一枚＝那处又变手抄件）、三处引用**按词边界**钉（批 5-N 实测纯子串匹配
        会被 `…_typo` 改名糊过＝死码半支，本枚一开始就写作 `\b` 收尾的 `re.search`）、`COPY_TEXT` 两枚键各被引用到位
        （中段那枚被两站点复用＝「同值多站点只数一次」）、`assert.` 下限 24（删断言也能让字面量离开比较位）、
        `bucket_of` 对三枚迁走串**仍判 `label其他`** 的扩词反证。
     ㉖ **迁移方向棘轮·笑铺镜像域（批 5-P 收口后新增，2026-10-04；⚠️ 三次号位撞车更正＝① 本域批在本链原登记「批 5-J／判据 ⑲」，与已在主干的对端「批 5-J＝上传引用与缩略图域／判据 ⑲」撞号⇒第一次并档改称批 5-O／判据 ㉔；② 第二次并档（本链批⑱ M4）又与对端批 6b「业绩考核与结算域／判据 ㉔」撞号⇒改称批 5-O／判据 ㉕；③ 第三次并档（本链批⑱ M6）再与对端已入主干的「批 5-O＝物品主档编辑报错域／判据 ㉕」撞号⇒按「已在主干者保号、后落者改号」本域终定**批 5-P／判据 ㉖**（域内容、38 行面值与全部绊线一字未改）**：六支 38 行（label其他 35＋状态 2＋金额 1）全有出处⇒三桶残留各钉 **0**。
        收口时 ⑩ 那条 `LABEL_BASELINE` 在本链钉的是**净面 125**，合并树读到 160／74＝差的 35 行／6 支全在 xprj 族里（⑧⑨⑩ 三枚桶红的全部来源）；本批把这 35 行**真迁**进单源后，与对端链的批 5-J～5-N 合流＝**82 行／59 支**⇒并档基线取两链并档真值 **82**（对端那五批同样只朝紧压），**没有任何一方为并档抬线**（体例＝棘轮不为登记而放宽）。
        去向三面＝34 行进 `COPY_TEXT`（B₁，40 枚键承接：同值多站点只数一次、覆盖率比值按成品分档各立一枚，另含「禁显示成 0」那一族的**负判据前段键**）、两枚形态／宽泛前缀进 `COPY_RE`（B₂，`绑定` 跨三条拒绝语＋`未知出库原因|未知原因` 交替形本体一字未动）、两枚改断 app 侧**已导出**同源 `Dict.DICT_SEGMENT_LABELS`（A 类，零 app 面改动）。绊线四面＝单源里本批 6＋1 枚键在位、六支按语义名引用（A 类那支钉同源符号）、六支 `assert.` 数不许缩（前后逐支相同＝真迁不改判据强度）、`bucket_of` 对 21 枚迁走串**仍判 `label其他`** 的扩词反证。
     ㉗ **迁移方向棘轮·建档权限闸报错域（批 5-Q 收口后新增，2026-10-05）**：一枚中段面值（`老板与区域主管`）被两支
        断言腿共用（`assert.rejects` 谓词位＋`assert.match`），产出方＝同一个权限闸在 `ItemService.ts:329`／`:718` 抛的
        **逐字同一句**⇒残留钉 **0**，且本枚的残留是**按面值筛**不是按文件筛（同支里另有一枚不相干的 `店铺` 留守＝
        按文件钉 0 会一出生就红）。多一面绊线＝app 侧那句现仍**两处各写一遍**（出现次数 ≥2）＝「一枚键承接两腿」的根据；
        服务端哪天把它提成导出常量，本绊线先红⇒届时改断同源符号（A 类），不许把 ≥2 放宽成 ≥1。
     ㉘ **迁移方向棘轮·AI 核验降级「转人工」口径域（批 5-R 收口后新增，2026-10-05）**：一支 `COPY_RE` 键
        （`ai_fallback_to_human_tail: /请人工核验$/`）承接**三支四站点**共用的**同一条尾锚判据**⇒残留钉 **0**，
        体例同 ㉗ 的「按面值筛不按文件筛」（`form_submission_inspect_image_url:232` 那枚 `无图片` 与降级口径无关、留守）。
        去向**只有 B₂ 一面**＝A／B₁／C／D 类各 0 枚：产出腿＝`ai-shared.ts` 的 **5 条** msg（`:297` 超时模板／`:353` 未配置／
        `:365` 图片不可读／`:371` 结果不可解析／`:403` 外呼失败模板）＝前半句各不同、只有尾段「，请人工核验」相同，
        原判据刻意只认尾段＋`$`（＝「无论走哪条降级腿都必须落到转人工口径」）⇒收成任一全串＝把「五条腿任一」换成
        「必须是这条」＝改判据强度，须另裁。本域是「同值多站点只数一次」那一形**第一次落在 `COPY_RE`** 上。
        绊线五面＝单源里那枚键按**正则原文**钉（被收成全串＝静默收紧，体例同 ㉓／㉔ 的 B₂ 钉法）、
        **本域特有的产出腿绊线**＝`ai-shared.ts` 里「请人工核验」出现次数 **≥5**（五条腿各写一遍是「一枚键承接四站点」的
        根据；服务端哪天提成导出常量＝A 类正解，本绊线先红⇒届时改断同源符号并同步本枚，**不许**就地放宽下限）、
        三支按语义名引用且**逐支按词边界设下限**（`form_submission` 是 2 处＝纯子串会被 `…_typo` 糊过，体例同 ㉕）、
        三支 `assert.` 数不许缩、`bucket_of("请人工核验$")` **仍判 `label其他`** 的扩词反证。
     ㉙ **迁移方向棘轮·物品归档「越租户隐藏店」阻塞摘要域（批 5-S 收口后新增，2026-10-05）**：一支 `COPY_TEXT` 键
        （`item_archive_hidden_team_blocker: '另有团队仍有库存'`）承接**两支各一处** `assert.match`⇒残留钉 **0**。
        ⚠️ 本枚的残留筛法**与 ㉗／㉘ 相反＝按文件钉而不只是按面值**：这两支各只贡献这一枚面值，迁完即**整支离开名册**，
        按文件比按面值更强（该支将来新增任何中文面值都会先红）；两种筛法本批同时钉（此刻等值），转换条件写进 ⑩ 的档位注
        ＝若日后该支落入与本域无关的面值，须改回按面值筛并同步 ⑩ 的支数注，**不许**就地放宽 ≤0。
        去向**只有 B₁ 一面**＝A／B₂／C／D 类各 0 枚：产出腿只有**一条**＝`ItemService.ts:3186` 的
        `if (hasHidden) parts.push('另有团队仍有库存')`（租户内那部分「店名 尚有 N 件」是动态点名串、不进单源）＝与 ㉗
        的「同一句两处各写一遍」不同形，故绊线二钉的是 **push 原文逐字**而不是出现次数（该文件另有一处 `:3148` 注释，
        按次数钉会让改注释判红）。**本域特有的第五面**＝这句措辞的存在理由是**不泄漏越租户店名**⇒单钉
        `assert.ok(!…includes(店名))` 的下限（删掉它文案残留照样是 0＝把真判据删空只留措辞）。
        绊线五面＝单源里那枚键的**键名＋面值逐字**在位、app 侧 push 原文在位、两支按语义名引用且逐支按**词边界**设下限、
        两支 `assert.` 数不许缩（21／13）、越租户泄漏判据下限不许缩（2／3）、`bucket_of(另有团队仍有库存)` **仍判 `label其他`**。
     ㉚ **迁移方向棘轮·微信占位昵称域（批 5-T 收口后新增，2026-10-05）**：一支 `COPY_TEXT` 键
        （`wechat_placeholder_nickname: '微信用户'`）承接**两支各一处** `assert.equal(…, '微信用户')`⇒残留钉 **0**
        ＝本链第一次整域两处都是**逐字相等**引用形。去向**只有 B₁ 一面**＝面值收进单源 `COPY_TEXT`，
        A／B₂（`COPY_RE` 形态类）／C／D 类各 0 枚⇒按本件头行体例引 `COPY_TEXT` 本体，不引派生的 `COPY`
        （引错成 `COPY` 会把 `equal` 换成「包含」＝放宽，故绊线三按 `COPY_TEXT.` 前缀钉站点、不认裸 `COPY.` 形）。
        产出腿**两条**（分处两文件）＝`AuthController.ts:136` 的
        `nickname: nickname || '微信用户'`（登录落库＋出参，同处 `:142` 还把同一枚值写进 `display_name`）与
        `team-member.ts:70` 的 `row.nickname || (pending ? '待加入' : '微信用户')`（成员列表显示兜底，同处 else 分支产 `待加入`）
        ＝一枚键承接两腿⇒绊线二按**两句原文逐字**各钉（不是次数；该面值在 app 侧现查 4 个文件 10 处，
        含三条 `!== '微信用户'` 的 `profile_complete` 判定腿＋CLI 里一枚 `const PLACEHOLDER`＝**app 侧本身多源**，
        收成导出常量要动 `server/app/**`＋`server/commands/**`＝
        本批授权面外⇒只呈报不代位）。⚠️ 本枚的残留筛法**与 ㉙ 相反＝按面值钉**，理由＝两支留守面不等
        （`transformers` 另有一枚 `待加入` 与本域无关＝按文件钉会误指它），故主判据按面值筛 ≤0，另把**整支离开**的
        `auth.spec.ts` 单独按文件再钉一道 ≤0（此刻两种筛法在该支等值；该支将来新增任何中文面值都会先红，
        转换条件同 ㉙ 写在 ⑩ 的档位注）。**本域特有的第五面**＝这枚占位的存在理由是**资料必填契约**
        （无昵称→落占位→`profile_complete=false`→前端必填）⇒单钉 `assert.equal(body.data.profile_complete, false` 的下限
        （删掉它文案残留照样是 0＝把真判据删空只留措辞）。
        绊线五面＝单源里那枚键的**键名＋面值逐字**在位、两条产出腿原文各在位、两支按语义名引用且逐支按**词边界**设下限、
        两支 `assert.` 数不许缩（39／43）、`auth.spec.ts` 里 `profile_complete` 为 false 那条联动判据下限不许缩（1 枚；
        另一支是纯 transformer 单测、同处没有该契约＝不钉也不该钉），
        `bucket_of(微信用户)` **仍判 `label其他`**。
     ㉛ **迁移方向棘轮·出库原因解析失败兜底文案域（批 5-U 收口后新增，2026-10-05）**：一枚 `COPY_TEXT` 键
        （`out_reason_unresolvable: '未知出库原因'`）承接**两支各一处**包含形判据⇒残留钉 **0**＝本链第一次同一枚串
        在测试侧**一正一负两用**（`team_scope_batch2.spec.ts:100` 断「未知 key 须抛这句」／
        `stock_reason_note_required.spec.ts:92` 断「key 能命中时**不许**抛这句」）。
        去向**只有 B₁ 一面**＝A／B₂（`COPY_RE` 形态类）／C／D 类各 0 枚；两支都是**包含形**（`assert.match` 与
        `!/…/.test()`）⇒按本件头行体例引**派生的 `COPY.<key>`**（`reEscape(面值)`＝谓词逐字不变），
        写成 `COPY_TEXT.<key>` 会把 RegExp 位换成 string 位＝node:assert 运行时 `ERR_INVALID_ARG_TYPE`⇒绊线三除词边界引用下限外
        另钉一道「本域站点不许出现 `COPY_TEXT.key` 形」。
        产出腿**唯一一条**＝`ItemService.ts:1266` 的 `if (!rule) throw err.badRequest('未知出库原因')`
        （该文件现查该串 2 处＝1 条腿＋`:897` 一处口径注释⇒绊线二按**原文逐字**钉、不按次数）；
        ⚠️ **本域特有的第四面**＝code 一侧**零处裸失败码可具名化**＝正判据支同处是 `assert.notEqual(j.code, 0)`
        （`0`＝成功码、`ERROR_CODES` 里**没有这一档**＝`server/app/services/util.ts:112` 只六枚）⇒批 1 体例第 1 条在本域不触发
        （`team_scope_batch2:120` 那枚 `ERROR_CODES.badRequest` 属**下一条测试**「店级停用行 → 400 已停用」＝别域站点、不是本域证据）；
        负判据支同测试 `:93` 已具名 `ERROR_CODES.notFound`。是否把 `:99` 升级成 `equal(…, ERROR_CODES.badRequest)`＝只呈报不代位。
        ⚠️ **本域特有的第一面**＝单源里**早已存在**一枚覆盖同一句的交替形负判据 `COPY_RE.unknown_out_reason_rejected`
        （批 5-P 迁入，站点＝`item_extra_rollback.spec.ts:126`），两串不同源（`未知原因` 产自 `xprj-doc-images.ts:505`）
        ⇒本批**不并键**（并＝放宽两条正判据，拆＝加强那条负判据，两向须另裁）；绊线二第二枚据此钉那枚交替键**原文逐字**＝撤键／改词先红。
        ⚠️ **本域特有的第二面**＝残留筛法**按面值钉**（㉚ 同形）＝`team_scope_batch2` 迁完仍留一枚与本域无关的 `:71` `已使用`，
        按文件钉会误指它；另把**整支离开**的 `stock_reason_note_required.spec.ts` 单独按文件再钉一道 ≤0（转换条件同 ㉙／㉚ 写在 ⑩ 的档位注）。
        ⚠️ 该留守枚**已由批 5-AB 真迁**（丙类刀二＝进单源 `stock_reason_builtin_useup_name`，见 ㊴）⇒该支现已整支离开该桶；
        本域口径仍按面值钉、**不顺手**提成按文件钉＝收紧另一域的判据须另裁，不在本批代位。
        ⚠️ **本域特有的第三面**＝**负判据的「不许」这一面单独钉下限**（`assert.ok(!COPY.out_reason_unresolvable.test(` ≥1）＝
        把 `!` 摘掉＝同一处、同一个引用数、同一个 `assert.` 数、文案残留照样是 0，只有这一枚绊线抓得住「把不许抛改成必须抛」。
     ㉜ **迁移方向棘轮·报销审批人解析失败与成员恢复在职报错域（批 5-V 收口后新增，2026-10-05）**：两枚 `COPY_TEXT` 键
        （`expense_approver_unresolvable: '无法解析报销审批人'` 前段＋`member_already_active: '成员已在职'` 全串）各承接
        **一支一处**站点⇒残留钉 **0**（两支分别计）。去向**只有 B₁ 一面**＝A／B₂（`COPY_RE` 形态类）／C／D 类各 0 枚。
        ⚠️ **本域第一面＝两支的引用形不同（本链第一次一批内两形并存）**＝`expense_approver_guard.spec.ts:73` 是 **RegExp 位**
        （`assert.match(j.msg, /…/)`）⇒引**派生的 `COPY.<key>`**（`reEscape(面值)`＝谓词逐字不变）；`member_leave.spec.ts:194`
        是**字符串位**（`String(e1.message).includes(…)`）⇒引 **`COPY_TEXT.<key>` 本体**（沿用既存在册先例＝`points.spec.ts` 的
        `.includes(COPY_TEXT.*)` 那一族）。⇒绊线三是**一对**方向绊线（㉛ 只有单向那一枚）：正向错引＝`assert.match` 收到
        string＝运行时 `ERR_INVALID_ARG_TYPE`（响着红）；**反向错引**＝`.includes(RegExp)`＝JS 把正则 `String()` 成
        `/成员已在职/` 这种带斜杠的串、`includes` **恒假**＝断言照样执行、照样通过，那枚文案判据从此永不命中＝**静默失效**，
        本链最坏的一手，故两向各钉一道、不许只钉一边。
        产出腿**两条各一条、分处两文件**＝`ExpenseService.ts:143`（审批人解析失败→`approver_id=null` 的 pending 单→整单回滚）
        与 `TeamMembersController.ts:475`（`team.member.rejoin` 负例腿）⇒绊线二按**两句原文逐字**钉、不按出现次数；
        同函数下一腿 `仅离职成员可恢复在职（当前状态 ${…}）` 早由既存键 `member_rejoin_gate` 承接，本批不并键、不改它。
        ⚠️ **本域第二面**＝残留筛法**按面值钉、两支都不许按文件钉**＝两支都另有与本域无关的留守面值（`expense_approver_guard:131`
        的 `老板` 与 `member_leave:135` 的 `离职` 都是自 seed 的语料＝C 类；另 `:130` `离职自动作废` 落『状态』桶）
        ⇒按文件钉会把别枚算进本域欠账（体例同 ㉗／㉘／㉚／㉛；转换条件同 those 写在 ⑩ 的档位注）。
        ⚠️ **本域第三面**＝**同用例那条邻居腿不许被削**＝`member_leave.spec.ts:199` 那处 `e2.code === ERROR_CODES.badRequest &&
        COPY.member_rejoin_gate.test(…)` 与本域同在一个 test 内＝删掉它，本域残留读数照样是 0、assert 下限也还够，
        故绊线五把它的**引用形**与 **code 面**各钉一道下限。
        ⚠️ **本域第四面**＝**两支的 code 判据面不等、本批一字未动**＝`member_leave:194` 只断文案没断 `e1.code`（同用例下一处却断了），
        `expense_approver_guard:72` 是 `assert.notEqual(j.code, 0)`（只断「非成功」不点 400）⇒补齐属**加强判据**，
        与批 5-U 呈报 ② 同形、只呈报不代位。
     ㉝ **迁移方向棘轮·借贷归还域（批 5-W 收口后新增，2026-10-05）**：两枚 `COPY_TEXT` 键各承接 `LendingService.ts`
        的**一条**产出腿（`:428` 的 `assertUploadRefs('归还照片', …)` 与 `:443` 的 `err.notFound('未找到借入库存行，无法归还…')`
        ＝两条腿同在一文件），站点两支各引对应形（`.includes` 字符串位引本体／`assert.match` 位引派生 `COPY`）⇒绊线三沿用 ㉜ 的**一对**方向绊线。
        ⚠️ **本域第一面**＝这枚字段名是**服务端硬编码**的，不是测试喂进闸的入参＝与批 5-J 枚注划走的那 15 枚 C 类**方向相反**
        （那 15 枚 label 由测试自己传给 `assertUploadRefs`＝测试语料不进单源）⇒绊线六钉 `upload-refs.ts` 的**拼句模板原文**逐字在位
        ＝「只收 label 一枚、不收含动态 `（${shown}）` 的全句」这一手段的根据，闸改措辞先红。
        ⚠️ **本域第二面**＝两支都**整支离开**该桶（各自在 `label其他` 只剩本域这一枚）⇒残留改**按文件**钉 ≤0（比按面值更强，体例同 ㉙），
        转换条件写在 ⑩ 的档位注里。
        ⚠️ **本域第三面**＝同处两枚 code 判据本批**具名化**（裸 `400`→`ERROR_CODES.badRequest`、裸 `404`→`ERROR_CODES.notFound`＝零语义、
        体例同 ⑬／⑮／⑯）⇒绊线五按原文逐字钉住具名形，抄回裸数字先红。
     ㉞ **`label其他` 分账名册绊线（裁「按你说的办」落盘，2026-10-05；立项 64 格／现册 90 格）**：
        ⚠️ 现册 90 的逐档算式＝64 − 批 5-X～5-AB 真迁 16 ＝ 48 ＋ 2026-10-07 分账代收 9 − 同日真出桶 1 ＝ 56
        ＋ 2026-10-08 批I-3b 分账代收 22 ＝ 78 ＋ 同批追平后代收 5（对端新支 `hzf_recon` 的 `月份`×2／`月份非法`／
        `营业日`／`日历`＝F6 1＋F7 4）＝ 83 ＋ 2026-10-09 本链备注写腿自落码 3（同支 `hzf_recon` 的 `营业日`／`日历`／
        `备注`＝全 F7，与上面那两格同形同腿）＝ 86 ＋ 2026-10-13 本链矫正／核对写腿自落码 4（同支 `hzf_recon` 的
        `营业日`／`日历`／`月份`＝全 F7、与上面各格同形同腿＋`月份非法`＝F6 同一腿第二站点＝月窗拒绝语唯一产出方）
        ＝ **90**（＝与 ⑩ 的 `LABEL_BASELINE` 同源，两处同批动）；
        本节立项时**零代码改动**，把 ⑩ 那一桶 64 行逐格分给
        七个「甲·判完结」子类（D 类正文／C 类语料／对端已钉上限／消息位误纳／canon 已承接／动态插值／宽泛串，现计 38 行）
        ＋五个待续类（乙·待迁 1／丙·待裁 5／丁·待现查 2／戊·避撞 7／己·观察 3），逐格依据写进分拣表 §5.30。
        ⚠️ **本判据管的是「账面不许被偷偷做平」**：那一桶的读数下降有四手能假降＝删档、删断言、把 C 类语料／D 类正文塞进单源、
        把判据翻成正判⇒绊线二逐格核 `(支, 面值)` **仍在那个桶里**（按面值筛、**不以行号为判据**＝对端在该行上方插代码不判假红），
        绊线三钉十二个类别的计数；段末两道反证钉「现查桶连名册第一格都认不出＝假绿」与
        「名册首／中／尾三格被词表挪出 `label其他`＝扩词代位收口」。
        ⚠️ 真迁某格时须**同批**把该格从本名册删掉并同步 ⑩ 的基线与档位注——只删一处先红（批 5-X 已按这一条删 8 格）。
     ㉟ **`label其他` 跨支拼域首批（批 5-X）迁移方向棘轮（2026-10-05）**：钉 §5.30 名册「乙·待迁」的**前 8 行／8 支**在
        `label其他` 的残留各 ≤0（八支**整支离开该桶**⇒按文件钉，体例同 ㉙／㉝；批量照裁的「每批 5—8 枚」取上限档 8，
        乙类余 2 行与分账改判那格一并留批 5-Y），并绊住真迁的五面＝
        ⚠️ **第一面**＝一批里**引用形三面并存**（RegExp 位 3 处引派生 `COPY.<key>`、字符串位 3 处引 `COPY_TEXT.<key>` 本体、
        `COPY_RE` 位 2 处＝本链首批真用该档）⇒绊线三是**一对方向绊线 ×8**：正向错引＝`assert.match` 收 string＝运行时
        `ERR_INVALID_ARG_TYPE`（响着红）；反向错引＝`.includes(RegExp)`＝`String()` 成带斜杠串、`includes` **恒假**（静默失效）；
        第三向＝把 `COPY_RE` 那两枚换成 `COPY.<同名键>`＝交替／宽泛前缀被降级成整串转义＝改判据强度。
        ⚠️ **第三面**＝七枚键只对**六条产出腿**＝`FormSubmissionService.ts:143` 那条被 `:147`／`:211` 两站点共用，
        两枚键**刻意不并**（并前＝给 `:211` 加「必须这个位置」＝加强；并后＝把三支交替换成单串＝放宽）。
        ⚠️ **第四面**＝八处站点的 code 判据分三档＝**三处**本批具名化（绊线五按原文钉具名形，抄回裸数字先红）／
        **四处**同处根本没断 code＝补齐属**加强判据**⇒只呈报不代位（本枚不钉）／**一处**是成功出参不经错误契约。
        ⚠️ **第五面**＝分账**判类现查更正**＝`punch_transformer.spec.ts:106` 的 `团队` 属 C 类语料（该用例断的是 transformer
        把测试自己 mock 的入参原样带出；服务端那条默认值腿在 `PunchListener.ts:378` 且同处配 `source: 'task_completed'`
        ＝两条不同的腿）⇒绊线六钉该支**不许**引本件，蹭同面值的 `punch_location_team_default` 也是假降。
     ㊱ **`label其他` 乙类收尾（批 5-Y）迁移方向棘轮（2026-10-05）**：钉乙类最后一格 `发布排班`（B₁＝服务端 action 标签表
        的逐字面值→进单源）与分账改判那格 `团队`（C 类语料＝测试自喂的 mock 值→本文件具名常量）两支残留 ≤0，
        两枚**正解不同形**故各钉一道，且不许互相代位：绊线二钉服务端产出腿原文（B₁ 判类的根据）、绊线四钉具名常量定义
        在位＋断言位用它、绊线五钉该常量**用满三处**（mock 默认位／用例 override 位／断言位＝只定义不用＝语料同源下一眼看不出）、
        绊线三钉 `assert.equal` 的字符串位不许错引派生 `COPY.<key>`（那是把比较对象换成正则＝恒不等＝红在执行期）。
        ⚠️ 本批之后 §5.30 名册「乙·待迁」清零＝现册 54 行只剩丙 5＋丁 2 共 7 行待裁／待现查，其余 47 行＝甲·判完结 37＋戊·避撞 7＋己·观察 3（本链不施工）。
  C 交付物与只读性（35—36）：分拣链零写盘原语（按 AST 证，不靠 mtime——对端会话同时写 spec 会撞假红）；
     判据②的三根语料根在位（前提绊线）。

**类计数与迁移面枚数都不钉死**（钉死＝任何一次无关 spec 增删都判红）；本守卫只钉「方向为紧」的
不变量与判据自身保真。改动判据请同步跑：`python3 -m pytest tests/test_assert_copy_triage.py -q`。
"""
import ast
import collections
import contextlib
import importlib.util
import io
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
GEN = ROOT / "scripts" / "assert_copy_triage.py"
SPEC_DIR = ROOT / "server" / "tests"

_SPEC = importlib.util.spec_from_file_location("assert_copy_triage", GEN)
tri = importlib.util.module_from_spec(_SPEC)
_SPEC.loader.exec_module(tri)

# 一轮现查（语料 ~9s ＋ spec ~25s）——全部判据共用这一份，别按测试各跑一遍
R = tri.scan(verbose=False)
C = tri.counts(R)
C1_LINES = {(f, ln) for f, ln, _v in R["c1"]}
C3_LINES = {(f, ln) for f, ln in R["c3"]}


def _spec_base(path):
    """跨平台取文件名。`scan()` 的 per_file 键已在**源头**归一分隔符为 `/`（`scripts/assert_copy_triage.py`
    的 `rel = os.path.relpath(path, REPO).replace(os.sep, "/")`），故此处 `replace` 对现查键是 no-op；
    留着它是防源头那行被回退——回退后直接 `split("/")[-1]` 会把整条相对路径当文件名⇒按文件名筛桶恒空
    ＝假红（在位反证查不到值）或假绿（≤0 上限空集量出）。
    本枚只统一「读现查桶」的筛法（合成 probe 列表里的 `/` 硬编码路径不经此处、行为不变）。"""
    return path.replace("\\", "/").split("/")[-1]


def _bucket_line_sets():
    out = {}
    for f, buckets in R["per_file"].items():
        for b, items in buckets.items():
            out.setdefault(b, set()).update((f, ln) for ln, _v in items)
    return out


def _roster_stdout():
    buf = io.StringIO()
    with contextlib.redirect_stdout(buf):
        tri.roster(R)
    return buf.getvalue()


# ---- A 判据保真 ----

def test_selftest_synthetic_samples_pass():
    """合成样本反证（真形必拦／假形必不误报）必须真跑过，不是「读起来对」。"""
    rc = subprocess.run([sys.executable, str(GEN), "--selftest"],
                        capture_output=True, text=True, cwd=ROOT)
    assert rc.returncode == 0, "生成器自带 --selftest 判红：\n%s%s" % (rc.stdout, rc.stderr)
    assert "selftest ok" in rc.stdout


def test_method_arity_roster_is_closed():
    """`ARITY` 名册 ↔ 实仓出现方法名双向对账：未在册＝那条断言的位置是按默认瞎猜的。"""
    extra, _missing, seen = tri.unknown_methods()
    assert seen >= 12, "实仓只认出 %d 种方法名＝`METHOD_RE` 被改坏，名册对账失去意义" % seen
    assert not extra, ("出现未在册的 `assert.X`：%s——补进 ARITY 并注明语义来源，"
                       "否则位置判据对它不可信（消息位与被比较侧一混，施工面就虚高或漏报）") % extra


# ---- B 判据在持续执法 ----

def test_positions_are_disjoint_and_surface_reconciles():
    """逐桶相加可对账＋迁移面与逐桶并集相等（防吞行、防重复计、防有枚没进桶）。

    刻意**不**钉「同一行不得同时进被比较侧与消息位」：一枚单行断言
    `assert.equal(body.message, '团队不存在', '说明：应报错')` 的两个实参各有中文，
    行级口径下它同时属迁移面与 prose 是**事实**，不是判据坏了。位置判据的保真由
    `test_legacy_overcount_is_proved_not_asserted` 的比例带与 prose 实证来钉。
    """
    bs = _bucket_line_sets()
    assert sum(len(v) for v in bs.values()) == C["_lines"], "逐桶相加与汇总口径不符"
    assert len({fl for v in bs.values() for fl in v}) == C["_lines_uniq"], "去重合计算错"
    assert {fl for v in bs.values() for fl in v} == C1_LINES, "迁移面（C1）与逐桶并集不等＝有枚没进桶"
    assert C1_LINES, "迁移面为零：判据①（实参位）或判据②（语料命中）任一失效都会静默归零"


def test_bucket_names_are_a_closed_set_with_why():
    """桶名闭集：出现的桶必须都在 `BUCKETS`，且每桶带说明——桶名一漂，名册就没人认得。"""
    bs = _bucket_line_sets()
    unknown = sorted(set(bs) - set(tri.BUCKETS))
    assert not unknown, "生成器产出了未登记的桶名：%s（补 BUCKETS／BUCKET_WHY 或改判据）" % unknown
    for b in bs:
        assert tri.BUCKET_WHY.get(b), "桶 %s 没有说明文字＝分拣表里那一档成了黑箱" % b


def test_roster_sections_match_counts_line_by_line():
    """名册每桶表体的「支数」与「行数」逐字相合（防截断、防丢档、防「计数说 8 支、表里列 7 行」）。"""
    text = _roster_stdout()
    bs = _bucket_line_sets()
    sections = re.findall(r"#### (.+?)（(\d+) 行／(\d+) 支）", text)
    assert sections, "名册没有任何桶标题＝roster() 输出结构被改坏"
    seen = {code for code, _l, _f in sections}
    assert seen == set(bs), "名册桶标题与实计桶不符：%s" % sorted(seen ^ set(bs))
    for code, lines_shown, files_shown in sections:
        assert int(lines_shown) == len(bs[code]), "%s 标 %s 行 vs 实计 %d" % (
            code, lines_shown, len(bs[code]))
        assert int(files_shown) == len({f for f, _ in bs[code]}), "%s 标 %s 支 vs 实计 %d" % (
            code, files_shown, len({f for f, _ in bs[code]}))
        block = text.split("#### %s（%s 行／%s 支）" % (code, lines_shown, files_shown), 1)[1]
        block = block.split("\n#### ", 1)[0]
        body = [l for l in block.splitlines() if l.startswith("| `")]
        assert len(body) == int(files_shown), "%s 名册表体 %d 行 vs %s 支（被静默截断）" % (
            code, len(body), files_shown)


def test_legacy_overcount_is_proved_not_asserted():
    """§9.22 那个数为什么虚高——不复述结论，把它再量一次：旧正则命中的行里必须真的混着 prose。

    这条同时是「新判据还区分位置」的绊线：若哪天按行匹配（不再按实参位）算迁移面，
    prose 行数会从 >20 掉到 0，本条即红。
    """
    legacy = re.compile(r"assert\.(?:equal|equals|includes|match|contains)\([^)]*[\u4e00-\u9fff]")
    prose_only = 0
    total_hits = 0
    for path in sorted(SPEC_DIR.rglob("*.spec.ts")):
        # `as_posix()` 而非 `str(...)`：本处自构的键要与 `C1_LINES`／`C3_LINES`（来自 `scan()`，
        # 源头已归一为 `/`）做集合交，分隔符不同形则交集恒空⇒`prose_only` 静默量成 0、下面那条 >=20 假红。
        rel = path.relative_to(ROOT).as_posix()
        raw = path.read_text(encoding="utf-8")
        for n, ln in enumerate(raw.split("\n"), 1):
            if legacy.search(ln):
                total_hits += 1
                if (rel, n) in C3_LINES and (rel, n) not in C1_LINES:
                    prose_only += 1
    #   旧行级正则现查命中 2793→**798** 行（语料规模真实减面，判据本体一字未动）。
    assert total_hits > 700, "旧判据现查只命中 %d 行＝该正则或 spec 目录变了，订正正文需同步" % total_hits
    assert prose_only >= 20, (
        "旧判据命中行里「中文只在消息位」的行只剩 %d 枚＝要么新判据不再区分实参位（订正正文失据），"
        "要么 prose 形态全变了；两者都要人来看一眼" % prose_only)
    ratio = len(C1_LINES) / total_hits
    # ⚠️ 下界 0.025→**0.02**（批 5-Z，·逐字「下移闸值到 0.02＋重钉反证」）＝**数值放宽、按裁执行**：
    # 这一枚不是棘轮而是「施工面有没有整根失效」的反证，分子 `C1` 随批收敛（OD-12-C 的正解就是让它一路降到 0），
    # 分母只随语料微动⇒合法迁移本身会把比值往下推：批 5-Y 收口现查 70／2795＝0.025045＝**余量归零**（再迁一枚 69／2795＝0.024687 必红），
    # 与「判据整根失效」同形、无法区分⇒0.025 这一档已失去区分力，不是「还剩几枚没迁」的余量问题。
    # **反证重钉（新档的判别力，逐字可验）**：0.02 在现查分母上＝`C1` ≥ 约 **56 行**才绿；
    # 而 §5.30 名册剩下的真欠账只有丙 5＋丁 2＝**7 行**⇒把名册整册吃完落到约 63 行仍在这条线之上（＝合法施工一路到收口都不必再动这道闸），
    # 反之若实参位／语料命中判据整根失效（`C1`→接近 0，比值≈0）＝照样红；上界 0.6 一字未动。
    #
    # ⚠️ 形状第二次改＝批 5-AB（·逐字**「甲·改绝对下限 C1 ≥ 56」**）＝**数值放宽、按裁执行**
    #   （放宽的是**判据的形状**，不是阈值强弱＝见下「等价换算」）：比值带 `0.02 < ratio < 0.6` 整根换成绝对行数下限。
    # 〔为什么要换〕带形的毛病是**分母不归本域管**：`total_hits` 随全仓语料微动（别的会话加一支 spec、或把某句文案
    #   从注释挪进实参位）就会挪动这个比值⇒这条闸会在**本链零改动**的情况下自己变红或变绿；而它真正要判的是
    #   「实参位／语料命中判据有没有整根失效」＝**分子**的事。取绝对下限＝把闸和它管不到的东西脱钩。
    # 〔等价换算＝这一档不比旧档松〕0.02 × 批 5-Z 现查分母 2793 ≈ **55.9 行**⇒下界取 56＝与批 5-Z 那一档**同一个强度**，
    #   只是不再随分母漂；上界 0.6 随带一起撤＝它防的那一手（判据退化成按行匹配、把 prose 也算进施工面）
    #   **不失去承接**：同一函数上面那条 `prose_only >= 20` 钉的正是「新判据还区分位置」，加 `total_hits > 1000`
    #   钉语料面，两条形成的组合比一个上限更直接。
    # **反证（新档的判别力，逐字可验）**：现查 `C1`＝**64 行**（批 5-AB 收口）⇒余量 8 行；名册剩下的格子全是
    #   已判完结／待裁的 C／D 类与跨域拼档，按 §5.30 不再真迁⇒合法施工一路到收口都不必再动这道闸；
    #   反之若实参位／语料命中判据整根失效（`C1`→接近 0）＝照样红。
    #   迁移面（C1）真实减面 4 行；非判据放松（判据本体一字未动）。
    #   迁移面（C1）真实减面 20 行（现查 21 行全在活树 spec 里＝实参位／语料命中判据仍在执法，非判据放松）。
    assert len(C1_LINES) >= 21, (
        "施工面（迁移面）从绝对下限 56 行掉到 %d 行＝实参位或语料命中判据整根失效（`C1` 静默归零＝"
        "「表还在、数已不可信」那一手）。老板 2026-10-05 逐字裁「甲·改绝对下限 C1 ≥ 56」＝本枚由比值带换成绝对行数；"
        "旧比值 %.3f 只作上下文打印，不再参与判定" % (len(C1_LINES), ratio))


# ---- B⑦ 迁移方向棘轮（批 1 收口后新增） ----

# 基线＝批 1 收口现查值 0（错误提示桶 77 行／39 支 → 0）。钉的是**方向**：
# 产品错误文案从此只认 `server/tests/fixtures/error-copy.ts` 一处，spec 里再抄一句＝本判据先红。
ERR_COPY_BASELINE = 0
ERR_COPY_SOURCE = ROOT / "server" / "tests" / "fixtures" / "error-copy.ts"
# 引用单源的 spec 支数下限＝同一枚「把 import 删掉、文案抄回 spec」形态的反向绊线
#   ⇒ 引用面真实减面，判据本体（只增不减）一字未动。
#   本件（该支另有 form_mount／notify_point 用例，import 仍可能在——本档以现查为准，禁手抄）。
ERR_COPY_REFS_BASELINE = 31


def test_error_copy_bucket_only_shrinks():
    """⑦ 错误提示桶只降不升；且「0」必须是迁到单源量出来的，不是判据或单源消失量出来的。"""
    bs = _bucket_line_sets()
    got = len(bs.get("错误提示", set()))
    assert got <= ERR_COPY_BASELINE, (
        "错误提示桶从基线 %d 升到 %d＝spec 里又抄了产品错误文案；正解＝写进 "
        "server/tests/fixtures/error-copy.ts 的 COPY_TEXT，断言改引 COPY.<键>＋ERROR_CODES.<码>"
        % (ERR_COPY_BASELINE, got))
    assert ERR_COPY_SOURCE.is_file(), "单源文件缺席＝那个 0 是「文案被删」量出来的，不是迁移量出来的"
    text = ERR_COPY_SOURCE.read_text(encoding="utf-8")
    keys = re.findall(r"^  ([a-z_0-9]+): '", text, re.M)
    assert len(keys) >= 40, "单源只剩 %d 枚面值＝被清空了，桶的 0 不可信" % len(keys)
    refs = [p for p in SPEC_DIR.rglob("*.spec.ts") if "fixtures/error-copy" in p.read_text(encoding="utf-8")]
    assert len(refs) >= ERR_COPY_REFS_BASELINE, (
        "引用单源的 spec 只剩 %d 支＝import 被删而桶仍为 0，该看住这一手" % len(refs))
    # 反证（桶清零后守卫仍须自证判据活着）：一句典型错误文案必须还落进这一桶
    assert tri.bucket_of("目标店铺不存在") == "错误提示", (
        "分桶判据已认不出错误提示类文案＝上面那个 0 是判据失效量出来的假零")


# ---- B⑧ 状态桶迁移方向棘轮（批 2 收口后新增） ----

# 基线＝批 2 收口现查值 5（状态桶 20 行／15 支 → 5 行／5 支）。
# 余下 5 枚＝人看后判定**不是状态枚举面**的服务端生成 prose（`服务异常`／`对账异常`／`离职自动作废`／
# transformer 标签／微信模板标题）：既没有可断的枚举值，也不是经错误契约产出的串，
# 迁进文案单源＝把散文当契约钉，故留字面量当契约锚。真要下压须逐枚另裁，禁为清零顺手改判据。
STATUS_BASELINE = 5
# 同源迁移的反向绊线：撤掉 `DESC` 的 import、把字面量抄回 spec，桶会先升；但桶不升而同源引用面归零
# ＝判据换向成了自证，这一手得先红。
STATUS_DESC_REFS_BASELINE = 2


def test_status_bucket_only_shrinks():
    """⑧ 状态桶只降不升；且「降」是改断 canon 枚举同源量出来的，不是把同源 import 撤掉量出来的。"""
    bs = _bucket_line_sets()
    got = len(bs.get("状态", set()))
    assert got <= STATUS_BASELINE, (
        "状态桶从基线 %d 升到 %d＝spec 里又抄了状态文案；正解＝改断 canon 同源生成物"
        "（`server/app/canon-enums.generated.ts` 的 `DESC`／`VALUES`），服务端产出的错误串则进 "
        "server/tests/fixtures/error-copy.ts" % (STATUS_BASELINE, got))
    # 反证：桶里仍有余枚，判据必须还认得出状态类文案（否则「≤5」是判据失效量出来的假紧）
    assert tri.bucket_of("离职自动作废") == "状态", (
        "分桶判据已认不出状态类文案＝上面那个 ≤%d 是判据失效量出来的假数" % STATUS_BASELINE)
    refs = [p for p in SPEC_DIR.rglob("*.spec.ts")
            if "canon-enums.generated" in p.read_text(encoding="utf-8")]
    assert len(refs) >= STATUS_DESC_REFS_BASELINE, (
        "引用 canon 枚举生成物的 spec 只剩 %d 支＝同源面被撤而桶仍未升，该看住这一手" % len(refs))


# ---- B⑨ 金额＋混合两桶迁移方向棘轮（批 4 收口后新增） ----

# 基线＝批 4 收口现查值：金额 4 行／3 支 → 1 行／1 支，混合 9 行／7 支 → 0。
# 金额余下 1 枚＝`p3_server_consistency_guards.spec.ts:133` 的**负判据**
# （`assert.ok(!csv.split('\n')[0].includes('单价'), ...)`＝断「表头不许出现这四个字」）：
# 面值迁进单源不增判别力，反而把「不许出现的字」伪装成可断文案，故留字面量。
# 混合桶归零＝这 9 枚本来就是一句文案里同时沾金额＋状态＋错误词，桶义要求「先人看」；
# 人看结论是它们全属服务端错误串，故按错误提示桶的正解迁进单源，不是把它们改判到别的桶。
MONEY_BASELINE = 1
MIXED_BASELINE = 0


def test_money_and_mixed_buckets_only_shrink():
    """⑨ 金额／混合两桶只降不升；且混合的「0」与金额的「1」是真迁／真留，不是判据失效量出来的。"""
    bs = _bucket_line_sets()
    money = len(bs.get("金额", set()))
    mixed = len(bs.get("混合", set()))
    assert money <= MONEY_BASELINE, (
        "金额桶从基线 %d 升到 %d＝spec 里又抄了金额文案；正解＝改断数值＋币种，"
        "经错误契约产出的串进 server/tests/fixtures/error-copy.ts" % (MONEY_BASELINE, money))
    assert mixed <= MIXED_BASELINE, (
        "混合桶从基线 %d 升到 %d＝同一条文案又同时命中两张词表；这一桶禁止按任一单桶批量改，"
        "须逐枚人看后分派" % (MIXED_BASELINE, mixed))
    # 反证一：混合清零后，分桶判据必须还认得出「一句沾两张词表」的形态（否则 0 是判据失效量出的假零）
    assert tri.bucket_of("今日待审批 元") == "混合", (
        "分桶判据已不再把多表命中标成混合＝混合桶那个 0 是判据失效量出来的假零")
    assert tri.bucket_of("金额不合法") == "金额", (
        "分桶判据已认不出金额类文案＝上面那个 ≤%d 是判据失效量出来的假数" % MONEY_BASELINE)
    # 反证二：金额的降是迁进单源量出来的，不是把单源面值删空量出来的
    assert ERR_COPY_SOURCE.is_file(), "单源文件缺席＝金额／混合的降是「文案被删」量出来的，不是迁移量出来的"
    keys = re.findall(r"^  ([a-z_0-9]+): '", ERR_COPY_SOURCE.read_text(encoding="utf-8"), re.M)
    assert len(keys) >= 54, (
        "单源只剩 %d 枚面值（批 4 收口时 54 枚）＝两桶的下降是靠删单源量出来的，不可信" % len(keys))


# ---- B⑩ label其他 桶迁移方向棘轮（批 5-A 箱子域收口后新增） ----

# ⚠️ 该数**自批 5-N 起改列并档真值**（不再是任一链的净面）；现查单源＝`python3 scripts/assert_copy_triage.py`。
# 这一桶是 OD-12-C 最大面（266 行里 245 行仍是「词表不认得的错误串」＋列名／按钮／单位），
# 按 §5 口径只能**逐域切小批**，故本条钉的是方向：一域收完不许回弹，余量随批逐档下压。
# ⚠️ 号位与归属（并档留痕）：本链自批 5-A 起把这一列当**本链净面**记（批 5-I 后＝125），对端链把同一列从 125 一路压到 82，
# ⚠️ **第二次并档真值（本链批⑱ M4）＝84**＝82＋对端批 6 在册判据 ㉔ 明文钉 ≤2 的那两枚**飞书告警正文 D 类**
#    （`perf_settlement.spec.ts:454` `/不补算/`＋`:479` `/阈值倒置店/`）。这两枚**不是本链抄的**、也**不许为压读数塞进单源**（判据 ㉔ 的反证绊线），
#    并档读数因此是 85→84 而不是 85（体例＝能真迁的一律真迁，留下的只有判侧认得的 D 类）。
#    另加对端批 5-N 之后新入库的 webp 政策支 2 行＝本批顺手代收）。**并档后本列一律取合并树现查真值**，两链的历史档位都只作轨迹注。
#   该桶 15 行随档消失（现查 12 行／6 支）；桶与名册同批下压，判据本体 (只降不升) 一字未动。
LABEL_BASELINE = 12  # 〔2026-10-26 平台化删库存域〕31→27＝F7 四格随库存域/删档真实减面（`domain_simple` 已存在／`tenant_read_scope` 店铺／`soft-delete` 已删除／`w08_category_rename_backfill` 物品）。原注：# 〔2026-10-22 平台化删积分域〕50→**45**＝`points_notify.spec.ts` 整档删除（该支 `label其他` 4 行随之离桶）＋`audit_write_landing.spec.ts` 的 `upsert 新建 after` 取数标签位随 points 用例删除（−1）。〔2026-10-23 平台化删报表域〕45→**44**＝`all_team_default_shopping_report.spec.ts` 名册那一格「不可见」（原 :179，report.get 单店围栏 404 例内的断言面值）随该例删除；同档另一半（采购语义）改名保留为 `all_team_default_shopping.spec.ts`。桶与名册同源、判据本体一字未动。〔2026-10-25 平台化删 follow 域（乙案＝删关注产品面、留主题偏好）〕44→**41**＝**−3 格真实减面**＝`entity_follow.spec.ts` 整档退役带走 O 类两格（`报销 #` 原 :522／`进度更新 · 移动 #` 原 :786）＋`follow_transformer.spec.ts` 整档退役带走 F6 类一格（`用户#99`，产出腿 `app/transformers/follow.ts` 同批删除）；⚠️ **另有 F6 两格是换锚不是删格**＝`新评论 · 报销 #`／`核验结果：` 的产出腿是 `NotifyRecipients`＋`FollowNotifyListener` 拼的通知标题／正文模板，关注面下线只摘「关注人收件腿」、**模板一字未改**⇒格随站点换到 `entity_progress_notify.spec.ts:156`／`:188`，格数不变（留旧文件名＝绊线二当场红）。


def test_label_other_bucket_only_shrinks():
    """⑩ `label其他` 桶只降不升；且「降」是真迁进单源／真降级，不是判据或单源消失量出来的。"""
    bs = _bucket_line_sets()
    got = len(bs.get("label其他", set()))
    assert got <= LABEL_BASELINE, (
        "label其他 桶从基线 %d 升到 %d＝spec 里又新抄了产品文案；正解＝服务端错误串进 "
        "server/tests/fixtures/error-copy.ts（批 1 体例），测试自 seed 的数据留本文件内具名常量（批 2 C 类），"
        "既非枚举又非错误契约产出的 prose 留字面量并上报（批 2 D 类）" % (LABEL_BASELINE, got))
    # 反证：这一桶是兜底桶，判据若整根失效，行会全落进这里或全消失，两种都要先红
    assert tri.bucket_of("货位") == "label其他", (
        "兜底桶判据已认不出不落四张词表的中文＝桶的读数不可信")
    assert tri.bucket_of("目标店铺不存在") == "错误提示", (
        "兜底桶判据把错误串也吞进 label其他＝上面那个 ≤%d 是被越桶代位收口量出来的假降" % LABEL_BASELINE)
    # 反证：降是真迁，不是把单源删空／把 import 撤掉
    assert ERR_COPY_SOURCE.is_file(), "单源文件缺席＝label其他 的降是「文案被删」量出来的，不是迁移量出来的"
    keys = re.findall(r"^  ([a-z_0-9]+): '", ERR_COPY_SOURCE.read_text(encoding="utf-8"), re.M)
    assert len(keys) >= 209, (
        "单源只剩 %d 枚面值（批 5-AB 收口现查 209 枚＝批 5-AA 档的 208 枚＋丙类刀二那一枚表值 `已使用`"
        "（键名 `stock_reason_builtin_useup_name`＝出库原因默认规则 `builtin` 行的 `name`）；"
        "⚠️ 批 5-X 另有 2 枚进 `COPY_RE`＝正则不是 `: '` 形、不计入本数）" % len(keys))
    refs = [p for p in SPEC_DIR.rglob("*.spec.ts") if "fixtures/error-copy" in p.read_text(encoding="utf-8")]
    # 〔 平台化删 follow 域（乙案）〕**95→94**：`task_follower_authoritative.spec.ts` 与
    # 同批 **＋1**＝`task_json_rmw_collision.spec.ts` **新接** import（换靶承接那两枚 409 面值
    # `COPY.task_member_already_in`／`task_member_not_in`，改前该支整支零引用）⇒净 −1。
    #   不再 import 本件；逐支现查见 `refs` 列表，禁手抄）。
    assert len(refs) >= 31, (
        "引用单源的 spec 只剩 %d 支（〔2026-11-04 平台化删团队组＋排班组〕58→**31**＝团队组／排班组专属测试整档退役带走 27 支既有 import 支；上一档＝〔2026-10-22 平台化删积分域〕96→**95**＝`points_notify.spec.ts` 整档删除，它是本件的既有 import 支；现查 95 支＝98 − `after_sale.spec.ts`（售后域）− `defect.spec.ts`（瑕疵域）− `points_notify.spec.ts`（积分域）；上一档＝批 5-AA 收口现查 100 支＝批 5-Y 档的 97 支＋本批三支**新接** import："
        "`purpose_reorder`／`purpose_single_layer`／`revoked-membership-visibility`（三支改前**整支零引用**＝现查 `grep -c fixtures/error-copy` 各 0，"
        "所以本批是**加档**不是原地换形，与批 5-Z 那一档不动的理由相反）；"
        "另四支 `form_mount`／`form_submission_inspect_image_url`／`item_unit_single_source`／`wechat_auth_degrade` 先前已 import、"
        "批 5-X 才把该 import 用起来＝⚠️「import 在位而站点不用」骗得过本条、骗不过 ㉟／㊱／㊲／㊳ 的逐支引用位计数。"
        "⚠️ 批 5-AB（刀二）**故意不加档**＝`team_scope_batch2.spec.ts` 早在批 5-U 就 import 了本件（当时只用 `out_reason_unresolvable`），"
        "本批是把已在位的 import 多用起来一枚＝体例同批 5-X 那四支⇒本条仍停在 100＝档位不动，"
        "「在位而不用」那一手由 ㊴ 的逐支引用位计数与站点原文绊线负责抓。"
        "⚠️ 本条同样**不含** `punch_transformer`（㉟ 绊线六／㊱ 绊线四）**也不含** `notification_point_config`（㊲ 绊线四）"
        "＝两支都是 C 类语料、按体例**不许**接本件，它们落进 `refs` 才是问题（假降）" % len(refs))


# ---- B⑪ 通知域（批 5-B）迁移方向棘轮（； 收窄至零） ----

# 原上限＝4＝判为 D 类不迁的那四枚**模板成品正文**（`PointsNotifyListener` 拼出的
# `${分类名} ${变动量}，变动后余额 ${余额}`，当年只把自 seed 的分类名收成常量插值）。
#   上限随之由 4 **真降到 0**（不是为凑绿「放宽/删断言」，是判据对象的产出方不存在了）。
NOTIFY_LABEL_MAX = 0



# 本域三支在 `label其他` 的残留上限＝**0**（与通知域那 ≤4 的区别＝本域 17 枚一根根查过产出方，
# 全部走服务端错误契约 `err.badRequest`／`err.conflict` ⇒ 无「必须动 app 侧才收得掉」的 D 类留手）。
# 既已清零，本条钉的是「清零不许回弹」，同时绊住两种把 0 量歪的手：撤 import 抄回字面量、
# 以及词表扩词把整桶代位收口（那种降会让下一域白跑）。
SPLIT_TRANSFER_LABEL_MAX = 0



# `schedule_ratio_month` 各 0 行），另两支各留一枚**判为 D 类**的：`schedule_cross_team` 那枚断的是 2 字短段
# 收紧＝改判据强度须另裁＝§7 限度 3 的实例），`schedule_delete_guard` 那枚是**断言自己的说明句**「应为 400」
# ＝本链第一次现查到的 C1 位置盲区新例（原先它与同块的期望值被合并成一枚读数，把期望值迁走后它才独立显形）。


# ---- B⑭ AI 域（批 5-E）残留棘轮 ----

#   （它那枚判为 D 类的 `周日`＝`ask-context.ts` 用 `'日一二三四五六'[dt.getUTCDay()]` 取位拼词，无面值可收）。
#   同批上限 1→**0**＝残留面归零：余下两支在 `label其他` 现查各 0 行，钉的是「清零不许回弹」。
#   ⚠️ 分母归零后本域不再钉「残留里必须认得出那枚 D 类面值」（少一支就无从认），改为显式零断言，见用例内注。
AI_LABEL_MAX = 0
AI_SPECS = (
    "ai_inspect_concurrency.spec.ts", "ai-answer-blocks.spec.ts",
)
# 本批判为 **C 类**（测试自 seed）的六枚面值：它们必须留在各自 spec 里。
# 一旦被塞进单源＝「为了给桶清零而把测试语料冒充产品文案」，那条下降就不是迁移量出来的。
AI_SEED_TEXTS = ("迟到早退怎么扣鸡腿的", "迟到", "鸡腿", "怎么", "线上", " 还有 5 件")
# 两支的 `assert.` 出现数（＝C 类提常量那一手的下限绊线：把断言删掉同样能让字面量离开比较位）。
AI_ASSERT_FLOORS = {
    "ai_inspect_concurrency.spec.ts": 45,
    "ai-answer-blocks.spec.ts": 23,
}


def test_ai_domain_residue_stays_capped():
    """⑭ AI 域两支的残留只降不升（归零后即「不许回弹」），且那个 0 是「进单源＋C 类留本文件具名常量」量出来的。"""
    bs = _bucket_line_sets()
    label = bs.get("label其他", set())
    # 合成反证：尾名匹配一旦失效，下面的 ≤0 会被空集恒真放过
    probe = {("server/tests/ai-answer-blocks.spec.ts", 1), ("server/tests/other.spec.ts", 2)}
    assert {k for k in probe if any(k[0].endswith(n) for n in AI_SPECS)} == {
        ("server/tests/ai-answer-blocks.spec.ts", 1)}, "本域尾名匹配失效＝那条 ≤%d 是空集量出来的假绿" % AI_LABEL_MAX
    # 前提绊线：两支文件都还在（残留归零靠删档量出来时，这条先红）
    for n in AI_SPECS:
        assert (SPEC_DIR / n).is_file(), "本域 %s 不在＝残留归零是靠删档量出来的" % n
    residue = {(f, ln) for f, ln in label if any(f.endswith(n) for n in AI_SPECS)}
    assert len(residue) <= AI_LABEL_MAX, (
        "AI 域在 label其他 的残留从 %d 涨到 %d＝又往这两支里抄回产品文案了；"
        "正解＝prompt／直答成品串里的段名进 error-copy.ts，canon 数字拼出的约束句进 COPY_RE 形态类，"
        "测试自造的语料留本文件内具名常量（C 类），单字表位拼出的词上报等裁（D 类）"
        % (AI_LABEL_MAX, len(residue)))
    # 非空绊线：分母归零后以显式零断言代替上限语义——本域两支在 `label其他` 必须一枚不留
    vals = {v for f, buckets in R["per_file"].items() if any(f.endswith(n) for n in AI_SPECS)
            for _, v in buckets.get("label其他", [])}
    assert not vals, (
        "本域两支里仍留中文面值 %s＝上面那个 0 是判据整根失效量出来的假降（现查面值集：%s）"
        % (AI_LABEL_MAX, "／".join(sorted(vals)) or "空"))
    # 绊线一：单源里批 5-E 那 3＋4 枚键还在（本体被删＝残留的降是「删单源」量出来的）
    src = ERR_COPY_SOURCE.read_text(encoding="utf-8")
    b5e = re.findall(
        r"^  (?:ai_prompt_duty_empty|ai_prompt_team_data_block|ai_answer_duty_none"
        r"|ai_chitchat_branch|config_range_and_step|config_range_only|config_step_only)[:]", src, re.M)
    assert len(b5e) >= 7, (
        "单源里批 5-E 那一段只剩 %d 枚键（收口时 7 枚）＝本域那个 ≤%d 是删本体量出来的"
        % (len(b5e), AI_LABEL_MAX))
    # 绊线二：在册那支按**语义名**引用本批键（撤引用＝字面量抄回）
    named = {
        "ai_inspect_concurrency.spec.ts": ("COPY_RE.config_range_and_step",
                                           "COPY_RE.config_range_only", "COPY_RE.config_step_only"),
    }
    for spec, toks in named.items():
        text = (SPEC_DIR / spec).read_text(encoding="utf-8")
        for t in toks:
            assert t in text, "%s 不再引用 %s＝本批迁过去的判据退回手抄件" % (spec, t)
    # 绊线三（C 类那一手专用的两面）：seed 面值**不许**进单源，且各支的断言数量不许缩
    for s in AI_SEED_TEXTS:
        assert s not in src, "单源里出现了测试语料 %s＝C 类被判成了 B₁，那是「清零」不是迁移" % s
    for spec, floor in AI_ASSERT_FLOORS.items():
        got = (SPEC_DIR / spec).read_text(encoding="utf-8").count("assert.")
        assert got >= floor, (
            "%s 的 assert 出现数从 %d 掉到 %d＝C 类那一手是靠**删断言**让字面量离开比较位的，"
            "正解＝提为本文件内具名常量、判据本体一字未动" % (spec, floor, got))
    # 反证：判据整根若失效（扩词／漏判），上面那个 0 就不是迁移量出来的
    assert tri.bucket_of("无人值班") == "label其他", (
        "兜底桶已认不出本域迁走的串＝那个 ≤%d 是判据失效量出来的假数（词表口径变了须整桶重钉）"
        % AI_LABEL_MAX)



# 本域两支在 `label其他` 的残留钉 **0**：12 枚全是服务端产出的串（四枚 `upsertBatchRow` 拒绝语段＋
# 四枚 `zeroLabel` 派生的归零终态标签），既没有测试自 seed 的语料（C 类），也没有须动 app 侧才收得掉的
# 钉 0 的两种量歪手各有绊线：撤 import 把字面量抄回 spec（按语义名引用本批 7 枚键）、
# 给 `ERR_RE` 扩词把整桶代位收口（`bucket_of` 反向自证）。
BATCH_LABEL_MAX = 0
# 两支的 `assert.` 出现数（＝防「靠删断言让字面量离开比较位」的下限绊线，同 ⑭ 那一手）。
BATCH_ASSERT_FLOORS = {
    "batch_merge_upsert.spec.ts": 115,
    "zeroed_batch_visibility.spec.ts": 46,
}


#   「该支仍存在」为前提，支没了前提即空 ⇒ 不是「放宽」，而是**判据对象消失**：留着只会变成
#   恒真空转（扫 0 支打印通过），比没有更坏，故整条注销并留此沿革注。
#   同批仍在守的通用面＝⑩（桶只降不升＋基线/名册同源）、㉞（分账名册与桶逐格对照）、
#   error-copy 单源键数下限（`>= 209`）与引用支数下限（`>= 96`，含本批 −1）。

# ---- B⑰ 审批域（批 5-H）迁移方向棘轮 ----

# 审批域六支 12 枚全有出处（五枚服务端面值进 `COPY_TEXT`＋两枚交替形进 `COPY_RE`＋三枚改断 canon 同源 `DESC`
# ＋两支 C 类本文件具名常量）⇒残留钉 **0**，体例同 ⑫／⑮／⑯。
# 本域是本链第一次**同时用满四个去向**（A／B₁／B₂／C）的一批，所以绊线也四面：
# 单源里本批 5＋2 枚键在位、六支按语义名引用、六支 `assert.` 出现数不许缩、
# C 类那枚 mock 节点名**不许**进单源（进了＝把测试自 seed 的语料冒充产品契约，桶的降就成了假降）。
APPROVAL_LABEL_MAX = 0
#   故 `named` 里那一条连同其四条 `DESC`／`COPY_TEXT` 引用位一并摘除。
APPROVAL_SPECS = ("approval_pending_notify.spec.ts",
                  "approval_flows.spec.ts", "approval_flow_transformer.spec.ts",
                  "p1_approval_takeover_guards.spec.ts", "p2_approval_task_correctness_guards.spec.ts")
APPROVAL_ASSERT_FLOORS = {
    "approval_pending_notify.spec.ts": 11,
    # 〔 修订〕94→**89**：AUD-02 组（预置 Flow Definition 断言＋快照脚手架）随
    "approval_flows.spec.ts": 89,
    "approval_flow_transformer.spec.ts": 23,
    "p1_approval_takeover_guards.spec.ts": 7,
    "p2_approval_task_correctness_guards.spec.ts": 14,
}


def test_approval_domain_residue_stays_capped():
    """⑰ 审批域五支在 `label其他` 的残留只降不升，且那个 0 是「进单源＋改断同源枚举＋提具名常量」量出来的。"""
    bs = _bucket_line_sets()
    label = bs.get("label其他", set())
    # 合成反证：五支的尾名匹配一旦失效，下面的 ≤0 会被空集恒真放过
    probe = {("server/tests/approval_flows.spec.ts", 1),
             ("server/tests/p2_approval_task_correctness_guards.spec.ts", 2),
             ("server/tests/other.spec.ts", 3)}
    assert {k for k in probe if any(k[0].endswith(n) for n in APPROVAL_SPECS)} == {
        ("server/tests/approval_flows.spec.ts", 1),
        ("server/tests/p2_approval_task_correctness_guards.spec.ts", 2)}, \
        "本域尾名匹配失效＝那条 ≤%d 是空集量出来的假绿" % APPROVAL_LABEL_MAX
    # 前提绊线：五支文件都还在（残留归零靠删档量出来时，这条先红）
    for n in APPROVAL_SPECS:
        assert (SPEC_DIR / n).is_file(), "本域 %s 不在＝残留下降是靠删档量出来的" % n
    residue = {(f, ln) for f, ln in label if any(f.endswith(n) for n in APPROVAL_SPECS)}
    assert len(residue) <= APPROVAL_LABEL_MAX, (
        "审批域在 label其他 的残留从 %d 涨到 %d＝又往这五支里抄回产品文案了；正解见 §5.11 的四个去向："
        "服务端串／落库字段面值进 error-copy.ts 的 `COPY_TEXT`（B₁）、交替形进 `COPY_RE`（B₂）、"
        "canon 枚举中文 label 改断 `DESC`（A 类）、测试自 seed 的语料留本文件具名常量（C 类）"
        % (APPROVAL_LABEL_MAX, len(residue)))
    # 绊线一：单源里批 5-H 那 5 枚面值＋2 枚形态键还在（本体被删＝残留的降是「删单源」量出来的）
    src = ERR_COPY_SOURCE.read_text(encoding="utf-8")
    b5h_text = re.findall(
        r"^  (?:expense_total_field_label|approval_node_leave_manager"
        r"|approval_flow_team_custom_suffix|auth_unauthorized_plain"
        r"|task_assignee_not_team_member):", src, re.M)
    assert len(b5h_text) >= 5, (
        "单源里批 5-H 的面值段只剩 %d 枚（收口时 5 枚）＝本域那个 ≤%d 是删本体量出来的"
        % (len(b5h_text), APPROVAL_LABEL_MAX))
    b5h_re = re.findall(
        r"^  (?:task_early_complete_needconfirm|expense_flow_single_node_rejected):", src, re.M)
    assert len(b5h_re) >= 2, (
        "单源里批 5-H 的两枚交替形只剩 %d 枚＝`COPY_RE` 那两条判据被撤回了手抄件" % len(b5h_re))
    # 绊线二：在册各支按**语义名**引用本批去向（撤引用＝字面量抄回）。
    #   （`COPY.approval_node_leave_manager` 的站点不在，键仍在单源里由绊线一钉住）。
    named = {
        "approval_flows.spec.ts": ("COPY_TEXT.approval_flow_team_custom_suffix",),
        "approval_flow_transformer.spec.ts": ("MOCK_NODE_NAME",),
        "p1_approval_takeover_guards.spec.ts": ("COPY.task_assignee_not_team_member",
                                                "ERROR_CODES.badRequest"),
        "p2_approval_task_correctness_guards.spec.ts": ("COPY_RE.task_early_complete_needconfirm",
                                                        "COPY_RE.expense_flow_single_node_rejected",
                                                        "ERROR_CODES.conflict",
                                                        "ERROR_CODES.badRequest"),
    }
    for spec, toks in named.items():
        text = (SPEC_DIR / spec).read_text(encoding="utf-8")
        for t in toks:
            assert t in text, "%s 不再引用 %s＝本批迁过去的判据退回手抄件" % (spec, t)
    # 绊线三：五支的断言数量不许缩（删断言同样能让字面量离开比较位）
    for spec, floor in APPROVAL_ASSERT_FLOORS.items():
        got = (SPEC_DIR / spec).read_text(encoding="utf-8").count("assert.")
        assert got >= floor, (
            "%s 的 assert 出现数从 %d 掉到 %d＝本域的清零是靠**删断言**量出来的，"
            "正解＝判据本体一字未动、只把面值换成单源引用" % (spec, floor, got))
    # 绊线四：C 类那枚 mock 节点名不许混进单源（§5.6 那一手——测试自 seed 的语料不是产品契约）
    assert not re.search(r"^  [a-z_0-9]+: '店长'", src, re.M), (
        "单源里出现了 mock 节点名 `店长`＝本域那两枚 C 类是被『把测试语料冒充 B₁』量出来的，"
        "该两枚按体例留 approval_flow_transformer 的具名常量")
    # 反证（词表扩词那一手）：本域迁走的串必须**仍**落 `label其他`——一旦 `ERR_RE` 扩词代位收口，
    # 桶的读数就不再是「还剩多少没迁」。
    for s in ("报销总额", "店长审批", "（店铺自定义）", "未登录", "非本店成员"):
        assert tri.bucket_of(s) == "label其他", (
            "兜底桶已认不出本域迁走的串 %s＝词表口径变了（扩词代位收口），label其他 的读数不可信" % s)


# ---- B⑱ 任务域（批 5-I）残留封顶 ----

#   共用的同一函数，409 串由 assignee 分支继续产出 ⇒ 按「有等价面⇒换靶」落到
#   `task_json_rmw_collision.spec.ts`（⑤／⑥），单源两键同步改名 `task_member_*`（见 error-copy.ts 注）。
#   本域残留钉 **0** 的口径不变：那 12 行当年已全部翻动（该支自身残留为 0），删掉它不带走残留行
#   ⇒ 删档不会把「≤0」从真降量成假绿，绊线三那道断言枚数下限才是防「删断言」的那一手。
# 任务域＝`label其他` 12 行／8 支全部翻动（B₁ 八行／六枚键＋B₂ 一行宽泛前缀＋C 类三行具名常量，
# 批 5-I 当时读数）⇒残留钉 **0**，体例同 ⑫／⑮／⑯／⑰。
# 本域构成＝清一色走 HTTP 错误契约或通知模板（与 §5.10 审批域同类），**零枚 A 类**：本域那些串
# 在服务端全是调用点字面量（`err.forbidden('仅任务负责人可操作')` 形），没有任何一处 `export` 出来，
# 不为了凑 A 类去扩 app 侧导出面（授权面＝测试侧文案迁移）。
# 绊线也按四个去向铺：单源里本批 6＋1 枚键在位、八支按语义名引用、八支 `assert.` 出现数不许缩、
# C 类那三枚（`其他`／`全局模板V2`／`打回重做`）**不许**进单源＝把测试自 seed 的语料冒充产品契约，
# 桶的降就成了假降。
TASK_LABEL_MAX = 0
#   ⇒ 删档不带走残留行，`≤0` 的口径不变（`task_json_rmw_collision.spec.ts` 是换靶在册支，只在 `named` 里钉引用位）。
TASK_SPECS = ("task_complete_mount_guard.spec.ts",
              "task_escalate_closed_revive_guards.spec.ts",
              "task_remind.spec.ts",
              "task_template_upsert.spec.ts", "task_window.spec.ts")
TASK_ASSERT_FLOORS = {
    "task_complete_mount_guard.spec.ts": 15,
    "task_escalate_closed_revive_guards.spec.ts": 14,
    "task_remind.spec.ts": 19,
    "task_template_upsert.spec.ts": 46,
    "task_window.spec.ts": 25,
}


def test_task_domain_residue_stays_capped():
    """⑱ 任务域五支在 `label其他` 的残留只降不升，且那个 0 是「进单源＋提具名常量」量出来的。"""
    bs = _bucket_line_sets()
    label = bs.get("label其他", set())
    # 合成反证：五支的尾名匹配一旦失效，下面的 ≤0 会被空集恒真放过
    probe = {("server/tests/task_window.spec.ts", 1),
             ("server/tests/task_remind.spec.ts", 2),
             ("server/tests/other.spec.ts", 3)}
    assert {k for k in probe if any(k[0].endswith(n) for n in TASK_SPECS)} == {
        ("server/tests/task_window.spec.ts", 1),
        ("server/tests/task_remind.spec.ts", 2)}, \
        "本域尾名匹配失效＝那条 ≤%d 是空集量出来的假绿" % TASK_LABEL_MAX
    # 前提绊线：五支文件都还在（残留归零靠删档量出来时，这条先红）
    for n in TASK_SPECS:
        assert (SPEC_DIR / n).is_file(), "本域 %s 不在＝残留下降是靠删档量出来的" % n
    residue = {(f, ln) for f, ln in label if any(f.endswith(n) for n in TASK_SPECS)}
    assert len(residue) <= TASK_LABEL_MAX, (
        "任务域在 label其他 的残留从 %d 涨到 %d＝又往这五支里抄回产品文案了；正解见 §5.12 的四个去向："
        "服务端错误串／通知模板词进 error-copy.ts 的 `COPY_TEXT`（B₁）、跨三条拒绝语共用的宽泛前缀进 "
        "`COPY_RE`（B₂）、测试自 seed 的语料留本文件具名常量（C 类）"
        % (TASK_LABEL_MAX, len(residue)))
    # 绊线一：单源里批 5-I 那 6 枚面值＋1 枚形态键还在（本体被删＝残留的降是「删单源」量出来的）
    #   〔〕其中两枚由 `task_follower_*` 改名 `task_member_*`（判据未动，只换名＋换站点）
    src = ERR_COPY_SOURCE.read_text(encoding="utf-8")
    b5i_text = re.findall(
        r"^  (?:task_closed_prefix|task_member_already_in|task_member_not_in"
        r"|task_window_not_open|task_complete_need_form|task_remind_pending_word):", src, re.M)
    assert len(b5i_text) >= 6, (
        "单源里批 5-I 的面值段只剩 %d 枚（收口时 6 枚）＝本域那个 ≤%d 是删本体量出来的"
        % (len(b5i_text), TASK_LABEL_MAX))
    assert re.search(r"^  loose_task_assignee_required:", src, re.M), (
        "单源里批 5-I 那枚宽泛前缀判据被撤回＝`负责人` 的手抄件回到了 spec")
    # 绊线二：在册各支按**语义名**引用本批去向（撤引用＝字面量抄回）；补了 code 面的那四支额外钉
    # `ERROR_CODES.*`＝防止把「码判据」退回数字字面量。
    named = {
        "task_complete_mount_guard.spec.ts": ("COPY.task_complete_need_form",
                                             "ERROR_CODES.badRequest"),
        "task_escalate_closed_revive_guards.spec.ts": ("COPY.task_closed_prefix",
                                                      "ERROR_CODES.conflict",
                                                      "SEED_REOPEN_NOTE"),
        #   （关注面下线），其两枚 409 判据由 `mutateMembers` 的 assignee 分支继续产出 ⇒ 站点换到本档。
        "task_json_rmw_collision.spec.ts": ("COPY.task_member_already_in",
                                            "COPY.task_member_not_in",
                                            "ERROR_CODES.conflict"),
        "task_window.spec.ts": ("COPY.task_window_not_open", "ERROR_CODES.badRequest"),
        "task_remind.spec.ts": ("COPY.task_remind_pending_word",),
        "task_template_upsert.spec.ts": ("TEST_RENAMED_GLOBAL_TEMPLATE_NAME",),
    }
    for spec, toks in named.items():
        text = (SPEC_DIR / spec).read_text(encoding="utf-8")
        for t in toks:
            assert t in text, "%s 不再引用 %s＝本批迁过去的判据退回手抄件" % (spec, t)
    # 绊线三：五支的断言数量不许缩（删断言同样能让字面量离开比较位）
    for spec, floor in TASK_ASSERT_FLOORS.items():
        got = (SPEC_DIR / spec).read_text(encoding="utf-8").count("assert.")
        assert got >= floor, (
            "%s 的 assert 出现数从 %d 掉到 %d＝本域的清零是靠**删断言**量出来的，"
            "正解＝判据本体一字未动、只把面值换成单源引用" % (spec, floor, got))
    # 绊线四：C 类那三枚不许混进单源（体例同 ⑰ 的 mock 节点名那一手）
    assert not re.search(r"^  [a-z_0-9]+: '(其他|全局模板V2|打回重做)'", src, re.M), (
        "单源里出现了本域 C 类的测试自 seed 语料＝那三枚是被『把测试语料冒充 B₁』量出来的，"
        "该三枚按体例留各自 spec 的具名常量")
    # 反证（词表扩词那一手）：本域迁走的串必须**仍**落 `label其他`——一旦 `ERR_RE`／`STATUS_RE` 扩词
    # 代位收口，桶的读数就不再是「还剩多少没迁」。
    for s in ("任务已关闭", "已在任务中", "不在任务中", "未到可完成时间", "表单", "待完成", "负责人"):
        assert tri.bucket_of(s) == "label其他", (
            "兜底桶已认不出本域迁走的串 %s＝词表口径变了（扩词代位收口），label其他 的读数不可信" % s)


# ---- B⑲ 上传引用与缩略图域（批 5-J）残留封顶 ----

# 本域两支在 `label其他` 的 18 行全部翻动⇒残留钉 **0**，体例同 ⑫／⑮／⑯／⑰／⑱。
# 与前面各域最不同的一点＝**一支纯 C 类**：`upload_refs_gate` 那 15 枚不是产品文案，而是测试自己喂进
# `assertUploadRefs／assertUploadRef` 的**字段名 label 入参**（闸把入参原样回显进拒绝语）。按体例它们
# 留本文件具名常量（`FIELD_*` 五枚），**不许**进单源＝进了即把测试语料冒充产品契约，那个 0 是假降。
# 唯一的服务端串＝`非法落盘路径: ${rel}`（`upload.ts:205` 抛**裸 `Error`**、无 `code` 可断）⇒走单源头行
# 「例外」条，一枚键覆盖三支点（缩略图那条的三枚路径穿越样本）。
UPLOAD_LABEL_MAX = 0
UPLOAD_SPECS = ("upload_refs_gate.spec.ts", "thumbnails.spec.ts")
UPLOAD_ASSERT_FLOORS = {
    "upload_refs_gate.spec.ts": 18,
    "thumbnails.spec.ts": 18,
}


def test_upload_domain_residue_stays_capped():
    """⑲ 上传引用与缩略图域两支在 `label其他` 的残留只降不升，且那个 0 是「接单源＋提具名常量」量出来的。"""
    bs = _bucket_line_sets()
    label = bs.get("label其他", set())
    # 合成反证：两支的尾名匹配一旦失效，下面的 ≤0 会被空集恒真放过
    probe = {("server/tests/upload_refs_gate.spec.ts", 1),
             ("server/tests/thumbnails.spec.ts", 2),
             ("server/tests/other.spec.ts", 3)}
    assert {k for k in probe if any(k[0].endswith(n) for n in UPLOAD_SPECS)} == {
        ("server/tests/upload_refs_gate.spec.ts", 1),
        ("server/tests/thumbnails.spec.ts", 2)}, \
        "本域尾名匹配失效＝那条 ≤%d 是空集量出来的假绿" % UPLOAD_LABEL_MAX
    # 前提绊线：两支文件都还在（残留归零靠删档量出来时，这条先红）
    for n in UPLOAD_SPECS:
        assert (SPEC_DIR / n).is_file(), "本域 %s 不在＝残留下降是靠删档量出来的" % n
    residue = {(f, ln) for f, ln in label if any(f.endswith(n) for n in UPLOAD_SPECS)}
    assert len(residue) <= UPLOAD_LABEL_MAX, (
        "上传引用与缩略图域在 label其他 的残留从 %d 涨到 %d＝又往这两支里抄回文案了；正解见 §5.13 的两个去向："
        "服务端产出的串进 error-copy.ts 的 `COPY_TEXT`（B₁，本域只有 `非法落盘路径` 一枚），"
        "测试自己喂进闸的字段名 label 留本文件具名常量（C 类）"
        % (UPLOAD_LABEL_MAX, len(residue)))
    # 绊线一：单源里本批那枚面值键还在（本体被删＝残留的降是「删单源」量出来的）
    src = ERR_COPY_SOURCE.read_text(encoding="utf-8")
    assert re.search(r"^  upload_illegal_path:", src, re.M), (
        "单源里批 5-J 那枚 `upload_illegal_path` 被撤回＝缩略图那三支点的 `非法落盘路径` 回到了手抄件")
    # 绊线二：两支按**语义名**引用本批去向（撤引用＝字面量抄回）。本域**没有** `ERROR_CODES.*`＝
    # 该处抛裸 `Error` 无码可断，不为了凑码面去改 app 侧抛出形态（那是改判据本体，须另裁）。
    named = {
        "thumbnails.spec.ts": ("COPY.upload_illegal_path",),
        "upload_refs_gate.spec.ts": ("FIELD_GOODS_IMAGE", "FIELD_AVATAR", "FIELD_ATTACHMENT",
                                     "FIELD_COMMENT_IMAGE", "FIELD_BOX_IMAGE"),
    }
    for spec, toks in named.items():
        text = (SPEC_DIR / spec).read_text(encoding="utf-8")
        for t in toks:
            assert t in text, "%s 不再引用 %s＝本批迁过去的判据退回手抄件" % (spec, t)
    # 绊线三：两支的断言数量不许缩（删断言同样能让字面量离开比较位）
    for spec, floor in UPLOAD_ASSERT_FLOORS.items():
        got = (SPEC_DIR / spec).read_text(encoding="utf-8").count("assert.")
        assert got >= floor, (
            "%s 的 assert 出现数从 %d 掉到 %d＝本域的清零是靠**删断言**量出来的，"
            "正解＝判据本体一字未动、只把面值换成单源引用或具名常量" % (spec, floor, got))
    # 绊线四：C 类那五枚字段名 label 不许混进单源（体例同 ⑰ 的 mock 节点名、⑱ 的自 seed 语料那一手）
    assert not re.search(r"^  [a-z_0-9]+: '(商品图片|头像|附件|评论图片|箱子图片)'", src, re.M), (
        "单源里出现了本域 C 类的字段名 label＝那 15 枚入参位是被『把测试语料冒充 B₁』量出来的，"
        "该五枚按体例留 upload_refs_gate 的具名常量")
    # 反证（词表扩词那一手）：本域迁走的串必须**仍**落 `label其他`——一旦 `ERR_RE` 扩词代位收口，
    # 桶的读数就不再是「还剩多少没迁」。
    for s in ("非法落盘路径", "商品图片", "头像", "附件", "评论图片", "箱子图片"):
        assert tri.bucket_of(s) == "label其他", (
            "兜底桶已认不出本域迁走的串 %s＝词表口径变了（扩词代位收口），label其他 的读数不可信" % s)


# ---- B⑳ 绑号与限流域（批 5-K）残留封顶 ----

# 本域三支在 `label其他` 的 7 行全部翻动⇒残留钉 **0**，体例同 ⑫／⑮／⑯／⑰／⑱／⑲。
# 去向两面＝两枚服务端产出串进 `COPY_TEXT`（B₁，其中 `过于频繁` 一枚键覆盖 `user_bind_lock` 的**五站点同值**
# ＝「同值多站点只数一次」那一形）＋一枚交替形进 `COPY_RE`（B₂：`店铺成员|绑定占位`，两条拒绝路径各一句）。
# 本域**零枚 C 类**（三支比较位里没有测试自 seed 的语料），故 ⑰／⑱／⑲ 那面「C 类不许混进单源」的绊线在这里
# 换成**防静默收紧**那一手：`过于频繁` 的面值必须**恰为这四字**。收成全串＝把原判据 `/过于频繁/` 换成
# 「必须是这句」＝改判据强度（须另裁）；并进中间件那句 `请求过于频繁，请稍后再试`＝把回 429 的另一条路径
# 当成同一枚（同形不同句，本域五站点同处都断 `code === 400`＝由码判据钉住是绑定码闸那句）。
BIND_LABEL_MAX = 0
BIND_ASSERT_FLOORS = {
    "user_bind_lock.spec.ts": 22,
    "user_bind_placeholder.spec.ts": 35,
    "user_bind_shadow_transfer.spec.ts": 24,
}


# ---- B㉓ HTTP 入口 action 校验域（批 5-N）迁移方向棘轮 ----

# 两支 6 行 ⇒ 残留钉 **0**：本域没有「须动 app 侧才收得掉」的 D 类，也没有测试自 seed 的中文语料（C 类 0 枚）；
# `ApiController.handle` 里那两条拒绝串是**函数内字面量**、该模块没 export 文案常量⇒不为了凑 A 类去扩 app 侧
# 导出面，按 B₁ 收面值（体例同 ㉑ 的 `扣本人`／㉒ 的三个 label）。本域与 ㉒ 的区别＝**同一枚服务端串在两支里
# 各按一种强度被断**（`缺少 action 字段`＝`bodyparser_compat` 三站点断逐字相等、`http_smoke` 断宽泛前缀），
# 于是单源里同时躺着 `COPY_TEXT.action_missing_field` 与 `COPY_RE.loose_missing_action` 两形。
# 最易退回去的方式＝把 http_smoke 那处"顺手收紧"成 `COPY.action_missing_field`：桶读数照样是 0，
# 但判据从「包含前段」变成「整句可匹配」＝静默改判据强度，故两枚 B₂ 按**正则原文**钉。
HTTP_LABEL_MAX = 0
HTTP_SPECS = ("bodyparser_compat.spec.ts", "http_smoke.spec.ts")
# 每支各自的 `assert.` 出现数下限（批 5-N 迁移时零枚增删断言⇒两支读数与迁移前逐字相同）
HTTP_ASSERT_FLOORS = (("bodyparser_compat.spec.ts", 25), ("http_smoke.spec.ts", 44))
HTTP_B1_KEYS = ("action_missing_field", "action_unknown_prefix")
HTTP_B2_SHAPES = (
    "loose_missing_action: /缺少 action/",
    "bad_json_word_alternation: /JSON|解析/i",
)


def test_http_entry_action_domain_residue_stays_capped():
    """㉓ HTTP 入口 action 校验域在 `label其他` 的残留只降不升，且那个 0 是 B₁／B₂ 两个去向各自落位的量出来的。"""
    bs = _bucket_line_sets()
    label = bs.get("label其他", set())
    # 合成反证：尾名匹配必须挑得出这两支（样本刻意含一支不相干 spec）；失效时下面那条 ≤0 会被空集恒真放过
    probe = {("server/tests/bodyparser_compat.spec.ts", 1),
             ("server/tests/http_smoke.spec.ts", 2),
             ("server/tests/other.spec.ts", 3)}
    assert {k for k in probe if any(k[0].endswith(n) for n in HTTP_SPECS)} == {
        ("server/tests/bodyparser_compat.spec.ts", 1),
        ("server/tests/http_smoke.spec.ts", 2)}, \
        "本域尾名匹配失效＝那条 ≤%d 是空集量出来的假绿" % HTTP_LABEL_MAX
    # 前提绊线：两支都还在（残留归零靠删档量出来时，这两条先红）
    for n in HTTP_SPECS:
        assert (SPEC_DIR / n).is_file(), "本域 %s 不在＝残留下降是靠删档量出来的" % n
    residue = {(f, ln) for f, ln in label if any(f.endswith(n) for n in HTTP_SPECS)}
    assert len(residue) <= HTTP_LABEL_MAX, (
        "HTTP 入口 action 校验域在 label其他 的残留从 %d 涨到 %d＝又往这两支里抄回产品文案了；正解见 §5.17 的去向："
        "服务端拒绝串进 error-copy.ts 的 `COPY_TEXT`（B₁），`/缺少 action/` 与 `/JSON|解析/i` 那种"
        "刻意只认前段／任一词的形态类进 `COPY_RE`（B₂，正则原文逐字搬）" % (HTTP_LABEL_MAX, len(residue)))
    # 绊线一：单源里本批两枚 B₁ 键还在（本体被删＝残留的降是「删单源」量出来的）
    src = ERR_COPY_SOURCE.read_text(encoding="utf-8")
    for key in HTTP_B1_KEYS:
        assert re.search(r"^  %s: '" % key, src, re.M), (
            "单源里批 5-N 的 %s 被撤回＝本域那处又变成手抄件" % key)
    # 绊线二：两枚 B₂ 按**正则原文**钉（收成任一全串＝静默收紧判据，桶读数看不出来）
    for shape in HTTP_B2_SHAPES:
        assert re.search(r"^  %s," % re.escape(shape), src, re.M), (
            "单源里那枚 B₂ 判据不再逐字是 `%s`＝宽泛前缀／交替形被收紧（原判据刻意只认前段或任一词，"
            "收紧＝改判据强度，须另批逐处核）" % shape)
    bp = (SPEC_DIR / "bodyparser_compat.spec.ts").read_text(encoding="utf-8")
    hs = (SPEC_DIR / "http_smoke.spec.ts").read_text(encoding="utf-8")
    # 绊线三（引用面）：三个站点共用同一枚 B₁（退回手抄或各自另立键都在这里红）
    got_bp = bp.count("COPY_TEXT.action_missing_field")
    assert got_bp >= 3, (
        "bodyparser_compat 里 `COPY_TEXT.action_missing_field` 只剩 %d 处引用＝三站点（好 JSON 缺字段／`{}`／"
        "空 body）有一处退回手抄件；那一族本就该共用一枚单源键" % got_bp)
    for t in ("COPY_RE.loose_missing_action", "COPY.action_unknown_prefix", "COPY_RE.bad_json_word_alternation"):
        # 按**词边界**钉引用：只写 `t in hs` 会被 `COPY.action_unknown_prefix_typo` 这种改名糊过去
        # （子串仍在＝绊线不红，但运行时那枚键是 undefined＝判据静默失效），故用 `\b` 收尾的正则。
        assert re.search(r"%s\b" % re.escape(t), hs), (
            "http_smoke 不再逐字引用 %s＝本批迁过去的判据退回手抄件，或被改指到别的键" % t)
    # 绊线四（批 1 体例第 1 条）：同处那三对「断 code ＋断 msg」的裸码已具名化，引用数不许缩
    got_bp_code = bp.count("ERROR_CODES.badRequest")
    assert got_bp_code >= 3, (
        "bodyparser_compat 的 `ERROR_CODES.badRequest` 引用从 ≥3 掉到 %d＝本批具名化那三处退回裸数字" % got_bp_code)
    got_hs_code, got_hs_404 = hs.count("ERROR_CODES.badRequest"), hs.count("ERROR_CODES.notFound")
    assert got_hs_code >= 3 and got_hs_404 >= 2, (
        "http_smoke 的码具名化引用数掉到 badRequest=%d／notFound=%d＝本批同处钉住的 code 判据被撤"
        % (got_hs_code, got_hs_404))
    # 绊线五：两支断言数量各设下限（删断言同样能让字面量离开比较位）
    for n, floor in HTTP_ASSERT_FLOORS:
        got = (SPEC_DIR / n).read_text(encoding="utf-8").count("assert.")
        assert got >= floor, (
            "%s 的 assert 出现数从 %d 掉到 %d＝本域的清零是靠**删断言**量出来的，"
            "正解＝判据本体一字未动、只把面值换成单源引用" % (n, floor, got))
    # 反证（词表扩词那一手）：本域迁走的四枚串必须**仍**落 `label其他`
    for s in ("缺少 action 字段", "缺少 action", "未知 action 前缀: unknownPrefix", "JSON|解析"):
        assert tri.bucket_of(s) == "label其他", (
            "兜底桶已认不出本域迁走的串 %s＝词表口径变了（扩词代位收口），label其他 的读数不可信" % s)
# ---- B㉔ 业绩考核域（本链批 6 面）迁移方向棘轮（； 平台化收窄） ----

# 【 平台化沿革】本域原先覆盖三支＝`perf_settlement.spec.ts`（结算支，D 类 2 枚）＋
#   只剩 `perf_review_edit.spec.ts` ⇒ 本域收窄为「编辑支单支」：
#     · 删掉结算支那条 ≤2 读数与其 D 类两枚反证——`不补算`／`阈值倒置店` 的产出腿
#     · 编辑支「不许退回手抄」的判据本体**一字未动**，只把读数收成一支、断言下限按现查 83→**58** 重钉
#   原注（留作沿革）：这 10 处是批 6 施工时就直接接单源写的（`39f814cc3` 一出生就引用单源），
#   故那个 0 不是「迁走」量出来的；本条钉的是「不许退回手抄」。


#   判据失去对照物。单源里 `perf_enabled_not_bool`／`perf_reward_below_min`／`perf_threshold_rejected`
#   三枚键仍在（供未来挂入业绩编辑面时复用），但不再由本档钉引用位。


# 一支 3 行 ⇒ 残留钉 **0**：本域没有「须动 app 侧才收得掉」的 D 类，也没有测试自 seed 的中文语料（C 类 0 枚），
# 三条判据又都是**包含形**⇒面值就够（B₂ 0 枚）。两枚面值＝`已被占用`（`ItemService.ts:3287` 那句
# 本域特有的一面＝箱子域那枚 `box_update_nothing_to_change: '没有要修改的内容'` 与本域那枚**同义不同字**＝
# 两条不同产出串；最容易的退化是「看起来一句话」而把两枚并成一枚＝其中一域的判据静默改指另一域那句，
# 桶读数照样是 0⇒故本枚额外把箱子那枚的**逐字面值**也钉在位。
ITEM_LABEL_MAX = 0
ITEM_ASSERT_FLOOR = 24
ITEM_B1_KEYS = ("item_master_name_taken_segment", "item_master_edit_no_fields")
# 本批两枚键各自的引用站点数（`已被占用` 被两站点复用＝「同值多站点只数一次」那一手不许拆回两份手抄）
ITEM_B1_SITES = (("COPY.item_master_name_taken_segment", 2), ("COPY.item_master_edit_no_fields", 1))



#   A7／名册类守卫的反向哨（域删了、钉子还在 ⇒ 当场判红）正是走这条通道。

# ---- B㉗ 建档权限闸报错域（批 5-Q）迁移方向棘轮 ----

# 本域＝**一枚面值的两条断言腿**＝`item_master_defaults_s1.spec.ts` 那条走 `assert.rejects` 的谓词位（原判据在 :351，
# 扫描器把整支多行 `assert.rejects(...)` 的实参算成 :350＋:351 两行）＋`tenant_read_scope.spec.ts:224` 那条走 `assert.match`；
# 产出方＝同一个权限位（`item.master.manage`）的闸在 `ItemService.ts:329`（`createItem` 无档新建腿）与 `:718`
# ⚠️ 与 ⑫～⑰ 那一族不同的地方＝残留**按面值筛而不是按文件筛**：`tenant_read_scope` 那支另有一枚 `:508` 的 `店铺`
# 与建档闸无关、仍留在桶里⇒按文件钉 0 会把那枚不相干的也算成本域欠账＝一出生就红的假判据；按面值筛才与
# 「本批真迁了什么」严格同源（代价＝本域收干净时该支不会整支离开名册，⑩ 的支数因此只 −1，已在 ⑩ 注里点名）。
# 钉 0 的四种量歪手各有绊线＝撤 import 抄回字面量（面值现查残留）、单源删键（键在位）、删断言（逐支 `assert.` 下限）、
# 词表扩词代位收口（`bucket_of` 反证）。另一面（本域特有）＝服务端那句在**两处各写一遍**、`ItemService` 没 export
# 任何文案常量⇒A 类正解要动 app 导出面、超出「守卫＋登记」授权（同批 5-O 呈报 ① 那一手），本批只把「两处同一句」
# 这个事实本身钉成绊线（app 侧全串出现次数 ≥2）；若哪天服务端把它提成导出常量，该绊线会**先红**＝届时把判据改断
# 同源符号（A 类）并同步本枚，**不许**把 ≥2 放宽成 ≥1。
ROLE_LABEL_MAX = 0
ROLE_SEGMENT = "老板与区域主管"
ROLE_SERVER_SENTENCE = "新建分类仅限老板与区域主管，请挂到已有分类或联系其新增"
ROLE_ASSERT_FLOORS = {"item_master_defaults_s1.spec.ts": 50, "tenant_read_scope.spec.ts": 95}
ROLE_B1_KEY = "item_master_create_role_segment"
ROLE_B1_SITE = "COPY.item_master_create_role_segment"


# ---- B㉘ AI 核验降级「转人工」口径域（批 5-R）迁移方向棘轮 ----

# 本域 4 行／3 支的去向全在 B₂＝**只一枚** `COPY_RE` 键（同一条尾锚判据 `/请人工核验$/` 被三支四站点共用＝
# 「同值多站点只数一次」那一形第一次落在 `COPY_RE` 上），A／B₁／C／D 类各 0 枚；
# 产出方＝`server/app/services/ai-shared.ts` 里 **5 条**降级 msg（`:297` 超时模板／`:353` 未配置／`:365` 图片不可读／
# `:371` 结果不可解析／`:403` 外呼失败模板；该文件现查 `请人工核验` 共 **6** 处＝这 5 条 msg＋`:392` 一处留痕注释，
# 所以下限取 5 而非 6）＝前半句各不同、只有尾段「，请人工核验」相同⇒原判据刻意只认尾段＋`$`
# （语义＝「无论走哪条降级腿都必须落到转人工口径」），收成任一全串＝把「五条腿任一」换成「必须是这条」＝改判据强度，
# 所以本枚的残留筛法同 ㉗ 一样按**面值**筛不是按文件筛（`form_submission_inspect_image_url:232` 另有一枚 `无图片` 留守）。
TAIL_LABEL_MAX = 0
TAIL_SEGMENT = "请人工核验$"  # 分拣器读到的面值＝正则源码本体（含尾锚 `$`），不是产品文案整句
TAIL_RE_SRC = r"请人工核验\$"  # 单源里按**正则原文**钉的那一段（防被收成整句＝静默收紧判据）
TAIL_SPECS = ("ai_check_degrade_trace.spec.ts", "ai_inspect_failure_trace.spec.ts",
              "form_submission_inspect_image_url.spec.ts")
TAIL_REF_FLOORS = {"ai_check_degrade_trace.spec.ts": 1, "ai_inspect_failure_trace.spec.ts": 1,
                   "form_submission_inspect_image_url.spec.ts": 2}
TAIL_ASSERT_FLOORS = {"ai_check_degrade_trace.spec.ts": 34, "ai_inspect_failure_trace.spec.ts": 35,
                      "form_submission_inspect_image_url.spec.ts": 41}
TAIL_B2_KEY = "ai_fallback_to_human_tail"
TAIL_B2_SITE = "COPY_RE.ai_fallback_to_human_tail"
TAIL_PRODUCER_FILE = "server/app/services/ai-shared.ts"
TAIL_PRODUCER_MIN = 5  # 五条产出腿各写一遍尾段；提成导出常量后本数会掉⇒本绊线先红（见枚注）


def test_ai_fallback_to_human_domain_residue_stays_capped():
    """㉘ 批 5-R（AI 核验降级「转人工」口径域）残留只许 ≤0，且「降」是真迁进单源、不是判据失效或删断言。"""
    bs = _bucket_line_sets()
    # 反证（合成样本离真跑）：面值筛选必须挑得出来。写成 `v in TAIL_SEGMENT` 或整串比较都会让下面的 ≤0 空集假绿；
    # 样本刻意含**三支各一枚不相干面值**（`无图片`／`响应超时`／建档闸中段）＝证明筛的是这一枚，不是这一支。
    probe = [("server/tests/ai_check_degrade_trace.spec.ts", 208, TAIL_SEGMENT),
             ("server/tests/ai_inspect_failure_trace.spec.ts", 191, TAIL_SEGMENT),
             ("server/tests/form_submission_inspect_image_url.spec.ts", 269, TAIL_SEGMENT),
             ("server/tests/form_submission_inspect_image_url.spec.ts", 319, TAIL_SEGMENT),
             ("server/tests/form_submission_inspect_image_url.spec.ts", 232, "无图片"),
             ("server/tests/ai_check_degrade_trace.spec.ts", 209, "响应超时"),
             ("server/tests/tenant_read_scope.spec.ts", 224, ROLE_SEGMENT)]
    assert {(f, ln) for f, ln, v in probe if v == TAIL_SEGMENT} == {
        probe[0][:2], probe[1][:2], probe[2][:2], probe[3][:2]}, (
        "本域面值筛选失效＝那条 ≤%d 是空集量出来的假绿" % TAIL_LABEL_MAX)
    # 文件在位：三支都得还在（删档也能让残留归零）
    for n in TAIL_SPECS:
        assert (SPEC_DIR / n).is_file(), "%s 不在＝本域残留是被**删档**量出来的，不是迁移量出来的" % n
    # 主判据：域内残留按面值筛 ≤0
    residue = {(f, ln) for f, buckets in R["per_file"].items()
               for ln, v in buckets.get("label其他", []) if v == TAIL_SEGMENT}
    assert len(residue) <= TAIL_LABEL_MAX, (
        "AI 降级口径域残留从 0 升到 %d＝有站点把 `/请人工核验$/` 抄回了断言位；正解＝引用派生 "
        "`COPY_RE.%s`＝正则原文逐字不变、本体一字未动" % (len(residue), TAIL_B2_KEY))
    # 绊线一：单源里本批那枚键按**正则原文**在位（收成整句＝把尾锚判据静默收紧＝改判据强度，须另裁）
    src = ERR_COPY_SOURCE.read_text(encoding="utf-8")
    assert re.search(r"^  %s: /%s/," % (TAIL_B2_KEY, TAIL_RE_SRC), src, re.M), (
        "单源里批 5-R 的 %s 不是 `/请人工核验$/` 这个形＝要么被撤（四站点退回手抄件）、要么被收成整句（＝静默收紧判据）"
        % TAIL_B2_KEY)
    # 绊线二（本域特有）：app 侧那条尾段仍由**五条降级腿各写一遍**＝「一枚键承接四站点」的根据。
    # 服务端哪天把它提成导出常量（A 类正解），本绊线先红⇒届时测试改断同源符号并同步本枚，**不许**把下限放宽。
    app = (ROOT / TAIL_PRODUCER_FILE).read_text(encoding="utf-8")
    assert app.count("请人工核验") >= TAIL_PRODUCER_MIN, (
        "%s 里「请人工核验」只剩 %d 处＝产出腿被改写或合并：本域判据的根据（五条腿共用同一尾段）已变，"
        "须同步复核 ㉘ 与单源那枚键，不许就地放宽下限" % (TAIL_PRODUCER_FILE, app.count("请人工核验")))
    # 绊线三：引用面按**词边界**钉（批 5-N 实测纯子串会被 `…_typo` 糊过）；`form_submission` 那支是两站点
    for n, floor in TAIL_REF_FLOORS.items():
        text = (SPEC_DIR / n).read_text(encoding="utf-8")
        got = len(re.findall(r"%s\b" % re.escape(TAIL_B2_SITE), text))
        assert got >= floor, (
            "%s 里 `%s` 的引用从 %d 处掉到 %d＝有站点退回手抄件或被改指到别的键" % (n, TAIL_B2_SITE, floor, got))
    # 绊线四：逐支断言数量下限（删断言同样能让字面量离开比较位）
    for n, floor in TAIL_ASSERT_FLOORS.items():
        got = (SPEC_DIR / n).read_text(encoding="utf-8").count("assert.")
        assert got >= floor, (
            "%s 的 assert 出现数从 %d 掉到 %d＝本域的清零是靠**删断言**量出来的，"
            "正解＝判据本体一字未动、只把正则换成单源引用" % (n, floor, got))
    # 反证（词表扩词那一手）：本域迁走的面值必须**仍**落 `label其他`
    assert tri.bucket_of(TAIL_SEGMENT) == "label其他", (
        "兜底桶已认不出本域迁走的尾锚面值 %s＝词表口径变了（扩词代位收口），label其他 的读数不可信" % TAIL_SEGMENT)



# 本域 2 行／2 支的去向全在 B₁＝**只一枚** `COPY_TEXT` 键（同一枚面值被两支各一处 `assert.match` 引用），
# A／B₂／C／D 类各 0 枚；产出方只有**一条腿**＝`server/app/services/ItemService.ts:3186` 的
# 一处口径注释⇒绊线二钉的是 **push 原文逐字**而不是出现次数（注释不参与判定，改注释不该红）。
# ⚠️ 本域残留筛法与 ㉗～㉘ **相反**＝按**文件**钉 0 而不是按面值：两支各只贡献这一枚面值，迁完即**整支离开名册**，
# 按文件比按面值更强（该支将来新增任何中文面值都会先红）。转换条件写在 ⑩ 的档位注里：若日后这两支里落入与本域无关的
# 中文面值，必须改回按面值筛并同步 ⑩ 的支数注，**不许**就地放宽 ≤0。
# code 一侧共 0 处＝批 1 体例第 1 条在本域不触发（体例不适用，不是漏做）＝与文案判据同处的码判据是
# `item_master_tenant_guard` 那支的 `assert.notEqual(j.code, 0)`（`0`＝成功码、`ERROR_CODES` 里根本没有这一档，
# 见 `server/app/services/util.ts:112` 只有六枚），另一支断的是 `code === 0` 的成功出参字段＝同处无失败码可具名化。
BLOCKER_LABEL_MAX = 0
BLOCKER_SEGMENT = "另有团队仍有库存"
BLOCKER_B1_KEY = "item_archive_hidden_team_blocker"
BLOCKER_B1_SITE = "COPY.item_archive_hidden_team_blocker"
BLOCKER_REF_FLOORS = {"item_archive_eligibility.spec.ts": 1, "item_master_tenant_guard.spec.ts": 1}
BLOCKER_ASSERT_FLOORS = {"item_archive_eligibility.spec.ts": 21, "item_master_tenant_guard.spec.ts": 13}
# 本域特有的另一面＝这句措辞存在的**理由**是不泄漏越租户店名。删掉那几枚 `assert.ok(!…includes(店名))` 会让本域的
# 安全判据清空而文案残留照样是 0⇒泄漏防护下限单独钉住（跨行 `assert.ok(` 形态一并计入，实测 2／3 枚）。
BLOCKER_LEAKGUARD_RE = r"assert\.ok\(\s*![^\n]*includes\("
BLOCKER_LEAKGUARD_FLOORS = {"item_archive_eligibility.spec.ts": 2, "item_master_tenant_guard.spec.ts": 3}
BLOCKER_PRODUCER_FILE = "server/app/services/ItemService.ts"
BLOCKER_PRODUCER_PUSH = "parts.push('另有团队仍有库存')"


# ---- B㉚ 微信占位昵称域（批 5-T）迁移方向棘轮 ----

# 本域 2 行／2 支的去向全在 **B₁**（服务端产出串收进单源面值表），两处原判据都是 `assert.equal(…, '微信用户')` 的**逐字相等**形⇒按本件头行体例
# 引 `COPY_TEXT` 本体而不是派生的 `COPY`；A／B₂（`COPY_RE` 形态类）／C／D 类各 0 枚＝本链第一次整域两处都是逐字相等引用形。
# 产出腿**两条**、分处两文件＝`AuthController.ts:136` 的 `nickname: nickname || '微信用户'`（登录落库＋出参，同处
# `:142` 还把同一枚值写进 `display_name`）与 `app/transformers/team-member.ts:70` 的 `row.nickname || (pending ? '待加入' : '微信用户')`
# （成员列表显示兜底，同处 else 分支产 `待加入`）⇒一枚键承接两腿，绊线二按**两句原文逐字**各钉而不是出现次数。
# ⚠️ 本域的残留筛法**与 ㉙ 相反＝按面值钉**（回 ㉗／㉘ 的口径）＝`transformers.spec.ts` 迁完仍留一枚与本域无关的
# `:264` `待加入`，按文件钉会误指它；另把**整支离开**的 `auth.spec.ts` 单独按文件再钉一道 ≤0（此刻两种筛法在该支等值，
# 转换条件与 ㉙ 同条写在 ⑩ 的档位注＝不许就地放宽 ≤0）。
# ⚠️ 这枚面值在 **app 侧本身是多源字面量**（现查 4 个文件 10 处＝`AuthController.ts` 6 处含 `:153`/`:265`/`:430` 三条
# `!== '微信用户'` 的 `profile_complete` 判定腿＋`admin-user-list.ts:43` 一条判定腿＋`team-member.ts:70` 一条赋值腿＋
# `commands/notification_backfill_orig_to.ts` 两处＝`:31` 一枚 `const PLACEHOLDER`＋`:6` 一处说明注释；逐文件 `grep -c` ＝6／1／1／2）＝它不只是文案、还被当**判据**用。
# 收成导出常量（A 类正解）要动 `server/app/**`＋`server/commands/**`＝本批授权面外⇒**只呈报不代位**；
# 那四条判定腿由绊线五（契约联动）在测试侧间接兜住，app 侧提常量时绊线二先红。
# code 一侧共 0 处＝批 1 体例第 1 条在本域不触发（体例不适用，不是漏做）＝`auth.spec.ts:91` 同处断的是 `body.code === 0`
# 的**成功出参字段**、`transformers.spec.ts:283` 那支是**纯 transformer 单测**不经 HTTP 错误契约⇒两处都没有失败码可具名化。
NICK_LABEL_MAX = 0
NICK_SEGMENT = "微信用户"
NICK_SPECS = ("auth.spec.ts", "transformers.spec.ts")
NICK_EXITED_SPEC = "auth.spec.ts"
NICK_B1_KEY = "wechat_placeholder_nickname"
NICK_B1_SITE = "COPY_TEXT.wechat_placeholder_nickname"
NICK_REF_FLOORS = {"auth.spec.ts": 1, "transformers.spec.ts": 1}
NICK_ASSERT_FLOORS = {"auth.spec.ts": 39, "transformers.spec.ts": 43}
NICK_PRODUCERS = (
    ("server/app/controllers/AuthController.ts", "nickname: nickname || '微信用户'"),
    ("server/app/transformers/team-member.ts", "row.nickname || (pending ? '待加入' : '微信用户')"),
)
# 本域特有的另一面＝这枚占位存在的**理由**是资料必填契约（新用户无昵称→落占位→`profile_complete=false`→前端必填引导；
# 见 `AuthController.ts:149` 的口径注释）。删掉那条断言也能让面值离开比较位，但产品契约就没了⇒按原文逐字钉下限。
# 只 `auth.spec.ts` 一支适用＝另一支不经 HTTP 契约、同处根本没有 `profile_complete` 这个字段（实测 0 枚，不该钉）。
NICK_PROFILE_RE = r"assert\.equal\(\s*body\.data\.profile_complete, false"
NICK_PROFILE_FLOORS = {"auth.spec.ts": 1}


def test_wechat_placeholder_nickname_domain_residue_stays_capped():
    """㉚ 批 5-T（微信占位昵称域）残留只许 ≤0，且「降」是真迁进单源、不是判据失效／删档／删断言／放宽成包含。"""
    # 反证（合成样本离真跑）：按面值筛必须挑得出来，且**不认**同支里的别枚面值、**不认**别支里的无关面值。
    # 样本四枚＝本域两支的两处站点＋同支别面值（`待加入`，证明筛的是面值不是「这两支里的任何中文」）
    # ＋别支同桶面值（`店铺`，证明没把全名册都算进来）。若把筛选写成恒不命中，下面的 ≤0 会空集假绿。
    probe = [("server/tests/auth.spec.ts", 91, NICK_SEGMENT),
             ("server/tests/transformers.spec.ts", 283, NICK_SEGMENT),
             ("server/tests/transformers.spec.ts", 264, "待加入"),
             ("server/tests/all_team_default_shopping.spec.ts", 109, "店铺")]
    assert {(_spec_base(f), ln) for f, ln, v in probe
            if _spec_base(f) in NICK_SPECS and v == NICK_SEGMENT} == {
               ("auth.spec.ts", 91), ("transformers.spec.ts", 283)}, (
        "本域筛选失效＝那条 ≤%d 是空集量出来的假绿" % NICK_LABEL_MAX)
    # 文件在位：两支都得还在（删档也能让残留归零）
    for n in NICK_SPECS:
        assert (SPEC_DIR / n).is_file(), "%s 不在＝本域残留是被**删档**量出来的，不是迁移量出来的" % n
    # 主判据（按面值筛，理由见枚注＝两支留守面不等）
    by_value = {(f, ln) for f, buckets in R["per_file"].items()
                for ln, v in buckets.get("label其他", []) if v == NICK_SEGMENT}
    assert len(by_value) <= NICK_LABEL_MAX, (
        "面值 %s 在名册里还剩 %d 处＝有站点把 '微信用户' 抄回了 assert 的比较位：%s"
        % (NICK_SEGMENT, len(by_value), sorted(by_value)))
    # 第二面（整支离开那支按文件钉＝比按面值更强）：auth.spec.ts 不许再落任何 label其他 面值
    by_file = {(f, ln) for f, buckets in R["per_file"].items()
               for ln, _ in buckets.get("label其他", []) if _spec_base(f) == NICK_EXITED_SPEC}
    assert len(by_file) <= NICK_LABEL_MAX, (
        "auth.spec.ts 的 label其他 残留从 0 升到 %d＝该支新增了中文面值（本域面值已由单源承接，"
        "任何残留都说明有站点退回手抄件）：%s" % (len(by_file), sorted(by_file)))
    # 绊线一：单源里本批那枚键的**键名＋面值逐字**在位（撤键＝两支退回手抄；改面值＝静默改判据）
    src = ERR_COPY_SOURCE.read_text(encoding="utf-8")
    assert re.search(r"^  %s: '%s'," % (NICK_B1_KEY, NICK_SEGMENT), src, re.M), (
        "单源里批 5-T 的 %s 不是 `微信用户` 这一枚逐字＝要么被撤（两支退回手抄件）、要么面值被改写（＝静默改判据）"
        % NICK_B1_KEY)
    # 绊线二（本域特有）：app 侧**两条**产出腿各按原文逐字在位＝「一枚键承接两腿」的根据。
    # 服务端哪天把这枚占位提成导出常量（A 类正解）或改措辞，本绊线先红⇒届时同步本枚，不许就地放宽。
    for rel, verbatim in NICK_PRODUCERS:
        app = (ROOT / rel).read_text(encoding="utf-8")
        assert verbatim in app, (
            "%s 里找不到 `%s`＝这枚占位的一条产出腿已被改写或并进别的腿：本域判据的根据已变，"
            "须同步复核 ㉚ 与单源那枚键" % (rel, verbatim))
    # 绊线三：引用面按**词边界**钉（体例同 ㉕），且必须是 `COPY_TEXT.` 本体形
    for n, floor in NICK_REF_FLOORS.items():
        text = (SPEC_DIR / n).read_text(encoding="utf-8")
        got = len(re.findall(r"%s\b" % re.escape(NICK_B1_SITE), text))
        assert got >= floor, (
            "%s 里 `%s` 的引用从 %d 掉到 %d＝该站点退回手抄件或被改指到别的键" % (n, NICK_B1_SITE, floor, got))
        # 本域特有的一面＝逐字相等引用形走样成包含形的那一手：`COPY.key` 是派生 RegExp，
        # `equal` 拿它比较恒为 false⇒只能靠改成 `assert.match` 才写得下去＝逐字相等放宽成包含，本枚先红。
        loose = text.count("COPY.%s" % NICK_B1_KEY)
        assert loose == 0, (
            "%s 出现 `COPY.%s` 共 %d 处＝本域那两处 `assert.equal` 被换成 `assert.match`（逐字相等→包含＝放宽），"
            "正解＝引 `COPY_TEXT.%s` 本体" % (n, NICK_B1_KEY, loose, NICK_B1_KEY))
    # 绊线四：逐支断言数量下限（删断言同样能让字面量离开比较位）
    for n, floor in NICK_ASSERT_FLOORS.items():
        got = (SPEC_DIR / n).read_text(encoding="utf-8").count("assert.")
        assert got >= floor, (
            "%s 的 assert 出现数从 %d 掉到 %d＝本域的清零是靠**删断言**量出来的，"
            "正解＝判据本体一字未动、只把手抄面值换成单源引用" % (n, floor, got))
    # 绊线五（本域特有）：占位↔`profile_complete` 的联动判据仍在位（见枚注＝这枚措辞的存在理由）
    for n, floor in NICK_PROFILE_FLOORS.items():
        got = len(re.findall(NICK_PROFILE_RE, (SPEC_DIR / n).read_text(encoding="utf-8")))
        assert got >= floor, (
            "%s 的「无昵称占位→profile_complete 为 false」判据从 %d 枚掉到 %d 枚＝本域只留了占位文案、"
            "把资料必填契约那条真判据删了" % (n, floor, got))
    # 反证（词表扩词那一手）：本域迁走的面值必须**仍**落 `label其他`
    assert tri.bucket_of(NICK_SEGMENT) == "label其他", (
        "兜底桶已认不出本域迁走的占位面值 %s＝词表口径变了（扩词代位收口），label其他 的读数不可信" % NICK_SEGMENT)


# ---- B㉛ 出库原因解析失败兜底文案域（批 5-U）迁移方向棘轮 ----

# 本域 2 行／2 支的去向**只有 B₁**（服务端产出串收进单源面值表）＝A／B₂（`COPY_RE` 形态类）／C／D 类各 0 枚；
# 两处原判据都是**包含形**（一支 `assert.match`、一支 `!/…/.test()`）⇒按本件头行体例引**派生的 `COPY.<key>`**
# （`reEscape(面值)`＝谓词逐字不变）而不是 `COPY_TEXT` 本体；写成 `COPY_TEXT.<key>` 是把 RegExp 位换成 string 位＝
# node:assert 运行时 `ERR_INVALID_ARG_TYPE`⇒绊线三除词边界引用下限外另钉一道「本域站点不许出现 `COPY_TEXT.key` 形」。
# ⚠️ 本链第一次同一枚串在测试侧**一正一负两用**＝`team_scope_batch2.spec.ts:100` 断「未知 key 须抛这句」／
# 产出腿**唯一一条**＝`ItemService.ts:1266` 的 `if (!rule) throw err.badRequest('未知出库原因')`；该文件现查该串 2 处
# ＝1 条腿＋`:897` 一处口径注释⇒绊线二按**原文逐字**钉、不按出现次数（按次数会让改注释判红）。
# ⚠️ **本域特有的第一面**＝单源里**早已存在**一枚覆盖同一句的交替形负判据 `COPY_RE.unknown_out_reason_rejected`
#⇒本批**不并键**（并＝放宽两条正判据，拆＝加强那条负判据，两向须另裁）⇒绊线二第二枚据此钉那枚交替键**原文逐字**＝撤键／改词先红。
# ⚠️ **本域特有的第二面**＝残留筛法**按面值钉**（同 ㉗／㉘／㉚）＝`team_scope_batch2` 迁完仍留一枚与本域无关的
#（转换条件同 ㉙／㉚ 写在 ⑩ 的档位注＝不许就地放宽 ≤0）。
# ⚠️ 该留守枚已由**批 5-AB**真迁（丙类刀二，见 ㊴）⇒该支现整支离开该桶；本域口径**不改**（提按文件钉＝另裁，不代位）。
# ⚠️ **本域特有的第三面**＝**负判据的「不许」这一面单独钉下限**＝把 `!` 摘掉＝同一处、同一个引用数、同一个 `assert.` 数、
# 文案残留照样是 0＝只有这一枚绊线抓得住「把不许抛改成必须抛」。
# ⚠️ **本域特有的第四面**＝code 一侧**零处裸失败码可具名化**＝正判据支同处是 `assert.notEqual(j.code, 0)`（`0`＝成功码、
# `ERROR_CODES` 里没有这一档＝`server/app/services/util.ts:112` 只六枚）；`team_scope_batch2:120` 那枚 `ERROR_CODES.badRequest`
#⇒批 1 体例第 1 条在本域不触发（体例不适用，不是漏做）；是否把 `:99` 升级成 `equal(…, ERROR_CODES.badRequest)`＝只呈报不代位。
REASON_LABEL_MAX = 0
REASON_SEGMENT = "未知出库原因"
REASON_EXITED_SPEC = "stock_reason_note_required.spec.ts"
REASON_B1_KEY = "out_reason_unresolvable"
REASON_B1_SITE = "COPY.out_reason_unresolvable"
REASON_REF_FLOORS = {"stock_reason_note_required.spec.ts": 1, "team_scope_batch2.spec.ts": 1}
REASON_ASSERT_FLOORS = {"stock_reason_note_required.spec.ts": 12, "team_scope_batch2.spec.ts": 38}
REASON_PRODUCERS = (
    ("server/app/services/ItemService.ts", "if (!rule) throw err.badRequest('未知出库原因')"),
)
# 绊线二第二枚＝既存那枚交替形负判据的**整行原文**（本批刻意不并键，故把它钉成不可悄悄动）
REASON_ALT_KEY_LINE = "  unknown_out_reason_rejected: /未知出库原因|未知原因/, "
# 本域特有的另一面＝负判据的「不许」位（摘掉 `!`＝把「不许抛这句」翻成「必须抛这句」，其余读数全不变）
REASON_NEG_RE = r"assert\.ok\(\s*!%s\.test\(" % re.escape(REASON_B1_SITE)
REASON_NEG_FLOORS = {"stock_reason_note_required.spec.ts": 1}



# 本域 2 行／2 支的去向**只有 B₁**（服务端产出串收进单源面值表）＝A／B₂（`COPY_RE` 形态类）／C／D 类各 0 枚。
# ⚠️ **本域第一面＝两支的引用形不同**（本链第一次一批内两形并存）＝
# `expense_approver_guard.spec.ts:73` 是 RegExp 位（`assert.match(j.msg, /…/)`）⇒引**派生的 `COPY.<key>`**（`reEscape`＝谓词逐字不变）；
# `member_leave.spec.ts:194` 是**字符串位**（`String(e1.message).includes(…)`）⇒引 **`COPY_TEXT.<key>` 本体**
# ⇒绊线三是**一对**方向绊线（㉛ 只有单向那一枚）：正向错引＝`assert.match` 收到 string＝运行时报 `ERR_INVALID_ARG_TYPE`（跑不动＝响着红）；
# **反向**错引＝`.includes(RegExp)`＝JS 把正则 `String()` 化成 `/成员已在职/` 这种带斜杠的串、`includes` **恒假**
# ＝断言照样执行、照样「通过」，只是那枚文案判据从此永不命中＝**静默失效**，本链最坏的那一手，故单独钉。
# 产出腿两条（各一条、分处两文件）＝`ExpenseService.ts:143` 的 U-P0-02 红线（审批人解析失败→`approver_id=null` 的 pending 单→整单回滚）
# 与 `TeamMembersController.ts:475` 的 `team.member.rejoin` 负例腿⇒绊线二按**两句原文逐字**钉、不按出现次数。
# ⚠️ 本域第二面＝**残留只许按面值钉**＝两支都另有与本域无关的留守面值（`expense_approver_guard:131` 的 `老板` 是自 seed 的昵称＝C 类语料、
# `member_leave:135` 的 `离职` 同理，另 `:130` `离职自动作废` 落『状态』桶）⇒按文件钉会把别枚算进本域欠账（体例同 ㉗／㉘／㉚／㉛）。
# ⚠️ 本域第三面＝**同用例那条邻居腿不许被削**＝`member_leave.spec.ts:199` 那处 `assert.ok(e2 && e2.code === ERROR_CODES.badRequest &&
# COPY.member_rejoin_gate.test(…))` 与本域同在一个 test 内＝删掉它，本域残留读数照样是 0、assert 下限也还够，故绊线五把它的引用与 code 面各钉一道。
# ⚠️ 本域第四面＝**两支的 code 判据面不等、本批一字未动**＝`member_leave:194` 那处只断文案没断 `e1.code`（同用例下一处 `:199` 却断了），
# `expense_approver_guard:72` 是 `assert.notEqual(j.code, 0)`（＝只断「非成功」不点 400）＝补齐属**加强判据**⇒与批 5-U 呈报 ② 同形、只呈报不代位。
EXP_LABEL_MAX = 0
MEM_LABEL_MAX = 0
EXP_SEGMENT = "无法解析报销审批人"
MEM_SEGMENT = "成员已在职"
EXP_SPEC = "expense_approver_guard.spec.ts"
MEM_SPEC = "member_leave.spec.ts"
EXP_B1_KEY = "expense_approver_unresolvable"
MEM_B1_KEY = "member_already_active"
EXP_B1_SITE = "COPY.expense_approver_unresolvable"
MEM_B1_SITE = "COPY_TEXT.member_already_active"
EXP_REF_FLOORS = {EXP_SPEC: 1}
MEM_REF_FLOORS = {MEM_SPEC: 1}
EXP_ASSERT_FLOORS = {EXP_SPEC: 12}
MEM_ASSERT_FLOORS = {MEM_SPEC: 32}
EXP_PRODUCERS = (
    ("server/app/services/ExpenseService.ts",
     "throw err.badRequest('无法解析报销审批人（老板未配置），请先完善店铺老板信息')"),
    ("server/app/controllers/TeamMembersController.ts",
     "if (member.status === 'active') throw err.badRequest('成员已在职')"),
)
# 邻居腿＝同用例那条 removed 恢复拒绝判据：单源里 `member_rejoin_gate` 在 **COPY_TEXT**（面值表 `:84`，含动态后缀），站点用派生 `COPY.<key>` 的正则形
MEM_NEIGHBOR_SITE = "COPY.member_rejoin_gate.test("
MEM_NEIGHBOR_CODE = "e2.code === ERROR_CODES.badRequest"


# ---- B㉞ label其他 分账名册（四态分账；现册 12 格＝现查桶 12 行／6 支同源） ----

#   ⚠️ 本名册的格数与 ⑩ 的 `LABEL_BASELINE` **同批同值**（绊线一两处同源）；改判一格须同批改本名册
#   与类别计数，**不许**只删一处。名册逐格对照的是**现查桶**（`tri` 的 `per_file` 读数），
#   不再有文档侧的第三处副本需要同步——分拣表文档出清后，落盘面只剩守卫这一处。
ROSTER_34 = {
    # `W`（乙·待迁）／`M`（丙·待裁）／`P`（丁·待现查）：三档在册格已全部真迁（批 5-X～5-AB、5-AD），
    #   其格随真迁离册＝类别键留空、不删键（删键会让绊线三「凭空多出的类别键」判别失效）。
    "W": [],
    "M": [],
    "P": [],
    "X": [
        ("arch19_bg_action_coverage.spec.ts", 126, "已存在预置模板"),
        ("arch19_bg_action_coverage.spec.ts", 281, "挂载点非法"),
        ("arch19_bg_action_coverage.spec.ts", 445, "发送成功"),
        ("arch19_bg_action_coverage.spec.ts", 449, "飞书通道测试消息"),
    ],
    "O": [],
    "F1": [],
    "F2": [
        # C 类语料（该支自己 seed 进审计 `after` 快照再回读的那个名字）⇒不许接单源。
        ("audit_write_landing.spec.ts", 240, "-表单"),
    ],
    "F3": [],
    "F4": [
        ("audit_write_landing.spec.ts", 253, "form_schema.save 修改 before"),
        ("audit_write_landing.spec.ts", 254, "form_schema.save 修改 after"),
    ],
    "F5": [],
    "F6": [
        ("duplicate_key_audit.spec.ts", 208, "冗余 3 行"),
        ("p2_audit_bypass_guards.spec.ts", 108, "字段Foo|必填"),
        ("entity_progress_notify.spec.ts", 162, "新评论 ·"),
        ("entity_progress_notify.spec.ts", 194, "核验结果："),
    ],
    "F7": [
        ("notification_backfill_orig_to.spec.ts", 206, "占位"),
    ],
    "F8": [],
}
ROSTER_34_COUNTS = {"W": 0, "M": 0, "P": 0, "X": 4, "O": 0, "F1": 0, "F2": 1, "F3": 0, "F4": 2, "F5": 0, "F6": 4, "F7": 1, "F8": 0}
ROSTER_34_DONE_CLASSES = ("F1", "F2", "F3", "F4", "F5", "F6", "F7", "F8")
ROSTER_34_DONE_ROWS = 8  # 〔2026-11-04 平台化删团队组＋排班组〕20→**8**＝甲·判完结现册 8 格（F2 1＋F4 2＋F6 4＋F7 1）


def test_label_other_roster_stays_reconciled():
    """㉞ 四态分账名册（立项 64 格／现册 90 格）与 `label其他` 桶同源：桶里的行不许「没迁却消失」，名册也不许偷偷改判／偷偷做平。"""
    flat = [(k, f, ln, v) for k, rows in ROSTER_34.items() for (f, ln, v) in rows]
    # 绊线〇：名册自身保真（改成空表或把两格并成一格，都能让下面的对照失去对象）
    # ⚠️ 这两处的 83＝批 5-AB 收口册 48（＝立项 64 − 批 5-X 真迁 8 − 批 5-Y 真迁 2 − 批 5-Z 真迁 2 − 批 5-AA 真迁 3 − 批 5-AB 真迁 1）
    # − 同日追平批真出桶的 1 格（`叫老板补货`＝对端头 `832162bff` 把那枚中文全文断言换成 `advice.kind` 枚举断言，
    #   桶里查无该行＝绊线二当场红；本链按名册头部纪律**同批**删格＋下压基线，**没有**改绊线二的口径）
    #   追平 origin/main 后对端与上一批共同落进本桶、此前无人认领的中文面值，**依旧零代码改动＝只分账不动码**，
    #   逐枚产出腿证据＝名册 `F6`／`F7` 那两段注＋§5.30）
    #   ＝`F6` 1＋`F7` 4，**依旧零代码改动＝只分账不动码**，逐枚产出腿证据＝名册 `F6`／`F7` 那两段「批I-3g 追平后代收」注＋§5.30）
    # ＝与 ⑩ 的 `LABEL_BASELINE` 同批动（本文件头注那条「名册与基线同批动」的纪律）；只挪这一处而不动 `LABEL_BASELINE`＝绊线一先红。
    #   `:526`／`:530`／`:534`＝`营业日`／`日历`／`备注`，**全 F7**＝与同支金额腿 `:493`／`:497` 那两格**同形同腿**，
    #   站点断的是 2—3 字宽泛片段而该片段在 app 侧命整句甚至跨域＝做单源键即互相顶包；逐枚产出腿证据见 ㉞ 名册 `F7`
    #   那段「本链自落码代收」注＋§5.30）＝乙／丙**新增 0**⇒真欠账仍那 **1 行**（丙·待裁 `全部店`），本批未新增任何单源键、
    #   判据本体一字未动；⚠️ 同批按现查给该支 5 格**只换行锚**（`F6` 260→**262**、`F7` 247→**249**／251→**253**／
    #   438→**493**／442→**497**）＋两枚服务腿锚（`recon.ts` 145→**152**／430→**456**）＝本链在备注列写的代码把该行上方
    #   的行号整体下移，重锚只为让「逐格现查」名副其实＝绊线二按 `(支, 面值)` 筛、行号不判红，**判据强度与归类一字未动**。
    #   ⑦c 两腿落四处负例站点 `:676`／`:680`／`:704`／`:708`＝`营业日`／`日历`／`月份` 全 F7＋`月份非法` F6，
    #   与同支既存各格**同形同腿**＝宽泛片段做单源键即互相顶包；逐枚产出腿证据见 ㉞ 名册 `F6`／`F7` 那两段
    #   「 本链自落码代收」注＋§5.30）＝乙／丙**新增 0**；⚠️ 同批按现查给该支 8 格**只换行锚**
    #   （`F6` 262→**275**、`F7` 249→**262**／253→**266**／493→**614**／497→**618**／526→**647**／530→**651**／
    #   534→**655**）＋服务腿锚 `recon.ts` 152→**162**／456→**502**＝判据强度与归类一字未动。
    #   旧串在仓内查无＝名册不许留假账）／597→779／619→811、`perf_settlement` 456→459／481→513、
    #   重锚只为让「逐格现查」名副其实＝判据强度一字未动。
    #   380→**388**／399→**407** 且 `本店无货`→**`本店已断货`**＝对端把那四条腿的模板整批搬进 canon 单源槽）＝
    #   同一缺陷两侧各自重锚，按「取已在库且更强那份」的并行合并纪律**落对端那档**，本链那 7 处重锚作废不入册
    #   （`perf_settlement` 两格未被对端动、仍是本链的 459／513）＝行号只作对照锚，**判据强度与归类一字未动**。
    # ⚠️ 上抬与下压在这里**不是**同一回事，别读成「基线可以随便抬」＝下压只许对应**桶里那行真的消失**（真迁进单源／
    #   对端自己把断言改成非中文位），上抬＝桶里凭空多了没人名册认领的行，正解只有「按 §5.30 类别码分账」这一条，
    #   **不许**把绊线一改成 `>=`／**不许**压下不记／**更不许**因为「对端删了断言」就顺手把绊线二放宽。
    # ⚠️ 批 5-AA 另有 **1 格是「改判」不是「真迁」**＝`after_sale:492` 由 `M`→`F8`，格数不因此减少（它仍在桶里被断），
    # 故本处的真迁数只对应「四格真迁」＝批 5-AA 三格＋批 5-AB 刀二那一格（它走的是**真迁**＝进单源，不是改判）；
    # 把改判也算成删格＝桶里那行没动而名册少一格＝绊线一会红（不同源）。
    # ⚠️ ** 平台化删知识库域**：名册与桶同步 −2 格＝`kb-markdown.spec.ts:59 时间` 与
    #   ⚠️ 本批**不重判任何存活格**、绊线一／二／三／四口径一字未动，§5.30 那 28 行同批摘出。
    # ⚠️ ** 平台化删 follow 域（乙案＝删关注产品面、留主题偏好）**：名册与桶同步 −3 格
    #   `follow_transformer.spec.ts:44 用户#99`（产出腿 `app/transformers/follow.ts` 同批删除）；
    #   ＝产出腿（通知标题／正文模板）未随域改、只摘关注人收件腿⇒格数不变、只换站点文件与行号。
    assert len(flat) == 12, (
        "分账名册有 %d 格（应为 12＝〔2026-11-04 平台化删团队组＋排班组〕上一档 27 − 15 格随 88 档专属测试整档退役："
        "12 个域内文件整档消失带走 12 格，`arch19_bg_action_coverage.spec.ts` 三格（区域／团队成员／交接班面值迁进单源后离桶）"
        "＝删格做平账面（⑩ 那一桶就此失去逐格对照物），或凭空加格凑类别计数" % len(flat))
    assert len({(k, f, ln) for k, f, ln, _v in flat}) == 12, (
        "名册里有重格＝同一格被两个类别重复认领，或某格被复制粘贴到别的类来凑类别计数")
    # 绊线一：名册格数＝⑩ 的桶基线（两处同源；桶升而降名册＝不动名册先红，名册动而桶不动＝偷偷改判先红）
    assert len(flat) == LABEL_BASELINE, (
        "名册 %d 格 ≠ `label其他` 基线 %d 行＝两处不同源" % (len(flat), LABEL_BASELINE))
    vals_by_file = collections.defaultdict(set)
    for f, buckets in R["per_file"].items():
        for _ln, v in buckets.get("label其他", []):
            vals_by_file[_spec_base(f)].add(v)
    got_lines = len(_bucket_line_sets().get("label其他", set()))
    assert len(flat) >= got_lines, (
        "现查桶 %d 行 > 名册 %d 格＝spec 里新落入的中文面值无人认领；正解＝先按 §5.30 的类别码分账再动码，"
        "不许并进别的批、也不许就地把它塞进单源" % (got_lines, len(flat)))
    # 绊线二：逐格 `(支, 面值)` 仍在该支的 `label其他` 桶里（按面值筛＝行号漂移不判假红）
    missing = [(k, f, ln, v) for k, f, ln, v in flat if v not in vals_by_file.get(f, set())]
    assert not missing, (
        "名册里这些格既没登记为真迁、桶里又找不到它：%s。能做到这一点的四手＝删档、删断言、"
        "把 C 类语料／D 类正文塞进单源做平读数、把判据翻成正判；真迁的格须同批从本名册与 §5.30 一起删并同步 ⑩ 的基线"
        % (missing,))
    for f in sorted({f for _k, f, _ln, _v in flat}):
        assert (SPEC_DIR / f).is_file(), (
            "%s 不在＝整支删档也能让该支的名册格「看不见」混过绊线二" % f)
    # 绊线三：十二个类别计数一字不许动
    counts = collections.Counter(k for k, _f, _ln, _v in flat)
    # ⚠️ 批 5-Y 起改成**逐类对照**（原本 `dict(counts) == ROSTER_34_COUNTS`）＝乙类做完后那一格的键在 `Counter` 里根本不出现，
    #   等式会把「清零」误报成「改判」。判据强度不降＝两类错都还红：凭空多出的类别键（下面的 `set(counts)` 那道）与任一类别数不符。
    assert set(counts) <= set(ROSTER_34_COUNTS), (
        "名册里冒出分账表没有的类别键 %s＝有人新造类别或把格抄到别的类下" % (set(counts) - set(ROSTER_34_COUNTS),))
    assert {k: counts.get(k, 0) for k in ROSTER_34_COUNTS} == ROSTER_34_COUNTS, (
        "分账类别从 %s 变成 %s＝有人把某格改判到别的类，或把某一类做平／做涨；改判须同时改 §5.30 的类别码图例、本名册与本计数，"
        "并在待办里写明根据" % (ROSTER_34_COUNTS, {k: counts.get(k, 0) for k in ROSTER_34_COUNTS}))
    assert sum(counts[c] for c in ROSTER_34_DONE_CLASSES) == ROSTER_34_DONE_ROWS, (
        "『甲·判完结』那一侧从 %d 行变成 %d 行＝判完结的格被撤回或新增，须重走老板那句裁"
        % (ROSTER_34_DONE_ROWS, sum(counts[c] for c in ROSTER_34_DONE_CLASSES)))
    # 反证（合成样本离真跑）：绊线二若被写成恒不命中，`missing` 会是全集而不是空集；这里反向钉「真在桶里的格必须被认出」
    probe_k, probe_f, _probe_ln, probe_v = flat[0]
    assert probe_v in vals_by_file[probe_f], (
        "反证失效＝现查桶连名册第一格 %s 的 %s 都认不出，绊线二的通过是桶整体为空量出来的假绿" % (probe_f, probe_v))
    assert [x for x in flat if x[3] == "这枚面值不可能在任何桶里㉞"] == [], (
        "反证样本混进了真名册＝名册里出现凭空造的面值")
    # 反证（词表扩词那一手）：抽三格必须**仍**落 `label其他`，被挪去别的桶＝代位收口，分账读数不可信
    # 〔〕名册降到 45 格后 `flat[45]` 越界 ⇒ 抽样改取首／中／尾（仍是三枚不同格）
    # 〔〕名册再降到 12 格 ⇒ 中点按 `len(flat) // 2` 取，固定下标会越界。
    for _k, _f, _ln, v in (flat[0], flat[len(flat) // 2], flat[-1]):
        assert tri.bucket_of(v) == "label其他", (
            "名册那枚 %s 被词表挪到了别的桶（现判 %s）＝扩词代位收口，§5.30 的逐格分账与 ⑩ 的读数一并不可信"
            % (v, tri.bucket_of(v)))


# ---- B㉟ label其他 跨支拼域首批（批 5-X）迁移方向棘轮 ----

# 本域 8 行／8 支＝§5.30 名册「乙·待迁」的**前 8 格**＝裁「按你说的办」第二刀（**允许跨支拼域、每批 5—8 枚**）落地的首批
# （按旧口径「一域一支」得起 8 批⇒压成 2 批）。⚠️ 本批取 8＝**上限档**，乙类余 2 行**留批 5-Y**（`schedule_flow:453` 的
# ⚠️ **批 5-Y 已把那两格真收**（见 ㊱）⇒本枚的「机制非空」反证目标先改指一支**本批没动**的丙·待裁格（`team_scope_batch2:71` 的 `已使用`），
#   **批 5-AB 又把它真迁**（丙类收官，见 ㊴）⇒对照格二次改指 `activity_feed.spec.ts` 的 `已撤回`（名册 `F5`·甲类、本链零改动）；
#   八个 ≤0 与那句「未迁那格必须仍在桶里」的口径不变＝只是换了对照格。
# ⚠️ 号位：本链 OD-12-C 的 ㉞ 已被「分账名册」那条占（无批次号）⇒本枚取 ㉟。`㉟` 在 `tests/test_guards_ratchet.py` 里是
#   **另一族**（治理棘轮）的旧编号，与本链判据号各自成序、不冲突＝别按号位跨文件找对应。
# 本域五面：
#   第一面＝**引用形三面并存、本链首批一次收齐**：RegExp 位 3 处引派生 `COPY.<key>`（`reEscape(面值)`＝谓词逐字不变）、
#     字符串位 3 处引 `COPY_TEXT.<key>` 本体（`.includes`／`===`／`assert.equal`）、`COPY_RE` 位 2 处（正则原文逐字搬）
#     ⇒绊线三是**一对方向绊线 ×8**：正向错引＝`assert.match` 收 string＝运行时 `ERR_INVALID_ARG_TYPE`（响着红）；
#     反向错引＝`.includes(RegExp)`＝JS 把正则 `String()` 成带斜杠串、`includes` **恒假**（静默失效）；
#     第三向＝把 `COPY_RE` 那两枚换成 `COPY.<同名键>`＝把交替／宽泛前缀降级成整串转义＝**改判据强度**（单源那两枚的注给了理由）。
#   第二面＝残留**按文件钉 ≤0**＝八支在 `label其他` 各自只剩这一枚⇒整支离开该桶（体例同 ⑩ 档位注里的 ㉙／㉝；
#     转换条件同＝若这八支日后落入与本域无关的中文面值，须改回按面值筛并同步 ⑩ 的档位注，**不许**就地放宽）。
#   第三面＝**一枚产出腿被两站点共用**＝`FormSubmissionService.ts:143` 的 ``slot=${slot} 未挂载任何表单`` 同时喂
#     `:147` 的交替形与 `:211` 的宽泛前缀⇒绊线二只钉那**一条**腿的原文，另钉两枚键**都在位**（并成一枚＝一处判据强度被改，先红）。
#   第四面＝同处 code 判据有**三处**本批具名化（裸 `400`→`ERROR_CODES.badRequest`＝零语义，体例同 ⑬／⑮／⑯／㉝）⇒绊线五钉具名形在位；
#     另**四处同处根本没断 code**（`item_batch_merge:130`／`item_unit_single_source:270` 的 `assert.rejects` 只给正则、
#     `form_submission:147` 只断 `threw`、`wechat_auth_degrade:163` 的谓词只比 `message`）＝补齐属**加强判据**
#     ⇒与批 5-U 呈报 ②／批 5-V 呈报同形⇒**只呈报不代位**（本枚不钉）；第五处是成功出参（`inspect_image_url:233`
#     的 `summary` 兜底值）＝不经 HTTP 错误契约⇒本件头行体例不触发。
#     服务端默认值腿在 `PunchListener.ts:378` 且同处配 `source: 'task_completed'`＝**两条不同的腿**、本支根本没经过它⇒属 C 类语料。
#     桶里那个降是**假降**（把测试语料冒充产品契约），本绊线先红；正解＝批 5-Y 在本文件提具名常量。
X5_SITES = (
    # (支, 单源键, 本批站点引用形（逐字，出现数 ≥1）, 反向／降级错引形（必须 0）, 迁移前手抄原文（必须 0）, 该支 assert 出现数地板)
    ("form_mount.spec.ts", "mount_slot_immutable", "COPY.mount_slot_immutable",
     "COPY_TEXT.mount_slot_immutable", "/挂载点不可变更/", 35),
    ("item_unit_single_source.spec.ts", "item_unit_required", "COPY.item_unit_required",
     "COPY_TEXT.item_unit_required", "/单位必填/", 39),
    ("item_batch_merge.spec.ts", "batch_split_undo_gate", "COPY.batch_split_undo_gate",
     "COPY_TEXT.batch_split_undo_gate", "/拆批不可撤销/", 13),
    ("form_submission_inspect_image_url.spec.ts", "inspect_no_image_summary", "COPY_TEXT.inspect_no_image_summary",
     "COPY.inspect_no_image_summary", "assert.equal(byField.scene.summary, '无图片')", 41),
    ("location_display_scope.spec.ts", "location_delete_ref_gate", "COPY_TEXT.location_delete_ref_gate",
     "COPY.location_delete_ref_gate", "String(jDel.msg).includes('登记为所在位置')", 43),
    ("wechat_auth_degrade.spec.ts", "wechat_auth_unavailable", "COPY_TEXT.wechat_auth_unavailable",
     "COPY.wechat_auth_unavailable", "=== '微信登录服务不可用'", 17),
    ("form_submission.spec.ts", "mount_slot_unmounted_rejected", "COPY_RE.mount_slot_unmounted_rejected",
     "COPY.mount_slot_unmounted_rejected", "/未挂载|未挂载任何表单|slot=.*未挂载/", 27),
    ("form_submission_400_trace.spec.ts", "loose_mount_unmounted", "COPY_RE.loose_mount_unmounted",
     "COPY.loose_mount_unmounted", "/未挂载/", 18),
)
# 本域 8 枚面值（词表扩词反证用；`未挂载` 两枚取自迁移前判据认的那段措辞）
X5_FACE_VALUES = ("挂载点不可变更", "无图片", "单位必填", "登记为所在位置", "微信登录服务不可用",
                  "未挂载|未挂载任何表单|slot=.*未挂载", "未挂载", "拆批不可撤销")
# 绊线一的逐字形状＝5 枚进 `COPY_TEXT`（`: '面值',`）＋2 枚进 `COPY_RE`（`: /正则/,`）＋1 枚复用既存键
X5_TEXT_KEYS = (
    ("mount_slot_immutable", "挂载点不可变更"),
    ("inspect_no_image_summary", "无图片"),
    ("item_unit_required", "单位必填"),
    ("location_delete_ref_gate", "登记为所在位置"),
    ("wechat_auth_unavailable", "微信登录服务不可用"),
)
X5_RE_KEYS = (
    ("mount_slot_unmounted_rejected", "/未挂载|未挂载任何表单|slot=.*未挂载/"),
    ("loose_mount_unmounted", "/未挂载/"),
)
X5_REUSED_KEY = ("batch_split_undo_gate", "拆批不可撤销")  # 该站点的手抄面值早被批 5-C 覆盖⇒本批只接判据、零新键
X5_PRODUCERS = (
    ("server/app/services/FormMountService.ts",
     "if (row.slot !== slot) throw err.badRequest('挂载点不可变更，请删除后新建')"),
    ("server/app/services/FormSubmissionService.ts",
     "throw err.badRequest(`slot=${slot} 未挂载任何表单`)"),
    ("server/app/services/FormSubmissionService.ts",
     "entry: { score: 0, passed: true, issues: [], summary: '无图片', fallback: false }"),
    ("server/app/services/ItemService.ts",
     "throw err.badRequest('拆批不可撤销，请在物品详情反向再拆一次')"),
    ("server/app/services/ItemService.ts",
     "if (!u) throw err.badRequest('单位必填')"),
    ("server/app/controllers/LocationsController.ts",
     "throw err.badRequest(`该货位仍有 ${parts} 登记为所在位置（箱内物品在页面显示于箱子所在位置，页面看着为空不代表引用已清）"),
    ("server/app/services/wechat-auth.ts",
     "throw err.server('微信登录服务不可用')"),
)
# 本批顺手具名化的三处 code 判据（逐字；第四面的「三处／四处／一处」里被钉的只有这三处）
X5_CODE_SITES = (
    ("form_mount.spec.ts", "assert.strictEqual(changeSlot.code, ERROR_CODES.badRequest)"),
    ("form_submission_400_trace.spec.ts", "(thrown as ApiError).code === ERROR_CODES.badRequest"),
    ("location_display_scope.spec.ts", "assert.equal(jDel.code, ERROR_CODES.badRequest"),
)
# 第五面：本批**未迁**的那支＋它不许引的那枚同面值键
X5_PUNCH_SPEC = "punch_transformer.spec.ts"
X5_PUNCH_ALIAS_KEY = "punch_location_team_default"
# 机制非空反证那一格（批 5-AB 换过来的第二支，理由与三枚分挂见 ㊴ 的锚点面）
X5_UNTOUCHED_PROBE = ("p2_audit_bypass_guards.spec.ts", "字段Foo|必填")  # 〔2026-11-04 平台化删团队组＋排班组〕原锚 `leave_notify.spec.ts` 的 `连续` 随请假域整档退役 ⇒ 换到仍在桶里的 F6 格，判定逻辑一字未动。



#   五道绊线（键逐字在位／产出腿原文／两种引用形／具名常量用满三处／逐支 assert 下限）逐条以这两支为判据对象
#   ⇒ 判据对象整体消失，留着只会扫 0 支恒真通过（比没有更坏），故整段注销并留此沿革注，不留死项。
#   「机制非空」对照格按体例**不删**（反证是闸门非空壳的根据）：改锚到仍在 `label其他` 的甲类格，
#   判定逻辑一字未动（体例同 ㉟／㊲ 的换锚）。
Y5_UNTOUCHED_PROBE = ("arch19_bg_action_coverage.spec.ts", "已存在预置模板")


# ---- ㊲ 批 5-Z（`label其他` 丁类现查后落地 2 行／2 支）----
# 逐字「本链现查后定并直接迁」＝**先只读现查归类、再同批真迁**（不预先猜类）。两枚**正解不同形**（体例同 ㊱，不许互相代位）：
#   `transformers.spec.ts` 的 `待加入`＝**B₁ 真契约**＝产出腿 `server/app/transformers/team-member.ts:70`
#     的 `row.nickname_hint || '待加入'`⇒进单源键 `member_pending_nickname`；
#     ⚠️ 与既存键 `wechat_placeholder_nickname`（`'微信用户'`，批 5-T）是**同一行的两条兜底腿**⇒各一枚、不并键（并了＝两个语义共一个键名，
#     日后改名分辨不出动的是哪条腿）。
#   `notification_point_config.spec.ts` 的 `换班结果`＝**C 类语料**＝现查 `server/app/**` 该串**零命中**，
#     那个 title 从来不由服务端产出＝是该支自己 `createNotification({ title })` 塞进去、再断它原样落库回读
#     ⇒本文件具名常量 `MOCK_NOTIFY_TITLE`、**两处用满**（入参位＋断言位）；**不许**接单源（＝把测试语料冒充产品契约＝假降）。
# ⚠️ 同批另一面＝**⑥ 比值闸下界 0.025→0.02**（逐字「下移闸值到 0.02＋重钉反证」）＝**数值放宽**：
#   本枚的最后一道绳钉的是「放宽只发生在 `test_legacy_overcount_is_proved_not_asserted` 那一处、且反证按新档重钉」＝
#   源码里那一条闸的形状逐字在位、两档并存不许、且**两次**裁原文（批 5-Z 的「下移闸值到 0.02＋重钉反证」＋批 5-AB 的
#   「甲·改绝对下限 C1 ≥ 56」）逐字在**被放宽的那枚函数**（`test_legacy_overcount_is_proved_not_asserted`）的注释里；
#   ⚠️ 批 5-AB 那次改的是**形状**（比值带→绝对行数），带形的上界 0.6 随之撤销＝撤它的根据与「不失去承接」的说明写在
#   那枚函数体自己的注释里（本枚只钉形状与留痕，不复述判据强弱）；同函数另两条（`total_hits > 1000`／`prose_only >= 20`）
#   都归 ⑥ 自己那三枚绳，本枚不代位复述。
# ⚠️ 号位：本链 OD-12-C 取 ㊲；`tests/test_guards_ratchet.py` 那族治理棘轮另有自己的号位＝跨文件不对应（体例同 ㉟／㊱ 那条注）。
Z5_SPECS = ("transformers.spec.ts", "notification_point_config.spec.ts")
Z5_SINGLE_SOURCE_SITE = ("transformers.spec.ts",
                         "assert.equal(dto.nickname, COPY_TEXT.member_pending_nickname)",
                         "assert.equal(dto.nickname, '待加入')",
                         "COPY.member_pending_nickname", 40)
Z5_LOCAL_CONST_SITE = ("notification_point_config.spec.ts",
                       "assert.equal(x.title, MOCK_NOTIFY_TITLE)",
                       "assert.equal(x.title, '换班结果')",
                       "const MOCK_NOTIFY_TITLE = '换班结果'", 45)
Z5_PRODUCER = ("server/app/transformers/team-member.ts",
               "nickname: row.nickname || (pending ? '待加入' : '微信用户'),")
# 机制非空反证那一格＝本批**没动**的那格（`label其他` 里仍在＝下面那两个 ≤0 不是空集假绿；体例同 ㊱）
# ⚠️ 原锚点同 ㊱＝丙·待裁的 `team_scope_batch2:71` `已使用`，批 5-AB 真迁后本枚改指名册 `F2` 的 `叶子烟`
#   （`schedule_swap_transformer.spec.ts`＝甲·判完结｜C 类语料、本链零改动）；与 ㊱／㉟ 分挂三支不同文件，理由见 ㉟ 枚注。
#   ⇒ 对照格改指仍在桶里的甲类格 `duplicate_key_audit.spec.ts` 的 `冗余 3 行`（F6｜宽泛片段类、本链零改动），
#   判定逻辑（「未迁那格必须仍在桶里」）一字未动。
Z5_UNTOUCHED_PROBE = ("duplicate_key_audit.spec.ts", "冗余 3 行")


def test_batch_5z_class_d_resolved_and_ratio_repin():
    """㊲ 批 5-Z 两支在 `label其他` 的残留只许 ≤0，且「降」＝一枚真进单源＋一枚真成本文件具名常量；同批 ⑥ 下界的放宽只许发生在钉定的那一处。"""
    by_file = {}
    for f, buckets in R["per_file"].items():
        for ln, v in buckets.get("label其他", []):
            by_file.setdefault(_spec_base(f), []).append((ln, v))
    # 反证（机制非空）：本批**未迁**的丙·待裁那格必须仍筛得出来，否则下面两个 ≤0 是空集假绿
    pf, pv = Z5_UNTOUCHED_PROBE
    assert any(v == pv for _ln, v in by_file.get(pf, [])), (
        "对照格 `%s` 的 `%s` 已不在 `label其他`＝按文件筛的机制整根失效（要么桶被清空、要么词表被扩）⇒本枚那两个 ≤0 不可信" % (pf, pv))
    # 文件在位（删档同样能让残留归零）
    for n in Z5_SPECS:
        assert (SPEC_DIR / n).is_file(), "%s 不在＝本域残留是被**删档**量出来的，不是迁移量出来的" % n
    # 主判据（按文件钉 ≤0；转换条件体例同 ㉙／㉝／㉟／㊱）
    for n in Z5_SPECS:
        got = len(by_file.get(n, []))
        assert got <= 0, (
            "%s 在 `label其他` 还剩 %d 行＝本批那枚文案被抄回了比较位（或该支新落入与本域无关的中文面值而未同步 ⑩ 的档位注）：%s"
            % (n, got, sorted(by_file.get(n, []))))
    # 绊线一：单源那一枚的**键名＋面值**逐字在位＝撤键（退回手抄）或改面值（静默改判据）先红
    src = ERR_COPY_SOURCE.read_text(encoding="utf-8")
    assert re.search(r"^  member_pending_nickname: '待加入',(?= //|$)", src, re.M), (
        "单源里批 5-Z 的 `member_pending_nickname: '待加入',` 不是这一枚逐字＝要么被撤（站点退回手抄件），要么面值被改写＝静默改判据")
    # 绊线二：服务端产出腿原文逐字在位＝「这枚确实属 B₁」的根据；同时钉它**没被**折进单源（app 面在授权外）
    rel, verbatim = Z5_PRODUCER
    app = (ROOT / rel).read_text(encoding="utf-8")
    assert verbatim in app, (
        "%s 里找不到 `%s`＝`待加入` 的服务端产出腿已被改写或挪走⇒B₁ 判类的根据变了，须同步复核 ㊲ 与单源那枚键" % (rel, verbatim))
    # 绊线三（B₁ 站点）：正确引用形在位＋派生形错引为 0＋迁移前手抄原文为 0
    n, cite, hand, bad_cite, _floor = Z5_SINGLE_SOURCE_SITE
    text = (SPEC_DIR / n).read_text(encoding="utf-8")
    assert cite in text, "%s 里 `%s` 不在位＝该站点退回手抄件或被改指到别的键" % (n, cite)
    assert len(re.findall(r"\b%s\b" % re.escape(bad_cite), text)) == 0, (
        "%s 出现派生形 `%s`＝`assert.equal` 的**字符串位**被换成 RegExp＝比较对象成了正则＝恒不等＝响着红；"
        "本链体例＝`assert.equal`／`===`／`.includes` 三处字符串位一律引 `COPY_TEXT.<key>` 本体" % (n, bad_cite))
    assert text.count(hand) == 0, (
        "%s 里迁移前的手抄原文 `%s` 又出现＝判据被抄回本地字面量（桶里那一降就此是假降）" % (n, hand))
    # 绊线四（C 类站点）：具名常量定义在位＋断言位用它＋手抄断言为 0＋**整支不许 import 单源**（假降那一手）
    n, cite, hand, decl, _floor = Z5_LOCAL_CONST_SITE
    text = (SPEC_DIR / n).read_text(encoding="utf-8")
    assert decl in text, (
        "%s 里找不到 `%s`＝C 类语料的正解（本文件具名常量）被撤＝要么退回两处手抄，要么改指单源；"
        "后者是假降（该串在 `server/app/**` 零命中＝从来不是产品契约）" % (n, decl))
    assert cite in text, "%s 里 `%s` 不在位＝断言位又把手抄值写了回去" % (n, cite)
    assert hand not in text, (
        "%s 里迁移前的手抄断言 `%s` 又出现＝同一个 mock 值重新分成两处写（语料单源就此失效）" % (n, hand))
    assert "fixtures/error-copy" not in text, (
        "%s 开始 import 单源＝把测试自喂的 mock 标题冒充产品契约（假降）；正解只有本文件具名常量那一形" % n)
    # 绊线五：具名常量必须**两处用满**（入参位＋断言位）＝只定义不用＝下一眼看不出这两处同源
    n = Z5_LOCAL_CONST_SITE[0]
    got = (SPEC_DIR / n).read_text(encoding="utf-8").count("MOCK_NOTIFY_TITLE")
    assert got >= 3, (
        "%s 里 `MOCK_NOTIFY_TITLE` 只出现 %d 次（＝定义＋使用不满两处）＝本批那一枚 mock 值重新散回多处" % (n, got))
    assert (SPEC_DIR / n).read_text(encoding="utf-8").count("'换班结果'") <= 1, (
        "%s 里 `'换班结果'` 字面量多于 1 处＝语料在具名常量之外还留着副本（绊线五的另一面）" % n)
    # 绊线六：逐支 assert 数量下限（删断言同样能让字面量离开比较位）
    for spec_name, _cite, _hand, _bad, floor in (Z5_SINGLE_SOURCE_SITE, Z5_LOCAL_CONST_SITE):
        got = (SPEC_DIR / spec_name).read_text(encoding="utf-8").count("assert.")
        assert got >= floor, (
            "%s 的 assert 出现数从 %d 掉到 %d＝本域的清零是靠**删断言**量出来的，"
            "正解＝判据本体一字未动、只把手抄面值换成单源引用／本文件具名常量" % (spec_name, floor, got))
    # 反证（词表扩词那一手）：本批迁走的两枚面值必须**仍**落 `label其他`
    for seg in ("待加入", "换班结果"):
        assert tri.bucket_of(seg) == "label其他", (
            "兜底桶已认不出本批迁走的文案 %s＝词表口径变了（扩词代位收口），`label其他` 的读数与 ⑩ 的档位不可信" % seg)
    # ⑥ 放宽留痕钉＝那道数值闸只许在**这一处**、以**钉死的那一档形状**放宽，且两次裁原文逐字在注释里（别处偷动先红）
    own = (ROOT / "tests" / "test_assert_copy_triage.py").read_text(encoding="utf-8")
    # 只认**行首形如一条闸**的那些行＝本枚自己的注释与报错文案里出现的档位字样不参与判定（自指会假红，体例同 ⑩ 那条按行筛的口径）
    # ⚠️ 扫描式自批 5-AB 起**同时认两种形状**＝旧的比值带形与新的绝对下限形。这不是放宽＝是为了让「有人把带形偷偷加回来
    #   和绝对下限并存（读不出执法的是哪一条）」这一手照样落进 `len(bands) == 1` 的判定里；只认新形就看不见它。
    bands = [ln.strip() for ln in own.split("\n")
             if re.match(r"^\s*(assert 0\.0\d+ < ratio < 0\.6|assert len\(C1_LINES\) >= \d+)", ln)]
    assert bands == ["assert len(C1_LINES) >= 21, ("], (
        "⑥ 那道闸上现查钉着 %s＝要么闸被整根删了（读不到放宽后的档位），要么两档并存／带形被加回（读不出执法的是哪一条），"
        "要么绝对下限被偷改成别的数值" % (bands,))
    # 留痕判据必须**scoped 到被放宽的那枚函数体内**：整档 `in own` 会被本枚自己的断言字面量自指导绿
    # （把注释与这条断言里的引文一起换掉就照样绿＝探针 Q10 实测出的假绿）。
    g0 = own.index("def test_legacy_overcount_is_proved_not_asserted(")
    gate_src = own[g0:own.index("\ndef ", g0 + 1)]
    for ruling in ("下移闸值到 0.02＋重钉反证", "甲·改绝对下限 C1 ≥ 56"):
        assert ruling in gate_src, (
            "⑥ 那枚闸（`test_legacy_overcount_is_proved_not_asserted` 函数体）里没留下老板裁的逐字原文「%s」＝"
            "数值／形状放宽缺授权留痕；体例＝放宽必须同批把授权原文写进**被放宽的那枚函数里**，写在本枚的注释或报告里不算"
            % ruling)

# ---- ㊳ 批 5-AA（`label其他` 桶·丙类刀一 3 行／3 支）----
# 逐字「按理推荐的做 尽量并行推进」＝照本链 §5.33 之后给出的**推荐档三刀拆法**施工：
#   刀一＝迁三枚**服务端产出腿本来就存在**的整句（`缺少用途排序列表`／`用途为单层，不能设置上级用途`／`成员资格已失效，无权访问该店铺`）；
#   刀二＝`team_scope_batch2.spec.ts` 的 `已使用`**本批不动**（它同时是 ㉟／㊱／㊲ 三枚「机制非空」反证的锚点＝迁它须先换锚，本链不自行换、等口令）
#     ⇒**该格已由批 5-AB 按裁真迁**（先换锚、再迁＝见 ㊴），本枚名册一致性那条 accordingly 改钉 `M` 为空；
#   刀三＝`after_sale.spec.ts` 的 `未填写`**不迁码**＝批 5-G 已判它是 D 类负判据（那行断的是「派生值不许等于兜底串」，
#     守卫 ⑯ 另钉着「单源不许出现该面值」＝接单源会当场撞红），本批只把名册类别从 `M`（丙·待裁）改判为 `F8`（甲·判完结｜负判据留字面量）。
# ⚠️ 本枚与历批最大的差别＝这是本链**第一批把判据改严**的迁移：三处原判据各只认 3—7 字片段（`/排序列表/`／`'单层'`／`/成员资格已失效/`），
#   并进单源后站点一律钉**全句**＝服务端改这一句话，测试当场红。另一档「键存全句、站点仍引片段」＝单源与判据强度脱节，本批不取（段注逐字记此选择）。
#   所以本枚的绳不只钉「面值离了比较位」（那一条退回片段照样 0＝看不出来），还钉**引用形与判据强度两者**：
#   错引派生形／错引本体形、片段判据复现、裸码复现，四种都判红。
# ⚠️ 号位：本链 OD-12-C 取 ㊳；`tests/test_guards_ratchet.py` 那族治理棘轮另有自己的号位＝跨文件不对应（体例同 ㉟／㊱／㊲ 那条注）。
# (支名, 单源键名, 面值, 正确引用形, 迁移前片段判据, 不许出现的错引形, assert 数量下限)
AA_SITES = (
    # `assert.match`＝**RegExp 位**⇒引派生 `COPY.<key>`（`COPY_TEXT.<key>` 是字符串，传进 match 会当场抛）
    ("purpose_reorder.spec.ts",
     "purpose_reorder_list_missing", "缺少用途排序列表",
     "assert.match(empty.msg, COPY.purpose_reorder_list_missing)",
     "assert.match(empty.msg, /排序列表/)",
     "COPY_TEXT.purpose_reorder_list_missing", 23),
    # `.includes`＝**字符串位**⇒引本体；与上面那枚互不代位
    ("purpose_single_layer.spec.ts",
     "purpose_single_layer_parent_rejected", "用途为单层，不能设置上级用途",
     "String(bad.msg).includes(COPY_TEXT.purpose_single_layer_parent_rejected)",
     "String(bad.msg).includes('单层')",
     "COPY.purpose_single_layer_parent_rejected", 18),
    ("revoked-membership-visibility.spec.ts",
     "membership_revoked_team_forbidden", "成员资格已失效，无权访问该店铺",
     "assert.match(String(e.message), COPY.membership_revoked_team_forbidden)",
     "assert.match(String(e.message), /成员资格已失效/)",
     "COPY_TEXT.membership_revoked_team_forbidden", 23),
)
# 同处裸码具名化（零语义改动，体例同批 5-N 起：动到某处断言就把同处的码一并具名化）：(支名, 具名形须真在位, 裸值形不许复现)
AA_CODE_SITES = (
    ("purpose_reorder.spec.ts",
     "assert.equal(empty.code, ERROR_CODES.badRequest", "assert.equal(empty.code, 400"),
    ("purpose_single_layer.spec.ts",
     "assert.equal(bad.code, ERROR_CODES.badRequest", "assert.equal(bad.code, 400"),
    ("revoked-membership-visibility.spec.ts",
     "assert.equal(e.code, ERROR_CODES.forbidden)", "assert.equal(e.code, 403)"),
)
# 产出腿逐字＋出现次数＝「这枚确实属 B₁、且整句只此一处／两处」的根据（三条迁走的文案各自的腿数各钉死）
AA_PRODUCERS = (
    # 三条拒绝腿（required／类型／minLength）共用同一句 msg⇒一枚键承三腿
    ("server/app/validators/purposes.ts", "'purpose_ids.required': '缺少用途排序列表',", 1),
    ("server/app/validators/purposes.ts", "'purpose_ids.array': '缺少用途排序列表',", 1),
    ("server/app/validators/purposes.ts", "'purpose_ids.array.minLength': '缺少用途排序列表',", 1),
    ("server/app/controllers/PurposesController.ts",
     "if (Number.isInteger(n) && n > 0) throw err.badRequest('用途为单层，不能设置上级用途')", 2),
    # 唯一产出腿（`rbac.ts` 里那处命中只是注释，不构成第二腿）
    ("server/app/auth/team-access.ts", "throw err.forbidden('成员资格已失效，无权访问该店铺')", 1),
)
# 反向锚＝同表／同文件里那句**不同的**话仍在原位、且**没有**被并进本批任何一枚键＝「不同语义不同键」的根据。
# 只钉在位不钉次数（`无权访问该店铺` 在 :98 与 :153 各一处，日后增腿与本枚无关，不该把 ㊳ 判红）。
AA_UNMERGED_ANCHORS = (
    ("server/app/validators/purposes.ts", "'purpose_ids.array.maxLength': '用途数量过多',"),
    ("server/app/auth/team-access.ts", "throw err.forbidden('无权访问该店铺')"),
)
# 机制非空反证那一格＝**刀三没动码**的那枚负判据（它仍在 `label其他`＝下面三个 ≤0 不是空集假绿）；
# ⚠️ 立批时**刻意不**复用 ㉟／㊱／㊲ 当时共用的 `已使用` 锚点＝四枚吊在同一格上，刀二一旦真迁会四枚同红、读不出是谁的锅
#   （批 5-AB 真的按这一条走了＝先给那三枚换锚到另外三支、再迁刀二，本枚锚点一字未动）。
AA_UNTOUCHED_PROBE = ("notification_backfill_orig_to.spec.ts", "占位")  # 〔2026-11-04 平台化删团队组＋排班组〕原锚 `schedule_cross_team.spec.ts` 的 `排班` 随排班域整档退役 ⇒ 换到仍在桶里的 F7 格，判定逻辑一字未动。


# ---- ㊴ 批 5-AB（`label其他` 桶·丙类**刀二真迁** 1 行／1 支＝丙类收官）----
# 逐字「甲·本链先现查归类，按结果直接办」＝**先现查再办、不预先猜类**（口径体例同批 5-Z 的「本链现查后定并直接迁」）。
#   现查结论＝`team_scope_batch2.spec.ts:71` 的 `已使用` 是 **B₁ 真契约**，既不是 C 类 mock 语料、也不是 D 类 prose＝
#   产出腿＝`server/app/controllers/StockReasonRulesController.ts:29` 的表值 `{ direction: 'out', key: 'useup', name: '已使用', … builtin: true }`，
#   站点断的正是回读到的那一行 `name`⇒这句确实由服务端产出，正解只有「进单源」一种（本文件具名常量＝把产品契约降级成测试语料）。
# ⚠️ 本枚独有的那一面＝**施工顺序**：这一格同时是 ㉟／㊱／㊲ 三枚「机制非空」反证当时的对照格⇒必须**先换锚、后迁码**。
#   顺序写反的两种后果都记在这里：① 迁完才换锚＝那一轮三枚同红（红是真红，但会误判成回归）；
#   ② 不换锚直接迁＝那三枚的「未迁那格必须仍在桶里」反证静默失效，它们各自那两个／八个 ≤0 全成空集假绿（＝最坏的一种绿）。
#   ⇒所以本枚把「四枚对照格分挂四支不同 spec、且逐枚仍在桶里」升格成一条**独立锚点面判据**，不只靠枚注约束。
# (支名, 单源键名, 面值, 正确引用形, 迁移前手抄原文, 不许出现的错引形, assert 数量下限)
AB_SITE = ("team_scope_batch2.spec.ts",
           "stock_reason_builtin_useup_name", "已使用",
           "r.name === COPY_TEXT.stock_reason_builtin_useup_name",
           "r.name === '已使用'",
           "COPY.stock_reason_builtin_useup_name", 38)
# 产出腿逐字＋出现次数＝「这枚确实属 B₁、且整句只此一处」的根据
AB_PRODUCER = ("server/app/controllers/StockReasonRulesController.ts",
               "{ direction: 'out', key: 'useup', name: '已使用', note_required: false, enabled: true, "
               "sort_order: 1, builtin: true },", 1)
AB_NOT_MERGED = ("server/app/services/PunchService.ts", "该打卡凭据已使用，请勿重复提交")
# 换锚后的四枚「机制非空」对照格（㉟／㊱／㊲ 本批改指＋㊳ 原本就独立的那枚）＝四支必须互不相同
AB_ANCHORS = (X5_UNTOUCHED_PROBE, Y5_UNTOUCHED_PROBE, Z5_UNTOUCHED_PROBE, AA_UNTOUCHED_PROBE)



#     · 对照格所在 spec 整档删除。

# ---- ㊷ 批 5-AD 第二枚（第 1 条裁）＝`日期` 桶**逐格名册**＋「桶里有行、名册无格」绊线----
# 逐字「**甲·建逐格名册＋绊线，不钉数字地板**」＝**刻意不设 `DATE_BASELINE`**。
# §5.36 呈报的那一手（给日期桶补一枚「只降不升」的地板）被否，理由＝地板会把**词表误逮面**一起钉成不许降：
#   本桶 14 行**全部**是误逮（`DATE_RE` 的 `超时` 交替逮住 5 行、末位那个裸 `号` 逮住 4 行、`今[日天]` 逮住 1 行、
#   余 4 行是 `单号 ${}`／`编号 ${}` 模板的静态段），真与「日期取值」相关的 **0 行**（§4② 在册那两枚 `今天及之前` 已离桶）
#   ⇒钉 14＝钉住一个本该消失的读数；钉 4＝须先改 `DATE_RE` 把误逮行剔出去，而改词表会让行在六桶之间搬家、
#   连带 `LABEL_BASELINE` 与 ㉞ 绊线一／四一起动＝另一枚独立批。两条路都不是本裁要的。
# 换成的形状＝**逐格多重集相等**：桶里每一行都要在名册里有格，名册每一格都要在桶里有行。
#   它照样拦得住「静默涨行」（新行无格即红＝§5.36 呈报的那个缺口），但**不拦真迁**（两侧同批缩＝合法），故不是地板。
# ⚠️ 与 ㉞ 的分工：㉞ 只管 `label其他` 桶（合计与 `LABEL_BASELINE` 同源）；本枚只管 `日期` 桶。两套格**互不相加**，
#   日期桶的格**不许**并进 `ROSTER_34`＝那会让 ㉞ 绊线一「名册格数 ≡ `LABEL_BASELINE`」当场红（体例＝§5.36 守卫面那段）。
# 归类判据逐格同一把尺（先现查产出腿、不预先猜类＝批 5-Z／5-AB／5-AC 三批的在册口径）＝
#   `F1` 3 格：面值由 app 侧**未导出的模块私有 const** 产出（`services/ai-shared.ts:277` 的 `const TIMEOUT_STAFF_REASON = '响应超时'`，
#     由 `:297` 拼进 `AI 核验失败（响应超时），请人工核验`、`:309` 的归类正则复用）⇒收它必须动 app（授权面外），
#     与 §5.30 `F1` 段那两枚区名整串（同为未导出私有 const）**同形**；三格是同一枚腿的三个站点，不是三条腿。
#   `F2` 2 格：`cron 超时` 在 app 侧**零命中**、由该支 `:102` 自己 seed 进 DTO 再断原样读出；
#     `今天谁值班` 是**入参位**的自然语言问句（`parseQuestionDate(question, base)` 的第一个实参），
#     app 侧唯一命中在 `ai-shared.ts:420` 的 AI 提示词枚举里作示例＝两处角色不同、不构成产出腿⇒接单源＝把语料冒充产品契约。
#   `F6` 9 格：产出腿全是**模板夹变量**⇒单源键只能存到半句（存前缀＝`F7` 那类弱键互相顶包，存整句＝站点引不到）：
#     `ai-shared.ts:54` 的 `` `AI 外呼超时 >${timeoutMs}ms` ``；`FormMountService.ts:102` 的
#     `` `版本号非法（须为 1~${schema.current_version} 的已发布版本）` ``（两格＝同一枚腿的第二站点）；
#     `NotifyListener.ts:64`／`:95` 的 `` `… · 单号 #${payload.leaveId}` ``／`` `…#${payload.expenseId}` ``；
#     `AbnormalTaskService.ts:157～:159`（三处协作拼出 `编号 … · 未消费 … 天`）与 `:142` 的 `` `单号 ${txt(r.bill_no)}` ``（三格）。
#     ⚠️ `· 单号 #` 那两格另有**同片段五腿跨两域**（`ApprovalRemind.ts:245／:246／:350` 也逐字产出它）⇒
#     日后若要单源化这个片段，须先裁「收成整句／拆成多键」＝改判据强度，本链不自派（体例同 §5.30 `F7` 段的跨腿顶包那一档）。
# ⇒本桶**真欠账 0 行**（14 格全为甲·判完结），欠的是记账与守卫缺口，本枚把两样一起补上。
# (支文件名, 行号对照锚, 面值)；行号只作对照锚，绊线按 `(支, 面值)` 的**多重集**比＝同支同面值可有多行（`版本号非法` 两行）
#     ⇒ 那两格同源消失（F6 5→**3**）；`· 单号 #` 片段在活树仍由审批提醒腿产出，但本桶只管被扫进来的行；
#   · 余下三格只换行锚（`ai_inspect_concurrency` 371→**374**／`ai_inspect_failure_trace` 230→**233**／
#     `form_mount` 80→**81**／84→**85**）＝按 `(支, 面值)` 的多重集比，行号漂移不判红。
ROSTER_DATE = {
    "F1": [
        ("ai_check_degrade_trace.spec.ts", 209, "响应超时"),
        ("ai_inspect_concurrency.spec.ts", 374, "响应超时"),
        ("ai_inspect_failure_trace.spec.ts", 233, "响应超时"),
    ],
    "F2": [
        ("admin_backup_log_transformer.spec.ts", 108, "cron 超时"),
    ],
    "F6": [
        ("ai_check_degrade_trace.spec.ts", 212, "^AI 外呼超时 >1500ms$"),
        ("form_mount.spec.ts", 81, "版本号非法"),
        ("form_mount.spec.ts", 85, "版本号非法"),
    ],
}
# 与 `ROSTER_DATE` 同源（绊线一钉两处一致）；⚠️ 这里**不写合计**＝合计就是「桶的现查行数」，写死即等于钉了地板（裁明确不取）
ROSTER_DATE_COUNTS = {"F1": 3, "F2": 1, "F6": 3}  # 〔2026-11-04 平台化删团队组＋排班组〕F2 2→**1**／F6 5→**3**＝`ai-schedule-context.spec.ts`（今天谁值班）与 `notify_copy_audit.spec.ts` 两条通知腿随域整档退役，格随支同源消失；属域删除导致的真实减面，判据本体一字未动。〔2026-10-21 平台化〕F6 9→**5**＝`task_detail_xprj_cards.spec.ts` 整档随笑铺日记域删除，它在本桶的 4 格（`单号 869201`／`单号 · 单号`×2／`编号 TC1 · 未消费 12 天`）同源消失。
# 「机制非空」反证＝`F2` 那一格由测试自己 seed、按定义**永不**进单源⇒它仍在桶里＝词表与语料根都活着。
# 换锚条件体例同 ㉟／㊱／㊲／㊳：若这格哪天真的离开本桶，须把反证换到另一支并同步段注，**不许**直接删掉反证。
DATE_PROBE = ("admin_backup_log_transformer.spec.ts", "cron 超时")


def test_date_bucket_roster_is_cell_for_cell_reconciled():
    """㊷ `日期` 桶与逐格名册按 `(支, 面值)` 多重集**相等**＝新行无格即红、真迁两侧同批缩即绿；**不设数字地板**（裁逐字「不钉数字地板」）。"""
    bucket = collections.Counter()
    for f, buckets in R["per_file"].items():
        for _ln, v in buckets.get("日期", []):
            bucket[(_spec_base(f), v)] += 1
    roster = collections.Counter()
    for rows in ROSTER_DATE.values():
        for f, _ln, v in rows:
            roster[(f, v)] += 1
    # 反证（机制非空）：没有它，「桶空＝名册空」也能相等＝最坏的一种绿
    ps, pv = DATE_PROBE
    assert (SPEC_DIR / ps).is_file(), (
        "%s 不在＝本枚反证是靠**删档**保持绿的（桶里筛不出对照格⇒下面那条相等就此是空集假绿）" % ps)
    assert bucket[(ps, pv)] >= 1, (
        "对照格 `%s` 的 `%s` 已不在 `日期` 桶＝按面值筛的机制整根失效（`DATE_RE` 被改／语料根漂移／该格被误迁），"
        "本枚那条多重集相等读不出「真对上了」还是「两边一起空了」；换锚条件见本枚段注" % (ps, pv))
    # 绊线一：类别计数与名册本体同源（两处不同源＝改了一处忘了另一处，读数就此不可信）
    got = {k: len(v) for k, v in ROSTER_DATE.items()}
    assert got == ROSTER_DATE_COUNTS, (
        "`ROSTER_DATE_COUNTS` %s ≠ 名册本体逐类格数 %s＝两处不同源（同名册 ㉞ 绊线三那一手）" % (ROSTER_DATE_COUNTS, got))
    # 绊线二（主判据）：两个方向一起钉＝「桶里有行、名册无格」与「名册有格、桶里无行」都红
    extra = bucket - roster
    gone = roster - bucket
    assert not extra and not gone, (
        "`日期` 桶与逐格名册不同源。桶里多出（＝未分账的新行，正是 §5.36 呈报的那个缺口：本桶无地板⇒涨了也不判红）%s；"
        "名册里多出（＝真迁或对端出桶没**同批**删格）%s。正解＝先按本枚段注那把尺现查产出腿定类、再两侧同批动，"
        "**不许**改 `DATE_RE` 把行扫出桶（那会让行在六桶间搬家、连带 `LABEL_BASELINE` 与 ㉞ 绊线一／四一起动＝另一枚独立批），"
        "也**不许**把本枚改成 `>=`／只钉单向（单向＝放过做平账面的那一手）"
        % (sorted(extra.elements()), sorted(gone.elements())))


# ---- C 交付物／只读性／前提 ----
def test_triage_chain_is_read_only_by_ast():
    """只读承诺按 AST 证：分拣链里不许出现写盘／删盘原语，唯一 `open(..., "w")` 在 `main()` 的 --json 分支。"""
    tree = ast.parse(GEN.read_text(encoding="utf-8"))
    READ_CHAIN = {"strip_comments", "scan_args", "is_bare_literal", "split_tokens",
                  "literals_of_arg", "frags_of", "bucket_of", "build_corpus", "make_hit",
                  "analyze", "scan", "counts", "roster", "legacy", "unknown_methods", "selftest"}
    # 任何接收者都不许出现（文件对象方法）
    ALWAYS = {"write", "writelines", "write_text", "write_bytes", "unlink", "truncate"}
    # 仅当接收者是 os／shutil／pathlib 时才算写盘（`str.replace` 与 `os.replace` 同名，必须分家）
    MODULE_BOUND = {"remove", "rename", "replace", "rmdir", "mkdir", "makedirs",
                    "copy", "copy2", "copyfile", "rmtree", "symlink", "link", "chdir"}
    bad = []
    for fn in [n for n in tree.body if isinstance(n, ast.FunctionDef)]:
        if fn.name not in READ_CHAIN:
            continue
        for node in ast.walk(fn):
            if not isinstance(node, ast.Call):
                continue
            f = node.func
            if isinstance(f, ast.Attribute):
                attr = f.attr
                recv = f.value
                recv_name = recv.id if isinstance(recv, ast.Name) else None
                if attr in ALWAYS or (attr in MODULE_BOUND and recv_name in {"os", "shutil", "pathlib"}):
                    bad.append("%s() 调了 %s(%s)" % (fn.name, recv_name or "?", attr))
                if attr in {"write_text", "write_bytes"}:
                    bad.append("%s() 调了 .%s()" % (fn.name, attr))
            elif isinstance(f, ast.Name) and f.id == "open":
                for a in node.args[1:]:
                    if isinstance(a, ast.Constant) and isinstance(a.value, str) \
                            and any(ch in a.value for ch in "wa"):
                        bad.append("%s() 以写模式 open()" % fn.name)
                for kw in node.keywords or []:
                    if kw.arg == "mode" and isinstance(kw.value, ast.Constant) \
                            and any(ch in str(kw.value.value) for ch in "wa"):
                        bad.append("%s() 以 mode=写 open()" % fn.name)
    assert not bad, "分拣链不再只读：%s" % bad
    main_fn = [n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name == "main"][0]
    writes = [n for n in ast.walk(main_fn) if isinstance(n, ast.Call)
              and isinstance(n.func, ast.Name) and n.func.id == "open"]
    assert writes, "main() 的 --json 写盘口也没了＝本条的例外面漂移（要么恢复，要么删掉例外）"


def test_corpus_roots_premise_is_alive():
    """判据②的前提绊线：三根语料根必须还在、且真能量出非空文案面值（根被搬家＝逐段命中全空＝迁移面假零）。"""
    import os
    for rel in tri.CORPUS_ROOTS:
        assert os.path.isdir(ROOT / rel), "语料根 %s 不在＝判据②失去依据" % rel
    blob, exact = tri.build_corpus(verbose=False)
    assert len(exact) > 500, "app 侧中文面值只剩 %d 条＝分词或语料根漂移，逐段命中已不可信" % len(exact)
    assert "团队" in blob, "语料里连「团队」都没有＝大概率整根语料读空了"
