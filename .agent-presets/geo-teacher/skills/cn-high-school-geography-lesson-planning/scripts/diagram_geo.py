"""Geography diagram geometry + two renderings (SVG for HTML, PNG for DOCX).

Supports three high-frequency geography visual types from a single `diagram` block:
  1. `cycle`   — geographic feedback loops (e.g. human-land degradation loop, thermal circulation)
  2. `process` — causal chains with optional bottom feedback arcs (e.g. landform evolution, water cycle)
  3. `zones`   — spatial zoning / human-land structure maps (vertical north-south / altitudinal bands
                 or horizontal upstream-downstream / west-east zones)

Coordinate contract (mirrors chart_bars.py):
  * Units are pt everywhere. Default canvas width = 460.8pt (6.4in, A4 printable width).
  * `render_svg` and `render_png` are pure painters of `layout`; neither recomputes positions.
  * Every text string passes through `_clean` (strips control chars and maps U+25A0 -> U+25A1).
  * Chinese text is wrapped per-character in `compute_layout` so HTML and DOCX break lines identically
    and long Chinese labels never clip.
"""
from __future__ import annotations

import io
import math
import os
import unicodedata

try:
    from PIL import Image, ImageDraw, ImageFont
    _PIL_ERROR = ""
except Exception as _exc:  # pragma: no cover
    Image = ImageDraw = ImageFont = None
    _PIL_ERROR = f"{type(_exc).__name__}: {_exc}"

__all__ = [
    "compute_layout",
    "render_svg",
    "render_png",
    "DiagramError",
    "DiagramFontError",
    "DiagramRenderError",
    "DEFAULT_COLORS",
]

CJK_TITLE_FONT = os.environ.get("CHART_CJK_TITLE_FONT") or r"C:\Windows\Fonts\simhei.ttf"
CJK_BODY_FONT = os.environ.get("CHART_CJK_BODY_FONT") or r"C:\Windows\Fonts\simsun.ttc"

SVG_FONT_TITLE = "'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei UI', 'Microsoft YaHei', 'Noto Sans CJK SC', sans-serif"
SVG_FONT_BODY = "Inter, -apple-system, 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei UI', 'Microsoft YaHei', 'Noto Sans CJK SC', sans-serif"

DEFAULT_COLORS = {
    "ink": "#1E2421",
    "muted": "#5C6661",
    "accent": "#2E5A4C",
    "accent_soft": "#EDF4F1",
    "accent_border": "#8FB2A6",
    "warn": "#9A4A2E",
    "warn_soft": "#FBF1EC",
    "warn_border": "#D49B85",
    "box_fill": "#FAFBF9",
    "box_border": "#7A8781",
    "edge": "#3D4B45",
    "feedback": "#9A4A2E",
    "grid": "#D8DFDC",
    "paper": "#FFFFFF",
}

FONT_SIZES = {
    "title": 10.5,
    "node_title": 8.8,
    "node_sub": 7.6,
    "edge": 7.5,
    "center": 8.4,
    "zone_name": 9.0,
    "zone_body": 8.0,
    "axis": 7.8,
    "note": 7.5,
}

_UNKNOWN_SQUARE = "\u25a0"
_HOLLOW_SQUARE = "\u25a1"
_CLOSERS = "，。、；：！？）》」』〕】%,.;:!?)]}"


class DiagramError(RuntimeError):
    """Base error for diagram generation."""


class DiagramFontError(DiagramError):
    """CJK TrueType font unavailable for PNG rendering."""


class DiagramRenderError(DiagramError):
    """Invalid diagram layout or Pillow unavailable."""


class _SpecError(ValueError):
    """Internal validation error caught by compute_layout."""


# =========================================================================================
# Text metrics & helpers
# =========================================================================================

def _char_em(ch: str) -> float:
    if ch == " ":
        return 0.32
    if ch in "iljtfrI.,;:'\"!|`()[]{}":
        return 0.32
    if ch == "%":
        return 0.72
    if ch.isdigit():
        return 0.56
    if ch.isascii() and ch.isalpha():
        return 0.60
    if unicodedata.east_asian_width(ch) in ("W", "F"):
        return 1.02
    return 0.65


def _text_width(text: str, size_pt: float) -> float:
    return sum(_char_em(ch) for ch in str(text)) * float(size_pt)


def _clean(text) -> str:
    s = str(text if text is not None else "")
    if _UNKNOWN_SQUARE in s:
        s = s.replace(_UNKNOWN_SQUARE, _HOLLOW_SQUARE)
    s = "".join(ch for ch in s if ch in "\t\n" or ord(ch) >= 32)
    return " ".join(s.replace("\t", " ").split("\n")).strip()


def _wrap(text: str, max_w: float, size_pt: float, max_lines: int = 4) -> list[str]:
    text = _clean(text)
    if not text:
        return []
    max_w = max(float(size_pt) * 2.2, float(max_w))
    if _text_width(text, size_pt) <= max_w:
        return [text]
    lines: list[str] = []
    cur, cur_w = "", 0.0
    for ch in text:
        w = _char_em(ch) * size_pt
        if cur and cur_w + w > max_w and ch not in _CLOSERS:
            lines.append(cur)
            cur, cur_w = "", 0.0
        cur += ch
        cur_w += w
    if cur:
        lines.append(cur)
    if len(lines) > max_lines:
        kept = lines[:max_lines]
        tail = "".join(lines[max_lines - 1:])
        while tail and _text_width(tail + "…", size_pt) > max_w:
            tail = tail[:-1]
        kept[-1] = (tail + "…") if tail else "…"
        lines = kept
    return lines


def _n(value) -> str:
    try:
        v = float(value)
    except (TypeError, ValueError):
        return "0"
    if not math.isfinite(v):
        return "0"
    s = f"{v:.3f}"
    if "." in s:
        s = s.rstrip("0").rstrip(".")
    return s or "0"


def _esc(text) -> str:
    out = str(text)
    for raw, enc in (("&", "&amp;"), ("<", "&lt;"), (">", "&gt;"),
                     ('"', "&quot;"), ("'", "&#39;")):
        out = out.replace(raw, enc)
    return out


def _palette(colors: dict | None) -> dict:
    pal = dict(DEFAULT_COLORS)
    for k, v in (colors or {}).items():
        if k in pal and isinstance(v, str) and v.strip():
            pal[k] = v.strip()
    return pal


def _error_layout(message: str, width: float) -> dict:
    w = float(width) if isinstance(width, (int, float)) and math.isfinite(float(width)) and float(width) > 0 else 460.8
    return {
        "ok": False,
        "error": _clean(message),
        "kind": "",
        "width": w,
        "height": 34.0,
        "title": "",
        "title_lines": [],
        "title_baselines": [],
        "note": "",
        "note_box": {"x": 4.0, "baselines": [], "lines": []},
        "boxes": [],
        "arrows": [],
        "labels": [],
        "bands": [],
        "axis": None,
        "fonts": dict(FONT_SIZES),
    }


def _normalize_kind(raw) -> str:
    s = _clean(raw).lower()
    if s in ("cycle", "loop", "feedback", "循环", "反馈循环", "回环"):
        return "cycle"
    if s in ("process", "chain", "flow", "causal", "过程", "因果链", "流程"):
        return "process"
    if s in ("zones", "zone", "spatial", "banding", "分区", "空间分区", "区域分区"):
        return "zones"
    return s


