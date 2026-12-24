"""Regression suite locking in the pipeline invariants that have broken before.

Maps to review findings PY-01..PY-04 and CLAUDE.md rules R5/R6/R7.
Runnable offline; the diagram tests do NOT require cairosvg (they check the SVG
string is well-formed XML, which is exactly the property that used to break).
"""
from __future__ import annotations

import unicodedata
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path

import pytest

import build_hwpx
import diagram_templates as diag
import hwpx_utils

HP = "http://www.hancom.co.kr/hwpml/2011/paragraph"
REPO_ROOT = Path(__file__).resolve().parent.parent.parent
TEMPLATE = REPO_ROOT / "templates" / "gonmun.hwpx"

HOSTILE = 'R&D <b>x</b> & "q" \'z\' < >'


# ── PY-01 / R7: diagram text must be escaped → well-formed SVG ────────────────
def test_flowchart_hostile_text_is_well_formed():
    svg = diag.flowchart([HOSTILE, "A & B"], title="T & <x>")
    ET.fromstring(svg)  # raises if malformed — the exact failure PY-01 describes


def test_timeline_hostile_text_is_well_formed():
    svg = diag.timeline([{"label": HOSTILE, "date": "2024 <&>"}], title="타임 & 라인")
    ET.fromstring(svg)


def test_comparison_hostile_text_is_well_formed():
    svg = diag.comparison(
        [{"label": HOSTILE, "a": '현재 "1"', "b": "개선 & 2", "header_a": "A<", "header_b": "B&"}],
        title="비교 & 표",
    )
    ET.fromstring(svg)


def test_render_diagram_embeds_ampersand_literally_escaped():
    svg = diag.comparison([{"label": "R&D", "a": "x", "b": "y"}], title="")
    assert "R&amp;D" in svg
    assert "R&D" not in svg.replace("R&amp;D", "")  # no raw unescaped ampersand


# ── PY-02 / R6: sections JSON headings/bodies are NFC-normalized ──────────────
def test_load_sections_normalizes_nfd_heading(tmp_path: Path):
    nfd_heading = unicodedata.normalize("NFD", "서비스 추진 배경")
    p = tmp_path / "s.json"
    p.write_text(
        f'[{{"heading": {__import__("json").dumps(nfd_heading)}, "body": "본문"}}]',
        encoding="utf-8",
    )
    sections, _ = build_hwpx.load_sections_body(str(p))
    nfc_heading = unicodedata.normalize("NFC", "서비스 추진 배경")
    assert sections[0]["heading"] == nfc_heading
    assert sections[0]["body"] == "본문"


# ── PY-04: malformed sections JSON raises (not silent empty doc) ──────────────
def test_load_sections_bad_json_raises(tmp_path: Path):
    p = tmp_path / "bad.json"
    p.write_text("not json", encoding="utf-8")
    with pytest.raises(build_hwpx.SectionsParseError):
        build_hwpx.load_sections_body(str(p))


def test_load_sections_non_array_raises(tmp_path: Path):
    p = tmp_path / "obj.json"
    p.write_text('{"heading": "x"}', encoding="utf-8")
    with pytest.raises(build_hwpx.SectionsParseError):
        build_hwpx.load_sections_body(str(p))


def test_load_sections_none_path_returns_empty():
    assert build_hwpx.load_sections_body(None) == (None, [])


# ── PY-03: pack_hwpx writes atomically, leaves no .tmp ────────────────────────
def test_pack_hwpx_atomic_no_tmp_leftover(tmp_path: Path):
    src = tmp_path / "src"
    (src / "Contents").mkdir(parents=True)
    (src / "mimetype").write_text("application/hwp+zip", encoding="utf-8")
    (src / "Contents" / "a.xml").write_text("<root/>", encoding="utf-8")

    out = tmp_path / "out.hwpx"
    hwpx_utils.pack_hwpx(src, out)

    assert out.exists()
    with zipfile.ZipFile(out) as zf:
        assert zf.namelist()[0] == "mimetype"  # OCF: mimetype first
        assert zf.testzip() is None
    assert not list(tmp_path.glob(".out.hwpx*.tmp"))  # temp cleaned up


