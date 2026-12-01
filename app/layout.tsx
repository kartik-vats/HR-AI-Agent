import type { Metadata } from "next";
import Navbar from "./components/navbar";
import { ThemeProvider } from "./components/ThemeProvider";
import { CurrencyProvider } from "./components/CurrencyProvider";
import "./globals.css";

export const metadata: Metadata = {
  title: "InvoiceVerify — AI Invoice Processing & Procurement Intelligence",
  description:
    "Multimodal invoice extraction, currency-aware PO matching, human-in-the-loop review, payment tracking, and financial impact analytics.",
};

const THEME_INIT_SCRIPT = `
(function() {
  try {
    var t = localStorage.getItem('iv_theme');
    if (t === 'dark') document.documentElement.classList.add('dark');
  } catch (e) {}
})();
`;

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
      </head>
      <body className="min-h-screen antialiased">
        <ThemeProvider>
          <CurrencyProvider>
            <Navbar />
            <main className="mx-auto max-w-7xl px-4 py-8 sm:px-6 lg:px-8">
              {children}
            </main>
          </CurrencyProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}
