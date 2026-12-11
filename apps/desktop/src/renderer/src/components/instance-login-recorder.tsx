import { useEffect } from "react";
import { useAuthStore } from "@multica/core/auth";

/**
 * Mirrors the signed-in account into the shared instance registry.
 *
 * The picker labels servers by their account, but each instance's token lives
 * in its own Chromium profile, which another process cannot read. Recording
 * the label here — where the account is already in memory — is what lets the
 * picker show "alice@example.com" instead of a bare host.
 *
 * Renders nothing; failure is not worth surfacing (the label merely stays as
 * the address).
 */
export function InstanceLoginRecorder() {
  const userId = useAuthStore((state) => state.user?.id);
  const email = useAuthStore((state) => state.user?.email);
  const name = useAuthStore((state) => state.user?.name);

  useEffect(() => {
    if (!userId) return;
    const api = window.desktopAPI.instances;
    if (!api) return;
    void api
      .recordLogin({ email: email ?? null, name: name ?? null })
      .catch(() => {});
  }, [userId, email, name]);

  return null;
}
