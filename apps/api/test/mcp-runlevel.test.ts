/** A6 MCP runlevel 档位语义：与 middleware/runlevel.ts 对齐，会员可读写档（3）对已认证会员放行写入 */
import { describe, expect, it } from 'vitest';
import { RunLevel } from '@freeidx/shared';
import { runlevelDeny, type McpActor } from '../src/extensions/mcp/auth';

const actor = (gid: number): McpActor => ({
  tokenId: 1, uid: 7, gid, username: 'u7', ok: 1, scopes: 'read,write',
  banScope: 0, banUntil: 0, lastUsedAt: 0,
});

const CLOSED = 'Site is closed';
const ADMIN_ONLY = 'Only administrators may access the site right now';
const READ_ONLY = 'Site is in read-only mode';

/** 与 middleware/runlevel.ts 的 switch 逐档对齐；游客档（3）对 MCP 恒为已登录会员 */
function expected(level: number, isWrite: boolean, isAdmin: boolean): string | null {
  if (level >= RunLevel.NORMAL) return null;
  if (isAdmin) return null;
  switch (level) {
    case RunLevel.CLOSED_SITE: return CLOSED;
    case RunLevel.ADMIN_ONLY: return ADMIN_ONLY;
    case RunLevel.MEMBER_READ_ONLY: return isWrite ? READ_ONLY : null;
    case RunLevel.MEMBER_READ_WRITE: return null;
    case RunLevel.ALL_READ_ONLY: return isWrite ? READ_ONLY : null;
    default: return null;
  }
}

describe('A6 runlevelDeny（runlevel 0-5 × 读/写 × 管理员/非管理员）', () => {
  const levels = [
    RunLevel.CLOSED_SITE, RunLevel.ADMIN_ONLY, RunLevel.MEMBER_READ_ONLY,
    RunLevel.MEMBER_READ_WRITE, RunLevel.ALL_READ_ONLY, RunLevel.NORMAL,
  ];
  for (const level of levels) {
    for (const isWrite of [false, true]) {
      for (const isAdmin of [false, true]) {
        const op = isWrite ? '写' : '读';
        const role = isAdmin ? '管理员' : '非管理员';
        it(`档位 ${level} ${op} ${role}`, () => {
          expect(runlevelDeny(level, actor(isAdmin ? 1 : 101), isWrite)).toBe(expected(level, isWrite, isAdmin));
        });
      }
    }
  }

  it('档位 3（会员可读写）：非管理员会员写入不再被误判为只读', () => {
    expect(runlevelDeny(RunLevel.MEMBER_READ_WRITE, actor(101), true)).toBeNull();
  });

  it('档位 4（所有人只读）：非管理员写入仍被拒，读放行', () => {
    expect(runlevelDeny(RunLevel.ALL_READ_ONLY, actor(101), true)).toBe(READ_ONLY);
    expect(runlevelDeny(RunLevel.ALL_READ_ONLY, actor(101), false)).toBeNull();
  });
});
