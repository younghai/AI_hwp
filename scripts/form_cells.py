"""Inspect and fill addressed plain-text cells without rebuilding an uploaded form."""
from __future__ import annotations

import argparse
import hashlib
import json
import re
import sys
import tempfile
from pathlib import Path
from xml.etree import ElementTree as ET
from xml.parsers import expat
from zipfile import BadZipFile, ZipFile

from defusedxml.common import DefusedXmlException
from defusedxml.ElementTree import parse
from hwpx.namespaces import HP, qn
from hwpx.paragraphs import _normalize_paragraph
from hwpx.template_sections import load_template_sections, TemplateSectionLayoutError
from office.hwpx_utils import pack_hwpx, unpack_hwpx


class FormError(ValueError):
    pass


def plain_paragraph(cell):
    sub = cell.find(qn("subList"))
    if sub is None or len(sub) != 1 or sub[0].tag != qn("p"):
        return None
    p = sub[0]
    runs = p.findall(qn("run"))
    if not runs or any(child.tag not in (qn("run"), qn("linesegarray")) for child in p):
        return None
    if any(t.tag != qn("t") or len(t) for run in runs for t in run):
        return None
    return p


BODY_TABLES = "./" + "/".join(map(qn, ("p", "run", "tbl")))


def section_cells(tree, section):
    # Tables in headers, text boxes and nested controls are outside the body form.
    for table, tbl in enumerate(tree.findall(BODY_TABLES), 1):
        for row in tbl.findall(qn("tr")):
            cells = row.findall(qn("tc"))
            for left, right in zip(cells[::2], cells[1::2]):
                label_p, value_p = plain_paragraph(left), plain_paragraph(right)
                if label_p is None or value_p is None:
                    continue
                label = "".join(t.text or "" for t in label_p.iter(qn("t"))).strip()
                value = "".join(t.text or "" for t in value_p.iter(qn("t")))
                addr = right.find(qn("cellAddr"))
                if not label or addr is None:
                    continue
                coordinates = [addr.get(k, "") for k in ("rowAddr", "colAddr")]
                if not all(re.fullmatch(r"[0-9]{1,5}", n) for n in coordinates):
                    continue
                r, c = (int(n) + 1 for n in coordinates)
                key = f"{section}.{table}.{r}.{c}"
                yield ({"id": key, "section": section, "table": table, "row": r, "column": c,
                        "label": label, "original": value}, value_p)


def form_candidates(sections):
    candidates = {}
    for section, (_, tree) in enumerate(sections, 1):
        for info, paragraph in section_cells(tree, section):
            key = info["id"]
            if key in candidates:
                raise FormError("같은 표에 중복된 셀 주소가 있어 입력 위치를 확정할 수 없습니다.")
            candidates[key] = (info, paragraph)
    return candidates


class FormVerificationError(Exception):
    pass


def verify_saved_cells(archive_path, manifest, section_paths, originals, requested):
    """Verify addresses and values against the actual packaged document, in spine order."""
    confirmed = {}
    checked = set()
    with ZipFile(archive_path) as archive:
        members = archive.namelist()
        saved_sections = {name for name in members if re.fullmatch(r"Contents/section[^/]*\.xml", name)}
        if (len(members) != len(set(members)) or saved_sections != set(section_paths)
                or archive.read("Contents/content.hpf") != manifest):
            raise FormVerificationError("저장한 파일의 구역 구성이 원본과 다릅니다.")
        for section, name in enumerate(section_paths, 1):
            with archive.open(name) as stream:
                tree = parse(stream)
            for saved, _ in section_cells(tree, section):
                key = saved["id"]
                original = originals.get(key)
                location = f"구역 {section} · 표 {saved['table']} · {saved['row']}행 {saved['column']}열"
                if original is None or key in checked or saved["label"] != original["label"]:
                    raise FormVerificationError(f"{location}의 입력 칸 구성이 원본과 다릅니다.")
                if saved["original"] != requested.get(key, original["original"]):
                    raise FormVerificationError(f"{location}에 저장된 값이 예상한 값과 다릅니다.")
                if key in requested:
                    confirmed[key] = {**original, "value": saved["original"]}
                checked.add(key)
    for key in originals.keys() - checked:
        missing = originals[key]
        raise FormVerificationError(f"구역 {missing['section']} · 표 {missing['table']} · "
                                    f"{missing['row']}행 {missing['column']}열을 저장한 파일에서 찾을 수 없습니다.")
    return {"changedCells": [confirmed[key] for key in requested], "verifiedCellCount": len(checked)}


