/** 形だけで判定できる秘密情報。値は返さず、種類だけを伝える */
const SECRET_PATTERNS: readonly (readonly [string, RegExp])[] = [
  ["秘密鍵", /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----/],
  ["GitHub のトークン", /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{40,})/],
  ["GitHub のトークン", /\bghs_\d+_eyJ[A-Za-z0-9_-]{20,}/],
  ["GitLab のトークン", /\bglpat-[A-Za-z0-9_-]{20,}/],
  ["AWS のアクセスキー", /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/],
  ["Google の API キー", /\bAIza[0-9A-Za-z_-]{35}/],
  ["API キー", /\bsk-(?:[A-Za-z]+-)*[A-Za-z0-9_-]{32,}/],
  ["Slack のトークン", /\bxox[abeoprs]-[0-9A-Za-z-]{20,}/],
  ["npm のトークン", /\bnpm_[A-Za-z0-9]{36}\b/],
  [
    "Webhook の URL",
    /https:\/\/(?:hooks\.slack\.com\/services|(?:\w+\.)?discord(?:app)?\.com\/api\/webhooks)\/[\w/-]{20,}/,
  ],
  ["認証情報付きの URL", /\bhttps?:\/\/[^\s/:@"'`<>{}$]+:[^\s/@"'`<>{}$]{8,}@/],
];

export function detectSecretContent(text: string): string | undefined {
  return SECRET_PATTERNS.find(([, pattern]) => pattern.test(text))?.[0];
}
