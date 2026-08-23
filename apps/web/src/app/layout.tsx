import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Codex Trajectory",
  description: "A local, streaming trajectory viewer for Codex rollout files.",
  authors: [{ name: "Yathousen", url: "https://github.com/Yathousen" }],
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" className="dark">
      <body>{children}</body>
    </html>
  );
}
