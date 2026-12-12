#!/usr/bin/env python3
# Copyright 2026 Learning Commons
# SPDX-License-Identifier: Apache-2.0

"""Deterministic code gate for lesson.json and files produced by render_documents.py.

Two-tier design:
1. Hard Fail contracts (non-zero exit): missing/corrupt outputs, lost images,
   unresolved `from_shared` keys, empty sections, non-sequential `材料N` numbering,
   phase minutes mismatching declared lesson duration, `display="large"` misused on
   long-text tables, and explicit unfinished placeholders.
2. Soft Metrics (printed to stdout and optionally saved via `--metrics-json`, never
   blocking): task/subquestion counts, student character count, and per-minute
   density ratios forwarded to Dimension 6 (classroom feasibility) evaluation.
"""
from __future__ import annotations

import argparse
import json
import re
import sys
import zipfile
from html.parser import HTMLParser
from pathlib import Path
from xml.etree import ElementTree


class _VisibleTextParser(HTMLParser):
    def __init__(self) -> None:
        super().__init__()
        self._hidden_depth = 0
        self.parts: list[str] = []

    def handle_starttag(self, tag: str, attrs) -> None:
        if tag.lower() in {"script", "style", "head"}:
            self._hidden_depth += 1

    def handle_endtag(self, tag: str) -> None:
        if tag.lower() in {"script", "style", "head"} and self._hidden_depth:
            self._hidden_depth -= 1

    def handle_data(self, data: str) -> None:
        if not self._hidden_depth and data.strip():
            self.parts.append(data.strip())


def _safe_doc_id(raw: object, fallback: str) -> str:
    value = str(raw or fallback)
    return re.sub(r"[^\w\-]", "_", Path(value).name) or fallback


def _check_html(path: Path) -> list[str]:
    try:
        source = path.read_text(encoding="utf-8")
    except (OSError, UnicodeError) as exc:
        return [f"cannot read UTF-8 HTML: {exc}"]
    parser = _VisibleTextParser()
    try:
        parser.feed(source)
        parser.close()
    except Exception as exc:
        return [f"invalid HTML stream: {exc}"]
    return [] if " ".join(parser.parts).strip() else ["HTML has no visible body text"]


#: Text the renderers emit where an image could not be embedded. Both the DOCX and the
#: HTML product use these; a rendered deliverable that contains one lost content.
_IMAGE_FAILURE_MARKERS = (
    "图片格式无法嵌入",
    "图片未能嵌入",
    "图片读取失败",
    "图片嵌入失败",
    "SVG 光栅化失败",
    "示意图组件不可用",
    "示意图数据有误",
    "示意图渲染失败",
)

_MATERIAL_NUM_RE = re.compile(r"^\s*材料\s*(\d+)\b|^\s*材料\s*(\d+)(?=[\s｜|:：·—\-])")
_DURATION_RE = re.compile(r"(\d+)\s*分钟")
_CIRCLED_SUBQ_RE = re.compile(r"[①②③④⑤⑥⑦⑧⑨⑩⑪⑫]")
_PAREN_SUBQ_RE = re.compile(r"[（(]\s*[1-9]\s*[）)]")
_PLACEHOLDER_RE = re.compile(
    r"\b(?:TODO|TBD)\b|[【\[]\s*待(?:补充|填写|完善)\s*[】\]]|占位符|此处插图|播放相关视频"
)
_STUDENT_LEAK_RE = re.compile(
    r"预期回答(?:边界)?|阶梯提示|纠偏路径|教师怎么带|参考答案|答案要点|一境到底|承重问题|教师活动|设计意图与预期"
)
_TASK_HEAD_RE = re.compile(r"^\s*(?:任务|活动|探究|课后任务)\s*\d*")
_DATA_TOKEN_RE = re.compile(
    r"\d+(?:\.\d+)?\s*(?:%|％|毫米|mm|千米|公里|km|平方公里|平方千米|万亩|亩|公顷|万元|亿元|万吨|亿吨|℃|万千瓦|亿千瓦时|元/斤|元)"
)


def _get_expand_blocks():
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    try:
        from lesson_common import expand_blocks  # noqa: E402
        return expand_blocks
    except ImportError:  # pragma: no cover - scripts dir is always alongside this file
        return None


