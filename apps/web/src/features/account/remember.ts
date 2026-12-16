const key = "yochacha.rememberMe";

export function lastChoice(): boolean {
  try {
    return localStorage.getItem(key) === "1";
  } catch {
    return false;
  }
}

export function saveChoice(remember: boolean) {
  try {
    localStorage.setItem(key, remember ? "1" : "0");
  } catch {
    // A blocked preference store must not block sign-in.
  }
}
