import json
import sys
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path
from typing import TypedDict


class ExpectedQuality(TypedDict, total=False):
    markers_present: list[str]
    markers_each_exact_count: int
    dates_present: list[str]
    numbers_present: list[str]
    sentences_exactly_once: list[str]
    template_leaks_forbidden: list[str]
    validation_error_count_max: int
    bindata_min_count: int


def grade_quality(
    full_text: str,
    expected: ExpectedQuality,
    validation_error_count: int,
    bindata_count: int,
) -> list[str]:
    errors: list[str] = []
    for marker in expected.get("markers_present", []):
        count = full_text.count(marker)
        wanted = expected.get("markers_each_exact_count", 1)
        if count != wanted:
            errors.append(f"marker '{marker}' expected {wanted}x, got {count}x")

    for category, literals in (
        ("date", expected.get("dates_present", [])),
        ("number", expected.get("numbers_present", [])),
        ("sentence", expected.get("sentences_exactly_once", [])),
    ):
        for literal in literals:
            count = full_text.count(literal)
            if count != 1:
                errors.append(f"{category} '{literal}' expected 1x, got {count}x")

    for leak in expected.get("template_leaks_forbidden", []):
        count = full_text.count(leak)
        if count:
            errors.append(f"template leak '{leak}' appears {count}x")

    max_errors = expected.get("validation_error_count_max", 0)
    if validation_error_count > max_errors:
        errors.append(f"validation errors {validation_error_count} > max {max_errors}")

    minimum = expected.get("bindata_min_count", 0)
    if bindata_count < minimum:
        errors.append(f"BinData entries {bindata_count} < min {minimum}")
    return errors


def read_hwpx_text(hwpx: Path) -> tuple[str, int]:
    text_nodes: list[str] = []
    with zipfile.ZipFile(hwpx) as archive:
        names = archive.namelist()
        bindata_count = sum(name.startswith("BinData/") for name in names)
        for name in names:
            if name.startswith("Contents/section") and name.endswith(".xml"):
                root = ET.fromstring(archive.read(name))
                for node in root.iter("{http://www.hancom.co.kr/hwpml/2011/paragraph}t"):
                    if node.text and node.text.strip():
                        text_nodes.append(node.text.strip())
    return "\n".join(text_nodes), bindata_count


def main(input_path: Path, response_path: Path, hwpx_path: Path) -> int:
    expected: ExpectedQuality = json.loads(input_path.read_text(encoding="utf-8"))["expected"]
    response = json.loads(response_path.read_text(encoding="utf-8"))
    full_text, bindata_count = read_hwpx_text(hwpx_path)
    errors = grade_quality(full_text, expected, response.get("validation", {}).get("errorCount", 0), bindata_count)
    if errors:
        for error in errors:
            print(f"  ✗ {error}")
        return 1
    print("  ✓ 통과")
    return 0


if __name__ == "__main__":
    sys.exit(main(Path(sys.argv[1]), Path(sys.argv[2]), Path(sys.argv[3])))
