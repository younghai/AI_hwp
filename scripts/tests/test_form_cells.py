from copy import copy
from pathlib import Path
from zipfile import ZipFile
from xml.etree import ElementTree as ET

import pytest

import form_cells
from form_cells import FormError, FormVerificationError, process_form
from hwpx.namespaces import qn


SAMPLE = Path(__file__).resolve().parents[2] / "templates/samples/gonmun-contact-sample.hwpx"


def test_only_selected_duplicate_changes(tmp_path):
    spec = process_form(SAMPLE)
    contacts = [c for c in spec["cells"] if c["label"] == "담당자"]
    assert [(c["row"], c["column"], c["original"]) for c in contacts] == [(1, 2, "기획팀"), (2, 2, "운영팀")]
    change = {"id": contacts[1]["id"], "value": "지원팀 & <검토>"}
    output = tmp_path / "out.hwpx"
    result = process_form(SAMPLE, patch={"sourceHash": spec["sourceHash"], "changes": [change]}, output=output)
    assert result["changedCells"] == [{**contacts[1], **change}]
    assert result["verifiedCellCount"] == len(spec["cells"])
    with ZipFile(SAMPLE) as src, ZipFile(output) as out:
        assert set(src.namelist()) == set(out.namelist())
        section = "Contents/section0.xml"
        assert {n for n in src.namelist() if src.read(n) != out.read(n)} == {section, "Preview/PrvText.txt"}
        original, edited = src.read(section), out.read(section)
        # Compare untouched source bytes including all row/cell definitions and section controls.
        def without_edited_paragraph(data, marker):
            before, _, after = data.partition(marker)
            return before[:before.rindex(b"<hp:p ")] + after[after.index(b"</hp:p>") + len(b"</hp:p>"):]
        assert without_edited_paragraph(original, "운영팀".encode()) == without_edited_paragraph(edited, "지원팀".encode())
        texts = [n.text for n in ET.fromstring(edited).iter(qn("t"))]
        assert texts.count("기획팀") == texts.count(change["value"]) == 1
        assert "운영팀" not in texts


@pytest.mark.parametrize("case", ["stale", "missing", "duplicate", "invalid-text"])
def test_invalid_mapping_never_writes_a_partial_file(tmp_path, case):
    spec = process_form(SAMPLE)
    change = {"id": spec["cells"][0]["id"], "value": "변경"}
    patch = {"sourceHash": spec["sourceHash"], "changes": [change]}
    if case == "stale":
        patch["sourceHash"] = "invalid"
    elif case == "missing":
        change["id"] = "9.9.9.9"
    elif case == "invalid-text":
        change["value"] = "줄\n바꿈"
    else:
        patch["changes"].append(change)
    out = tmp_path / "out.hwpx"
    with pytest.raises(FormError):
        process_form(SAMPLE, patch=patch, output=out)
    assert not out.exists()


def test_section_order_and_header_table_are_preserved(tmp_path):
    from hwpx.namespaces import OPF

    original = tmp_path / "two.hwpx"
    with ZipFile(SAMPLE) as src, ZipFile(original, "w") as out:
        for name in src.namelist():
            data = src.read(name)
            if name == "Contents/content.hpf":
                root = ET.fromstring(data)
                manifest = root.find(qn("manifest", OPF))
                ET.SubElement(manifest, qn("item", OPF), id="section1", href="Contents/section1.xml")
                spine = root.find(qn("spine", OPF))
                first = next(i for i, item in enumerate(spine) if item.get("idref") == "section0")
                spine.insert(first, ET.Element(qn("itemref", OPF), {"idref": "section1"}))
                data = ET.tostring(root, encoding="utf-8")
            out.writestr(copy(src.getinfo(name)), data)
        section = ET.fromstring(src.read("Contents/section0.xml"))
        paragraph = section.find(qn("p"))
        ctrl = ET.SubElement(paragraph.find(qn("run")), qn("ctrl"))
        header = ET.SubElement(ctrl, qn("header"))
        head_p = ET.SubElement(ET.SubElement(header, qn("subList")), qn("p"))
        head_run = ET.SubElement(head_p, qn("run"))
        ET.SubElement(head_run, qn("t")).text = "머리말 보존"
        head_run.append(section.findall("./" + "/".join(map(qn, ("p", "run", "tbl"))))[1])
        out.writestr("Contents/section1.xml", ET.tostring(section, encoding="utf-8"))

    spec = process_form(original)
    contacts = [c for c in spec["cells"] if c["label"] == "담당자"]
    assert [(c["section"], c["row"]) for c in contacts] == [(1, 1), (1, 2), (2, 1), (2, 2)]
    output = tmp_path / "filled.hwpx"
    process_form(original, patch={"sourceHash": spec["sourceHash"], "changes": [
        {"id": contacts[1]["id"], "value": "다른 담당자"}]}, output=output)
    with ZipFile(original) as src, ZipFile(output) as out:
        assert src.read("Contents/section0.xml") == out.read("Contents/section0.xml")
        changed = out.read("Contents/section1.xml")
        assert "다른 담당자".encode() in changed
        header_bytes = src.read("Contents/section1.xml").split(b"<hp:header>")[1].split(b"</hp:header>")[0]
        assert header_bytes in changed


@pytest.mark.parametrize(("before", "after", "location"), [
    ("사업지원팀", "저장 누락", "2행 2열"),       # selected cell
    ("기획팀", "다른 팀", "1행 2열"),           # untouched cell
    ('colAddr="1" rowAddr="1"', 'colAddr="1" rowAddr="9"', "10행 2열"),
])
def test_packed_output_mismatch_prevents_publication(tmp_path, monkeypatch, before, after, location):
    spec = process_form(SAMPLE)
    contacts = [c for c in spec["cells"] if c["label"] == "담당자"]
    patch = {"sourceHash": spec["sourceHash"], "changes": [{"id": contacts[1]["id"], "value": "사업지원팀"}]}
    original_pack = form_cells.pack_hwpx

    def pack_with_mismatch(working, dest):
        # Change only the bytes in the output archive, after the in-memory edit succeeded.
        original_pack(working, dest)
        damaged = tmp_path / "damaged.hwpx"
        with ZipFile(dest) as src, ZipFile(damaged, "w") as out:
            for info in src.infolist():
                data = src.read(info)
                if info.filename == "Contents/section0.xml":
                    assert before.encode() in data
                    data = data.replace(before.encode(), after.encode(), 1)
                out.writestr(copy(info), data)
        damaged.replace(dest)

    monkeypatch.setattr(form_cells, "pack_hwpx", pack_with_mismatch)
    output = tmp_path / "existing.hwpx"
    output.write_bytes(b"previous result")
    with pytest.raises(FormVerificationError, match=location):
        process_form(SAMPLE, patch=patch, output=output)
    assert output.read_bytes() == b"previous result"
    assert not list(tmp_path.glob(".form-check-*"))
