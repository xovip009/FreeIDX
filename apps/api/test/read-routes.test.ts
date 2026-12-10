import { describe, it, expect, beforeEach } from 'vitest';
import { app } from '../src/index';
import { Code, PageSize } from '@freeidx/shared';
import { fakeD1Sql, fakeKv, type SqlRule } from './helpers/fake-d1';
import { l0Clear } from '../src/core/cache';

const SETTING = JSON.stringify({
  runlevel: 5, sitename: 'FreeIDX', brief: 'b', url: 'http://localhost', kw: '', desc: '',
  user_create_on: 1, user_create_email_on: 0, user_resetpw_on: 1,
  forum_orderby: 0, update_views_on: 1, upload_max_size: 1048576, lang: 'zh-cn',
});

const GUEST_GROUP = {
  gid: 0, name: '游客组', creditsfrom: 0, creditsto: 0,
  allowread: 1, allowthread: 0, allowpost: 1, allowattach: 0, allowdown: 1,
  allowtop: 0, allowupdate: 0, allowdelete: 0, allowmove: 0, allowbanuser: 0, allowdeleteuser: 0, allowviewip: 0,
};
const FORUM_OPEN = {
  fid: 1, name: '默认版块', rank: 1, threads: 2, todayposts: 0, todaythreads: 0,
  brief: '介绍', announcement: '', accesson: 0, orderby: 0, icon: 0, moduids: '', seo_title: '', seo_keywords: '',
};
const T2 = {
  tid: 2, fid: 1, top: 0, digest: 0, closed: 0, uid: 1, username: 'admin', avatar: 0,
  subject: '你好世界', posts: 1, views: 10, images: 0, files: 0, ok: 1,
  lastpid: 2, lastuid: 2, lastusername: 'user2', create_date: 1700000001, last_date: 1700000002,
};
const T1 = { ...T2, tid: 1, subject: '第一贴', posts: 0, lastpid: 1, lastuid: 1, lastusername: 'admin' };
const DETAIL = { ...T2, firstpid: 1, mods: 0, userip: 2130706433 };

function baseRules(over: Partial<Record<string, unknown[] | null>> = {}): SqlRule[] {
  const forum = (over['forum'] as unknown[]) ?? [FORUM_OPEN];
  const access = (over['access'] as unknown[]) ?? [];
  const threads = (over['threads'] as unknown[]) ?? [T2, T1];
  return [
    { test: /FROM bbs_kv/, first: { v: SETTING } },
    { test: /FROM bbs_group/, rows: [GUEST_GROUP, { ...GUEST_GROUP, gid: 1, allowread: 1, allowviewip: 1 }] },
    { test: /FROM bbs_forum ORDER BY/, rows: forum },
    /* bootstrap 站点数据卡 runtime 计数（全站贴子/用户数） */
    { test: /SELECT COUNT\(\*\) AS c FROM bbs_post$/, first: { c: 2 } },
    { test: /SELECT COUNT\(\*\) AS c FROM bbs_user$/, first: { c: 2 } },
    /* bootstrap 顺带下发的首页公告与在线人数（原先各是一个独立请求） */
    { test: /FROM bbs_announcement/, rows: [{ aid: 3, message: '系统公告 &amp; 提示', create_date: 1700000003 }] },
    { test: /SELECT COUNT\(\*\) AS c FROM bbs_session$/, first: { c: 7 } },
    { test: /bbs_forum_access/, rows: access },
    { test: /bbs_thread_top/, rows: [] },
    { test: /FROM bbs_thread WHERE fid IN/, rows: threads },
    { test: /FROM bbs_thread WHERE uid = \?/, rows: [T2] },
    { test: /FROM bbs_thread WHERE tid = \?/, first: DETAIL },
    /* 上一篇/下一篇（同版块 tid 邻接；UNION ALL 单语句取两条） */
    { test: /FROM bbs_thread WHERE fid = \? AND ok = 1 AND tid [<>] \?/, rows: [] },
    /* 用户页「最后活跃」（0002 后 user/routes 实时查 session 最后心跳） */
    { test: /FROM bbs_session WHERE uid = \?/, first: { last_date: 1700000002 } },
    /* 主题详情点赞计数 + 访问者态（A4/A5：bbs_like 实时 COUNT） */
    { test: /SELECT COUNT\(\*\) AS c FROM bbs_like WHERE tid = \?/, first: { c: 0 } },
    { test: /SELECT 1 AS x FROM bbs_like WHERE uid = \? AND tid = \?/, first: null },
    { test: /SELECT COUNT\(\*\) AS c FROM bbs_favorite WHERE tid = \?/, first: { c: 0 } },
    /*  楼层点赞计数（一次 IN 批量；游客无已赞集合查询） */
    { test: /FROM bbs_post_like WHERE pid IN/, rows: [] },
    /* 用户页粉丝/关注计数 + 是否已关注（0002_social） */
    { test: /SELECT COUNT\(\*\) AS c FROM bbs_follow/, first: { c: 0 } },
    { test: /SELECT 1 AS x FROM bbs_follow/, first: null },
    { test: /UPDATE bbs_thread SET views/, rows: [] },
    { test: /FROM bbs_post WHERE tid = \?/, rows: [
      { pid: 1, tid: 2, uid: 1, isfirst: 1, ok: 1, create_date: 1700000001, userip: 16 << 24, images: 0, files: 0, doctype: 0, quotepid: 0, message: '原始首贴', message_fmt: '<p>首贴内容</p>' },
      { pid: 2, tid: 2, uid: 2, isfirst: 0, ok: 1, create_date: 1700000002, userip: 16 << 24, images: 0, files: 0, doctype: 0, quotepid: 1, message: '原始回复', message_fmt: '<p>回复内容</p>' },
    ] },
    { test: /FROM bbs_post WHERE (ok = 1 AND )?pid IN/, rows: [{ pid: 1, uid: 1, message_fmt: '<p>首贴内容</p>' }] },
    { test: /bbs_attach/, rows: [] },
    { test: /FROM bbs_user WHERE uid IN/, rows: (params) => params.map((uid) => Number(uid) === 2 ? { uid: 2, username: 'user2', avatar: 9 } : { uid: Number(uid), username: 'admin', avatar: 0 }) },
    { test: /FROM bbs_user WHERE uid = \?/, first: { uid: 1, gid: 1, username: 'admin', avatar: 0, threads: 2, posts: 5, credits: 3, create_date: 1, login_date: 2 } },
    { test: /bbs_cache/, first: null },
  ];
}

