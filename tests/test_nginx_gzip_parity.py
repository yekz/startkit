# -*- coding: utf-8 -*-
"""nginx 模板的反代与压缩面守卫（2026-10-15 ECS 体检建议⑥⑦⑧，同批 Q-新5 扩到两件）。

被校对象＝`scripts/ssl-app.conf` 与 `scripts/ip-proxy.conf`（仓库源件；现役 `/etc/nginx/conf.d/`
由 sha256 对账闸 `deploy-ecs.sh nginx-audit` 盯，本守卫盯**模板自身的结构约束**，两者互补：对账闸能抓到
「现网没跟上」，抓不到「模板里少写一处」——而后者正是这次三条建议的失效形态（gzip 只写在 admin 域、
keepalive 声明了不生效），也是 Q-新5 的失效形态（IP 直连那份件根本不在仓内，闸看不见）。

判据：
  ① gzip 档位＝所有开了 gzip 的 server 块必须**逐字同档**（on/vary/min_length/comp_level/types 整段比对）。
     漏配一个块＝那个块的响应裸传，而读配置的人以为全站已压。
  ①b **凡服务 admin-web 静态根的 443 块必须有 gzip**（2026-10-15 体检 Q-新3 裁「甲」把判据从「同档」升到「必在场」）：
     default_server（example.com／www）与 admin.app 两块 root 指向同一份静态根，少一块＝那个域入口的 JS/CSS 裸传。
     ① 只盯「开了 gzip 的块之间」，新域**不写 gzip 就永远不进 ① 的比对集**＝① 的盲区，故另立本判据。
  ② 转 Node 的 location 一律走 `upstream node_api`，禁再手写 `127.0.0.1:3333`（写两遍＝一处改漏即分叉）。
  ③ keepalive 生效前提＝每个反代 location 成对带 `proxy_http_version 1.1` ＋ `proxy_set_header Connection "";`。
     缺任一行＝nginx 对上游仍用 HTTP/1.0＋close，`upstream{keepalive}` 形同虚设而配置读起来像已复用。
  ④ 死配置归零：`gzip_static` 禁在场（出包链不产 `.gz`，声明了就是假的「已预压」信号）。
  ⑤ upstream 跨件契约＝`node_api` 在**全部模板合计**里只许声明一次（声明两次 `nginx -t` 报 duplicate），
     而任何引用它的件必须与声明件同场（conf.d 通配加载＝同 http 上下文；单独撤声明件＝引用件解析不到上游）。
  ⑥ 假守卫自证：摘掉一处 gzip 段／摘掉一枚静态根的整段 gzip／摘掉一行 keepalive／把一处 proxy_pass 改回裸地址／
     把 upstream 声明抄第二份，各自检查函数必须报出违例。

夹具全部走内存文本，绝不碰 `/etc/nginx`，也绝不执行 nginx。
"""
from __future__ import annotations

import os
import re

from _arch_util import ROOT

SSL = os.path.join(ROOT, "scripts", "ssl-app.conf")
IP_PROXY = os.path.join(ROOT, "scripts", "ip-proxy.conf")
TEMPLATES = (SSL, IP_PROXY)

#: 开了 gzip 的 server 块应有的集合（default 静态域／admin 静态域／api 全域／IP 直连兜底）
GZIP_SERVERS = sorted(["example.com", "admin.example.com", "api.example.com", "_"])
#: 服务 admin-web 静态根的 443 块（①b 的名册：root 指到 admin-web 目录且 listen 443）
STATIC_443_SERVERS = sorted(["example.com", "admin.example.com"])
#: 转 Node 的 location 总条数绊线（ssl 10 ＋ ip-proxy 2）
PROXY_LOCATION_TOTAL = 12


def _read(path: str) -> str:
    with open(path, encoding="utf-8") as f:
        return f.read()


def _text() -> str:
    """ssl 那份——逐块判据的多数控件仍走它，跨件判据用 `_texts()`。"""
    return _read(SSL)


def _texts() -> list[tuple[str, str]]:
    return [(os.path.basename(p), _read(p)) for p in TEMPLATES]


def _brace_block(text: str, start: int) -> str:
    """从 `start`（指向块体的 `{`）起做花括号配对，返回**不含**首尾花括号的块体。"""
    depth, k = 0, start
    while k < len(text):
        if text[k] == "{":
            depth += 1
        elif text[k] == "}":
            depth -= 1
            if depth == 0:
                return text[start + 1 : k]
        k += 1
    raise AssertionError(f"花括号不闭合（自 {start} 起）——模板写坏了，先修结构再谈守卫")