# ── PY-05: unpack rejects hostile archives (traversal + zip bomb) ────────────
def test_unpack_rejects_path_traversal(tmp_path: Path):
    evil = tmp_path / "evil.zip"
    with zipfile.ZipFile(evil, "w") as zf:
        zf.writestr("../escape.txt", "pwned")
    with pytest.raises(ValueError):
        hwpx_utils.unpack_hwpx(evil, tmp_path / "dest")


def test_unpack_rejects_too_many_entries(tmp_path: Path, monkeypatch):
    monkeypatch.setattr(hwpx_utils, "MAX_ZIP_ENTRIES", 3)
    bomb = tmp_path / "many.zip"
    with zipfile.ZipFile(bomb, "w") as zf:
        for i in range(5):
            zf.writestr(f"f{i}.txt", "x")
    with pytest.raises(ValueError):
        hwpx_utils.unpack_hwpx(bomb, tmp_path / "dest")


def test_unpack_rejects_oversize(tmp_path: Path, monkeypatch):
    monkeypatch.setattr(hwpx_utils, "MAX_UNCOMPRESSED_BYTES", 100)
    bomb = tmp_path / "big.zip"
    with zipfile.ZipFile(bomb, "w", zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("big.txt", "A" * 5000)  # compresses tiny, expands past the cap
    with pytest.raises(ValueError):
        hwpx_utils.unpack_hwpx(bomb, tmp_path / "dest")


# ── PY-07: XXE / entity-expansion parsing is blocked by defusedxml ───────────
def test_safe_parse_blocks_entity_expansion(tmp_path: Path):
    pytest.importorskip("defusedxml")
    billion = tmp_path / "lol.xml"
    billion.write_text(
        '<?xml version="1.0"?>'
        '<!DOCTYPE lolz [<!ENTITY lol "lol">'
        '<!ENTITY lol2 "&lol;&lol;&lol;">]>'
        '<root>&lol2;</root>',
        encoding="utf-8",
    )
    from defusedxml.common import EntitiesForbidden
    with pytest.raises(EntitiesForbidden):
        build_hwpx._safe_parse(str(billion))


# ── R5: _normalize_paragraph collapses to a single text run + single lineseg ──
def _make_para_with_two_runs_and_segs() -> ET.Element:
    p = ET.Element(f"{{{HP}}}p")
    for txt in ("first", "stale-second"):
        run = ET.SubElement(p, f"{{{HP}}}run")
        t = ET.SubElement(run, f"{{{HP}}}t")
        t.text = txt
    seg_array = ET.SubElement(p, f"{{{HP}}}linesegarray")
    for pos in ("0", "10"):
        ET.SubElement(seg_array, f"{{{HP}}}lineseg", {"textpos": pos})
    return p


def test_normalize_paragraph_single_run_and_lineseg():
    p = _make_para_with_two_runs_and_segs()
    build_hwpx._normalize_paragraph(p, "새 텍스트")

    runs = p.findall(f"{{{HP}}}run")
    assert len(runs) == 1
    t_nodes = runs[0].findall(f"{{{HP}}}t")
    assert len(t_nodes) == 1
    assert t_nodes[0].text == "새 텍스트"

    segs = p.find(f"{{{HP}}}linesegarray").findall(f"{{{HP}}}lineseg")
    assert len(segs) == 1
    assert segs[0].get("textpos") == "0"


# ── R6: full-build section↔slot parity using the real template ───────────────
@pytest.mark.skipif(not TEMPLATE.exists(), reason="template missing")
def test_build_parity_fills_bodies_no_placeholder_leak(tmp_path: Path):
    import json

    sections = [
        {"heading": "서비스 추진 배경", "body": "MARKER_ALPHA 고유 본문."},
        {"heading": "기대 효과", "body": "MARKER_BETA 두번째 본문."},
    ]
    sj = tmp_path / "sections.json"
    sj.write_text(json.dumps(sections, ensure_ascii=False), encoding="utf-8")
    out = tmp_path / "out.hwpx"

    import subprocess
    import sys as _sys

    result = subprocess.run(
        [_sys.executable, str(REPO_ROOT / "scripts" / "build_hwpx.py"),
         "--template", "gonmun", "--output", str(out),
         "--title", "테스트 제목", "--toc", "서비스 추진 배경\n기대 효과",
         "--sections-json", str(sj)],
        capture_output=True, text=True,
    )
    assert result.returncode == 0, result.stdout + result.stderr
    assert out.exists()

    with zipfile.ZipFile(out) as zf:
        section_xml = zf.read("Contents/section0.xml").decode("utf-8")

    assert "MARKER_ALPHA" in section_xml
    assert "MARKER_BETA" in section_xml
    # R6: template's own sample sentence must not leak through (no placeholder bleed)
    assert "시장 내 경쟁력" not in section_xml
    # R5 변종: 제목 아래 unmapped 부제 문단의 폰트 안내 문구도 누수 금지
    assert FONT_GUIDE_BOILERPLATE not in section_xml


# 제목 블록의 안내 문구. 어떤 슬롯에도 매핑되지 않는 문단이라 빌드가 정리하지
# 못하고 모든 생성 문서에 부제로 노출됐다 (QA 2026-07-04). 정본과 샘플이 다시
# 오염되면 즉시 잡는다.
FONT_GUIDE_BOILERPLATE = "폰트 HY헤드라인M, 크기 18"


def test_shipped_templates_have_no_font_guide_boilerplate():
    shipped = [REPO_ROOT / "templates" / "gonmun.hwpx"] + sorted(
        (REPO_ROOT / "templates" / "samples").glob("*-sample.hwpx")
    )
    assert len(shipped) >= 5, f"expected gonmun + 4 samples, got {[f.name for f in shipped]}"
    for f in shipped:
        with zipfile.ZipFile(f) as zf:
            for name in zf.namelist():
                try:
                    text = zf.read(name).decode("utf-8")
                except UnicodeDecodeError:
                    continue
                assert FONT_GUIDE_BOILERPLATE not in text, (
                    f"{f.name}:{name} 에 폰트 안내 보일러플레이트가 남아 있음"
                )


# ── B1: client pre-rendered diagram PNG is used byte-for-byte ─────────────────
def _make_png(path: Path) -> bytes:
    import struct, zlib
    w = h = 8
    raw = b"".join(b"\x00" + b"\x10\x20\x30" * w for _ in range(h))
    def chunk(t, d):
        c = t + d
        return struct.pack(">I", len(d)) + c + struct.pack(">I", zlib.crc32(c) & 0xFFFFFFFF)
    png = (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0))
        + chunk(b"IDAT", zlib.compress(raw))
        + chunk(b"IEND", b"")
    )
    path.write_bytes(png)
    return png


