import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkDocsIntegrity } from '../scripts/check-docs.mjs';

function makeTempRepo(files) {
  const root = mkdtempSync(join(tmpdir(), 'geo-doc-check-'));
  for (const [rel, content] of Object.entries(files)) {
    const abs = join(root, rel);
    mkdirSync(join(abs, '..'), { recursive: true });
    writeFileSync(abs, content, 'utf8');
  }
  return root;
}

test('checkDocsIntegrity: 干净文档树全部通过', () => {
  const root = makeTempRepo({
    'README.md': '[Docs](docs/README.md)\n',
    'docs/README.md': '- [Guide](guide.md)\n- [Decision](engineering/决策记录.md)\n',
    'docs/guide.md': '使用 `geospark-ai-preset`，禁用 `agent.cordis.yml`（已退役）。\n',
    'docs/engineering/决策记录.md': '历史记录：曾使用 @geo-edu/dsh-geo-teacher-preset 与 agent.cordis.yml。\n',
    '.agents/skills/demo/SKILL.md': '---\nname: demo\ndescription: demo\n---\n正常引用 [guide](../../../docs/guide.md)\n',
  });
  try {
    const r = checkDocsIntegrity(root);
    assert.equal(r.ok, true);
    assert.deepEqual(r.doubleExt, []);
    assert.deepEqual(r.absPaths, []);
    assert.deepEqual(r.brokenLinks, []);
    assert.deepEqual(r.unindexed, []);
    assert.deepEqual(r.staleRefs, []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('checkDocsIntegrity: 拦截双后缀、硬编码路径、断链、漏索引与陈旧标识', () => {
  const root = makeTempRepo({
    'README.md': '[Missing](docs/missing.md)\n',
    'docs/README.md': '- [Bad](bad.md.md)\n',
    'docs/bad.md.md': '参见 [本地](file:///e:/geo_edu_agent/README.md)\n',
    'docs/unindexed.md': '未登记文档\n',
    '.agents/skills/demo/SKILL.md': '包名 @geo-edu/dsh-geo-teacher-preset 与 agent.cordis.yml 与 双副本哈希\n',
  });
  try {
    const r = checkDocsIntegrity(root);
    assert.equal(r.ok, false);
    assert.equal(r.doubleExt.length, 1);
    assert.equal(r.absPaths.length, 1);
    assert.equal(r.brokenLinks.length, 1);
    assert.equal(r.unindexed.length, 1);
    assert.ok(r.staleRefs.length >= 2);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