def _normalize_nodes(raw_nodes, min_n: int, max_n: int) -> list[dict]:
    if not isinstance(raw_nodes, (list, tuple)) or len(raw_nodes) < min_n:
        raise _SpecError(f"nodes 必须包含至少 {min_n} 个节点")
    if len(raw_nodes) > max_n:
        raise _SpecError(f"nodes 最多支持 {max_n} 个节点，收到 {len(raw_nodes)} 个")
    out: list[dict] = []
    for i, item in enumerate(raw_nodes):
        if isinstance(item, str):
            lbl = _clean(item)
            if not lbl:
                raise _SpecError(f"nodes[{i}] 标签为空")
            out.append({"id": f"n{i + 1}", "label": lbl, "sublabel": "", "role": "default"})
        elif isinstance(item, dict):
            lbl = _clean(item.get("label") or item.get("title") or item.get("text"))
            sub = _clean(item.get("sublabel") or item.get("detail") or item.get("subtitle"))
            role = _clean(item.get("role") or "default").lower()
            if role not in ("default", "highlight", "human", "warning", "blank"):
                role = "default"
            if not lbl and role != "blank":
                raise _SpecError(f"nodes[{i}] 缺少 label")
            if not lbl and role == "blank":
                lbl = "（学生填写）"
            nid = _clean(item.get("id")) or f"n{i + 1}"
            out.append({"id": nid, "label": lbl, "sublabel": sub, "role": role})
        else:
            raise _SpecError(f"nodes[{i}] 格式无效")
    return out


def _edge_lookup(raw_edges, nodes: list[dict]) -> list[dict]:
    id_to_idx = {n["id"]: i for i, n in enumerate(nodes)}
    id_to_idx.update({n["label"]: i for i, n in enumerate(nodes)})
    edges: list[dict] = []
    for raw in raw_edges or []:
        if not isinstance(raw, dict):
            continue
        src = raw.get("from")
        dst = raw.get("to")
        s_idx = src if isinstance(src, int) else id_to_idx.get(_clean(src))
        d_idx = dst if isinstance(dst, int) else id_to_idx.get(_clean(dst))
        if s_idx is None or d_idx is None:
            continue
        if not (0 <= s_idx < len(nodes) and 0 <= d_idx < len(nodes)):
            continue
        edges.append({
            "from_idx": s_idx,
            "to_idx": d_idx,
            "label": _clean(raw.get("label")),
            "dashed": bool(raw.get("dashed")),
            "feedback": bool(raw.get("feedback")),
        })
    return edges


def _make_box(
    x: float,
    y: float,
    w: float,
    h: float,
    label_lines: list[str],
    sub_lines: list[str],
    role: str,
    fs: dict,
    *,
    tag: str = "",
) -> dict:
    """Create a centered multi-line node box with exact text baselines."""
    line_h_t = fs["node_title"] * 1.38
    line_h_s = fs["node_sub"] * 1.35
    total_h = len(label_lines) * line_h_t + (3.0 + len(sub_lines) * line_h_s if sub_lines else 0.0)
    top_y = y + (h - total_h) / 2.0
    t_lines = []
    cy = top_y
    for line in label_lines:
        t_lines.append({"text": line, "x": x + w / 2.0, "baseline": cy + fs["node_title"] * 0.92})
        cy += line_h_t
    s_lines = []
    if sub_lines:
        cy += 3.0
        for line in sub_lines:
            s_lines.append({"text": line, "x": x + w / 2.0, "baseline": cy + fs["node_sub"] * 0.90})
            cy += line_h_s
    return {
        "x": x,
        "y": y,
        "w": w,
        "h": h,
        "rx": 5.0,
        "role": role,
        "tag": tag,
        "title_lines": t_lines,
        "sub_lines": s_lines,
    }


def _box_needed_h(label_lines: list[str], sub_lines: list[str], fs: dict, min_h: float = 34.0) -> float:
    h = len(label_lines) * fs["node_title"] * 1.38
    if sub_lines:
        h += 3.0 + len(sub_lines) * fs["node_sub"] * 1.35
    return max(min_h, h + 14.0)


def _arrow_pill(cx: float, cy: float, text: str, max_w: float, fs: dict) -> dict | None:
    lines = _wrap(text, max_w, fs["edge"], max_lines=2)
    if not lines:
        return None
    line_h = fs["edge"] * 1.32
    tw = max(_text_width(ln, fs["edge"]) for ln in lines)
    pw = tw + 10.0
    ph = len(lines) * line_h + 4.0
    top = cy - ph / 2.0
    rendered = [
        {"text": ln, "x": cx, "baseline": top + 2.0 + fs["edge"] * 0.92 + i * line_h}
        for i, ln in enumerate(lines)
    ]
    return {
        "x": cx - pw / 2.0,
        "y": top,
        "w": pw,
        "h": ph,
        "lines": rendered,
    }


# =========================================================================================
# Layout builders per diagram kind
# =========================================================================================

