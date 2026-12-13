import type { Language } from 'cortico/core/language.ts';

const TEXT = {
  zh: { label: 'WorkBuddy 任务桥', panel: 'WorkBuddy 任务桥', hook: 'Hook 与任务' },
  en: { label: 'WorkBuddy task bridge', panel: 'WorkBuddy task bridge', hook: 'Hook and tasks' },
} as const;

export function bridgeText(language?: Language) {
  return language === 'en' ? TEXT.en : TEXT.zh;
}

export type BridgeText = ReturnType<typeof bridgeText>;
