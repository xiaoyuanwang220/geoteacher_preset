#!/usr/bin/env python3
# Copyright 2026 Anthropic, PBC
# Copyright 2026 Learning Commons
# SPDX-License-Identifier: Apache-2.0

"""Render lesson JSON -> a styled, self-contained HTML page (a final deliverable in its own right).

HTML and DOCX are peers, not preview and final: teachers pick whichever suits the
occasion (screen/projector/browser print vs. re-editing in Word). The output is one
file with inline CSS and base64 images, so it can be sent, opened and printed without
any sidecar assets.

Visual design:
  - Editorial digital publication on screen: Swiss-grid sticky rail navigation,
    proportional phase-rhythm bar, tonal color hierarchy derived from `theme.primary`,
    crisp inline vector icons (never system emoji), and themed inline SVG charts.
  - Print-safe A4 fallback via `@media print`: real margins, collapsed rail, crisp borders.

Block types (canonical names; legacy aliases accepted, see ALIASES in lesson_common):
  paragraph, labeled, list, h2, h3, callout, table, cards, columns, group, page_break,
  phase_header, fill_in, instructions, workspace, checklist, source_card, fill_table,
  number_line, chart, figure

Usage:
    python render_lesson_html.py lesson.json -o lesson.html
"""
from __future__ import annotations

import argparse
import base64
import json
import re
import sys
from html import escape
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from lesson_common import (  # noqa: E402
    DEFAULT_THEME, Theme, CALLOUT_KINDS,
    btype as _btype, resolve_callout_kind as _resolve_callout_kind,
    answer_profile, expand_document, build_header, preamble_blocks, coerce_marks,
    workspace_height, normalize_text, label_text, label_sep, table_row_height,
    coerce_headers, coerce_rows,
)

FILL_IN_SIZES = {"short": "6em", "med": "14em", "long": "100%"}

# Figures. Two block types, one job each:
#   chart  — data the lesson owns: geometry is computed once in chart_bars.compute_layout
#            and drawn here as inline SVG (vector, prints without background colour).
#   figure — an existing raster image (a scanned textbook map, an exam figure): inlined
#            as base64 so the HTML stays one self-contained file.
FIGURE_MAX_WIDTH_PT = 460.8  # 6.4in — A4 width minus the 0.7in margins, with slack

# Crisp 14x14 1.5px-stroke monochrome vector icons for HTML callouts (replaces system
# emoji on screen while keeping <svg> stripped from plain-text parity checks).
_CALLOUT_SVGS = {
    "special": (
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" fill="none" '
        'stroke="currentColor" stroke-width="1.4" stroke-linecap="round" '
        'stroke-linejoin="round" aria-hidden="true">'
        '<path d="M3.5 2.5h9a1 1 0 0 1 1 1v10l-5.5-3-5.5 3v-10a1 1 0 0 1 1-1z"/></svg>'
    ),
    "student-task": (
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" fill="none" '
        'stroke="currentColor" stroke-width="1.4" stroke-linecap="round" '
        'stroke-linejoin="round" aria-hidden="true">'
        '<circle cx="8" cy="8" r="5.5"/><circle cx="8" cy="8" r="2"/>'
        '<path d="M8 1v1.5M8 13.5V15M1 8h1.5M13.5 8H15"/></svg>'
    ),
    "teacher-note": (
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" fill="none" '
        'stroke="currentColor" stroke-width="1.4" stroke-linecap="round" '
        'stroke-linejoin="round" aria-hidden="true">'
        '<path d="M2.5 3.5h11v7.5a1 1 0 0 1-1 1H6l-3.5 2.5V3.5z"/>'
        '<path d="M5.5 6.5h5M5.5 9h3.5"/></svg>'
    ),
    "student-note": (
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" fill="none" '
        'stroke="currentColor" stroke-width="1.4" stroke-linecap="round" '
        'stroke-linejoin="round" aria-hidden="true">'
        '<circle cx="8" cy="8" r="6"/><path d="M8 7.2v3.8M8 5.1h.01"/></svg>'
    ),
}

# Directory of the lesson JSON currently being rendered. Relative figure paths resolve
# from here first, so a lesson folder can carry its own assets/ next to lesson.json.
_SOURCE_DIR: Path | None = None


def _hex_rgb(hex_str: str) -> tuple[int, int, int]:
    s = str(hex_str or "").strip().lstrip("#")
    if len(s) in (3, 4):
        s = "".join(ch * 2 for ch in s[:3])
    if len(s) >= 6:
        try:
            return (int(s[0:2], 16), int(s[2:4], 16), int(s[4:6], 16))
        except ValueError:
            pass
    return (46, 125, 91)


def _mix_hex(hex_a: str, hex_b: str, weight_a: float) -> str:
    ra, ga, ba = _hex_rgb(hex_a)
    rb, gb, bb = _hex_rgb(hex_b)
    w = max(0.0, min(1.0, float(weight_a)))
    r = int(round(ra * w + rb * (1.0 - w)))
    g = int(round(ga * w + gb * (1.0 - w)))
    b = int(round(ba * w + bb * (1.0 - w)))
    return f"#{r:02X}{g:02X}{b:02X}"


