import xml.etree.ElementTree as ET
import zipfile

from hwpx.namespaces import HS, qn
from validators.content import validate_content


def _paragraph(parent, text):
    paragraph = ET.SubElement(parent, qn("p"))
    run = ET.SubElement(paragraph, qn("run"))
    ET.SubElement(run, qn("t")).text = text
    return paragraph


def _add_table(section, rows):
    paragraph = ET.SubElement(section, qn("p"))
    run = ET.SubElement(paragraph, qn("run"))
    table = ET.SubElement(run, qn("tbl"))
    for values in rows:
        row = ET.SubElement(table, qn("tr"))
        for value in values:
            cell = ET.SubElement(row, qn("tc"))
            _paragraph(ET.SubElement(cell, qn("subList")), value)


def _validate(tmp_path, section):
    path = tmp_path / "document.hwpx"
    with zipfile.ZipFile(path, "w") as archive:
        archive.writestr("Contents/section0.xml", ET.tostring(section))
    return validate_content(path)


def test_prose_content_checks_are_actionable_warnings(tmp_path):
    section = ET.Element(qn("sec", HS))
    _paragraph(section, "재료비 30만 원과 운영비 20만 원의 총합은 60만 원입니다.")
    _paragraph(section, "담당자는 ○○로 기입합니다.")
    _paragraph(section, "[작성 안내] 검토 일자를 작성하세요.")
    _paragraph(section, "사업명은 ○○ 문화 사업입니다.")
    _paragraph(section, "재료비 30만 원과 운영비 200,000원의 합계는 50만 원입니다.")
    _paragraph(section, "설비비 1억 2,000만 원과 운영비 500만 원의 합계는 117,000,000원입니다.")

    report = _validate(tmp_path, section)

    assert report.ok
    assert [v.code for v in report.violations] == ["V14002", "V14001", "V14004"]
    assert "600,000원 · 계산 500,000원" in report.violations[0].message
    assert report.violations[1].location == "section0 · 문단 2"


def test_table_checks_explicit_units_and_required_cell_at_their_locations(tmp_path):
    section = ET.Element(qn("sec", HS))
    _add_table(section, [("항목", "금액 (만 원)"), ("재료비", "30"), ("운영비", "20"), ("합계", "60")])
    _add_table(section, [("항목", "예산 (원)"), ("재료비", "300,000"), ("운영비", "200,000"), ("합계", "500,000")])
    _add_table(section, [("항목", "금액 (만원)"), ("재료비", "30원"), ("운영비", "20"), ("합계", "60")])
    _add_table(section, [("담당자 [필수]", ""), ("기한", "")])

    report = _validate(tmp_path, section)

    assert [(v.code, v.location) for v in report.violations] == [
        ("V14002", "section0 · 표 1 · 4행 2열"),
        ("V14006", "section0 · 표 3 · 2행 2열"),
        ("V14001", "section0 · 표 4 · 1행 2열"),
    ]
    assert report.budget_checks == {"matched": 1, "mismatch": 1, "manual": 1}


def test_budget_checks_quantity_price_total_and_units(tmp_path):
    section = ET.Element(qn("sec", HS))
    header = ["품목", "수량", "단가(원)", "금액(원)"]
    detail = [["자료 제작", "2", "150,000", "300,000"], ["운영", "1", "200,000", "200,000"]]
    _add_table(section, [header, *detail, ["합계", "", "", "600,000"]])
    _add_table(section, [header, *detail, ["합계", "", "", "500,000"]])
    _add_table(section, [header, ["자료", "2", "150,000", "200,000"], ["합계", "", "", "200,000"]])
    _add_table(section, [header, ["자료", "2", "견적 확인", "300,000"], ["합계", "", "", "300,000"]])
    report = _validate(tmp_path, section)
    assert report.budget_checks == {"mismatch": 2, "matched": 1, "manual": 1}
    assert [(w.code, w.location) for w in report.violations] == [
        ("V14002", "section0 · 표 1 · 4행 4열"),
        ("V14002", "section0 · 표 3 · 2행 4열"),
        ("V14006", "section0 · 표 4 · 2행 3열"),
    ]
    assert "차이 100,000원" in report.violations[0].message
    assert "수량 × 단가" in report.violations[1].message
