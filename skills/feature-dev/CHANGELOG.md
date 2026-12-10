# 技能自迭代记录（CHANGELOG）

> 用途：`feature-dev` 每次自迭代（SKILL.md / references/ / scripts/ 改动）在此追加一行，供用户审计技能演进、回溯改动理由。
> 规则：一行一条，最新在下；只记「改了什么 + 为什么（触发信号）」，正文真相仍在 `SKILL.md` 与 `docs/`，此处不复制规则细节。

| 日期 | 触发信号 | 改动位置 | 改动摘要 | 连带改 docs/canon |
|---|---|---|---|---|
| 2026-11-08 | 用户裁定：旧业务技能不适配样例启动项目（死链 7 处、门禁/测试口径过时、业务语义残留、工具链漂移），要求另做通用技能 | 新建 `skills/feature-dev/`（SKILL.md / references / scripts / 本文件） | 以旧技能骨架重写为通用版：修全部死链（指向 docs/checklist、工程纪律手册、字段口径、US-清单等现存单一真相）；对齐门禁停用后的自觉回归与域定向回归（run-domain-tests.sh、sync_test_config、测试预算）；seeder 名更新为 01_–04_ 现役链；去业务语义与品牌；安装器改为 Qoder 落点（.qoder/skills + ~/.qoder-cn/skills） | 否（技能层新建；根 AGENTS 引用随收口批次切换） |
| 2026-11-08 | 用户裁定：代码与配置不得出现任何项目名，旧技能目录随去品牌清零删除 | 删除旧业务技能目录；`SKILL.md` 与 `install-skill.sh` 去掉指向旧技能的说明 | 本仓只保留 `skills/feature-dev/` 一份项目级技能 | 是（根 `AGENTS.md` 索引同步） |