def _server_blocks(text: str) -> list[tuple[str, str]]:
    """返回 `[(server_name 首值, 块体)]`；80 端口那种单行 server 也按块体返回。"""
    out: list[tuple[str, str]] = []
    i = 0
    while True:
        j = text.find("server {", i)
        if j < 0:
            return out
        brace = text.index("{", j)
        body = _brace_block(text, brace)
        m = re.search(r"^\s*server_name\s+([^;]+);", body, re.M)
        name = m.group(1).split()[0] if m else "<unnamed>"
        out.append((name, body))
        i = brace + 1


def _proxy_locations(body: str) -> list[tuple[str, str]]:
    """返回该 server 块内**含 proxy_pass** 的 location `[(名字, 块体)]`（嵌套的 return 块自然被排除）。"""
    out: list[tuple[str, str]] = []
    i = 0
    while True:
        j = body.find("location ", i)
        if j < 0:
            return out
        brace = body.index("{", j)
        block = _brace_block(body, brace)
        if "proxy_pass" in block:
            name = body[j + len("location ") : brace].strip()
            out.append((name, block))
        i = brace + 1


def _gzip_segment(body: str) -> str:
    """取 server 块内的 gzip 指令整段（多行 `gzip_types` 连其续行一并收，压掉行首缩进）。"""
    lines: list[str] = []
    in_types = False
    for raw in body.splitlines():
        s = raw.strip()
        if s.startswith("gzip"):
            lines.append(s)
            in_types = s.startswith("gzip_types") and not s.endswith(";")
        elif in_types:
            lines.append(s)
            if s.endswith(";"):
                in_types = False
    return "\n".join(lines)


def _is_static_443(body: str) -> bool:
    """该 server 块＝443 且服务 admin-web 静态根。

    认 root 而不是认域名的理由＝「有没有静态根」才是 gzip 的判据本体；写死域名清单的话，
    将来新增一枚同源入口（例如再挂一枚裸域 443）不会触发本判据＝①b 白升。
    """
    return bool(
        re.search(r"^\s*listen\s+443\b", body, re.M)
        and re.search(r"^\s*root\s+\S*admin-web\s*;", body, re.M)
    )


def _static_443_names(text: str) -> list[str]:
    """文件内所有静态 443 块的 server_name 首值（名册绊线用）。"""
    return [name for name, body in _server_blocks(text) if _is_static_443(body)]


def _missing_gzip_in_static_443(pairs: list[tuple[str, str]]) -> list[str]:
    """①b 的执法面：静态 443 块里哪几枚没有 gzip 段。"""
    bad: list[str] = []
    for src, text in pairs:
        for name, body in _server_blocks(text):
            if _is_static_443(body) and not _gzip_segment(body):
                bad.append(f"{os.path.basename(src)}#{name}（服务 admin-web 静态根的 443 块没有 gzip）")
    return bad


def _keepalive_violations(text: str) -> list[str]:
    """反代腿的违例清单：②硬编码地址 ＋ ③keepalive 两行缺一即记名。"""
    bad: list[str] = []
    for name, body in _server_blocks(text):
        for loc, block in _proxy_locations(body):
            tag = f"{name}{loc}"
            if "127.0.0.1:3333" in block:
                bad.append(f"{tag}：proxy_pass 仍手写 127.0.0.1:3333（该指 upstream node_api）")
            if "proxy_pass http://node_api" not in block:
                bad.append(f"{tag}：proxy_pass 未指 upstream node_api")
            for token in ("proxy_http_version 1.1", 'proxy_set_header Connection "";'):
                if token not in block:
                    bad.append(f"{tag}：缺 {token}＝上游连接不复用")
    return bad


def _directives_only(text: str) -> str:
    """只留指令面（丢掉整行注释）——注释里提到某个指令名是说明，不算配置在场。"""
    return "\n".join(ln for ln in text.splitlines() if not ln.strip().startswith("#"))


# --------------------------------------------------------------------------
# ⓪ 两件都在场（Q-新5 的失效形态＝IP 那份根本不在仓内，闸与守卫都够不着）

def test_ip_proxy_template_is_in_the_repo():
    assert os.path.isfile(IP_PROXY), (
        "scripts/ip-proxy.conf 不见了＝现网 /etc/nginx/conf.d/ip-proxy.conf 又回到「仓外件」形态："
        "对账闸看不见它，本守卫的跨块判据也管不到它（2026-10-15 体检 Q-新5 裁甲档把它纳入）"
    )
    audit = _read(os.path.join(ROOT, "scripts", "deploy-ecs.sh"))
    assert '"scripts/ip-proxy.conf|ip-proxy.conf"' in audit, (
        "模板在pairs 里没有＝nginx-audit 永远不比对它，纳入治理面只是把文件抄进仓而已"
    )


