from __future__ import annotations

import re
from dataclasses import dataclass
from pathlib import Path
from xml.etree import ElementTree as ET
from zipfile import ZipFile

from hwpx.io import SectionsParseError
from hwpx.namespaces import HH, _safe_parse, qn
from hwpx.paragraphs import _normalize_paragraph


EDITABLE_TYPES = {"timeline", "comparison"}
# HWPU. Fit inside the source's text column while retaining the former 160 mm cap.
MAX_TABLE_WIDTH = 45354
CELL_PADDING = 283
INVALID_TEXT = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\ud800-\udfff\ufffe\uffff]")


def _cell_text(value) -> str:
    if type(value) not in (str, int, float):
        return ""
    return INVALID_TEXT.sub("", re.sub(r"[\t\r\n ]+", " ", str(value))).strip()


def diagram_table_rows(spec: dict) -> list[list[str]]:
    if "_tableRows" in spec:
        return [[_cell_text(value) for value in row] for row in spec["_tableRows"]]

    # Keep the Python CLI usable with the original diagram specifications, too.
    timeline = spec["type"] == "timeline"
    source_rows = spec.get("items" if timeline else "rows", spec.get("data", []))
    if not all(isinstance(row, dict) for row in source_rows):
        raise SectionsParseError("표의 각 행에는 항목과 셀 값이 필요합니다.")
    if not source_rows:
        return []
    if timeline:
        return [["일정", "항목"], *[[_cell_text(row.get(key)) for key in ("date", "label")] for row in source_rows]]
    first = source_rows[0]
    headers = ["항목", _cell_text(first.get("header_a")) or "현재", _cell_text(first.get("header_b")) or "개선"]
    return [headers, *[[_cell_text(row.get(key)) for key in ("label", "a", "b")] for row in source_rows]]


class TableVerificationError(ValueError):
    pass


def verify_saved_tables(path: Path, section_names, expected_tables):
    """Check row order, coordinates and cell values in the final package."""
    seen = set()
    with ZipFile(path) as archive:
        for name in section_names:
            with archive.open(name) as stream:
                root = _safe_parse(stream).getroot()
            for table in root.findall("./" + "/".join(map(qn, ("p", "run", "tbl")))):
                table_id = table.get("id")
                if table_id not in expected_tables:
                    continue
                rows, entry = expected_tables[table_id]
                stored = table.findall(qn("tr"))
                if (table_id in seen or table.get("rowCnt") != str(len(rows)) or len(stored) != len(rows)
                        or table.get("colCnt") != str(len(rows[0]))):
                    raise TableVerificationError("저장된 표의 행 또는 열 수가 입력과 다릅니다.")
                for r, (tr, values) in enumerate(zip(stored, rows)):
                    cells = tr.findall(qn("tc"))
                    if len(cells) != len(values):
                        raise TableVerificationError("저장된 표의 열 수가 입력과 다릅니다.")
                    for c, (cell, expected) in enumerate(zip(cells, values)):
                        address = cell.find(qn("cellAddr"))
                        text = "".join(t.text or "" for t in cell.iter(qn("t")))
                        if (address is None or address.get("rowAddr") != str(r)
                                or address.get("colAddr") != str(c) or text != expected):
                            raise TableVerificationError(f"저장된 표의 {r + 1}행 {c + 1}열이 입력과 다릅니다.")
                seen.add(table_id)
                entry["verifiedRowCount"] = len(stored) - 1
    if seen != expected_tables.keys():
        raise TableVerificationError("저장한 파일에서 요청한 표를 찾을 수 없습니다.")


def diagram_column_widths(section_roots: list[ET.Element]) -> dict[ET.Element, int]:
    widths = {}
    page_width, count, gap, custom_widths = 48188, 1, 0, []
    for root in section_roots:
        for paragraph in root.findall(qn("p")):
            for run in paragraph.findall(qn("run")):
                page = run.find(f"{qn('secPr')}/{qn('pagePr')}")
                if page is not None:
                    margin = page.find(qn("margin"))
                    margins = margin.attrib if margin is not None else {}
                    page_width = int(page.get("width", "59528")) - sum(
                        int(margins.get(edge, "0")) for edge in ("left", "right", "gutter")
                    )
                    count, gap, custom_widths = 1, 0, []
                for columns in run.findall(f"{qn('ctrl')}/{qn('colPr')}"):
                    count = max(1, int(columns.get("colCount", "1")))
                    gap = int(columns.get("sameGap", "0"))
                    custom_widths = [int(size.get("width", "0")) for size in columns.findall(qn("colSz"))]
            column_width = min(custom_widths) if custom_widths else (page_width - gap * (count - 1)) // count
            widths[paragraph] = min(MAX_TABLE_WIDTH, column_width)
        widths[root] = min(MAX_TABLE_WIDTH, column_width if root.findall(qn("p")) else page_width)
    return widths


