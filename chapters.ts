// A branch is identified by its conversation, not by the step that happened to describe it.
import { forbidden, invalid, type SessionId } from "@earendil-works/pi-roam/v1";
import type { Directory } from "./access.ts";
import type { Chapter, Description, Origin } from "./contract.ts";
import type { Book, Writer } from "./store.ts";

/** A worker reports immutable facts; later, smaller snapshots cannot erase a fork. */
export function index(book: Book, session: SessionId, origins: Origin[]) {
	const put = book.db.prepare(
		"INSERT INTO origins VALUES(?,?,?) ON CONFLICT(session,conversation) DO UPDATE SET data=excluded.data WHERE json_extract(origins.data,'$.from') IS NULL AND json_extract(excluded.data,'$.from') IS NOT NULL",
	);
	// Older letters and first-message edits have no embedded receipt. Their stored move still identifies the sender.
	let moves: ReturnType<Book["moves"]> | undefined;
	for (const row of origins) {
		let from = row.from;
		if (!from && !row.after && row.address !== "1") {
			moves ??= book.moves(session);
			const source = moves
				.find((m) => m.kind !== "show" && m.shown.at(-1)?.conversation === row.conversation)
				?.left.at(-1)?.conversation;
			from = origins.find((o) => o.conversation === source)?.address;
		}
		put.run(session, row.conversation, JSON.stringify({ ...row, from }));
	}
}
/** Include a person's old choices, but not a hidden note's number or words. */
export function chapters(
	book: Book,
	places: ReadonlyMap<SessionId, { title: string }>,
	session: SessionId,
	trusted = false,
): Chapter[] {
	const here = places.get(session);
	if (!here) return [];
	const origins = book.db
		.prepare("SELECT data FROM origins WHERE session=? ORDER BY json_extract(data,'$.first')")
		.all(session);
	const names = book.db.prepare("SELECT name FROM names WHERE session=? AND conversation=? ORDER BY rowid");
	// The newest original closing note wins, not whichever older note someone edited most recently.
	const latest = book.db.prepare(
		"SELECT n.id,n.archived,v.headline,v.version,v.entry,v.person,v.time FROM notes n JOIN latest v USING(id) WHERE owner=? AND branch=? ORDER BY n.id DESC LIMIT 1",
	);
	return origins.map((row) => {
		const origin = JSON.parse(String(row.data)) as Origin;
		const history = names.all(session, origin.conversation).map((r) => String(r.name));
		const n = latest.get(session, origin.conversation);
		return {
			...origin,
			name: history.at(-1) ?? (origins.length === 1 ? here.title : origin.name),
			names: [origin.name, ...history],
			...(n && !n.archived && (trusted || book.find(places as Directory, `n${n.id}`))
				? {
						result: {
							note: `n${n.id}`,
							headline: String(n.headline),
							version: Number(n.version),
							entry: Number(n.entry),
							// A person has no writing step. The transcript link points to an earlier step, not the time of this edit.
							...(n.person ? { editedAt: Number(n.time) } : {}),
						},
					}
				: {}),
		};
	});
}
/** A rename and a result are one operation. Durable retries get the original answer even for rename alone. */
export function describe(
	book: Book,
	places: Directory,
	session: SessionId,
	conversation: Origin["conversation"],
	writer: Writer,
	change: Description,
) {
	return book.transaction(() => {
		const agent = "step" in writer;
		if (agent ? writer.session !== session : !places.get(session)?.edit)
			throw forbidden("Only editors of this session may describe a branch.");
		if (agent) {
			const prior = book.db
				.prepare("SELECT answer FROM descriptions WHERE session=? AND task=?")
				.get(session, writer.step.task);
			if (prior) return String(prior.answer);
		}
		const branch = chapters(book, places, session).find((b) => b.conversation === conversation);
		if (!branch) throw invalid("args", "Branch unavailable. Refresh the tree.");
		const name = change.name?.trim();
		const { headline, text } = change;
		if (name === undefined && headline === undefined && text === undefined)
			throw invalid("args", "Give a name, headline or text.");
		// A rename cannot displace a human choice; independent outcome changes still stand.
		const kept =
			agent &&
			!!book.db
				.prepare("SELECT 1 FROM names WHERE session=? AND conversation=? AND person=1")
				.get(session, conversation);
		if (name !== undefined && !kept) {
			if (!agent && change.names !== branch.names.length)
				throw invalid("args", "Changed since you opened it. Check the latest name.");
			book.db.prepare("INSERT INTO names VALUES(?,?,?,?)").run(session, conversation, name, +!agent);
			branch.name = name;
		}
		let note = branch.result?.note;
		if (headline !== undefined || text !== undefined) {
			if (!note && book.db.prepare("SELECT 1 FROM notes WHERE owner=? AND branch=?").get(session, conversation))
				throw invalid("args", "The result is archived. Restore it in Notes before changing it.");
			if (!note && !headline) throw invalid("args", "The first result needs a headline.");
			// A person may have edited while the model was composing. Direct replacements require acknowledgement;
			// transitions have no retry dialogue and compare their send step with the latest edit in moved instead.
			if (agent && !writer.first && branch.result) {
				const current = branch.result;
				if (
					((current.editedAt !== undefined || change.version !== undefined) &&
						change.version !== current.version) ||
					current.entry > writer.step.entry ||
					(writer.step.at !== undefined && (current.editedAt ?? 0) >= writer.step.at)
				)
					throw invalid(
						"args",
						`Result changed. Read ${note} version ${current.version}, then pass version to describe_branch.`,
					);
			}
			const by = agent
				? { ...writer, first: writer.first ?? branch.first }
				: { ...writer, origin: { session, conversation, entry: branch.first } };
			note = book.save(places, by, { note, headline, text }, conversation).note;
		}
		const answer = `${branch.address} ${branch.name}${note ? ` · ${note}` : ""}${kept && name ? " · kept the person’s name" : ""}`;
		if (agent) book.db.prepare("INSERT INTO descriptions VALUES(?,?,?)").run(session, writer.step.task, answer);
		return answer;
	});
}