# --------------------------------------------------------------------------
# ① gzip 档位逐字同（跨两件）

def test_gzip_segments_are_identical_across_domains():
    gzipped = [
        (f"{src}#{n}", _gzip_segment(b))
        for src, text in _texts()
        for n, b in _server_blocks(text)
        if _gzip_segment(b)
    ]
    names = sorted(n.split("#", 1)[1] for n, _ in gzipped)
    assert names == GZIP_SERVERS, f"开 gzip 的块应为 default＋admin＋api＋IP 直连四处，实测 {names}"
    segs = {s for _, s in gzipped}
    assert len(segs) == 1, "gzip 档位在不同块之间漂移＝那个块的响应裸传而配置读起来像全站已压"
    for token in ("gzip on;", "gzip_vary on;", "gzip_min_length 1024;", "gzip_comp_level 5;", "application/json"):
        assert token in gzipped[0][1], f"gzip 段缺 {token}"


def test_static_443_blocks_all_have_gzip():
    """①b（Q-新3 甲）：凡服务 admin-web 静态根的 443 块必须有 gzip，且名册＝在册那两枚。"""
    names = sorted(n for _, text in _texts() for n in _static_443_names(text))
    assert names == STATIC_443_SERVERS, (
        f"静态 443 块名册漂移（应为 {STATIC_443_SERVERS}，实测 {names}）"
        "＝新增/下线了一枚服务 admin-web 静态根的入口，gzip 判据面要跟着看"
    )
    bad = _missing_gzip_in_static_443(_texts())
    assert bad == [], "静态根 443 块缺 gzip：\n  " + "\n  ".join(bad)


def test_gzip_types_excludes_images():
    """图片不在 gzip_types 内＝凭证原图/照片不经 nginx 二次压缩（压了是负收益，见体检档 §3.3）。"""
    for _, text in _texts():
        for name, body in _server_blocks(text):
            if not _gzip_segment(body):
                continue
            for mime in ("image/jpeg", "image/png", "image/webp"):
                assert mime not in _gzip_segment(body), f"{name} 的 gzip_types 混进 {mime}"


# --------------------------------------------------------------------------
# ②③ 反代腿统一走 upstream ＋ keepalive 成对（跨两件）

def test_every_proxy_location_uses_upstream_with_keepalive():
    v: list[str] = []
    for _, text in _texts():
        v += _keepalive_violations(text)
    assert v == [], "反代腿不合规：\n  " + "\n  ".join(v)


def test_upstream_block_declares_keepalive():
    text = _text()
    m = re.search(r"upstream\s+node_api\s*\{", text)
    assert m, "upstream node_api 不见了＝所有反代腿退回每请求新建连接"
    body = _brace_block(text, m.end() - 1)
    assert "server 127.0.0.1:3333;" in body
    assert re.search(r"keepalive\s+32\s*;", body), "upstream 缺 keepalive 32＝本守卫要钉的那条收益没了"


def test_proxy_location_count_is_twelve():
    """条数绊线：新增/删除一条反代腿必须连带看清单是否跟上（静默增减＝最容易漏配 keepalive 的地方）。"""
    total = 0
    for _, text in _texts():
        total += sum(len(_proxy_locations(b)) for _, b in _server_blocks(text))
    assert total == PROXY_LOCATION_TOTAL, (
        f"转 Node 的 location 应为 {PROXY_LOCATION_TOTAL} 条（ssl 三域 10：凭证 carve-out×3＋/api×2＋/health×2＋/__transmit×2＋api 域根×1；"
        f"ip-proxy 2：/api＋/health），实测 {total}"
    )


# --------------------------------------------------------------------------
# ⑤ upstream 跨件契约：声明只一份，引用者必须与声明件同场

def test_upstream_is_declared_exactly_once_across_templates():
    hits = [src for src, text in _texts() if re.search(r"^\s*upstream\s+node_api\s*\{", text, re.M)]
    assert len(hits) == 1, f"upstream node_api 被声明 {len(hits)} 次（{hits}）＝nginx -t 报 duplicate，整台 nginx 起不来"


def test_every_referencer_has_a_declarator_in_the_pair():
    declared = any(re.search(r"^\s*upstream\s+node_api\s*\{", t, re.M) for _, t in _texts())
    assert declared, "没有任何模板声明 upstream node_api＝引用它的件全部解析不到上游"
    for src, text in _texts():
        if "proxy_pass http://node_api" in text:
            assert declared, f"{src} 引用 node_api 却无声明件同场"


# --------------------------------------------------------------------------
# ④ 死配置归零（跨两件）

