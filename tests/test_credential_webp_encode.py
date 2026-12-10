# -*- coding: utf-8 -*-
"""凭证族原图转码闸守卫（甲档口径，老板逐字裁「甲 生产写」）。

静态断言（不连 DB、不起服务），钉住七组口径的「在场性 + 不漂移」（W1–W7）：

  W1 档位本体：`credential-encode.ts::CREDENTIAL_WEBP_OPTS` 逐字为 q85/effort 6。
     〔2026-10-21 平台化沿革〕原判据是「与笑铺政策 A `xprj-doc-images.ts::WEBP_OPTS` 逐字相同」——
     笑铺日记域整域下线后该文件已删除，政策 A 那条腿不复存在，故「同源」这一半退役、
     **档位本体那一半照旧钉死**（改档位＝须老板另裁，仍是本枚的主判据）。
  W2 两条落盘入口都过闸：`upload.ts` 的 `saveUpload`（multipart，报销上传实际通路）与
     `saveUploadBuffer`（Buffer 转存）各接一次 `encodeCredentialForStorage`——只挂一条
     = 另一条形同虚设，凭证族会从这里回涨原始字节。
  W3 缩略面零变化：转码腿不得引入任何缩略产出（`credential-encode.ts` 零 `generateThumbs`），
     且 `upload.ts` 里「凭证族不产缩略」那两行判据逐字未动（与既有 C1 同一串文本，
     `tests/test_uploads_credentials_signed.py` 数到 2 才绿）。
  W4 裁定的两条「刻意不做」也钉住，防后来者顺手加回（理由单源 = `credential-encode.ts` 头注）：
     ① 不接 SSIM 门禁（门禁腿单件 ≈661.5 ms 会把请求内同步翻倍、0.95 闸在密集文字＋降采样
        尺度系统性假阴）⇒ 本模块禁 import `webp-ssim` / `ssim.js`；
     ② 不加 env 开关（开关声明链四段成本已由 2026-10-02 线上缺陷坐实）
        ⇒ 本模块禁读任何 `process.env`，政策 A 的 `XPRJ_DOC_IMAGE_WEBP` 也不得牵制本腿。
  W5 失败只「不压」：转码函数体内禁 `throw`（catch 必走 passthrough 回落），
     判据＝留底优先——上传成功与图片在场永远优先于画质。
  W6 换后缀判据在场：转码成功出参 `ext: 'webp'`（禁把 WebP 字节留在 `.jpg` 名下——
     `/uploads/*` 与 nginx 都按扩展名派生 Content-Type），跳过集含 `webp`/`gif`。
  W7 存量回填作业纪律：lib 复用运行腿同一个转码闸（禁第二份档位）、单件顺序锚点
     备份→写新→刷列→复核→删源不得乱序、dry-run 早退必须排在备份腿之前、
     CLI 入口须在 boot 后才取运行腿值（services/logger 的 app 时序坑）、
     `--status` 不得报「省=100%」假读数、打印面与异常台账不得带出单据名与路径。

运行：pytest tests/test_credential_webp_encode.py -v
"""

import re
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[1]

ENCODE_TS = REPO / "server" / "app" / "services" / "credential-encode.ts"
UPLOAD_TS = REPO / "server" / "app" / "services" / "upload.ts"
# 档位本体的单源现为 `credential-encode.ts::CREDENTIAL_WEBP_OPTS` 一处。

# 与 tests/test_uploads_credentials_signed.py::test_credentials_skip_thumbnails 同一串判据文本
NO_THUMB_LINE = "if (!isCredentialsRel(rel)) await generateThumbs("


def _read(p: Path) -> str:
    return p.read_text(encoding="utf-8")


def _opts_literal(src: str, decl: str) -> str:
    """取出 `const <decl> = { ... }` 的花括号字面量（去空格后比对，禁两份档位漂移）。"""
    m = re.search(re.escape(decl) + r"\s*=\s*(\{[^}]*\})", src)
    assert m, f"档位声明缺席或形态变了：{decl}"
    return re.sub(r"\s+", "", m.group(1))


class TestW1TierSameSource:
    def test_credential_tier_is_pinned(self):
        """W1（收窄后）：档位本体逐字钉死；政策 A 那条同源腿已随域删除（见文件头沿革注）。"""
        enc = _opts_literal(_read(ENCODE_TS), "export const CREDENTIAL_WEBP_OPTS")
        assert enc == "{quality:85,effort:6}", f"档位本体被改（须老板另裁）：{enc}"


