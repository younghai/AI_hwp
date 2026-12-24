from __future__ import annotations

import logging
import xml.etree.ElementTree as ET
from itertools import count
from pathlib import Path

from diagram_templates import CANVAS_H_MM, CANVAS_W_MM, MM, render_diagram
from hwpx.editable_tables import (
    EDITABLE_TYPES, build_diagram_table, diagram_column_widths, diagram_table_rows, table_style,
)
from hwpx.namespaces import HP, OPF, _safe_parse, qn


# Combined sections+diagrams magic-key contract is documented in server/lib/sections.js.
def _diagram_png_bytes(diag_spec: dict) -> bytes | None:
    """Return PNG bytes for one diagram (review B1).

    Priority:
      1. A client pre-rendered PNG (`_pngPath`) — the browser already rendered
         this exact diagram in the preview, so using it byte-for-byte guarantees
         "preview == download" AND needs no native cairo. This is the common path.
      2. Server-side render via cairosvg (fallback for callers that don't upload
         a PNG, or older clients). Requires libcairo; returns None if unavailable.
    """
    png_path = diag_spec.get("_pngPath")
    if png_path:
        p = Path(png_path)
        if p.is_file():
            data = p.read_bytes()
            if data[:8] == b"\x89PNG\r\n\x1a\n":  # valid PNG signature
                return data
            logging.warning("client diagram PNG at %s is not a valid PNG — falling back", png_path)

    svg_str = render_diagram(diag_spec)
    if not svg_str:
        logging.warning("render_diagram returned None for spec: %s", diag_spec)
        return None
    try:
        import cairosvg
    except (ImportError, OSError) as exc:
        logging.warning(
            "cairosvg unavailable (%s) and no client PNG — skipping diagram. "
            "Install libcairo, or upgrade the client to send pre-rendered PNGs.",
            exc,
        )
        return None
    try:
        return cairosvg.svg2png(bytestring=svg_str.encode("utf-8"), output_width=605, output_height=302)
    except Exception as exc:
        logging.warning("cairosvg failed for diagram: %s", exc)
        return None


def _cairosvg_available() -> bool:
    try:
        import cairosvg  # noqa: F401
        return True
    except (ImportError, OSError):
        return False


def _has_valid_client_png(diag_spec: dict) -> bool:
    """True iff the diagram carries a usable client pre-rendered PNG (review D2)."""
    png_path = diag_spec.get("_pngPath")
    if not png_path:
        return False
    p = Path(png_path)
    return p.is_file() and p.read_bytes()[:8] == b"\x89PNG\r\n\x1a\n"


