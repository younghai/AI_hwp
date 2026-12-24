from __future__ import annotations

import json
import subprocess
import sys
import zipfile
from copy import deepcopy
from pathlib import Path
from xml.etree import ElementTree as ET

from hwpx.namespaces import HP, OPF, qn


REPO_ROOT = Path(__file__).resolve().parent.parent.parent
TEMPLATE = REPO_ROOT / "templates" / "gonmun.hwpx"
BUILD = REPO_ROOT / "scripts" / "build_hwpx.py"
VERIFY = REPO_ROOT / "tools" / "verify-hwpx-markers.py"
DIAGRAM = REPO_ROOT / "testdata" / "golden" / "03-diagram-docfields" / "diagram-0.png"


def _make_two_section_template(tmp_path: Path, *, declare_second: bool = True, valid_root: bool = True) -> Path:
    output = tmp_path / "two-sections.hwpx"
    with zipfile.ZipFile(TEMPLATE) as source, zipfile.ZipFile(output, "w") as target:
        first = ET.fromstring(source.read("Contents/section0.xml"))
        second = ET.Element(first.tag if valid_root else "unrelated", first.attrib)
        section_start = deepcopy(first[0])
        for run in section_start.findall(qn("run")):
            for node in list(run):
                if node.tag != qn("secPr"):
                    run.remove(node)
        ctrl = ET.SubElement(section_start.find(qn("run")), qn("ctrl"))
        header = ET.SubElement(ctrl, qn("header"), {"applyPageType": "BOTH"})
        header_paragraph = ET.SubElement(ET.SubElement(header, qn("subList")), qn("p"))
        ET.SubElement(ET.SubElement(header_paragraph, qn("run")), qn("t")).text = "KEEP_SECOND_HEADER"
        second.append(section_start)
        for paragraph in list(first)[7:]:
            first.remove(paragraph)
            second.append(paragraph)
        second[2].find(f".//{{{HP}}}t").text = "SECOND_SECTION_MARKER"

        for info in source.infolist():
            payload = source.read(info.filename)
            if info.filename == "Contents/section0.xml":
                payload = ET.tostring(first, encoding="utf-8", xml_declaration=True)
            elif info.filename == "Contents/header.xml":
                root = ET.fromstring(payload)
                root.set("secCnt", "2")
                payload = ET.tostring(root, encoding="utf-8", xml_declaration=True)
            elif info.filename == "Contents/content.hpf":
                root = ET.fromstring(payload)
                manifest = root.find(f"{{{OPF}}}manifest")
                spine = root.find(f"{{{OPF}}}spine")
                assert manifest is not None
                assert spine is not None
                ET.SubElement(
                    manifest,
                    f"{{{OPF}}}item",
                    {
                        "id": "section1",
                        "href": "Contents/section1.xml",
                        "media-type": "application/xml",
                    },
                )
                if declare_second:
                    ET.SubElement(spine, f"{{{OPF}}}itemref", {"idref": "section1", "linear": "yes"})
                payload = ET.tostring(root, encoding="utf-8", xml_declaration=True)
            target.writestr(info, payload)
        target.writestr("Contents/section1.xml", ET.tostring(second, encoding="utf-8", xml_declaration=True))
    return output


def test_build_updates_both_xml_sections_and_anchors_diagram_by_id(tmp_path: Path) -> None:
    template = _make_two_section_template(tmp_path)
    sections = tmp_path / "sections.json"
    sections.write_text(json.dumps([
        {"id": "first", "heading": "같은 제목", "body": "FIRST_BODY."},
        {"id": "second", "heading": "같은 제목", "body": "SECOND_BODY."},
        {"_diagram": True, "type": "flowchart", "title": "Diagram", "data": ["A"],
         "afterSectionId": "second", "afterSection": "같은 제목", "_pngPath": str(DIAGRAM)},
    ]), encoding="utf-8")
    output = tmp_path / "out.hwpx"
    result = subprocess.run(
        [sys.executable, str(BUILD), "--template-file", str(template), "--output", str(output),
         "--title", "다중 구역", "--sections-json", str(sections)],
        capture_output=True, text=True,
    )
    assert result.returncode == 0, result.stdout + result.stderr

    with zipfile.ZipFile(output) as archive:
        first = archive.read("Contents/section0.xml").decode("utf-8")
        second = archive.read("Contents/section1.xml").decode("utf-8")
        assert archive.read("BinData/BIN0001.png") == DIAGRAM.read_bytes()
    assert first.count("FIRST_BODY") == second.count("SECOND_BODY") == 1
    assert "SECOND_BODY" not in first and "FIRST_BODY" not in second
    assert "binItemID" not in first and 'binItemID="BIN0001"' in second
    assert "SECOND_SECTION_MARKER" not in second and "사업예산" not in second
    assert "KEEP_SECOND_HEADER" in second
    assert first.count("<hp:secPr") == second.count("<hp:secPr") == 1


def test_build_rejects_section_missing_from_spine_before_output(tmp_path: Path) -> None:
    template = _make_two_section_template(tmp_path, declare_second=False)
    output = tmp_path / "out.hwpx"

    result = subprocess.run(
        [
            sys.executable,
            str(BUILD),
            "--template-file",
            str(template),
            "--output",
            str(output),
            "--title",
            "다중 섹션 거절",
        ],
        capture_output=True,
        text=True,
        check=False,
    )

    assert result.returncode == 2
    assert "UNSUPPORTED_SECTION_LAYOUT" in result.stdout
    assert not output.exists()


def test_build_rejects_invalid_section_root_before_output(tmp_path: Path) -> None:
    template = _make_two_section_template(tmp_path, valid_root=False)
    output = tmp_path / "out.hwpx"
    result = subprocess.run(
        [sys.executable, str(BUILD), "--template-file", str(template), "--output", str(output)],
        capture_output=True, text=True,
    )
    assert result.returncode == 2
    assert "UNSUPPORTED_SECTION_LAYOUT" in result.stdout
    assert not output.exists()


def test_marker_verifier_reads_every_section(tmp_path: Path) -> None:
    template = _make_two_section_template(tmp_path)

    result = subprocess.run(
        [sys.executable, str(VERIFY), str(template), "SECOND_SECTION_MARKER"],
        capture_output=True,
        text=True,
        check=False,
    )

    assert result.returncode == 0, result.stdout + result.stderr