def test_gzip_static_is_dead_and_removed():
    for src, text in _texts():
        assert "gzip_static" not in _directives_only(text), (
            f"{src}：出包链不产 .gz，`gzip_static on` 是纯死配置（2026-10-15 体检建议⑧撤掉）；"
            "要恢复得先给 deploy 链加预压腿"
        )


# --------------------------------------------------------------------------
# ⑥ 守卫的守卫

def test_guard_catches_gzip_drift():
    """摘掉 ssl 那份的一处 gzip 段＝① 必须判「三处变两处」而不是照旧绿。"""
    text = _text()
    i = text.index("    gzip on;")
    cut = text[:i] + text[text.index("font/opentype image/svg+xml;", i) + len("font/opentype image/svg+xml;\n") :]
    gzipped = [
        (f"{src}#{n}", _gzip_segment(b))
        for src, t in [("ssl", cut), ("ip-proxy", _read(IP_PROXY))]
        for n, b in _server_blocks(t)
        if _gzip_segment(b)
    ]
    assert len(gzipped) == len(GZIP_SERVERS) - 1, f"摘掉一处后应少一枚，实测 {len(gzipped)}＝提取函数是空壳"
    assert sorted(n.split("#", 1)[1] for n, _ in gzipped) != GZIP_SERVERS


def test_guard_catches_static_443_without_gzip():
    """①b 的假守卫自证：摘掉某枚静态根 443 块的 gzip 段＝必须点名那一块（① 只比同档，看不见「整块没写」）。"""
    text = _text()
    i = text.index("    gzip on;")
    cut = text[:i] + text[text.index("font/opentype image/svg+xml;", i) + len("font/opentype image/svg+xml;\n") :]
    bad = _missing_gzip_in_static_443([("ssl", cut), ("ip-proxy", _read(IP_PROXY))])
    assert len(bad) == 1 and "example.com" in bad[0], f"摘掉 default 静态根的 gzip 应点名 example.com，实测：{bad}"


def test_guard_catches_missing_keepalive_pair():
    """摘掉一处 `proxy_http_version 1.1`＝③ 必须点名那一块。"""
    text = _text()
    broken = text.replace("        proxy_http_version 1.1;\n", "", 1)
    assert broken != text, "夹具前提＝模板里确有 proxy_http_version 行可摘"
    v = _keepalive_violations(broken)
    assert len(v) == 1, f"摘掉一行只该报一处，实测 {len(v)}：{v}"
    assert "proxy_http_version 1.1" in v[0], v[0]


def test_guard_catches_ip_proxy_missing_keepalive():
    """同族判据对**新纳入的那件**同样执法：摘掉 ip-proxy 的一行 keepalive 必须报出来。"""
    text = _read(IP_PROXY)
    broken = text.replace('        proxy_set_header Connection "";\n', "", 1)
    assert broken != text, "夹具前提＝ip-proxy 里确有 Connection 清空行可摘"
    v = _keepalive_violations(broken)
    assert len(v) == 1 and v[0].startswith("_/"), f"应点名 IP 直连块（server_name _）的某一条腿，实测：{v}"


def test_guard_catches_hardcoded_backend():
    """把一处 proxy_pass 改回裸地址＝② 必须报出该块。"""
    text = _text()
    broken = text.replace("proxy_pass http://node_api;", "proxy_pass http://127.0.0.1:3333;", 1)
    assert broken != text, "夹具前提＝模板里确有 upstream 形可改"
    v = _keepalive_violations(broken)
    assert len(v) == 2 and any("手写 127.0.0.1:3333" in x for x in v), (
        f"裸地址那一处应报「手写」＋「未指 upstream」两条，实测：{v}"
    )


def test_guard_catches_duplicate_upstream_declaration():
    """把声明件的那段 upstream 抄进 ip-proxy＝⑤ 必须判 duplicate（真跑 `nginx -t` 会整机起不来）。"""
    ssl_text = _text()
    m = re.search(r"upstream\s+node_api\s*\{[^}]*\}", ssl_text)
    assert m, "夹具前提＝ssl 模板里确有 upstream 段可抄"
    broken = _read(IP_PROXY).replace("server {\n    listen 80 default_server;", m.group(0) + "\nserver {\n    listen 80 default_server;", 1)
    assert broken != _read(IP_PROXY), "夹具前提＝ip-proxy 顶部确有插入点"
    hits = sum(1 for t in (broken, ssl_text) if re.search(r"^\s*upstream\s+node_api\s*\{", t, re.M))
    assert hits == 2, f"抄一份后应实测到两处声明（夹具失真），实测 {hits}"
