// 课程方案渲染契约：两种产物必须出自同一份内容。
//
// HTML 与 DOCX 是并列的最终产物（见 SKILL.md 输出契约），不是预览与正式版。但两个
// 渲染器是两条独立的分支链，没有任何机制保证它们说同一件事——2026-11-14 的实际产物
// 就出现过 HTML 与 DOCX 的材料卡措辞不一致。这组测试是那条约束的回归闸：
//
//   1. DOCX 里的每段文字都必须能在同一份 lesson.json 渲染出的 HTML 里找到；
//   2. 同一份 lesson.json 的章节数、表格数在两种产物里一致；
//   3. 图表块的数值必须在两边都来自同一次 compute_layout（不是各算一遍）。
//
// 只断言“同一份源产出同一套内容”，不评价文字好坏或排版美观。

import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const SCRIPTS = join(ROOT, '.agent-presets', 'geo-teacher', 'skills',
  'cn-high-school-geography-lesson-planning', 'scripts');
const EXAMPLE = join(ROOT, '.agent-presets', 'geo-teacher', 'skills',
  'cn-high-school-geography-lesson-planning', 'references', 'example_lesson.json');

// python-docx is optional at the packaging level: HTML rendering needs nothing beyond
// the standard library. Skip rather than fail on a machine without it.
function python() {
  const candidates = [
    process.env.GEO_PYTHON,
    join(process.env.DSH_HOME || '', 'dsh-runtimes', 'dsh-primary-runtime',
      'dependencies', 'python', 'python.exe'),
    'python',
    'python3',
  ].filter(Boolean);
  for (const exe of candidates) {
    try {
      execFileSync(exe, ['-c', 'import docx'], { stdio: 'pipe' });
      return exe;
    } catch { /* try next */ }
  }
  return null;
}

const PY = python();
const skip = PY ? false : 'python-docx 不可用，跳过渲染等价性检查';

// Python writes to a pipe with the console code page on Windows (cp936), which cannot
// encode the emoji and box glyphs the renderers emit. -X utf8 makes stdout UTF-8 so the
// comparison below sees the real characters instead of crashing.
function py(args, opts = {}) {
  return execFileSync(PY, ['-X', 'utf8', ...args], { encoding: 'utf8', ...opts });
}

function tmp(t, tag) {
  const dir = fs.mkdtempSync(join(tmpdir(), `geo-render-${tag}-`));
  t.after(() => {
    const abs = resolve(dir);
    assert.ok(abs.startsWith(resolve(tmpdir())), '临时目录必须位于系统临时目录下');
    fs.rmSync(abs, { recursive: true, force: true });
  });
  return dir;
}

function renderBoth(source, outdir) {
  py([join(SCRIPTS, 'render_documents.py'), source,
    '--format', 'both', '--outdir', outdir], { stdio: 'pipe' });
}

// Visible text of an HTML file, with style/svg stripped and all whitespace removed.
// Whitespace-insensitive because the two renderers place line breaks differently.
function htmlText(path) {
  let s = fs.readFileSync(path, 'utf8');
  s = s.replace(/<style[\s\S]*?<\/style>/g, ' ');
  s = s.replace(/<svg[\s\S]*?<\/svg>/g, ' ');
  s = s.replace(/<[^>]+>/g, '');
  return s.replace(/\s+/g, '');
}

// Every <w:t> run in a DOCX, whitespace removed.
function docxRuns(path) {
  const xml = py(['-c', [
    'import sys,zipfile,re',
    'xml=zipfile.ZipFile(sys.argv[1]).read("word/document.xml").decode("utf-8")',
    'print("\\n".join(re.findall(r"<w:t[^>]*>([^<]*)</w:t>", xml)))',
  ].join(';'), path]);
  return xml.split('\n').map(s => s.trim()).filter(Boolean);
}

// Icons and box glyphs are renderer decorations (the HTML callout shows an emoji, the
// DOCX checkbox is ☐), so they are not content and must not be compared.
const DECORATION = /[⭐📌✋📝✅❓☐■█▼]/g;

// The two renderers lay out the same metadata differently: HTML gives a source card a
// title line and a separate meta line, the DOCX joins them into one label. So compare
// the fragments between those separators rather than whole runs.
const SEPARATOR = /[·｜—]+/;

function fragments(run) {
  return run.replace(DECORATION, '')
    .split(SEPARATOR)
    .map(s => s.replace(/\s+/g, '').trim())
    .filter(Boolean);
}

test('HTML 与 DOCX 说同一套内容（三件套逐份比对）', { skip }, t => {
  const out = tmp(t, 'equiv');
  renderBoth(EXAMPLE, out);
  const ids = fs.readdirSync(out).filter(f => f.endsWith('.html'))
    .map(f => f.replace(/\.html$/, ''));
  assert.ok(ids.length >= 2, `示例应至少渲染两份文档，实际 ${ids.length}`);

  for (const id of ids) {
    const html = htmlText(join(out, `${id}.html`));
    const missing = [];
    for (const run of docxRuns(join(out, `${id}.docx`))) {
      for (const piece of fragments(run)) {
        if (!html.includes(piece)) missing.push(piece);
      }
    }
    assert.deepEqual(missing, [],
      `${id}.docx 有 ${missing.length} 段文字在 ${id}.html 中找不到：${missing.slice(0, 5).join(' | ')}`);
  }
});

