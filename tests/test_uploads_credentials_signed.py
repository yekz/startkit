# -*- coding: utf-8 -*-
"""凭证类上传签名收口守卫（方案 2026-09-30「乙·新子目录＋只对它签名」）。

静态断言（不连 DB、不起服务），钉住三层收口的「在场性」：

  C1 派生层单源：`server/app/services/upload.ts` 提供 signUploadUrl / verifyUploadSignature /
     displayUploadRef / stripUploadSignature，`uploadUrl()` 对 credentials 分支签发、
     缺密钥拒签（fail-closed），且凭证图**不产缩略**（公开 thumbs/ 目录不得承载凭证旁路）。
  C2 读取闸：`server/start/routes.ts` 的 /uploads/* 兜底路由对 credentials/ 前缀强制
     verifyUploadSignature，未通过 403，且校验排在 existsSync 存在性探测**之前**（不泄露文件是否存在）；
     其余子目录分支保持原样（零回归面）。
  C3 上传接线：UploadController 白名单含 credentials 且缺密钥时拒绝回落公开 URL。
     〔2026-11-04 平台化删团队组＋排班组〕原「报销链路」三枚断言（小程序上传点／写侧剥签名／
     读投影重签）随 ExpenseService 与报销页整域删除而摘除；签名收口本体（C1／C2／C4／C5）不变。
  C4 nginx 模板：三条 /uploads/credentials/ carve-out 逐字一致（proxy_pass 到服务端口），
     且各自先于同 server 的 /uploads/ alias 块出现——漏配一处 = 该域凭证直出、收口静默失效。
  C5 密钥声明链（2026-10-02 补）：`UPLOADS_SIGN_SECRET` 在 canon_schema 的 Uploads 段、
     canon.secrets.example.yaml 占位、load-secrets 导出表、server/.env.example 四段齐格，
     且与 upload.ts 读取的 env 键名逐字一致——实现早在库里，密钥登记缺格让整条收口在生产静默失效。

签名形态契约（与 upload.ts 注释同口径，漂移即红）：
  /uploads/credentials/<file>?e=<过期毫秒>&s=<hex HMAC-SHA256(rel|e)>，密钥 env UPLOADS_SIGN_SECRET。
"""

import contextlib
import importlib.util
import io
import re
from pathlib import Path

import pytest
import yaml

REPO = Path(__file__).resolve().parents[1]

UPLOAD_TS = REPO / "server" / "app" / "services" / "upload.ts"
ROUTES_TS = REPO / "server" / "start" / "routes.ts"
UPLOAD_CTRL = REPO / "server" / "app" / "controllers" / "UploadController.ts"
NGINX_CONF = REPO / "scripts" / "ssl-app.conf"

SIGNED_URL_SHAPE = "?e=<过期毫秒>&s=<"  # 契约串（注释与实现必须同述）


def _read(p: Path) -> str:
    return p.read_text(encoding="utf-8")


class TestC1Derivation:
    """派生层：upload.ts 单源。"""

    def test_exports(self):
        src = _read(UPLOAD_TS)
        for sym in (
            "export const CREDENTIALS_SUBDIR = 'credentials'",
            "export function signUploadUrl",
            "export function verifyUploadSignature",
            "export function displayUploadRef",
            "export function stripUploadSignature",
            "export function isCredentialsRel",
        ):
            assert sym in src, f"upload.ts 缺单源符号: {sym}"

    def test_upload_url_signs_credentials_only(self):
        src = _read(UPLOAD_TS)
        # uploadUrl 对 credentials 走签发分支；其余路径保持原公开形态
        assert "if (isCredentialsRel(rel)) return signUploadUrl(rel)" in src
        assert "`${UPLOADS_URL_PREFIX}${rel}`" in src

    def test_fail_closed_on_missing_secret(self):
        src = _read(UPLOAD_TS)
        # 缺密钥 → 拒签（null），实现内不得出现「缺密钥回落公开 URL」
        assert "if (!secret) return null" in src
        assert "UPLOADS_SIGN_SECRET" in src

    def test_verify_uses_hmac_and_timing_safe_equal(self):
        src = _read(UPLOAD_TS)
        assert "createHmac('sha256', secret)" in src
        assert "timingSafeEqual(" in src
        # 过期判据在场
        assert "e <= nowMs" in src

    def test_credentials_skip_thumbnails(self):
        src = _read(UPLOAD_TS)
        # 两处保存入口都不得为凭证图产公开缩略（thumbs/ 是直出目录 = 签名旁路）
        assert src.count("if (!isCredentialsRel(rel)) await generateThumbs(") == 2


