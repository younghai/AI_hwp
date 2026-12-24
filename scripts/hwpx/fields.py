from __future__ import annotations

import unicodedata
import xml.etree.ElementTree as ET

from hwpx.namespaces import qn
from hwpx.paragraphs import _is_text_only_run, _normalize_paragraph


FIELD_ALIASES = {
    "meetingDate": {"회의일시", "일시"},
    "attendees": {"참석자명단", "참석명단"},
    "recipient": {"수신고객/기관", "수신고객", "수신기관", "수신처", "수신"},
    "sender": {"발신기관/부서", "발신기관", "발신부서", "발신처", "발신"},
}


def _normalize_field_label(text: str) -> str:
    s = unicodedata.normalize("NFC", text or "").strip()
    for ch in (":", "：", "·", ".", " "):
        s = s.replace(ch, "")
    return s


def _match_field(cell_label: str, fields: list[dict]) -> dict | None:
    label = _normalize_field_label(cell_label)
    if len(label) < 2:
        return None
    exact = [field for field in fields if label == _normalize_field_label(field.get("label", ""))]
    candidates = exact or [field for field in fields if label in FIELD_ALIASES.get(field.get("key"), ())]
    return candidates[0] if len(candidates) == 1 else None


def _cell_first_text(cell: ET.Element) -> str:
    text_nodes = cell.findall(f"{qn('subList')}/{qn('p')}/{qn('run')}/{qn('t')}")
    return "".join(node.text or "" for node in text_nodes).strip()


def _cell_fill_paragraph(cell: ET.Element) -> ET.Element | None:
    paragraphs = cell.findall(f"{qn('subList')}/{qn('p')}")
    if len(paragraphs) != 1:
        return None
    paragraph = paragraphs[0]
    if any(
        child.tag != qn("linesegarray") and (child.tag != qn("run") or not _is_text_only_run(child))
        for child in paragraph
    ):
        return None
    return paragraph


def _apply_label_value_fields(
    roots: list[ET.Element], fields: list[dict] | None, field_warnings: list[dict] | None = None
) -> set[ET.Element]:
    consumed: set[ET.Element] = set()
    if not fields:
        return consumed

    candidates: dict[int, list[tuple[ET.Element | None, str]]] = {}
    for section, root in enumerate(roots, 1):
        for table, tbl in enumerate(root.iter(qn("tbl")), 1):
            for row, tr in enumerate(tbl.findall(qn("tr")), 1):
                cells = tr.findall(qn("tc"))
                matches = [_match_field(_cell_first_text(cell), fields) for cell in cells]
                for col, (label_cell, value_cell) in enumerate(zip(cells, cells[1:])):
                    field = matches[col]
                    if field is None:
                        continue
                    # An adjacent recognized label is not an editable value cell.
                    target = None if matches[col + 1] is not None else _cell_fill_paragraph(value_cell)
                    consumed.update(label_cell.iter(qn("p")))
                    consumed.update(value_cell.iter(qn("p")))
                    address = value_cell.find(qn("cellAddr"))
                    column = address.get("colAddr", "") if address is not None else ""
                    column_number = int(column) + 1 if column.isascii() and column.isdecimal() and len(column) < 6 else col + 2
                    location = f"구역 {section} · 표 {table} · {row}행 {column_number}열"
                    candidates.setdefault(id(field), []).append((target, location))

    for field in fields:
        matches = candidates.get(id(field), [])
        if len(matches) == 1 and matches[0][0] is not None:
            _normalize_paragraph(matches[0][0], field["value"])
        elif matches and field_warnings is not None:
            locations = ", ".join(location for _, location in matches[:3])
            if len(matches) > 3:
                locations += f" 외 {len(matches) - 3}곳"
            field_warnings.append({
                "axis": "content", "code": "V14003", "severity": "warning",
                "message": f"‘{field['label']}’ 값을 입력할 칸을 확정하지 못했습니다. 지정 칸만 채우기에서 위치를 확인해 주세요.",
                "location": locations,
            })
    return consumed