def _layout_cycle(spec: dict, width: float, content_top: float, pad: float, fs: dict) -> tuple[dict, float]:
    nodes = _normalize_nodes(spec.get("nodes"), 3, 6)
    n = len(nodes)
    raw_edges = _edge_lookup(spec.get("edges"), nodes)
    edge_map: dict[tuple[int, int], dict] = {(e["from_idx"], e["to_idx"]): e for e in raw_edges}
    inner_w = width - 2 * pad

    boxes: list[dict] = []
    arrows: list[dict] = []
    labels: list[dict] = []

    if n == 3:
        box_w = min(176.0, (inner_w - 48.0) / 2.0)
        wrap_w = box_w - 14.0
        wrapped = [
            (_wrap(nd["label"], wrap_w, fs["node_title"], 3),
             _wrap(nd["sublabel"], wrap_w, fs["node_sub"], 2))
            for nd in nodes
        ]
        top_h = _box_needed_h(*wrapped[0], fs, min_h=36.0)
        bot_h = max(_box_needed_h(*wrapped[1], fs, min_h=36.0),
                    _box_needed_h(*wrapped[2], fs, min_h=36.0))
        gap_y = 50.0
        top_x = pad + (inner_w - box_w) / 2.0
        top_y = content_top + 4.0
        bot_y = top_y + top_h + gap_y
        left_x = pad + 8.0
        right_x = width - pad - 8.0 - box_w

        coords = [
            (top_x, top_y, box_w, top_h),
            (right_x, bot_y, box_w, bot_h),
            (left_x, bot_y, box_w, bot_h),
        ]
        for i, (bx, by, bw, bh) in enumerate(coords):
            boxes.append(_make_box(bx, by, bw, bh, wrapped[i][0], wrapped[i][1], nodes[i]["role"], fs))

        # 0 -> 1 (right diagonal), 1 -> 2 (bottom horizontal), 2 -> 0 (left diagonal)
        e01 = edge_map.get((0, 1), {})
        p01 = [(top_x + box_w * 0.78, top_y + top_h + 2.0), (right_x + box_w * 0.55, bot_y - 3.0)]
        arrows.append({
            "points": p01,
            "dashed": bool(e01.get("dashed")),
            "feedback": bool(e01.get("feedback")),
            "pill": _arrow_pill((p01[0][0] + p01[1][0]) / 2.0 + 14.0, (p01[0][1] + p01[1][1]) / 2.0,
                                e01.get("label", ""), 96.0, fs),
        })
        e12 = edge_map.get((1, 2), {})
        p12 = [(right_x - 3.0, bot_y + bot_h / 2.0), (left_x + box_w + 3.0, bot_y + bot_h / 2.0)]
        arrows.append({
            "points": p12,
            "dashed": bool(e12.get("dashed")),
            "feedback": bool(e12.get("feedback")),
            "pill": _arrow_pill((p12[0][0] + p12[1][0]) / 2.0, p12[0][1],
                                e12.get("label", ""), right_x - (left_x + box_w) - 10.0, fs),
        })
        e20 = edge_map.get((2, 0), {})
        p20 = [(left_x + box_w * 0.45, bot_y - 3.0), (top_x + box_w * 0.22, top_y + top_h + 2.0)]
        arrows.append({
            "points": p20,
            "dashed": bool(e20.get("dashed")),
            "feedback": bool(e20.get("feedback")),
            "pill": _arrow_pill((p20[0][0] + p20[1][0]) / 2.0 - 14.0, (p20[0][1] + p20[1][1]) / 2.0,
                                e20.get("label", ""), 96.0, fs),
        })
        center_y = top_y + top_h + gap_y * 0.56
        bottom_y = bot_y + bot_h + 6.0
    else:
        # Clean 2-row clockwise ring: top row left->right, bottom row right->left
        top_n = (n + 1) // 2       # 4->2, 5->3, 6->3
        bot_n = n - top_n          # 4->2, 5->2, 6->3
        max_cols = max(top_n, bot_n)
        h_gap = 68.0 if max_cols == 2 else 36.0
        box_w = (inner_w - (max_cols - 1) * h_gap) / max_cols
        wrap_w = box_w - 14.0

        wrapped = [
            (_wrap(nd["label"], wrap_w, fs["node_title"], 3),
             _wrap(nd["sublabel"], wrap_w, fs["node_sub"], 2))
            for nd in nodes
        ]
        top_h = max(_box_needed_h(*wrapped[i], fs, min_h=36.0) for i in range(top_n))
        bot_h = max(_box_needed_h(*wrapped[i], fs, min_h=36.0) for i in range(top_n, n))

        center_text = _clean(spec.get("center_label"))
        v_gap = 56.0 if center_text else 44.0
        top_y = content_top + 4.0
        bot_y = top_y + top_h + v_gap

        coords: list[tuple[float, float, float, float]] = []
        # Top row: indices 0 .. top_n - 1 (left to right)
        top_total_w = top_n * box_w + (top_n - 1) * h_gap
        top_x0 = pad + (inner_w - top_total_w) / 2.0
        for i in range(top_n):
            coords.append((top_x0 + i * (box_w + h_gap), top_y, box_w, top_h))

        # Bottom row: indices top_n .. n - 1 (right to left)
        bot_total_w = bot_n * box_w + (bot_n - 1) * h_gap
        bot_x0 = pad + (inner_w - bot_total_w) / 2.0
        for k in range(bot_n):
            col_idx = bot_n - 1 - k
            coords.append((bot_x0 + col_idx * (box_w + h_gap), bot_y, box_w, bot_h))

        for i, (bx, by, bw, bh) in enumerate(coords):
            boxes.append(_make_box(bx, by, bw, bh, wrapped[i][0], wrapped[i][1], nodes[i]["role"], fs))

        # Connect clockwise i -> (i+1) % n
        for i in range(n):
            j = (i + 1) % n
            x1, y1, w1, h1 = coords[i]
            x2, y2, w2, h2 = coords[j]
            em = edge_map.get((i, j), {})
            lbl = em.get("label", "")
            dashed = bool(em.get("dashed"))
            fb = bool(em.get("feedback"))

            if abs(y1 - y2) < 1.0:
                # Same row horizontal arrow
                if x2 > x1:
                    pts = [(x1 + w1 + 2.0, y1 + h1 / 2.0), (x2 - 3.0, y2 + h2 / 2.0)]
                else:
                    pts = [(x1 - 2.0, y1 + h1 / 2.0), (x2 + w2 + 3.0, y2 + h2 / 2.0)]
                pill = _arrow_pill((pts[0][0] + pts[1][0]) / 2.0, pts[0][1] - 12.5,
                                   lbl, max(54.0, abs(pts[1][0] - pts[0][0]) - 6.0), fs)
            elif y2 > y1:
                # Right side downward arrow (top-right -> bottom-right)
                sx = x1 + w1 / 2.0
                ex = x2 + w2 / 2.0
                if abs(sx - ex) < 4.0:
                    pts = [(sx, y1 + h1 + 2.0), (ex, y2 - 3.0)]
                else:
                    mid_y = (y1 + h1 + y2) / 2.0
                    pts = [(sx, y1 + h1 + 2.0), (sx, mid_y), (ex, mid_y), (ex, y2 - 3.0)]
                pill = _arrow_pill((sx + ex) / 2.0, (y1 + h1 + y2) / 2.0, lbl, 96.0, fs)
            else:
                # Left side upward arrow (bottom-left -> top-left)
                sx = x1 + w1 / 2.0
                ex = x2 + w2 / 2.0
                if abs(sx - ex) < 4.0:
                    pts = [(sx, y1 - 2.0), (ex, y2 + h2 + 3.0)]
                else:
                    mid_y = (y2 + h2 + y1) / 2.0
                    pts = [(sx, y1 - 2.0), (sx, mid_y), (ex, mid_y), (ex, y2 + h2 + 3.0)]
                pill = _arrow_pill((sx + ex) / 2.0, (y2 + h2 + y1) / 2.0, lbl, 96.0, fs)

            arrows.append({"points": pts, "dashed": dashed, "feedback": fb, "pill": pill})

        center_y = top_y + top_h + v_gap / 2.0
        bottom_y = bot_y + bot_h + 6.0

    # Optional center label inside the loop
    center_text = _clean(spec.get("center_label"))
    if center_text:
        c_lines = _wrap(center_text, inner_w * 0.44, fs["center"], max_lines=2)
        lh = fs["center"] * 1.35
        start_y = center_y - (len(c_lines) * lh) / 2.0 + fs["center"] * 0.90
        for idx, ln in enumerate(c_lines):
            labels.append({
                "text": ln,
                "x": width / 2.0,
                "baseline": start_y + idx * lh,
                "size": fs["center"],
                "bold": True,
                "tone": "accent",
                "anchor": "middle",
            })

    return {"boxes": boxes, "arrows": arrows, "labels": labels, "bands": [], "axis": None}, bottom_y


def _layout_process(spec: dict, width: float, content_top: float, pad: float, fs: dict) -> tuple[dict, float]:
    nodes = _normalize_nodes(spec.get("nodes"), 2, 5)
    n = len(nodes)
    raw_edges = _edge_lookup(spec.get("edges"), nodes)
    inner_w = width - 2 * pad

    gap_x = 24.0 if n <= 4 else 18.0
    box_w = (inner_w - (n - 1) * gap_x) / n
    wrap_w = box_w - 12.0
    wrapped = [
        (_wrap(nd["label"], wrap_w, fs["node_title"], 4),
         _wrap(nd["sublabel"], wrap_w, fs["node_sub"], 3))
        for nd in nodes
    ]
    row_h = max(_box_needed_h(*w, fs, min_h=40.0) for w in wrapped)

    # Check whether forward edges have labels (reserve a clean header band above arrows)
    forward_map: dict[tuple[int, int], dict] = {}
    feedback_edges: list[dict] = []
    for e in raw_edges:
        if e["feedback"] or e["to_idx"] < e["from_idx"]:
            feedback_edges.append(e)
        elif e["to_idx"] == e["from_idx"] + 1:
            forward_map[(e["from_idx"], e["to_idx"])] = e
        else:
            # Non-adjacent forward jump -> route neatly along bottom too
            feedback_edges.append(e)

    has_fwd_labels = any(e.get("label") for e in forward_map.values())
    row_y = content_top + (18.0 if has_fwd_labels else 6.0)

    boxes: list[dict] = []
    coords: list[tuple[float, float, float, float]] = []
    for i in range(n):
        bx = pad + i * (box_w + gap_x)
        coords.append((bx, row_y, box_w, row_h))
        boxes.append(_make_box(bx, row_y, box_w, row_h, wrapped[i][0], wrapped[i][1], nodes[i]["role"], fs))

    arrows: list[dict] = []
    # Main forward chain
    for i in range(n - 1):
        x1, y1, w1, h1 = coords[i]
        x2, y2, w2, h2 = coords[i + 1]
        em = forward_map.get((i, i + 1), {})
        pts = [(x1 + w1 + 1.5, y1 + h1 / 2.0), (x2 - 2.5, y2 + h2 / 2.0)]
        pill = None
        if em.get("label"):
            pill = _arrow_pill((pts[0][0] + pts[1][0]) / 2.0, row_y - 9.0,
                               em["label"], max(48.0, gap_x + 34.0), fs)
        arrows.append({
            "points": pts,
            "dashed": bool(em.get("dashed")),
            "feedback": False,
            "pill": pill,
        })

    # Feedback / skip arcs routed cleanly below the main chain in stacked lanes
    bottom_y = row_y + row_h + 8.0
    for lane_idx, fe in enumerate(feedback_edges):
        x1, y1, w1, h1 = coords[fe["from_idx"]]
        x2, y2, w2, h2 = coords[fe["to_idx"]]
        lane_y = row_y + row_h + 22.0 + lane_idx * 24.0
        sx = x1 + w1 * 0.5
        ex = x2 + w2 * 0.5
        pts = [(sx, y1 + h1 + 2.0), (sx, lane_y), (ex, lane_y), (ex, y2 + h2 + 3.0)]
        span_w = max(84.0, abs(sx - ex) - 16.0)
        pill = _arrow_pill((sx + ex) / 2.0, lane_y, fe.get("label", ""), span_w, fs)
        arrows.append({
            "points": pts,
            "dashed": bool(fe.get("dashed")) or True,
            "feedback": True,
            "pill": pill,
        })
        bottom_y = max(bottom_y, lane_y + (13.0 if pill else 6.0))

    return {"boxes": boxes, "arrows": arrows, "labels": [], "bands": [], "axis": None}, bottom_y


