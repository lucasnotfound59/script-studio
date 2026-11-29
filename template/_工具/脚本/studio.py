"""剧本工作台命令行入口：python3 _工具/脚本/studio.py [--root DIR] <子命令>。"""
from __future__ import annotations

import argparse
import sys
from datetime import datetime
from pathlib import Path
from typing import List, Optional

sys.path.insert(0, str(Path(__file__).resolve().parent))

from studio_core import StudioError
from studio_core.changes import accept_changes, check_changes, preview_acceptance
from studio_core.fsops import atomic_write
from studio_core.pack import build_pack, history_info
from studio_core.project import Project
from studio_core.queue import (
    add_episode_tasks, claim, finish, load_queue, next_task,
)
from studio_core.receipt import check_receipt, receipt_info
from studio_core.scene_approval import confirm_scene, scene_info
from studio_core.style import check_style

DEFAULT_ROOT = Path(__file__).resolve().parents[2]


def cmd_status(project: Project, args: argparse.Namespace) -> int:
    tasks = load_queue(project)
    result = next_task(tasks, args.task)
    if result.task is not None:
        print(f"下一个任务：{result.task.id} {result.task.name}")
    elif args.task is not None:
        reason = "、".join(result.blocked_by) if result.blocked_by else "任务正在进行或状态不允许认领"
        print(f"任务 {args.task} 现在不能开始：{reason}")
    else:
        print("没有可以开始的任务")
    for task in result.in_progress:
        print(f"进行中：{task.id} {task.name}（{task.status}）")
    return 0


def cmd_claim(project: Project, args: argparse.Namespace) -> int:
    task = claim(project, args.task, datetime.now())
    print(f"已认领：{task.id} {task.name}（{task.status}）")
    return 0


def cmd_finish(project: Project, args: argparse.Namespace) -> int:
    task = finish(project, args.task, args.next, before_finish=lambda: accept_changes(project, args.accept))
    print(f"已完成：{task.id} {task.name}")
    return 0


def cmd_prepare_finish(project: Project, args: argparse.Namespace) -> int:
    changes, token = preview_acceptance(project)
    for change in changes:
        print(f"{change.kind}：{change.rel}")
    print(f"完成凭据：{token}")
    return 0


def cmd_init_episodes(project: Project, args: argparse.Namespace) -> int:
    config = project.config()
    raw = config.get("集数", "").strip()
    try:
        count = int(raw) if raw.isdecimal() else 0
    except ValueError:
        count = 0
    if count < 1:
        raise StudioError("项目配置里的「集数」必须是正整数，请填写有效集数")
    strict = config.get("严格模式", "").strip() == "开"
    added = add_episode_tasks(project, count, strict=strict)
    print(f"已追加 {added} 个任务（严格模式：{'开' if strict else '关'}）")
    return 0


def cmd_pack(project: Project, args: argparse.Namespace) -> int:
    result = build_pack(project, args.ep)
    path = project.ep_path("pack", args.ep)
    path.parent.mkdir(parents=True, exist_ok=True)
    atomic_write(path, result.text.encode("utf-8"))
    print(path.relative_to(project.root).as_posix())
    for warning in result.warnings:
        print(f"警告：{warning}")
    return 0


def cmd_check_style(project: Project, args: argparse.Namespace) -> int:
    report = check_style(project, args.ep)
    print(f"对白占比：{report.dialogue_ratio:.2%}")
    for violation in report.violations:
        print(f"违规：{violation}")
    return 0 if report.ok else 1


def cmd_check_receipt(project: Project, args: argparse.Namespace) -> int:
    report = check_receipt(project, args.ep, archived=args.archived)
    if report.ok:
        print("回执核对通过")
    for problem in report.problems:
        print(f"问题：{problem}")
    return 0 if report.ok else 1


def cmd_receipt_info(project: Project, args: argparse.Namespace) -> int:
    print(receipt_info(project, args.ep, archive=args.archive))
    return 0


def cmd_scene_info(project: Project, args: argparse.Namespace) -> int:
    print(scene_info(project, args.ep))
    return 0


def cmd_history_info(project: Project, args: argparse.Namespace) -> int:
    print(history_info(project, args.ep))
    return 0


def cmd_confirm_scene(project: Project, args: argparse.Namespace) -> int:
    confirm_scene(project, args.ep, args.accept)
    print("已保存本集确认的分场表")
    return 0


def cmd_check_changes(project: Project, args: argparse.Namespace) -> int:
    changes = check_changes(project, dry_run=args.dry_run)
    if not changes:
        print("没有发现改动")
    for change in changes:
        print(f"{change.kind}：{change.rel}")
        if change.needs_rework:
            print(f"建议按回改流程处理：{change.rel}")
    return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="studio.py", description="剧本工作台命令行")
    parser.add_argument("--root", type=Path, default=DEFAULT_ROOT, help="项目根目录")
    sub = parser.add_subparsers(dest="command", required=True)

    p = sub.add_parser("status", help="查看下一个任务和进行中的任务")
    p.add_argument("task", nargs="?", help="任务号（可选）")
    p.set_defaults(func=cmd_status)

    p = sub.add_parser("claim", help="认领任务")
    p.add_argument("task", help="任务号")
    p.set_defaults(func=cmd_claim)

    p = sub.add_parser("finish", help="标记任务完成并改写下一步")
    p.add_argument("task", help="任务号")
    p.add_argument("--next", required=True, help="下一步口令")
    p.add_argument("--accept", help="展示验收结果前 prepare-finish 给出的完成凭据")
    p.set_defaults(func=cmd_finish)

    p = sub.add_parser("prepare-finish", help="查看本次待验收文件并生成完成凭据")
    p.set_defaults(func=cmd_prepare_finish)

    p = sub.add_parser("init-episodes", help="按项目配置追加各集任务")
    p.set_defaults(func=cmd_init_episodes)

    for name, func, helptext in (
        ("pack", cmd_pack, "生成某一集的写作包"),
        ("check-style", cmd_check_style, "检查某一集的文风"),
        ("check-receipt", cmd_check_receipt, "核对某一集的读取回执"),
        ("scene-info", cmd_scene_info, "取得待确认分场表的指纹"),
        ("history-info", cmd_history_info, "核对截至指定集数的历史摘要依据"),
        ("confirm-scene", cmd_confirm_scene, "保存编剧刚确认的分场表"),
        ("receipt-info", cmd_receipt_info, "生成本集回执字段或验收凭据"),
    ):
        p = sub.add_parser(name, help=helptext)
        p.add_argument("ep", type=int, help="集号")
        if name == "check-receipt":
            p.add_argument("--archived", action="store_true", help="核对验收时归档的版本")
        elif name == "confirm-scene":
            p.add_argument("--accept", required=True, help="展示分场表前取得的指纹")
        elif name == "receipt-info":
            p.add_argument("--archive", action="store_true", help="校验定稿并输出归档凭据")
        p.set_defaults(func=func)

    p = sub.add_parser("check-changes", help="检查手动改动")
    p.add_argument("--dry-run", action="store_true", help="只看不记录")
    p.set_defaults(func=cmd_check_changes)
    return parser


def main(argv: Optional[List[str]] = None) -> int:
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8")
    args = build_parser().parse_args(argv)
    try:
        return args.func(Project(args.root), args)
    except StudioError as exc:
        print(f"错误：{exc}", file=sys.stderr)
        return 2
    except OSError as exc:
        name = Path(exc.filename).name if exc.filename else "项目文件"
        print(f"错误：无法读写「{name}」，请检查文件位置、访问权限和磁盘空间", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
