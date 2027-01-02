import { AuthScreen } from "@features/auth/auth-screen";

// The OAuth request is carried in the URL query string and must be evaluated per request.
export const dynamic = "force-dynamic";
export const revalidate = 0;

/** Names shown while signing in to an app other than TCE. The API decides which clients are registered. */
const appNames = new Map([["doc-truyen", "Đọc Truyện"]]);

export default async function AuthorizePage({ searchParams }: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { client_id: clientId, prompt } = await searchParams;
  // prompt=login (OpenID Connect) asks for the sign-in form even when a session exists, to switch accounts.
  return <AuthScreen appName={appNames.get(String(clientId))} freshSignIn={prompt === "login"} />;
}