def embed_diagrams(
    working_dir: Path,
    section_roots: list[ET.Element],
    diagrams: list[dict],
    section_headings_by_id: dict[str, ET.Element],
    expected_tables: dict | None = None,
) -> dict:
    """Place editable tables and flowchart images in the same order as the draft.

    Place ID-anchored diagrams beside the actual heading paragraph, including
    when two sections share the same heading text. Older drafts use the text hint.
    """
    uses_tables = any(spec.get("type") in EDITABLE_TYPES for spec in diagrams)
    uses_images = any(spec.get("type") not in EDITABLE_TYPES for spec in diagrams)
    report = {
        "requestedCount": len(diagrams),
        "embeddedCount": 0,
        "cairosvgAvailable": uses_images and _cairosvg_available(),
        "embedded": [],
        "skipped": [],
    }
    content_hpf = working_dir / "Contents" / "content.hpf"
    bin_dir = working_dir / "BinData"
    if uses_images:
        bin_dir.mkdir(exist_ok=True)

    top_level_paragraphs = [
        (root, paragraph) for root in section_roots for paragraph in root.findall(f"{{{HP}}}p")
    ]
    placement_by_paragraph = {
        paragraph: (root, container)
        for root, container in top_level_paragraphs for paragraph in container.iter(f"{{{HP}}}p")
    }

    hpf_tree = _safe_parse(content_hpf)
    hpf_root = hpf_tree.getroot()
    bin_counter = 1
    manifest = hpf_root.find(f"{{{OPF}}}manifest")
    existing_ids = {item.get("id", "") for item in manifest.findall(f"{{{OPF}}}item")}
    last_insertions: dict[ET.Element, ET.Element] = {}
    object_ids = {item.get("id", "") for root in section_roots for item in root.iter()}
    z_orders = {item.get("zOrder", "") for root in section_roots for item in root.iter()}
    next_id = (str(value) for value in count(1_000_000) if str(value) not in object_ids)
    next_z = (str(value) for value in count(0) if str(value) not in z_orders)
    widths = diagram_column_widths(section_roots) if uses_tables else {}
    style = table_style(_safe_parse(working_dir / "Contents" / "header.xml").getroot()) if uses_tables else None

    def place(placement, paragraphs):
        if placement is None:
            section_roots[-1].extend(paragraphs)
            return
        parent, anchor = placement
        previous = last_insertions.get(anchor, anchor)
        index = list(parent).index(previous) + 1
        parent[index:index] = paragraphs
        last_insertions[anchor] = paragraphs[-1]

    # Page content width in HWPU (A4 = 59528 wide, margins ~11338, usable ~47341+border)
    # From section0.xml observed: usable horzsize ≈ 48188
    PAGE_HORZSIZE = 48188

    # Diagram dimensions in HWPU
    diag_w = int(CANVAS_W_MM * MM)   # 160mm
    diag_h = int(CANVAS_H_MM * MM)   # 80mm

    for diag_spec in diagrams:
        after_section = diag_spec.get("afterSection", "")
        meta = {
            "type": diag_spec.get("type", ""),
            "title": diag_spec.get("title", ""),
            "afterSection": after_section,
        }
        heading = section_headings_by_id.get(diag_spec.get("afterSectionId", ""))
        placement = placement_by_paragraph.get(heading)
        if placement is None and after_section:
            placement = next((
                (root, paragraph) for root, paragraph in top_level_paragraphs
                if any(after_section in (t.text or "") for t in paragraph.iter(qn("t")))
            ), None)

        if meta["type"] in EDITABLE_TYPES:
            rows = diagram_table_rows(diag_spec)
            anchor = placement[1] if placement is not None else section_roots[-1]
            width = widths[anchor]
            if len(rows) < 2 or width < 3600:
                reason = "표에 넣을 행이 없습니다." if len(rows) < 2 else "원본 양식의 열이 너무 좁습니다."
                report["skipped"].append({**meta, "reason": reason})
                continue
            table_id = next(next_id)
            paragraphs = build_diagram_table(rows, meta["title"], width, style, table_id, next(next_z))
            place(placement, paragraphs)
            report["embeddedCount"] += 1
            entry = {**meta, "source": "native-table", "rowCount": len(rows) - 1}
            report["embedded"].append(entry)
            if expected_tables is not None:
                expected_tables[table_id] = (rows, entry)
            continue

        source = "client" if _has_valid_client_png(diag_spec) else "cairosvg"
        png_bytes = _diagram_png_bytes(diag_spec)
        if not png_bytes:
            report["skipped"].append({
                **meta,
                "reason": "PNG 확보 실패 (클라이언트 PNG 없음/무효 + cairosvg 미가용 또는 렌더 실패)",
            })
            continue

        while f"BIN{bin_counter:04d}" in existing_ids or (bin_dir / f"BIN{bin_counter:04d}.png").exists():
            bin_counter += 1
        bin_id = f"BIN{bin_counter:04d}"
        png_name = f"{bin_id}.png"
        png_path = bin_dir / png_name
        png_path.write_bytes(png_bytes)

        bin_counter += 1
        report["embeddedCount"] += 1
        report["embedded"].append({**meta, "binId": bin_id, "source": source})

        # Register in content.hpf manifest
        item_el = ET.SubElement(manifest, f"{{{OPF}}}item")
        item_el.set("id", bin_id)
        item_el.set("href", f"BinData/{png_name}")
        item_el.set("media-type", "image/png")

        # Build <hp:p> containing <hp:pic>
        pic_id = next(next_id)

        new_para_str = (
            f'<hp:p xmlns:hp="{HP}" id="0" paraPrIDRef="0" styleIDRef="0"'
            f' pageBreak="0" columnBreak="0" merged="0">'
            f'<hp:run charPrIDRef="0">'
            f'<hp:pic id="{pic_id}" zOrder="{next(next_z)}" numberingType="NONE"'
            f' textWrap="TOP_AND_BOTTOM" textFlow="BOTH_SIDES"'
            f' lock="0" dropcapstyle="None">'
            f'<hp:sz width="{diag_w}" widthRelTo="ABSOLUTE"'
            f' height="{diag_h}" heightRelTo="ABSOLUTE" protect="0"/>'
            f'<hp:pos treatAsChar="1" affectLSpacing="0" flowWithText="1"'
            f' allowOverlap="0" holdAnchorAndSO="0"'
            f' vertRelTo="PARA" horzRelTo="PARA"'
            f' vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="0"/>'
            f'<hp:outMargin left="0" right="0" top="283" bottom="283"/>'
            f'<hp:imgObject binItemID="{bin_id}" transparency="0" flipx="0" flipy="0">'
            f'<hp:winAlt left="0" right="0" top="0" bottom="0"/>'
            f'<hp:effects/>'
            f'<hp:imgFormat fileType="PNG" bitmapType="UNKNOWN" transparentColor="-1"/>'
            f'</hp:imgObject>'
            f'</hp:pic>'
            f'<hp:t/>'
            f'</hp:run>'
            f'<hp:linesegarray>'
            f'<hp:lineseg textpos="0" vertpos="0" vertsize="{diag_h}"'
            f' textheight="{diag_h}" baseline="{int(diag_h * 0.85)}"'
            f' spacing="283" horzpos="0" horzsize="{PAGE_HORZSIZE}" flags="393216"/>'
            f'</hp:linesegarray>'
            f'</hp:p>'
        )

        place(placement, [ET.fromstring(new_para_str)])

    if bin_counter > 1:
        hpf_tree.write(content_hpf, encoding="utf-8", xml_declaration=True)
    return report