function envFor(rules: SqlRule[]) {
  const { db, calls } = fakeD1Sql(rules);
  return { env: { DB: db, CACHE: fakeKv(), FILES: {}, SITE_URL: 'http://localhost' }, calls };
}

async function json(res: Response) {
  return (await res.json()) as { code: number; message: string } & Record<string, unknown>;
}

beforeEach(() => l0Clear());

describe('只读接口集成（T1-4 DoD）', () => {
  it('GET /api/threads：游客列表 + camelCase DTO + 查询数远低于 50', async () => {
    const { env, calls } = envFor(baseRules());
    const res = await app.request('/api/threads', {}, env as never);
    const body = await json(res);
    expect(body.code).toBe(Code.OK);
    const data = body.data as { list: Record<string, unknown>[]; totalPage: number; nextCursor: number; cursorCol: string };
    expect(data.list).toHaveLength(2);
    expect(data.list[0]!.subject).toBe('你好世界');
    expect(data.list[0]!.createDate).toBe(1700000001);
    expect(data.list[0]!).not.toHaveProperty('create_date');
    expect(data.nextCursor).toBe(1);
    expect(data.cursorCol).toBe('lastpid'); // 默认版块序按最后回复；前端据此拼 before_lastpid
    expect(calls.length).toBeLessThanOrEqual(15);
    expect(calls.filter((c) => /FROM bbs_user/.test(c.sql))).toHaveLength(1); // 作者 V 头衔/预设头像随行批量补查恰 1 次
  });

  it('置顶合并：同级按置顶时间倒序（top_at DESC，存量 0 回落 tid DESC）', async () => {
    const { env, calls } = envFor(baseRules());
    expect((await json(await app.request('/api/threads', {}, env as never))).code).toBe(Code.OK);
    const top = calls.find((c) => /bbs_thread_top/.test(c.sql))!;
    expect(top.sql).toMatch(/ORDER BY tt\.top DESC, tt\.top_at DESC, t\.tid DESC/);
  });

  it('置顶合并：首页并入全部置顶级别（本版置顶 1/2 也前置，不只 top=3）', async () => {
    const { env, calls } = envFor(baseRules());
    expect((await json(await app.request('/api/threads', {}, env as never))).code).toBe(Code.OK);
    const top = calls.find((c) => /bbs_thread_top/.test(c.sql))!;
    expect(top.sql).toMatch(/tt\.top >= 1/);
    expect(top.sql).not.toMatch(/tt\.top = 3|tt\.top BETWEEN/);
  });

  it('置顶合并：语言筛选时参数次序与占位符一致（cond → ok → lang）', async () => {
    const { env, calls } = envFor(baseRules());
    expect((await json(await app.request('/api/threads?lang=zh', {}, env as never))).code).toBe(Code.OK);
    const top = calls.find((c) => /bbs_thread_top/.test(c.sql))!;
    // SQL 里 okCond（t.uid = ?）在 langCond（t.lang = ?）之前，绑定次序必须一致，
    // 否则游客 uid=0 会与语言串错位，置顶块静默查空（只有徽章、不前置）。
    expect(top.sql).toMatch(/t\.uid = \?[\s\S]*t\.lang = \?/);
    expect(top.params).toEqual([0, 'zh']);
  });

  it('digest=1 时不并置顶表', async () => {
    const { env, calls } = envFor(baseRules());
    const res = await app.request('/api/threads?digest=1', {}, env as never);
    expect((await json(res)).code).toBe(Code.OK);
    expect(calls.some((c) => /bbs_thread_top/.test(c.sql))).toBe(false);
  });

  it('编号分页：page=1 走首页窗口（无 OFFSET），page>1 走浅层 OFFSET 移动窗口', async () => {
    const p1 = envFor(baseRules());
    expect((await json(await app.request('/api/threads?page=1', {}, p1.env as never))).code).toBe(Code.OK);
    const q1 = p1.calls.find((c) => /FROM bbs_thread WHERE fid IN/.test(c.sql))!;
    expect(q1.sql).not.toContain('OFFSET'); // 首页仍是 LIMIT size，与游标窗口一致

    const p2 = envFor(baseRules());
    expect((await json(await app.request('/api/threads?page=2', {}, p2.env as never))).code).toBe(Code.OK);
    const q2 = p2.calls.find((c) => /FROM bbs_thread WHERE fid IN/.test(c.sql))!;
    expect(q2.sql).toMatch(/LIMIT \? OFFSET \?/); // 编号页码真正移动窗口，修复"点第2页仍是第1页"
    expect(q2.params).toContain(PageSize.THREAD_LIST); // 第 2 页 OFFSET 等于当前每页条数
    expect(p2.calls.some((c) => /bbs_thread_top/.test(c.sql))).toBe(false); // 置顶仅首页并入
  });

  it('GET /api/threads/hot-favorites：静态路由不被 /api/threads/:tid 抢占', async () => {
    const rs: SqlRule[] = [
      { test: /FROM bbs_favorite f INNER JOIN/, rows: [
        { tid: 2, subject: '你好世界', fid: 1, top: 0, favorites: 3 },
      ] },
      ...baseRules(),
    ];
    const { env } = envFor(rs);
    const body = await json(await app.request('/api/threads/hot-favorites?days=30&limit=10', {}, env as never));
    expect(body.code).toBe(Code.OK);
    const data = body.data as { list: { tid: number; favorites: number }[]; days: number; limit: number };
    expect(data.list.map((x) => x.tid)).toEqual([2]);
    expect(data.list[0]!.favorites).toBe(3);
    expect(data.days).toBe(30);
    expect(data.limit).toBe(10);
  });

  it('GET /api/tags：按已过审主题统计全站标签，同帖重复标签只计一次', async () => {
    const rs: SqlRule[] = [
      { test: /SELECT tags FROM bbs_thread WHERE ok = 1 AND fid IN/, rows: [
        { tags: 'alpha,beta' },
        { tags: 'beta' },
        { tags: '' },
        { tags: null },
      ] },
      ...baseRules(),
    ];
    const { env } = envFor(rs);
    const body = await json(await app.request('/api/tags', {}, env as never));
    expect(body.code).toBe(Code.OK);
    const data = body.data as { list: { name: string; count: number }[] };
    expect(data.list).toEqual([
      { name: 'beta', count: 2 },
      { name: 'alpha', count: 1 },
    ]);
  });

  it('GET /api/search：uid 作者筛选下推到 COUNT 与列表 SQL', async () => {
    const rs: SqlRule[] = [
      { test: /SELECT COUNT\(\*\) AS c FROM bbs_thread WHERE \(/, first: { c: 1 } },
      {
        test: /SELECT tid,fid,top,digest,closed,uid,username,avatar,subject[\s\S]*FROM bbs_thread WHERE \(/,
        rows: [T2],
      },
      ...baseRules(),
    ];
    const { env, calls } = envFor(rs);
    const body = await json(await app.request('/api/search?q=%E4%BD%A0%E5%A5%BD&range=thread&uid=2', {}, env as never));
    expect(body.code).toBe(Code.OK);
    expect((body.data as { total: number }).total).toBe(1);
    const listSql = calls.find((c) => /SELECT tid,fid,top,digest,closed,uid,username,avatar,subject/.test(c.sql));
    expect(listSql?.sql).toContain('uid = ?');
    expect(listSql?.params).toContain(2);
  });

  it('GET /api/search：≥3 码点词走 FTS5 MATCH 候选集（标题列限定，参数不含 % LIKE）', async () => {
    const rs: SqlRule[] = [
      { test: /SELECT COUNT\(\*\) AS c FROM bbs_thread WHERE bbs_thread\.tid IN/, first: { c: 1 } },
      {
        test: /SELECT tid,fid,top,digest,closed,uid,username,avatar,subject[\s\S]*FROM bbs_thread WHERE bbs_thread\.tid IN/,
        rows: [T2],
      },
      ...baseRules(),
    ];
    const { env, calls } = envFor(rs);
    // 3 字中文「桌面整理」触发 trigram；URL 编码由 app.request 处理
    const body = await json(await app.request('/api/search?q=%E6%A1%8C%E9%9D%A2%E6%95%B4%E7%90%86&range=thread', {}, env as never));
    expect(body.code).toBe(Code.OK);
    expect((body.data as { total: number }).total).toBe(1);
    const cntSql = calls.find((c) => /SELECT COUNT\(\*\) AS c FROM bbs_thread WHERE bbs_thread\.tid IN/.test(c.sql));
    expect(cntSql?.sql).toContain(`ft_thread MATCH 'subject : "桌面整理"'`);
    expect(cntSql?.sql).not.toContain('%'); // 不走 LIKE 全表扫描
    expect(cntSql?.params?.some((p) => typeof p === 'string' && p.includes('%'))).toBe(false);
    /* 绑定顺序回归：FTS5 分支 matchParams=[]，params 应为 [readable fids..., okParams(uid=0)]。
     * 历史 bug 把 okParams 放在 readable 前 → 游客 uid=0 绑进 fid IN、末位 fid 绑到 okCond.uid，
     * 导致末位版块（如 fid=8）的主题永远搜不到。 */
    expect(cntSql?.params?.[0]).toBe(1); // 第一个 ? 是 fid IN 的首个可读版块，不是 uid
    expect(cntSql?.params?.at(-1)).toBe(0); // 最后一个 ? 才是 okCond 的 viewer.uid
  });

  it('GET /api/search：range=all 正文命中走 ft_post JOIN，正文侧无限定词', async () => {
    const rs: SqlRule[] = [
      { test: /SELECT COUNT\(\*\) AS c FROM bbs_thread WHERE \(/, first: { c: 1 } },
      {
        test: /SELECT tid,fid,top,digest,closed,uid,username,avatar,subject[\s\S]*FROM bbs_thread WHERE \(/,
        rows: [T2],
      },
      ...baseRules(),
    ];
    const { env, calls } = envFor(rs);
    const body = await json(await app.request('/api/search?q=%E6%A1%8C%E9%9D%A2%E6%95%B4%E7%90%86&range=all', {}, env as never));
    expect(body.code).toBe(Code.OK);
    const cntSql = calls.find((c) => /SELECT COUNT\(\*\) AS c FROM bbs_thread WHERE \(/.test(c.sql));
    expect(cntSql?.sql).toContain('JOIN ft_post ON ft_post.rowid = p.pid');
    expect(cntSql?.sql).toContain('p.ok = 1');
    // 内联字面量：标题带 subject 限定、正文不带
    expect(cntSql?.sql).toContain(`ft_thread MATCH 'subject : "桌面整理"'`);
    expect(cntSql?.sql).toContain(`ft_post MATCH '"桌面整理"'`);
  });

  it('GET /api/search：IP 计数超限时返回 RATE_LIMITED，不执行搜索 SQL', async () => {
    const rs: SqlRule[] = [
      { test: /INSERT INTO bbs_rate_counter/, first: { cnt: 999 } },
      ...baseRules(),
    ];
    const { env, calls } = envFor(rs);
    const body = await json(await app.request('/api/search?q=test', {}, env as never));
    expect(body.code).toBe(Code.RATE_LIMITED);
    expect(calls.some((c) => /SELECT COUNT\(\*\) AS c FROM bbs_thread WHERE \(/.test(c.sql))).toBe(false);
  });

  it('GET /api/threads/2：同系列按共同标签排序并排除无关主题', async () => {
    const rs: SqlRule[] = [
      { test: /SELECT tid,subject,tags FROM bbs_thread WHERE tid <> \?/, rows: [
        { tid: 1, subject: '同标签 beta', tags: 'beta' },
        { tid: 3, subject: '单标签 alpha', tags: 'alpha' },
        { tid: 4, subject: '无关标签', tags: 'other' },
        { tid: 5, subject: '双标签', tags: 'alpha,beta' },
      ] },
      { test: /FROM bbs_thread WHERE tid = \?/, first: { ...DETAIL, tags: 'alpha,beta' } },
      ...baseRules(),
    ];
    const { env } = envFor(rs);
    const res = await app.request('/api/threads/2', {}, env as never, { waitUntil: () => {} } as never);
    const body = await json(res);
    expect(body.code).toBe(Code.OK);
    const data = body.data as { series: { tid: number }[] };
    expect(data.series.map((x) => x.tid)).toEqual([5, 3, 1]);
  });

  it('列表 SQL 下推审核可见性；游标取本页最后一条可见主题', async () => {
    // 最后一行 ok=0（待审）：游客不可见，游标必须回退到上一条可见行（T2.lastpid=2），
    // 否则下一页以 1 为 before 会把 T2 之后的内容整段跳过/重复。
    const rs = baseRules({ threads: [T2, { ...T1, ok: 0 }] });
    const { env, calls } = envFor(rs);
    const body = await json(await app.request('/api/threads?page=1', {}, env as never));
    expect(body.code).toBe(Code.OK);
    const d = body.data as { list: { tid: number }[]; nextCursor: number };
    expect(d.list.map((x) => x.tid)).toEqual([2]);
    expect(d.nextCursor).toBe(2);
    const q = calls.find((c) => /FROM bbs_thread WHERE fid IN/.test(c.sql));
    expect(q?.sql).toContain('ok = 1');
    expect(q?.sql).toContain('ok <> -2');
  });

  it('GET /api/threads/2：作者映射 + 引用块 + 游客权限位 + userip 不外泄', async () => {
    const { env, calls } = envFor(baseRules());
    const waited: Promise<unknown>[] = [];
    const res = await app.request('/api/threads/2', {}, env as never, {
      waitUntil: (p: Promise<unknown>) => waited.push(p),
    } as never);
    const body = await json(res);
    expect(body.code).toBe(Code.OK);
    const d = body.data as {
      thread: { tid: number };
      posts: { list: Record<string, unknown>[]; totalPage: number };
      perms: Record<string, boolean>;
    };
    expect(d.thread.tid).toBe(2);
    const [first, reply] = d.posts.list as [{ username: string; avatar: number; userip?: number; quoted?: { pid: number; username: string } }, ...unknown[]];
    expect(first.username).toBe('admin');
    expect(first.userip).toBeUndefined(); // 游客无 allowviewip
    const r = reply as { username: string; avatar: number; quoted?: { pid: number; username: string } };
    expect(r.username).toBe('user2');
    expect(r.avatar).toBe(9);
    expect(r.quoted).toEqual({ pid: 1, username: 'admin', messageSnippet: '首贴内容' });
    expect(d.perms).toEqual({ allowpost: true, allowupdate: false, allowdelete: false, allowmod: false, seeCheck: false });
    // 原文 message 仅下发给可编辑者（对读者剥离 message）：游客 allowupdate=false → 帖子不带 message
    expect(first).not.toHaveProperty('message');
    expect(r).not.toHaveProperty('message');
    // 详情页 SELECT 仍投影 message（供编辑初值），只是按权限门控输出
    expect(calls.some((c) => /SELECT[\s\S]*\bmessage,\s*message_fmt\b[\s\S]*FROM/.test(c.sql))).toBe(true);
    // 19 = 原 15 + 上一篇/下一篇（UNION ALL 单语句）+ 楼层点赞计数
    //      + 2（forumlist 从 L1 KV 移到 L2：冷读 1 次 SELECT bbs_cache + 回填 1 次 REPLACE）
    // 换来的收益：forumlist 失效不再消耗 KV 写额度（免费层 1,000/天 → 每次发帖 1 次即打满）
    expect(calls.length).toBeLessThanOrEqual(20);
    await Promise.all(waited); // waitUntil 旁路落库
    expect(calls.some((c) => /UPDATE bbs_thread SET views/.test(c.sql))).toBe(true);
  });

  it('GET /api/threads/2：读路径按批发出（主题+计数 / 楼层 / 聚合），不再是 8 轮串行', async () => {
    const { db } = fakeD1Sql(baseRules());
    let batches = 0;
    const wrapped = {
      ...db,
      batch: async (stmts: never) => {
        batches += 1;
        return db.batch(stmts as never);
      },
    };
    const env = { DB: wrapped, CACHE: fakeKv(), FILES: {}, SITE_URL: 'http://localhost' };
    const res = await app.request('/api/threads/2', {}, env as never, {
      waitUntil: () => {},
    } as never);
    expect((await json(res)).code).toBe(Code.OK);
    // 批 ①（主题 + 点赞/收藏）与批 ③（点赞/附件/引用/上下篇/本页作者）固定各 1 次；
    // 批 ④ 只在「引用作者不在本页 / 付费帖查购买记录」时才发（本用例不会触发）。
    expect(batches).toBeGreaterThanOrEqual(2);
    expect(batches).toBeLessThanOrEqual(3);
  });

  it('GET /api/threads/2?page=2 付费帖：补查首帖判断付费段，游客 purchased=false', async () => {
    /* 第 2 页起 posts 不含首帖：必须靠批 ③ 里的 firstFmt 补查判断有没有 [ttPay] 段，
       否则 purchased 会误判为 true（购买入口消失）。这里锁住批量化后的这条路径。 */
    const { env, calls } = envFor([
      // 顺序敏感：先于「posts by tid」规则，避免被它抢走
      { test: /message_fmt FROM bbs_post/, rows: [{ message_fmt: '<p>[ttPay]付费内容[/ttPay]</p>' }] },
      { test: /FROM bbs_thread WHERE tid = \?/, first: { ...DETAIL, content_buy: 100, content_buy_type: 1 } },
      {
        test: /FROM bbs_post WHERE tid = \?/,
        rows: [
          {
            pid: 9, tid: 2, uid: 2, isfirst: 0, ok: 1, create_date: 1700000009, userip: 16 << 24,
            images: 0, files: 0, doctype: 0, quotepid: 0, message: '回复', message_fmt: '<p>回复</p>',
          },
        ],
      },
      ...baseRules(),
    ]);
    const res = await app.request('/api/threads/2?page=2', {}, env as never, { waitUntil: () => {} } as never);
    const body = await json(res);
    expect(body.code).toBe(Code.OK);
    expect((body.data as { purchased: boolean }).purchased).toBe(false);
    // 首帖正文确实被补查过一次（付费段判定依赖它）
    expect(calls.some((c) => /message_fmt FROM bbs_post WHERE tid = \? AND isfirst = 1/.test(c.sql))).toBe(true);
    // 游客不查购买记录（viewer.uid=0），批 ④ 不产生
    expect(calls.some((c) => /FROM bbs_paylist WHERE tid = \? AND uid = \? AND type = 1/.test(c.sql))).toBe(false);
  });

  it('GET /api/threads/2/hot-posts：未购游客 includeFirst=1 也不得读到付费段正文', async () => {
    const rules: SqlRule[] = [
      { test: /SELECT fid,ok,uid,content_buy FROM bbs_thread WHERE tid = \?/, first: { fid: 1, ok: 1, uid: 1, content_buy: 10 } },
      {
        test: /FROM bbs_post p JOIN bbs_post_like/,
        rows: [{ pid: 1, uid: 1, isfirst: 1, doctype: 0, quotepid: 0, images: 0, files: 0, message_fmt: '<p>[ttPay]SECRET-PAID-BODY[/ttPay]</p>', create_date: 1, ok: 1, likes: 1 }],
      },
      { test: /SELECT 1 AS x FROM bbs_paylist/, first: null },
      ...baseRules(),
    ];
    const { env } = envFor(rules);
    const res = await app.request('/api/threads/2/hot-posts?includeFirst=1&threshold=1', {}, env as never);
    const body = await json(res);
    expect(body.code).toBe(Code.OK);
    const list = (body.data as { list: { messageFmt: string }[] }).list;
    expect(list).toHaveLength(1);
    expect(list[0]!.messageFmt).not.toContain('SECRET-PAID-BODY');
    expect(list[0]!.messageFmt).toContain('[ttPay][/ttPay]');
  });

  it('GET /api/threads/9：不存在 → NOT_FOUND 信封', async () => {
    const rules = baseRules();
    const rule = rules.find((x) => /bbs_thread WHERE tid/.test(x.test.source));
    if (rule) rule.first = null;
    const { env } = envFor(rules);
    const res = await app.request('/api/threads/9', {}, env as never);
    expect((await json(res)).code).toBe(Code.NOT_FOUND);
  });

  it('accesson 私密版块：游客首页过滤 + 版块页 403 语义', async () => {
    const rules = baseRules({
      forum: [{ ...FORUM_OPEN, accesson: 1 }],
      access: [{ fid: 1, gid: 1, allowread: 1, allowthread: 1, allowpost: 1, allowattach: 1, allowdown: 1 }],
    });
    const { env } = envFor(rules);
    const list = await json(await app.request('/api/threads', {}, env as never));
    expect((list.data as { list: unknown[] }).list).toHaveLength(0);
    const page = await json(await app.request('/api/forums/1/threads', {}, env as never));
    expect(page.code).toBe(Code.NO_PERMISSION);
  });

  it('GET /api/bootstrap：版块树 + 游客 me=null', async () => {
    const { env } = envFor(baseRules());
    const body = await json(await app.request('/api/bootstrap', {}, env as never));
    expect(body.code).toBe(Code.OK);
    const d = body.data as { forumlist: { fid: number; name: string }[]; me: unknown; setting: { sitename: string; mailOn?: boolean } };
    expect(d.forumlist[0]!.name).toBe('默认版块');
    expect(d.me).toBeNull();
    expect(d.setting.sitename).toBe('FreeIDX');
    // 未配置 SMTP 池 ⇒ mailOn=false：前端据此隐藏验证码框（后端此时按「验证关闭」降级）
    expect(d.setting.mailOn).toBe(false);
  });

  it('GET /api/bootstrap：不再下发版块简介多语言（briefI18n 迁到 /api/forums/briefs）', async () => {
    const rules = baseRules({
      forum: [{ ...FORUM_OPEN, brief_i18n: '{"zh-cn":"中文简介","en-us":"EN brief"}' }],
    });
    const { env } = envFor(rules);
    const body = await json(await app.request('/api/bootstrap', {}, env as never));
    expect(body.code).toBe(Code.OK);
    const d = body.data as { forumlist: Record<string, unknown>[] };
    // 单值 brief 仍下发（前端兜底），多语言映射整份移除（占整包 gzip 66%）
    expect(d.forumlist[0]!.brief).toBe('介绍');
    expect('briefI18n' in d.forumlist[0]!).toBe(false);
  });

  it('GET /api/forums/briefs：只返回可见且配了多语言简介的版块', async () => {
    const rules = baseRules({
      forum: [
        { ...FORUM_OPEN, brief_i18n: '{"zh-cn":"中文简介","en-us":"EN brief"}' },
        { ...FORUM_OPEN, fid: 2, name: '无多语言', brief_i18n: '' },
        { ...FORUM_OPEN, fid: 3, name: '私密版块', accesson: 1, brief_i18n: '{"zh-cn":"私密简介"}' },
      ],
    });
    const { env } = envFor(rules);
    const body = await json(await app.request('/api/forums/briefs', {}, env as never));
    expect(body.code).toBe(Code.OK);
    const d = body.data as { list: { fid: number; briefI18n: Record<string, string> }[] };
    expect(d.list).toEqual([{ fid: 1, briefI18n: { 'zh-cn': '中文简介', 'en-us': 'EN brief' } }]);
  });

  it('GET /api/bootstrap：顺带下发首页公告与在线人数（省掉两个独立请求）', async () => {
    const { env } = envFor(baseRules());
    const body = await json(await app.request('/api/bootstrap', {}, env as never));
    const d = body.data as {
      announcements: { aid: number; message: string; createDate: number }[];
      online: number;
    };
    /* 公告入库时被转义的实体必须在只读出口还原，否则首页条会显示 &amp; 字面量
       （与 GET /api/announcements 共用 core/fmt.ts 的 unescapeHtmlEntities） */
    expect(d.announcements[0]).toEqual({ aid: 3, message: '系统公告 & 提示', createDate: 1700000003 });
    expect(d.online).toBe(7);
  });

  it('GET /api/bootstrap：版块按后台 rank 升序下发，rank 相同按 fid 升序', async () => {
    const rules = baseRules({
      forum: [
        { ...FORUM_OPEN, fid: 7, name: '社区问答', rank: 7 },
        { ...FORUM_OPEN, fid: 1, name: '智能工具', rank: 1 },
        { ...FORUM_OPEN, fid: 4, name: '游戏软件', rank: 4 },
        { ...FORUM_OPEN, fid: 2, name: '开发套餐', rank: 1 },
      ],
    });
    const { env, calls } = envFor(rules);
    const body = await json(await app.request('/api/bootstrap', {}, env as never));
    expect(body.code).toBe(Code.OK);
    const d = body.data as { forumlist: { fid: number; name: string }[] };
    expect(d.forumlist.map((f) => f.name)).toEqual(['智能工具', '开发套餐', '游戏软件', '社区问答']);
    expect(calls.some((c) => /FROM bbs_forum ORDER BY rank ASC, fid ASC/.test(c.sql))).toBe(true);
  });

  it('GET /api/bootstrap：版块绑定语言下发，且 locale 形式归一化为内容语言（0024）', async () => {
    const rules = baseRules({ forum: [{ ...FORUM_OPEN, lang: 'ja-jp' }] });
    const { env } = envFor(rules);
    const body = await json(await app.request('/api/bootstrap', {}, env as never));
    expect(body.code).toBe(Code.OK);
    const d = body.data as { forumlist: { fid: number; lang?: string }[] };
    expect(d.forumlist[0]!.lang).toBe('ja');
  });

  it('GET /api/bootstrap：子版块留空继承父版块，哨兵 none 解除继承，顶级哨兵归一回空串（0024）', async () => {
    const rules = baseRules({
      forum: [
        { ...FORUM_OPEN, lang: 'ja' },
        { ...FORUM_OPEN, fid: 2, name: '继承父版块', parent_fid: 1, lang: '' },
        { ...FORUM_OPEN, fid: 3, name: '解除继承', parent_fid: 1, lang: 'none' },
        { ...FORUM_OPEN, fid: 4, name: '顶级显式不限制', lang: 'none' },
      ],
    });
    const { env } = envFor(rules);
    const body = await json(await app.request('/api/bootstrap', {}, env as never));
    expect(body.code).toBe(Code.OK);
    const d = body.data as { forumlist: { fid: number; lang?: string }[] };
    const langOf = (fid: number) => d.forumlist.find((f) => f.fid === fid)?.lang;
    expect(langOf(1)).toBe('ja');
    expect(langOf(2)).toBe('ja'); // 留空 → 继承
    expect(langOf(3)).toBe(''); // 哨兵 → 解除继承
    expect(langOf(4)).toBe(''); // 顶级哨兵归一为空串（不外泄 'none'）
  });

  it('GET /api/users/1 + /threads：公开列零敏感字段、我的主题走权限过滤', async () => {
    const { env } = envFor(baseRules());
    const body = await json(await app.request('/api/users/1', {}, env as never));
    expect(body.code).toBe(Code.OK);
    const d = body.data as Record<string, unknown>;
    expect(d.username).toBe('admin');
    expect(d.email).toBeUndefined();
    expect(d.password).toBeUndefined();
    const mine = await json(await app.request('/api/users/1/threads', {}, env as never));
    expect(mine.code).toBe(Code.OK);
    expect((mine.data as { list: unknown[] }).list.length).toBeGreaterThanOrEqual(0);
  });
});
