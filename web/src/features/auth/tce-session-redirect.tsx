"use client";

import { useEffect } from "react";
import { useAuthStore } from "@features/auth/auth-store";

/**
 * The Auth landing page can also be opened directly, outside an OAuth request.
 * Once that standalone sign-in is complete, restart TCE's login entry point so
 * TCE creates a fresh state + PKCE transaction. Never send an access token or
 * skip the registered OAuth callback.
 */
export function TceSessionRedirect() {
  const accessToken = useAuthStore((state) => state.accessToken);
  const user = useAuthStore((state) => state.user);

  useEffect(() => {
    if (!accessToken || !user) return;
    window.location.replace("https://tce.mrcute.space/login");
  }, [accessToken, user]);

  return null;
}
