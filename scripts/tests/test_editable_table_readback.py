import json
import sys
from pathlib import Path
from zipfile import ZipFile

import pytest

import build_hwpx
from hwpx.editable_tables import TableVerificationError


def test_saved_cell_mismatch_preserves_previous_file(tmp_path, monkeypatch):
    fixture = Path(__file__).resolve().parents[2] / "testdata/golden/06-editable-tables/input.json"
    request = json.loads(fixture.read_text())["request"]
    spec = tmp_path / "sections.json"
    spec.write_text(json.dumps([*request["sections"], *[dict(d, _diagram=True) for d in request["diagrams"]]]))
    output = tmp_path / "result.hwpx"
    output.write_bytes(b"previous result")
    pack = build_hwpx.pack_hwpx

    def change_last_cell(working, staged):
        pack(working, staged)
        broken = tmp_path / "broken.hwpx"
        with ZipFile(staged) as source, ZipFile(broken, "w") as target:
            for member in source.infolist():
                data = source.read(member)
                if member.filename == "Contents/section0.xml":
                    last = "최종 확인 &amp; 승인".encode()
                    assert last in data
                    data = data.replace(last, b"changed")
                target.writestr(member, data)
        broken.replace(staged)

    monkeypatch.setattr(build_hwpx, "pack_hwpx", change_last_cell)
    monkeypatch.setattr(sys, "argv", ["build_hwpx", "--output", str(output), "--sections-json", str(spec)])
    with pytest.raises(TableVerificationError, match="9행 2열"):
        build_hwpx.run()
    assert output.read_bytes() == b"previous result"
