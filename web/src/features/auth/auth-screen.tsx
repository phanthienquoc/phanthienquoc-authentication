"use client";

import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { usePathname } from "next/navigation";
import { useAuthStore } from "@features/auth/auth-store";
import { locales, useLocale } from "@features/auth/i18n";
import { authApi } from "@services/auth-api";

type Mode = "login" | "signup";

const modes: ReadonlyArray<{ value: Mode; label: string }> = [
  { value: "login", label: "Sign in" },
  { value: "signup", label: "Create account" },
];

// Control styles match TCE Dashboard's Button, Input and Segmented components.
const primaryButton =
  "inline-flex min-h-11 w-full items-center justify-center rounded-lg bg-accent px-4 text-base font-semibold text-accent-fg transition-colors hover:bg-accent/90 disabled:cursor-not-allowed disabled:bg-raised disabled:text-muted";
const ghostButton =
  "inline-flex min-h-10 w-full items-center justify-center rounded-lg px-3.5 text-sm font-semibold text-accent transition-colors hover:bg-raised";
const inputClass =
  "h-11 w-full min-w-0 rounded-lg border border-muted/60 bg-bg px-3 text-base text-fg placeholder:text-muted focus-visible:border-accent";
const labelClass = "mb-1.5 block text-xs font-semibold text-muted";