def _derived_palette(theme: Theme) -> dict[str, str]:
    primary = theme.safe("primary")
    return {
        "primary": primary,
        "primary_ink": _mix_hex(primary, "#0F1714", 0.78),
        "primary_mid": _mix_hex(primary, "#FFFFFF", 0.52),
        "primary_border": _mix_hex(primary, "#FFFFFF", 0.25),
        "primary_soft": _mix_hex(primary, "#FFFFFF", 0.10),
        "primary_wash": _mix_hex(primary, "#FFFFFF", 0.045),
    }


def _asset_dirs(source_dir: Path | None) -> list[Path]:
    """Where a relative `src`/`path` in a figure block may be resolved from."""
    dirs = [Path.cwd()]
    if source_dir is not None:
        dirs.insert(0, source_dir)
    dirs.append(Path(__file__).resolve().parent)
    return dirs


def _resolve_asset(raw: str, source_dir: Path | None) -> Path | None:
    if not raw:
        return None
    p = Path(raw)
    if p.is_absolute():
        return p if p.is_file() else None
    for base in _asset_dirs(source_dir):
        cand = (base / p).resolve()
        if cand.is_file():
            return cand
    return None


def _image_data_uri(path: Path) -> str | None:
    ext = path.suffix.lower().lstrip(".")
    mime = {"png": "image/png", "jpg": "image/jpeg", "jpeg": "image/jpeg",
            "gif": "image/gif", "webp": "image/webp", "svg": "image/svg+xml"}.get(ext)
    if mime is None:
        return None
    try:
        blob = path.read_bytes()
    except OSError:
        return None
    return f"data:{mime};base64," + base64.b64encode(blob).decode("ascii")


def render_figure_block(blk: dict, source_dir: Path | None = None) -> str:
    """An existing image, inlined. Missing assets are reported, never silently dropped."""
    source_dir = source_dir if source_dir is not None else _SOURCE_DIR
    raw = str(blk.get("src") or blk.get("path") or "").strip()
    caption = str(blk.get("caption") or "").strip()
    alt = str(blk.get("alt") or caption or "插图").strip()
    cap_html = f"<div class=\"figure-caption\">{md(caption)}</div>" if caption else ""
    if not raw:
        return (f"<div class=\"figure missing\"><p class=\"figure-caption\">"
                f"图片块缺少 src 字段（alt：{md(alt)}）</p></div>")
    path = _resolve_asset(raw, source_dir)
    uri = _image_data_uri(path) if path else None
    if uri is None:
        return ("<div class=\"figure missing\"><div class=\"figure-missing-box\">"
                f"图片未能嵌入：{md(raw)}</div>"
                f"<p class=\"figure-caption\">{md(alt)}</p></div>")
    try:
        width_in = float(blk.get("width_in") or 5.6)
    except (TypeError, ValueError):
        width_in = 5.6
    width_pt = max(60.0, min(width_in * 72.0, FIGURE_MAX_WIDTH_PT))
    return (f"<figure class=\"figure\"><img src=\"{uri}\" alt=\"{escape(alt, quote=True)}\""
            f" style=\"max-width:{width_pt:.1f}pt\">{cap_html}</figure>")


def render_chart_block(blk: dict, theme: Theme | None = None) -> str:
    """A data chart: geometry from chart_bars, markup as inline SVG with theme tones."""
    try:
        import chart_bars
    except ImportError as exc:  # pragma: no cover - packaging failure, not a user error
        return (f"<div class=\"chart\"><p class=\"chart-note\">图表组件不可用："
                f"{md(str(exc))}</p></div>")
    layout = chart_bars.compute_layout(blk, width_pt=FIGURE_MAX_WIDTH_PT)
    if not layout.get("ok"):
        return (f"<div class=\"chart\"><p class=\"chart-note\">图表数据有误："
                f"{md(str(layout.get('error', '未知原因')))}</p></div>")
    pal = _derived_palette(theme or Theme(None))
    chart_colors = {
        "ink": "#191C1A",
        "bar_solid": pal["primary_ink"],
        "bar_hollow_fill": pal["primary_soft"],
        "bar_hollow_stroke": pal["primary_ink"],
        "mid": pal["primary_mid"],
        "muted": "#666D69",
        "rule": "#949C97",
        "grid": "#E5E7E2",
        "paper": "#FFFFFF",
    }
    svg = chart_bars.render_svg(layout, colors=chart_colors)
    return f"<figure class=\"chart\">{svg}</figure>"


def render_diagram_block(blk: dict, theme: Theme | None = None) -> str:
    """Geography diagram (cycle / process / zones): geometry from diagram_geo, inline SVG."""
    try:
        import diagram_geo
    except ImportError as exc:  # pragma: no cover
        return (f"<div class=\"diagram\"><p class=\"chart-note\">示意图组件不可用："
                f"{md(str(exc))}</p></div>")
    layout = diagram_geo.compute_layout(blk, width_pt=FIGURE_MAX_WIDTH_PT)
    if not layout.get("ok"):
        return (f"<div class=\"diagram\"><p class=\"chart-note\">示意图数据有误："
                f"{md(str(layout.get('error', '未知原因')))}</p></div>")
    pal = _derived_palette(theme or Theme(None))
    diag_colors = {
        "ink": "#191C1A",
        "muted": "#5C6661",
        "accent": pal["primary_ink"],
        "accent_soft": pal["primary_soft"],
        "accent_border": pal["primary_border"],
        "box_fill": "#FAFBF9",
        "box_border": "#7A8781",
        "edge": "#3D4B45",
        "grid": "#DCE2DF",
        "paper": "#FFFFFF",
    }
    svg = diagram_geo.render_svg(layout, colors=diag_colors)
    return f"<figure class=\"diagram\">{svg}</figure>"


