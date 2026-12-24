from __future__ import annotations

import logging
import re
import xml.etree.ElementTree as ET

from hwpx.namespaces import HP, qn


def _is_text_only_run(run: ET.Element) -> bool:
    """Run contains only text-related children (no pictures, tables, ctrl chars)."""
    for child in run:
        local = child.tag.split('}')[-1]
        if local not in ('t', 'lineBreak', 'tab', 'fwSpace', 'nbSpace'):
            return False
    return True


def _paragraph_has_direct_text(p: ET.Element) -> bool:
    """True iff the paragraph has at least one direct <hp:run> that is text-only
    AND contains a non-empty <hp:t>. Excludes table-wrapper paragraphs whose
    visible text lives inside nested cells."""
    for run in p.findall(qn("run", HP)):
        if not _is_text_only_run(run):
            continue
        for t in run.findall(qn("t", HP)):
            if t.text and t.text.strip():
                return True
    return False


def _direct_text_first(p: ET.Element) -> str:
    """First non-empty text from a direct text-only run, used for matching meta/heading."""
    for run in p.findall(qn("run", HP)):
        if not _is_text_only_run(run):
            continue
        for t in run.findall(qn("t", HP)):
            if t.text and t.text.strip():
                return t.text.strip()
    return ""


def _normalize_paragraph(p: ET.Element, text: str) -> None:
    """Replace paragraph content with a single text run.
    - Removes additional <hp:run> elements (their stale charPr/text causes
      visual overlap when the new text is shorter or longer than the original).
    - Removes secondary text fragments inside the first run (lineBreak, extra <hp:t>).
    - Resets the <hp:linesegarray> to a single segment so the renderer
      computes line breaks based on the new text width, not the original."""
    runs = p.findall(qn("run", HP))
    if not runs:
        # 적용 불가를 조용히 넘기지 않는다 (INV-5) — 빈 문단에 빈 텍스트는 정상 no-op.
        if text:
            logging.warning("normalize_paragraph: paragraph has no runs — text not applied (text=%r)", text[:40])
        return

    text_runs = [r for r in runs if _is_text_only_run(r)]
    if not text_runs and text:
        logging.warning("normalize_paragraph: no text-only run — cannot apply (text=%r)", text[:40])
        return
    for run in runs:
        if run not in text_runs:
            for fragment in run.findall(qn("t", HP)):
                fragment.clear()

    if text_runs:
        first_run = text_runs[0]
        t = first_run.find(qn("t", HP))
        if t is None:
            t = ET.SubElement(first_run, qn("t", HP))
        t.text = text
        for child in list(first_run):
            if child is not t:
                first_run.remove(child)
        for extra in text_runs[1:]:
            p.remove(extra)

    # Reset linesegarray so HWPX renderer reflows the new text width
    lineseg_array = p.find(qn("linesegarray", HP))
    if lineseg_array is not None:
        segs = lineseg_array.findall(qn("lineseg", HP))
        for s in segs[1:]:
            lineseg_array.remove(s)
        if segs:
            segs[0].set('textpos', '0')


# 문장 끝 후보는 마침표·물음표·느낌표 바로 뒤에 공백이 오는 자리다. 소수점("3.5")과
# 닫는 따옴표·괄호 앞의 마침표는 뒤에 공백이 없어 후보가 되지 않는다.
_SENTENCE_BREAK = re.compile(r"(?<=[.?!])[ \t]+")
# 아래 토큰으로 끝나는 자리는 문장 끝이 아니다. 판단이 애매하면 나누지 않는다 —
# 덜 나누면 문단이 길어질 뿐이지만, 잘못 나누면 날짜·번호가 조각난다.
_NUMERIC_TOKEN = re.compile(r"(?:\d+\.)+")        # "1." "2026." "7." "1.2." "2026.12.31."
_ITEM_MARKER = re.compile(r"[가나다라마바사아자차카타파하]\.")  # 공문 항목 기호 "가." "나."
_INITIALISM = re.compile(r"(?:[A-Za-z]\.)+")       # "e.g." "U.S." "A."
_ABBREVIATIONS = frozenset({
    "no.", "vs.", "etc.", "dr.", "mr.", "ms.", "mrs.", "prof.",
    "inc.", "ltd.", "co.", "corp.", "st.", "fig.", "vol.", "approx.",
})


def _ends_sentence(token: str) -> bool:
    if _NUMERIC_TOKEN.fullmatch(token) or _ITEM_MARKER.fullmatch(token) or _INITIALISM.fullmatch(token):
        return False
    return token.lower() not in _ABBREVIATIONS


def _split_line_sentences(line: str) -> list[str]:
    parts: list[str] = []
    start = 0
    for match in _SENTENCE_BREAK.finditer(line):
        words = line[start:match.start()].split()
        if not words or not _ends_sentence(words[-1]):
            continue
        parts.append(line[start:match.start()].strip())
        start = match.end()
    tail = line[start:].strip()
    if tail:
        parts.append(tail)
    return parts


def _split_body_sentences(body_text: str) -> list[str]:
    """본문을 문단 단위 조각으로 나눈다 (조각 하나가 HWPX 문단 하나).

    - 줄바꿈이 있으면 작성자가 정한 문단 구조로 보고 줄 단위로만 나눈다. 한 줄 안의
      여러 문장은 한 문단으로 유지된다.
    - 줄바꿈이 없으면 문장 단위로 나눈다 (본문 슬롯이 문장 하나씩인 양식에 맞춘
      기존 동작). 날짜("2026. 7. 3."), 열거 번호, 항목 기호, 약어에서는 나누지 않는다.
    - 번호·기호만 남은 줄("1.", "가.")은 다음 줄에 붙인다 (INV-6).
    """
    lines = [line.strip() for line in (body_text or "").splitlines() if line.strip()]
    if not lines:
        return []
    parts = lines if len(lines) > 1 else _split_line_sentences(lines[0])
    merged: list[str] = []
    for part in parts:
        if merged and (_NUMERIC_TOKEN.fullmatch(merged[-1]) or _ITEM_MARKER.fullmatch(merged[-1])):
            merged[-1] = f"{merged[-1]} {part}"
        else:
            merged.append(part)
    return merged


def _clone_paragraph_for_text(template_p: ET.Element, text: str) -> ET.Element:
    """Copy paragraph formatting without duplicating section controls or objects."""
    from copy import deepcopy
    clone = deepcopy(template_p)
    for run in clone.findall(qn("run", HP)):
        if not _is_text_only_run(run):
            clone.remove(run)
    clone.set("pageBreak", "0")
    clone.set("columnBreak", "0")
    _normalize_paragraph(clone, text)
    return clone
