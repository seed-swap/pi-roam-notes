import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import type { SessionId, WorkspaceId } from "@earendil-works/pi-roam/v1";
import type { Directory } from "../access.ts";
import type { Move, Step } from "../contract.ts";
import { Reader } from "../reading.ts";
import { Book } from "../store.ts";

/** Sessions of one project, those in `walled` Private. */
function directory(ids: SessionId[], walled: SessionId[] = []): Directory {
	const project = "p" as WorkspaceId;
	const same = {
		summary: "",
		time: 0,
		working: false,
		project,
		place: project,
		name: "P",
		edit: true,
		archived: false,
		private: false,
	};
	return new Map(ids.map((id) => [id, { ...same, id, title: id, walled: walled.includes(id) }]));
}
/** A step of `session`. */
function writer(session: SessionId, task: string) {
	return { session, step: { task, entry: 4, conversation: "c" as Step["conversation"], model: "M" } };
}

it("replays a durable task once and serializes stale edits across connections", (t) => {
	const dir = mkdtempSync(join(tmpdir(), "notes-"));
	t.after(() => rmSync(dir, { recursive: true }));
	const a = "a" as SessionId,
		b = "b" as SessionId;
	const places = directory([a, b]);
	const create = { headline: "H", text: "red blue" };
	const first = new Book(dir);
	first.save(places, writer(a, "1"), create);
	first.db.close();
	const one = new Book(dir),
		two = new Book(dir);
	t.after(() => {
		one.db.close();
		two.db.close();
	});
	assert.equal(one.save(places, writer(a, "1"), create).note, "n1");
	assert.deepEqual(
		one.visible(places).map((n) => n.closes),
		[null],
	);
	const note = "n1";
	const stale = two.visible(places)[0]!;
	one.save(places, writer(b, "1"), { note, edits: [{ old: "red", new: "green" }] });
	assert.equal(one.find(directory([a]), note), undefined);
	assert.throws(() => two.save(places, writer(a, "2"), { note, text: "overwritten" }), /use edits/);
	assert.throws(
		() => two.save(places, { person: "Jan", base: stale.version }, { note, text: "overwritten" }),
		/Changed since/,
	);
	two.save(places, writer(a, "3"), { note, edits: [{ old: "blue", new: "gold" }] });
	assert.deepEqual(
		one.versions(one.visible(places)[0]!).map((v) => v.text),
		["green gold", "green blue", "red blue"],
	);
	assert.equal(one.hits(["red"]).size, 0);
	assert.equal(one.hits(["gold"]).size, 1);
	one.remove(a);
	assert.equal(one.visible(places)[0]?.owner, b);
	one.remove(b);
	assert.equal(one.hits(["gold"]).size, 0);
});

it("deletes a shared note with its owner if any of it was written behind a wall, else passes it on", (t) => {
	const dir = mkdtempSync(join(tmpdir(), "notes-"));
	t.after(() => rmSync(dir, { recursive: true }));
	const a = "a" as SessionId,
		b = "b" as SessionId;
	const book = new Book(dir);
	t.after(() => book.db.close());
	const open = directory([a, b]);
	for (const [i, note] of ["n1", "n2"].entries()) {
		book.save(open, writer(a, `new ${i}`), { headline: "H", text: "red" });
		book.save(open, writer(b, `edit ${i}`), { note, edits: [{ old: "red", new: "green" }] });
	}
	// Only n1 gets text while its owner is Private; that the owner is open again later takes nothing back.
	book.save(directory([a, b], [a]), writer(a, "secret"), { note: "n1", edits: [{ old: "green", new: "secret" }] });
	book.save(open, writer(a, "after"), { note: "n1", edits: [{ old: "secret", new: "open" }] });
	book.remove(a);
	assert.equal(book.find(open, "n1"), undefined);
	assert.equal(book.db.prepare("SELECT count(*) n FROM versions WHERE id=1").get()?.n, 0);
	assert.equal(book.find(open, "n2")?.owner, b);
});