def md(text) -> str:
    t = escape(normalize_text(text), quote=True)
    t = re.sub(r"\*\*(.+?)\*\*", r"<b>\1</b>", t)
    t = re.sub(r"(?<!\*)\*(?!\s)(.+?)(?<!\s)\*(?!\*)", r"<i>\1</i>", t)
    t = re.sub(r"[ \t]*\n[ \t]*", "<br>", t)
    return t


def answer_space(blk: dict, theme) -> str:
    """Open writing space — blank whitespace, or ruled lines for prose."""
    h = workspace_height(blk, theme)
    if blk.get("ruled", theme.ruled_default):
        gap = float(theme.answer_gap)
        n = max(2, int(round(h / gap)))
        lines = f"<div class=\"ansline\" style=\"height:{gap:g}pt\"></div>" * n
        return f"<div class=\"ans\">{lines}</div>"
    return f"<div class=\"ans unruled\" style=\"height:{h:g}pt\"></div>"


def css(theme: Theme) -> str:
    """All styling lives in theme.css (next to this script) so the designer can edit it
    directly. CSS custom properties carry the themeable palette and derived tonal steps."""
    css_path = Path(__file__).resolve().parent / "theme.css"
    base = css_path.read_text(encoding="utf-8") if css_path.exists() else ""
    if not base:
        print(f"warning: {css_path} not found — output will be unstyled", file=sys.stderr)
    try:
        title_size = float(theme.raw.get("title_size", DEFAULT_THEME["title_size"]))
    except (TypeError, ValueError):
        title_size = DEFAULT_THEME["title_size"]
    try:
        body_size = float(theme.raw.get("body_size", DEFAULT_THEME["body_size"]))
    except (TypeError, ValueError):
        body_size = DEFAULT_THEME["body_size"]
    pal = _derived_palette(theme)
    root = (
        ":root{"
        f"--primary:{pal['primary']};--primary-ink:{pal['primary_ink']};"
        f"--primary-mid:{pal['primary_mid']};--primary-border:{pal['primary_border']};"
        f"--primary-soft:{pal['primary_soft']};--primary-wash:{pal['primary_wash']};"
        f"--title-color:{theme.safe('title_color')};"
        "--canvas:#F5F5F1;--surface:#FFFFFF;--surface-subtle:#FAF9F6;"
        "--surface-muted:#F2F2EE;--ink-secondary:#333936;--hairline:#E4E6E1;"
        f"--text:{theme.safe('text')};--muted:{theme.safe('muted')};"
        f"--rule:{theme.safe('rule')};--border:{theme.safe('border')};"
        f"--title-size:{title_size}pt;--body-size:{body_size}pt"
        "}"
    )
    return root + "\n" + base


_DOWN_ARROW_SVG = (
    '<svg viewBox="0 0 12 20" width="12" height="20" aria-hidden="true">'
    '<line x1="6" y1="0" x2="6" y2="15" stroke="currentColor" stroke-width="1.35"/>'
    '<path d="M2.5 11.5L6 16.5L9.5 11.5" fill="none" stroke="currentColor" '
    'stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"/></svg>'
)


def render_visual_slot_block(blk: dict, theme: Theme) -> str:
    """Structured geography map/visual card matching _emit_visual_slot in DOCX verbatim."""
    label = str(blk.get("label") or blk.get("title") or "").strip()
    map_type = str(blk.get("map_type") or "").strip()
    raw_must = blk.get("must_show")
    if isinstance(raw_must, str):
        must_show = [raw_must.strip()] if raw_must.strip() else []
    elif isinstance(raw_must, list):
        must_show = [str(x).strip() for x in raw_must if str(x).strip()]
    else:
        must_show = []
    student_action = str(blk.get("student_action") or "").strip()
    source_hint = str(blk.get("source_hint") or "").strip()
    try:
        h = float(blk.get("height_pt") or 130)
    except (TypeError, ValueError):
        h = 130.0
    h = min(360.0, max(72.0, h))

    head_bits = []
    if label:
        head_bits.append(f'<span class="vs-title">{md(label)}</span>')
    if map_type:
        head_bits.append(f'<span class="vs-type">{md(map_type)}</span>')
    head_html = f'<div class="vs-head">{"".join(head_bits)}</div>' if head_bits else ""

    if getattr(theme, "student_doc", False):
        canvas = f'<div class="vs-canvas" style="min-height:{h:g}pt"></div>'
        act = (f'<div class="vs-action"><b>读图任务：</b>{md(student_action)}</div>'
               if student_action else "")
        return (f'<figure class="visual-slot visual-slot-student" data-visual-slot="1">'
                f'{head_html}{canvas}{act}</figure>')

    rows = []
    if must_show:
        rows.append(f'<div class="vs-row"><b>必含要素：</b>{md("；".join(must_show))}</div>')
    if student_action:
        rows.append(f'<div class="vs-row"><b>读图任务：</b>{md(student_action)}</div>')
    if source_hint:
        rows.append(f'<div class="vs-row"><b>配图建议：</b>{md(source_hint)}</div>')
    meta_html = f'<div class="vs-meta">{"".join(rows)}</div>' if rows else ""
    return (f'<figure class="visual-slot visual-slot-teacher" data-visual-slot="1">'
            f'{head_html}{meta_html}</figure>')


