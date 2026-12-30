// Authors and steps come from the hosts, not the model or the browser.
import {
	arr,
	bool,
	CallerKey,
	described,
	int,
	method,
	nul,
	obj,
	oneOf,
	opt,
	plugin,
	Server,
	SessionId,
	type Static,
	str,
	union,
	WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { notesPlugin } from "./plugin.ts";
/** One model request, including the independent session description. */
export const Change = obj({
	note: opt(described(str(), "The note to change, such as n41. Leave out to write a new one.")),
	headline: opt(described(str({ min: 1, max: 140 }), "What is known, in one line. Required for a new note.")),
	text: opt(
		described(str({ max: 16000 }), "Markdown. On an existing note it replaces the whole text; for a part use edits."),
	),
	edits: opt(
		described(
			arr(obj({ old: str({ min: 1 }), new: str() }), { min: 1 }),
			"Changes to an existing note's text, instead of text. Each old must occur exactly once in it.",
		),
	),
	pinned: opt(described(bool(), "true pins the note for every new session in this project, false unpins it.")),
	session: opt(obj({ title: opt(str({ min: 1, max: 60 })), summary: opt(str({ max: 200 })) })),
});
/** A checked note change. */
export type Change = Static<typeof Change>;
/** The worker's durable identity for replay and navigation. */
export const Step = obj({ conversation: ConversationKey, entry: int(), model: str(), task: str(), at: opt(int()) });
/** A step attached by the worker. */
export type Step = Static<typeof Step>;

/** Readable rendering is opt-in. */
const as = opt(oneOf("text", "value"));
/** Only visible fields, never the storage row or its writer ids. */
export const Answer = obj({
	rows: arr(
		obj({
			kind: str(),
			project: opt(str()),
			name: opt(str()),
			sessions: opt(int()),
			working: opt(bool()),
			notes: opt(int()),
			session: opt(str()),
			title: opt(str()),
			summary: opt(str()),
			archived: opt(bool()),
			at: opt(int()),
			note: opt(str()),
			headline: opt(str()),
			version: opt(int()),
			latest: opt(int()),
			size: opt(int()),
			pinned: opt(bool()),
			left: opt(bool()),
			quote: opt(str()),
			by: opt(str()),
			step: opt(int()),
			text: opt(str()),
			status: opt(str()),
			branch: opt(str()),
		}),
	),
	more: int(),
	next: opt(obj({ of: opt(str()), before: opt(str()), notes: opt(arr(str())), version: opt(int()) })),
	text: opt(str()),
});
export type Answer = Static<typeof Answer>;
/** Ladder and paging cursor. */
export const List = obj({
	as,
	of: opt(
		described(
			str(),
			'"projects", or the id of a project or session, or its unique beginning. Default: this project.',
		),
	),
	before: opt(described(str(), "Continues a list: use next.")),
});
/** An optional limit to one session or project. */
export const Search = obj({
	as,
	query: described(str({ min: 1, max: 512 }), "Words that must all occur; the beginning of a word is enough."),
	of: opt(described(str(), "Only this project or session: its id or its unique beginning.")),
});
/** Explicit numbers only: a list, or the single `note` that the direct tool's field suggests. */
export const Read = obj({
	as,
	notes: opt(arr(str({ max: 32 }), { min: 1, max: 100 })),
	note: opt(described(str({ max: 32 }), "A single note, instead of notes.")),
	version: opt(int({ min: 1 })),
});
/** Receipt also shown by the transcript card. */
export const Saved = obj({ text: str(), note: opt(str()), version: opt(int()) });
/** Presence of the notes writer in HarnessPlugins means the worker can ask about transitions. */
export const NotesWriter = notesPlugin.id("write");
/** A contiguous part of a conversation, inclusive. The shown tip stays open for future notes. */
export const Stretch = obj({ conversation: ConversationKey, first: int(), last: opt(int()) });
/** Entry ids increase across the whole session, even on parallel branches. */
export type Stretch = Static<typeof Stretch>;

/** Facts from Durable, never chosen by a person or by the model. */
const fields = {
	conversation: ConversationKey,
	first: int(),
	address: str(),
	name: str(),
	after: opt(int()),
	from: opt(str()),
};
/** Validated worker projection. */
export const Origin = obj(fields);
/** A branch's immutable identity and initial label. */
export type Origin = Static<typeof Origin>;
/** Changes leave omitted fields alone. */
export const Description = obj({
	version: opt(int({ min: 1 })),
	name: opt(str({ min: 1, max: 60, pattern: "\\S" })),
	headline: opt(str({ min: 1, max: 140, pattern: "\\S" })),
	text: opt(str()),
});
/** Page saves compare the name history length and result version independently. */
export type Description = Static<typeof Description> & { names?: number };
/** The short index, with full result text fetched by note number only when opened. */
const Chapter = obj({
	...fields,
	names: arr(str()),
	result: opt(obj({ note: str(), headline: str(), version: int(), entry: int(), editedAt: opt(int()) })),
});
/** One row of the index. */
export type Chapter = Static<typeof Chapter>;
/** The move id is also the replay key. No transcript text is stored in this index. */
export const Move = obj({
	key: str(),
	origins: opt(arr(Origin)),
	kind: oneOf("transition", "edit", "show"),
	shown: arr(Stretch),
	left: arr(Stretch),
});
/** A successful change of main line, reported by the worker. */
export type Move = Static<typeof Move>;
/** What the model leaves behind with a transition. Its step makes a repeat of the same call write nothing twice. */
export const Closing = obj({
	step: Step,
	at: opt(int()),
	first: int(),
	headline: str({ min: 1, max: 140 }),
	message: str(),
});
/** The closing note of one transition. */
export type Closing = Static<typeof Closing>;
/** Only a session worker may invoke the agent operations. */
export const Notes = notesPlugin.remote("notes", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	methods: {
		/** A refused result never rolls back the move that already happened. */
		moved: method(obj({ move: Move, closing: opt(Closing), recover: opt(arr(Closing)) })),
		describe: method(
			obj({ origins: arr(Origin), conversation: ConversationKey, step: Step, change: Description }),
			str(),
		),
		chapters: method(obj({ origins: opt(arr(Origin)) }), arr(Chapter)),
		destination: method(obj({ note: str() }), union([int(), nul()])),
		/** `to`: the step gone to, which already holds the text of a note written there. */
		carry: method(obj({ message: str(), left: arr(Stretch), to: opt(int()) }), str()),
		save: method(obj({ change: Change, step: Step }), Saved),
		list: method(List, Answer),
		search: method(Search, Answer),
		read: method(Read, Answer),
		/** `null` while it isn't known what may be shown. `first`: what the session's first message said. */
		start: method(obj({ first: opt(str()) }), union([str(), nul()])),
	},
});