it("lists each note once across nested cuts, an edit, version switches and a fresh start", (t) => {
	const dir = mkdtempSync(join(tmpdir(), "notes-"));
	const book = new Book(dir);
	t.after(() => {
		book.db.close();
		rmSync(dir, { recursive: true });
	});
	const a = "a" as SessionId;
	const places = directory([a]);
	const reader = new Reader(book, places, a);
	const path = (id: string, first = 1, last?: number) => ({
		conversation: id as Step["conversation"],
		first,
		...(last ? { last } : {}),
	});
	const write = (id: string, entry: number, first?: number, note?: string) =>
		book.save(
			places,
			{ session: a, step: { ...writer(a, String(entry)).step, conversation: path(id).conversation, entry }, first },
			{ headline: `H${entry}`, note },
		);
	const expect = (rows: string[]) => {
		const list = new Reader(book, places, a).list({ as: "text", of: a }).text!;
		assert.deepEqual(
			list.split("\n").flatMap((line) => line.match(/^(?:⑂ | {2})?n\d+/)?.[0] ?? []),
			rows,
			list,
		);
	};
	write("1", 1);
	write("1", 3);
	write("1", 6);
	write("1", 7, 5);
	const first: Move = { key: "a", kind: "transition", left: [path("1", 5, 7)], shown: [path("1", 1, 4), path("2")] };
	book.moved(a, first);
	expect(["n2", "n1", "⑂ n4", "  n3"]);
	write("2", 8);
	write("2", 9, 3);
	const shown = [path("1", 1, 2), path("3")];
	book.moved(a, { key: "b", kind: "transition", left: [path("1", 3, 4), path("2", 8, 9)], shown });
	expect(["n1", "⑂ n6", "  n2", "  n5", "⑂ n4", "  n3"]);
	write("3", 10);
	write("3", 11, undefined, "n3");
	const edited = [path("1", 1, 2), path("4")];
	book.moved(a, { key: "c", kind: "edit", left: [path("3")], shown: edited });
	assert.match(reader.list({ as: "text", of: a }).text!, /⑂ left when .*edited\n {2}n7/);
	book.moved(a, { key: "d", kind: "show", left: [path("4")], shown });
	expect(["n7", "n1", "⑂ n6", "  n2", "  n5", "⑂ n4", "  n3"]);
	book.moved(a, { key: "e", kind: "show", left: [path("3")], shown: edited });
	expect(["n1", "  n7", "⑂ n6", "  n2", "  n5", "⑂ n4", "  n3"]);
	write("4", 12, 1);
	book.moved(a, { key: "f", kind: "transition", left: [path("1", 1, 2), path("4", 12, 12)], shown: [path("5")] });
	book.moved(a, first);
	expect(["⑂ n8", "  n1", "  n7", "⑂ n6", "  n2", "  n5", "⑂ n4", "  n3"]);
});

it("stores a transition's move and closing note together or not at all, and only once", (t) => {
	const dir = mkdtempSync(join(tmpdir(), "notes-"));
	const book = new Book(dir);
	t.after(() => {
		book.db.close();
		rmSync(dir, { recursive: true });
	});
	const a = "a" as SessionId;
	const places = directory([a]);
	const conversation = writer(a, "1").step.conversation;
	const shown = [{ conversation: "d" as Step["conversation"], first: 1 }];
	const move: Move = { key: "a", kind: "transition", left: [{ conversation, first: 2, last: 4 }], shown };
	const long = "x".repeat(16001);
	const transition = () =>
		book.transaction(() => {
			book.moved(a, move);
			book.save(places, { ...writer(a, "1"), first: 2 }, { headline: "H", text: long });
		});
	book.db.exec("CREATE TRIGGER broken BEFORE INSERT ON notes BEGIN SELECT raise(ABORT,'no space'); END");
	assert.throws(transition, /no space/);
	assert.equal(book.current(a), undefined);
	book.db.exec("DROP TRIGGER broken");
	transition();
	transition();
	assert.equal(book.moves(a).length, 1);
	assert.equal(book.visible(places).length, 1);
	assert.doesNotMatch(new Reader(book, places, a).start(), /n1/, "no news for other sessions");
	// Kept whole over the limit, it can still be renamed, pinned and archived. New text has to fit.
	const change = { note: "n1", headline: "Renamed" };
	assert.throws(() => book.save(places, writer(a, "2"), { ...change, text: `${long}y` }), /16,000/);
	book.save(places, writer(a, "3"), { ...change, pinned: true });
	book.save(places, { person: "Jan", archive: true }, { note: "n1" });
	const [note] = book.visible(places, true);
	assert.deepEqual([note?.headline, note?.size, !!note?.pinned], ["Renamed", long.length, true]);
});

it("sets right what is shown once a worker says it again, after a lost report", (t) => {
	const dir = mkdtempSync(join(tmpdir(), "notes-"));
	const book = new Book(dir);
	t.after(() => {
		book.db.close();
		rmSync(dir, { recursive: true });
	});
	const a = "a" as SessionId;
	const places = directory([a]);
	const on = (id: string) => id as Step["conversation"];
	const say = (key: string, id: string) =>
		book.moved(a, { key, kind: "show", left: [], shown: [{ conversation: on(id), first: 1 }] });
	say("open 1", "c");
	for (const [task, id] of [
		["1", "c"],
		["2", "d"],
	] as const)
		book.save(places, { session: a, step: { ...writer(a, task).step, conversation: on(id) } }, { headline: "word" });
	const search = () => new Reader(book, places, a).search({ as: "text", query: "word" }).text!;
	assert.match(search(), /⑂ n2/);
	say("open 2", "d");
	assert.match(search(), /⑂ n1/);
	assert.doesNotMatch(search(), /⑂ n2/);
	assert.match(new Reader(book, places, a).list({ as: "text", of: a }).text!, /\nn2 .*\n⑂ another version\n {2}n1/);
	say("open 3", "d");
	assert.equal(book.moves(a).length, 2);
});

