# 数据合同

本板块是数据定义的现状与派生结果。

| 文件 | 来源 |
|---|---|
| `COLLECTION_FIELDS.md` | `tools/gen_field_docs.py` 从 canon 生成，禁手改 |
| `RELATIONS.md` | `tools/gen_relations_doc.py` 生成 |
| `接口/api-routes-generated.md`、`api-reference-generated.md` | `scripts/gen_api_docs.py` 生成 |
| `字段口径.md`、`展示名.md` | 现行口径说明 |

集合与字段的唯一事实源是 `canon.d/data.collections.yaml`。改完跑 `python tools/canon_orchestrator.py --all` 与 `python scripts/gen_api_docs.py`。
