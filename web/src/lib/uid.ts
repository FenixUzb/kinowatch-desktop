// crypto.randomUUID exists only on https and localhost; a phone opens this app
// over plain http on the home network.
export function uid(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}
