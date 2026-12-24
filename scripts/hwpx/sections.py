from __future__ import annotations

import logging
import xml.etree.ElementTree as ET
from collections import Counter
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path

from hwpx.eltree import ParentIndex
from hwpx.fields import _apply_label_value_fields
from hwpx.namespaces import HH, HP, _safe_parse, qn
from hwpx.paragraphs import (
    _clone_paragraph_for_text,
    _direct_text_first,
    _normalize_paragraph,
    _paragraph_has_direct_text,
    _split_body_sentences,
)


# 레벨1 헤딩을 나타내는 스타일 이름 패턴 (소문자 비교)
_HEADING1_PATTERNS = [
    "레벨1", "level 1", "level1", "heading 1", "heading1",
    "제목 1", "제목1", "개요 제목", "outline heading",
]


def detect_heading_style_ids(header_xml: Path) -> frozenset[str]:
    """header.xml 의 스타일 이름을 분석해 섹션 헤딩에 해당하는 styleIDRef 집합을 반환합니다.
    인식 불가 시 선언된 스타일 1을 기본값으로 사용합니다."""
    try:
        tree = _safe_parse(header_xml)
        root = tree.getroot()
        styles = root.findall(f".//{{{HH}}}style")
        ids: set[str] = set()
        for style in styles:
            name = style.get("name", "").lower().strip()
            eng = style.get("engName", "").lower().strip()
            combined = name + " " + eng
            if any(pattern in combined for pattern in _HEADING1_PATTERNS):
                sid = style.get("id", "")
                if sid:
                    ids.add(sid)
        if not ids and any(style.get("id") == "1" for style in styles):
            ids.add("1")
        return frozenset(ids)
    except Exception as exc:
        logging.warning("detect_heading_style_ids failed: %s", exc)
        return frozenset()


@dataclass
class TemplateLayout:
    """양식 문단을 역할별로 분류한 결과. 빌더(apply_smart_replacements)와 양식 구조
    분석(scripts/template_outline.py)이 같은 분류를 쓴다 — 사용자·AI에게 보여 주는
    구조와 실제로 채워지는 자리가 어긋나지 않게 하는 단일 출처."""

    paragraphs: list[ET.Element]      # 직접 텍스트가 있는 문단 (문서 순서)
    top_level: set[ET.Element]        # 구역 바로 아래 문단
    title_para: ET.Element | None
    meta_para: ET.Element | None
    sections: list[dict]              # [{'heading_p', 'body_ps'}]
    body_style_id: str


def classify_template(
    section_roots: list[ET.Element],
    heading_ids: frozenset[str],
    consumed_paras: set[ET.Element] | None = None,
) -> TemplateLayout:
    """직접 텍스트가 있는 문단을 제목 / 메타 / 섹션 제목 / 섹션 본문으로 나눈다.

    - 첫 문단이 제목, 그다음 "<" 로 시작하는 문단이 메타(원본문서 표기).
    - styleIDRef 가 heading_ids 에 속하면 섹션 제목, 그 뒤 문단들이 그 섹션의 본문.
    - 머리말·꼬리말·각주와 consumed_paras(항목/값 칸으로 이미 쓴 문단)는 제외.
    - 표를 감싼 래퍼 문단은 직접 텍스트가 없어 대상이 아니다.
    """
    consumed = set(consumed_paras or ())
    for root in section_roots:
        for tag in ("header", "footer", "footNote", "endNote"):
            for control in root.iter(qn(tag)):
                consumed.update(control.iter(qn("p")))
    paragraphs = [
        p for root in section_roots for p in root.iter(f"{{{HP}}}p")
        if p not in consumed and _paragraph_has_direct_text(p)
    ]
    top_level = {p for root in section_roots for p in root.findall(f"{{{HP}}}p")}

    title_para: ET.Element | None = None
    meta_para: ET.Element | None = None
    sections: list[dict] = []
    current: dict | None = None

    for p in paragraphs:
        style_id = p.get("styleIDRef", "0")
        text_first = _direct_text_first(p)

        if title_para is None:
            title_para = p
            continue
        if meta_para is None and current is None and text_first.startswith("<"):
            meta_para = p
            continue
        if style_id in heading_ids:
            if current is not None:
                sections.append(current)
            current = {'heading_p': p, 'body_ps': []}
            continue
        if current is not None:
            current['body_ps'].append(p)

    if current is not None:
        sections.append(current)

    non_heading_style_counts: Counter[str] = Counter()
    for p in paragraphs:
        style_id = p.get("styleIDRef", "0")
        if style_id not in heading_ids:
            non_heading_style_counts[style_id] += 1
    body_style_id = "0"
    if non_heading_style_counts:
        body_style_id = sorted(non_heading_style_counts.items(), key=lambda item: (-item[1], item[0]))[0][0]

    return TemplateLayout(paragraphs, top_level, title_para, meta_para, sections, body_style_id)