def _render_lesson_map(blk: dict) -> str:
    """Render a 4-column teaching-design overview flowchart (主题情境 → 四维主线 → 课后迁移)."""
    theme_ctx = str(blk.get("theme_context") or "").strip()
    cols = blk.get("columns") or ["情境脉络", "情境问题链", "教学内容", "核心素养与能力"]
    cols = [str(c) for c in cols[:4]]
    while len(cols) < 4:
        cols.append("")
    rows = blk.get("rows") or []
    after_class = str(blk.get("after_class") or "").strip()

    parts = ['<figure class="lesson-map">']
    if theme_ctx:
        parts.append(f'<div class="lm-banner lm-top">{md(theme_ctx)}</div>')
        parts.append(f'<div class="lm-bridge">{_DOWN_ARROW_SVG}</div>')

    parts.append('<div class="lm-frame">')
    head_cells = "".join(f'<div class="lm-colhead"><span>{md(c)}</span></div>' for c in cols)
    parts.append(f'<div class="lm-grid lm-head">{head_cells}</div>')

    valid_rows = [r for r in rows if isinstance(r, dict)]
    for idx, r in enumerate(valid_rows):
        stage = str(r.get("stage") or "")
        questions = str(r.get("questions") or "")
        content = str(r.get("content") or "")
        competencies = str(r.get("competencies") or "")
        cells = [
            f'<div class="lm-cell"><div class="lm-node lm-stage">{md(stage)}</div></div>',
            f'<div class="lm-cell"><div class="lm-node lm-q">{md(questions)}</div></div>',
            f'<div class="lm-cell"><div class="lm-node lm-content">{md(content)}</div></div>',
            f'<div class="lm-cell"><div class="lm-node lm-comp">{md(competencies)}</div></div>',
        ]
        parts.append(f'<div class="lm-grid lm-row">{"".join(cells)}</div>')
        if idx < len(valid_rows) - 1:
            arrows = (
                f'<div class="lm-varrow">{_DOWN_ARROW_SVG}</div>'
                f'<div class="lm-varrow">{_DOWN_ARROW_SVG}</div>'
                f'<div class="lm-varrow">{_DOWN_ARROW_SVG}</div>'
                '<div class="lm-varrow"></div>'
            )
            parts.append(f'<div class="lm-grid lm-vrow">{arrows}</div>')
    parts.append('</div>')

    if after_class:
        parts.append(f'<div class="lm-bridge">{_DOWN_ARROW_SVG}</div>')
        parts.append(f'<div class="lm-banner lm-bottom">{md(after_class)}</div>')
    parts.append('</figure>')
    return "".join(parts)


