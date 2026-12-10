/**
 * B4 外链图片转存：DNS 解析后 IP 复检与逐跳复检，防内网/元数据探测与 DNS 重绑定。
 */
import { describe, it, expect } from 'vitest';
import { resolveSafeIps, downloadImage, isSafeRemoteUrl } from '../src/modules/attach/remote';

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 0x49, 0x48, 0x44, 0x52]);

function doh(type: 'A' | 'AAAA', answers: { type: number; data: string }[]): Response {
  return new Response(JSON.stringify({ Answer: answers }), { status: 200 });
}
const A = (ip: string) => ({ type: 1, data: ip });
const AAAA = (ip: string) => ({ type: 28, data: ip });

/** 按 DoH 类型返回不同记录；图片请求单独记录用于断言 */
function fetchWithDns(dns: Record<string, { type: number; data: string }[]>, onImage?: (url: string, init?: RequestInit) => Response) {
  return (input: string | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    if (url.startsWith('https://cloudflare-dns.com/dns-query')) {
      const type = url.includes('type=AAAA') ? 'AAAA' : 'A';
      return Promise.resolve(doh(type, dns[type] ?? []));
    }
    return Promise.resolve(onImage?.(url, init) ?? new Response(null, { status: 404 }));
  };
}

describe('B4 DNS 解析后 IP 复检', () => {
  it('字面量内网地址直接拒绝，不发 DoH', async () => {
    let dohCalls = 0;
    const f = fetchWithDns({}, () => { dohCalls++; return new Response('', { status: 200 }); });
    expect(await resolveSafeIps('169.254.169.254', f)).toBeNull();
    expect(dohCalls).toBe(0);
  });

  it('域名任一 A/AAAA 记录指向内网即整体拒绝', async () => {
    const f = fetchWithDns({
      A: [A('1.2.3.4')],
      AAAA: [AAAA('2606:4700::1111'), AAAA('::ffff:169.254.169.254')],
    });
    expect(await resolveSafeIps('img.example.com', f)).toBeNull();
  });

  it('DoH 无记录 / 请求失败一律拒绝', async () => {
    expect(await resolveSafeIps('img.example.com', fetchWithDns({}))).toBeNull();
    const bad = (input: string | URL): Promise<Response> =>
      Promise.resolve(new Response('', { status: String(input).includes('dns-query') ? 503 : 200 }));
    expect(await resolveSafeIps('img.example.com', bad)).toBeNull();
  });

  it('全部记录公网时返回已校验 IP', async () => {
    const f = fetchWithDns({ A: [A('1.2.3.4')], AAAA: [AAAA('2606:4700::1111')] });
    expect(await resolveSafeIps('img.example.com', f)).toEqual(['1.2.3.4', '2606:4700::1111']);
  });

  it('域名解析到元数据地址时图片请求不发生', async () => {
    let imageFetched = false;
    const f = fetchWithDns({ A: [A('169.254.169.254')] }, () => { imageFetched = true; return new Response(PNG); });
    expect(await downloadImage('http://img.example.com/a.png', f)).toBeNull();
    expect(imageFetched).toBe(false);
  });

  it('重定向跳到内网字面量时第二跳被拦', async () => {
    const f = (input: string | URL): Promise<Response> => {
      const url = String(input);
      if (url.includes('dns-query')) return Promise.resolve(doh(url.includes('type=AAAA') ? 'AAAA' : 'A', [A('1.2.3.4')]));
      if (url.startsWith('http://1.2.3.4/')) {
        return Promise.resolve(new Response(null, { status: 302, headers: { location: 'http://169.254.169.254/latest/meta-data/' } }));
      }
      return Promise.resolve(new Response(PNG)); // 若走到这里说明防护失效
    };
    expect(await downloadImage('http://img.example.com/a.png', f)).toBeNull();
  });

  it('HTTP 请求固定到已校验 IP，Host 头保留原域名', async () => {
    let seen: { url: string; host: string | null } | undefined;
    const f = fetchWithDns({ A: [A('1.2.3.4')] }, (url, init) => {
      seen = { url, host: (init?.headers as Record<string, string> | undefined)?.host ?? null };
      return new Response(PNG, { headers: { 'content-type': 'image/png' } });
    });
    const got = await downloadImage('http://img.example.com/a.png', f);
    expect(got?.ext).toBe('png');
    expect(seen?.url).toBe('http://1.2.3.4/a.png');
    expect(seen?.host).toBe('img.example.com');
  });

  it('原有字面量防护未回退', () => {
    expect(isSafeRemoteUrl('http://[::1]/x')).toBe(false);
    expect(isSafeRemoteUrl('https://img.example.com/a.png')).toBe(true);
  });
});
