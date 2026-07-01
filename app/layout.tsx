import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "SEO Issue Scanner",
  description:
    "Crawl any site and surface SEO issues — missing titles, meta descriptions, heading structure, alt text, canonicals, robots, sitemap and more.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