def render_block(blk: dict, theme: Theme) -> str:
    # Adding a block type or text field? Render it in render_lesson_docx.py in
    # the same commit — the html and docx renderers must emit the same text.
    t = _btype(blk)
    if t == "paragraph":
        return f"<p>{md(blk.get('text', ''))}</p>"
    if t == "labeled":
        lbl = label_text(blk)
        return f"<p><b>{md(lbl)}{label_sep(lbl)}</b> {md(blk.get('text', ''))}</p>"
    if t == "h2":
        return f"<h3 class=\"h2\">{md(blk.get('text', ''))}</h3>"
    if t == "h3":
        return f"<h4 class=\"h3\">{md(blk.get('text', ''))}</h4>"
    if t == "instructions":
        return f"<p class=\"instr\">{md(blk.get('text', ''))}</p>"
    if t in ("list", "checklist"):
        cls = ' class="check"' if t == "checklist" else ""
        tag = "ol" if blk.get("ordered") else "ul"
        items = "".join(f"<li>{md(i)}</li>" for i in blk.get("items", []))
        head = (f"<p class=\"listlabel\"><b>{md(label_text(blk))}</b></p>"
                if blk.get("label") else "")
        return f"{head}<{tag}{cls}>{items}</{tag}>"
    if t == "callout":
        text = blk.get("text") or blk.get("body") or blk.get("content") or ""
        kind = _resolve_callout_kind(blk)
        _, klass = CALLOUT_KINDS[kind]
        icon_svg = _CALLOUT_SVGS.get(kind, _CALLOUT_SVGS["student-task"])
        label = label_text(blk)
        head = (f"<div class=\"co-label\"><span class=\"co-icon\">{icon_svg}</span>"
                f"<b>{md(label)}</b></div>" if label
                else f"<div class=\"co-label\"><span class=\"co-icon\">{icon_svg}</span></div>")
        body = f"<p style=\"margin:0\">{md(text)}</p>" if text else ""
        return f"<div class=\"co {klass}\">{head}{body}</div>"
    if t == "cards":
        items = [c if isinstance(c, dict) else {"title": str(c), "text": ""}
                 for c in blk.get("items", [])]
        cards = "".join(
            "<div class=\"card\">"
            f"<div class=\"card-title\">{md(c.get('title', ''))}</div>"
            f"<div class=\"card-body\">{md(c.get('text', ''))}</div></div>"
            for c in items)
        return f"<div class=\"cards\">{cards}</div>"
    if t == "lesson_map":
        return _render_lesson_map(blk)
    if t == "fill_in":
        size = FILL_IN_SIZES.get(str(blk.get("size", "med")).lower(), FILL_IN_SIZES["med"])
        line = f"<span class=\"fillin\" style=\"width:{size}\"></span>"
        if blk.get("label"):
            return f"<p class=\"fillin-row\"><b>{md(label_text(blk))}:</b> {line}</p>"
        return f"<p class=\"fillin-row\">{line}</p>"
    if t == "phase_header":
        mins = blk.get("minutes")
        right = f"<span class=\"mins\">{md(mins)} 分钟</span>" if mins is not None else ""
        return (f"<h3 class=\"h2 phase\"><span>{md(blk.get('name', ''))}</span>"
                f"{right}</h3>")
    if t == "group":
        inner = "".join(render_block(b, theme) for b in blk.get("blocks", []))
        return f"<div style=\"page-break-inside:avoid\">{inner}</div>"
    if t == "workspace":
        return answer_space(blk, theme)
    if t == "labeled_box":
        label = md(label_text(blk))
        head = f"<p class=\"listlabel\"><b>{label}</b></p>" if label else ""
        return f"{head}{answer_space(blk, theme)}"
    if t == "page_break":
        return "<hr class=\"pagebreak\">"
    if t == "table":
        headers = coerce_headers(blk.get("headers"))
        head = ""
        if headers:
            head = ("<thead><tr>"
                    + "".join(f"<th scope=\"col\">{md(str(h).rstrip(': '))}</th>"
                              for h in headers)
                    + "</tr></thead>")
        rows = []
        for r in coerce_rows(blk.get("rows")):
            r = ["" if str(c).strip().strip("_") == "" and "_" in str(c) else c for c in r]
            full_blank = not any(str(c).strip() for c in r)
            row_h = table_row_height(blk, theme, full_blank=full_blank)
            cells = []
            for c in r:
                style = ""
                if not str(c).strip():
                    style = f" style=\"height:{row_h:g}pt\""
                cells.append(f"<td{style}>{md(c)}</td>")
            rows.append("<tr>" + "".join(cells) + "</tr>")
        classes = [] if headers else ["headless"]
        if blk.get("display") == "large":
            classes.append("display-large")
        klass = f" class=\"{' '.join(classes)}\"" if classes else ""
        body = ("<tbody>" + "".join(rows) + "</tbody>") if rows else ""
        return f"<table{klass}>{head}{body}</table>"
    if t == "columns":
        left = "".join(render_block(b, theme) for b in blk.get("left", []))
        right = "".join(render_block(b, theme) for b in blk.get("right", []))
        return f"<div class=\"cols\"><div>{left}</div><div>{right}</div></div>"
    if t == "source_card":
        bits = " · ".join(md(str(blk.get(k))) for k in ("author", "date", "origin")
                          if blk.get(k))
        title = md(blk.get("title", ""))
        excerpt = md(blk.get("excerpt") or blk.get("text") or "")
        meta = f"<span class=\"sc-meta\">— {bits}</span>" if bits else ""
        raw_url = str(blk.get("url") or "").strip()
        source_link = (f"<div class=\"sc-link\">来源链接：<a href=\"{escape(raw_url, quote=True)}\">"
                       f"{escape(raw_url)}</a></div>") if raw_url else ""
        return (f"<div class=\"sourcecard\"><div class=\"sc-head\"><b>{title}</b>{meta}</div>"
                f"<div class=\"sc-body\">{excerpt}</div>{source_link}</div>")
    if t == "fill_table":
        headers = coerce_headers(blk.get("headers"))
        row_h = table_row_height(blk, theme, full_blank=True)
        head = ("<tr>" + "".join(f"<th>{md(h)}</th>" for h in headers) + "</tr>") if headers else ""
        try:
            cols = max(1, len(headers) or int(blk.get("cols") or 2))
        except (TypeError, ValueError):
            cols = 2
        cols = min(cols, 12)
        rows_val = blk.get("rows")
        if isinstance(rows_val, list):
            body = ""
            for r in coerce_rows(rows_val[:50]):
                cells = r[:cols]
                cells += [""] * (cols - len(cells))
                cells = ["" if str(c).strip().strip("_") == "" and "_" in str(c) else c
                         for c in cells]
                tds = "".join(
                    f"<td>{md(c)}</td>" if str(c).strip()
                    else f"<td style=\"height:{row_h:g}pt\"></td>" for c in cells)
                body += f"<tr>{tds}</tr>"
            if not body:
                try:
                    n = int(blk.get("blank_rows") or 1)
                except (TypeError, ValueError):
                    n = 1
                n = min(max(1, n), 50)
                body = ("<tr>" + (f"<td style=\"height:{row_h:g}pt\"></td>" * cols) + "</tr>") * n
        else:
            try:
                n = int(blk.get("blank_rows") or rows_val or 3)
            except (TypeError, ValueError):
                n = 3
            n = min(max(1, n), 50)
            body = ("<tr>" + (f"<td style=\"height:{row_h:g}pt\"></td>" * cols) + "</tr>") * n
        return f"<table>{head}{body}</table>"
    if t == "number_line":
        lo, hi = blk.get("min", 0), blk.get("max", 10)
        try:
            raw_ticks = None if blk.get("ticks") is None else int(blk.get("ticks"))
        except (TypeError, ValueError):
            raw_ticks = None
        is_blank = raw_ticks == 0
        ticks = 10 if raw_ticks is None else raw_ticks
        ticks = min(max(1, ticks), 100)
        marks = coerce_marks(blk.get("marks"))
        try:
            lo_f, hi_f = float(lo), float(hi)
            span = hi_f - lo_f or 1.0
        except (TypeError, ValueError):
            lo_f, hi_f, span = 0.0, float(ticks), float(ticks)
        eps = abs(span) * 0.002
        marks = [(v, lab) for v, lab in marks
                 if abs(v - lo_f) > eps and abs(v - hi_f) > eps]
        tick_html = "".join(
            f"<span class=\"nl-tick\" style=\"left:{(i/ticks)*100:.2f}%"
            + (";border-left:none" if is_blank else "") + "\">"
            f"<span class=\"nl-lab\">{md(lo if i == 0 else hi if i == ticks else '')}</span></span>"
            for i in range(ticks + 1))
        mark_html = "".join(
            f"<span class=\"nl-mark\" style=\"left:{((v-lo_f)/span)*100:.2f}%\"></span>"
            + (f"<span class=\"nl-mlab\" style=\"left:{((v-lo_f)/span)*100:.2f}%\">{md(lab)}</span>" if lab else "")
            for v, lab in marks)
        return (f"<div class=\"numberline\"><div class=\"nl-bar\">{tick_html}{mark_html}"
                f"</div></div>")
    if t == "chart":
        return render_chart_block(blk, theme)
    if t == "diagram":
        return render_diagram_block(blk, theme)
    if t == "figure":
        return render_figure_block(blk)
    if t == "visual_slot":
        return render_visual_slot_block(blk, theme)
    if blk.get("text"):
        return f"<p>{md(blk.get('text'))}</p>"
    if blk.get("items"):
        return "<ul>" + "".join(f"<li>{md(i)}</li>" for i in blk.get("items", [])) + "</ul>"
    return ""