def test_diagram_png_bytes_prefers_client_png(tmp_path: Path):
    """A client _pngPath is embedded byte-for-byte, no cairosvg needed (B1)."""
    p = tmp_path / "client.png"
    original = _make_png(p)
    spec = {"type": "flowchart", "data": ["a"], "_pngPath": str(p)}
    assert build_hwpx._diagram_png_bytes(spec) == original


def test_diagram_png_bytes_rejects_bogus_pngpath(tmp_path: Path):
    """A non-PNG _pngPath is not used; falls back to server render (None w/o cairo)."""
    bad = tmp_path / "notpng.png"
    bad.write_bytes(b"not a real png at all")
    spec = {"type": "flowchart", "data": ["a"], "_pngPath": str(bad)}
    out = build_hwpx._diagram_png_bytes(spec)
    # Either cairosvg rendered a real PNG (if installed) or nothing (skip) — never
    # the bogus bytes.
    assert out is None or out[:8] == b"\x89PNG\r\n\x1a\n"


# ── SPEC-P1b: afterSectionId(exact)가 legacy afterSection(substring)보다 우선 ──
@pytest.mark.skipif(not TEMPLATE.exists(), reason="template missing")
def test_diagram_after_section_id_wins_over_legacy_substring(tmp_path: Path):
    import json
    import subprocess
    import sys as _sys

    png_path = tmp_path / "d.png"
    _make_png(png_path)
    payload = [
        {"id": "s1", "heading": "알파 섹션", "body": "ALPHA_BODY 본문."},
        {"id": "s2", "heading": "베타 섹션", "body": "BETA_BODY 본문."},
        {
            "_diagram": True, "type": "flowchart", "title": "T",
            # legacy 힌트는 일부러 s1(알파)을, id 는 s2(베타)를 가리키게 충돌시킨다.
            "afterSection": "알파 섹션", "afterSectionId": "s2",
            "data": ["a"], "_pngPath": str(png_path),
        },
    ]
    sj = tmp_path / "s.json"
    sj.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
    out = tmp_path / "out.hwpx"
    r = subprocess.run(
        [_sys.executable, str(REPO_ROOT / "scripts" / "build_hwpx.py"),
         "--template", "gonmun", "--output", str(out),
         "--title", "ID배치", "--sections-json", str(sj), "--doc-date", "2026.01.01"],
        capture_output=True, text=True,
    )
    assert r.returncode == 0, r.stdout + r.stderr

    with zipfile.ZipFile(out) as zf:
        xml = zf.read("Contents/section0.xml").decode("utf-8")
    # id 타깃(베타 섹션 heading) 뒤에 배치 — legacy substring 이 이겼다면
    # 알파와 베타 사이에 있었을 것이므로, 베타보다 뒤임이 id 승리의 증거다.
    assert xml.index('binItemID') > xml.index("베타 섹션")


