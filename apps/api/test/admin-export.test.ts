/**
 * 后台数据导出（M1）：GET /api/admin/export/{users,threads,posts}
 *  - JSON：信封 { total, page, size, totalPage, list }；CSV：text/csv 附件 + 表头行。
 *  - fid 过滤（threads 直接 / posts 经首帖主题 JOIN）；用户导出带 create_ip_fmt。
 *  - 单请求 2 条 D1（COUNT + 分页 SELECT），不爆预算。
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { app } from '../src/index';
import { Code } from '@freeidx/shared';
import { fakeD1Sql, fakeKv, type SqlRule } from './helpers/fake-d1';
import { l0Clear } from '../src/core/cache';
import { issueAdminToken } from '../src/core/auth/admin';

const SECRET = 'admin-secret';

function rules(): SqlRule[] {
  return [
    { test: /SELECT v FROM bbs_kv WHERE k = \?/, first: { v: JSON.stringify({ runlevel: 5 }) } },
    { test: /SELECT gid,token_version FROM bbs_user/, first: { gid: 1, token_version: 0 } },
    // 用户导出
    { test: /SELECT COUNT\(\*\) AS n FROM bbs_user/, first: { n: 3 } },
    { test: /SELECT uid,.*FROM bbs_user ORDER BY uid DESC/, rows: () => [{ uid: 9, username: 'u9', email: 'a@x', create_ip: 167772161, gid: 101 }] },
    // 主题导出
    { test: /SELECT COUNT\(\*\) AS n FROM bbs_thread WHERE fid = \?/, first: { n: 2 } },
    { test: /SELECT COUNT\(\*\) AS n FROM bbs_thread/, first: { n: 4 } },
    { test: /SELECT .*FROM bbs_thread WHERE fid = \?/, rows: () => [{ tid: 5, subject: 's5' }] },
    { test: /SELECT .*FROM bbs_thread ORDER BY tid DESC/, rows: () => [{ tid: 9, subject: 's9' }] },
    // 回帖导出（fid 经 JOIN bbs_thread）
    { test: /SELECT COUNT\(\*\) AS n FROM bbs_post p JOIN bbs_thread/, first: { n: 6 } },
    { test: /SELECT .*FROM bbs_post p JOIN bbs_thread/, rows: () => [{ pid: 11, isfirst: 0 }] },
  ];
}
function makeEnv(over: SqlRule[] = []) {
  const { db, calls } = fakeD1Sql([...over, ...rules()]);
  return { env: { JWT_SECRET: SECRET, SITE_URL: 'http://localhost', DB: db, CACHE: fakeKv(), FILES: {} } as never, calls };
}
async function token() {
  return issueAdminToken(SECRET, 1, 0);
}
const headers = async () => ({ cookie: `admin_at=${await token()}` });

beforeEach(() => l0Clear());

describe('后台数据导出（M1）', () => {
  it('用户导出 JSON：信封 + create_ip_fmt 转点分', async () => {
    const { env } = makeEnv();
    const res = await app.request('/api/admin/export/users?format=json&page=1&size=100', { headers: await headers() }, env);
    const body = (await res.json()) as { code: number; data: { total: number; list: { uid: number; create_ip_fmt: string }[] } };
    expect(body.code).toBe(Code.OK);
    expect(body.data.total).toBe(3);
    expect(body.data.list[0]).toMatchObject({ uid: 9, create_ip_fmt: '10.0.0.1' });
  });

  it('用户导出 CSV：text/csv + 表头行', async () => {
    const { env } = makeEnv();
    const res = await app.request('/api/admin/export/users?format=csv', { headers: await headers() }, env);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/csv');
    const text = await res.text();
    expect(text.split('\r\n')[0]).toContain('uid');
  });

  it('CSV 防公式注入：= / + / - / @ / 制表 / 回车 前置单引号，含逗号字段仍正确转义', async () => {
    const e = makeEnv([
      {
        test: /SELECT uid,.*FROM bbs_user ORDER BY uid DESC/,
        rows: () => [{
          uid: 9,
          username: '=HYPERLINK("http://evil","click")',
          nickname: '+cmd',
          create_ip: 167772161,
        }],
      },
      {
        test: /SELECT .*FROM bbs_thread ORDER BY tid DESC/,
        rows: () => [{ tid: 5, subject: '@SUM(1,2),普通' }],
      },
    ]);
    const users = await app.request('/api/admin/export/users?format=csv', { headers: await headers() }, e.env);
    const usersCsv = await users.text();
    // 用制表符/回车开头的字段同样被中和；普通字段（uid/email 常规值）保持原样
    expect(usersCsv).toContain(`"'=HYPERLINK(""http://evil"",""click"")"`);
    expect(usersCsv).toContain(`,'+cmd,`);
    expect(/(^|,)=HYPERLINK/.test(usersCsv)).toBe(false);

    // 负数 / 制表符 / 回车开头同样被中和
    const values = ['-123', '\tcmd', '\rsum'];
    let i = 0;
    const weird = makeEnv([{ test: /SELECT uid,.*FROM bbs_user ORDER BY uid DESC/, rows: () => [{ uid: 9, username: values[i++ % values.length] }] }]);
    for (const v of values) {
      const csv = await (await app.request('/api/admin/export/users?format=csv', { headers: await headers() }, weird.env)).text();
      expect(csv).toContain(`'${v}`);
    }

    const threads = await app.request('/api/admin/export/threads?format=csv', { headers: await headers() }, e.env);
    const threadsCsv = await threads.text();
    expect(threadsCsv).toContain(`"'@SUM(1,2),普通"`);

    // 常规导出不变：无危险首字符的值不被加引号/前缀
    const plain = makeEnv();
    const plainCsv = await (await app.request('/api/admin/export/users?format=csv', { headers: await headers() }, plain.env)).text();
    expect(plainCsv).toContain(',u9,');
    expect(plainCsv).not.toContain(`,'u9,`);
  });

  it('主题导出 fid 过滤：WHERE fid=? 生效', async () => {
    const { env, calls } = makeEnv();
    const res = await app.request('/api/admin/export/threads?fid=3', { headers: await headers() }, env);
    const body = (await res.json()) as { code: number; data: { total: number } };
    expect(body.code).toBe(Code.OK);
    expect(body.data.total).toBe(2);
    expect(calls.some((c) => /FROM bbs_thread WHERE fid = \?/.test(c.sql))).toBe(true);
  });

  it('回帖导出 fid 经首帖主题 JOIN：p.isfirst=0', async () => {
    const { env, calls } = makeEnv();
    const res = await app.request('/api/admin/export/posts?fid=3', { headers: await headers() }, env);
    const body = (await res.json()) as { code: number; data: { total: number } };
    expect(body.code).toBe(Code.OK);
    expect(body.data.total).toBe(6);
    expect(calls.some((c) => /FROM bbs_post p JOIN bbs_thread/.test(c.sql))).toBe(true);
  });

  it('未鉴权：403 NO_PERMISSION', async () => {
    const { env } = makeEnv();
    const res = await app.request('/api/admin/export/users', {}, env);
    const body = (await res.json()) as { code: number };
    expect(body.code).toBe(Code.NO_PERMISSION);
  });
});