def _section_ids(sections: list) -> list[str]:
    return [f"sec{i + 1}" for i in range(len(sections))]


def _toc(sections: list, ids: list[str]) -> str:
    """Editorial navigation outline (rendered in the sticky left rail on desktop,
    and as a compact two-column index on tablet/print)."""
    if len(sections) < 5:
        return ""
    items = []
    for section, sid in zip(sections, ids):
        heading = str(section.get("heading", "")).rstrip(": ")
        if heading:
            items.append(f"<li><a href=\"#{sid}\"><span>{md(heading)}</span></a></li>")
    if not items:
        return ""
    return ("<nav class=\"toc\"><div class=\"toc-title\">本页内容</div><ol>"
            + "".join(items) + "</ol></nav>")


def _collect_phases(sections: list) -> list[tuple[str, float, str]]:
    """Extract (phase_name, minutes_float, minutes_raw_str) from phase_header blocks
    so the masthead can render a proportional time-distribution bar with zero extra prose."""
    phases: list[tuple[str, float, str]] = []

    def walk(blocks):
        for b in blocks or []:
            if not isinstance(b, dict):
                continue
            bt = _btype(b)
            if bt == "phase_header" and b.get("minutes") is not None:
                try:
                    m = float(b["minutes"])
                except (TypeError, ValueError):
                    continue
                if m > 0:
                    phases.append((str(b.get("name", "")).strip(), m, str(b["minutes"])))
            elif bt == "group":
                walk(b.get("blocks", []))

    for s in sections or []:
        if isinstance(s, dict):
            walk(s.get("blocks", []))
    return phases


def _phase_strip(sections: list) -> str:
    phases = _collect_phases(sections)
    if len(phases) < 2:
        return ""
    segs = "".join(
        f"<div class=\"phase-seg s{i % 5}\" style=\"flex:{m:g}\" "
        f"title=\"{escape(name, quote=True)}（{escape(m_str, quote=True)} 分钟）\"></div>"
        for i, (name, m, m_str) in enumerate(phases)
    )
    chips = "".join(
        f"<div class=\"phase-chip\"><span class=\"phase-chip-name\">{md(name)}</span>"
        f"<span class=\"phase-chip-mins\">{md(m_str)} 分钟</span></div>"
        for name, _, m_str in phases
    )
    return (f"<div class=\"phase-strip\"><div class=\"phase-track\">{segs}</div>"
            f"<div class=\"phase-legend\">{chips}</div></div>")