def _parse_share(raw) -> tuple[float | None, str]:
    if raw is None or raw == "":
        return None, ""
    if isinstance(raw, (int, float)) and math.isfinite(float(raw)) and float(raw) > 0:
        v = float(raw)
        txt = f"{int(round(v))}%" if abs(v - round(v)) < 1e-9 else f"{v:g}%"
        return v, txt
    s = _clean(raw)
    if not s:
        return None, ""
    num_s = s.rstrip("%").strip()
    try:
        v = float(num_s)
        if math.isfinite(v) and v > 0:
            return v, s if "%" in s else f"{s}%"
    except ValueError:
        pass
    return None, s


def _layout_zones(spec: dict, width: float, content_top: float, pad: float, fs: dict) -> tuple[dict, float]:
    raw_zones = spec.get("zones")
    if not isinstance(raw_zones, (list, tuple)) or len(raw_zones) < 2:
        raise _SpecError("zones 必须包含至少 2 个空间分区")
    if len(raw_zones) > 5:
        raise _SpecError(f"zones 最多支持 5 个空间分区，收到 {len(raw_zones)} 个")

    orientation = _clean(spec.get("orientation") or "vertical").lower()
    if orientation not in ("vertical", "horizontal"):
        orientation = "vertical"
    axis_label = _clean(spec.get("axis_label"))

    zones: list[dict] = []
    for i, item in enumerate(raw_zones):
        if not isinstance(item, dict):
            raise _SpecError(f"zones[{i}] 必须是对象")
        name = _clean(item.get("name") or item.get("title") or item.get("label"))
        role = _clean(item.get("role") or "default").lower()
        if role not in ("default", "highlight", "warning", "blank"):
            role = "default"
        if not name and role != "blank":
            raise _SpecError(f"zones[{i}] 缺少 name")
        if not name:
            name = f"分区 {i + 1}（学生填写）"
        share_val, share_txt = _parse_share(item.get("share"))
        raw_feat = item.get("features") or item.get("feature") or item.get("text") or ""
        if isinstance(raw_feat, (list, tuple)):
            feat = "；".join(_clean(x) for x in raw_feat if _clean(x))
        else:
            feat = _clean(raw_feat)
        measure = _clean(item.get("measure") or item.get("action") or item.get("response"))
        zones.append({
            "name": name,
            "share_val": share_val,
            "share_txt": share_txt,
            "features": feat,
            "measure": measure,
            "role": role,
        })

    bands: list[dict] = []
    axis_obj = None
    inner_w = width - 2 * pad
    has_any_measure = any(z["measure"] for z in zones)

    if orientation == "vertical":
        axis_w = 24.0 if axis_label else 0.0
        band_x = pad + axis_w
        band_w = inner_w - axis_w

        # Split band horizontally into: left name/share column | middle features | right measure (if any)
        name_w = max(92.0, band_w * 0.27)
        if has_any_measure:
            feat_w = (band_w - name_w) * 0.48
            meas_w = band_w - name_w - feat_w
        else:
            feat_w = band_w - name_w
            meas_w = 0.0

        y_cursor = content_top + 6.0
        # Optional column subheaders above the stacked bands
        sub_labels: list[dict] = []
        sub_y = y_cursor + fs["axis"] * 0.95
        sub_labels.append({"text": "空间分区", "x": band_x + 8.0, "baseline": sub_y,
                           "size": fs["axis"], "bold": True, "tone": "muted", "anchor": "start"})
        sub_labels.append({"text": "自然本底与区域特征", "x": band_x + name_w + 8.0, "baseline": sub_y,
                           "size": fs["axis"], "bold": True, "tone": "muted", "anchor": "start"})
        if has_any_measure:
            sub_labels.append({"text": "人地响应与分区施策", "x": band_x + name_w + feat_w + 8.0,
                               "baseline": sub_y, "size": fs["axis"], "bold": True,
                               "tone": "accent", "anchor": "start"})
        y_cursor = sub_y + 6.0
        bands_top = y_cursor

        lh_name = fs["zone_name"] * 1.38
        lh_body = fs["zone_body"] * 1.40
        for idx, z in enumerate(zones):
            n_lines = _wrap(z["name"], name_w - 16.0, fs["zone_name"], 3)
            f_lines = _wrap(z["features"], feat_w - 16.0, fs["zone_body"], 4) if z["features"] else []
            m_lines = _wrap(z["measure"], meas_w - 16.0, fs["zone_body"], 4) if (has_any_measure and z["measure"]) else []

            h_name = len(n_lines) * lh_name + (14.0 if z["share_txt"] else 0.0)
            h_feat = len(f_lines) * lh_body
            h_meas = len(m_lines) * lh_body
            min_h = max(38.0, max(h_name, h_feat, h_meas) + 16.0)
            # Gentle proportional bonus when share_val is given
            if z["share_val"] is not None:
                min_h = max(min_h, min(92.0, 28.0 + z["share_val"] * 0.72))

            band_y = y_cursor
            # Position texts vertically centered inside the band
            name_block_h = len(n_lines) * lh_name + (13.0 if z["share_txt"] else 0.0)
            ny0 = band_y + (min_h - name_block_h) / 2.0
            rendered_name = [
                {"text": ln, "x": band_x + 8.0, "baseline": ny0 + fs["zone_name"] * 0.92 + k * lh_name}
                for k, ln in enumerate(n_lines)
            ]
            share_pos = None
            if z["share_txt"]:
                share_pos = {
                    "text": z["share_txt"],
                    "x": band_x + 8.0,
                    "baseline": ny0 + len(n_lines) * lh_name + fs["axis"] * 1.05,
                }

            fy0 = band_y + (min_h - len(f_lines) * lh_body) / 2.0
            rendered_feat = [
                {"text": ln, "x": band_x + name_w + 8.0, "baseline": fy0 + fs["zone_body"] * 0.92 + k * lh_body}
                for k, ln in enumerate(f_lines)
            ]
            my0 = band_y + (min_h - len(m_lines) * lh_body) / 2.0
            rendered_meas = [
                {"text": ln, "x": band_x + name_w + feat_w + 8.0, "baseline": my0 + fs["zone_body"] * 0.92 + k * lh_body}
                for k, ln in enumerate(m_lines)
            ]

            bands.append({
                "index": idx,
                "x": band_x,
                "y": band_y,
                "w": band_w,
                "h": min_h,
                "role": z["role"],
                "dividers": [band_x + name_w] + ([band_x + name_w + feat_w] if has_any_measure else []),
                "name_lines": rendered_name,
                "share": share_pos,
                "feat_lines": rendered_feat,
                "meas_lines": rendered_meas,
            })
            y_cursor += min_h + 4.0

        bands_bottom = y_cursor - 4.0
        if axis_label:
            ax_x = pad + 10.0
            # Vertical directional arrow along left margin + stacked short axis label
            axis_obj = {
                "orientation": "vertical",
                "x0": ax_x,
                "y0": bands_top + 4.0,
                "x1": ax_x,
                "y1": bands_bottom - 4.0,
                "label": axis_label,
                "label_x": ax_x,
                "label_y": (bands_top + bands_bottom) / 2.0,
            }
        return {
            "boxes": [],
            "arrows": [],
            "labels": sub_labels,
            "bands": bands,
            "axis": axis_obj,
        }, bands_bottom + 6.0

    # Horizontal orientation: side-by-side spatial zones
    y_top = content_top + 6.0
    if axis_label:
        axis_y = y_top + 10.0
        axis_obj = {
            "orientation": "horizontal",
            "x0": pad + 6.0,
            "y0": axis_y,
            "x1": width - pad - 6.0,
            "y1": axis_y,
            "label": axis_label,
            "label_x": width / 2.0,
            "label_y": axis_y,
        }
        y_top = axis_y + 14.0

    gap = 6.0
    avail_w = inner_w - (len(zones) - 1) * gap
    shares = [z["share_val"] for z in zones]
    if all(s is not None for s in shares) and sum(shares) > 0:
        total_s = sum(shares)
        raw_ws = [avail_w * (s / total_s) for s in shares]
        min_col = max(78.0, avail_w * 0.22)
        clamped = [max(min_col, w) for w in raw_ws]
        scale_w = avail_w / sum(clamped)
        col_ws = [w * scale_w for w in clamped]
    else:
        col_ws = [avail_w / len(zones)] * len(zones)

    lh_name = fs["zone_name"] * 1.38
    lh_body = fs["zone_body"] * 1.38
    pre = []
    max_col_h = 56.0
    for idx, z in enumerate(zones):
        cw = col_ws[idx]
        nl = _wrap(z["name"], cw - 14.0, fs["zone_name"], 3)
        fl = _wrap(z["features"], cw - 14.0, fs["zone_body"], 4) if z["features"] else []
        ml = _wrap(z["measure"], cw - 14.0, fs["zone_body"], 4) if z["measure"] else []
        h = 10.0 + len(nl) * lh_name + (13.0 if z["share_txt"] else 0.0)
        if fl:
            h += 8.0 + len(fl) * lh_body
        if ml:
            h += 10.0 + len(ml) * lh_body
        h += 8.0
        max_col_h = max(max_col_h, h)
        pre.append((nl, fl, ml))

    cx = pad
    for idx, z in enumerate(zones):
        cw = col_ws[idx]
        nl, fl, ml = pre[idx]
        cy = y_top + 8.0
        rendered_name = [
            {"text": ln, "x": cx + 7.0, "baseline": cy + fs["zone_name"] * 0.92 + k * lh_name}
            for k, ln in enumerate(nl)
        ]
        cy += len(nl) * lh_name
        share_pos = None
        if z["share_txt"]:
            share_pos = {"text": z["share_txt"], "x": cx + 7.0, "baseline": cy + fs["axis"] * 1.05}
            cy += 13.0
        cy += 6.0
        rendered_feat = [
            {"text": ln, "x": cx + 7.0, "baseline": cy + fs["zone_body"] * 0.92 + k * lh_body}
            for k, ln in enumerate(fl)
        ]
        cy += len(fl) * lh_body
        rendered_meas = []
        if ml:
            cy += 8.0
            rendered_meas = [
                {"text": ln, "x": cx + 7.0, "baseline": cy + fs["zone_body"] * 0.92 + k * lh_body}
                for k, ln in enumerate(ml)
            ]
        bands.append({
            "index": idx,
            "x": cx,
            "y": y_top,
            "w": cw,
            "h": max_col_h,
            "role": z["role"],
            "dividers": [],
            "name_lines": rendered_name,
            "share": share_pos,
            "feat_lines": rendered_feat,
            "meas_lines": rendered_meas,
        })
        cx += cw + gap

    return {
        "boxes": [],
        "arrows": [],
        "labels": [],
        "bands": bands,
        "axis": axis_obj,
    }, y_top + max_col_h + 6.0


