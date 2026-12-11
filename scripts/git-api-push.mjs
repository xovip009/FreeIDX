#!/usr/bin/env node
/**
 * 通过 GitHub Git Data API 推送本地提交，绕过被代理拦截的 git smart-http 通道。
 * 精确重建 blob/tree/commit 对象，保证 commit SHA 与本地 git 一致。
 *
 * 用法：
 *   GH_TOKEN=xxx node scripts/git-api-push.mjs <owner/repo> <baseSha> <commit1> [commit2 ...]
 *   - baseSha: 远端已存在的基线 commit
 *   - commitN: 依次推送的本地 commit（祖先→子孙）
 * 断点续传：已成功处理的 blob sha 记录到 .git-api-cache.json，重跑自动跳过。
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';

const [repo, baseSha, ...commits] = process.argv.slice(2);
if (!repo || !baseSha || commits.length === 0) {
  console.error('usage: node git-api-push.mjs <owner/repo> <baseSha> <commit> [commit...]');
  process.exit(1);
}

let token = process.env.GH_TOKEN;
if (!token) {
  const creds = execFileSync('git', ['credential', 'fill'], {
    input: 'protocol=https\nhost=github.com\n\n', encoding: 'utf8',
  });
  token = creds.split('\n').find(l => l.startsWith('password='))?.slice(9);
}
if (!token) { console.error('no token'); process.exit(1); }

const SNAPSHOT_MODE = process.env.SNAPSHOT_MODE === '1';
const API = 'https://api.github.com';
const H = { Authorization: `token ${token}`, Accept: 'application/vnd.github+json', 'User-Agent': 'freeidx-git-api-push' };
const CACHE_FILE = SNAPSHOT_MODE ? '.git-api-cache-snapshot.json' : '.git-api-cache.json';
const CONCURRENCY = 3;
const TIMEOUT = 40000;
const RETRIES = 8;

function log(...a) { console.log(`[${new Date().toISOString().slice(11, 19)}]`, ...a); }
function git(...args) {
  return execFileSync('git', args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
}
function gitBuf(...args) {
  return execFileSync('git', args, { maxBuffer: 256 * 1024 * 1024 });
}
function sleep(ms) { return new Promise(res => setTimeout(res, ms)); }

/** 统一 fetch：超时 + 重试 + 限流退避 */
async function req(method, path, body) {
  const url = `${API}${path}`;
  for (let i = 0; i < RETRIES; i++) {
    const opts = {
      method,
      headers: { ...H },
      signal: AbortSignal.timeout(TIMEOUT),
    };
    if (body !== undefined) {
      opts.headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(body);
    }
    try {
      const r = await fetch(url, opts);
      if (r.ok) return await r.json();
      const txt = await r.text().catch(() => '');
      let msg = txt.slice(0, 200);
      try { msg = JSON.parse(txt).message || msg; } catch {}
      if (r.status === 422 && /already exists/i.test(msg)) return { _exists: true, sha: body?._expectSha };
      if (r.status === 403 && /rate limit/i.test(msg)) {
        const reset = +(r.headers.get('x-ratelimit-reset') || 0);
        const wait = Math.max(5000, reset * 1000 - Date.now() + 3000);
        log(`API 限流，等待 ${Math.round(wait / 1000)}s`);
        await sleep(Math.min(wait, 120000));
        continue;
      }
      // 404 原样返回给调用方判断
      if (r.status === 404) return { _notFound: true, status: 404 };
      log(`${method} ${path} -> ${r.status} ${msg}，重试 ${i + 1}/${RETRIES}`);
      await sleep(1200 * (i + 1));
    } catch (e) {
      log(`网络异常 ${method} ${path}: ${e.name === 'TimeoutError' ? 'timeout' : e.message}，重试 ${i + 1}/${RETRIES}`);
      await sleep(1200 * (i + 1));
    }
  }
  throw new Error(`API 最终失败: ${method} ${path}`);
}