function Segmented<T extends string>({ label, value, options, onChange }: {
  label: string;
  value: T;
  options: ReadonlyArray<{ value: T; label: string }>;
  onChange: (value: T) => void;
}) {
  return (
    <div role="group" aria-label={label} className="grid auto-cols-fr grid-flow-col gap-1 rounded-lg border border-line bg-surface p-0.5">
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={option.value === value}
          onClick={() => onChange(option.value)}
          className={`min-h-9 rounded-md px-2 text-sm font-medium transition-colors ${option.value === value ? "bg-raised text-fg" : "text-muted hover:text-fg"}`}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

function ErrorNote({ children }: { children: ReactNode }) {
  return <p role="alert" className="rounded-xl border border-down/30 bg-down/10 px-4 py-3 text-sm text-down">{children}</p>;
}

export function AuthScreen({ appName, freshSignIn = false }: { appName?: string; freshSignIn?: boolean }) {
  const { locale, setLocale, t: translate } = useLocale();
  // Texts are written for TCE, the primary app. Another app shows its own name instead.
  const t = (text: string) => appName ? translate(text).replace(/TCE( Dashboard)?/g, appName) : translate(text);
  const [mode, setMode] = useState<Mode>("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [mfaCode, setMfaCode] = useState("");
  const [pendingMfa, setPendingMfa] = useState(false);
  const [useRecovery, setUseRecovery] = useState(false);
  const [oauthTransactionId, setOauthTransactionId] = useState<string | null>(null);
  const [oauthStarting, setOauthStarting] = useState(false);
  const oauthHandled = useRef(false);
  const pathname = usePathname();
  const isOAuthFlow = pathname === "/authorize";
  const { accessToken, user, loading, error, signIn, signUp, completeMfa, pendingMfaChallengeToken, cancelMfa, restoreSession, signOut, setError } = useAuthStore();

  useEffect(() => {
    void (freshSignIn ? signOut().catch(() => undefined) : restoreSession());
  }, [freshSignIn, signOut, restoreSession]);

  useEffect(() => {
    if (pathname !== "/authorize") return;
    const params = new URLSearchParams(window.location.search);
    const responseType = params.get("response_type");
    const clientId = params.get("client_id") ?? "";
    const redirectUri = params.get("redirect_uri") ?? "";
    const state = params.get("state") ?? "";
    const codeChallenge = params.get("code_challenge") ?? "";
    const codeChallengeMethod = params.get("code_challenge_method");
    if (responseType !== "code" || !clientId || !redirectUri || !state || !codeChallenge || codeChallengeMethod !== "S256") {
      setError("The sign-in request is incomplete or invalid. Return to TCE and try again.");
      return;
    }
    void authApi.oauthAuthorize({
      clientId, redirectUri, responseType: "code", state, codeChallenge, codeChallengeMethod: "S256",
    }).then(({ transactionId }) => {
      setOauthTransactionId(transactionId);
      oauthHandled.current = false;
    }).catch((cause) => {
      setError(cause instanceof Error ? cause.message : "Unable to start secure sign-in.");
    });
  }, [pathname, setError]);

  useEffect(() => {
    if (!oauthTransactionId || !accessToken || !user || oauthHandled.current) return;
    oauthHandled.current = true;
    setOauthStarting(true);
    void authApi.oauthAuthorizeComplete(oauthTransactionId, accessToken).then((grant) => {
      const callback = new URL(grant.redirectUri);
      callback.searchParams.set("code", grant.code);
      callback.searchParams.set("state", grant.state);
      window.location.replace(callback.toString());
    }).catch(async (cause) => {
      oauthHandled.current = false;
      const message = cause instanceof Error ? cause.message : "Unable to complete secure sign-in.";
      if (message.includes("MFA verification is required")) {
        await signOut().catch(() => undefined);
        setError("Please sign in again and complete MFA to continue to TCE Dashboard.");
        return;
      }
      setError(message);
    }).finally(() => setOauthStarting(false));
  }, [oauthTransactionId, accessToken, user, setError, signOut]);


  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    try {
      if (mode === "signup") {
        await signUp(email, password);
        setMode("login");
        setPassword("");
        return;
      }
      const result = await signIn(email, password);
      if (result === "mfa") {
        // API's MFA-required response contains an opaque, expiring server-issued challenge token; login action below
        // handles the backend's explicit MFA challenge flow.
        setPendingMfa(true);
      }
    } catch {
      // Error state is surfaced by Zustand.
    }
  }

  async function onMfaSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    try {
      if (!pendingMfaChallengeToken) throw new Error("MFA challenge context is missing. Please sign in again.");
      await completeMfa(pendingMfaChallengeToken, mfaCode, useRecovery);
      setPendingMfa(false);
    } catch {
      // Error state is surfaced by Zustand.
    }
  }

  const signedIn = Boolean(accessToken && user);
  const busy = loading || oauthStarting;

  return (
    <main className="grid min-h-dvh place-items-center px-4 py-8">
      <div className="w-full max-w-sm">
        <header className="mb-4 flex items-center justify-between gap-3">
          <p className="text-lg font-bold tracking-tight">{t("TCE")}</p>
          <div className="w-48">
            <Segmented label={t("Language")} value={locale} options={locales} onChange={setLocale} />
          </div>
        </header>

        <section className="rounded-xl border border-line bg-surface p-5">
          {signedIn && user ? (
            <>
              <h1 className="text-xl font-semibold">{t(oauthTransactionId ? "Completing secure sign-in" : "You’re signed in")}</h1>
              {oauthTransactionId && !error && <p className="mt-2 text-sm text-muted">{t("Returning you to TCE Dashboard.")}</p>}
              <div className="mt-4 border-t border-line pt-4">
                <p className="text-xs font-medium text-muted">{t("Signed in as")}</p>
                <p className="mt-1 break-all text-base font-semibold">{user.email}</p>
                <p className="mt-1 text-sm text-muted">{user.role} · {t(user.mfaEnabled ? "Two-step verification is on" : "Two-step verification is off")}</p>
              </div>
              <div className="mt-5 grid gap-3">
                {error && <ErrorNote>{t(error)}</ErrorNote>}
                {oauthTransactionId && error && (
                  <button type="button" onClick={() => window.location.reload()} className={primaryButton}>{t("Restart secure sign-in")}</button>
                )}
                <button type="button" onClick={() => void signOut()} disabled={loading} className={ghostButton}>{t("Sign out")}</button>
              </div>
            </>
          ) : pendingMfa ? (
            <>
              <h1 className="text-xl font-semibold">{t("Verify it’s you")}</h1>
              <p className="mt-2 text-sm text-muted">{t(useRecovery ? "Enter one of your recovery codes." : "Enter the code from your authenticator app.")}</p>
              <form className="mt-5 grid gap-4" onSubmit={onMfaSubmit}>
                <div>
                  <label htmlFor="mfa-code" className={labelClass}>{t(useRecovery ? "Recovery code" : "Authenticator code")}</label>
                  <input id="mfa-code" required value={mfaCode} onChange={(e) => setMfaCode(e.target.value)} inputMode={useRecovery ? "text" : "numeric"} autoComplete="one-time-code" className={inputClass} />
                </div>
                {error && <ErrorNote>{t(error)}</ErrorNote>}
                <button type="submit" disabled={loading} className={primaryButton}>{t(loading ? "Verifying…" : "Verify and sign in")}</button>
                <div className="grid gap-1">
                  <button type="button" onClick={() => { setUseRecovery((v) => !v); setMfaCode(""); }} className={ghostButton}>{t(useRecovery ? "Use authenticator code" : "Use recovery code instead")}</button>
                  <button type="button" onClick={() => { setPendingMfa(false); setMfaCode(""); cancelMfa(); setError(null); }} className={ghostButton}>{t("Back to sign in")}</button>
                </div>
              </form>
            </>
          ) : (
            <>
              <h1 className="text-xl font-semibold">{t(mode === "signup" ? "Create your account" : isOAuthFlow ? "Sign in to TCE Dashboard" : "Welcome back")}</h1>
              <p className="mt-2 text-sm text-muted">{t(mode === "login" ? "Enter your email and password to continue." : "Use a valid email and a password of at least 12 characters.")}</p>
              <div className="mt-5">
                <Segmented
                  label="MrCute ID"
                  value={mode}
                  options={modes.map((option) => ({ ...option, label: t(option.label) }))}
                  onChange={(next) => { setMode(next); setError(null); }}
                />
              </div>
              <form className="mt-5 grid gap-4" onSubmit={onSubmit}>
                <div>
                  <label htmlFor="email" className={labelClass}>{t("Email")}</label>
                  <input id="email" type="email" autoComplete="email" required maxLength={320} value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" className={inputClass} />
                </div>
                <div>
                  <label htmlFor="password" className={labelClass}>{t("Password")}</label>
                  <div className="relative">
                    <input id="password" type={showPassword ? "text" : "password"} autoComplete={mode === "login" ? "current-password" : "new-password"} required minLength={mode === "signup" ? 12 : 1} maxLength={128} value={password} onChange={(e) => setPassword(e.target.value)} placeholder={mode === "signup" ? t("At least 12 characters") : undefined} className={`${inputClass} pr-16`} />
                    <button type="button" aria-label={t(showPassword ? "Hide password" : "Show password")} onClick={() => setShowPassword((v) => !v)} className="absolute inset-y-0 right-0 rounded-lg px-3 text-sm font-medium text-accent">{t(showPassword ? "Hide" : "Show")}</button>
                  </div>
                </div>
                {error && <ErrorNote>{t(error)}</ErrorNote>}
                <button type="submit" disabled={busy} className={primaryButton}>{t(busy ? "Please wait…" : mode === "login" ? "Sign in" : "Create account")}</button>
              </form>
            </>
          )}
        </section>
        <p className="mt-4 text-center text-xs text-muted">{t("Secured by MrCute ID")}</p>
      </div>
    </main>
  );
}
