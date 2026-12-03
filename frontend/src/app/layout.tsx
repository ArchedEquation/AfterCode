import type { Metadata } from "next";
import { Geist, Geist_Mono, Instrument_Serif } from "next/font/google";

import { Atmosphere } from "@/components/Atmosphere";

import "./globals.css";

const body = Geist({ variable: "--font-body", subsets: ["latin"] });
const code = Geist_Mono({ variable: "--font-code", subsets: ["latin"] });
const editorial = Instrument_Serif({
  variable: "--font-editorial",
  subsets: ["latin"],
  weight: "400",
  style: ["normal", "italic"],
});

export const metadata: Metadata = {
  title: "Aftercode — digital archaeology for abandoned software",
  description:
    "Some software disappears. Its history shouldn't. Aftercode reconstructs the memory of abandoned repositories from the evidence they left behind.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${body.variable} ${code.variable} ${editorial.variable} h-full antialiased`}>
      <body className="relative min-h-full">
        <Atmosphere />
        <div className="relative z-10 min-h-screen">{children}</div>
      </body>
    </html>
  );
}
