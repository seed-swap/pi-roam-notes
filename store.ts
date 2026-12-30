// One server database: allocate numbers, append versions, index and record replay receipts in the same commit.
import { closeSync, mkdirSync, openSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { forbidden, invalid, type SessionId, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import type { Directory, Place } from "./access.ts";
import type { Change, Move, Step, Stretch } from "./contract.ts";

/** A version belongs to its original note even if another session wrote it. */
export type Version = {
	id: number;
	version: number;
	headline: string;
	text: string;
	author: string;
	source: SessionId;
	conversation: Step["conversation"];
	entry: number;
	time: number;
	person: number;
};
/** The current version and its independent, mutable flags; the text only as its length, enough for a list. */
export type Row = Omit<Version, "text"> & {
	size: number;
	closes: number | null;
	owner: SessionId;
	archived: number;
	pinned: number;
	by: string;
	writers: SessionId[];
};
/** One note looked up by its number, with its text. */
export type Note = Row & { text: string };
/** What was last seen of a session that wrote notes. It decides who may read them once the session is archived. */
export type Known = { place: WorkspaceId; title: string; summary: string; walled: number; time: number };
/** A model writes from a step; a person's text names the displayed version it replaces. */
export type Writer =
	| { session: SessionId; step: Step; first?: number }
	| {
			person: string;
			base?: number;
			archive?: boolean;
			origin?: { session: SessionId; conversation: Step["conversation"]; entry: number };
	  };
/** A replay returns the original number and version, even if the note changed again. */
export type Receipt = { note: string; version: number };

/** An author whose note a person archived must neither think it lost nor write it again. */
export function archivedNote(note: string) {
	return `${note} was archived by a person. Its text can't be read. Don't write it again unless something changed.`;
}
/** The columns of a `Row`. */
/** An anonymized contribution made behind a wall must not become public when its writer disappears. */
export const NOT_SEALED = `NOT EXISTS (SELECT 1 FROM versions WHERE id=n.id AND source='' AND walled)`;
const ROW = `n.id,n.closes,n.owner,n.archived,n.pinned,n.by,v.version,v.headline,length(v.text) size,v.author,v.source,v.conversation,v.entry,v.time,v.person,
 (SELECT json_group_array(DISTINCT source) FROM versions WHERE id=n.id) writers`;

/** Match all edits against the same original so a replacement never becomes a later target. */
function edited(text: string, edits: NonNullable<Change["edits"]>) {
	const spans = edits
		.map((e) => {
			const at = text.indexOf(e.old);
			if (at < 0 || at !== text.lastIndexOf(e.old))
				throw invalid("args", "Each old text must occur exactly once. Read the latest version.");
			return { ...e, at };
		})
		.sort((a, b) => b.at - a.at);
	let end = text.length;
	for (const span of spans) {
		if (span.at + span.old.length > end) throw invalid("args", "Edits overlap.");
		text = text.slice(0, span.at) + span.new + text.slice(span.at + span.old.length);
		end = span.at;
	}
	return text;
}

/** SQLite FTS5 follows Roam search; the index is disposable, not the source of a version. */
export class Book {
	readonly db: DatabaseSync;
	constructor(data: string) {
		const file = join(data, "server", "janbam.notes", "notes.sqlite");
		mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
		closeSync(openSync(file, "a", 0o600));
		const db = new DatabaseSync(file);
		this.db = db;
		try {
			const version = db.prepare("PRAGMA user_version").get()?.user_version;
			if (version === 0)
				db.exec(`BEGIN IMMEDIATE;
 CREATE TABLE notes(id INTEGER PRIMARY KEY AUTOINCREMENT,owner TEXT NOT NULL,archived INTEGER DEFAULT 0,pinned INTEGER DEFAULT 0,by TEXT DEFAULT '') STRICT;
 CREATE TABLE versions(id INTEGER REFERENCES notes ON DELETE CASCADE,version INTEGER,headline TEXT,text TEXT,author TEXT,source TEXT,conversation TEXT,entry INTEGER,time INTEGER,person INTEGER,walled INTEGER NOT NULL,PRIMARY KEY(id,version)) STRICT;
 CREATE INDEX versions_source ON versions(source,time);
 CREATE TABLE pins(id INTEGER REFERENCES notes ON DELETE CASCADE,author TEXT,session TEXT,time INTEGER,pinned INTEGER) STRICT;
 CREATE TABLE calls(session TEXT,task TEXT,id INTEGER REFERENCES notes ON DELETE CASCADE,version INTEGER,PRIMARY KEY(session,task)) STRICT;
 CREATE TABLE sessions(session TEXT PRIMARY KEY,place TEXT NOT NULL,title TEXT NOT NULL,summary TEXT NOT NULL,walled INTEGER NOT NULL) STRICT;
 CREATE VIEW latest AS SELECT * FROM versions v WHERE version=(SELECT max(version) FROM versions WHERE id=v.id);
 CREATE VIRTUAL TABLE words USING fts5(headline,text,content='latest',content_rowid='id');
 CREATE TRIGGER before_version BEFORE INSERT ON versions BEGIN INSERT INTO words(words,rowid,headline,text) SELECT 'delete',id,headline,text FROM latest WHERE id=new.id; END;
 CREATE TRIGGER after_version AFTER INSERT ON versions BEGIN INSERT INTO words(rowid,headline,text) VALUES(new.id,new.headline,new.text); END;
 CREATE TRIGGER before_note_delete BEFORE DELETE ON notes BEGIN INSERT INTO words(words,rowid,headline,text) SELECT 'delete',id,headline,text FROM latest WHERE id=old.id; END;
 PRAGMA user_version=1; COMMIT;`);
			if (version === 0 || version === 1)
				db.exec(`BEGIN IMMEDIATE; ALTER TABLE notes ADD COLUMN closes INTEGER; PRAGMA user_version=2; COMMIT;`);
			if (version === 0 || version === 1 || version === 2)
				db.exec(
					`BEGIN IMMEDIATE; CREATE TABLE moves(session TEXT,key TEXT,data TEXT,time INTEGER,PRIMARY KEY(session,key)) STRICT; PRAGMA user_version=3; COMMIT;`,
				);
			if (Number(version) <= 3)
				db.exec(`BEGIN IMMEDIATE;
 ALTER TABLE notes ADD COLUMN branch TEXT;
 UPDATE notes SET branch=(SELECT conversation FROM versions WHERE versions.id=notes.id AND version=1) WHERE closes IS NOT NULL;
 CREATE INDEX results ON notes(owner,branch,id);
 CREATE TABLE origins(session TEXT,conversation TEXT,data TEXT,PRIMARY KEY(session,conversation)) STRICT;
 CREATE TABLE names(session TEXT,conversation TEXT,name TEXT,person INTEGER) STRICT;
 CREATE TABLE descriptions(session TEXT,task TEXT,answer TEXT,PRIMARY KEY(session,task)) STRICT;
 PRAGMA user_version=4; COMMIT;`);
			else if (version !== 4) throw new Error("Unsupported notes database");
		} catch (error) {
			db.close();
			throw error;
		}
	}
	/** Serialize the version check with the write, even across connections. A change inside another one joins it. */
	transaction<T>(change: () => T): T {
		if (this.db.isTransaction) return change();
		this.db.exec("BEGIN IMMEDIATE");
		try {
			const result = change();
			this.db.exec("COMMIT");
			return result;
		} catch (error) {
			this.db.exec("ROLLBACK");
			throw error;
		}
	}
	/** Filter before counting or ranking. Require the owner and every surviving contributor. */
	visible(places: Directory, archived = false): Row[] {
		return this.db
			.prepare(
				`SELECT ${ROW} FROM notes n JOIN latest v USING(id) WHERE ${NOT_SEALED} AND n.archived=? ORDER BY v.time DESC,n.id DESC`,
			)
			.all(+archived)
			.filter((r) => places.has(r.owner as SessionId))
			.map((r) => ({ ...r, writers: JSON.parse(String(r.writers)) }) as Row)
			.filter((n) => n.writers.every((id) => !id || places.has(id)));
	}
	/** One note by its number, archived or not. A hidden one is the same `undefined` as a number never given. */
	find(places: Directory, number: string): Note | undefined {
		const id = /^n([1-9]\d{0,14})$/.exec(number)?.[1];
		const row =
			id &&
			this.db
				.prepare(`SELECT ${ROW},v.text FROM notes n JOIN latest v USING(id) WHERE n.id=? AND ${NOT_SEALED}`)
				.get(Number(id));
		if (!row || !places.has(row.owner as SessionId)) return undefined;
		const n = { ...row, writers: JSON.parse(String(row.writers)) } as Note;
		return n.writers.every((id) => !id || places.has(id)) ? n : undefined;
	}
	/** Everything last seen of the sessions with notes, by session. */
	known(): Map<SessionId, Known> {
		return new Map(
			this.db
				.prepare("SELECT *,(SELECT coalesce(max(time),0) FROM versions WHERE source=session) time FROM sessions")
				.all()
				.map((r) => [r.session as SessionId, r as unknown as Known]),
		);
	}
	/** Bring what is known of live sessions with notes up to date; write only what changed. */
	refresh(live: Iterable<Place>, known = this.known()) {
		const changed = [...live].filter((p) => {
			const k = known.get(p.id);
			return k && (k.place !== p.place || k.title !== p.title || k.summary !== p.summary || !!k.walled !== p.walled);
		});
		if (changed.length)
			this.transaction(() => {
				for (const p of changed) this.#keep(p);
			});
	}
	/** Remember a session as it is seen now. */
	#keep(p: Place) {
		this.db
			.prepare("INSERT OR REPLACE INTO sessions VALUES (?,?,?,?,?)")
			.run(p.id, p.place, p.title, p.summary, +p.walled);
	}
	/** A replay cannot make an earlier line current again. */
	moved(session: SessionId, move: Move) {
		// A worker says at its start what is shown, in case a report was lost. Mostly none was, and nothing is stored.
		if (move.kind === "show" && JSON.stringify(move.shown) === JSON.stringify(this.current(session))) return;
		this.db
			.prepare("INSERT OR IGNORE INTO moves VALUES(?,?,?,?)")
			.run(session, move.key, JSON.stringify(move), Date.now());
	}
	/** The path shown now, as last reported; `undefined` for a session nobody reported on. */
	current(session: SessionId): Stretch[] | undefined {
		const row = this.db.prepare("SELECT data FROM moves WHERE session=? ORDER BY rowid DESC LIMIT 1").get(session);
		return row && (JSON.parse(String(row.data)) as Move).shown;
	}
	/** Newest first; only the newest shown path is current. */
	moves(session: SessionId): (Move & { time: number })[] {
		return this.db
			.prepare("SELECT data,time FROM moves WHERE session=? ORDER BY rowid DESC")
			.all(session)
			.map((r) => ({ ...JSON.parse(String(r.data)), time: r.time }));
	}
	/** History only for an already authorized note. */
	versions(note: Row): Version[] {
		return this.db.prepare("SELECT * FROM versions WHERE id=? ORDER BY version DESC").all(note.id) as Version[];
	}
	/** Notes with a word beginning with each term. Return only ids and excerpts internally; callers intersect with visible notes before ranking. */
	hits(terms: string[]) {
		const query = terms.map((t) => `"${t}"*`).join(" AND ");
		return new Map(
			this.db
				.prepare(`SELECT rowid, snippet(words,1,'','','…',18) quote FROM words WHERE words MATCH ?`)
				.all(query)
				.map((r) => [Number(r.rowid), String(r.quote)]),
		);
	}
	/**
	 * Forget solely owned notes. A surviving contributor inherits a shared note, unless any of its text was written
	 * while the owner was behind a wall: passing that on would show it to everyone who may read the new owner.
	 */
	remove(session: SessionId) {
		this.transaction(() => {
			for (const table of ["origins", "names", "descriptions"])
				this.db.prepare(`DELETE FROM ${table} WHERE session=?`).run(session);
			this.db.prepare("DELETE FROM moves WHERE session=?").run(session);
			// Retain the last known wall on the anonymous versions rather than destroy another owner's note.
			this.db
				.prepare(
					"UPDATE versions SET walled=1 WHERE source=? AND EXISTS(SELECT 1 FROM sessions WHERE session=? AND walled)",
				)
				.run(session, session);
			this.db.prepare("DELETE FROM sessions WHERE session=?").run(session);
			this.db.prepare("DELETE FROM calls WHERE session=?").run(session);
			this.db
				.prepare(
					`DELETE FROM notes WHERE owner=? AND (EXISTS (SELECT 1 FROM versions WHERE id=notes.id AND walled)
 OR NOT EXISTS (SELECT 1 FROM versions WHERE id=notes.id AND source<>'' AND source!=?))`,
				)
				.run(session, session);
			this.db
				.prepare(
					"UPDATE notes SET owner=(SELECT source FROM versions WHERE id=notes.id AND source<>'' AND source!=? ORDER BY version DESC LIMIT 1) WHERE owner=?",
				)
				.run(session, session);
			this.db.prepare("UPDATE versions SET source='' WHERE source=?").run(session);
		});
	}
	/** Number and version are fixed by the first successful delivery. */
	save(places: Directory, writer: Writer, change: Change, result?: Step["conversation"]): Receipt {
		return this.transaction(() => {
			const agent = "step" in writer;
			if (agent) {
				const prior = this.db
					.prepare("SELECT id,version,owner FROM calls JOIN notes USING(id) WHERE session=? AND task=?")
					.get(writer.session, writer.step.task);
				if (prior && !this.find(places, `n${prior.id}`)) throw invalid("args", "Note not found.");
				if (prior) return { note: `n${prior.id}`, version: Number(prior.version) };
			}
			const previous = change.note === undefined ? undefined : this.find(places, change.note);
			if (change.note !== undefined && !previous) throw invalid("args", "Note not found.");
			if (agent && previous?.archived) throw invalid("args", archivedNote(change.note!));
			const owner = previous?.owner ?? (agent ? writer.session : writer.origin?.session);
			// Closing notes are editable only here, even if another project session can read them.
			if (agent && previous?.closes != null && previous.owner !== writer.session)
				throw forbidden("Only this session may change its branch result.");
			if (!owner || !places.has(owner)) throw invalid("args", "Note not found.");
			const content = change.headline !== undefined || change.text !== undefined || change.edits !== undefined;
			if (!agent) {
				if ((!previous && !writer.origin) || !places.get(owner)?.edit) throw forbidden("Editor required.");
				// Only text can overwrite text; a pin or an archive is right on any version.
				if (content && (previous?.version ?? 0) !== writer.base)
					throw invalid("args", "Changed since you opened it. Look at the changes, then save again.");
			} else if (content && places.get(owner)?.project !== places.get(writer.session)?.project)
				throw invalid("args", "Only sessions in this project may edit.");
			if (!content && change.pinned === undefined && (agent || writer.archive === undefined))
				throw invalid("args", "Nothing to change.");
			if (change.edits && (!previous || change.text !== undefined))
				throw invalid("args", "Use edits instead of text on an existing note.");
			if (
				!result &&
				agent &&
				previous &&
				change.text !== undefined &&
				(previous.person || previous.source !== writer.session)
			)
				throw invalid("args", `Changed by ${previous.author} since; read it and use edits.`);
			const headline = change.headline ?? previous?.headline;
			const text = change.edits ? edited(previous!.text, change.edits) : (change.text ?? previous?.text ?? "");
			// A transition message is already durable and must be preserved whole, even over the ordinary note limit. Such a
			// note can still be renamed, pinned and archived: only text written now has to fit.
			const first = agent ? writer.first : writer.origin?.entry;
			if (!headline?.trim() || (first === undefined && text !== previous?.text && text.length > 16000))
				throw invalid("args", "Provide a headline and at most 16,000 characters of text.");
			const id =
				previous?.id ??
				Number(
					this.db
						.prepare("INSERT INTO notes(owner,closes,branch) VALUES (?,?,?)")
						.run(owner, first ?? null, result ?? (agent && first !== undefined ? writer.step.conversation : null))
						.lastInsertRowid,
				);
			const version = (previous?.version ?? 0) + Number(content);
			const author = agent ? writer.step.model : writer.person;
			const time = Date.now();
			// A human revision retains the step it revises; it invents no transcript entry.
			if (content) {
				const step = agent ? writer.step : (previous ?? writer.origin!);
				this.db
					.prepare("INSERT INTO versions VALUES (?,?,?,?,?,?,?,?,?,?,?)")
					.run(
						id,
						version,
						headline,
						text,
						author,
						agent ? writer.session : (previous?.source ?? owner),
						step.conversation,
						step.entry,
						time,
						+!agent,
						+(places.get(owner)!.walled || (agent && places.get(writer.session)!.walled)),
					);
				this.#keep(places.get(agent ? writer.session : owner)!);
			}
			if (change.pinned !== undefined) {
				this.db
					.prepare("INSERT INTO pins VALUES (?,?,?,?,?)")
					.run(id, author, agent ? writer.session : null, time, +change.pinned);
				this.db.prepare("UPDATE notes SET pinned=?,by=? WHERE id=?").run(change.pinned ? time : 0, author, id);
			}
			if (!agent && writer.archive !== undefined)
				this.db.prepare("UPDATE notes SET archived=? WHERE id=?").run(+writer.archive, id);
			if (agent)
				this.db.prepare("INSERT INTO calls VALUES (?,?,?,?)").run(writer.session, writer.step.task, id, version);
			return { note: `n${id}`, version };
		});
	}
}