@dataclass(frozen=True)
class TableStyle:
    style_id: str
    paragraph_id: str
    character_id: str
    border_id: str
    row_height: int


def table_style(header: ET.Element) -> TableStyle:
    styles = header.findall(f".//{qn('style', HH)}")
    normal = next((style for style in styles if style.get("id") == "0"), styles[0] if styles else None)
    attrs = normal.attrib if normal is not None else {}
    character_id = attrs.get("charPrIDRef", "0")
    chars = header.findall(f".//{qn('charPr', HH)}")
    height = next((int(char.get("height", "1000")) for char in chars if char.get("id") == character_id), 1000)
    borders = header.findall(f".//{qn('borderFill', HH)}")
    # Prefer a readable grid from the source's own styles, with no added style IDs.
    sides = {qn(side + "Border", HH) for side in ("left", "right", "top", "bottom")}
    border = next((item for item in borders if not any(child.tag.endswith("}fillBrush") for child in item)
                   and {child.tag for child in item if child.get("type") not in (None, "NONE")} >= sides),
                  borders[0] if borders else None)
    return TableStyle(attrs.get("id", "0"), attrs.get("paraPrIDRef", "0"), character_id,
                      border.get("id", "0") if border is not None else "0",
                      max(1600, height + 2 * CELL_PADDING))


def _paragraph(style: TableStyle) -> tuple[ET.Element, ET.Element]:
    paragraph = ET.Element(qn("p"), id="0", paraPrIDRef=style.paragraph_id, styleIDRef=style.style_id,
                           pageBreak="0", columnBreak="0", merged="0")
    return paragraph, ET.SubElement(paragraph, qn("run"), charPrIDRef=style.character_id)


def build_diagram_table(rows: list[list[str]], title: str, width: int, style: TableStyle, object_id: str,
                        z_order: str) -> list[ET.Element]:
    cols = len(rows[0])
    ratios = (35, 65) if cols == 2 else (28, 36, 36)
    sizes = [width * ratio // 100 for ratio in ratios]
    sizes[-1] += width - sum(sizes)
    paragraph, run = _paragraph(style)
    table = ET.SubElement(run, qn("tbl"), id=object_id, zOrder=z_order, numberingType="TABLE",
                          textWrap="TOP_AND_BOTTOM", textFlow="BOTH_SIDES", lock="0", dropcapstyle="None",
                          pageBreak="CELL", repeatHeader="1", rowCnt=str(len(rows)), colCnt=str(cols),
                          cellSpacing="0", borderFillIDRef=style.border_id, noAdjust="0")
    ET.SubElement(table, qn("sz"), width=str(width), widthRelTo="ABSOLUTE", height=str(len(rows) * style.row_height),
                  heightRelTo="ABSOLUTE", protect="0")
    # An inline table is one tall glyph in rhwp. An anchored table can flow
    # across pages and repeat its header without dropping its final rows.
    ET.SubElement(table, qn("pos"), treatAsChar="0", affectLSpacing="0", flowWithText="1", allowOverlap="0",
                  holdAnchorAndSO="0", vertRelTo="PARA", horzRelTo="PARA", vertAlign="TOP", horzAlign="LEFT",
                  vertOffset="0", horzOffset="0")
    ET.SubElement(table, qn("outMargin"), left="0", right="0", top="283", bottom="283")
    padding = {edge: str(CELL_PADDING) for edge in ("left", "right", "top", "bottom")}
    ET.SubElement(table, qn("inMargin"), **padding)

    for row_index, values in enumerate(rows):
        row = ET.SubElement(table, qn("tr"))
        for column, value in enumerate(values):
            cell = ET.SubElement(row, qn("tc"), name="", header="1" if row_index == 0 else "0", hasMargin="0",
                                 protect="0", editable="0", dirty="0", borderFillIDRef=style.border_id)
            content = ET.SubElement(cell, qn("subList"), id="", textDirection="HORIZONTAL", lineWrap="BREAK",
                                    vertAlign="CENTER", linkListIDRef="0", linkListNextIDRef="0", textWidth="0",
                                    textHeight="0", hasTextRef="0", hasNumRef="0")
            cell_paragraph, _ = _paragraph(style)
            _normalize_paragraph(cell_paragraph, value)
            content.append(cell_paragraph)
            ET.SubElement(cell, qn("cellAddr"), colAddr=str(column), rowAddr=str(row_index))
            ET.SubElement(cell, qn("cellSpan"), colSpan="1", rowSpan="1")
            ET.SubElement(cell, qn("cellSz"), width=str(sizes[column]), height=str(style.row_height))
            ET.SubElement(cell, qn("cellMargin"), **padding)
    ET.SubElement(run, qn("t"))
    title = _cell_text(title)
    if title:
        caption, _ = _paragraph(style)
        _normalize_paragraph(caption, title)
        return [caption, paragraph]
    return [paragraph]
