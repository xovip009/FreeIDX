/** 代码块高亮编辑态排除：选择器语义回归（防止改漏导致发帖页再次卡死） */
import { describe, it, expect } from 'vitest';
import { CODE_EDITOR_SELECTOR, CODE_EDITOR_TOKENS } from '@freeidx/shared';

describe('CODE_EDITOR_SELECTOR 编辑态排除', () => {
  it('覆盖全部编辑态特征 token', () => {
    for (const token of CODE_EDITOR_TOKENS) {
      expect(CODE_EDITOR_SELECTOR).toContain(token);
    }
  });

  it('每个 token 都是合法选择器片段（属性带方括号 / class 带点）', () => {
    expect(CODE_EDITOR_SELECTOR).toContain('[data-code-editor]');
    expect(CODE_EDITOR_SELECTOR).toContain('[contenteditable="true"]');
    expect(CODE_EDITOR_SELECTOR).toContain('.ProseMirror');
    expect(CODE_EDITOR_SELECTOR).toContain('.tiptap');
  });

  it('不误伤正文代码块常用 class（post-body 不在排除名单）', () => {
    expect(CODE_EDITOR_SELECTOR).not.toContain('post-body');
    expect(CODE_EDITOR_SELECTOR).not.toContain('code-block-wrap');
  });
});