# ── INV-3: 산출물 내부 미리보기(PrvText.txt)가 실제 내용을 반영 ───────────────
@pytest.mark.skipif(not TEMPLATE.exists(), reason="template missing")
def test_prvtext_mirrors_real_content(tmp_path: Path):
    import json
    import subprocess
    import sys as _sys

    sections = [{"heading": "프리뷰 섹션", "body": "PRV_BODY 미리보기 본문."}]
    sj = tmp_path / "s.json"
    sj.write_text(json.dumps(sections, ensure_ascii=False), encoding="utf-8")
    out = tmp_path / "out.hwpx"
    r = subprocess.run(
        [_sys.executable, str(REPO_ROOT / "scripts" / "build_hwpx.py"),
         "--template", "gonmun", "--output", str(out),
         "--title", "PRV_TITLE", "--sections-json", str(sj), "--doc-date", "2026.01.01"],
        capture_output=True, text=True,
    )
    assert r.returncode == 0, r.stdout + r.stderr

    with zipfile.ZipFile(out) as zf:
        prv = zf.read("Preview/PrvText.txt").decode("utf-8")
    assert "PRV_TITLE" in prv
    assert "프리뷰 섹션" in prv
    assert "PRV_BODY" in prv
    # 내용과 무관한 고정 보일러플레이트는 사라져야 한다.
    assert "HWPX 압축 해제" not in prv


# ── INV-5: _normalize_paragraph 적용 불가 시 경고를 남긴다 ────────────────────
def test_normalize_paragraph_warns_when_not_applicable(caplog):
    import logging as _logging

    p = ET.Element(f"{{{HP}}}p")  # run 이 전혀 없는 문단
    with caplog.at_level(_logging.WARNING):
        build_hwpx._normalize_paragraph(p, "내용")
    assert any("normalize_paragraph" in rec.message for rec in caplog.records)


# ── INV-6: 열거 번호("1.")만 남는 조각은 다음 문장에 붙는다 ───────────────────
def test_split_body_sentences_keeps_enumerators_attached():
    parts = build_hwpx._split_body_sentences("준비 단계다. 1. 자료 수집. 2. 검토를 진행한다.")
    assert parts == ["준비 단계다.", "1. 자료 수집.", "2. 검토를 진행한다."]


# 공문 날짜 표기("2026. 7. 3.")·항목 기호·약어는 문장 끝이 아니다. 예전 분리기는
# ". " 마다 잘라 날짜를 여러 문단으로 조각냈다 (docs/lessons-learned.md 2026-12-14).
@pytest.mark.parametrize("body, expected", [
    ("2026. 7. 3. 14:00에 회의를 개최하였다. 참석자는 5명이다.",
     ["2026. 7. 3. 14:00에 회의를 개최하였다.", "참석자는 5명이다."]),
    ("시행일: 2026. 12. 31.까지 제출 바랍니다. 문의는 총무과로 한다.",
     ["시행일: 2026. 12. 31.까지 제출 바랍니다.", "문의는 총무과로 한다."]),
    ("가. 추진 배경을 설명한다. 나. 세부 계획은 별첨과 같다.",
     ["가. 추진 배경을 설명한다.", "나. 세부 계획은 별첨과 같다."]),
    ("No. 3 항목은 vs. 기존안 대비 우수하다. e.g. 처리 시간이 줄었다.",
     ["No. 3 항목은 vs. 기존안 대비 우수하다.", "e.g. 처리 시간이 줄었다."]),
    ("예산은 3.5억 원이다. 전년 대비 12% 증가했다! 왜 그런가? 인건비 때문이다.",
     ["예산은 3.5억 원이다.", "전년 대비 12% 증가했다!", "왜 그런가?", "인건비 때문이다."]),
    ("제출할 것. 기한은 내일이다.", ["제출할 것.", "기한은 내일이다."]),
    ("1. 계획 수립 2. 실행 3. 평가", ["1. 계획 수립 2. 실행 3. 평가"]),
    ("", []),
    ("   \n  ", []),
])
def test_split_body_sentences_does_not_break_dates_markers_or_abbreviations(body, expected):
    assert build_hwpx._split_body_sentences(body) == expected


