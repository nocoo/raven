import type { Metadata, Viewport } from "next";
import { Inter, DM_Sans } from "next/font/google";
import Script from "next/script";
import "./globals.css";
import { AppProviders } from "@/components/providers";
import { AppShell } from "@/components/layout/app-shell";

export const dynamic = "force-dynamic";

const inter = Inter({
  variable: "--font-inter",
  subsets: ["latin"],
});

const dmSans = DM_Sans({
  variable: "--font-dm-sans",
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"],
});

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f2f2f2" },
    { media: "(prefers-color-scheme: dark)", color: "#131313" },
  ],
};

const HEXLY_ICON_BASE = "https://hexly.ai/api/projects/nocoo/raven";

export const metadata: Metadata = {
  metadataBase: new URL(process.env.NEXTAUTH_URL || "http://localhost:7023"),
  title: {
    default: "raven - Copilot Proxy Dashboard",
    template: "%s - raven",
  },
  description: "GitHub Copilot proxy dashboard",
  icons: {
    icon: [
      { url: `${HEXLY_ICON_BASE}/favicon.ico`, sizes: "any" },
      { url: `${HEXLY_ICON_BASE}/favicon-32.png`, sizes: "32x32", type: "image/png" },
    ],
    apple: [
      { url: `${HEXLY_ICON_BASE}/apple-touch-icon.png`, sizes: "180x180", type: "image/png" },
    ],
  },
  other: {
    "apple-mobile-web-app-title": "Raven",
  },
  openGraph: {
    title: "raven - Copilot Proxy Dashboard",
    description: "GitHub Copilot proxy dashboard",
    type: "website",
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        {/* Blocking script: apply dark class before first paint to prevent FOUC */}
        <Script
          id="theme-init"
          strategy="beforeInteractive"
          dangerouslySetInnerHTML={{
            __html: `(function(){try{var s=localStorage.getItem("theme");var d=window.matchMedia("(prefers-color-scheme:dark)").matches;var isDark=s==="dark"||(s!=="light"&&d);var root=document.documentElement;root.classList.toggle("dark",isDark);root.classList.toggle("light",!isDark);root.dataset.mode=isDark?"dark":"light"}catch(e){}})()`,
          }}
        />
      </head>
      <body className={`${inter.variable} ${dmSans.variable} antialiased`}>
        <AppProviders>
          <AppShell>{children}</AppShell>
        </AppProviders>
      </body>
    </html>
  );
}
