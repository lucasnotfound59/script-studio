import pytest

from conftest import write_text
from studio_core.fmt import classify, load_format, script_body, split_scenes
from studio_core.mdtools import StudioError, read_text
from studio_core.project import Project
from studio_core.style import check_style


def test_sample_episode_passes(project):
    r = check_style(Project(project), 3)
    assert r.ok and r.dialogue_ratio >= 0.70


def test_low_dialogue_ratio_fails(project):
    write_text(project, "正文/第004集.md", "【校验:TXT004-r1】\n4-1 日 内 警局\n△" + "长描写" * 50 + "\n李华：嗯。\n")
    r = check_style(Project(project), 4)
    assert not r.ok and any("对白占比" in v for v in r.violations)


def test_three_action_lines_fail(project):
    write_text(project, "正文/第004集.md", "【校验:TXT004-r1】\n4-1 日 内 警局\n△一\n△二\n△三\n" + "李华：台词很长很长很长很长。\n" * 10)
    r = check_style(Project(project), 4)
    assert any("4-1" in v and "3" in v for v in r.violations)


def test_content_before_first_scene_fails(project):
    write_text(project, "正文/第004集.md", "【校验:TXT004-r1】\n李华：开场白。\n4-1 日 内 警局\n李华：好。\n")
    assert any("场景头" in v for v in check_style(Project(project), 4).violations)


def test_receipt_block_ignored(project):
    body = script_body("【校验:TXT004-r1】\n【本集读取回执】\n校验码：X\n【回执结束】\n4-1 日 内 警局\n")
    assert body.strip() == "4-1 日 内 警局"


def test_split_scenes_last_scene(project):
    pr = Project(project)
    scenes = split_scenes(read_text(pr.ep_path("text", 3)), load_format(pr))
    assert scenes[-1].startswith("3-2 夜 外 码头") and len(scenes) == 2


def test_classify_order(project):
    fmt = load_format(Project(project))
    assert classify("3-1 日 内 警局", fmt) == "scene"
    assert classify("人物：李华、张明", fmt) == "cast"
    assert classify("△走进来", fmt) == "action"
    assert classify("李华：你好", fmt) == "dialogue"
    assert classify("没有冒号的一行", fmt) == "other"
    assert classify("   ", fmt) == "blank"


def test_load_format_missing_key_raises(project):
    write_text(project, "文风/格式.md", "【校验:FORMAT-r1】\n- 场景头：`^\\d+-\\d+ `\n")
    with pytest.raises(StudioError, match="人物行"):
        load_format(Project(project))


def test_missing_episode_raises(project):
    with pytest.raises(StudioError, match="第009集"):
        check_style(Project(project), 9)


@pytest.mark.parametrize("old,new,problem", [
    ("## 硬规则", "## 文风硬规则", "## 硬规则"),
    ("## 硬规则", "## 硬规则\n## 硬规则", "重复"),
    ("- 对白占比下限：70%", "", "对白占比下限"),
    ("- 单段动作最多行数：2", "", "单段动作最多行数"),
    ("- 每场必须有场景头：是", "", "每场必须有场景头"),
    ("70%", "100.01%", "对白占比下限"),
    ("70%", "-1%", "对白占比下限"),
    ("70%", "70", "对白占比下限"),
    ("：2", "：-1", "单段动作最多行数"),
    ("：2", "：1.5", "单段动作最多行数"),
    ("：是", "：随意", "每场必须有场景头"),
    ("：是", "：", "每场必须有场景头"),
    ("：是", "：是\n- 每场必须有场景头：否", "重复"),
])
def test_invalid_hard_rules_name_file_and_problem(project, old, new, problem):
    path = project / "文风/规范.md"
    write_text(project, "文风/规范.md", read_text(path).replace(old, new))
    with pytest.raises(StudioError) as error:
        check_style(Project(project), 3)
    assert "文风/规范.md" in str(error.value) and problem in str(error.value)