def write_selected_paragraphs(path, tree, selected):
    # ElementTree drops some namespace declarations and extension markup when saving
    # an entire section. Splice only edited paragraphs into the original UTF-8 XML.
    original = path.read_bytes()
    if b'\x00' in original[:4]:
        raise FormError("선택한 구역을 UTF-8 HWPX로 저장한 뒤 다시 시도해 주세요.")
    paragraphs = iter(tree.iter(qn("p")))
    parser = expat.ParserCreate(namespace_separator="|")
    stack, replacements = [], []

    def start(name, attrs):
        if name == HP + "|p":
            stack.append((next(paragraphs), parser.CurrentByteIndex))

    def end(name):
        if name != HP + "|p":
            return
        paragraph, first = stack.pop()
        if paragraph in selected:
            # Every editable paragraph contains a run, so its closing tag is explicit.
            last = original.index(b">", parser.CurrentByteIndex) + 1
            paragraph.tail = None
            replacements.append((first, last, ET.tostring(paragraph, encoding="utf-8")))

    def check_encoding(version, encoding, standalone):
        if encoding and encoding.lower().replace("-", "") != "utf8":
            raise FormError("선택한 구역을 UTF-8 HWPX로 저장한 뒤 다시 시도해 주세요.")

    parser.StartElementHandler, parser.EndElementHandler = start, end
    parser.XmlDeclHandler = check_encoding
    parser.StartDoctypeDeclHandler = reject_doctype
    parser.Parse(original, True)
    if len(replacements) != len(selected):
        raise FormError("선택한 문단 위치를 확인할 수 없습니다.")
    with path.open("wb") as out:
        cursor = 0
        for first, last, replacement in replacements:
            out.write(original[cursor:first])
            out.write(replacement)
            cursor = last
        out.write(original[cursor:])


def reject_doctype(*_):
    raise FormError("문서 형식 선언이 있는 구역은 양식 입력을 지원하지 않습니다.")


def process_form(source, *, patch=None, output=None):
    digest = hashlib.sha256(source.read_bytes()).hexdigest()
    with tempfile.TemporaryDirectory(prefix="form-cells-") as tmp:
        working = Path(tmp)
        unpack_hwpx(source, working)
        sections = load_template_sections(working)
        candidates = form_candidates(sections)
        if output is None:
            return {"sourceHash": digest, "cells": [info for info, _ in candidates.values()]}
        if not isinstance(patch, dict) or patch.get("sourceHash") != digest:
            raise FormError("분석한 양식과 원본 파일이 다릅니다. 입력 칸을 다시 확인해 주세요.")
        changes = patch.get("changes")
        if not isinstance(changes, list) or not changes or len(changes) > len(candidates):
            raise FormError("변경할 입력 칸을 확인해 주세요.")
        manifest = (working / "Contents/content.hpf").read_bytes()
        requested, selected = {}, {}
        for change in changes:
            key = change.get("id") if isinstance(change, dict) else None
            if not isinstance(key, str) or key not in candidates or key in requested:
                raise FormError("선택한 칸의 위치가 중복되거나 원본에 없습니다.")
            info, paragraph = candidates[key]
            value = change.get("value")
            if not isinstance(value, str) or len(value) > 1000 or re.search(r"[\x00-\x1f\ud800-\udfff\ufffe\uffff]", value):
                raise FormError("한 칸에는 줄바꿈 없이 최대 1,000자까지 입력할 수 있습니다.")
            if value == info["original"]:
                raise FormError("원래 값과 동일한 칸이 변경 목록에 있습니다.")
            requested[key] = value
            _normalize_paragraph(paragraph, value)
            selected.setdefault(info["section"], set()).add(paragraph)
        for section, paragraphs in selected.items():
            path, tree = sections[section - 1]
            write_selected_paragraphs(path, tree, paragraphs)
        preview = working / "Preview" / "PrvText.txt"
        if preview.is_file():
            lines = ("".join(t.text or "" for run in p.findall(qn("run")) for t in run.findall(qn("t")))
                     for _, tree in sections for p in tree.iter(qn("p")))
            preview.write_text("\n".join(line for line in lines if line)[:4000], encoding="utf-8")
        section_paths = [path.relative_to(working).as_posix() for path, _ in sections]
        originals = {key: info for key, (info, _) in candidates.items()}
        # Publish only the bytes that passed read-back. Keep an existing output intact on failure.
        output.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(prefix=".form-check-", dir=output.parent) as tmp_out:
            staged = Path(tmp_out) / "document.hwpx"
            pack_hwpx(working, staged)
            try:
                report = verify_saved_cells(staged, manifest, section_paths, originals, requested)
            except (BadZipFile, KeyError, ET.ParseError, DefusedXmlException) as exc:
                raise FormVerificationError("저장한 파일을 다시 열어 입력 내용을 확인할 수 없습니다.") from exc
            staged.replace(output)
        return report


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("source", type=Path)
    parser.add_argument("--patch", type=Path)
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    try:
        payload = json.loads(args.patch.read_text("utf-8")) if args.patch else None
        result = process_form(args.source, patch=payload, output=args.output)
        print(json.dumps(result, ensure_ascii=False))
    except FormVerificationError as exc:
        print(json.dumps({"error": str(exc)}, ensure_ascii=False))
        sys.exit(3)
    except (FormError, TemplateSectionLayoutError) as exc:
        print(json.dumps({"error": str(exc)}, ensure_ascii=False))
        sys.exit(2)
    except (BadZipFile, ValueError, ET.ParseError, expat.ExpatError, DefusedXmlException):
        print(json.dumps({"error": "양식의 HWPX 구조를 읽을 수 없습니다."}, ensure_ascii=False))
        sys.exit(2)
