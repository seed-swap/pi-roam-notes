// Render only rows the caller may see. Nothing here requests data from a worker.
import { invalid, type SessionId, type Static } from "@earendil-works/pi-roam/v1";
import type { Directory, Place } from "./access.ts";
import { branches, contains } from "./branches.ts";
import type { Answer, List, Read, Search, Stretch } from "./contract.ts";
import { archivedNote, type Book, type Row } from "./store.ts";

/** Flatten untrusted text before inserting it in a row. */
function line(value: string) {
	return value.replace(/[\s\p{Cc}]+/gu, " ").trim();
}
/** Prompt data may never inject a tag or another row. */
function escaped(value: string) {
	return line(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}
/** Age of a row in its most useful unit. */
function age(time: number) {
	const m = Math.floor((Date.now() - time) / 60000);
	return m < 1 ? "now" : m < 60 ? `${m} m` : m < 1440 ? `${Math.floor(m / 60)} h` : `${Math.floor(m / 1440)} d`;
}
/** One row on the bottom rung. */
function row(n: Row) {
	return `n${n.id}  ${line(n.headline)} · ${(n.size / 1000).toFixed(1)}k${n.version > 1 ? ` · v${n.version}` : ""}${n.pinned ? " · pinned" : ""} · ${age(n.time)}`;
}
/** Distinct personal and project counts; several writers never inflate a project total. */
function projectRow(p: Place, places: Place[], notes: Row[]) {
	const group = places.filter((x) => x.project === p.project);
	const ids = new Set(group.map((x) => x.id));
	return `${line(p.name)} · ${group.length} sessions, ${group.filter((x) => x.working).length} working · ${notes.filter((n) => ids.has(n.owner)).length} notes`;
}
/** Include a change to someone else's note once. */
function sessionRow(p: Place, notes: Row[]) {
	return `${p.id}  ${line(p.title)}${p.archived ? " · archived" : p.working ? " · working" : ""} · ${notes.filter((n) => n.writers.includes(p.id)).length} notes · ${age(p.time)}${p.summary ? `\n    ${line(p.summary)}` : ""}`;
}
/** Never pass a Place or Row through: both may have hidden links. */
function sessionValue(p: Place, notes: Row[]) {
	return {
		kind: "session",
		session: p.id,
		title: p.title,
		summary: p.summary,
		project: p.project,
		at: p.time,
		working: !!p.working,
		archived: !!p.archived,
		notes: notes.filter((n) => n.writers.includes(p.id)).length,
	};
}
function noteValue(n: Row) {
	return {
		kind: "note",
		note: `n${n.id}`,
		session: n.owner,
		headline: n.headline,
		at: n.time,
		size: n.size,
		version: n.version,
		pinned: !!n.pinned,
	};
}
/** A server call's visible sessions and notes. */
export class Reader {
	readonly places: Place[];
	#notes?: Row[];
	/** Writes and reads by number do not need to load the whole collection. */
	get notes() {
		this.#notes ??= this.book.visible(this.directory);
		return this.#notes;
	}
	readonly here: Place;
	readonly book: Book;
	readonly directory: Directory;
	constructor(book: Book, directory: Directory, session: SessionId) {
		this.book = book;
		this.directory = directory;
		this.places = [...directory.values()].sort((a, b) => b.time - a.time);

		this.here = directory.get(session)!;
	}
	/** Named notes travel once, in mention order. A whole note fits or only its headline travels. */
	carry({ message, left, to }: { message: string; left: Stretch[]; to?: number }) {
		const lines: string[] = [];
		let room = 12000;
		const named = new Set(message.match(/\bn[1-9]\d*\b/g));
		for (const id of named) {
			const n = this.book.find(this.directory, id);
			if (!n || n.archived) continue;
			const title = `${id} ${line(n.headline)}`;
			const full = `${title}\n${n.text}`;
			// Written at the destination, its text stands there already, and again it would read as news. A person's change
			// has no step of its own, so that one is not there.
			const there = n.source === this.here.id && n.entry === to && !n.person;
			if (there || full.length + 1 > room) lines.push(title);
			else {
				lines.push(full);
				room -= full.length + 1;
			}
		}
		// Include edits on this stretch even when a later version lives elsewhere.
		for (const n of this.notes) {
			if (named.has(`n${n.id}`) || !n.writers.includes(this.here.id)) continue;
			if (this.book.versions(n).some((v) => v.source === this.here.id && contains(left, v)))
				lines.push(`n${n.id} ${line(n.headline)}`);
		}
		return lines.join("\n");
	}
	/** A short id must be unique among visible sessions and projects. */
	scope(of: string) {
		const ids = [...new Set(this.places.flatMap((p) => [p.id, p.project]))].filter((id) => id.startsWith(of));
		return ids.length === 1 ? ids[0] : undefined;
	}
	/** Return a continuation that never includes an unreadable identifier. */
	list({ as, of = this.here.project, before }: Static<typeof List>) {
		const id = this.scope(of);
		const session = this.places.find((p) => p.id === id);
		const group = this.places.filter((p) => p.project === id);
		let heading: string, rows: { key: string; text: string; value: Answer["rows"][number] }[];
		if (of === "projects") {
			heading = "Projects";
			const seen = new Set<string>();
			rows = [];
			for (const p of this.places)
				if (!seen.has(p.project)) {
					seen.add(p.project);
					const group = this.places.filter((q) => q.project === p.project);
					rows.push({
						value: {
							kind: "project",
							project: p.project,
							name: p.name,
							sessions: group.length,
							notes: this.notes.filter((n) => group.some((q) => q.id === n.owner)).length,
						},
						key: p.project,
						text: `${p.project}  ${projectRow(p, this.places, this.notes)}`,
					});
				}
		} else if (session) {
			heading = `${session.id} · ${line(session.title)} · ${line(session.name)}${session.archived ? " · archived" : ""} · ${age(session.time)}`;
			rows = branches(
				this.book,
				session.id,
				this.notes.filter((n) => n.writers.includes(session.id)),
				this.directory,
			).map(({ note: n, branch, identity }) => ({
				key: `n${n.id}`,
				value: { ...noteValue(n), branch: identity, left: !!this.left(n) },
				text:
					branch === undefined
						? row(n)
						: !branch
							? `  ${row(n)}`
							: n.closes !== null
								? `⑂ ${row(n)} · ${branch}`
								: `⑂ ${branch}\n  ${row(n)}`,
			}));
		} else if (group[0]) {
			heading = projectRow(group[0], group, this.notes);
			rows = group.map((p) => ({ value: sessionValue(p, this.notes), key: p.id, text: sessionRow(p, this.notes) }));
		} else throw invalid("args", "No such project or session. List projects first.");
		// Rows move while others work: beginning again from the top would loop a caller that follows the pages.
		if (before && !rows.some((r) => r.key === before))
			throw invalid("args", "That place in the list is gone; start again without before.");
		const start = before ? rows.findIndex((r) => r.key === before) + 1 : 0;
		const page = rows.slice(start, start + 20);
		const more = rows.length - start - page.length;
		return {
			rows: page.map((p) => p.value),
			more,
			next: more ? { of, before: page.at(-1)!.key } : undefined,
			text:
				as === "text"
					? [
							heading,
							"",
							...page.map((r) => r.text),
							...(more ? [`… ${more} more: list(${JSON.stringify({ of, before: page.at(-1)?.key })})`] : []),
						].join("\n")
					: undefined,
		};
	}
	/** Search and individual versions use the same path as the session list. */
	left(n: Row, version?: { source: SessionId; conversation: Row["conversation"]; entry: number }) {
		const source = version?.source ?? n.owner;
		if (!this.directory.has(source)) return false;
		const shown = this.book.current(source);
		const at = version ?? this.book.versions(n).at(-1);
		return shown && at && at.source === source && !contains(shown, at);
	}
	/** Rank within project first, then headline before text. Search session facts too. */
	search({ as, query, of }: Static<typeof Search>) {
		const terms = query.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
		const scope = of && of !== "projects" ? this.scope(of) : null;
		const allowed = (p: Place) => scope === null || p.project === scope || p.id === scope;
		const matches = (text: string) => terms.every((t) => text.toLowerCase().includes(t));
		const score = (p: Place, headline: boolean) =>
			Number(!of && p.project === this.here.project) * 2 + Number(headline);
		const rows = [];
		if (!terms.length) throw invalid("args", "Enter a search word.");
		const hits = this.book.hits(terms);
		for (const n of this.notes) {
			const p = this.directory.get(n.owner)!;
			if (!hits.has(n.id) || !(allowed(p) || n.writers.some((id) => id === scope))) continue;
			const title = matches(n.headline);
			rows.push({
				value: {
					...noteValue(n),
					left: !!this.left(n),
					quote: title ? undefined : line(hits.get(n.id)!).slice(0, 240),
				},
				score: score(p, title),
				text: (this.left(n) ? "⑂ " : "") + row(n) + (title ? "" : `\n    ${line(hits.get(n.id)!).slice(0, 240)}`),
			});
		}
		for (const p of this.places)
			if (allowed(p) && matches(`${p.title} ${p.summary}`))
				rows.push({
					value: sessionValue(p, this.notes),
					score: score(p, matches(p.title)),
					text: sessionRow(p, this.notes),
				});

		const shown = rows.sort((a, b) => b.score - a.score).slice(0, 10);
		const more = rows.length - shown.length;
		return {
			rows: shown.map((r) => r.value),
			more,
			text:
				as === "text"
					? !more && !shown.length
						? "Nothing found. Try the session finder."
						: [
								...shown.map((r) => r.text),
								...(more ? [`… ${more} more; narrow with of or another word.`] : []),
							].join("\n")
					: undefined,
		};
	}
	/** Hide even the source title and link when a contributing session is no longer visible. */
	read({ as, note, notes = [], version }: Static<typeof Read>) {
		const ids = note === undefined ? notes : [note, ...notes];
		if (!ids.length) throw invalid("args", 'Say which notes, such as read({notes:["n41"]}).');
		const rows: Answer["rows"] = [];
		let answer = "";
		for (const [index, id] of ids.entries()) {
			const n = this.book.find(this.directory, id);
			const v = n && (version === undefined ? n : this.book.versions(n).find((v) => v.version === version));
			let value: Answer["rows"][number] = { kind: "note", note: id, status: n?.archived ? "archived" : "not found" };
			let text = `${id}: not found.`;
			if (n?.archived) text = archivedNote(id);
			else if (n && v) {
				const source = this.directory.get(v.source);
				value = {
					kind: "note",
					note: id,
					headline: v.headline,
					text: v.text,
					version: v.version,
					latest: n.version,
					at: v.time,
					by: v.author,
					pinned: !!n.pinned,
					...(source ? { session: source.id, title: source.title, step: v.entry, left: !!this.left(n, v) } : {}),
				};
				const original = n.closes === null ? undefined : this.book.versions(n).at(-1);
				const closing =
					original && this.directory.has(original.source) ? ` · closes steps ${n.closes}–${original.entry}` : "";
				text = `${id} · version ${v.version} of ${n.version} · by ${line(v.author)}${source ? ` in ${source.id} "${line(source.title)}" · step ${v.entry}${this.left(n, v) ? " on a branch that was left" : ""}` : ""} · ${age(v.time)}${n.pinned ? ` · pinned by ${line(n.by)}` : ""}${closing}\n${v.headline}\n${v.text}`;
			}
			// Transition notes may exceed the page budget; a page must still consume its first id.
			if (rows.length && answer.length + text.length + 2 > 39920)
				return {
					rows,
					more: ids.length - index,
					next: { notes: ids.slice(index), version },
					text: as === "text" ? `${answer}… omitted ${id} and ${ids.length - index - 1} following.` : undefined,
				};
			rows.push(value);
			answer += `${text}\n\n`;
		}
		return { rows, more: 0, text: as === "text" ? answer.trimEnd() : undefined };
	}
	/** Whether the title is only what Roam cut from the first message (100 characters, never half a character). */
	#untitled(first: string) {
		const { title } = this.here;
		const said = line(first);
		return !!title && said.startsWith(title) && (title.length === said.length || title.length >= 98);
	}
	/** What a conversation begins with. It is rendered once; the worker keeps what the model was shown. */
	start({ first = "" }: { first?: string } = {}) {
		const { project, name } = this.here;
		const sources = this.places.filter((p) => p.project === project).map((p) => p.id);
		const notes = this.notes.filter((n) => sources.includes(n.owner));
		const lines = [
			`${escaped(name).slice(0, 120)}: ${sources.length} sessions, ${notes.length} notes.${notes.length ? " Look here before you research something this project may already know." : ""}`,
		];
		const pinned = notes.filter((n) => n.pinned).sort((a, b) => b.pinned - a.pinned || b.id - a.id);
		const counts = new Map<SessionId, number>();
		const latest = notes.filter((n) => {
			// A closing note is for whoever looks into that session, not news for every other one.
			if (n.pinned || n.closes !== null) return false;
			const count = (counts.get(n.owner) ?? 0) + 1;
			counts.set(n.owner, count);
			return count <= 2;
		});
		// Whole calls, as a reader otherwise guesses the arguments.
		const footer = [
			...(this.#untitled(first)
				? [
						"This session has no title yet: give it one with note({session:{title, summary}}) once the task is clear.",
					]
				: []),
			`In code mode: janbam__notes__notes__read({notes:["n${(pinned[0] ?? latest[0])?.id ?? 41}"]}), janbam__notes__notes__list({of:"<session or project id>"}), janbam__notes__notes__search({query:"words"})`,
		].join("\n");
		const append = (heading: string, rows: Row[]) => {
			let count = 0;
			for (const n of rows.slice(0, 5)) {
				const text = `n${n.id}  ${escaped(n.headline).slice(0, 140)}`;
				if (lines.join("\n").length + text.length + footer.length > 1120) break;
				if (!count) lines.push(heading);
				lines.push(text);
				count++;
			}
			return count;
		};
		const shown = append("Pinned:", pinned);
		if (shown < pinned.length) lines.push(`… ${pinned.length - shown} more pinned`);
		append("Latest:", latest);
		return [...lines, footer].join("\n");
	}
}