function blobSha(buf) {
  const h = createHash('sha1');
  h.update(`blob ${buf.length}\0`); h.update(buf);
  return h.digest('hex');
}
function listTree(treeSha) {
  const out = git('ls-tree', '-r', '-z', treeSha);
  return out.split('\0').filter(Boolean).map(line => {
    const [meta, path] = line.split('\t');
    const [mode, type, sha] = meta.split(' ');
    return { mode, type, sha, path };
  });
}
function commitMeta(sha) {
  const lines = git('cat-file', 'commit', sha).split('\n');
  const tree = lines.find(l => l.startsWith('tree ')).slice(5);
  const parent = lines.find(l => l.startsWith('parent '))?.slice(7);
  const authorLine = lines.find(l => l.startsWith('author ')).slice(7);
  const committerLine = lines.find(l => l.startsWith('committer ')).slice(10);
  const bodyIdx = lines.findIndex(l => l === '');
  return { tree, parent, authorLine, committerLine, message: lines.slice(bodyIdx + 1).join('\n') };
}
function parseIdent(line) {
  const m = line.match(/^(.*) <([^>]+)> (\d+) ([+-]\d{4})$/);
  if (!m) throw new Error('bad ident: ' + line);
  return { name: m[1], email: m[2], date: `${m[3]} ${m[4]}` };
}
function isoDate(ident) {
  // "1796902350 +0800" -> "2026-12-09T12:12:30+08:00"
  // 必须还原出 git 原始时区偏移，才能让 GitHub 生成的 commit sha 与本地一致
  const m = ident.date.match(/^(\d+)\s+([+-])(\d{2})(\d{2})$/);
  if (!m) throw new Error('bad date: ' + ident.date);
  const ts = +m[1];
  const sign = m[2] === '-' ? -1 : 1;
  const offMin = sign * (+m[3] * 60 + +m[4]);
  // 本地时间 = UTC 时间戳 + 偏移；用 UTC getter 格式化后拼回原时区
  const d = new Date((ts + offMin * 60) * 1000);
  const local = d.toISOString().slice(0, 19); // YYYY-MM-DDTHH:MM:SS（已按偏移调整）
  return `${local}${m[2]}${m[3]}:${m[4]}`;
}

// 断点续传缓存
let cache = { blobs: {}, trees: {}, commits: {} };
if (existsSync(CACHE_FILE)) {
  try { cache = JSON.parse(readFileSync(CACHE_FILE, 'utf8')); } catch { log('缓存损坏，重建'); }
}
function saveCache() { writeFileSync(CACHE_FILE, JSON.stringify(cache)); }

const stats = { blobsNew: 0, blobsReuse: 0, blobsCached: 0, trees: 0, commits: 0 };
const blobLocks = new Map();

/** 确保 blob 存在于远端 */
async function ensureBlob(localSha) {
  if (cache.blobs[localSha]) { stats.blobsCached++; return; }
  if (blobLocks.has(localSha)) return blobLocks.get(localSha);
  const p = (async () => {
    const got = await req('GET', `/repos/${repo}/git/blobs/${localSha}`);
    if (got.sha === localSha) {
      cache.blobs[localSha] = localSha; stats.blobsReuse++; saveCache(); return;
    }
    const raw = gitBuf('cat-file', 'blob', localSha);
    if (blobSha(raw) !== localSha) throw new Error(`blob sha mismatch ${localSha}`);
    const res = await req('POST', `/repos/${repo}/git/blobs`, {
      content: raw.toString('base64'), encoding: 'base64', _expectSha: localSha,
    });
    const finalSha = res.sha || (res._exists ? localSha : null);
    if (finalSha !== localSha) throw new Error(`远端 blob sha 不一致 ${finalSha} != ${localSha}`);
    cache.blobs[localSha] = localSha; stats.blobsNew++; saveCache();
  })();
  blobLocks.set(localSha, p);
  return p;
}

