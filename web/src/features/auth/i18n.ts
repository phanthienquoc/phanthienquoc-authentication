"use client";

import { useCallback, useEffect } from "react";
import { create } from "zustand";
import { persist } from "zustand/middleware";

export type Locale = "vi" | "en";
export const locales: ReadonlyArray<{ value: Locale; label: string }> = [
  { value: "vi", label: "Tiếng Việt" },
  { value: "en", label: "English" },
];

/** The key is the English text, API messages included, so a missing translation still reads well. */
const vi: Record<string, string> = {
  Language: "Ngôn ngữ",
  "Sign in": "Đăng nhập",
  "Create account": "Tạo tài khoản",
  "Sign in to TCE Dashboard": "Đăng nhập TCE Dashboard",
  "Welcome back": "Chào mừng trở lại",
  "Create your account": "Tạo tài khoản của bạn",
  "Enter your email and password to continue.": "Nhập email và mật khẩu để tiếp tục.",
  "Use a valid email and a password of at least 12 characters.":
    "Dùng email hợp lệ và mật khẩu từ 12 ký tự trở lên.",
  Email: "Email",
  Password: "Mật khẩu",
  Show: "Hiện",
  Hide: "Ẩn",
  "Show password": "Hiện mật khẩu",
  "Hide password": "Ẩn mật khẩu",
  "At least 12 characters": "Từ 12 ký tự trở lên",
  "Please wait…": "Đang xử lý…",
  "Verify it’s you": "Xác minh danh tính",
  "Enter the code from your authenticator app.": "Nhập mã trong ứng dụng xác thực.",
  "Enter one of your recovery codes.": "Nhập một mã khôi phục của bạn.",
  "Authenticator code": "Mã xác thực",
  "Recovery code": "Mã khôi phục",
  "Verifying…": "Đang xác minh…",
  "Verify and sign in": "Xác minh và đăng nhập",
  "Use authenticator code": "Dùng mã xác thực",
  "Use recovery code instead": "Dùng mã khôi phục",
  "Back to sign in": "Quay lại đăng nhập",
  "Completing secure sign-in": "Đang hoàn tất đăng nhập",
  "Returning you to TCE Dashboard.": "Đang đưa bạn trở lại TCE Dashboard.",
  "You’re signed in": "Bạn đã đăng nhập",
  "Signed in as": "Tài khoản",
  "Two-step verification is on": "Đã bật xác thực hai bước",
  "Two-step verification is off": "Chưa bật xác thực hai bước",
  "Restart secure sign-in": "Đăng nhập lại từ đầu",
  "Sign out": "Đăng xuất",
  "Secured by MrCute ID": "Bảo mật bởi MrCute ID",

  "Invalid credentials": "Email hoặc mật khẩu không đúng.",
  "Invalid MFA code": "Mã xác thực không đúng.",
  "Invalid or expired MFA challenge": "Phiên xác minh đã hết hạn. Hãy đăng nhập lại.",
  "Invalid or expired MFA challenge or recovery code":
    "Mã khôi phục không đúng hoặc phiên xác minh đã hết hạn.",
  "Unable to create account with these details": "Không tạo được tài khoản với thông tin này.",
  "Account creation unavailable": "Hiện chưa tạo được tài khoản.",
  "Authentication unavailable": "Dịch vụ đăng nhập đang gián đoạn.",
  "Authentication persistence unavailable": "Dịch vụ đăng nhập đang gián đoạn.",
  "Authorization request expired or already completed":
    "Yêu cầu đăng nhập đã hết hạn hoặc đã được dùng.",
  "OAuth client or redirect URI is not registered": "Ứng dụng này chưa được đăng ký với MrCute ID.",
  "Unable to create authorization request": "Không tạo được yêu cầu đăng nhập.",
  "The sign-in request is incomplete or invalid. Return to TCE and try again.":
    "Yêu cầu đăng nhập thiếu thông tin hoặc không hợp lệ. Hãy quay lại TCE và thử lại.",
  "Unable to start secure sign-in.": "Không bắt đầu đăng nhập được.",
  "Unable to complete secure sign-in.": "Không hoàn tất đăng nhập được.",
  "Please sign in again and complete MFA to continue to TCE Dashboard.":
    "Hãy đăng nhập lại và xác minh hai bước để vào TCE Dashboard.",
  "MFA challenge context is missing. Please sign in again.":
    "Không tìm thấy phiên xác minh. Hãy đăng nhập lại.",
  "The auth service did not return an access token.": "Dịch vụ đăng nhập không trả về phiên hợp lệ.",
  "Could not sign in.": "Không đăng nhập được.",
  "Could not create account.": "Không tạo được tài khoản.",
  "Could not verify the code.": "Không xác minh được mã.",
  "Could not sign out.": "Không đăng xuất được.",
  "Failed to fetch": "Không kết nối được máy chủ. Hãy kiểm tra mạng và thử lại.",
  "Load failed": "Không kết nối được máy chủ. Hãy kiểm tra mạng và thử lại.",
};

type LocaleState = { locale: Locale; setLocale: (locale: Locale) => void };

/** Vietnamese first, as in TCE. Hydrated after mount so the first paint matches the server. */
const useLocaleStore = create<LocaleState>()(
  persist((set) => ({ locale: "vi", setLocale: (locale) => set({ locale }) }), {
    name: "mrcute-locale",
    version: 1,
    skipHydration: true,
    merge: (stored, current) => ({
      ...current,
      locale: (stored as Partial<LocaleState> | undefined)?.locale === "en" ? "en" : "vi",
    }),
  }),
);

export function useLocale() {
  const { locale, setLocale } = useLocaleStore();
  useEffect(() => void useLocaleStore.persist.rehydrate(), []);
  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);
  const t = useCallback(
    (text: string) => (locale === "vi" && Object.hasOwn(vi, text) ? vi[text] : text),
    [locale],
  );
  return { locale, setLocale, t };
}
