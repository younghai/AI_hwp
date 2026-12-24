"""Review explicit placeholders and verifiable KRW totals in the output HWPX."""
from __future__ import annotations

import re
import xml.etree.ElementTree as ET
import zipfile
from fractions import Fraction
from pathlib import Path

from defusedxml.common import DefusedXmlException
from defusedxml.ElementTree import parse

from hwpx.fields import _cell_fill_paragraph
from hwpx.namespaces import qn
from report import ValidationReport, warning


MAX_SCAN_BYTES = 32 * 1024 * 1024
MAX_FINDINGS = 40
SECTION_NAME = re.compile(r"Contents/section[^/]*\.xml")
MISSING = re.compile(
    r"\[\[\s*(?:확인(?:\s*:[^\]\r\n]{0,80})?|[○〇]{2,})\s*\]\]"
    r"|(?:담당자|담당부서|담당 기관|기한|제출일)\s*(?:은|는|이|가|[:：])\s*[○〇]{2,}(?![○〇가-힣])"
    r"|(?:담당자|담당부서|담당 기관|기한|제출일)\s*(?:은|는|이|가|[:：])\s*[○〇]{2,}(?=\s*(?:으?로|입니다|을|를)(?:\s|[.!?]|$))"
)
GUIDE = re.compile(r"(?:\[작성\s*안내\]|\[작성\s*예시\]|작성\s*안내\s*[:：]|작성\s*예시\s*[:：])")
REQUIRED = re.compile(r"\[\s*필수\s*\]|\(\s*필수\s*\)")
NUMBER = r"[+-]?(?:[0-9]{1,3}(?:,[0-9]{3}){1,4}|[0-9]{1,15})"
UNIT = r"(?:백만|천|만|억)?\s*원"
AMOUNT = re.compile(rf"(?<![0-9.,+-])(?P<number>{NUMBER})\s*(?P<unit>{UNIT})(?!화)")
TOTAL_CLAUSE = re.compile(rf"(?:총합|합계)\s*(?:은|는|[:：=])\s*(?P<amount>{AMOUNT.pattern})")
ADD = re.compile(r"\s*(?:과|와|및|\+|,)\s*(?:[가-힣A-Za-z][가-힣A-Za-z \t]{0,32}\s+)?")
COMPOUND_AMOUNT = re.compile(r"[0-9]\s*(?:억|백만|만|천)\s*$")
KRW_MULTIPLIER = {"원": 1, "천원": 1_000, "만원": 10_000, "백만원": 1_000_000, "억원": 100_000_000}
TOTAL_LABELS = {"합계", "총계", "총합", "계"}


def _paragraph_text(paragraph: ET.Element) -> str:
    nodes = paragraph.findall(f"{qn('run')}/{qn('t')}")
    return " ".join("".join("".join(node.itertext()) for node in nodes).split())


def _amount(match: re.Match) -> int:
    unit = "".join(match["unit"].split())
    return int(match["number"].replace(",", "")) * KRW_MULTIPLIER[unit]


def _prose_totals(text: str):
    for total in TOTAL_CLAUSE.finditer(text):
        before = text[max(0, total.start() - 300):total.start()]
        amounts = list(AMOUNT.finditer(before))
        if len(amounts) < 2 or before[amounts[-1].end():].strip() not in ("", "의"):
            continue
        if COMPOUND_AMOUNT.search(before[:amounts[0].start()]):
            continue
        if all(ADD.fullmatch(before[left.end():right.start()]) for left, right in zip(amounts, amounts[1:])):
            yield _amount(total), sum(map(_amount, amounts))


def _cell_text(cell: ET.Element) -> str:
    return " ".join(_paragraph_text(p) for p in cell.findall(f"{qn('subList')}/{qn('p')}"))


BUDGET_HEADER = re.compile(r"(금액|예산액|예산|비용|단가|수량)(?:\s*[（(]([^()（）]*)[)）])?")
QUANTITY = re.compile(r"([+-]?(?:[0-9]{1,3}(?:,[0-9]{3}){1,4}|[0-9]{1,15})(?:\.[0-9]{1,4})?)\s*(개|명|건|회|식|일|시간|부|세트)?")


def _money(value, header_unit):
    match = AMOUNT.fullmatch(value)
    if match:
        if header_unit and header_unit != "".join(match["unit"].split()):
            return None
        return _amount(match)
    if header_unit in KRW_MULTIPLIER and re.fullmatch(NUMBER, value):
        return int(value.replace(",", "")) * KRW_MULTIPLIER[header_unit]
    return None


def _total_warning(stated: int, calculated: int, location: str, subject="합계"):
    message = f"{subject} 불일치 · 문서 입력 {stated:,}원 · 계산 {calculated:,}원 · 차이 {abs(stated - calculated):,}원"
    return warning("content", "V14002", message, location)


