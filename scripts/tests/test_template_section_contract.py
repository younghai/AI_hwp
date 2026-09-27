from __future__ import annotations

import subprocess
import sys
import zipfile
from pathlib import Path
from xml.etree import ElementTree as ET


REPO_ROOT = Path(__file__).resolve().parent.parent.parent
TEMPLATE = REPO_ROOT / "templates" / "gonmun.hwpx"
BUILD = REPO_ROOT / "scripts" / "build_hwpx.py"
VERIFY = REPO_ROOT / "tools" / "verify-hwpx-markers.py"
OPF = "http://www.idpf.org/2007/opf/"


def _make_two_section_template(tmp_path: Path) -> Path:
    output = tmp_path / "two-sections.hwpx"
    with zipfile.ZipFile(TEMPLATE) as source, zipfile.ZipFile(output, "w") as target:
        for info in source.infolist():
            payload = source.read(info.filename)
            if info.filename == "Contents/content.hpf":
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
                ET.SubElement(spine, f"{{{OPF}}}itemref", {"idref": "section1", "linear": "yes"})
                payload = ET.tostring(root, encoding="utf-8", xml_declaration=True)
            target.writestr(info, payload)
        stale = source.read("Contents/section0.xml").replace(
            b"</hs:sec>", b"<hp:p><hp:run><hp:t>SECOND_SECTION_MARKER</hp:t></hp:run></hp:p></hs:sec>"
        )
        target.writestr("Contents/section1.xml", stale)
    return output


def test_build_rejects_multi_section_template_before_output(tmp_path: Path) -> None:
    template = _make_two_section_template(tmp_path)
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


def test_marker_verifier_reads_every_section(tmp_path: Path) -> None:
    template = _make_two_section_template(tmp_path)

    result = subprocess.run(
        [sys.executable, str(VERIFY), str(template), "SECOND_SECTION_MARKER"],
        capture_output=True,
        text=True,
        check=False,
    )

    assert result.returncode == 0, result.stdout + result.stderr