class TestC2ReadGuard:
    """读取闸：routes.ts 兜底路由（冻结层，本守卫即其「凭证分支在场」的回归网）。"""

    def test_credentials_signature_gate_present_and_ordered(self):
        src = _read(ROUTES_TS)
        handler = src[src.index("router.get('/uploads/*'"):]
        gate = handler.index("rel.startsWith('credentials/')")
        probe = handler.index("existsSync(abs)")
        assert gate < probe, "签名校验必须排在存在性探测之前（403 先于 404，不泄露文件是否存在）"
        assert "verifyUploadSignature(rel, request.input('e'), request.input('s'))" in handler
        assert "status(403)" in handler[:handler.index("existsSync(abs)")]
        # 其余子目录：校验闸只包 credentials 前缀，公开直读分支原样在场
        assert "response.download(abs)" in handler

    def test_import_wired(self):
        src = _read(ROUTES_TS)
        assert "verifyUploadSignature" in src.split("router.get('/uploads/*'")[0]


class TestC3UploadAndProjection:
    """上传白名单 + 凭证分支 fail-closed（报销链路随域删除，见模块头注）。"""

    def test_controller_whitelist_and_fail_closed(self):
        src = _read(UPLOAD_CTRL)
        assert "'credentials'" in src
        # 凭证缺密钥：拒签发并报错，禁把公开 URL 兜底泄漏给 credentials
        assert "isCredentialsRel(rel)" in src
        assert "UPLOADS_SIGN_SECRET" in src

class TestC4NginxCarveOut:
    """nginx 模板：三域 carve-out 一致且优先于 alias 直出块。"""

    CREDENTIALS_BLOCK = """location /uploads/credentials/ {
        proxy_pass http://node_api;
        proxy_http_version 1.1;
        proxy_set_header Connection "";
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
    }"""

    def test_three_identical_blocks(self):
        src = _read(NGINX_CONF)
        assert src.count(self.CREDENTIALS_BLOCK) == 3, \
            "三条 /uploads/credentials/ carve-out 必须逐字一致（块体漂移=某域签名收口静默失效）"

    def test_carveout_precedes_uploads_alias(self):
        src = _read(NGINX_CONF)
        cred_pos = [i for i in range(len(src)) if src.startswith("location /uploads/credentials/", i)]
        alias_pos = [i for i in range(len(src)) if src.startswith("location /uploads/ {", i)]
        assert len(cred_pos) == 3 and len(alias_pos) == 3
        # 每域顺序出现：cred_i < alias_i（最长前缀匹配才是语义保证，文件顺序是维护约定）
        for c, a in zip(cred_pos, alias_pos):
            assert c < a, "carve-out 应写在同域 /uploads/ 块之前（可读性约定）"

    def test_non_credentials_uploads_untouched(self):
        src = _read(NGINX_CONF)
        # 零回归：/uploads/ 仍是 alias 直出（仅凭证被 carve）
        assert src.count("alias /www/wwwroot/app/shared/uploads/;") == 3


