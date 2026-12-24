from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

import template_outline

REPO_ROOT = Path(__file__).resolve().parent.parent.parent
GONMUN_TEMPLATE = REPO_ROOT / "templates" / "gonmun.hwpx"
NO_OUTLINE_FIXTURE = REPO_ROOT / "testdata" / "mapper-no-outline.hwpx"
SLOTLESS_FIXTURE = REPO_ROOT / "testdata" / "mapper-slotless-heading.hwpx"


def test_reports_only_the_body_sections_before_the_attachment_table():
    outline = template_outline.build_outline(GONMUN_TEMPLATE)

    assert outline["mode"] == "sections"
    assert outline["title"] == "OOO 신사업 보고서"
    assert [section["heading"] for section in outline["sections"]] == [
        "개요 or 목적",
        "추진방안 or 본문",
        "실행방안",
        "사업예산",
        "기타사항 or 협조사항",
    ]
    assert [section["bodySlots"] for section in outline["sections"]] == [2, 3, 3, 3, 4]
    headings = {section["heading"] for section in outline["sections"]}
    assert "붙임" not in headings
    assert "사업 추진일정" not in headings


def test_keeps_zero_slot_headings_before_the_table():
    """표 밖 0-슬롯 제목은 문단을 삽입해 채우는 정상 양식이므로 자르지 않는다."""
    outline = template_outline.build_outline(SLOTLESS_FIXTURE)

    assert outline["mode"] == "sections"
    assert [section["bodySlots"] for section in outline["sections"][:2]] == [0, 0]
    assert len(outline["sections"]) == 5


def test_falls_back_to_append_when_no_heading_style_exists():
    outline = template_outline.build_outline(NO_OUTLINE_FIXTURE)

    assert outline["mode"] == "append"
    assert outline["title"] == "OOO 신사업 보고서"
    assert outline["sections"] == []


def test_cli_reports_unreadable_input_as_structured_error(tmp_path):
    broken = tmp_path / "broken.hwpx"
    broken.write_bytes(b"not-a-zip")

    result = subprocess.run(
        [sys.executable, str(REPO_ROOT / "scripts" / "template_outline.py"), str(broken)],
        capture_output=True,
        text=True,
        cwd=REPO_ROOT / "scripts",
        check=False,
    )

    assert result.returncode == 2
    payload = json.loads(result.stdout)
    assert set(payload) == {"error"}
    assert payload["error"]