# 줄바꿈은 작성자가 정한 문단 구조다 — 줄 단위로만 나누고 줄 안의 문장은 합쳐 둔다.
def test_split_body_sentences_keeps_explicit_lines_as_paragraphs():
    body = "첫 문단입니다. 이어지는 문장.\n\n둘째 문단입니다."
    assert build_hwpx._split_body_sentences(body) == ["첫 문단입니다. 이어지는 문장.", "둘째 문단입니다."]
    assert build_hwpx._split_body_sentences("1.\n자료 수집\n가.\n검토") == ["1. 자료 수집", "가. 검토"]


# ── C1 regression guard: table structure survives a build ────────────────────
# The gonmun template has 2 tables / 6 cells, and its TITLE actually lives inside
# a table cell. This locks the current behavior so any future "표 셀 치환" work
# (label/value form-filling) can't silently corrupt tables or the title mapping.
@pytest.mark.skipif(not TEMPLATE.exists(), reason="template missing")
def test_table_structure_survives_build(tmp_path: Path):
    import json, subprocess
    import sys as _sys

    sections = [
        {"heading": "개요 or 목적", "body": "TBL_MARKER_A 개요 본문."},
        {"heading": "추진방안 or 본문", "body": "TBL_MARKER_B 추진 본문."},
    ]
    sj = tmp_path / "s.json"
    sj.write_text(json.dumps(sections, ensure_ascii=False), encoding="utf-8")
    out = tmp_path / "out.hwpx"
    r = subprocess.run(
        [_sys.executable, str(REPO_ROOT / "scripts" / "build_hwpx.py"),
         "--template", "gonmun", "--output", str(out),
         "--title", "TBL_TITLE_MARK", "--toc", "개요 or 목적\n추진방안 or 본문",
         "--sections-json", str(sj), "--doc-date", "2026.01.01"],
        capture_output=True, text=True,
    )
    assert r.returncode == 0, r.stdout + r.stderr

    with zipfile.ZipFile(out) as zf:
        section_xml = zf.read("Contents/section0.xml").decode("utf-8")

    # Tables are preserved, not destroyed, by the replacement pass.
    assert section_xml.count("<hp:tbl") == 2
    assert section_xml.count("<hp:tc") == 6
    # The title (which lives in a table cell) was replaced with the given title.
    assert "TBL_TITLE_MARK" in section_xml
    # AI bodies flowed in.
    assert "TBL_MARKER_A" in section_xml and "TBL_MARKER_B" in section_xml


# ── PY-P2: --doc-date makes output deterministic ─────────────────────────────
@pytest.mark.skipif(not TEMPLATE.exists(), reason="template missing")
def test_doc_date_is_deterministic(tmp_path: Path):
    import subprocess
    import sys as _sys

    def build(out):
        r = subprocess.run(
            [_sys.executable, str(REPO_ROOT / "scripts" / "build_hwpx.py"),
             "--template", "gonmun", "--output", str(out),
             "--title", "결정성", "--toc", "개요", "--doc-date", "2026.01.01"],
            capture_output=True, text=True,
        )
        assert r.returncode == 0, r.stdout + r.stderr
        with zipfile.ZipFile(out) as zf:
            return zf.read("Contents/section0.xml").decode("utf-8")

    a = build(tmp_path / "a.hwpx")
    b = build(tmp_path / "b.hwpx")
    # Same fixed date → identical section content (no now()-driven drift).
    assert a == b
    assert "2026.01.01" in a
