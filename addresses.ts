import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";

/** A top-level conversation, including an unused fork through which another may inherit a step. */
type Lineage = {
	conversation: ConversationKey;
	first?: number;
	left?: { conversation: ConversationKey; after: number };
};
/** Number only written branches, by first entry (not creation, display order or last use). */
export function addresses(lines: readonly Lineage[]) {
	const byKey = new Map(lines.map((line) => [line.conversation, line]));
	const counts = new Map<ConversationKey | undefined, number>();
	const result = new Map<ConversationKey, { address: string; parent?: ConversationKey; color: number }>();
	for (const line of lines.filter((l) => l.first !== undefined).sort((a, b) => a.first! - b.first!)) {
		// A fork can name an ancestor's step inherited through several intervening lines.
		let owner = line.left && byKey.get(line.left.conversation);
		while (owner?.left && line.left!.after <= owner.left.after) owner = byKey.get(owner.left.conversation);
		const parent = owner?.conversation;
		const n = (counts.get(parent) ?? 0) + 1;
		counts.set(parent, n);
		const prefix = parent && result.get(parent)?.address;
		if (line.left && !prefix) throw new Error("Missing branch ancestor");
		result.set(line.conversation, {
			address: prefix ? `${prefix}.${n}` : String(n),
			...(parent ? { parent } : {}),
			color: result.size % 6,
		});
	}
	return result;
}

/** First words for an unnamed edit, leaving room for the ellipsis even in a single long URL. */
export function openingWords(text: string) {
	const words = text.replace(/\s+/g, " ").trim();
	if (words.length <= 60) return words;
	const at = words.lastIndexOf(" ", 59);
	return `${at > 0 ? words.slice(0, at) : words.slice(0, 59).replace(/[\uD800-\uDBFF]$/, "")}…`;
}