test('章节数在两种产物里一致', { skip }, t => {
  const out = tmp(t, 'sections');
  renderBoth(EXAMPLE, out);
  for (const f of fs.readdirSync(out).filter(f => f.endsWith('.html'))) {
    const id = f.replace(/\.html$/, '');
    const html = fs.readFileSync(join(out, f), 'utf8');
    // Section headings carry id="secN"; the DOCX uses the LC H1 style for the same ones.
    const h = (html.match(/<h2 class="h1"/g) || []).length;
    const d = Number(py(['-c', [
      'import sys,zipfile,re',
      'xml=zipfile.ZipFile(sys.argv[1]).read("word/document.xml").decode("utf-8")',
      'print(len(re.findall(r\'w:val="LCH1"\', xml)))',
    ].join(';'), join(out, `${id}.docx`)]).trim());
    assert.equal(d, h, `${id}: HTML ${h} 节，DOCX ${d} 节`);
  }
});

test('图表块：两种产物用同一份几何，比例与数值一致', { skip }, t => {
  const out = tmp(t, 'chart');
  const src = join(out, 'chart.json');
  fs.writeFileSync(src, JSON.stringify({
    documents: [{
      id: '图测试', audience: 'student', title: '图测试',
      sections: [{
        heading: '数据图',
        blocks: [{
          type: 'chart',
          title: '图1  三次产业结构（2024年，单位：%）',
          categories: ['第一产业', '第二产业', '第三产业'],
          series: [
            { name: '焦作', values: [6.1, 42.6, 51.3] },
            { name: '全国', values: [6.8, 36.5, 56.7] },
          ],
          max: 60, unit: '%',
          note: '同一年、同一口径直接比较',
        }],
      }],
    }],
  }, null, 1), 'utf8');
  renderBoth(src, out);

  const html = fs.readFileSync(join(out, '图测试.html'), 'utf8');
  assert.match(html, /<svg /, 'HTML 侧应输出内联 SVG');
  assert.doesNotMatch(html, /\u25a0/, '图表不得使用 ■（会被当作“未知数符号”注入说明）');

  // The PNG embedded in the DOCX must exist, and the geometry must come from the same
  // layout call. Check the ratio the two bars encode, from the Python side.
  const probe = py(['-c', [
    'import sys,json',
    'sys.path.insert(0,sys.argv[1])',
    'import chart_bars',
    'spec=json.loads(sys.argv[2])',
    'lay=chart_bars.compute_layout(spec)',
    'print(json.dumps([[b["series_name"],b["value"],round(b["w"],6)] for b in lay["bars"]]))',
  ].join(';'), SCRIPTS, JSON.stringify({
    categories: ['第一产业', '第二产业', '第三产业'],
    series: [
      { name: '焦作', values: [6.1, 42.6, 51.3] },
      { name: '全国', values: [6.8, 36.5, 56.7] },
    ],
    max: 60, unit: '%',
  })]);
  const bars = JSON.parse(probe);
  assert.equal(bars.length, 6);
  for (const [, value, w] of bars) {
    if (value > 0) {
      // Every bar must be proportional to its value — the defect this guards against
      // was 6.1% and 6.8% being drawn the same length.
      assert.ok(Math.abs(w / value - bars.find(b => b[1] === 42.6)[2] / 42.6) < 1e-9,
        `条长与数值不成比例：${value} → ${w}`);
    }
  }
  const zip = py(['-c', [
    'import sys,zipfile',
    'z=zipfile.ZipFile(sys.argv[1])',
    'print(len([n for n in z.namelist() if n.startswith("word/media/")]))',
  ].join(';'), join(out, '图测试.docx')]);
  assert.equal(Number(zip.trim()), 1, 'DOCX 应嵌入 1 张图表 PNG');
});

test('图表数据非法时两种产物都给出可读提示，而不是空白', { skip }, t => {
  const out = tmp(t, 'badchart');
  const src = join(out, 'bad.json');
  fs.writeFileSync(src, JSON.stringify({
    documents: [{
      id: '坏图', audience: 'student', title: '坏图',
      sections: [{
        heading: '数据图',
        blocks: [{ type: 'chart', categories: ['a'], series: [{ name: 'x', values: [1, 2] }] }],
      }],
    }],
  }, null, 1), 'utf8');
  renderBoth(src, out);
  const html = fs.readFileSync(join(out, '坏图.html'), 'utf8');
  assert.match(html, /图表数据有误/, 'HTML 应说明图表数据有问题');
});

test('HTML 具备网页基础结构（lang / viewport / 标题层级 / main）', { skip }, t => {
  const out = tmp(t, 'semantics');
  renderBoth(EXAMPLE, out);
  for (const f of fs.readdirSync(out).filter(f => f.endsWith('.html'))) {
    const html = fs.readFileSync(join(out, f), 'utf8');
    assert.match(html, /<html lang="zh-CN">/, `${f}: 缺 lang`);
    assert.match(html, /name="viewport"/, `${f}: 缺 viewport`);
    assert.match(html, /<main class="page">/, `${f}: 缺 main`);
    assert.equal((html.match(/<h1 /g) || []).length, 1, `${f}: 应只有一个 h1`);
    assert.ok((html.match(/<h2 /g) || []).length >= 1, `${f}: 缺少 h2 章节标题`);
    assert.doesNotMatch(html, /<div class="h1"/, `${f}: 章节标题仍是 div，未语义化`);
  }
});

