/**
 * 版块名称 → 内置图标名的确定性映射（纯函数，前后端共用）。
 * 仅用于「未上传自定义图标」时的回退；上传的 iconUrl 始终优先。
 * 规则按语义优先级排列，先命中者生效；名称来自当前界面语言，故同时支持中英文关键词。
 */

export type ForumIconName =
  | 'gamepad'
  | 'code'
  | 'atom'
  | 'help_circle'
  | 'star'
  | 'chat_bubbles'
  | 'crown'
  | 'megaphone'
  | 'image'
  | 'cart'
  | 'book'
  | 'trophy'
  | 'folder';

const RULES: ReadonlyArray<readonly [RegExp, ForumIconName]> = [
  [/游戏|电竞|\bgame\b|gaming/i, 'gamepad'],
  [/软件|工具|插件|下载|开源|代码|编程|资源站|\bsoft(ware)?\b|\btool\b|\bcode\b/i, 'code'],
  [/科学|科技|技术|数码|智能|\bAI\b|science|tech/i, 'atom'],
  [/求助|问答|问题|帮助|\bhelp\b|\bsupport\b|\bQ\s*&\s*A\b/i, 'help_circle'],
  [/经验|教程|分享|知识|学习|攻略|guide|tutorial|share/i, 'star'],
  [/闲聊|灌水|讨论|生活|聊天|\bchat\b|\btalk\b/i, 'chat_bubbles'],
  [/会员|贵宾|VIP/i, 'crown'],
  [/站长|公告|新闻|活动|管理|admin|news/i, 'megaphone'],
  [/图片|摄影|影音|视频|photo|image|video/i, 'image'],
  [/交易|购物|市场|商品|shop|market/i, 'cart'],
  [/文学|阅读|小说|书本|\bbook\b|\bread\b/i, 'book'],
  [/竞赛|比赛|赛事|event|contest/i, 'trophy'],
];

/** 按版块名推断内置图标；无匹配或名称为空时返回 folder。 */
export function forumIconOf(name: string | null | undefined): ForumIconName {
  const s = String(name ?? '').trim();
  if (!s) return 'folder';
  return RULES.find(([re]) => re.test(s))?.[1] ?? 'folder';
}