def _is_activity_table(blk: dict) -> bool:
    """Detect the core '教师活动｜学生活动｜设计意图' table in a teaching phase."""
    if _btype(blk) != "table":
        return False
    headers = "".join(str(h) for h in coerce_headers(blk))
    return ("教师活动" in headers) or ("学生活动" in headers)


def _extract_drawer_tags(blocks: list[dict]) -> list[str]:
    """Build concise pill tags like ['材料1', '任务1'] for a collapsed phase drawer."""
    tags: list[str] = []

    def add(tag: str):
        t = tag.strip()
        if t and t not in tags:
            tags.append(t)

    def scan(blks):
        for b in blks or []:
            if not isinstance(b, dict):
                continue
            bt = _btype(b)
            if bt == "group":
                scan(b.get("blocks", []))
            elif bt in ("h2", "h3"):
                txt = str(b.get("text") or "").strip()
                m = re.match(r"^(材料\s*\d+|图\s*\d+|表\s*\d+)", txt)
                add(m.group(1).replace(" ", "") if m else txt.split("｜")[0][:10])
            elif bt == "instructions":
                txt = str(b.get("text") or "").strip()
                m = re.match(r"^(任务\s*\d+|活动\s*\d+)", txt)
                add(m.group(1).replace(" ", "") if m else "学生活动任务")
            elif bt == "callout" and _resolve_callout_kind(b) == "student-task":
                lbl = str(b.get("label") or "").strip()
                m = re.match(r"^(任务\s*\d+|活动\s*\d+)", lbl)
                add(m.group(1).replace(" ", "") if m else "任务")
            elif bt == "diagram":
                txt = str(b.get("title") or "").strip()
                m = re.match(r"^(图\s*\d+)", txt)
                add(m.group(1).replace(" ", "") if m else "示意图")
            elif bt == "chart":
                txt = str(b.get("title") or "").strip()
                m = re.match(r"^(图\s*\d+)", txt)
                add(m.group(1).replace(" ", "") if m else "数据图")
            elif bt == "visual_slot":
                txt = str(b.get("label") or b.get("title") or "").strip()
                m = re.match(r"^(图\s*\d+)", txt)
                add(m.group(1).replace(" ", "") if m else "图位卡")

    scan(blocks)
    return tags[:5]


_DRAWER_ICON_SVG = (
    '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" '
    'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'
    '<path d="M2.5 4.2a1.2 1.2 0 0 1 1.2-1.2h3l1.2 1.4h4.4a1.2 1.2 0 0 1 1.2 1.2v6.2'
    'a1.2 1.2 0 0 1-1.2 1.2H3.7a1.2 1.2 0 0 1-1.2-1.2V4.2z"/></svg>'
)

_CHEVRON_SVG = (
    '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" '
    'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'
    '<path d="M6 3.5L10.5 8L6 12.5"/></svg>'
)


_TEACHER_NOTE_LABELS = (
    "为什么这样安排", "设计意图", "教学意图", "板书增量", "板书生成", "教师提示", "教师点拨", "教学说明",
)


def _is_teacher_process_note(blk: dict) -> bool:
    """Keep teacher pedagogical notes in the primary view instead of folding them into materials."""
    if _btype(blk) != "labeled":
        return False
    lbl = label_text(blk)
    return any(key in lbl for key in _TEACHER_NOTE_LABELS)


def _render_teacher_process_section(h1: str, blocks: list[dict], theme: Theme) -> str:
    """In teacher lesson plans, show each phase's teaching/student activities first and
    fold supporting materials & task cards into a clean Apple-style collapsible drawer."""
    preface: list[dict] = []
    phases: list[tuple[dict, list[dict]]] = []
    cur_hdr: dict | None = None
    cur_body: list[dict] = []

    for blk in blocks:
        if _btype(blk) == "phase_header":
            if cur_hdr is not None:
                phases.append((cur_hdr, cur_body))
            cur_hdr = blk
            cur_body = []
        elif cur_hdr is None:
            preface.append(blk)
        else:
            cur_body.append(blk)
    if cur_hdr is not None:
        phases.append((cur_hdr, cur_body))

    parts = ["<section class=\"process-section\">", h1]
    if any(body for _, body in phases):
        parts.append(
            "<div class=\"process-toolbar\">"
            "<span class=\"process-hint\">核心教学活动优先呈现，各环节配套材料默认折叠，点击按需展开</span>"
            "<button type=\"button\" class=\"glass-btn\" data-toggle-drawers=\"open\" "
            "onclick=\"(function(btn){var sec=btn.closest('section');"
            "var ds=sec.querySelectorAll('details.phase-drawer');"
            "var opening=btn.getAttribute('data-toggle-drawers')==='open';"
            "ds.forEach(function(d){d.open=opening;});"
            "btn.setAttribute('data-toggle-drawers',opening?'close':'open');"
            "btn.textContent=opening?'收起全部材料':'展开全部材料';})(this)\">"
            "展开全部材料</button></div>"
        )
    for blk in preface:
        parts.append(render_block(blk, theme))

    for ph_hdr, body in phases:
        primary: list[dict] = []
        materials: list[dict] = []
        for blk in body:
            bt = _btype(blk)
            if (_is_activity_table(blk)
                    or _is_teacher_process_note(blk)
                    or (bt == "callout" and _resolve_callout_kind(blk) == "teacher-note")):
                primary.append(blk)
            else:
                materials.append(blk)

        parts.append("<div class=\"phase-card\">")
        parts.append(render_block(ph_hdr, theme))
        for blk in primary:
            parts.append(render_block(blk, theme))
        if materials:
            tags = _extract_drawer_tags(materials)
            tag_html = "".join(f"<span class=\"drawer-tag\">{md(t)}</span>" for t in tags)
            inner = "".join(render_block(blk, theme) for blk in materials)
            parts.append(
                "<details class=\"phase-drawer\">"
                "<summary class=\"phase-drawer-summary\">"
                f"<span class=\"drawer-icon\">{_DRAWER_ICON_SVG}</span>"
                "<span class=\"drawer-label\">查看本环节配套材料与任务</span>"
                f"<span class=\"drawer-tags\">{tag_html}</span>"
                f"<span class=\"drawer-chevron\">{_CHEVRON_SVG}</span>"
                "</summary>"
                f"<div class=\"phase-drawer-body\">{inner}</div>"
                "</details>"
            )
        parts.append("</div>")

    parts.append("</section>")
    return "".join(parts)


