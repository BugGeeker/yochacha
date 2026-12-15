import { translate as t } from "../../locale";

import type { ProbeResult } from "../media/distribution";

export function probeMessage({ message, label, http, hint }: ProbeResult) {
  let text = t(message);
  if (label) text += " · " + t(label);
  if (http !== undefined) text += " HTTP " + http;
  if (hint) text += " · " + t(hint);
  return text;
}
