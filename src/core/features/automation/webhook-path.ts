/** Only the exact delivery POST bypasses the native session gate. */
export function isAutomationWebhook(method: string, path: string) {
  return method === "POST" && /^\/api\/automation\/webhooks\/[0-9A-HJKMNP-TV-Z]{26}$/.test(path);
}