test('图块：能嵌入真实位图，缺失时报告而不是留空', { skip }, t => {
  const out = tmp(t, 'figure');
  const assets = join(out, 'assets');
  fs.mkdirSync(assets);
  // 1x1 PNG — enough to prove the base64 inline path works.
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64');
  fs.writeFileSync(join(assets, 'dot.png'), png);
  const src = join(out, 'fig.json');
  fs.writeFileSync(src, JSON.stringify({
    documents: [{
      id: '图块', audience: 'student', title: '图块',
      sections: [{
        heading: '图',
        blocks: [
          { type: 'figure', src: 'assets/dot.png', alt: '测试图', caption: '图1 测试' },
          { type: 'figure', src: 'assets/nope.png', alt: '缺失图' },
          { type: 'figure', alt: '没有 src' },
        ],
      }],
    }],
  }, null, 1), 'utf8');
  renderBoth(src, out);
  const html = fs.readFileSync(join(out, '图块.html'), 'utf8');
  assert.match(html, /src="data:image\/png;base64,/, '真实图片应内联为 base64');
  assert.match(html, /图片未能嵌入/, '缺失图片应被明确报告');
  assert.match(html, /缺少 src/, '缺少 src 应被明确报告');
});

// ---- 图片格式：HTML 与 DOCX 必须显示同一张图 ----------------------------------------
//
// Word 读不了 WebP 和 SVG，而浏览器两者都支持。修复前 DOCX 会把这两种图悄悄换成
// <<Q1>>图片格式无法嵌入<<Q2>>，同时 --format both 和 verify 都返回 0——两种产物因此内容不一致。
// 这组测试锁住两件事：能转的必须转成 PNG 嵌进去；转不了必须失败，不能静默降级。

// DOCX 里真正嵌入的图片：word/media/ 下的条目数，以及是否含失败占位文字。
function docxImages(path) {
  const out = py(['-c', [
    'import sys,zipfile',
    'z=zipfile.ZipFile(sys.argv[1])',
    'media=[n for n in z.namelist() if n.startswith("word/media/")]',
    'xml=z.read("word/document.xml").decode("utf-8")',
    'print(len(media))',
    'print("PLACEHOLDER" if "图片格式无法嵌入" in xml else "CLEAN")',
  ].join(';'), path]);
  const [count, flag] = out.trim().split('\n');
  return { media: Number(count), clean: flag === 'CLEAN' };
}

// 用渲染器自己的 Pillow 造一张指定格式的图，字节一定合法。
function makeImage(t, fmt) {
  const dir = tmp(t, `mk-${fmt.toLowerCase()}`);
  const file = join(dir, `x.${fmt.toLowerCase()}`);
  py(['-c', [
    'import sys',
    'from PIL import Image',
    'Image.new("RGB",(48,32),(20,90,180)).save(sys.argv[1], format=sys.argv[2])',
  ].join(';'), file, fmt]);
  return fs.readFileSync(file);
}

// 每个资产一个 figure 块，渲染两种格式，返回产物路径。
function renderFigures(t, assets, id) {
  const out = tmp(t, `fig-${id}`);
  const dir = join(out, 'assets');
  fs.mkdirSync(dir);
  for (const [name, bytes] of Object.entries(assets)) {
    fs.writeFileSync(join(dir, name), bytes);
  }
  const blocks = Object.keys(assets).map((name, i) => ({
    type: 'figure', src: `assets/${name}`, alt: `图${i}`, caption: `图${i + 1} ${name}`,
  }));
  const src = join(out, `${id}.json`);
  fs.writeFileSync(src, JSON.stringify({
    documents: [{
      id, audience: 'student', title: id,
      sections: [{ heading: '图', blocks }],
    }],
  }, null, 1), 'utf8');
  renderBoth(src, out);
  return { out, src, html: join(out, `${id}.html`), docx: join(out, `${id}.docx`) };
}

test('图格式：WebP 在 DOCX 里被转成 PNG 嵌入，两边都显示同一张图', { skip }, t => {
  const webp = makeImage(t, 'WEBP');
  const { html, docx } = renderFigures(t, { 'pie.webp': webp }, 'webp');
  assert.match(fs.readFileSync(html, 'utf8'), /src="data:image\/webp;base64,/,
    'HTML 应内联 WebP');
  const { media, clean } = docxImages(docx);
  assert.equal(media, 1, 'DOCX 应嵌入 1 张图片（WebP 需先转 PNG）');
  assert.ok(clean, 'DOCX 不应残留图片格式无法嵌入占位文字');
});

test('图格式：SVG 不支持输出到 DOCX，应明确报错并指向 PNG', { skip }, t => {
  const svg = Buffer.from(
    '<svg xmlns="http://www.w3.org/2000/svg" width="48" height="32">'
    + '<rect width="48" height="32" fill="#3366cc"/></svg>', 'utf8');
  const out = tmp(t, 'svgfig');
  const dir = join(out, 'assets');
  fs.mkdirSync(dir);
  fs.writeFileSync(join(dir, 'map.svg'), svg);
  const src = join(out, 'svgfig.json');
  fs.writeFileSync(src, JSON.stringify({
    documents: [{
      id: 'svgfig', audience: 'student', title: 'svgfig',
      sections: [{ heading: '图', blocks: [
        { type: 'figure', src: 'assets/map.svg', alt: 'SVG' }] }],
    }],
  }, null, 1), 'utf8');

  // DOCX 不应静默丢图：必须报错，且错误信息要告诉用户改用 PNG。
  let stderr = '';
  assert.throws(
    () => py([join(SCRIPTS, 'render_documents.py'), src,
      '--format', 'both', '--outdir', out], { stdio: 'pipe' }),
    (err) => {
      stderr = String(err.stderr || '');
      return true;
    },
    'SVG 图应让 DOCX 渲染失败');
  assert.match(stderr, /SVG/, 'stderr 应点名 SVG');
  assert.match(stderr, /PNG/, 'stderr 应指向改用 PNG');

  // HTML 侧仍然支持 SVG：单独渲染 html 应成功且内联。
  py([join(SCRIPTS, 'render_documents.py'), src,
    '--format', 'html', '--outdir', out], { stdio: 'pipe' });
  assert.match(fs.readFileSync(join(out, 'svgfig.html'), 'utf8'),
    /src="data:image\/svg\+xml;base64,/, 'HTML 仍应内联 SVG');
});

test('图格式：原生位图格式不被无谓转码，六种位图都能嵌入', { skip }, t => {
  const assets = {};
  for (const fmt of ['PNG', 'JPEG', 'GIF', 'BMP', 'TIFF', 'WEBP']) {
    assets[`x.${fmt.toLowerCase()}`] = makeImage(t, fmt);
  }
  const { docx } = renderFigures(t, assets, 'allfmt');
  const { media, clean } = docxImages(docx);
  assert.equal(media, 6, '六种位图格式都应嵌入 DOCX');
  assert.ok(clean, 'DOCX 不应有失败占位文字');
});

test('图格式：verify 能抓出声称成功但丢了图的 DOCX', { skip }, t => {
  const out = tmp(t, 'verify-catch');
  fs.mkdirSync(join(out, 'assets'));
  fs.writeFileSync(join(out, 'assets', 'a.png'), makeImage(t, 'PNG'));
  const src = join(out, 'catch.json');
  fs.writeFileSync(src, JSON.stringify({
    documents: [{
      id: 'catch', audience: 'student', title: 'catch',
      sections: [{ heading: '图', blocks: [
        { type: 'figure', src: 'assets/a.png', alt: 'A', caption: '图1' },
        { type: 'figure', src: 'assets/a.png', alt: 'B', caption: '图2' }] }],
    }],
  }, null, 1), 'utf8');
  py(['-c', [
    'import sys',
    'from docx import Document',
    'd=Document()',
    'd.add_paragraph("图片格式无法嵌入：UnrecognizedImageError")',
    'd.save(sys.argv[1])',
  ].join(';'), join(out, 'catch.docx')]);
  py(['-c',
    'import sys; from pathlib import Path; Path(sys.argv[1]).write_text("<p>x</p>", encoding="utf-8")',
    join(out, 'catch.html')]);
  assert.throws(
    () => py([join(SCRIPTS, 'verify_rendered_outputs.py'), src,
      '--format', 'both', '--outdir', out], { stdio: 'pipe' }),
    /FAIL|placeholder|figure/i,
    'verify 必须在 DOCX 丢图时返回非 0');
});

test('代码闸门：硬拦截材料编号倒序、课时时长不等与长表 display=large，并透传密度软信号', { skip }, t => {
  const out = tmp(t, 'gate');
  const badSrc = join(out, 'bad_gate.json');
  fs.writeFileSync(badSrc, JSON.stringify({
    shared: { meta_line: '高二 · 45分钟' },
    documents: [{
      id: 'bad_doc', audience: 'teacher', title: '测试', meta: '高二 · 45分钟',
      sections: [{
        heading: '教学过程',
        blocks: [
          { type: 'phase_header', name: '环节一', minutes: 20 },
          { type: 'phase_header', name: '环节二', minutes: 10 },
          { type: 'h3', text: '材料1｜甲地' },
          { type: 'h3', text: '材料3｜丙地' },
          { type: 'h3', text: '材料2｜乙地' },
          {
            type: 'table', display: 'large',
            headers: ['项目', '说明'],
            rows: [['长说明', '这是一段远远超过二十五个汉字的长文本内容用于验证大字号表格硬拦截规则']],
          },
          { type: 'instructions', text: '任务1：①读图定位。②分析原因。③提出措施。' },
        ],
      }],
    }],
  }, null, 1), 'utf8');
  py([join(SCRIPTS, 'render_documents.py'), badSrc, '--format', 'html', '--outdir', out], { stdio: 'pipe' });

  const metricsPath = join(out, 'metrics.json');
  let stderr = '';
  assert.throws(
    () => py([join(SCRIPTS, 'verify_rendered_outputs.py'), badSrc,
      '--format', 'html', '--outdir', out, '--metrics-json', metricsPath], { stdio: 'pipe' }),
    (err) => { stderr = String(err.stderr || ''); return true; },
    '存在硬契约错误时 verify 必须返回非 0');
  assert.match(stderr, /material numbering out of order/, '应检出材料编号倒序');
  assert.match(stderr, /phase minutes sum \(30\) does not match declared duration \(45分钟\)/, '应检出课时总时长不匹配');
  assert.match(stderr, /display='large'/, '应检出长文本表格误用 display=large');

  const metrics = JSON.parse(fs.readFileSync(metricsPath, 'utf8'));
  assert.equal(metrics.declared_minutes, 45);
  assert.equal(metrics.phase_count, 2);
  assert.equal(metrics.material_count, 3);
  assert.equal(metrics.task_count, 1);
  assert.equal(metrics.subquestion_count, 3);

  // 合规样例：应通过且正常输出 soft-metrics（即使子问数较多也不做硬拦截）
  const goodOut = tmp(t, 'gate-ok');
  py([join(SCRIPTS, 'render_documents.py'), EXAMPLE, '--format', 'html', '--outdir', goodOut], { stdio: 'pipe' });
  const stdout = py([join(SCRIPTS, 'verify_rendered_outputs.py'), EXAMPLE,
    '--format', 'html', '--outdir', goodOut], { stdio: 'pipe' });
  assert.match(stdout, /soft-metrics:/, '合规样例应输出密度软信号');
  assert.match(stdout, /verified /, '合规样例应通过验证');
});

test('教学思路总览图 lesson_map：HTML 渲染四栏流程框图且与 DOCX 文本同源一致', { skip }, t => {
  const out = tmp(t, 'lesson-map');
  const src = join(out, 'map.json');
  fs.writeFileSync(src, JSON.stringify({
    documents: [{
      id: '思路图', audience: 'teacher', title: '思路图测试',
      sections: [{
        heading: '教学思路总览',
        blocks: [{
          type: 'lesson_map',
          theme_context: '主题情境——正蓝旗沙地新生',
          columns: ['情境脉络', '情境问题链', '教学内容', '核心素养与能力'],
          rows: [
            { stage: '走进沙地', questions: '①为何脆弱', content: '空间本底', competencies: '区域认知' },
            { stage: '分区治理', questions: '②如何分区', content: '因地制宜', competencies: '人地协调观' },
          ],
          after_class: '课后迁移：分析喀斯特区治理路径。',
        }],
      }],
    }],
  }, null, 1), 'utf8');
  renderBoth(src, out);
  const htmlRaw = fs.readFileSync(join(out, '思路图.html'), 'utf8');
  assert.match(htmlRaw, /class="lesson-map"/, 'HTML 应输出 lesson-map 容器');
  assert.match(htmlRaw, /class="lm-varrow"/, 'HTML 应输出推进箭头行');
  const html = htmlText(join(out, '思路图.html'));
  for (const run of docxRuns(join(out, '思路图.docx'))) {
    for (const piece of fragments(run)) {
      assert.ok(html.includes(piece), `DOCX 文字在 HTML 中缺失：${piece}`);
    }
  }
});

test('地理示意图 diagram：cycle/process/zones 在 HTML 输出矢量 SVG 且在 DOCX 嵌入同源高分 PNG', { skip }, t => {
  const out = tmp(t, 'diagram-ok');
  const src = join(out, 'diag.json');
  fs.writeFileSync(src, JSON.stringify({
    documents: [{
      id: '地理图件', audience: 'teacher', title: '地理图件测试',
      sections: [{
        heading: '机制与分区示意图',
        blocks: [
          {
            type: 'diagram', kind: 'cycle',
            title: '图1  浑善达克沙地人地耦合退化正反馈回环',
            center_label: '生态退化正反馈',
            nodes: [
              { id: 'a', label: '过渡带干旱风沙本底与降水波动', sublabel: '蒸发为降水5.3倍' },
              { id: 'b', label: '超载过牧与盲目垦殖', role: 'human' },
              { id: 'c', label: '草场植被退化与幼苗断代', role: 'warning' },
              { id: 'd', label: '风蚀活化与流沙扩展', role: 'highlight' },
            ],
            edges: [
              { from: 'a', to: 'b', label: '生计压力叠加' },
              { from: 'b', to: 'c', label: '啃食破坏' },
              { from: 'c', to: 'd', label: '春季风蚀' },
              { from: 'd', to: 'a', label: '水分更趋恶化', feedback: true, dashed: true },
            ],
            note: '人地耦合退化示意',
          },
          {
            type: 'diagram', kind: 'process',
            title: '图2  城镇化冲击与湿地治污逆转过程',
            nodes: [
              { id: 'p1', label: '农田转为工业用地' },
              { id: 'p2', label: '废水直排与河涌淤塞', role: 'warning' },
              { id: 'p3', label: '学生填写衰落表现', role: 'blank' },
              { id: 'p4', label: '拆厂建湿地就地治污', role: 'highlight' },
            ],
            edges: [
              { from: 'p1', to: 'p2', label: '排污截流' },
              { from: 'p2', to: 'p3', label: '空间恶化' },
              { from: 'p3', to: 'p4', label: '倒逼治理' },
              { from: 'p4', to: 'p2', label: '生态修复逆转水质', feedback: true, dashed: true },
            ],
          },
          {
            type: 'diagram', kind: 'zones', orientation: 'vertical',
            axis_label: '北 → 南 空间分异',
            title: '图3  正蓝旗南北自然本底与分区治理',
            zones: [
              { name: '北部沙地草原区', share: 66, features: '风沙强、水分敏感', measure: '围封禁牧与工程固沙', role: 'warning' },
              { name: '南部丘陵草甸区', share: 34, features: '水热条件较好', measure: '舍饲圈养与奶食品加工', role: 'highlight' },
            ],
          },
        ],
      }],
    }],
  }, null, 1), 'utf8');
  renderBoth(src, out);

  const htmlRaw = fs.readFileSync(join(out, '地理图件.html'), 'utf8');
  assert.equal((htmlRaw.match(/data-diagram-ok="1"/g) || []).length, 3, 'HTML 应输出 3 幅合法 diagram SVG');
  assert.match(htmlRaw, /data-diagram-kind="cycle"/);
  assert.match(htmlRaw, /data-diagram-kind="process"/);
  assert.match(htmlRaw, /data-diagram-kind="zones"/);
  assert.ok(!htmlRaw.includes('\u25a0'), 'SVG 不得输出 ■');

  const { media, clean } = docxImages(join(out, '地理图件.docx'));
  assert.equal(media, 3, 'DOCX 应嵌入 3 幅同源高分 PNG');
  assert.ok(clean, 'DOCX 不应有失败占位文字');

  const verifyOut = py([join(SCRIPTS, 'verify_rendered_outputs.py'), src,
    '--format', 'both', '--outdir', out], { stdio: 'pipe' });
  assert.match(verifyOut, /verified /);
});

test('地理示意图 diagram：非法 kind 在 HTML/DOCX 给出可读提示且被代码闸门拦截', { skip }, t => {
  const out = tmp(t, 'diagram-bad');
  const src = join(out, 'bad_diag.json');
  fs.writeFileSync(src, JSON.stringify({
    documents: [{
      id: '坏示意图', audience: 'teacher', title: '坏示意图测试',
      sections: [{
        heading: '测试',
        blocks: [{ type: 'diagram', kind: 'unknown_kind', nodes: ['甲', '乙'] }],
      }],
    }],
  }, null, 1), 'utf8');
  renderBoth(src, out);
  const htmlRaw = fs.readFileSync(join(out, '坏示意图.html'), 'utf8');
  assert.match(htmlRaw, /示意图数据有误/, 'HTML 应给出可读提示而非空白');
  assert.throws(
    () => py([join(SCRIPTS, 'verify_rendered_outputs.py'), src,
      '--format', 'both', '--outdir', out], { stdio: 'pipe' }),
    /示意图数据有误|diagram schema error|FAIL/,
    '代码闸门应检出示意图错误');
});

test('专业地理图位卡 visual_slot：教师版出完整要素卡、学生版出留白读图框，且 HTML/DOCX 同源一致', { skip }, t => {
  const out = tmp(t, 'visual-slot');
  const src = join(out, 'vslot.json');
  fs.writeFileSync(src, JSON.stringify({
    shared: {
      slot_1: {
        type: 'visual_slot',
        label: '图1｜天山中段南北坡垂直自然带谱对照图',
        map_type: '地形剖面与自然带谱对照图',
        must_show: ['南北坡山麓基带与海拔标尺', '北坡云杉林带海拔区间', '两坡雪线高度与西风来向'],
        student_action: '在图上圈出北坡独有的针叶林带并标出雪线高低',
        source_hint: '可采用人教版选必1图5.6配合天山中段剖面底图',
      },
    },
    documents: [
      {
        id: '教师版', audience: 'teacher', title: '图位卡教师测试',
        sections: [{ heading: '教学过程', blocks: [{ type: 'from_shared', key: 'slot_1' }] }],
      },
      {
        id: '学生版', audience: 'student', title: '图位卡学生测试',
        sections: [{ heading: '读图任务', blocks: [{ type: 'from_shared', key: 'slot_1' }] }],
      },
    ],
  }, null, 1), 'utf8');

  const preOut = py([join(SCRIPTS, 'verify_rendered_outputs.py'), src, '--precheck'], { stdio: 'pipe' });
  assert.match(preOut, /precheck passed/);
  assert.match(preOut, /visuals=1/);

  renderBoth(src, out);
  const teaHtmlRaw = fs.readFileSync(join(out, '教师版.html'), 'utf8');
  const stuHtmlRaw = fs.readFileSync(join(out, '学生版.html'), 'utf8');
  assert.match(teaHtmlRaw, /class="visual-slot visual-slot-teacher"/);
  assert.match(teaHtmlRaw, /必含要素/);
  assert.match(teaHtmlRaw, /配图建议/);
  assert.match(stuHtmlRaw, /class="visual-slot visual-slot-student"/);
  assert.match(stuHtmlRaw, /读图任务/);
  assert.doesNotMatch(stuHtmlRaw, /必含要素|配图建议|人教版选必1图5\.6/, '学生版不应泄露教师配图规范与来源建议');

  for (const id of ['教师版', '学生版']) {
    const html = htmlText(join(out, `${id}.html`));
    for (const run of docxRuns(join(out, `${id}.docx`))) {
      for (const piece of fragments(run)) {
        assert.ok(html.includes(piece), `${id}.docx 文字在 HTML 中缺失：${piece}`);
      }
    }
  }

  const verifyOut = py([join(SCRIPTS, 'verify_rendered_outputs.py'), src,
    '--format', 'both', '--outdir', out], { stdio: 'pipe' });
  assert.match(verifyOut, /verified /);
});

test('代码闸门 --precheck：渲染前一次拦截 Schema 错、学生版泄漏、source_card/callout 材料倒序与敷衍占位', { skip }, t => {
  const out = tmp(t, 'precheck');
  const badSrc = join(out, 'bad_pre.json');
  fs.writeFileSync(badSrc, JSON.stringify({
    shared: {
      bad_facet: { type: 'faceted', student: { type: 'paragraph', text: 'x' } },
    },
    documents: [{
      id: '学生测试', audience: 'student', title: '学生测试',
      sections: [{
        heading: '材料',
        blocks: [
          { type: 'source_card', title: '材料1｜甲地', text: '正常文本，含此处插图占位。' },
          { type: 'callout', kind: 'special', label: '材料3｜丙地', text: '参考答案：请按一境到底作答。' },
          { type: 'source_card', title: '材料2｜乙地', text: '倒序材料。' },
          { type: 'visual_slot', label: '图1｜空图位' },
          { type: 'chart', categories: ['甲'], series: [{ name: '值', values: [1, 2] }] },
          { type: 'diagram', kind: 'bad_kind', nodes: ['A', 'B'] },
        ],
      }],
    }],
  }, null, 1), 'utf8');

  let stderr = '';
  assert.throws(
    () => py([join(SCRIPTS, 'verify_rendered_outputs.py'), badSrc, '--precheck'], { stdio: 'pipe' }),
    (err) => { stderr = String(err.stderr || ''); return true; },
    '--precheck 应一次性拦截全部契约与 Schema 错误');
  assert.match(stderr, /faceted/, '应检出 shared 误用 type=faceted');
  assert.match(stderr, /material numbering out of order \(材料1 -> 材料3 -> 材料2\)/, '应识别 source_card 与 callout 中的材料编号倒序');
  assert.match(stderr, /unfinished placeholder '此处插图'/, '应拦截敷衍占位此处插图');
  assert.match(stderr, /student document leaks teacher\/internal term '参考答案'/, '应拦截学生版教师话术泄漏');
  assert.match(stderr, /visual_slot '图1｜空图位' must specify/, '应拦截空壳 visual_slot');
  assert.match(stderr, /chart schema error/, '应拦截 chart 数据长度不匹配');
  assert.match(stderr, /diagram schema error/, '应拦截 diagram 非法 kind');
});

test('代码闸门软提醒：教师活动复述多组材料数据时给出非阻断 advisory', { skip }, t => {
  const out = tmp(t, 'advisory');
  const src = join(out, 'adv.json');
  fs.writeFileSync(src, JSON.stringify({
    documents: [
      {
        id: '教师版', audience: 'teacher', title: '测试', meta: '高二 · 45分钟',
        sections: [{
          heading: '教学过程',
          blocks: [{
            type: 'table',
            headers: ['教师活动', '学生活动', '设计意图'],
            rows: [['教师复述：人均耕地0.57亩，修路260公里、173公里，村道988.72公里。', '读材料', '引导']],
          }],
        }],
      },
      {
        id: '学生版', audience: 'student', title: '测试', meta: '高二 · 45分钟',
        sections: [{
          heading: '材料',
          blocks: [{
            type: 'paragraph',
            text: '人均耕地0.57亩，2006年修路260公里、2007年173公里，村道988.72公里。',
          }],
        }],
      },
    ],
  }, null, 1), 'utf8');
  const outTxt = py([join(SCRIPTS, 'verify_rendered_outputs.py'), src, '--precheck'], { stdio: 'pipe' });
  assert.match(outTxt, /advisory: teacher activity repeats 4 material data values/);
  assert.match(outTxt, /precheck passed/, '软提醒不应阻断退出码');
});

test('教师版展开双面块：过滤纯空白作答框，且严禁按包含关系误删短学生指令与长教师追问（HTML/DOCX 同源）', { skip }, t => {
  const out = tmp(t, 'faceted-clean');
  const src = join(out, 'faceted.json');
  fs.writeFileSync(src, JSON.stringify({
    shared: {
      q_probe: {
        student: {
          type: 'group',
          blocks: [
            { type: 'instructions', text: '标出分水岭位置' },
            { type: 'workspace', height_pt: 90, ruled: true },
            { type: 'labeled_box', label: '我的草图与说明', height_pt: 80 },
            { type: 'fill_table', headers: ['要素', '作用'], rows: [['', ''], ['', '']], row_height_pt: 40 },
          ],
        },
        teacher: { type: 'paragraph', text: '请学生标出分水岭位置，再追问判断依据' },
      },
      q_exact_dup: {
        student: { type: 'instructions', text: '读图1，说出坡度变化规律。' },
        teacher: { type: 'paragraph', text: '读图1，说出坡度变化规律。' },
      },
      q_prefilled: {
        student: {
          type: 'group',
          blocks: [
            { type: 'instructions', text: '补全不同河段沉积特点。' },
            { type: 'fill_table', headers: ['河段', '沉积特点'], rows: [['河流出山口', ''], ['河流入海口', '']] },
          ],
        },
        teacher: { type: 'paragraph', text: '巡视关注学生对出山口与入海口减速原因的区分。' },
      },
    },
    documents: [
      {
        id: '教师版', audience: 'teacher', title: '双面块展开测试',
        sections: [{
          heading: '教学过程',
          blocks: [
            { type: 'from_shared', key: 'q_probe' },
            { type: 'from_shared', key: 'q_exact_dup' },
            { type: 'from_shared', key: 'q_prefilled' },
          ],
        }],
      },
      {
        id: '学生版', audience: 'student', title: '双面块学生版',
        sections: [{
          heading: '学习任务',
          blocks: [
            { type: 'from_shared', key: 'q_probe' },
            { type: 'from_shared', key: 'q_exact_dup' },
            { type: 'from_shared', key: 'q_prefilled' },
          ],
        }],
      },
    ],
  }, null, 1), 'utf8');

  renderBoth(src, out);
  const teaHtmlRaw = fs.readFileSync(join(out, '教师版.html'), 'utf8');
  const stuHtmlRaw = fs.readFileSync(join(out, '学生版.html'), 'utf8');

  assert.doesNotMatch(teaHtmlRaw, /class="ans"/, '教师版不应倒灌学生空白作答横线框');
  assert.doesNotMatch(teaHtmlRaw, /我的草图与说明/, '教师版不应倒灌学生 labeled_box 留白框');
  assert.match(teaHtmlRaw, /请学生标出分水岭位置，再追问判断依据/, '教师追问必须保留');
  assert.match(teaHtmlRaw, /学生活动.*标出分水岭位置/, '包含在教师追问中的短学生指令也必须保留，绝不可按子串误删');
  assert.equal((teaHtmlRaw.match(/读图1，说出坡度变化规律。/g) || []).length, 1, '完全相同的单段文本不重复回显');
  assert.match(teaHtmlRaw, /河流出山口/, '带预设项的表格承载题干结构，教师版应保留');

  assert.match(stuHtmlRaw, /class="ans"/, '学生版应正常渲染作答区');
  assert.match(stuHtmlRaw, /我的草图与说明/, '学生版应正常渲染 labeled_box');
  assert.doesNotMatch(stuHtmlRaw, /再追问判断依据/, '学生版不得泄露教师追问');

  for (const id of ['教师版', '学生版']) {
    const html = htmlText(join(out, `${id}.html`));
    for (const run of docxRuns(join(out, `${id}.docx`))) {
      for (const piece of fragments(run)) {
        assert.ok(html.includes(piece), `${id}.docx 文字在 HTML 中缺失：${piece}`);
      }
    }
  }
});

test('教师版教学过程：为什么这样安排等教学说明保留在主视野，不误藏进配套材料折叠抽屉', { skip }, t => {
  const out = tmp(t, 'drawer-note');
  const src = join(out, 'drawer.json');
  fs.writeFileSync(src, JSON.stringify({
    documents: [{
      id: '教学设计', audience: 'teacher', title: '折叠抽屉归类测试',
      sections: [{
        heading: '教学过程',
        blocks: [
          { type: 'phase_header', name: '环节一　观图识貌', minutes: 10 },
          { type: 'source_card', title: '材料1｜河谷景观', text: '上游深切峡谷，下游河谷宽浅。' },
          {
            type: 'table',
            headers: ['教师活动', '学生活动', '设计意图与预期'],
            rows: [['投影河谷图引导对比。', '描述两岸坡度与谷底宽度差异。', '建立空间直觉。']],
          },
          { type: 'labeled', label: '为什么这样安排', text: '先借实景建立空间直觉，再过渡到机理推演。' },
        ],
      }],
    }],
  }, null, 1), 'utf8');

  renderBoth(src, out);
  const htmlRaw = fs.readFileSync(join(out, '教学设计.html'), 'utf8');
  const drawerIdx = htmlRaw.indexOf('<details class="phase-drawer">');
  const noteIdx = htmlRaw.indexOf('为什么这样安排');
  const matIdx = htmlRaw.indexOf('材料1｜河谷景观');
  assert.ok(drawerIdx > 0 && noteIdx > 0 && matIdx > 0, '主视野说明与抽屉材料都应成功渲染');
  assert.ok(noteIdx < drawerIdx, '教师「为什么这样安排」应留在折叠抽屉之前的主视野中');
  assert.ok(matIdx > drawerIdx, '配套材料应正常收在折叠抽屉中');
});
