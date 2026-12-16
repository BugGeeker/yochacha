// Serialize responses that set the session cookie, including across tabs where
// Web Locks are available. HTTP clients still have the server's session ID check.
export async function withSessionCookie<T>(run: () => Promise<T>): Promise<T> {
  let started = false;
  try {
    if (typeof navigator !== "undefined" && navigator.locks) {
      return await navigator.locks.request("yochacha-session", () => {
        started = true;
        return run();
      });
    }
  } catch (error) {
    // Storage restrictions may deny Web Locks. Never repeat a submitted login.
    if (
      started ||
      !(error instanceof DOMException && error.name === "SecurityError")
    )
      throw error;
  }
  return run();
}