/** A short row of the person's filtered list. `title` names the session, where rows can be of several. */
const Row = obj({
	branch: opt(str()),
	note: str(),
	headline: str(),
	title: opt(str()),
	time: int(),
	pinned: bool(),
	closing: bool(),
});
/** The versions have independently authorized step links. */
const Detail = obj({
	note: str(),
	title: str(),
	edit: bool(),
	archived: bool(),
	pinned: bool(),
	by: str(),
	versions: arr(
		obj({
			version: int(),
			author: str(),
			headline: str(),
			text: str(),
			time: int(),
			link: opt(obj({ session: SessionId, conversation: ConversationKey, entry: int() })),
		}),
	),
});
/** One history from the server. */
export type Detail = Static<typeof Detail>;
/** New text must name the version it replaces; a pin or an archive needs none. */
const Revision = obj({
	note: str(),
	base: opt(int()),
	headline: opt(str({ min: 1, max: 140 })),
	text: opt(str({ max: 16000 })),
	archive: opt(bool()),
	pinned: opt(bool()),
});
/** A person cannot choose the author or source. */
export type Revision = Static<typeof Revision>;
/** Page-only methods. No session id from the page ever supplies authority. */
export const Pane = notesPlugin.remote("pane", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	methods: {
		list: method(
			obj({
				session: SessionId,
				scope: oneOf("session", "project", "all"),
				filter: str(),
				archived: bool(),
				limit: int({ min: 1 }),
			}),
			obj({ rows: arr(Row), more: bool() }),
		),
		chapters: method(obj({ session: SessionId }), obj({ edit: bool(), rows: arr(Chapter) })),
		describe: method(
			obj({ session: SessionId, conversation: ConversationKey, base: int(), names: int(), change: Description }),
		),
		marks: method(obj({ session: SessionId }), arr(obj({ note: str(), entry: int() }))),
		headline: method(obj({ note: str(), version: int() }), union([str(), nul()])),
		open: method(obj({ note: str() }), union([Detail, nul()])),
		save: method(Revision),
	},
});

/** The finder holds transcript permits. Server-only; never accept an agent's list of permitted ids. */
export const Margins = notesPlugin.local("margins", {
	version: 2,
	params: {},
	members: {
		get: method(
			obj({ session: SessionId, title: str() }),
			obj({
				chapters: arr(Chapter),
				notes: arr(
					obj({
						note: str(),
						writers: arr(SessionId),
						outcome: opt(
							obj({ conversation: ConversationKey, version: int(), entry: int(), editedAt: opt(int()) }),
						),
						headline: str(),
						text: str(),
						at: int(),
						by: str(),
						conversation: ConversationKey,
						step: int(),
					}),
				),
			}),
		),
	},
});

/** Finder serves the shared policy; keeping its wire shape here avoids circular package installs. */
export const TranscriptAccess = plugin("janbam.sessionfinder").local("transcript-access", {
	version: 2,
	params: {},
	members: {
		readable: method(
			obj({ session: SessionId, caller: CallerKey }),
			union([nul(), obj({ title: str(), protected: bool() })]),
		),
		directory: method(
			obj({
				caller: CallerKey,
				sessions: arr(SessionId),
				archives: arr(obj({ id: SessionId, place: WorkspaceId })),
			}),
			obj({ allowed: arr(SessionId), marked: arr(SessionId) }),
		),
	},
});