it("numbers by first entry and follows inherited cuts to their owner even after a switch", async () => {
	const { addresses } = await import("../addresses.ts");
	const key = (id: string) => id as Step["conversation"];
	const lines = [
		{ conversation: key("b"), first: 3347, left: { conversation: key("a"), after: 3342 } },
		{ conversation: key("c"), first: 3816, left: { conversation: key("b"), after: 2988 } },
		{ conversation: key("a"), first: 1 },
		{ conversation: key("empty") },
		{ conversation: key("d"), first: 4000 },
	];
	for (const input of [lines, lines.toReversed()])
		assert.deepEqual(
			[...addresses(input).values()].map((x) => x.address),
			["1", "1.1", "1.2", "2"],
		);
});

it("keeps person names, versions one result across two departures and never replays over a later edit", async (t) => {
	const { describe, chapters, index } = await import("../chapters.ts");
	const dir = mkdtempSync(join(tmpdir(), "notes-"));
	const a = "a" as SessionId,
		b = "b" as SessionId,
		places = directory([a, b]);
	let book = new Book(dir);
	t.after(() => {
		book.db.close();
		rmSync(dir, { recursive: true });
	});
	const conversation = writer(a, "1").step.conversation;
	index(book, a, [{ conversation, first: 1, address: "1", name: "Opening" }]);
	const read = () => chapters(book, places, a)[0]!;
	const save = (task: string, headline: string) =>
		describe(book, places, a, conversation, writer(a, task), { name: "Agent", headline, text: task });
	assert.throws(() => describe(book, places, a, conversation, writer(a, "0"), { text: "missing" }), /headline/);
	save("1", "First");
	const old = read();
	describe(book, places, a, conversation, { person: "Jan", base: 1 }, { name: "Human", names: old.names.length });
	save("2", "Second");
	book.db.close();
	book = new Book(dir);
	save("1", "First");
	assert.equal(read().name, "Human");
	assert.equal(read().result?.headline, "Second");
	assert.equal(book.visible(places).length, 1);
	assert.deepEqual(
		book.versions(book.visible(places)[0]!).map((v) => v.text),
		["2", "1"],
	);
	assert.throws(
		() => describe(book, places, a, conversation, { person: "Jan", base: 1 }, { headline: "stale" }),
		/Changed/,
	);
	assert.throws(() => book.save(places, writer(b, "3"), { note: "n1", headline: "foreign" }), /session/);
});
it("keeps the active chapter address on every row and advances past a huge closing note", async (t) => {
	const dir = mkdtempSync(join(tmpdir(), "notes-"));
	const book = new Book(dir);
	t.after(() => {
		book.db.close();
		rmSync(dir, { recursive: true });
	});
	const a = "a" as SessionId,
		places = directory([a]);
	const { index } = await import("../chapters.ts");
	index(book, a, [{ conversation: writer(a, "1").step.conversation, first: 1, address: "1", name: "Opening" }]);
	book.save(places, { ...writer(a, "1"), first: 1 }, { headline: "Long", text: "a".repeat(41000) });
	book.save(places, writer(a, "2"), { headline: "Short" });
	const r = new Reader(book, places, a);
	assert.deepEqual(
		r.list({ of: a }).rows.map((row) => [row.branch, row.left]),
		[
			["1", false],
			["1", false],
		],
	);
	const p = r.read({ notes: ["n1", "n2"] });
	assert.equal(p.rows[0]?.text?.length, 41000);
	assert.deepEqual(p.next?.notes, ["n2"]);
});
it("never widens a shared note when a protected contributor is removed", (t) => {
	const dir = mkdtempSync(join(tmpdir(), "notes-"));
	const book = new Book(dir);
	t.after(() => {
		book.db.close();
		rmSync(dir, { recursive: true });
	});
	const a = "a" as SessionId,
		b = "b" as SessionId;
	const places = directory([a, b], [b]);
	book.save(places, writer(a, "a"), { headline: "shared", text: "red" });
	book.save(places, writer(b, "b"), { note: "n1", edits: [{ old: "red", new: "secret" }] });
	book.remove(b);
	assert.equal(book.visible(directory([a])).length, 0);
	assert.equal(book.find(directory([a]), "n1"), undefined);
});
