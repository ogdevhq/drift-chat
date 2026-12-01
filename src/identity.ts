/** Fixture participants' IDs; a live alias never collides with them. */
export const fixtureIds = ["A19F", "B284", "E603", "F91D", "C508"];
const storageKey = "drift.alias";
export const aliasPattern = /^[0-9A-F]{4}$/;

export function randomAlias(taken: string[] = fixtureIds) {
  for (;;) {
    const bytes = crypto.getRandomValues(new Uint8Array(2));
    const id = [...bytes]
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("")
      .toUpperCase();
    if (!taken.includes(id)) return id;
  }
}

/**
 * A per-tab anonymous alias. sessionStorage keeps it across a refresh while
 * giving every tab its own identity, which cross-tab rooms need.
 */
export function sessionAlias(): string {
  try {
    const saved = sessionStorage.getItem(storageKey);
    if (saved && aliasPattern.test(saved) && !fixtureIds.includes(saved))
      return saved;
    const id = randomAlias();
    sessionStorage.setItem(storageKey, id);
    return id;
  } catch {
    return randomAlias();
  }
}

const colors = ["lime", "peach", "lavender", "blue", "pink", "teal"];
/** Stable avatar color for any alias, including live peers that are not fixtures. */
export function colorFor(id: string) {
  let hash = 0;
  for (const ch of id) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return colors[hash % colors.length];
}
