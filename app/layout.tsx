import type { Metadata } from "next";
import { GeistSans } from "geist/font/sans";
import { GeistMono } from "geist/font/mono";
import "./globals.css";
import "@rainbow-me/rainbowkit/styles.css";
import Providers from "./providers";

export const metadata: Metadata = {
  metadataBase: new URL("https://www.ghostprotocol.cc"),
  title: "GHOST_PROTOCOL",
  description:
    "Pre-flight x402 payment safety radar, pre-signing guard SDK, read-only MCP server, and ERC-8183 escrow on Base Mainnet.",
  verification: {
    google: "g2DV4H7YZGdI41STRh-HdEC6MaQTDBqTQV_u30h3D8o",
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className={`${GeistSans.variable} ${GeistMono.variable}`}>
      <head>
        <meta name="base:app_id" content="69b6261768ed07045acf8f00" />
      </head>
      <body className="antialiased">
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
