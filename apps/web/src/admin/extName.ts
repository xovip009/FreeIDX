/**
 * manifest.name 取词：当前语言 → zh-cn → 任一可用 → 目录名。
 * P3 优化：原先定义在 ExtensionPage.tsx，被 ExtensionEditPage 静态 import ——
 * 详情页 chunk 因此把整个扩展列表页模块（含列表 UI）一并拉入，属跨页静态耦合。
 * 抽到独立小模块后，两页只共享这一个纯函数，各自 chunk 保持独立。
 */
export function extName(name: Record<string, string>, lang: string, id: string): string {
  return name[lang] ?? name['zh-cn'] ?? Object.values(name)[0] ?? id;
}
