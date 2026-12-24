"""업로드한 HWPX 양식의 본문 구조(제목, 섹션 제목, 섹션별 본문 문단 수)를 읽는다.

빌더(build_hwpx.py)가 AI 섹션을 양식에 끼워 넣을 때 쓰는 분류기
(hwpx.sections.classify_template)를 그대로 호출한다. 그래서 여기서 보고한 섹션이
곧 빌더가 순서대로 채우는 자리다 — 생성 전에 사용자와 AI에게 같은 구조를 보여 준다.

docFields(회의 일시 등 항목/값 칸)는 생성 시점에만 알 수 있어 여기서는 반영하지
않는다. 제목 스타일 문단이 항목/값 칸 안에 있는 양식에서만 결과가 달라질 수 있다.

표 안의 제목 스타일 문단은 첨부 양식(샘플 표)의 라벨로 본다 — 그 지점부터는
AI 본문 섹션이 아니므로 목록을 자른다. 표 밖 제목이 하나도 없으면 append 로
폴백해 제목 아래에 섹션을 새로 넣는다.

출력(JSON, stdout):
  {"mode": "sections" | "append" | "unmappable", "title": str,
   "sections": [{"heading": str, "bodySlots": int}]}

- sections   : 채울 본문 섹션을 찾았다. AI 섹션 i 가 양식 섹션 i 를 채운다.
- append     : 제목 스타일 문단이 없다. 제목 아래에 섹션을 새로 추가한다.
- unmappable : 본문을 넣을 자리를 찾지 못했다.
"""
from __future__ import annotations

import argparse
import json
import sys
import tempfile
from pathlib import Path
from xml.etree import ElementTree as ET
from xml.parsers import expat
from zipfile import BadZipFile

from defusedxml.common import DefusedXmlException

from hwpx.eltree import ParentIndex
from hwpx.namespaces import HP, qn
from hwpx.paragraphs import _is_text_only_run
from hwpx.sections import classify_template, detect_heading_style_ids
from hwpx.template_sections import TemplateSectionLayoutError, load_template_sections
from office.hwpx_utils import unpack_hwpx

MAX_SECTIONS = 200
MAX_TEXT_CHARS = 200


def _direct_text(paragraph: ET.Element) -> str:
    """문단의 직접 텍스트 run 을 모두 이어 붙인다 (제목이 여러 run 으로 나뉜 경우)."""
    parts = [
        t.text or ""
        for run in paragraph.findall(qn("run", HP))
        if _is_text_only_run(run)
        for t in run.findall(qn("t", HP))
    ]
    return " ".join("".join(parts).split())[:MAX_TEXT_CHARS]


def _has_top_level_anchor(layout, roots) -> bool:
    """빌더가 섹션을 새로 추가할 기준 문단을 구역 최상위에서 찾을 수 있는지."""
    anchor = layout.meta_para if layout.meta_para is not None else layout.title_para
    index = ParentIndex(*roots)
    while anchor is not None and anchor not in layout.top_level:
        anchor = index.parent_of(anchor)
    return anchor is not None


def _body_sections(layout, roots) -> list[dict]:
    """표 밖 본문 섹션만 남긴다. 표 안 제목(첨부 샘플의 라벨)부터는 자른다.

    HWP 양식은 본문 뒤에 '붙임' 표 샘플을 붙이는 경우가 많다. 그 표 안의
    제목까지 AI 섹션으로 세면 사용자는 빈 섹션 5개를 더 보게 되고, AI 는
    표 칸을 덮어쓰는 섹션을 만들게 된다. 표 밖의 0-슬롯 제목은 정상 양식일
    수 있으므로(문단을 새로 삽입해 채우는 양식) 자르지 않는다.
    """
    in_table: set[ET.Element] = set()
    for root in roots:
        for table in root.iter(qn("tbl")):
            in_table.update(table.iter(qn("p")))
    sections: list[dict] = []
    for section in layout.sections:
        if section["heading_p"] in in_table:
            break
        sections.append(section)
    return sections


def build_outline(template_path: Path) -> dict:
    with tempfile.TemporaryDirectory(prefix="hwpx-outline-") as temp_dir:
        working_dir = Path(temp_dir)
        unpack_hwpx(template_path, working_dir)
        roots = [tree.getroot() for _, tree in load_template_sections(working_dir)]
        heading_ids = detect_heading_style_ids(working_dir / "Contents" / "header.xml")
        layout = classify_template(roots, heading_ids)

        title = _direct_text(layout.title_para) if layout.title_para is not None else ""
        sections = [
            {"heading": _direct_text(section["heading_p"]), "bodySlots": len(section["body_ps"])}
            for section in _body_sections(layout, roots)[:MAX_SECTIONS]
        ]
        if sections:
            mode = "sections"
        elif layout.title_para is not None and _has_top_level_anchor(layout, roots):
            mode = "append"
        else:
            mode = "unmappable"
        return {"mode": mode, "title": title, "sections": sections}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Report the fillable body structure of an HWPX template.")
    parser.add_argument("source", type=Path)
    args = parser.parse_args()
    try:
        print(json.dumps(build_outline(args.source), ensure_ascii=False))
    except TemplateSectionLayoutError as exc:
        print(json.dumps({"error": str(exc)}, ensure_ascii=False))
        sys.exit(2)
    except (BadZipFile, ValueError, OSError, ET.ParseError, expat.ExpatError, DefusedXmlException):
        print(json.dumps({"error": "양식의 HWPX 구조를 읽을 수 없습니다."}, ensure_ascii=False))
        sys.exit(2)