class TestW2BothEntryPointsGated:
    def test_both_save_entrypoints_call_the_gate(self):
        src = _read(UPLOAD_TS)
        # 函数体取法：从签名到下一个 `export ` 边界（本文件两个落盘入口相邻且中间只有注释块）
        body_upload = src[src.index("export async function saveUpload("):src.index("export async function saveUploadBuffer(")]
        body_buffer = src[src.index("export async function saveUploadBuffer("):src.index("export async function writeUploadBufferAt(")]
        assert "encodeCredentialForStorage(" in body_upload, "multipart 落盘入口没过转码闸"
        assert "encodeCredentialForStorage(" in body_buffer, "Buffer 落盘入口没过转码闸"
        assert src.count("encodeCredentialForStorage(") == 2, (
            "转码闸调用点应恰为两处落盘入口（多一处＝另长了第三道闸，少一处＝入口漏挂）"
        )

    def test_subdir_predicate_is_single_source(self):
        src = _read(UPLOAD_TS)
        assert "export function isCredentialsSubDir(subDir: string): boolean" in src
        assert "subDir.trim() === CREDENTIALS_SUBDIR" in src, (
            "写侧子目录判定必须复用 CREDENTIALS_SUBDIR 名单源（禁自持 'credentials' 副本）"
        )


class TestW3ThumbnailSurfaceUntouched:
    def test_encoder_never_thumbs(self):
        src = _read(ENCODE_TS)
        assert "generateThumbs" not in src, "转码腿引入了缩略＝凭证签名收口被旁路打穿"
        assert "thumbRelPath" not in src, "转码腿不得派生缩略路径（凭证族零缩略）"

    def test_no_thumb_lines_unchanged(self):
        src = _read(UPLOAD_TS)
        assert src.count(NO_THUMB_LINE) == 2, (
            "「凭证族不产缩略」两行判据漂移（与 test_uploads_credentials_signed C1 同源同判）"
        )


class TestW4DeliberateAbsences:
    def test_no_ssim_gate(self):
        src = _read(ENCODE_TS)
        for banned in ("webp-ssim", "ssim.js", "ssimGate", "mssim"):
            assert banned not in src, f"凭证档刻意不接 SSIM（理由单源 = credential-encode.ts 头注），却出现 {banned}"

    def test_no_env_switch(self):
        src = _read(ENCODE_TS)
        assert "process.env" not in src, "凭证档刻意不加开关（本模块禁读 env），却出现 env 读取"
        assert "XPRJ_DOC_IMAGE_WEBP" not in _read(ENCODE_TS) + _read(UPLOAD_TS), (
            "政策 A 的开关不得牵制凭证转码腿（两族政策各自独立）"
        )


class TestW5NeverThrowNeverLoseImage:
    def test_gate_returns_passthrough_on_failure(self):
        src = _read(ENCODE_TS)
        body = src[src.index("export async function encodeCredentialForStorage"):]
        assert "catch (e)" in body, "缺兜底 catch＝坏字节会抛给上传请求"
        # catch 块内必须是回落（passthrough），禁 rethrow / 禁 throw
        catch_body = body[body.index("catch (e)"):]
        assert "return passthrough(" in catch_body, "catch 未走回落出口"
        assert "throw" not in body, "转码腿禁 throw——留底优先（失败只「不压」）"


class TestW6ExtensionFollowsPayload:
    def test_transcoded_output_swaps_suffix(self):
        src = _read(ENCODE_TS)
        assert re.search(r"ext:\s*'webp',\s*transcoded:\s*true", src), (
            "转码成功须同时换成 .webp 后缀（WebP 字节留在 .jpg 名下＝Content-Type 说谎）"
        )

    def test_skip_set_covers_webp_and_gif(self):
        src = _read(ENCODE_TS)
        m = re.search(r"CREDENTIAL_SKIP_EXTS[^=]*=\s*new Set\(\[([^\]]*)\]", src)
        assert m, "跳过集形态变了"
        items = re.findall(r"'([^']+)'", m.group(1))
        assert set(items) == {"webp", "gif"}, f"跳过集应恰为 webp/gif，实际={items}"


