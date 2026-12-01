import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  serverExternalPackages: [
    "@napi-rs/canvas",
    "tesseract.js",
    "pdfjs-dist",
    "mammoth",
    "xlsx",
    "sharp",
  ],
};

export default nextConfig;
