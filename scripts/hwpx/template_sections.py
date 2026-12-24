from __future__ import annotations

from pathlib import Path, PurePosixPath
from xml.etree import ElementTree as ET

from defusedxml.common import DefusedXmlException

from hwpx.namespaces import HS, OPF, _safe_parse, qn


class TemplateSectionLayoutError(Exception):
    pass


def _normalized_href(raw_href: str) -> str:
    href = PurePosixPath(raw_href)
    if href.is_absolute() or ".." in href.parts:
        raise TemplateSectionLayoutError("템플릿의 문서 구역 경로가 올바르지 않습니다.")
    return href.as_posix()


def load_template_sections(working_dir: Path) -> list[tuple[Path, ET.ElementTree]]:
    content_path = working_dir / "Contents" / "content.hpf"
    if not content_path.is_file():
        raise TemplateSectionLayoutError("템플릿에 문서 구성 정보가 없습니다.")

    try:
        tree = _safe_parse(content_path)
    except (OSError, ET.ParseError, DefusedXmlException) as exc:
        raise TemplateSectionLayoutError("템플릿의 문서 구성 XML이 올바르지 않습니다.") from exc
    root = tree.getroot()
    manifest = root.find(f"{{{OPF}}}manifest")
    spine = root.find(f"{{{OPF}}}spine")
    if manifest is None or spine is None:
        raise TemplateSectionLayoutError("템플릿의 문서 구성 정보가 올바르지 않습니다.")

    items: dict[str, str] = {}
    for item in manifest.findall(f"{{{OPF}}}item"):
        item_id = item.get("id", "").strip()
        href = item.get("href", "").strip()
        if not item_id or not href or item_id in items:
            raise TemplateSectionLayoutError("템플릿의 manifest 구성이 올바르지 않습니다.")
        items[item_id] = _normalized_href(href)

    spine_hrefs: list[str] = []
    for itemref in spine.findall(f"{{{OPF}}}itemref"):
        idref = itemref.get("idref", "").strip()
        if idref not in items:
            raise TemplateSectionLayoutError("템플릿의 spine 참조가 manifest와 일치하지 않습니다.")
        href = items[idref]
        if href.startswith("Contents/section") and href.endswith(".xml"):
            spine_hrefs.append(href)

    manifest_hrefs = sorted(
        href
        for href in items.values()
        if href.startswith("Contents/section") and href.endswith(".xml")
    )
    actual_hrefs = sorted(
        path.relative_to(working_dir).as_posix()
        for path in (working_dir / "Contents").glob("section*.xml")
        if path.is_file()
    )
    if "Contents/section0.xml" not in actual_hrefs or manifest_hrefs != actual_hrefs or sorted(spine_hrefs) != actual_hrefs:
        raise TemplateSectionLayoutError("템플릿의 문서 구역 manifest, spine, 파일 구성이 일치하지 않습니다.")

    sections = []
    for href in spine_hrefs:
        section_path = working_dir / href
        try:
            section = _safe_parse(section_path)
        except (OSError, ET.ParseError, DefusedXmlException) as exc:
            raise TemplateSectionLayoutError("템플릿의 문서 구역 XML이 올바르지 않습니다.") from exc
        if section.getroot().tag != qn("sec", HS):
            raise TemplateSectionLayoutError("템플릿의 문서 구역 XML이 올바르지 않습니다.")
        sections.append((section_path, section))
    return sections
