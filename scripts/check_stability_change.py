#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""稳定性分层守卫 CLI（2026-08-26 建）。

设计：docs/architecture/稳定性分层治理.md（已拍板 2026-08-26）。
用途：pre-commit（--mode=precommit）、commit-msg（--mode=commitmsg）与
      review-diff（--mode=review-diff，冻结层拦截后自动 QA 审查消费）共用入口。

分层判定与结构校验全部委托 scripts/lib/stability_common.py（逻辑单点，
pre-commit / commit-msg / pytest 三方复用，防空壳）。

用法：
  python scripts/check_stability_change.py --mode=precommit
  python scripts/check_stability_change.py --mode=commitmsg <msg_file>
  python scripts/check_stability_change.py --mode=review-diff   # 冻结层命中清单 + diff 统计（stdout JSON，纯信息不拦截）

退出码：0 = 通过；1 = 违规（fail-closed）；2 = 用法错误。
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from lib import stability_common  # noqa: E402


def main(argv: list = None) -> int:
    """委托 stability_common.main()（唯一判定实现）。"""
    return stability_common.main(argv)


if __name__ == "__main__":
    sys.exit(main())
