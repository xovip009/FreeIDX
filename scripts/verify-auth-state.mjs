/**
 * 登录态端到端验证（C 组）：走真实登录拿会话 Cookie，再请求登录态端点取证。
 *
 * 背景：此前登录态只用静态产物/单元测试代替，未验证「真实登录 → 会话下发 → 登录态接口放行」这条链。
 * 本脚本补上运行时取证，凭据由环境变量注入、不写进代码库、不打印。
 *
 * 用法：
 *   FI_TEST_BASE=https://xskjidx.555118.xyz \
 *   FI_TEST_ACCOUNT=你的账号 FI_TEST_PASSWORD=你的密码 \
 *   node scripts/verify-auth-state.mjs
 *
 * 可选：FI_TEST_TURNSTILE=xxx（线上配置了 Turnstile 时才需要）
 * 退出码：0 全部通过；1 有失败项；2 配置缺失（不视为验证失败）。
 */

const BASE = (process.env.FI_TEST_BASE || 'https://xskjidx.555118.xyz').replace(/\/$/, '');
const ACCOUNT = (process.env.FI_TEST_ACCOUNT || '').trim();
const PASSWORD = process.env.FI_TEST_PASSWORD || '';
const TURNSTILE = process.env.FI_TEST_TURNSTILE || '';

/* 登录态端点 → 期望的响应字段（存在即证明会话被识别，而非只拿到壳/游客态） */
const CHECKS = [
  { path: '/api/me', fields: ['uid', 'username'] },
  { path: '/api/my/drafts', fields: [] },
  { path: '/api/me/credits/purchased', fields: [] },
];

function parseCookies(res) {
  const jar = new Map();
  for (const raw of res.headers.getSetCookie?.() ?? []) {
    const [pair] = raw.split(';');
    const i = pair.indexOf('=');
    if (i > 0) jar.set(pair.slice(0, i).trim(), pair.slice(i + 1).trim());
  }
  return jar;
}

function fail(msg) {
  console.error(`✗ ${msg}`);
  process.exitCode = 1;
}

async function main() {
  if (!ACCOUNT || !PASSWORD) {
    console.error('未注入 FI_TEST_ACCOUNT / FI_TEST_PASSWORD，跳过（退出码 2）');
    process.exit(2);
  }

  /* 1) 先取 CSRF cookie：写端点要求双提交令牌（见 middleware/csrf.ts） */
  const health = await fetch(`${BASE}/api/health`, { signal: AbortSignal.timeout(20000) });
  const jar = parseCookies(health);
  const csrf = jar.get('csrf') || '';
  if (!csrf) {
    console.error('✗ GET /api/health 未下发 csrf Cookie，无法进行登录');
    process.exit(1);
  }
  console.log('✓ 获取 CSRF Cookie');

  /* 2) 真实登录：拿 sid/at 会话 Cookie */
  const loginRes = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      cookie: `csrf=${csrf}`,
      'x-csrf-token': csrf,
    },
    body: JSON.stringify({ account: ACCOUNT, password: PASSWORD, turnstileToken: TURNSTILE }),
    redirect: 'manual',
    signal: AbortSignal.timeout(20000),
  });
  const loginBody = await loginRes.json().catch(() => ({}));
  if (loginBody.code !== 0) {
    fail(`登录失败：code=${loginBody.code} message=${loginBody.message}`);
    return;
  }
  if (loginBody.data?.mfaRequired) {
    console.error('✗ 账号开启了两步验证，本脚本暂不支持二步；请改用未开启 MFA 的测试账号');
    process.exit(1);
  }
  const loginCookies = parseCookies(loginRes);
  const sid = loginCookies.get('sid') || '';
  if (!sid) {
    fail('登录响应未下发 sid Cookie');
    return;
  }
  console.log('✓ 真实登录成功，拿到会话 Cookie');

  /* 3) 带会话请求登录态端点：断言 code=0 且关键字段存在 */
  const cookie = `csrf=${csrf}; sid=${sid}${loginCookies.has('at') ? `; at=${loginCookies.get('at')}` : ''}`;
  let passed = 0;
  for (const { path, fields } of CHECKS) {
    try {
      const res = await fetch(`${BASE}${path}`, {
        headers: { cookie },
        signal: AbortSignal.timeout(20000),
      });
      const body = await res.json();
      if (body.code !== 0) {
        fail(`${path}：会话未被识别（code=${body.code} message=${body.message}）`);
        continue;
      }
      const data = body.data ?? {};
      const missing = fields.filter((f) => data[f] === undefined);
      if (missing.length) {
        fail(`${path}：响应缺少字段 ${missing.join(',')}`);
        continue;
      }
      console.log(`✓ ${path} 放行且字段完整`);
      passed++;
    } catch (err) {
      fail(`${path}：请求异常 ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /* 4) 对照：不带会话同一端点必须被拒，证明上面的放行确实来自会话 */
  try {
    const guest = await fetch(`${BASE}${CHECKS[0].path}`, { signal: AbortSignal.timeout(20000) });
    const guestBody = await guest.json();
    if (guestBody.code !== -1) {
      fail(`游客访问 ${CHECKS[0].path} 未被拒绝（code=${guestBody.code}），会话门禁失效`);
    } else {
      console.log('✓ 游客对照：同一端点返回未登录');
      passed++;
    }
  } catch (err) {
    fail(`游客对照请求异常 ${err instanceof Error ? err.message : String(err)}`);
  }

  const total = CHECKS.length + 1;
  console.log(`\n结果：${passed}/${total} 通过`);
  if (passed !== total) process.exitCode = 1;
}

main().catch((err) => {
  console.error('脚本异常：', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