# =========================================================================================
# Public compute_layout
# =========================================================================================

def compute_layout(spec: dict, *, width_pt: float = 460.8) -> dict:
    try:
        return _compute_layout(spec, width_pt=width_pt)
    except _SpecError as exc:
        return _error_layout(str(exc), width_pt)
    except Exception as exc:
        return _error_layout(f"示意图布局计算失败（{type(exc).__name__}: {exc}）", width_pt)


def _compute_layout(spec: dict, *, width_pt: float) -> dict:
    if not isinstance(spec, dict):
        raise _SpecError(f"diagram 必须是对象，收到 {type(spec).__name__}")
    width = float(width_pt)
    if not math.isfinite(width) or width < 180.0:
        raise _SpecError(f"width_pt 至少为 180pt，收到 {width_pt!r}")

    kind = _normalize_kind(spec.get("kind"))
    if kind not in ("cycle", "process", "zones"):
        raise _SpecError(f"diagram.kind 仅支持 cycle / process / zones，收到 {spec.get('kind')!r}")

    fs = dict(FONT_SIZES)
    pad = 6.0
    inner_w = width - 2 * pad
    title = _clean(spec.get("title"))
    note = _clean(spec.get("note"))

    title_lines = _wrap(title, inner_w, fs["title"], max_lines=2) if title else []
    title_lh = fs["title"] * 1.48
    title_baselines = [pad + fs["title"] * 1.02 + i * title_lh for i in range(len(title_lines))]
    content_top = pad + len(title_lines) * title_lh + (4.0 if title_lines else 0.0)

    if kind == "cycle":
        body, bottom_y = _layout_cycle(spec, width, content_top, pad, fs)
    elif kind == "process":
        body, bottom_y = _layout_process(spec, width, content_top, pad, fs)
    else:
        body, bottom_y = _layout_zones(spec, width, content_top, pad, fs)

    note_lines = _wrap(note, inner_w, fs["note"], max_lines=2) if note else []
    note_lh = fs["note"] * 1.45
    note_first = bottom_y + 4.0 + fs["note"] * 0.95
    note_baselines = [note_first + i * note_lh for i in range(len(note_lines))]
    height = (note_baselines[-1] + fs["note"] * 0.4 + pad) if note_baselines else (bottom_y + pad)

    return {
        "ok": True,
        "error": None,
        "kind": kind,
        "width": width,
        "height": height,
        "title": title,
        "title_x": pad,
        "title_lines": title_lines,
        "title_baselines": title_baselines,
        "note": note,
        "note_box": {"x": pad, "baselines": note_baselines, "lines": note_lines},
        "boxes": body["boxes"],
        "arrows": body["arrows"],
        "labels": body["labels"],
        "bands": body["bands"],
        "axis": body["axis"],
        "fonts": fs,
    }


# =========================================================================================
# Arrowhead geometry shared by SVG and PNG
# =========================================================================================

def _arrowhead_triangle(p_prev: tuple[float, float], p_end: tuple[float, float],
                        length: float = 6.5, half_w: float = 3.2) -> list[tuple[float, float]]:
    dx = p_end[0] - p_prev[0]
    dy = p_end[1] - p_prev[1]
    dist = math.hypot(dx, dy)
    if dist < 1e-6:
        return [p_end, p_end, p_end]
    ux, uy = dx / dist, dy / dist
    bx = p_end[0] - ux * length
    by = p_end[1] - uy * length
    px, py = -uy * half_w, ux * half_w
    return [p_end, (bx + px, by + py), (bx - px, by - py)]