def _budget_findings(rows, location):
    """Return None for unrelated tables, or a status and findings for one budget."""
    if not rows:
        return None
    headers = [BUDGET_HEADER.fullmatch(_cell_text(c)) for c in rows[0]]
    kinds = [m[1] if m else "" for m in headers]
    amounts = [i for i, k in enumerate(kinds) if k in ("금액", "예산", "예산액", "비용")]
    if not amounts:
        return None
    simple = len(headers) == 2 and len(amounts) == 1
    detailed = len(headers) == 4 and len(amounts) == 1 and kinds.count("단가") == 1 and kinds.count("수량") == 1
    # Distinguish single-value form fields and unrelated comparison tables from budgets.
    has_total = any(_cell_text(c) in TOTAL_LABELS for c in rows[-1])
    if not has_total and not ("수량" in kinds and "단가" in kinds):
        return None

    def review(reason, where=location):
        return warning("content", "V14006", f"예산표 수동 확인 · {reason}", where)

    if not (simple or detailed) or not has_total or len(rows) < 3:
        return "manual", [review("표의 항목·금액 열과 마지막 합계행을 확인해 주세요.")]
    spans = (cell.find(qn("cellSpan")) for row in rows for cell in row)
    if any(len(row) != len(headers) for row in rows) or any(
        span is not None and (span.get("rowSpan", "1") != "1" or span.get("colSpan", "1") != "1")
        for span in spans
    ):
        return "manual", [review("병합된 셀 또는 열 구성이 다른 행이 있습니다.")]

    amount = amounts[0]
    price = kinds.index("단가") if detailed else None
    qty = kinds.index("수량") if detailed else None
    label = next(i for i in range(len(headers)) if i not in (amount, price, qty))
    units = ["".join((m[2] or "").split()) if m else "" for m in headers]
    values = [list(map(_cell_text, row)) for row in rows[1:]]
    if values[-1][label] not in TOTAL_LABELS or any(
        not row[label] or row[label] in TOTAL_LABELS or "소계" in row[label] for row in values[:-1]
    ):
        return "manual", [review("소계와 총계의 계산 범위를 확인해 주세요.")]

    findings = []
    stated_amounts = []
    for row_no, row in enumerate(values, 2):
        cell = f"{location} · {row_no}행 {amount + 1}열"
        stated = _money(row[amount], units[amount])
        stated_amounts.append(stated)
        if stated is None:
            findings.append(review("금액과 원화 단위를 확인해 주세요.", cell))
            continue
        if detailed and row_no < len(rows):
            unit_price = _money(row[price], units[price])
            quantity = QUANTITY.fullmatch(row[qty])
            if unit_price is None or not quantity or (units[qty] and quantity[2] and quantity[2] != units[qty]):
                column = price if unit_price is None else qty
                findings.append(review("수량 또는 단가의 값과 단위를 확인해 주세요.", f"{location} · {row_no}행 {column + 1}열"))
                continue
            # Preserve exact arithmetic even for large input and fractional quantities.
            product = Fraction(quantity[1].replace(",", "")) * unit_price
            if product.denominator != 1:
                findings.append(review("원 미만 금액의 반올림 기준을 확인해 주세요.", cell))
            elif stated != product.numerator:
                findings.append(_total_warning(stated, product.numerator, cell, "수량 × 단가"))
    if None not in stated_amounts:
        calculated = sum(stated_amounts[:-1])
        if stated_amounts[-1] != calculated:
            findings.append(_total_warning(stated_amounts[-1], calculated, f"{location} · {len(rows)}행 {amount + 1}열"))
    if any(f.code == "V14002" for f in findings):
        return "mismatch", findings
    return ("manual" if findings else "matched"), findings


def _scan_section(root: ET.Element, name: str, report: ValidationReport):
    cell_locations = {}
    for table, node in enumerate(root.iter(qn("tbl")), 1):
        rows = [row.findall(qn("tc")) for row in node.findall(qn("tr"))]
        for row_index, row in enumerate(rows, 1):
            for column, cell in enumerate(row, 1):
                location = f"{name} · 표 {table} · {row_index}행 {column}열"
                cell_locations.update((p, location) for p in cell.findall(f"{qn('subList')}/{qn('p')}"))
                if column > 1 and _cell_fill_paragraph(cell) is not None:
                    label = _cell_text(row[column - 2])
                    if REQUIRED.search(label) and not _cell_text(cell):
                        yield warning("content", "V14001", "필수 입력으로 표시된 칸이 비어 있습니다.", location)
        budget = _budget_findings(rows, f"{name} · 표 {table}")
        if budget:
            status, findings = budget
            report.budget_checks[status] = report.budget_checks.get(status, 0) + 1
            yield from findings

    for number, paragraph in enumerate(root.iter(qn("p")), 1):
        text = _paragraph_text(paragraph)
        location = cell_locations.get(paragraph, f"{name} · 문단 {number}")
        if re.fullmatch(r"[○〇]{2,}", text) or MISSING.search(text):
            yield warning("content", "V14001", "미입력 표시가 남아 있습니다. 값을 확인해 주세요.", location)
        if GUIDE.match(text):
            yield warning("content", "V14004", "작성 안내 또는 예시가 남아 있습니다. 제출 전에 확인해 주세요.", location)
        for stated, calculated in _prose_totals(text):
            if stated != calculated:
                yield _total_warning(stated, calculated, location)


def validate_content(path: str | Path) -> ValidationReport:
    report = ValidationReport()
    scanned_bytes = 0
    with zipfile.ZipFile(path) as document:
        for info in document.infolist():
            if not SECTION_NAME.fullmatch(info.filename):
                continue
            name = Path(info.filename).stem
            scanned_bytes += info.file_size
            if scanned_bytes > MAX_SCAN_BYTES:
                report.add(warning("content", "V14005", "문서가 커서 일부 구역의 내용 검수를 생략했습니다.", name))
                break
            try:
                with document.open(info) as section:
                    root = parse(section).getroot()
            except (ET.ParseError, DefusedXmlException):
                report.add(warning("content", "V14005", "이 구역의 문서 내용을 읽어 검수할 수 없습니다.", name))
                continue
            for finding in _scan_section(root, name, report):
                if report.warning_count == MAX_FINDINGS:
                    report.add(warning("content", "V14005", "표시할 검수 항목이 40건을 넘었습니다. 앞의 항목부터 확인해 주세요."))
                    return report
                report.add(finding)
    return report