def _iter_expanded_blocks(blocks, shared: dict, audience: str):
    """Yield every expanded block recursively (descending into columns/group)."""
    expand_blocks = _get_expand_blocks()
    if expand_blocks is not None:
        blocks = expand_blocks(blocks or [], shared, audience)
    for blk in blocks or []:
        if not isinstance(blk, dict):
            continue
        yield blk
        kind = str(blk.get("type") or "").strip().lower()
        if kind == "columns":
            yield from _iter_expanded_blocks(blk.get("left") or [], shared, audience)
            yield from _iter_expanded_blocks(blk.get("right") or [], shared, audience)
        elif kind == "group":
            yield from _iter_expanded_blocks(blk.get("blocks") or [], shared, audience)


def _iter_raw_blocks(blocks):
    """Yield raw blocks before `from_shared` expansion to check dangling keys."""
    for blk in blocks or []:
        if not isinstance(blk, dict):
            continue
        yield blk
        kind = str(blk.get("type") or "").strip().lower()
        if kind == "columns":
            yield from _iter_raw_blocks(blk.get("left") or [])
            yield from _iter_raw_blocks(blk.get("right") or [])
        elif kind == "group":
            yield from _iter_raw_blocks(blk.get("blocks") or [])


def _count_figure_blocks(document: dict, shared: dict | None = None) -> int:
    """How many figure blocks a document declares, after `from_shared` expansion."""
    audience = document.get("audience") or "teacher"
    shared_dict = shared if isinstance(shared, dict) else {}
    total = 0
    for seq in [document.get("preamble") or []] + [
        s.get("blocks") or [] for s in (document.get("sections") or []) if isinstance(s, dict)
    ]:
        for blk in _iter_expanded_blocks(seq, shared_dict, audience):
            kind = str(blk.get("type") or "").strip().lower()
            if kind in {"figure", "image"}:
                total += 1
    return total


def _block_visible_texts(blk: dict, audience: str = "teacher") -> list[str]:
    """Extract user-visible text strings from a leaf block (excluding URLs)."""
    kind = str(blk.get("type") or "").strip().lower()
    if kind == "visual_slot":
        texts: list[str] = []
        for key in ("label", "title", "map_type", "student_action"):
            val = blk.get(key)
            if isinstance(val, str) and val.strip():
                texts.append(val)
        if audience != "student":
            raw_must = blk.get("must_show")
            if isinstance(raw_must, str) and raw_must.strip():
                texts.append(raw_must)
            elif isinstance(raw_must, list):
                texts.extend(str(x) for x in raw_must if isinstance(x, str) and x.strip())
            hint = blk.get("source_hint")
            if isinstance(hint, str) and hint.strip():
                texts.append(hint)
        return texts

    texts = []
    for key in ("text", "title", "label", "name", "caption", "note", "center_label", "axis_label"):
        val = blk.get(key)
        if isinstance(val, str) and val.strip():
            texts.append(val)
    for list_key in ("nodes", "edges", "zones"):
        seq = blk.get(list_key)
        if isinstance(seq, list):
            for entry in seq:
                if isinstance(entry, str) and entry.strip():
                    texts.append(entry)
                elif isinstance(entry, dict):
                    for subk in ("label", "sublabel", "name", "features", "measure"):
                        sv = entry.get(subk)
                        if isinstance(sv, str) and sv.strip():
                            texts.append(sv)
                        elif isinstance(sv, list):
                            texts.extend(str(x) for x in sv if isinstance(x, str) and x.strip())
    items = blk.get("items")
    if isinstance(items, list):
        for item in items:
            if isinstance(item, str) and item.strip():
                texts.append(item)
            elif isinstance(item, dict):
                for subk in ("title", "text", "label"):
                    sv = item.get(subk)
                    if isinstance(sv, str) and sv.strip():
                        texts.append(sv)
    for key in ("headers",):
        vals = blk.get(key)
        if isinstance(vals, list):
            texts.extend(str(v) for v in vals if isinstance(v, str) and v.strip())
    rows = blk.get("rows")
    if isinstance(rows, list):
        for row in rows:
            if isinstance(row, list):
                texts.extend(str(c) for c in row if isinstance(c, str) and c.strip())
    return texts


def _extract_declared_minutes(document: dict, shared: dict) -> int | None:
    for candidate in (document.get("meta"), shared.get("meta_line")):
        if isinstance(candidate, str):
            m = _DURATION_RE.search(candidate)
            if m:
                return int(m.group(1))
    return None


