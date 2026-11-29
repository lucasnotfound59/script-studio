import shutil
import subprocess
import sys
from pathlib import Path

from conftest import write_text

REPO = Path(__file__).resolve().parent.parent
SCRIPT = REPO / "template" / "_工具" / "脚本" / "studio.py"


def run(project, *args, script=SCRIPT, root=True):
    cmd = [sys.executable, str(script)]
    if root:
        cmd += ["--root", str(project)]
    return subprocess.run(
        cmd + list(args), capture_output=True, text=True, encoding="utf-8", cwd=str(project),
    )


def acceptance_token(project):
    result = run(project, "prepare-finish")
    assert result.returncode == 0, result.stderr
    return result.stdout.split("完成凭据：")[-1].strip()


def test_status_cli(project):
    r = run(project, "status")
    assert r.returncode == 0
    assert "2-4" in r.stdout


def test_pack_cli_writes_file(project):
    r = run(project, "pack", "4")
    assert r.returncode == 0
    assert (project / "写作包" / "第004集.md").is_file()
    assert "写作包/第004集.md" in r.stdout


def test_pack_cli_error_exit2(project):
    r = run(project, "pack", "9")
    assert r.returncode == 2
    assert r.stderr.startswith("错误：")
    assert "Traceback" not in r.stderr


def test_check_style_cli_exit_codes(project):
    assert run(project, "check-style", "3").returncode == 0
    write_text(project, "正文/第004集.md", "【校验:TXT004-r1】\n4-1 日 内 警局\n△关门。\n")
    r = run(project, "check-style", "4")
    assert r.returncode == 1
    assert "对白占比" in r.stdout


def test_check_receipt_cli_exit_codes(project):
    r = run(project, "check-receipt", "3")
    assert r.returncode == 1
    assert "未找到写作包" in r.stdout and "Traceback" not in r.stderr


def test_check_changes_cli_is_informational(project):
    r = run(project, "check-changes", "--dry-run")
    assert r.returncode == 0
    assert "新文件：人物/李华.md" in r.stdout


def test_init_episodes_rejects_bad_count(project):
    write_text(project, "设定/项目配置.md", "【校验:CONFIG-r1】\n- 集数：很多\n")
    r = run(project, "init-episodes")
    assert r.returncode == 2
    assert r.stderr.startswith("错误：")


def test_claim_and_finish_cli(project):
    r = run(project, "claim", "2-4")
    assert r.returncode == 0, r.stderr
    r = run(project, "finish", "2-4", "--next", "写第5集", "--accept", acceptance_token(project))
    assert r.returncode == 0, r.stderr
    assert run(project, "claim", "9-9").returncode == 2


def test_default_root_is_project(project):
    dest = project / "_工具" / "脚本"
    shutil.copytree(REPO / "template" / "_工具" / "脚本", dest, ignore=shutil.ignore_patterns("__pycache__"))
    r = run(project, "status", script=dest / "studio.py", root=False)
    assert r.returncode == 0
    assert "2-4" in r.stdout


def test_finish_records_the_accepted_baseline(project):
    assert run(project, "check-changes").returncode == 0
    assert run(project, "claim", "2-4").returncode == 0
    rel = "正文/第004集.md"
    write_text(project, rel, "【校验:TXT004-r1】\n4-1 日 内 警局\n李华：知道了。\n")
    assert run(project, "finish", "2-4", "--next", "继续", "--accept", acceptance_token(project)).returncode == 0
    with (project / rel).open("a", encoding="utf-8") as file:
        file.write("张明：等一下。\n")
    report = run(project, "check-changes")
    assert f"建议按回改流程处理：{rel}" in report.stdout


def test_invalid_unicode_digit_config_reports_data_error(project):
    write_text(project, "设定/项目配置.md", "【校验:CONFIG-r1】\n- 集数：²\n")
    result = run(project, "init-episodes")
    assert result.returncode == 2 and "正整数" in result.stderr
    assert "Traceback" not in result.stderr


def test_pack_reports_destination_io_error(project):
    (project / "写作包").write_text("同名文件占用了目录位置", encoding="utf-8")
    result = run(project, "pack", "4")
    assert result.returncode == 2
    assert "写作包" in result.stderr and "Traceback" not in result.stderr
    assert str(project) not in result.stderr


