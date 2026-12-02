import { AuthScreen } from "@features/auth/auth-screen";

// The OAuth request is carried in the URL query string and must be evaluated per request.
export const dynamic = "force-dynamic";
export const revalidate = 0;

export default function AuthorizePage() {
  return <AuthScreen />;
}