def _validate_block_schema(doc_id: str, blk: dict) -> list[str]:
    """Deterministic schema checks for complex structured blocks so models get exact
    errors before rendering instead of reading renderer source or patching HTML."""
    kind = str(blk.get("type") or "").strip().lower()
    errs: list[str] = []
    scripts_dir = str(Path(__file__).resolve().parent)
    if scripts_dir not in sys.path:
        sys.path.insert(0, scripts_dir)

    if kind == "diagram":
        try:
            import diagram_geo
            layout = diagram_geo.compute_layout(blk)
            if not layout.get("ok"):
                errs.append(f"{doc_id}: diagram schema error: {layout.get('error', 'invalid diagram')}")
        except Exception as exc:
            errs.append(f"{doc_id}: diagram validation error: {exc}")
    elif kind == "chart":
        try:
            import chart_bars
            layout = chart_bars.compute_layout(blk)
            if not layout.get("ok"):
                errs.append(f"{doc_id}: chart schema error: {layout.get('error', 'invalid chart')}")
        except Exception as exc:
            errs.append(f"{doc_id}: chart validation error: {exc}")
    elif kind == "visual_slot":
        label = str(blk.get("label") or blk.get("title") or "").strip()
        raw_must = blk.get("must_show")
        has_must = (isinstance(raw_must, str) and bool(raw_must.strip())) or (
            isinstance(raw_must, list) and any(str(x).strip() for x in raw_must)
        )
        has_action = bool(str(blk.get("student_action") or "").strip())
        if not label:
            errs.append(f"{doc_id}: visual_slot missing non-empty 'label'")
        if not (has_must or has_action):
            errs.append(
                f"{doc_id}: visual_slot '{label or '(unnamed)'}' must specify 'must_show' or 'student_action'"
            )
    elif kind == "lesson_map":
        rows = blk.get("rows")
        if not isinstance(rows, list) or not any(isinstance(r, dict) for r in rows):
            errs.append(f"{doc_id}: lesson_map must contain a non-empty 'rows' array of objects")
    return errs


