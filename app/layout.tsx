import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Polysmart",
  description: "Read-only Polymarket smart-money tracker and backtester.",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