def _insert_sections_after(
    index: ParentIndex,
    anchor_para: ET.Element,
    pairs: list[tuple[str, str]],
    body_template: ET.Element,
    heading_style_id: str | None,
) -> list[ET.Element]:
    headings = []
    cur = anchor_para
    for section_name, body in pairs:
        heading_clone = _clone_paragraph_for_text(body_template, section_name)
        if heading_style_id is not None:
            heading_clone.set("styleIDRef", heading_style_id)
        cur = index.insert_after(cur, heading_clone)
        headings.append(cur)
        for sentence in _split_body_sentences(body):
            cur = index.insert_after(cur, _clone_paragraph_for_text(body_template, sentence))
    return headings


def apply_smart_replacements(
    working_dir: Path,
    section_roots: list[ET.Element],
    title: str,
    toc: list[str],
    source_document: str,
    section_items: list[dict] | None = None,
    doc_date: str | None = None,
    doc_fields: list[dict] | None = None,
    field_warnings: list[dict] | None = None,
) -> dict[str, ET.Element]:
    """Two-pass replacement that maps AI-generated content to template
    sections by INDEX, then normalizes each paragraph to remove stale
    runs/positioning that cause visual overlap.

    section_items is the order-preserving [{heading, body[, id]}] list from
    hwpx.io.load_sections_body; the caller derives toc from the same list, so
    toc[i] and section_items[i] describe the same section by construction —
    duplicate headings therefore stay distinct sections (SPEC-P1b)."""
    header_path = working_dir / "Contents" / "header.xml"

    heading_ids = detect_heading_style_ids(header_path)
    # Deterministic when --doc-date is supplied; otherwise today (review PY-P2).
    now_label = doc_date or datetime.now().strftime("%Y.%m.%d")

    index = ParentIndex(*section_roots)
    consumed_paras = _apply_label_value_fields(section_roots, doc_fields, field_warnings)

    # Pass 1: classify each paragraph (shared with scripts/template_outline.py)
    layout = classify_template(section_roots, heading_ids, consumed_paras)
    paragraphs = layout.paragraphs
    top_level = layout.top_level
    title_para = layout.title_para
    meta_para = layout.meta_para
    sections = layout.sections
    body_style_id = layout.body_style_id

    # Pass 2: replace
    if title_para is not None:
        _normalize_paragraph(title_para, title)
    if meta_para is not None:
        _normalize_paragraph(meta_para, f"<원본문서 : {source_document}, {now_label}>")

    items = section_items or []
    heading_paragraphs = []

    def _body_at(k: int) -> str:
        return items[k]["body"] if k < len(items) else ""

    if not sections and toc and title_para is not None:
        anchor_para = meta_para if meta_para is not None else title_para
        while anchor_para not in top_level:
            parent = index.parent_of(anchor_para)
            if parent is None:
                break
            anchor_para = parent

        if anchor_para in top_level:
            body_slots = [p for p in paragraphs if p in top_level and p is not title_para and p is not meta_para]
            body_template = next(
                (p for p in body_slots if p.get("styleIDRef", "0") == body_style_id),
                body_slots[0] if body_slots else title_para,
            )
            for paragraph in top_level - {title_para, meta_para}:
                if any(t.text for t in paragraph.findall(f"{qn('run')}/{qn('t')}")):
                    _normalize_paragraph(paragraph, "")
            heading_paragraphs = _insert_sections_after(
                index,
                anchor_para,
                [(toc[k], _body_at(k)) for k in range(len(toc))],
                body_template,
                min(heading_ids, default=None),
            )

    last_section_anchor: ET.Element | None = None
    for i, sec in enumerate(sections):
        if i >= len(toc):
            break
        section_name = toc[i]

        # Replace heading text with TOC entry
        _normalize_paragraph(sec['heading_p'], section_name)
        heading_paragraphs.append(sec['heading_p'])

        # Pull AI body text by INDEX — toc[i] and items[i] come from the same
        # ordered list (run() derives toc from section_items), so the binding
        # cannot diverge and duplicate headings keep their own bodies.
        ai_body = _body_at(i)
        sentences = _split_body_sentences(ai_body)

        body_ps = sec['body_ps']
        body_count = len(body_ps)
        section_anchor = body_ps[-1] if body_ps else sec['heading_p']

        if sentences and body_count == 0:
            template_body: ET.Element | None = None
            style_override: str | None = None
            for other_index, other_sec in enumerate(sections):
                if other_index == i:
                    continue
                other_body_ps = other_sec['body_ps']
                if other_body_ps:
                    template_body = other_body_ps[0]
                    break
            if template_body is None:
                template_body = sec['heading_p']
                style_override = body_style_id
            if index.parent_of(sec['heading_p']) is not None:
                cur = sec['heading_p']
                for sentence in sentences:
                    clone = _clone_paragraph_for_text(template_body, sentence)
                    if style_override is not None:
                        clone.set("styleIDRef", style_override)
                    cur = index.insert_after(cur, clone)
                section_anchor = cur
            last_section_anchor = section_anchor
            continue

        # Distribute AI sentences 1:1 across body paragraphs.
        # - sentences > slots: clone the last body paragraph for the overflow (below)
        # - sentences < slots: fill first N, clear the remaining body slots (so the
        #   output contains only what the preview shows — no duplicated sentences
        #   and no template placeholder text bleeding through)
        for body_p, sentence in zip(body_ps, sentences):
            _normalize_paragraph(body_p, sentence)
        if body_count > len(sentences):
            for extra_p in body_ps[len(sentences):]:
                _normalize_paragraph(extra_p, "")

        if len(sentences) > body_count and body_ps and index.parent_of(body_ps[-1]) is not None:
            template_body = body_ps[-1]
            cur = template_body
            for extra_sentence in sentences[body_count:]:
                cur = index.insert_after(cur, _clone_paragraph_for_text(template_body, extra_sentence))
            section_anchor = cur
        last_section_anchor = section_anchor

    if len(toc) > len(sections) and sections:
        remaining = [(toc[k], _body_at(k)) for k in range(len(sections), len(toc))]
        last_sec = sections[-1]
        anchor_para = last_section_anchor or (last_sec['body_ps'][-1] if last_sec['body_ps'] else last_sec['heading_p'])
        parent = index.parent_of(anchor_para)
        body_template: ET.Element | None = None
        if last_sec['body_ps']:
            body_template = last_sec['body_ps'][-1]
        else:
            for sec in sections:
                if sec['body_ps']:
                    body_template = sec['body_ps'][0]
                    break
            if body_template is None:
                body_template = _clone_paragraph_for_text(last_sec['heading_p'], "")
                body_template.set("styleIDRef", body_style_id)
        if parent is not None and body_template is not None:
            heading_paragraphs.extend(_insert_sections_after(
                index, anchor_para, remaining, body_template, min(heading_ids, default=None),
            ))

    # ── P0 FIX + INV-2 ──────────────────────────────────────────────────────
    # AI 가 매핑하지 않은 섹션(toc 길이 초과 범위)은 heading 과 body 를 모두 비운다.
    # body 를 남기면 템플릿 샘플 문장이 반복 노출되고, heading 을 남기면 편집기
    # 미리보기에 없는 헤딩이 다운로드에만 나타난다 — 둘 다 "미리보기 == 다운로드"
    # 절대 원칙 위반. (과거 'heading 은 수동 편집용으로 유지' 결정은 인앱 편집기
    # 도입 전의 것 — 섹션 추가는 이제 편집기에서 하고, 슬롯 초과는 BUG-1 수정이
    # 삽입으로 처리한다.) 문단은 제거하지 않고 비우기만 하므로 문단 수·구조 불변.
    for i, sec in enumerate(sections):
        if i < len(toc):
            continue  # 위 루프에서 이미 처리됨
        _normalize_paragraph(sec['heading_p'], "")
        for body_p in sec['body_ps']:
            _normalize_paragraph(body_p, "")

    return {item["id"]: heading for item, heading in zip(items, heading_paragraphs) if "id" in item}