/** 并发池 */
async function pool(items, fn, conc) {
  let i = 0;
  async function worker() {
    while (i < items.length) {
      const it = items[i++];
      await fn(it);
    }
  }
  await Promise.all(Array.from({ length: conc }, worker));
}

log(`目标 ${repo}，基线 ${baseSha}，推送 ${commits.length} 个提交，并发 ${CONCURRENCY}`);
let curSha = baseSha;
let curTreeSha = null;
if (SNAPSHOT_MODE) {
  log(`快照模式：基线 ${baseSha.slice(0, 10)} 为远端初始提交（本地无此对象，仅作 parent）`);
} else {
  const baseMeta = commitMeta(baseSha);
  curTreeSha = baseMeta.tree;
  log(`基线 tree ${curTreeSha}`);
}

for (const cSha of commits) {
  log(`=== 提交 ${cSha.slice(0, 10)} ===`);
  const meta = commitMeta(cSha);
  if (SNAPSHOT_MODE) {
    // 快照模式：忽略本地父链，以远端基线（空仓初始提交）为父节点
    log(`快照模式：以远端基线 ${curSha.slice(0, 10)} 为父节点`);
  } else if (meta.parent !== curSha) {
    throw new Error(`commit ${cSha} parent=${meta.parent} 与 cur=${curSha} 不连续`);
  }

  const entries = listTree(meta.tree);
  const blobs = [...new Set(entries.filter(e => e.type === 'blob').map(e => e.sha))];
  log(`tree 条目 ${entries.length}，blob ${blobs.length}`);
  await pool(blobs, ensureBlob, CONCURRENCY);
  log(`blob 累计：新增 ${stats.blobsNew}，复用 ${stats.blobsReuse}，缓存 ${stats.blobsCached}`);

  // 用完整 tree 构建（不依赖 base_tree，保证 sha 精确一致）
  let treeSha;
  if (cache.trees[cSha]) {
    treeSha = cache.trees[cSha];
    log(`tree 走缓存 ${treeSha.slice(0, 10)}`);
  } else {
    const treeBody = {
      tree: entries.map(e => ({ path: e.path, mode: e.mode, type: e.type, sha: e.sha })),
    };
    const tRes = await req('POST', `/repos/${repo}/git/trees`, treeBody);
    treeSha = tRes.sha;
    stats.trees++;
    if (treeSha !== meta.tree) log(`⚠ tree sha 不一致：本地 ${meta.tree} vs 远端 ${treeSha}`);
    else log(`✓ tree sha 精确一致 ${meta.tree.slice(0, 10)}`);
    cache.trees[cSha] = treeSha; saveCache();
  }

  // 构建 commit
  let commitSha;
  if (cache.commits[cSha]) {
    commitSha = cache.commits[cSha];
    log(`commit 走缓存 ${commitSha.slice(0, 10)}`);
  } else {
    const a = parseIdent(meta.authorLine), cm = parseIdent(meta.committerLine);
    const cRes = await req('POST', `/repos/${repo}/git/commits`, {
      message: meta.message,
      tree: meta.tree,
      parents: [curSha],
      author: { name: a.name, email: a.email, date: isoDate(a) },
      committer: { name: cm.name, email: cm.email, date: isoDate(cm) },
    });
    commitSha = cRes.sha;
    stats.commits++;
    if (commitSha !== cSha) log(`⚠ commit sha 不一致：本地 ${cSha} vs 远端 ${commitSha}`);
    else log(`✓ commit sha 精确一致 ${cSha.slice(0, 10)}`);
    cache.commits[cSha] = commitSha; saveCache();
  }
  curSha = commitSha;
  curTreeSha = treeSha;
}

// 更新 main ref
const refRes = await req('PATCH', `/repos/${repo}/git/refs/heads/main`, { sha: curSha, force: false });
log(`✓ main ref -> ${refRes.object?.sha || curSha}`);
log(`完成统计：${JSON.stringify(stats)}`);
console.log('FINAL_SHA=' + curSha);