def test_explicit_zero_limits_and_optional_scene_head(project):
    rel = "文风/规范.md"
    rules = read_text(project / rel).replace("70%", "0%").replace("：2", "：0").replace("：是", "：否")
    write_text(project, rel, rules)
    write_text(project, "正文/第004集.md", "△推门。")
    report = check_style(Project(project), 4)
    assert report.dialogue_ratio == 0
    assert len(report.violations) == 1 and "超过上限 0 行" in report.violations[0]
    write_text(project, "正文/第004集.md", "李华：进来。")
    assert check_style(Project(project), 4).ok


@pytest.mark.parametrize("body,problem", [
    ("\n \t", "正文为空"),
    ("【本集读取回执】\n校验码：甲\n【回执结束】", "正文为空"),
    ("4-1 日 内 警局\n人物：李华", "台词"),
    ("一段无法识别的正文", "台词"),
    ("4-1 日 内 警局\n李华：  \n△", "台词"),
])
def test_unmeasurable_body_has_no_ratio(project, body, problem):
    write_text(project, "正文/第004集.md", "【校验:TXT004-r1】\n" + body)
    with pytest.raises(StudioError) as error:
        check_style(Project(project), 4)
    message = str(error.value)
    assert "正文/第004集.md" in message and problem in message
    assert "%" not in message


@pytest.mark.parametrize("markers,problem", [
    ("【本集读取回执】\n说明：把【回执结束】抄在这里", "缺少"),
    ("【回执结束】", "开始"),
    ("【本集读取回执】\n【本集读取回执】\n【回执结束】", "重复"),
    ("【本集读取回执】\n【回执结束】\n【本集读取回执】\n【回执结束】", "重复"),
    ("【本集读取回执】\n【回执结束】\n【回执结束】", "重复"),
])
def test_broken_receipt_stops_style_check(project, markers, problem):
    write_text(project, "正文/第004集.md", "【校验:TXT004-r1】\n" + markers + "\n4-1 日 内 警局\n△推门。")
    with pytest.raises(StudioError) as error:
        check_style(Project(project), 4)
    assert "正文/第004集.md" in str(error.value) and problem in str(error.value)


def test_only_standalone_markers_delimit_receipt():
    body = "4-1 日 内 警局\n李华：原文是【本集读取回执】。\n△推门。\n张明：还有【回执结束】。"
    receipt = "  【本集读取回执】 \n说明：见【回执结束】。\n校验码：甲\n 【回执结束】 "
    assert script_body("【校验:TXT004-r1】\n" + receipt + "\n" + body) == body


def test_close_ratio_violation_preserves_configured_floor(project):
    rel = "文风/规范.md"
    write_text(project, rel, read_text(project / rel).replace("70%", "50.001%"))
    write_text(project, "正文/第004集.md", "4-1 日 内 警局\n甲：嗯\n△抬头")
    report = check_style(Project(project), 4)
    assert report.dialogue_ratio == 0.5
    assert len(report.violations) == 1 and "50.001%" in report.violations[0]


@pytest.mark.parametrize("rule,line", [
    (r"^>.+$", ">注意："),
    (r"^对白\|", "对白|快看"),
    (r"^\s+>.+$", "\t>注意：\u200b"),
    (r"^对白\|.+$", "对白|注意："),
    (r"^对白\|", "对白|注意："),
    (r"^>[A-Z]+$", ">GO"),
    (r"^[^：]+：.+$", "李华：嗯。"),
    (r"^[^：]+：.+$", "李华：请记住：快走。"),
    (r"^〔(?P<text>.*?)〕（旁白）$", "〔注意：〕（旁白）"),
])
def test_custom_dialogue_line_can_be_measured_in_full(project, rule, line):
    rel = "文风/格式.md"
    write_text(project, rel, read_text(project / rel).replace(r"^[^\s△：:]{1,12}[：:]", rule))
    write_text(project, "正文/第004集.md", "4-1 日 内 警局\n" + line)
    report = check_style(Project(project), 4)
    assert report.ok and report.dialogue_ratio == 1