def _check_source_contracts(
    source: dict, selected: list[tuple[str, dict]]
) -> tuple[list[str], dict]:
    """Run deterministic Hard Fail checks and compute Soft Metrics on source JSON."""
    shared = source.get("shared") if isinstance(source.get("shared"), dict) else {}
    hard_failures: list[str] = []

    for sk, sv in shared.items():
        if isinstance(sv, dict) and str(sv.get("type") or "").strip().lower() == "faceted":
            hard_failures.append(
                f"shared.{sk}: remove '\"type\": \"faceted\"' on student/teacher dual objects"
            )

    metrics: dict = {
        "declared_minutes": None,
        "phase_count": 0,
        "phase_minutes_sum": 0,
        "material_count": 0,
        "task_count": 0,
        "subquestion_count": 0,
        "visual_count": 0,
        "student_char_count": 0,
        "chars_per_min": None,
        "subquestions_per_10min": None,
        "teacher_echoed_data": [],
        "advisories": [],
    }

    student_metrics_captured = False
    student_data_tokens: set[str] = set()
    teacher_activity_texts: list[str] = []

    for doc_id, document in selected:
        audience = str(document.get("audience") or "teacher")
        sections = document.get("sections") or []
        preamble = document.get("preamble") or []

        # 1. Empty sections & unresolved from_shared keys (raw pass)
        raw_seqs = [preamble]
        for idx, sec in enumerate(sections, start=1):
            if not isinstance(sec, dict):
                continue
            sec_blocks = sec.get("blocks")
            heading = str(sec.get("heading") or f"section_{idx}")
            if not isinstance(sec_blocks, list) or len(sec_blocks) == 0:
                hard_failures.append(f"{doc_id}: empty section '{heading}'")
            else:
                raw_seqs.append(sec_blocks)

        for seq in raw_seqs:
            for blk in _iter_raw_blocks(seq):
                if str(blk.get("type") or "").strip().lower() == "from_shared":
                    key = blk.get("key")
                    if not isinstance(key, str) or key not in shared:
                        hard_failures.append(
                            f"{doc_id}: unresolved from_shared key '{key}'"
                        )

        # 2. Expanded pass: schema, material ordering, phase minutes, display=large, placeholders, leakage, soft metrics
        material_first_seen: list[int] = []
        phase_minutes: list[int] = []
        doc_tasks = 0
        doc_subqs = 0
        doc_chars = 0
        doc_visuals = 0

        for seq in raw_seqs:
            for blk in _iter_expanded_blocks(seq, shared, audience):
                kind = str(blk.get("type") or "").strip().lower()

                # Block schema checks (diagram/chart/visual_slot/lesson_map)
                hard_failures.extend(_validate_block_schema(doc_id, blk))

                # Visual carrier count
                if kind in {"chart", "diagram", "figure", "image", "visual_slot"}:
                    doc_visuals += 1

                # Material numbering order (based on first appearance of each 材料N across heading/card/callout)
                mat_candidates: list[str] = []
                if kind in {"h3", "heading", "paragraph"}:
                    mat_candidates.append(str(blk.get("text") or ""))
                elif kind == "source_card":
                    mat_candidates.append(str(blk.get("title") or ""))
                elif kind == "callout":
                    mat_candidates.append(str(blk.get("label") or ""))
                for txt in mat_candidates:
                    m = _MATERIAL_NUM_RE.match(txt)
                    if m:
                        num = int(m.group(1) or m.group(2))
                        if num not in material_first_seen:
                            material_first_seen.append(num)

                # Phase minutes
                if kind == "phase_header":
                    mins = blk.get("minutes")
                    if isinstance(mins, int) and mins > 0:
                        phase_minutes.append(mins)

                # Long-text table misusing display="large"
                if kind == "table" and str(blk.get("display") or "").strip().lower() == "large":
                    rows = blk.get("rows") or []
                    max_cell = 0
                    for row in rows:
                        if isinstance(row, list):
                            for cell in row:
                                max_cell = max(max_cell, len(str(cell or "").strip()))
                    if len(rows) > 6 or max_cell > 25:
                        hard_failures.append(
                            f"{doc_id}: table with display='large' exceeds compact threshold "
                            f"(rows={len(rows)}, max_cell_chars={max_cell})"
                        )

                # Unfinished template placeholder markers & student-doc teacher leakage
                texts = _block_visible_texts(blk, audience=audience)
                for txt in texts:
                    pm = _PLACEHOLDER_RE.search(txt)
                    if pm:
                        hard_failures.append(
                            f"{doc_id}: unfinished placeholder '{pm.group(0)}' found"
                        )
                    if audience == "student":
                        lm = _STUDENT_LEAK_RE.search(txt)
                        if lm:
                            hard_failures.append(
                                f"{doc_id}: student document leaks teacher/internal term '{lm.group(0)}'"
                            )

                # Collect student data tokens & teacher activity column text for soft overlap advisory
                if audience == "student" and kind not in {"group", "columns", "instructions"}:
                    for t_piece in texts:
                        for dm in _DATA_TOKEN_RE.findall(t_piece):
                            student_data_tokens.add(re.sub(r"\s+", "", dm))
                if audience == "teacher" and kind == "table":
                    headers = [str(h or "") for h in (blk.get("headers") or [])]
                    tea_col = next((i for i, h in enumerate(headers) if "教师活动" in h), None)
                    if tea_col is not None:
                        for row in (blk.get("rows") or []):
                            if isinstance(row, list) and tea_col < len(row):
                                teacher_activity_texts.append(str(row[tea_col] or ""))

                # Soft metrics accumulation
                if kind not in {"group", "columns"}:
                    doc_chars += sum(len(re.sub(r"\s+", "", t)) for t in texts)
                is_task = (
                    kind == "instructions"
                    or (kind == "callout" and str(blk.get("kind") or "").strip().lower() == "student-task")
                )
                if is_task:
                    task_txt = str(blk.get("text") or "")
                    task_label = str(blk.get("label") or "")
                    if _TASK_HEAD_RE.match(task_txt) or _TASK_HEAD_RE.match(task_label) or kind == "instructions":
                        doc_tasks += 1
                    circled = _CIRCLED_SUBQ_RE.findall(task_txt)
                    if circled:
                        doc_subqs += len(circled)
                    else:
                        parens = _PAREN_SUBQ_RE.findall(task_txt)
                        doc_subqs += len(parens) if parens else (1 if task_txt.strip() else 0)

        # Validate material numbering continuity when >= 2 numbered materials exist
        if len(material_first_seen) >= 2:
            expected_seq = list(range(1, len(material_first_seen) + 1))
            if material_first_seen != expected_seq:
                seq_str = " -> ".join(f"材料{n}" for n in material_first_seen)
                hard_failures.append(
                    f"{doc_id}: material numbering out of order ({seq_str})"
                )

        # Validate phase minutes against declared duration for multi-phase teacher docs
        declared = _extract_declared_minutes(document, shared)
        if audience == "teacher" and phase_minutes:
            metrics["phase_count"] = len(phase_minutes)
            metrics["phase_minutes_sum"] = sum(phase_minutes)
            if declared is not None:
                metrics["declared_minutes"] = declared
                if len(phase_minutes) >= 2 and sum(phase_minutes) != declared:
                    hard_failures.append(
                        f"{doc_id}: phase minutes sum ({sum(phase_minutes)}) "
                        f"does not match declared duration ({declared}分钟)"
                    )

        # Record soft metrics primarily from student document (fallback to teacher doc)
        if audience == "student" or (not student_metrics_captured and audience == "teacher"):
            if declared is not None and metrics["declared_minutes"] is None:
                metrics["declared_minutes"] = declared
            metrics["material_count"] = max(metrics["material_count"], len(material_first_seen))
            metrics["task_count"] = doc_tasks
            metrics["subquestion_count"] = doc_subqs
            metrics["visual_count"] = doc_visuals
            metrics["student_char_count"] = doc_chars
            if audience == "student":
                student_metrics_captured = True

    dur = metrics["declared_minutes"]
    if isinstance(dur, int) and dur > 0:
        metrics["chars_per_min"] = round(metrics["student_char_count"] / dur, 1)
        metrics["subquestions_per_10min"] = round(metrics["subquestion_count"] * 10.0 / dur, 1)

    # Non-blocking soft advisories for self-critique
    advisories: list[str] = []
    if isinstance(dur, int) and dur >= 35:
        if metrics["student_char_count"] > 3000 or metrics["subquestion_count"] > 12:
            advisories.append(
                f"student load high (student_chars={metrics['student_char_count']}, "
                f"subquestions={metrics['subquestion_count']}; 45min comfort target: ~1800-2600 chars, 6-10 subquestions)"
            )
    if student_data_tokens and teacher_activity_texts:
        tea_joined = re.sub(r"\s+", "", " ".join(teacher_activity_texts))
        echoed = sorted(tok for tok in student_data_tokens if tok in tea_joined)
        metrics["teacher_echoed_data"] = echoed
        if len(echoed) >= 4:
            sample = ", ".join(echoed[:5])
            advisories.append(
                f"teacher activity repeats {len(echoed)} material data values ({sample}) — "
                "keep data in materials/visual_slot and focus teacher talk on questioning & conceptualizing"
            )
    metrics["advisories"] = advisories

    return hard_failures, metrics