def render(data: dict, source_dir: Path | str | None = None) -> str:
    global _SOURCE_DIR
    _SOURCE_DIR = Path(source_dir).resolve() if source_dir is not None else None
    data = expand_document(data, data.get("audience", "teacher"))
    theme = Theme(data.get("theme"))
    (theme.answer_height, theme.answer_gap,
     theme.answer_row, theme.ruled_default) = answer_profile(data)
    theme.student_doc = data.get("audience") == "student"
    hdr = build_header(data)
    sections = data.get("sections", [])
    ids = _section_ids(sections)
    toc_html = _toc(sections, ids)
    phase_html = _phase_strip(sections)

    out = ["<header class=\"hdr\">"]
    if hdr["eyebrow"]:
        out.append(f"<div class=\"eyebrow\">{md(hdr['eyebrow'])}</div>")
    out.append(f"<h1 class=\"title\">{md(hdr['title'])}</h1>")
    if hdr["meta"]:
        out.append(f"<div class=\"meta\">{md(hdr['meta'])}</div>")
    if phase_html:
        out.append(phase_html)
    out.append("</header>")
    if hdr["name_line"]:
        out.append(f"<p class=\"name-row\">{md(hdr['name_line'])}</p>")

    for blk in preamble_blocks(data):
        out.append(render_block(blk, theme))

    LIGHT_TYPES = {"paragraph", "labeled", "list", "checklist", "h2", "h3", "callout",
                   "instructions"}
    HEAVY_TYPES = {"group", "workspace", "labeled_box"}
    for section, sid in zip(sections, ids):
        heading = str(section.get("heading", "")).rstrip(": ")
        h1 = f"<h2 class=\"h1\" id=\"{sid}\"><span>{md(heading)}</span></h2>"
        blocks = list(section.get("blocks", []))
        if (not theme.student_doc) and any(_btype(b) == "phase_header" for b in blocks):
            out.append(_render_teacher_process_section(h1, blocks, theme))
            continue
        unit = [h1]
        glued = 0
        while blocks and glued < 4 and _btype(blocks[0]) in LIGHT_TYPES:
            unit.append(render_block(blocks.pop(0), theme))
            glued += 1
        if blocks and _btype(blocks[0]) in HEAVY_TYPES:
            unit.append(render_block(blocks.pop(0), theme))
        if len(unit) > 1:
            out.append("<section><div style=\"page-break-inside:avoid\">"
                       + "".join(unit) + "</div>")
        else:
            out.append("<section>" + h1)
        for blk in blocks:
            out.append(render_block(blk, theme))
        out.append("</section>")

    if data.get("footer_note"):
        out.append(f"<div class=\"footer\">{md(data['footer_note'])}</div>")

    title = escape(str(data.get("title", "Lesson Plan")), quote=True)
    if toc_html:
        kicker = md(hdr["eyebrow"] or hdr["title"])
        shell = (f"<div class=\"shell has-rail\">"
                 f"<aside class=\"rail\"><div class=\"rail-kicker\">{kicker}</div>"
                 f"{toc_html}</aside>"
                 f"<main class=\"page\">{''.join(out)}</main></div>")
    else:
        shell = f"<div class=\"shell\"><main class=\"page\">{''.join(out)}</main></div>"

    return ("<!DOCTYPE html><html lang=\"zh-CN\"><head><meta charset=\"utf-8\">"
            "<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">"
            "<meta name=\"generator\" content=\"geo-teacher lesson renderer\">"
            "<title>" + title
            + "</title><style>" + css(theme) + "</style></head><body>"
            + shell + "</body></html>")


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("input", help="lesson JSON file")
    ap.add_argument("-o", "--output", default="lesson.html")
    args = ap.parse_args()
    src = Path(args.input)
    data = json.loads(src.read_text(encoding="utf-8"))
    Path(args.output).write_text(render(data, source_dir=src.parent), encoding="utf-8")
    print(f"wrote {args.output}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