def _role_style(role: str, pal: dict) -> tuple[str, str, float, bool]:
    """Return (fill, stroke, stroke_width_pt, dashed) for a node or zone role."""
    if role == "highlight":
        return pal["accent_soft"], pal["accent"], 1.25, False
    if role in ("human", "warning"):
        return pal["warn_soft"], pal["warn"], 1.15, False
    if role == "blank":
        return pal["paper"], pal["box_border"], 1.0, True
    return pal["box_fill"], pal["box_border"], 0.9, False


# =========================================================================================
# SVG renderer (HTML)
# =========================================================================================

def _error_svg(message: str, width: float) -> str:
    w = float(width) if width and float(width) > 0 else 460.8
    fs = 8.5
    lines = _wrap(f"示意图数据有误：{_clean(message)}", w - 16.0, fs, max_lines=2)
    h = 10.0 + len(lines) * fs * 1.5
    out = [
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {_n(w)} {_n(h)}" '
        f'width="100%" preserveAspectRatio="xMinYMin meet" role="img" class="diagram diagram-error" '
        f'data-diagram-error="1" aria-label="示意图数据有误" style="width:100%;height:auto;display:block">',
        '<title>示意图数据有误</title>',
        f'<rect x="0.5" y="0.5" width="{_n(w - 1)}" height="{_n(h - 1)}" fill="#FFFFFF" '
        f'stroke="{DEFAULT_COLORS["box_border"]}" stroke-width="0.7" stroke-dasharray="3 2"/>',
    ]
    for i, ln in enumerate(lines):
        out.append(
            f'<text x="8" y="{_n(6.0 + fs + i * fs * 1.5)}" font-family="{SVG_FONT_BODY}" '
            f'font-size="{_n(fs)}" fill="{DEFAULT_COLORS["muted"]}">{_esc(ln)}</text>')
    out.append("</svg>")
    return "\n".join(out)


def render_svg(layout: dict, colors: dict | None = None) -> str:
    lay = layout if isinstance(layout, dict) else {}
    if not lay.get("ok"):
        return _error_svg(lay.get("error") or "示意图数据不合法", lay.get("width") or 460.8)

    pal = _palette(colors)
    fs = lay.get("fonts") or FONT_SIZES
    w = float(lay["width"])
    h = float(lay["height"])
    aria = _clean(lay.get("title")) or "地理示意图"

    out: list[str] = [
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {_n(w)} {_n(h)}" '
        f'width="100%" preserveAspectRatio="xMinYMin meet" role="img" class="diagram" '
        f'data-diagram-ok="1" data-diagram-kind="{_esc(lay.get("kind") or "")}" '
        f'aria-label="{_esc(aria)}" style="width:100%;height:auto;display:block">',
        f'<title>{_esc(aria)}</title>',
        f'<g font-family="{SVG_FONT_BODY}" fill="{pal["ink"]}">',
        f'<rect x="0" y="0" width="{_n(w)}" height="{_n(h)}" fill="{pal["paper"]}"/>',
    ]

    # Title
    for i, ln in enumerate(lay.get("title_lines") or []):
        base = lay["title_baselines"][i]
        out.append(
            f'<text x="{_n(lay["title_x"])}" y="{_n(base)}" font-family="{SVG_FONT_TITLE}" '
            f'font-size="{_n(fs["title"])}" font-weight="700" fill="{pal["ink"]}">{_esc(ln)}</text>')

    # Zones axis
    axis = lay.get("axis")
    if isinstance(axis, dict):
        p0 = (axis["x0"], axis["y0"])
        p1 = (axis["x1"], axis["y1"])
        tri = _arrowhead_triangle(p0, p1, length=6.0, half_w=2.8)
        tri_pts = " ".join(f"{_n(px)},{_n(py)}" for px, py in tri)
        out.append(
            f'<line x1="{_n(p0[0])}" y1="{_n(p0[1])}" x2="{_n(p1[0])}" y2="{_n(p1[1])}" '
            f'stroke="{pal["accent"]}" stroke-width="1.2"/>')
        out.append(f'<polygon points="{tri_pts}" fill="{pal["accent"]}"/>')
        if axis.get("label"):
            if axis["orientation"] == "vertical":
                lx, ly = axis["label_x"], axis["label_y"]
                out.append(
                    f'<g transform="translate({_n(lx)},{_n(ly)}) rotate(90)">'
                    f'<rect x="{_n(-_text_width(axis["label"], fs["axis"]) / 2 - 5)}" y="{_n(-fs["axis"] * 0.72)}" '
                    f'width="{_n(_text_width(axis["label"], fs["axis"]) + 10)}" height="{_n(fs["axis"] * 1.45)}" '
                    f'rx="2" fill="{pal["paper"]}"/>'
                    f'<text x="0" y="{_n(fs["axis"] * 0.34)}" font-size="{_n(fs["axis"])}" '
                    f'font-weight="600" fill="{pal["accent"]}" text-anchor="middle">{_esc(axis["label"])}</text></g>')
            else:
                pill = _arrow_pill(axis["label_x"], axis["label_y"], axis["label"], 220.0, fs)
                if pill:
                    out.append(
                        f'<rect x="{_n(pill["x"])}" y="{_n(pill["y"])}" width="{_n(pill["w"])}" '
                        f'height="{_n(pill["h"])}" rx="2" fill="{pal["paper"]}"/>')
                    for ln in pill["lines"]:
                        out.append(
                            f'<text x="{_n(ln["x"])}" y="{_n(ln["baseline"])}" font-size="{_n(fs["axis"])}" '
                            f'font-weight="600" fill="{pal["accent"]}" text-anchor="middle">{_esc(ln["text"])}</text>')

    # Zone bands
    for b in lay.get("bands") or []:
        fill, stroke, sw, dashed = _role_style(b.get("role", "default"), pal)
        if b.get("role", "default") == "default" and b.get("index", 0) % 2 == 1:
            fill = pal["accent_soft"]
            stroke = pal["accent_border"]
        dash_attr = ' stroke-dasharray="4 2.5"' if dashed else ""
        out.append(
            f'<rect x="{_n(b["x"])}" y="{_n(b["y"])}" width="{_n(b["w"])}" height="{_n(b["h"])}" '
            f'rx="4" fill="{fill}" stroke="{stroke}" stroke-width="{_n(sw)}"{dash_attr}/>')
        for dx in b.get("dividers") or []:
            out.append(
                f'<line x1="{_n(dx)}" y1="{_n(b["y"] + 4)}" x2="{_n(dx)}" y2="{_n(b["y"] + b["h"] - 4)}" '
                f'stroke="{pal["grid"]}" stroke-width="0.7" stroke-dasharray="2.5 2"/>')
        for ln in b.get("name_lines") or []:
            out.append(
                f'<text x="{_n(ln["x"])}" y="{_n(ln["baseline"])}" font-family="{SVG_FONT_TITLE}" '
                f'font-size="{_n(fs["zone_name"])}" font-weight="700" fill="{pal["ink"]}">{_esc(ln["text"])}</text>')
        if b.get("share"):
            sh = b["share"]
            out.append(
                f'<text x="{_n(sh["x"])}" y="{_n(sh["baseline"])}" font-size="{_n(fs["axis"])}" '
                f'font-weight="700" fill="{pal["accent"]}">{_esc(sh["text"])}</text>')
        for ln in b.get("feat_lines") or []:
            out.append(
                f'<text x="{_n(ln["x"])}" y="{_n(ln["baseline"])}" font-size="{_n(fs["zone_body"])}" '
                f'fill="{pal["ink"]}">{_esc(ln["text"])}</text>')
        for ln in b.get("meas_lines") or []:
            out.append(
                f'<text x="{_n(ln["x"])}" y="{_n(ln["baseline"])}" font-size="{_n(fs["zone_body"])}" '
                f'fill="{pal["accent"]}">{_esc(ln["text"])}</text>')

    # Node boxes
    for bx in lay.get("boxes") or []:
        fill, stroke, sw, dashed = _role_style(bx.get("role", "default"), pal)
        dash_attr = ' stroke-dasharray="4 2.5"' if dashed else ""
        out.append(
            f'<rect x="{_n(bx["x"])}" y="{_n(bx["y"])}" width="{_n(bx["w"])}" height="{_n(bx["h"])}" '
            f'rx="{_n(bx.get("rx", 5.0))}" fill="{fill}" stroke="{stroke}" '
            f'stroke-width="{_n(sw)}"{dash_attr}/>')
        for ln in bx.get("title_lines") or []:
            out.append(
                f'<text x="{_n(ln["x"])}" y="{_n(ln["baseline"])}" font-family="{SVG_FONT_TITLE}" '
                f'font-size="{_n(fs["node_title"])}" font-weight="700" fill="{pal["ink"]}" '
                f'text-anchor="middle">{_esc(ln["text"])}</text>')
        for ln in bx.get("sub_lines") or []:
            out.append(
                f'<text x="{_n(ln["x"])}" y="{_n(ln["baseline"])}" font-size="{_n(fs["node_sub"])}" '
                f'fill="{pal["muted"]}" text-anchor="middle">{_esc(ln["text"])}</text>')

    # Arrows + pills
    for ar in lay.get("arrows") or []:
        pts = ar.get("points") or []
        if len(pts) < 2:
            continue
        color = pal["feedback"] if ar.get("feedback") else pal["edge"]
        dash_attr = ' stroke-dasharray="4 2.5"' if ar.get("dashed") else ""
        # Shorten final segment slightly so the stroke doesn't poke past the arrowhead tip
        p_prev, p_end = pts[-2], pts[-1]
        dx, dy = p_end[0] - p_prev[0], p_end[1] - p_prev[1]
        dist = math.hypot(dx, dy)
        draw_pts = list(pts)
        if dist > 6.0:
            draw_pts[-1] = (p_end[0] - dx / dist * 4.5, p_end[1] - dy / dist * 4.5)
        poly_str = " ".join(f"{_n(px)},{_n(py)}" for px, py in draw_pts)
        out.append(
            f'<polyline points="{poly_str}" fill="none" stroke="{color}" '
            f'stroke-width="1.15" stroke-linejoin="round"{dash_attr}/>')
        tri = _arrowhead_triangle(p_prev, p_end, length=6.2, half_w=3.0)
        tri_str = " ".join(f"{_n(px)},{_n(py)}" for px, py in tri)
        out.append(f'<polygon points="{tri_str}" fill="{color}"/>')
        pill = ar.get("pill")
        if pill:
            out.append(
                f'<rect x="{_n(pill["x"])}" y="{_n(pill["y"])}" width="{_n(pill["w"])}" '
                f'height="{_n(pill["h"])}" rx="2.5" fill="{pal["paper"]}" stroke="{pal["grid"]}" '
                f'stroke-width="0.5"/>')
            for ln in pill["lines"]:
                out.append(
                    f'<text x="{_n(ln["x"])}" y="{_n(ln["baseline"])}" font-size="{_n(fs["edge"])}" '
                    f'fill="{color}" text-anchor="middle">{_esc(ln["text"])}</text>')

    # Standalone labels (center label, column headers)
    for lb in lay.get("labels") or []:
        tone = pal.get(lb.get("tone", "ink"), pal["ink"])
        fw = ' font-weight="700"' if lb.get("bold") else ""
        out.append(
            f'<text x="{_n(lb["x"])}" y="{_n(lb["baseline"])}" font-size="{_n(lb["size"])}"'
            f'{fw} fill="{tone}" text-anchor="{lb.get("anchor", "start")}">{_esc(lb["text"])}</text>')

    # Note
    note_box = lay.get("note_box") or {}
    for i, ln in enumerate(note_box.get("lines") or []):
        if i < len(note_box.get("baselines") or []):
            out.append(
                f'<text x="{_n(note_box["x"])}" y="{_n(note_box["baselines"][i])}" '
                f'font-size="{_n(fs["note"])}" fill="{pal["muted"]}">{_esc(ln)}</text>')

    out.append("</g>")
    out.append("</svg>")
    return "\n".join(out)