def _check_docx(path: Path, expected_figures: int | None = None) -> list[str]:
    required = {"[Content_Types].xml", "word/document.xml"}
    try:
        with zipfile.ZipFile(path) as archive:
            missing = sorted(required - set(archive.namelist()))
            if missing:
                return ["DOCX is missing required parts: " + ", ".join(missing)]
            bad_member = archive.testzip()
            if bad_member:
                return [f"DOCX contains a corrupt ZIP member: {bad_member}"]
            document_xml = archive.read("word/document.xml")
            media = [n for n in archive.namelist() if n.startswith("word/media/")]
    except (OSError, zipfile.BadZipFile, KeyError) as exc:
        return [f"cannot open DOCX package: {exc}"]
    try:
        root = ElementTree.fromstring(document_xml)
    except ElementTree.ParseError as exc:
        return [f"DOCX document.xml is invalid: {exc}"]
    text = "".join(
        node.text or ""
        for node in root.iter()
        if node.tag.rsplit("}", 1)[-1] == "t"
    ).strip()
    errors: list[str] = []
    if not text:
        errors.append("DOCX has no readable document text")
    drawing_tag = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}drawing"
    drawings = sum(1 for node in root.iter() if node.tag == drawing_tag)
    if drawings and not media:
        errors.append(f"DOCX has {drawings} drawing(s) but no embedded media")
    for marker in _IMAGE_FAILURE_MARKERS:
        if marker in text:
            errors.append(f"DOCX still contains an image-failure placeholder: {marker}")
    if expected_figures is not None and drawings < expected_figures:
        errors.append(
            f"DOCX embeds {drawings} image(s) but the source declares "
            f"{expected_figures} figure(s) — some image did not make it into the document"
        )
    return errors