class TestW7BackfillPosture:
    """存量回填作业（`server/scripts/lib/credentials-webp-backfill.ts` ＋ CLI 入口）的纪律单源。

    行为面在 `server/tests/credentials_webp_backfill.spec.ts`（内存假库），本类钉的是
    「spec 探不到的形态约束」：档位同源、顺序锚点、dry-run 早退位置、CLI boot 顺序坑。
    """

    LIB_TS = REPO / "server" / "scripts" / "lib" / "credentials-webp-backfill.ts"
    ENTRY_TS = REPO / "server" / "scripts" / "credentials-webp-backfill.ts"

    def test_backfill_reuses_runtime_gate_no_second_tier(self):
        src = _read(self.LIB_TS)
        assert "from '../../app/services/credential-encode.js'" in src, (
            "回填腿必须 import 运行腿的同一个转码闸（档位由依赖关系保证同源，禁靠人对账）"
        )
        assert "encodeCredentialForStorage(" in src
        assert "quality" not in re.sub(r"//[^\n]*", "", src), (
            "回填 lib 里出现 quality 字面量＝自持了第二份档位，policy 漂移风险"
        )

    def test_per_item_order_is_backup_write_flush_then_delete(self):
        src = _read(self.LIB_TS)
        body = src[src.index("async function applyItem"):]
        anchors = [
            ("if (opts.dryRun)", "dry-run 早退"),
            ("writeFileSync(backupAbs", "备份旧件"),
            ("writeFileSync(absNew", "写新件"),
            ("UPDATE ", "刷列"),
            ("if (!existsSync(absNew))", "删源前复核新件可达"),
            ("rmSync(absOld", "删旧源"),
        ]
        pos = []
        for token, label in anchors:
            assert token in body, f"单件顺序锚点缺席：{label}"
            pos.append(body.index(token))
        assert pos == sorted(pos), f"单件顺序被打乱（备份→写新→刷列→复核→删源）：{anchors}"

    def test_dry_run_returns_before_any_write(self):
        src = _read(self.LIB_TS)
        body = src[src.index("async function applyItem"):]
        assert body.index("if (opts.dryRun)") < body.index("writeFileSync(backupAbs"), (
            "dry-run 早退必须排在备份腿之前——否则「零写盘」是假的（曾实测写盘）"
        )

    def test_entry_loads_runtime_legs_after_boot(self):
        src = _read(self.ENTRY_TS)
        assert "await import(\n    './lib/credentials-webp-backfill.js'" in src or "await import('./lib/credentials-webp-backfill.js'" in src.replace(" ", ""), (
            "入口必须 boot 之后再动态取 lib 值腿"
        )
        for banned in ("import { uploadDir } from", "import {\n  backfillCredentialsWebp"):
            assert banned not in src, (
                f"入口顶层静态 import 了运行腿（{banned}）：credential-encode → services/logger "
                "在 Ignitor 起来前拿到 undefined app，实测 TypeError: Cannot read properties of undefined (reading 'booted')"
            )

    def test_status_does_not_report_fake_saving(self):
        src = _read(self.ENTRY_TS)
        assert "s.plannedOutBytes > 0" in src, (
            "`--status` 不转码、产物字节天然为 0，省率计算须有「产物>0」地板，禁报「省=100%」假读数"
        )

    def test_entry_never_prints_paths_or_refs(self):
        src = _read(self.ENTRY_TS)
        # 打印出口逐行核：console 行里不得出现相对路径字段、引用串字段或整份计划
        print_lines = [ln for ln in src.splitlines() if "console." in ln]
        assert print_lines, "入口应有打印出口"
        for ln in print_lines:
            for banned in (".rel", "refs", "newRel", "r.plan", "plan."):
                assert banned not in ln, f"打印行出现 {banned}＝有把单据名/引用串打到 stdout 的面（凭证＝财务单据）"
        assert "console.log(`[cred-webp] !! 计划第 #" in src, "失败台账只许 #序号＋步骤＋原因码"

    def test_apply_failure_report_is_scrubbed_of_paths(self):
        src = _read(self.LIB_TS)
        assert "split(opts.uploadsRoot).join(" in src and "split(item.rel).join(" in src, (
            "判定之外的异常 message（fs 类天生带全路径）落账前必须抹掉 uploads 根与本件相对路径"
        )


if __name__ == "__main__":
    raise SystemExit(pytest.main([__file__, "-v"]))
