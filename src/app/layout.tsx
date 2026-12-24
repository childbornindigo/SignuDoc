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
  title: "Indigo",
  description:
    "Review and sign documents from Indigo.",
  icons: {
    icon: [
      { url: "/icon.png?v=indigo1", type: "image/png", sizes: "512x512" },
      { url: "/favicon-64.png?v=indigo1", type: "image/png", sizes: "64x64" },
      { url: "/favicon.ico?v=indigo1", sizes: "any" },
    ],
    apple: "/apple-icon.png?v=indigo1",
    shortcut: "/favicon.ico?v=indigo1",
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
