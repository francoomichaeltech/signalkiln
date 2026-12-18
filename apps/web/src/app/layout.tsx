import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import Footer from "@/components/Footer";
import Header from "@/components/Header";
import { THEME_BOOT_SCRIPT } from "@/lib/theme";
import "./tokens.css";

const geistSans = Geist({ subsets: ["latin"], variable: "--font-geist-sans" });
const geistMono = Geist_Mono({ subsets: ["latin"], variable: "--font-geist-mono" });

const SITE_URL = process.env.NEXT_PUBLIC_SITE_URL ?? "https://signalkiln.vercel.app";

const SITE_DESCRIPTION =
  "Verifies claims in GitHub issues and pull requests against the repository and posts one Evidence Card.";

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: {
    default: "SignalKiln: evidence for every issue and pull request",
    template: "%s · SignalKiln",
  },
  description: SITE_DESCRIPTION,
  alternates: { canonical: "/" },
  openGraph: {
    title: "SignalKiln: evidence for every issue and pull request",
    description: SITE_DESCRIPTION,
    siteName: "SignalKiln",
    type: "website",
  },
  icons: {
    icon: [
      { url: "/icon.svg", type: "image/svg+xml" },
      { url: "/favicon-32.png", sizes: "32x32", type: "image/png" },
    ],
    apple: [{ url: "/favicon-180.png", sizes: "180x180", type: "image/png" }],
  },
};

export default function RootLayout({ children }: { readonly children: React.ReactNode }) {
  return (
    <html
      lang="en"
      className={`${geistSans.variable} ${geistMono.variable}`}
      suppressHydrationWarning
    >
      <head>
        {/* Inline and synchronous, so data-theme is set before first paint. */}
        {/* biome-ignore lint/security/noDangerouslySetInnerHtml: the boot script is a constant with no user input. */}
        <script id="theme-boot" dangerouslySetInnerHTML={{ __html: THEME_BOOT_SCRIPT }} />
      </head>
      <body>
        <a className="skipLink" href="#content">
          Skip to content
        </a>
        {/* One continuous frame: header, sections and footer share its guides. */}
        <div className="frame">
          <Header />
          <main id="content">{children}</main>
          <Footer />
        </div>
      </body>
    </html>
  );
}
