import { chromium, type Browser } from "playwright-core";

/**
 * Launch a headless Chromium.
 *
 * - On Vercel (serverless) we use @sparticuz/chromium, a Lambda-optimized build,
 *   driven by playwright-core.
 * - Locally we drive the installed Google Chrome via the "chrome" channel, or a
 *   binary pointed to by CHROME_PATH. This avoids downloading a browser in dev.
 */
export async function launchBrowser(): Promise<Browser> {
  const onVercel = !!process.env.VERCEL || !!process.env.AWS_LAMBDA_FUNCTION_NAME;

  if (onVercel) {
    // Dynamic import so local dev never loads the large serverless asset.
    const chromiumPkg = (await import("@sparticuz/chromium")).default;
    return chromium.launch({
      args: chromiumPkg.args,
      executablePath: await chromiumPkg.executablePath(),
      headless: true,
    });
  }

  const executablePath = process.env.CHROME_PATH;
  return chromium.launch({
    headless: true,
    ...(executablePath ? { executablePath } : { channel: "chrome" }),
  });
}
