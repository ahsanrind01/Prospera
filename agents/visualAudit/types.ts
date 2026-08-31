export interface VisualAuditOptions {
  screenshotDir?: string;
  timeoutMs?: number;
  mockDesktopScreenshot?: Buffer | string;
  mockMobileScreenshot?: Buffer | string;
}
