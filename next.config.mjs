/** @type {import('next').NextConfig} */
const nextConfig = {
  // These packages ship native binaries / large assets and must not be bundled.
  serverExternalPackages: ["cheerio", "playwright-core", "@sparticuz/chromium"],
};

export default nextConfig;