class TestC5SecretDeclarationChain:
    """密钥声明链四段齐格（2026-10-02 线上缺陷批建）。

    背景：签名实现（C1..C3）自 2026-09-30 就在库里，`server/.env.example` 也写了注释键，
    但 canon 侧从没登记过这个键——schema / 示例 / load-secrets 导出表三格全空，于是生产
    `shared/.env` 里永远不会有 `UPLOADS_SIGN_SECRET`，凭证上传必 500。守卫只钉实现形态，
    对「实现齐备而密钥缺席」完全无感。本类把这条链按段钉死，缺一格即红。
    """

    ENV_KEY = "UPLOADS_SIGN_SECRET"
    # server 读取处的 env 键常量（upload.ts）——声明链任何一格换名字都要跟着改，否则断链
    SCHEMA_FILE = REPO / "tools" / "canon_schema.py"
    EXAMPLE_FILE = REPO / "canon.secrets.example.yaml"
    LOADER_FILE = REPO / "scripts" / "load-secrets.py"
    ENV_TEMPLATE = REPO / "server" / ".env.example"

    def test_schema_declares_uploads_section(self):
        src = _read(self.SCHEMA_FILE)
        assert "class Uploads(_Strict):" in src, "canon_schema 无 Uploads 段（Secrets._Strict 会拒绝该键）"
        m = re.search(r"class Uploads\(_Strict\):[\s\S]*?\n\nclass ", src)
        assert m and "signSecret: Optional[str] = None" in m.group(0), \
            "Uploads 段未登记 signSecret 字段"
        assert re.search(r"^    uploads: Optional\[Uploads\] = None", src, re.M), \
            "Secrets 未挂 uploads 子段（canon.secrets.yaml 填了也过不了校验）"

    def test_example_has_placeholder_for_every_required_segment(self):
        src = _read(self.EXAMPLE_FILE)
        block = re.search(r"^  uploads:\n((?:^    .*\n|\n)+)", src, re.M)
        assert block, "canon.secrets.example.yaml 缺 secrets.uploads 段（运维照抄示例即无此键）"
        assert re.search(r"^    signSecret: \"REPLACE_WITH", block.group(0), re.M), \
            "secrets.uploads.signSecret 占位值不符合 REPLACE_WITH 口径（占位扫描会漏判未填）"

    def test_load_secrets_exports_the_env_key(self):
        src = _read(self.LOADER_FILE)
        assert re.search(
            r'\("uploads",\s*"signSecret",\s*"' + self.ENV_KEY + r'"\)', src
        ), "load-secrets.py 的 EXPORT_MAP 未把 secrets.uploads.signSecret 导出为 " + self.ENV_KEY

    def test_server_env_template_documents_the_key(self):
        src = _read(self.ENV_TEMPLATE)
        assert self.ENV_KEY in src, "server/.env.example 未登记 " + self.ENV_KEY + "（本地起服务无从知道要配）"

    def test_server_reads_the_same_env_key_name(self):
        src = _read(UPLOAD_TS)
        assert "const SIGN_SECRET_ENV = '" + self.ENV_KEY + "'" in src, (
            "upload.ts 读取的 env 键名与声明链不一致（导出的一方和消费的一方各说各话）"
        )

    def test_export_is_behavioral_not_only_textual(self, tmp_path, monkeypatch):
        """真跑 load-secrets 的取数函数：哨兵值必须原样出现在导出的环境变量里。"""
        spec = importlib.util.spec_from_file_location(
            "app_load_secrets_c5", str(self.LOADER_FILE)
        )
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        sentinel = "c5-sentinel value&with 'meta' chars"
        secrets = tmp_path / "canon.secrets.yaml"
        secrets.write_text(
            yaml.safe_dump({"secrets": {"uploads": {"signSecret": sentinel}}},
                           allow_unicode=True),
            encoding="utf-8",
        )
        monkeypatch.setattr(mod, "SECRETS_PATH", str(secrets))
        monkeypatch.setattr(mod, "CANON_PATH", str(tmp_path / "absent.yaml"))
        with contextlib.redirect_stderr(io.StringIO()):
            exports = mod.collect_exports()
        assert exports.get(self.ENV_KEY) == sentinel, (
            "secrets.uploads.signSecret 没被导出成 " + self.ENV_KEY + "（文本判据绿而运行链断）"
        )

    def test_placeholder_value_is_detected_as_unfilled(self):
        """占位值必须落在占位扫描口径内（真值缺席时告警，而不是把占位当密钥签出去）。"""
        src = _read(self.LOADER_FILE)
        assert 'PLACEHOLDER_TOKENS = ("REPLACE_WITH", "TODO")' in src, \
            "load-secrets 的占位口径变了，本守卫的告警前提失效"


if __name__ == "__main__":
    raise SystemExit(pytest.main([__file__, "-q"]))
