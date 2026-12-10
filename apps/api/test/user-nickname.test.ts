/** 0037：用户名不可变 + 昵称自助修改 + 页脚版权文案后台配置 */
import { describe, it, expect, beforeEach } from 'vitest';
import { app } from '../src/index';
import { Code } from '@freeidx/shared';
import { fakeD1Sql, fakeKv, type SqlRule } from './helpers/fake-d1';
import { l0Clear } from '../src/core/cache';
import { isNickname } from '../src/core/auth/validate';
import { parseLightConfig } from '../src/extensions/light';

const now = () => Math.floor(Date.now() / 1000);
const USER = {
  uid: 1,
  gid: 101,
  username: 'alice',
  nickname: 'alice',
  avatar: 0,
  password: 'x',
  salt: '',
  token_version: 0,
  email: 'a@b.c',
  ban_scope: 0,
  ban_until: 0,
  ban_reason: '',
};

function rules(): SqlRule[] {
  return [
    { test: /FROM bbs_session WHERE sid/, first: (p: readonly unknown[]) => ({ uid: Number(p[0]) === 0 ? 0 : 1, last_date: now() }) },
    { test: /FROM bbs_user WHERE uid = \?/, first: () => USER },
    { test: /FROM bbs_group/, rows: [{ gid: 101, allowread: 1 }] },
    { test: /SELECT v FROM bbs_kv WHERE k = \?/, first: { v: JSON.stringify({ runlevel: 5, lang: 'zh-cn' }) } },
    { test: /SELECT v FROM bbs_cache/, first: null },
    { test: /REPLACE INTO bbs_cache/, rows: [] },
    { test: /DELETE FROM bbs_cache/, rows: [] },
    { test: /UPDATE bbs_user SET nickname/, rows: [] },
  ];
}

function env(over: SqlRule[] = []) {
  const { db, calls } = fakeD1Sql([...over, ...rules()]);
  return { env: { DB: db, CACHE: fakeKv(), FILES: {}, SITE_URL: 'http://localhost' } as never, calls };
}

const headers = (): HeadersInit => ({ 'content-type': 'application/json', cookie: 'sid=sessA; csrf=tok123', 'x-csrf-token': 'tok123' });

beforeEach(() => l0Clear());

describe('POST /api/user/nickname', () => {
  it('未登录 → NOT_LOGIN', async () => {
    const e = env([{ test: /FROM bbs_session WHERE sid/, first: () => ({ uid: 0, last_date: now() }) }]);
    const res = await app.request('/api/user/nickname', { method: 'POST', headers: headers(), body: JSON.stringify({ nickname: '新昵称' }) }, e.env);
    expect(((await res.json()) as { code: number }).code).toBe(Code.NOT_LOGIN);
  });

  it('空串 / 超 20 码点 / 控制字符 → VALIDATION_ERROR，且不落库', async () => {
    for (const bad of ['', ' '.repeat(3), 'x'.repeat(21), 'a\nb', 'a\u0000b']) {
      const e = env();
      const res = await app.request('/api/user/nickname', { method: 'POST', headers: headers(), body: JSON.stringify({ nickname: bad }) }, e.env);
      expect(((await res.json()) as { code: number }).code).toBe(Code.VALIDATION_ERROR);
      expect(e.calls.some((c) => /UPDATE bbs_user SET nickname/.test(c.sql))).toBe(false);
    }
  });

  it('成功 → 仅写 nickname，绝不触碰 username', async () => {
    const e = env();
    const res = await app.request('/api/user/nickname', { method: 'POST', headers: headers(), body: JSON.stringify({ nickname: '  潇洒  ' }) }, e.env);
    const body = (await res.json()) as { code: number; data: { nickname: string } };
    expect(body.code).toBe(Code.OK);
    expect(body.data.nickname).toBe('潇洒'); // trim
    const upd = e.calls.find((c) => /UPDATE bbs_user SET nickname/.test(c.sql));
    expect(upd?.sql).toBe('UPDATE bbs_user SET nickname = ? WHERE uid = ?');
    expect(upd?.params).toEqual(['潇洒', 1]);
    expect(e.calls.some((c) => /UPDATE bbs_user SET username/.test(c.sql))).toBe(false);
  });

  it('昵称按 Unicode 码点计长（20 个 emoji 合法，21 个拒绝）', () => {
    expect(isNickname('😀'.repeat(20))).toBeNull();
    expect(isNickname('😀'.repeat(21))).not.toBeNull();
  });
});

describe('页脚版权文案配置', () => {
  it('未配置 → 空串（前台回落动态默认）；配置 → trim 后原样下发', () => {
    expect(parseLightConfig({}).footerCopyright).toBe('');
    expect(parseLightConfig({ footer_copyright: '  © 2026 潇洒科技IDX论坛 · Powered by FreeIDX  ' }).footerCopyright).toBe(
      '© 2026 潇洒科技IDX论坛 · Powered by FreeIDX',
    );
  });
});