def _format_soft_metrics(metrics: dict) -> str:
    dur = metrics.get("declared_minutes")
    dur_str = f"{dur}min" if dur is not None else "n/a"
    cpm = metrics.get("chars_per_min")
    cpm_str = f"{cpm}" if cpm is not None else "n/a"
    sp10 = metrics.get("subquestions_per_10min")
    sp10_str = f"{sp10}" if sp10 is not None else "n/a"
    return (
        f"soft-metrics: duration={dur_str} phases={metrics['phase_count']} "
        f"phase_sum={metrics['phase_minutes_sum']} materials={metrics['material_count']} "
        f"tasks={metrics['task_count']} subquestions={metrics['subquestion_count']} "
        f"visuals={metrics.get('visual_count', 0)} "
        f"student_chars={metrics['student_char_count']} chars_per_min={cpm_str} "
        f"subq_per_10min={sp10_str}"
    )


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("input", help="source JSON passed to render_documents.py")
    parser.add_argument("--format", choices=["html", "docx", "both"], default="html")
    parser.add_argument("--only", nargs="*", default=None,
                        help="document ids requested from render_documents.py")
    parser.add_argument("--outdir", default=".")
    parser.add_argument("--precheck", action="store_true",
                        help="validate lesson.json contracts and schema only (before rendering)")
    parser.add_argument("--metrics-json", default=None,
                        help="optional path to write soft-metrics JSON for Dimension 6 evaluation")
    args = parser.parse_args()

    try:
        source = json.loads(Path(args.input).read_text(encoding="utf-8"))
    except (OSError, UnicodeError, json.JSONDecodeError) as exc:
        print(f"error: cannot read source JSON: {exc}", file=sys.stderr)
        return 1

    documents = source.get("documents")
    if not isinstance(documents, list) or not documents:
        print("error: no `documents` array in input", file=sys.stderr)
        return 1

    selected: list[tuple[str, dict]] = []
    for index, document in enumerate(documents, start=1):
        if not isinstance(document, dict):
            print(f"error: documents[{index - 1}] is not an object", file=sys.stderr)
            return 1
        raw_id = str(document.get("id") or f"document_{index}")
        safe_id = _safe_doc_id(raw_id, f"document_{index}")
        if args.only and raw_id not in args.only and safe_id not in args.only:
            continue
        selected.append((safe_id, document))

    if not selected:
        print("error: no documents selected; check --only ids", file=sys.stderr)
        return 1

    suffixes = [".html"]
    if args.format in {"docx", "both"}:
        suffixes.append(".docx")

    outdir = Path(args.outdir)
    failures: list[str] = []
    checked: list[str] = []
    shared = source.get("shared") or {}

    # Tier 1a: source contract hard checks & soft metrics
    contract_failures, soft_metrics = _check_source_contracts(source, selected)
    failures.extend(contract_failures)

    if args.metrics_json:
        Path(args.metrics_json).write_text(
            json.dumps(soft_metrics, ensure_ascii=False, indent=2),
            encoding="utf-8",
        )

    if args.precheck:
        print(_format_soft_metrics(soft_metrics))
        for adv in soft_metrics.get("advisories") or []:
            print("advisory: " + adv)
        if failures:
            for failure in failures:
                print("FAIL " + failure, file=sys.stderr)
            return 1
        print("precheck passed")
        return 0

    # Tier 1b: rendered file usability checks
    for doc_id, document in selected:
        expected = _count_figure_blocks(document, shared) if isinstance(shared, dict) else None
        for suffix in suffixes:
            path = outdir / f"{doc_id}{suffix}"
            if not path.is_file():
                failures.append(f"{path}: missing")
                continue
            if path.stat().st_size == 0:
                failures.append(f"{path}: empty")
                continue
            errors = (_check_html(path) if suffix == ".html"
                      else _check_docx(path, expected_figures=expected))
            if errors:
                failures.extend(f"{path}: {error}" for error in errors)
            else:
                checked.append(str(path))

    print(_format_soft_metrics(soft_metrics))
    for adv in soft_metrics.get("advisories") or []:
        print("advisory: " + adv)

    if failures:
        for failure in failures:
            print("FAIL " + failure, file=sys.stderr)
        return 1
    print("verified " + ", ".join(checked))
    return 0


if __name__ == "__main__":
    sys.exit(main())