# =========================================================================================
# PNG renderer (DOCX, 300 DPI)
# =========================================================================================

_FONT_CACHE: dict[tuple, object] = {}


def _load_font(path: str, size_px: int, role: str):
    key = (path, size_px)
    if key in _FONT_CACHE:
        return _FONT_CACHE[key]
    if ImageFont is None:
        raise DiagramFontError(f"Pillow 不可用（{_PIL_ERROR}），无法生成 PNG 示意图")
    if not path or not os.path.exists(path):
        raise DiagramFontError(f"中文字体不存在（{role}）：{path}")
    try:
        font = ImageFont.truetype(path, size_px, index=0)
    except Exception as exc:
        raise DiagramFontError(f"中文字体加载失败（{role}）：{path}；{exc}") from exc
    _FONT_CACHE[key] = font
    return font


def _rgb(value: str) -> tuple[int, int, int]:
    s = str(value or "").strip().lstrip("#")
    if len(s) == 3:
        s = "".join(c * 2 for c in s)
    if len(s) >= 6:
        try:
            return (int(s[0:2], 16), int(s[2:4], 16), int(s[4:6], 16))
        except ValueError:
            pass
    return (30, 36, 33)


def _dashed_line(draw, p0, p1, color, width_px: int, dash_px: tuple[float, float]) -> None:
    x0, y0 = p0
    x1, y1 = p1
    dx, dy = x1 - x0, y1 - y0
    length = math.hypot(dx, dy)
    if length <= 0:
        return
    ux, uy = dx / length, dy / length
    on, off = dash_px
    pos = 0.0
    while pos < length:
        end = min(pos + on, length)
        draw.line([(x0 + ux * pos, y0 + uy * pos), (x0 + ux * end, y0 + uy * end)],
                  fill=color, width=width_px)
        pos = end + off


def _dashed_rect(draw, box, color, width_px: int, dash_px: tuple[float, float]) -> None:
    x0, y0, x1, y1 = box
    for a, b in (((x0, y0), (x1, y0)), ((x1, y0), (x1, y1)),
                 ((x1, y1), (x0, y1)), ((x0, y1), (x0, y0))):
        _dashed_line(draw, a, b, color, width_px, dash_px)