def test_failed_finish_leaves_hand_edits_for_recovery(project):
    assert run(project, "check-changes").returncode == 0
    draft = project / "正文/第003集.md"
    with draft.open("a", encoding="utf-8") as file:
        file.write("李华：我改了这一句。\n")
    assert run(project, "finish", "2-4", "--next", "继续").returncode == 2
    report = run(project, "check-changes", "--dry-run")
    assert "手动修改：正文/第003集.md" in report.stdout


def test_episode_receipt_lifecycle_across_conversations(project):
    # Each CLI call is a fresh process. Start the pack before the first draft exists.
    assert run(project, "pack", "4").returncode == 0
    write_text(project, "分集大纲/第004集_分场.md", "【校验:SCENE004-r1】\n4-1 日 内 警局\n")
    scene_token = run(project, "scene-info", "4").stdout.strip()
    assert run(project, "confirm-scene", "4", "--accept", scene_token).returncode == 0
    info = run(project, "receipt-info", "4")
    assert info.returncode == 0, info.stderr
    block = f"【本集读取回执】\n{info.stdout.strip()}\n本集必须遵守的3条约束：按大纲、用人物口吻、保持场景衔接\n【回执结束】"
    body = "4-1 日 内 警局\n李华：明天我再来一次。\n"
    write_text(project, "正文/第004集.md", f"【校验:TXT004-r1】\n{block}\n{body}")
    fresh = run(project, "check-receipt", "4")
    assert fresh.returncode == 0, fresh.stdout
    write_text(project, "正文/第004集.md", f"【校验:TXT004-r2】\n{body}")
    review = project / "审稿/第004集.md"
    review.parent.mkdir(exist_ok=True)
    review.write_text(f"## 编剧验收\n- 编剧已验收（2026-11-29）\n## 读取回执\n{block}\n", encoding="utf-8")
    seal = run(project, "receipt-info", "4", "--archive")
    assert seal.returncode == 0, seal.stderr
    review.write_text(review.read_text(encoding="utf-8").replace("## 读取回执", seal.stdout.strip()+"\n## 读取回执"), encoding="utf-8")
    write_text(project, "前情/全剧前情.md", "【校验:PREV-r4】\n第4集在警局相遇。\n")
    archived = run(project, "check-receipt", "4", "--archived")
    assert archived.returncode == 0, archived.stdout
    with (project / "正文/第004集.md").open("a", encoding="utf-8") as file:
        file.write("李华：临时改词。\n")
    assert run(project, "check-receipt", "4", "--archived").returncode == 1


def test_changes_between_preview_and_finish_require_another_confirmation(project):
    assert run(project, "check-changes").returncode == 0
    assert run(project, "claim", "2-4").returncode == 0
    rel = "正文/第003集.md"
    draft = project / rel
    write_text(project, rel, draft.read_text(encoding="utf-8").replace("TXT003-r1", "TXT003-r2"))
    token = acceptance_token(project)
    with draft.open("a", encoding="utf-8") as file:
        file.write("李华：这是确认之后的修改。\n")
    for _ in range(2):
        rejected = run(project, "finish", "2-4", "--next", "继续", "--accept", token)
        assert rejected.returncode == 2, rejected.stdout
    assert "进行中：2-4" in run(project, "status").stdout
    assert run(project, "finish", "2-4", "--next", "继续", "--accept", acceptance_token(project)).returncode == 0


def test_scene_confirm_compares_the_version_shown_to_writer(project):
    rel = "分集大纲/第004集_分场.md"
    write_text(project, rel, "【校验:SCENE004-r1】\n4-1 初遇\n")
    shown = run(project, "scene-info", "4")
    assert shown.returncode == 0
    token = shown.stdout.strip()
    write_text(project, rel, "【校验:SCENE004-r1】\n4-1 告别\n")
    rejected = run(project, "confirm-scene", "4", "--accept", token)
    assert rejected.returncode == 2 and "变动" in rejected.stderr
    assert not (project / "审稿/分场确认/第004集.md").exists()


def test_finish_without_reviewed_token_cannot_accept_an_existing_baseline(project):
    assert run(project, "claim", "2-4").returncode == 0
    assert run(project, "check-changes").returncode == 0
    attempt = run(project, "finish", "2-4", "--next", "继续")
    assert attempt.returncode == 2 and "prepare-finish" in attempt.stderr
    assert "进行中：2-4" in run(project, "status").stdout
