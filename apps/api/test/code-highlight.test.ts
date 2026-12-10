/** A2 代码块语法高亮：tokenizeCode 纯函数回归 */
import { describe, it, expect } from 'vitest';
import { tokenizeCode, normalizeLang } from '@freeidx/shared';

describe('A2 normalizeLang 语言归一', () => {
  it('别名归并到规范名', () => {
    expect(normalizeLang('JS')).toBe('js');
    expect(normalizeLang('jsx')).toBe('js');
    expect(normalizeLang('tsx')).toBe('ts');
    expect(normalizeLang('Python')).toBe('python');
    expect(normalizeLang('shell')).toBe('bash');
    expect(normalizeLang('yml')).toBe('yaml');
    expect(normalizeLang('')).toBe('');
  });
});

describe('A2 tokenizeCode 词法切分', () => {
  it('关键字/字符串/数字/注释分类正确', () => {
    const ts = tokenizeCode('const a = 42; // 注释\nlet s = "hi";', 'ts');
    const kinds = new Map(ts.map((x) => [x.text.trim(), x.kind]));
    expect(kinds.get('const')).toBe('keyword');
    expect(kinds.get('let')).toBe('keyword');
    expect(kinds.get('42')).toBe('number');
    expect(kinds.get('"hi"')).toBe('string');
    expect(ts.some((x) => x.kind === 'comment' && x.text.includes('注释'))).toBe(true);
  });

  it('函数名后跟左括号识别为 func', () => {
    const ts = tokenizeCode('function foo() { return bar(1); }', 'js');
    expect(ts.some((x) => x.text === 'foo' && x.kind === 'func')).toBe(true);
    expect(ts.some((x) => x.text === 'bar' && x.kind === 'func')).toBe(true);
    expect(ts.some((x) => x.text === 'return' && x.kind === 'keyword')).toBe(true);
  });

  it('python/bash 的 # 行注释仅在行首识别', () => {
    const ts = tokenizeCode('# 全行注释\nx = 1  # 行尾非注释', 'python');
    expect(ts.some((x) => x.kind === 'comment' && x.text.includes('全行'))).toBe(true);
    expect(ts.some((x) => x.kind === 'comment' && x.text.includes('行尾'))).toBe(false);
  });

  it('相邻同类 token 合并，输出无空片段且可无损还原', () => {
    const src = 'const   a';
    const ts = tokenizeCode(src, 'js');
    expect(ts.filter((x) => x.kind === 'keyword').map((x) => x.text)).toEqual(['const']);
    expect(ts.map((x) => x.text).join('')).toBe(src); // 空格与后随普通标识符同为 plain 合并
    expect(ts.every((x) => x.text.length > 0)).toBe(true);
  });

  it('含 HTML 脚本片段时按纯 token 输出（web 侧用 textNode 重建，零 XSS）', () => {
    const code = '<script>alert("x")</script>';
    const ts = tokenizeCode(code, 'html');
    expect(ts.map((x) => x.text).join('')).toBe(code);
    expect(ts.some((x) => x.kind === 'string' && x.text === '"x"')).toBe(true);
  });

  it('空值不抛错，恒等空数组', () => {
    expect(tokenizeCode('')).toEqual([]);
    expect(tokenizeCode(null as unknown as string)).toEqual([]);
  });
});
