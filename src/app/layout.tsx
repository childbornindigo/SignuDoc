import type { Metadata } from "next";
import { Plus_Jakarta_Sans } from "next/font/google";

import { TooltipProvider } from "@/components/ui/tooltip";

import "./globals.css";
import { notoSansThai } from "./fonts";

const plusJakartaSans = Plus_Jakarta_Sans({
  display: "swap",
  subsets: ["latin"],
  variable: "--font-ui",
  weight: ["400", "500", "600", "700", "800"],
});

export const metadata: Metadata = {
  title: "SignuDoc",
  description:
    "Free e-signature software for small businesses. Upload, send, sign — no enterprise circus required.",
  icons: {
    icon: [
      { url: "/icon.png?v=1217", type: "image/png", sizes: "512x512" },
      { url: "/favicon-64.png?v=1217", type: "image/png", sizes: "64x64" },
      { url: "/favicon.ico?v=1217", sizes: "any" },
    ],
    apple: "/apple-icon.png?v=1217",
    shortcut: "/favicon.ico?v=1217",
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body
        className={`${plusJakartaSans.variable} ${notoSansThai.variable} antialiased`}
      >
        <TooltipProvider>{children}</TooltipProvider>
      </body>
    </html>
  );
}