@pytest.mark.parametrize("rule,line", [
    (r"^对白\|", "对白|"),
    (r"^对白\|", "对白| \u200b"),
    (r"^>.+$", ">   "),
    (r"^>.+$", ">\u200b"),
    (r"^对白\|旁白", "对白|旁白"),
    (r"^对白\|旁白$", "对白|旁白"),
    (r"^〔(?P<text>.*?)〕（旁白）$", "〔 \u200b〕（旁白）"),
    (r"^〔(?P<text>.*?)〕$", "〔〕"),
])
def test_custom_markers_without_words_contribute_no_dialogue(project, rule, line):
    rel = "文风/格式.md"
    write_text(project, rel, read_text(project / rel).replace(r"^[^\s△：:]{1,12}[：:]", rule))
    script = "4-1 日 内 警局\n" + line
    write_text(project, "正文/第004集.md", script)
    with pytest.raises(StudioError, match="无法计算对白占比"):
        check_style(Project(project), 4)

    write_text(project, "正文/第004集.md", script + "\n△抬手。")
    report = check_style(Project(project), 4)
    assert not report.ok and report.dialogue_ratio == 0


@pytest.mark.parametrize("delimiter,line", [
    ("[:：]", "李华："),
    ("[：:]", "李华：\u200b"),
    ("[:：]", "李华:\t\u200b "),
])
def test_speaker_label_without_visible_dialogue(project, delimiter, line):
    rel = "文风/格式.md"
    write_text(project, rel, read_text(project / rel).replace("[：:]", delimiter))
    script = "4-1 日 内 警局\n" + line
    write_text(project, "正文/第004集.md", script)
    with pytest.raises(StudioError, match="没有可统计的台词或动作内容"):
        check_style(Project(project), 4)

    write_text(project, "正文/第004集.md", script + "\n△抬手。")
    report = check_style(Project(project), 4)
    assert not report.ok and report.dialogue_ratio == 0


def test_zero_width_space_does_not_hide_or_inflate_visible_words(project):
    script = "4-1 日 内 警局\n甲：\u200b嗯\n△抬头"
    write_text(project, "正文/第004集.md", script)
    assert check_style(Project(project), 4).dialogue_ratio == 0.5


@pytest.mark.parametrize("rule,line", [
    (r"^对白\|[^：]+：.*$", "对白|李华："),
    (r"^对白\|[^：]+：.*$", "对白|李华：走吧。\n△关门。"),
    (r"^对白\|(?:[^：]+：)?.*$", "对白|李华："),
    (r"^>[^：]+：.*$", ">李华："),
])
def test_compound_full_line_needs_an_explicit_text_field(project, rule, line):
    rel = "文风/格式.md"
    write_text(project, rel, read_text(project / rel).replace(r"^[^\s△：:]{1,12}[：:]", rule))
    write_text(project, "正文/第004集.md", "4-1 日 内 警局\n" + line)
    with pytest.raises(StudioError) as error:
        check_style(Project(project), 4)
    message = str(error.value)
    assert rel in message and "台词行" in message and "分隔符" in message
    assert r"^对白\|[^：]+：(?P<text>.*)$" in message


@pytest.mark.parametrize("rule", [r"^对白\|[^：]+：", r"^对白\|[^：]+：(?P<text>.*)$"])
def test_compound_dialogue_counts_only_lines_with_spoken_words(project, rule):
    rel = "文风/格式.md"
    write_text(project, rel, read_text(project / rel).replace(r"^[^\s△：:]{1,12}[：:]", rule))
    script = "4-1 日 内 警局\n△关门。\n对白|李华："
    write_text(project, "正文/第004集.md", script)
    assert check_style(Project(project), 4).dialogue_ratio == 0
    write_text(project, "正文/第004集.md", script + "走吧。")
    assert check_style(Project(project), 4).dialogue_ratio > 0
