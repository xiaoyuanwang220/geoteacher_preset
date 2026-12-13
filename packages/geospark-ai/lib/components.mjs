/**
 * GeoSparkAI 统一组件清单（单一事实源）
 *
 * 供以下入口共同消费（随 geospark-ai CLI tarball 一同交付）：
 *   1. packages/geospark-ai/bin/cli.mjs —— 正式 install / update / check / uninstall
 *   2. scripts/lesson-t0-profile.mjs   —— 独立测试 profile 生成
 *   3. scripts/release-dry-run.mjs     —— npm 6 包发布演练与 tarball 完整性校验
 *   4. scripts/geo-verify.mjs          —— 源码与多 Bundle 装配一致性检查
 */
import { join } from 'node:path';

/** CLI 包（通过 npx 执行，不写入 profile dependencies/bundles）。 */
export const CLI_PACKAGE = Object.freeze({
  key: 'cli',
  name: 'geospark-ai',
  relDir: 'packages/geospark-ai',
  bundle: false,
  optionalData: false
});

/**
 * 由安装器托管进入 DSH profile 的组件清单（保持稳定挂载顺序）：
 *   - bundle: true  → 写入 dependencies 与 dsh.profile.bundles
 *   - bundle: false → 仅写入 dependencies，严禁列入 dsh.profile.bundles
 *   - optionalData: true → --no-data 时跳过或移除
 */
export const MANAGED_PACKAGES = Object.freeze([
  Object.freeze({
    key: 'host',
    name: 'geospark-ai-host',
    relDir: 'packages/geospark-ai-host',
    bundle: true,
    optionalData: false
  }),
  Object.freeze({
    key: 'preset',
    name: 'geospark-ai-preset',
    relDir: '.agent-presets/geo-teacher',
    bundle: true,
    optionalData: false
  }),
  Object.freeze({
    key: 'lesson',
    name: 'geospark-ai-lesson',
    relDir: 'packages/geospark-ai-lesson',
    bundle: true,
    optionalData: false
  }),
  Object.freeze({
    key: 'ui',
    name: 'geospark-ai-ui',
    relDir: 'packages/dsh-geo-teacher-ui',
    bundle: true,
    optionalData: false
  }),
  Object.freeze({
    key: 'data',
    name: 'geospark-ai-data',
    relDir: 'packages/dsh-geo-teacher-data',
    bundle: false,
    optionalData: true
  })
]);

/** 全部 npm 发布单位（CLI + 4 个 Bundle + 1 个纯数据包 = 6 个包）。 */
export const RELEASE_PACKAGES = Object.freeze([
  CLI_PACKAGE,
  ...MANAGED_PACKAGES
]);

/** 历史开发期旧包名：升级或卸载时自动清理，但绝不触碰其它 @geo-edu/* 私有包（如 dsh-modelcheck）。 */
export const LEGACY_PACKAGE_NAMES = Object.freeze([
  '@geo-edu/dsh-geo-teacher-preset',
  '@geo-edu/dsh-geo-teacher-ui',
  '@geo-edu/dsh-geo-teacher-data'
]);

/** 将 POSIX 相对目录解析为当前平台的绝对路径。 */
export function resolvePackageDir(rootDir, pkg) {
  return join(rootDir, ...String(pkg.relDir).split('/'));
}
