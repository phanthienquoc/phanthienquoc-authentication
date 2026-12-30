import type { Metadata, Viewport } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Đăng nhập · MrCute ID",
  description: "Một tài khoản cho TCE Dashboard và các ứng dụng MrCute.",
  applicationName: "MrCute ID",
};
export const viewport: Viewport = {
  themeColor: "#060f16",
  width: "device-width",
  initialScale: 1,
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="vi">
      <body>{children}</body>
    </html>
  );
}