def render_png(layout: dict, *, dpi: int = 300, colors: dict | None = None) -> bytes:
    if not isinstance(layout, dict) or not layout.get("ok"):
        msg = (layout or {}).get("error") if isinstance(layout, dict) else "layout 不是对象"
        raise DiagramRenderError(f"示意图数据有误，无法生成 PNG：{msg or '未知原因'}")
    if Image is None:
        raise DiagramRenderError(f"Pillow 不可用（{_PIL_ERROR}），无法生成 PNG 示意图")

    pal = _palette(colors)
    fs = layout.get("fonts") or FONT_SIZES
    scale = float(dpi) / 72.0

    def px(v: float) -> float:
        return float(v) * scale

    def sw(pt_val: float) -> int:
        return max(1, int(round(float(pt_val) * scale)))

    w_px = int(round(float(layout["width"]) * scale))
    h_px = int(round(float(layout["height"]) * scale))
    image = Image.new("RGB", (w_px, h_px), _rgb(pal["paper"]))
    draw = ImageDraw.Draw(image)

    def get_font(kind: str, size_pt: float):
        role = "标题" if kind == "title" else "正文"
        path = CJK_TITLE_FONT if kind == "title" else CJK_BODY_FONT
        return _load_font(path, max(8, int(round(float(size_pt) * scale))), role)

    ink = _rgb(pal["ink"])
    muted = _rgb(pal["muted"])
    accent = _rgb(pal["accent"])
    paper = _rgb(pal["paper"])
    grid_c = _rgb(pal["grid"])

    # Title
    if layout.get("title_lines"):
        tf = get_font("title", fs["title"])
        for i, ln in enumerate(layout["title_lines"]):
            draw.text((px(layout["title_x"]), px(layout["title_baselines"][i])),
                      ln, font=tf, fill=ink, anchor="ls")

    # Zones axis
    axis = layout.get("axis")
    if isinstance(axis, dict):
        p0 = (px(axis["x0"]), px(axis["y0"]))
        p1 = (px(axis["x1"]), px(axis["y1"]))
        draw.line([p0, p1], fill=accent, width=sw(1.2))
        tri = _arrowhead_triangle(p0, p1, length=px(6.0), half_w=px(2.8))
        draw.polygon(tri, fill=accent)
        if axis.get("label"):
            af = get_font("title", fs["axis"])
            if axis["orientation"] == "vertical":
                # Draw rotated text onto a small temporary canvas and paste
                tw_px = int(round(_text_width(axis["label"], fs["axis"]) * scale)) + sw(12)
                th_px = int(round(fs["axis"] * 1.6 * scale)) + sw(4)
                tmp = Image.new("RGB", (tw_px, th_px), paper)
                td = ImageDraw.Draw(tmp)
                td.text((tw_px / 2.0, th_px * 0.72), axis["label"], font=af, fill=accent, anchor="ms")
                rot = tmp.rotate(-90, expand=True)
                rx = int(round(px(axis["label_x"]) - rot.width / 2.0))
                ry = int(round(px(axis["label_y"]) - rot.height / 2.0))
                image.paste(rot, (max(0, rx), max(0, ry)))
            else:
                pill = _arrow_pill(axis["label_x"], axis["label_y"], axis["label"], 220.0, fs)
                if pill:
                    draw.rectangle([px(pill["x"]), px(pill["y"]),
                                    px(pill["x"] + pill["w"]), px(pill["y"] + pill["h"])],
                                   fill=paper)
                    for ln in pill["lines"]:
                        draw.text((px(ln["x"]), px(ln["baseline"])), ln["text"],
                                  font=af, fill=accent, anchor="ms")

    # Zone bands
    zn_font = get_font("title", fs["zone_name"])
    zb_font = get_font("body", fs["zone_body"])
    za_font = get_font("title", fs["axis"])
    for b in layout.get("bands") or []:
        fill_hex, stroke_hex, stroke_pt, dashed = _role_style(b.get("role", "default"), pal)
        if b.get("role", "default") == "default" and b.get("index", 0) % 2 == 1:
            fill_hex = pal["accent_soft"]
            stroke_hex = pal["accent_border"]
        box = [px(b["x"]), px(b["y"]), px(b["x"] + b["w"]), px(b["y"] + b["h"])]
        draw.rounded_rectangle(box, radius=px(4.0), fill=_rgb(fill_hex))
        if dashed:
            _dashed_rect(draw, box, _rgb(stroke_hex), sw(stroke_pt), (px(4.0), px(2.5)))
        else:
            draw.rounded_rectangle(box, radius=px(4.0), outline=_rgb(stroke_hex), width=sw(stroke_pt))
        for dx in b.get("dividers") or []:
            _dashed_line(draw, (px(dx), px(b["y"] + 4)), (px(dx), px(b["y"] + b["h"] - 4)),
                         grid_c, sw(0.7), (px(2.5), px(2.0)))
        for ln in b.get("name_lines") or []:
            draw.text((px(ln["x"]), px(ln["baseline"])), ln["text"], font=zn_font, fill=ink, anchor="ls")
        if b.get("share"):
            sh = b["share"]
            draw.text((px(sh["x"]), px(sh["baseline"])), sh["text"], font=za_font, fill=accent, anchor="ls")
        for ln in b.get("feat_lines") or []:
            draw.text((px(ln["x"]), px(ln["baseline"])), ln["text"], font=zb_font, fill=ink, anchor="ls")
        for ln in b.get("meas_lines") or []:
            draw.text((px(ln["x"]), px(ln["baseline"])), ln["text"], font=zb_font, fill=accent, anchor="ls")

    # Node boxes
    nt_font = get_font("title", fs["node_title"])
    ns_font = get_font("body", fs["node_sub"])
    for bx in layout.get("boxes") or []:
        fill_hex, stroke_hex, stroke_pt, dashed = _role_style(bx.get("role", "default"), pal)
        box = [px(bx["x"]), px(bx["y"]), px(bx["x"] + bx["w"]), px(bx["y"] + bx["h"])]
        rad = px(bx.get("rx", 5.0))
        draw.rounded_rectangle(box, radius=rad, fill=_rgb(fill_hex))
        if dashed:
            _dashed_rect(draw, box, _rgb(stroke_hex), sw(stroke_pt), (px(4.0), px(2.5)))
        else:
            draw.rounded_rectangle(box, radius=rad, outline=_rgb(stroke_hex), width=sw(stroke_pt))
        for ln in bx.get("title_lines") or []:
            draw.text((px(ln["x"]), px(ln["baseline"])), ln["text"], font=nt_font, fill=ink, anchor="ms")
        for ln in bx.get("sub_lines") or []:
            draw.text((px(ln["x"]), px(ln["baseline"])), ln["text"], font=ns_font, fill=muted, anchor="ms")

    # Arrows + pills
    ef = get_font("body", fs["edge"])
    for ar in layout.get("arrows") or []:
        pts = ar.get("points") or []
        if len(pts) < 2:
            continue
        col = _rgb(pal["feedback"] if ar.get("feedback") else pal["edge"])
        p_prev, p_end = pts[-2], pts[-1]
        dx, dy = p_end[0] - p_prev[0], p_end[1] - p_prev[1]
        dist = math.hypot(dx, dy)
        draw_pts = list(pts)
        if dist > 6.0:
            draw_pts[-1] = (p_end[0] - dx / dist * 4.5, p_end[1] - dy / dist * 4.5)
        for i in range(len(draw_pts) - 1):
            a = (px(draw_pts[i][0]), px(draw_pts[i][1]))
            b = (px(draw_pts[i + 1][0]), px(draw_pts[i + 1][1]))
            if ar.get("dashed"):
                _dashed_line(draw, a, b, col, sw(1.15), (px(4.0), px(2.5)))
            else:
                draw.line([a, b], fill=col, width=sw(1.15))
        tri = _arrowhead_triangle((px(p_prev[0]), px(p_prev[1])),
                                  (px(p_end[0]), px(p_end[1])),
                                  length=px(6.2), half_w=px(3.0))
        draw.polygon(tri, fill=col)
        pill = ar.get("pill")
        if pill:
            pbox = [px(pill["x"]), px(pill["y"]),
                    px(pill["x"] + pill["w"]), px(pill["y"] + pill["h"])]
            draw.rounded_rectangle(pbox, radius=px(2.5), fill=paper, outline=grid_c, width=sw(0.5))
            for ln in pill["lines"]:
                draw.text((px(ln["x"]), px(ln["baseline"])), ln["text"], font=ef, fill=col, anchor="ms")

    # Standalone labels
    for lb in layout.get("labels") or []:
        lf = get_font("title" if lb.get("bold") else "body", lb["size"])
        col = _rgb(pal.get(lb.get("tone", "ink"), pal["ink"]))
        anc = {"middle": "ms", "end": "rs"}.get(lb.get("anchor", "start"), "ls")
        draw.text((px(lb["x"]), px(lb["baseline"])), lb["text"], font=lf, fill=col, anchor=anc)

    # Note
    note_box = layout.get("note_box") or {}
    nf = get_font("body", fs["note"])
    for i, ln in enumerate(note_box.get("lines") or []):
        if i < len(note_box.get("baselines") or []):
            draw.text((px(note_box["x"]), px(note_box["baselines"][i])),
                      ln, font=nf, fill=muted, anchor="ls")

    buf = io.BytesIO()
    image.save(buf, format="PNG", dpi=(dpi, dpi), optimize=True)
    return buf.getvalue()
