// A note appears once, at its first writing in this session. A revision never moves it between chapters.
import type { SessionId } from "@earendil-works/pi-roam/v1";
import type { Directory } from "./access.ts";
import { chapters } from "./chapters.ts";
import type { Stretch } from "./contract.ts";
import type { Book, Row, Version } from "./store.ts";

/** Membership is local to the writing session; interleaved branches can have overlapping ranges. */
export function contains(path: Stretch[], v: Pick<Version, "conversation" | "entry">) {
	return path.some(
		(s) => s.conversation === v.conversation && s.first <= v.entry && (s.last === undefined || v.entry <= s.last),
	);
}
/** An invisible or archived closing note must not supply a title or a number. */
export function branches(book: Book, session: SessionId, rows: Row[], places: Directory) {
	// A result described from a different branch still belongs to the branch described.
	const index = chapters(book, places, session);
	if (index.length) {
		const groups = new Map<string, Row[]>();
		for (const note of rows) {
			const origin =
				index.find((b) => b.result?.note === `n${note.id}`)?.conversation ??
				book.versions(note).findLast((v) => v.source === session)?.conversation ??
				"";
			const group = groups.get(origin) ?? [];
			group.push(note);
			groups.set(origin, group);
		}
		const out: { note: Row; branch?: string; identity?: string }[] = [];
		for (const b of index) {
			const group = groups.get(b.conversation) ?? [];
			groups.delete(b.conversation);
			group.sort((a, c) => Number(`n${c.id}` === b.result?.note) - Number(`n${a.id}` === b.result?.note));
			for (const [i, note] of group.entries())
				out.push({
					note,
					identity: b.address,
					branch: i
						? ""
						: `${b.address} ${b.name}${b.after ? ` · from step ${b.after}` : b.from ? ` · fresh from ${b.from}` : ""}`,
				});
		}
		for (const group of groups.values()) for (const note of group) out.push({ note });
		return out;
	}
	// Sessions asleep since before branch indexing still have their original move-based grouping.
	const moves = book.moves(session);
	const current = moves[0]?.shown;
	const marked = moves.filter((m) => m.kind !== "show");
	const groups = new Map<(typeof moves)[number], { note: Row; at: Version }[]>();
	const result: { note: Row; branch?: string; identity?: string }[] = [];
	for (const note of rows) {
		const at = current && book.versions(note).findLast((v) => v.source === session);
		// Switching away and back changes presence, not the name of a chapter already closed. If the report of the move
		// that left a note was lost, the newest one stands for it.
		const move =
			at &&
			!contains(current!, at) &&
			(marked.find((m) => contains(m.left, at)) ?? moves.find((m) => contains(m.left, at)) ?? moves[0]);
		if (!move || !at) {
			result.push({ note });
			continue;
		}
		const group = groups.get(move) ?? [];
		group.push({ note, at });
		groups.set(move, group);
	}
	for (const move of moves) {
		const group = groups.get(move);
		if (!group) continue;
		const closing = group.find((item) => item.note.closes !== null && item.at.entry === move.left.at(-1)?.last);
		const identity = closing
			? `steps ${closing.note.closes}–${closing.at.entry} · left ${new Date(move.time).toISOString().slice(0, 10)}`
			: move.kind === "edit"
				? "left when a message was edited"
				: "another version";
		if (closing) result.push({ note: closing.note, identity, branch: identity });
		let title = closing ? undefined : identity;
		for (const item of group.sort((a, b) => a.at.entry - b.at.entry || a.note.id - b.note.id)) {
			if (item === closing) continue;
			result.push({ note: item.note, identity, branch: title ?? "" });
			title = undefined;
		}
	}
	return result;
}
