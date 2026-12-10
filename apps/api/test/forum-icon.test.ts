/** 版块名称 → 图标映射（shared 纯函数）：中英文关键词、优先级、空值回退 */
import { describe, expect, it } from 'vitest';
import { forumIconOf } from '@freeidx/shared';

describe('forumIconOf（版块名称自动图标）', () => {
  it('按常见中文版块名匹配语义图标', () => {
    expect(forumIconOf('软件分享')).toBe('code');
    expect(forumIconOf('游戏天地')).toBe('gamepad');
    expect(forumIconOf('经验分享')).toBe('star');
    expect(forumIconOf('科学技术')).toBe('atom');
    expect(forumIconOf('网友求助')).toBe('help_circle');
    expect(forumIconOf('闲聊讨论')).toBe('chat_bubbles');
    expect(forumIconOf('会员社区')).toBe('crown');
    expect(forumIconOf('站长公告')).toBe('megaphone');
  });

  it('支持英文名称与空值回退', () => {
    expect(forumIconOf('Game Talk')).toBe('gamepad');
    expect(forumIconOf('Software Tools')).toBe('code');
    expect(forumIconOf('Help & Support')).toBe('help_circle');
    expect(forumIconOf('')).toBe('folder');
    expect(forumIconOf(null)).toBe('folder');
    expect(forumIconOf('未分类')).toBe('folder');
  });

  it('先命中优先规则：游戏软件 → 游戏手柄', () => {
    expect(forumIconOf('游戏软件')).toBe('gamepad');
  });
});
