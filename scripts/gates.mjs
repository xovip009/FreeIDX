/**
 * 本地门禁统入口：串行执行全部检查，任一步失败立即以该步退出码结束。
 *
 * 为什么不用 shell 管道 + tail：管道默认只取最后一个命令的退出码，前段失败会被吞成成功；
 * 这里用 spawnSync + stdio:inherit 直接透传，不经过任何管道，也不依赖 PIPESTATUS。
 * CI 侧（.github/workflows/*.yml）统一 set -euo pipefail，两边同一套门禁顺序。
 *
 * 用法：node scripts/gates.mjs
 */
import { spawnSync } from 'node:child_process';

const env = { ...process.env };
/* C 盘空间紧张时 vitest/vite 临时文件会 ENOSPC；已有设置优先，默认值只作兜底 */
if (!env.TMPDIR) env.TMPDIR = '/f/workbuddy-tmp';
if (!env.TEMP) env.TEMP = 'F:/workbuddy-tmp';
if (!env.TMP) env.TMP = 'F:/workbuddy-tmp';

const steps = [
  ['web tsc', 'pnpm', ['--filter', '@freeidx/web', 'exec', 'tsc', '--noEmit']],
  ['api tsc', 'pnpm', ['--filter', '@freeidx/api', 'exec', 'tsc', '--noEmit']],
  ['shared tsc', 'pnpm', ['--filter', '@freeidx/shared', 'exec', 'tsc', '--noEmit']],
  ['i18n', 'pnpm', ['i18n:check']],
  ['lint', 'pnpm', ['lint']],
  ['api tests', 'pnpm', ['--filter', '@freeidx/api', 'test']],
  ['real D1 SQL', 'pnpm', ['--filter', '@freeidx/api', 'db:sql:check']],
  ['seed', 'pnpm', ['seed:check']],
  ['version', 'pnpm', ['version:check']],
  ['build', 'pnpm', ['build']],
];

for (const [name, cmd, args] of steps) {
  console.log(`\n=== ${name} ===`);
  const r = spawnSync(cmd, args, { stdio: 'inherit', env, shell: process.platform === 'win32' });
  if (r.error) {
    console.error(`[gates] ${name} 启动失败：${r.error.message}`);
    process.exit(1);
  }
  if (r.status !== 0) {
    console.error(`[gates] ${name} 失败，退出码 ${r.status}`);
    process.exit(r.status ?? 1);
  }
}
console.log('\n[gates] 全部通过');
