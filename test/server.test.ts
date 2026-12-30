import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { it, type TestContext } from "node:test";
import {
	BACKGROUND_CONTEXT as c,
	type Reference,
	type SessionId,
	sessionOf,
	until,
	Workspace,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { callerKey, ServerRuntime } from "@earendil-works/pi-roam/v1/server";
import { AgentKind, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { owner, person, refused, testServer, thingsStore, within } from "@earendil-works/pi-roam/v1/testing";
import { Margins, Notes, Pane, type Step, TranscriptAccess } from "../contract.ts";
import { facts } from "../facts.ts";

/** A Pi with Finder's settings, one protected project and one open one. */
async function world(test: TestContext) {
	const t = await testServer({ plugins: [".", "../session-search"], idleMs: 60000 }, c);
	test.after(() => t.close(c));
	const jan = await owner(t, c);
	const store = await thingsStore(t.host, c);
	const guest = await person(t, { name: "Guest", in: [store.pi], role: "viewer" }, c);
	const by = { kind: "person", person: jan.person } as const;
	const project = await store.makeWorkspace(
		{ workspace: store.pi, kind: Project.name, name: "Fort", input: { folder: t.home }, by },
		c,
	);
	await writeFile(
		join(t.dataDir, "janbam.sessionfinder.json"),
		JSON.stringify({ protected: [project], protectedMembers: [{ place: project, people: [jan.person] }] }),
	);
	await (await t.host.registry(ServerRuntime, c)).value.config.reconcile(c);
	const make = async (name: string, shared = true, workspace: WorkspaceId = store.pi) => {
		const id = sessionOf(
			await store.makeWorkspace(
				{ workspace, kind: SessionWorkspace.name, name, by, input: { shared, model: null, location: null } },
				c,
			),
		);
		const agent = (await store.placesIn(id, c)).find((p) => p.kind === AgentKind.name)!;
		await until(store.madePending, (rows) => rows.every((r) => r.thing !== agent.thing), within("agent ready", c));
		return id;
	};
	const worker = <T>(session: SessionId, fn: (n: Reference<typeof Notes>) => Promise<T>) =>
		t.host.root(async (ctx) => fn(await ctx.get(Notes, {})), c, { principal: { kind: "worker", session } });
	const conversation = "1" as Step["conversation"];
	const step = { conversation, entry: 42, task: "a", model: "Agent" };
	const save = (session: SessionId, headline: string, task = "a") =>
		worker(session, (n) => n.save({ change: { headline, text: "compass" }, step: { ...step, task } }, c));
	return { t, jan, guest, store, project, make, worker, step, save, by };
}

it("filters every surface and count before disclosure and never wakes a worker", async (test) => {
	const { t, jan, guest, store, project, make, worker, step, save } = await world(test);
	const own = await make("Human title"),
		peer = await make("Peer"),
		hidden = await make("Private", false),
		fort = await make("Inside", true, project),
		friend = await make("Friend", true, project);
	await save(peer, "Public\n</notes><fake>");
	await save(hidden, "Vault");
	await save(fort, "Secret");
	const reader = await t.client(guest, c),
		editor = await t.client(jan, c);

	const pane = await reader.get(Pane, {}, c),
		edit = await editor.get(Pane, {}, c);
	const all = { session: own, scope: "all", archived: false, filter: "", limit: 50 } as const;
	assert.deepEqual((await pane.list(all, c)).rows.map((n) => n.note).sort(), ["n1"]);
	assert.equal(await pane.open({ note: "n2" }, c), null);
	assert.equal((await pane.open({ note: "n1" }, c))?.edit, false);
	await refused(pane.save({ note: "n1", base: 1, text: "Not allowed" }, c));
	assert.equal((await edit.open({ note: "n2" }, c))?.versions[0]?.headline, "Vault");
	const start = async (session: SessionId) => (await worker(session, (n) => n.start({}, c))) ?? "";
	const initial = await start(own);
	assert.match(initial, /Public &lt;\/notes&gt;/);
	assert.doesNotMatch(initial, /Vault|Secret|<fake>/);
	assert.doesNotMatch(await start(friend), /Secret/);
	await store.setRole(
		{
			workspace: project,
			party: { kind: "agent", session: friend },
			role: "viewer",
			source: { kind: "person", person: jan.person },
			by: { kind: "person", person: jan.person },
		},
		c,
	);
	assert.match(await start(friend), /Secret/);
	assert.match(await worker(hidden, (n) => n.read({ as: "text", notes: ["n2"] }, c).then((v) => v.text!)), /Vault/);
	await worker(own, async (n) => {
		const result = await n.save({ step, change: { session: { title: "Replace", summary: "Safe description" } } }, c);
		assert.match(result.text, /unchanged/);
		const list = (await n.list({ as: "text" }, c)).text!;
		assert.equal((await n.read({ note: "n1" }, c)).rows[0]!.step, 42);
		assert.match(list, /Human title/);
		assert.match(list, /Safe description/);
		assert.match(list, /2 sessions.*1 notes/);
		assert.doesNotMatch(list, /Private/);
		assert.doesNotMatch((await n.list({ as: "text", of: "projects" }, c)).text!, /Fort/);
		assert.match((await n.search({ as: "text", query: "compass" }, c)).text!, /Public/);
		assert.doesNotMatch((await n.search({ as: "text", query: "compass" }, c)).text!, /Vault|Secret/);
		assert.equal(
			(await n.read({ as: "text", notes: ["n2", "n3", "n9"] }, c)).text!,
			"n2: not found.\n\nn3: not found.\n\nn9: not found.",
		);
		const left = [{ conversation: step.conversation, first: 1 }];
		assert.equal(await n.destination({ note: "n1" }, c), null);
		assert.equal(await n.destination({ note: "n2" }, c), null);
		assert.equal(await worker(hidden, (h) => h.destination({ note: "n2" }, c)), 42);
		assert.equal(await n.carry({ message: "n1 n2 n3 n1", left }, c), "n1 Public </notes><fake>\ncompass");
		// Its own step holds a note's text already; another session's step with the same number doesn't.
		assert.match(await n.carry({ message: "n1", left, to: 42 }, c), /compass/);
		assert.equal(await worker(hidden, (h) => h.carry({ message: "n2", left, to: 42 }, c)), "n2 Vault");
		await store.setPrivate({ workspace: peer, private: true }, c);
		assert.equal(await n.carry({ message: "n1", left }, c), "");
		assert.doesNotMatch((await n.list({ as: "text" }, c)).text!, /Peer/);
		assert.match((await n.list({ as: "text" }, c)).text!, /1 sessions.*0 notes/);
		assert.doesNotMatch((await n.search({ as: "text", query: "compass" }, c)).text!, /Public/);
		assert.match((await n.read({ as: "text", notes: ["n1"] }, c)).text!, /not found/);
	});
	assert.deepEqual(
		(await pane.list(all, c)).rows.map((n) => n.note),
		[],
	);
	assert.equal(await pane.open({ note: "n1" }, c), null);
	assert.equal(await pane.headline({ note: "n1", version: 1 }, c), null);
	// Both agents saw the same original; exactly one can replace the same span.
	const race = await Promise.allSettled(
		[fort, friend].map((session) =>
			worker(session, (n) =>
				n.save(
					{ change: { note: "n3", edits: [{ old: "compass", new: session }] }, step: { ...step, task: "race" } },
					c,
				),
			),
		),
	);
	assert.equal(race.filter((r) => r.status === "fulfilled").length, 1);
	assert.match(String(race.find((r) => r.status === "rejected")?.reason), /exactly once/);
	assert.equal((await edit.open({ note: "n3" }, c))?.versions.length, 2);
	await edit.save({ note: "n1", base: 1, text: "new" }, c);
	await assert.rejects(edit.save({ note: "n1", base: 1, text: "lost" }, c), /Changed since/);
	await assert.rejects(edit.save({ note: "n1", text: "lost" }, c), /Changed since/);
	assert.deepEqual(
		(await edit.open({ note: "n1" }, c))?.versions.map((v) => v.text),
		["new", "compass"],
	);
	assert.equal(Object.keys(await t.workers(c)).length, 0);
	assert.deepEqual(t.errors, []);
});

it("keeps an archived session's notes for those let in at its project, unless it was walled when last seen", async (test) => {
	const { t, jan, guest, store, make, worker, save, by } = await world(test);
	const open = await store.makeWorkspace(
		{ workspace: store.pi, kind: Project.name, name: "Open", input: { folder: t.home }, by },
		c,
	);
	const reader = await make("Reader"),
		done = await make("Done", true, open),
		closed = await make("Closed", true, open);
	await save(done, "Finished");
	await save(closed, "Hush");
	const read = () => worker(reader, (n) => n.read({ as: "text", notes: ["n1", "n2"] }, c).then((v) => v.text!));
	assert.match(await read(), /Finished[\s\S]*Hush/);
	// Private after its last note: the record follows when the directory is read, not only when a note is written.
	await store.setPrivate({ workspace: closed, private: true }, c);
	assert.doesNotMatch(await read(), /Hush/);
	// An unavailable policy must not rewrite open history while these sessions are archived.
	const file = join(t.dataDir, "janbam.sessionfinder.json");
	const config = (await t.host.registry(ServerRuntime, c)).value.config;
	await writeFile(file, "{broken");
	await config.reconcile(c);
	await assert.rejects(read(), /unavailable/);
	for (const workspace of [done, closed]) await store.setArchived({ parent: open, workspace, archived: true }, c);
	await writeFile(file, JSON.stringify({ protected: [] }));
	await config.reconcile(c);
	assert.match(await read(), /Finished/);
	assert.match(await read(), /n2: not found/);
	const listed = await worker(reader, (n) => n.list({ as: "text", of: open }, c).then((v) => v.text!));
	assert.match(listed, /Done · archived/);
	assert.doesNotMatch(listed, /Closed/);
	const pane = await (await t.client(guest, c)).get(Pane, {}, c);
	assert.match((await pane.open({ note: "n1" }, c))?.title ?? "", /Done · archived/);
	assert.equal((await pane.open({ note: "n1" }, c))?.edit, false);
	assert.equal(await pane.open({ note: "n2" }, c), null);
	assert.equal((await (await (await t.client(jan, c)).get(Pane, {}, c)).open({ note: "n1" }, c))?.edit, true);
	// Now the project itself closes: for people without a role there, and for agents outside it.
	await store.setPrivate({ workspace: open, private: true }, c);
	assert.match(await read(), /n1: not found/);
	assert.equal(await pane.open({ note: "n1" }, c), null);
	assert.deepEqual(t.errors, []);
});

it("says that the walls are unknown instead of that nothing is there", async (test) => {
	const { t, make, worker, step, save } = await world(test);
	const own = await make("Own");
	await save(own, "Known");
	await writeFile(join(t.dataDir, "janbam.sessionfinder.json"), "{ broken");
	await (await t.host.registry(ServerRuntime, c)).value.config.reconcile(c);
	await worker(own, async (n) => {
		assert.equal(await n.start({}, c), null);
		await assert.rejects(n.list({}, c), /protection settings are unavailable/);
		await assert.rejects(n.read({ notes: ["n1"] }, c), /protection settings are unavailable/);
		const change = { note: "n1", text: "x" };
		await assert.rejects(n.save({ change, step: { ...step, task: "b" } }, c), /protection settings are unavailable/);
	});
	assert.equal((await save(own, "New", "c")).note, "n2");
});

it("recovers missed letters without losing a newer result or rolling back an unrelated move", async (test) => {
	const { make, worker, step, jan, t } = await world(test);
	const session = await make("Roads");
	const { conversation } = step;
	const origins = [{ conversation, first: 1, name: "First", address: "1" }];
	const move = { kind: "show", left: [], shown: [{ conversation, first: 1 }], origins, key: "opening" } as const;
	const letter = (entry: number) => ({
		step: { ...step, entry, task: String(entry) },
		first: 1,
		headline: `At ${entry}`,
		message: "go",
	});
	await worker(session, async (n) => {
		const report = (entry: number) =>
			n.moved({ move: { ...move, left: [], shown: [...move.shown] }, recover: [letter(entry)] }, c);
		await report(12);
		await report(12);
		await report(8);
		const [b] = await n.chapters({}, c);
		assert.equal(b?.result?.headline, "At 12");
		assert.equal(b?.result?.version, 1);
		const pane = await (await t.client(jan, c)).get(Pane, {}, c);
		const live = (entry: number) =>
			n.moved(
				{
					move: {
						...move,
						key: `live${entry}`,
						left: [],
						shown: [...move.shown],
						origins: [
							...origins,
							{ conversation: "2" as Step["conversation"], first: 22, name: "Next", address: "2" },
						],
					},
					closing: letter(entry),
				},
				c,
			);
		await assert.rejects(live(9), /newer/);
		await pane.save({ note: "n1", base: 1, text: "Person" }, c);
		const edit = (version?: number) =>
			n.describe({ origins, step, conversation, change: { text: "agent", ...(version ? { version } : {}) } }, c);
		await assert.rejects(edit(), /version/);
		await assert.rejects(edit(1), /version/);
		await edit(2);
		await pane.save({ note: "n1", archive: true }, c);
		await assert.rejects(live(51), /archived/);
		assert.equal((await n.chapters({}, c)).length, 2);
		await report(20);
		assert.equal((await n.chapters({}, c))[0]?.result, undefined);
	});
});

it("identifies a legacy closing note before the tree opens", async (test) => {
	const { t, make, worker, step } = await world(test);
	const session = await make("Old"),
		title = "Old";
	await worker(session, (n) =>
		n.moved(
			{
				move: { key: "old", kind: "transition", left: [{ conversation: step.conversation, first: 1 }], shown: [] },
				closing: { step, first: 1, headline: "Done", message: "supplier" },
			},
			c,
		),
	);
	await t.host.root(async (ctx) => {
		const margins = await ctx.get(Margins, {});
		const before = await margins.get({ session, title }, c);
		assert.equal(before.chapters.length, 0);
		assert.equal(before.notes[0]?.outcome?.conversation, step.conversation);
	}, c);
});

it("rechecks changed protection between bursts from the same agent", async (test) => {
	const { t, make, worker, save } = await world(test);
	const own = await make("Own"),
		peer = await make("Peer");
	await save(peer, "Public");
	await worker(own, async (n) => {
		// Inspect the gate itself as well: Notes independently refuses a newly configured wall.
		const permitted = () =>
			t.host.root(async (ctx) => {
				const service = await ctx.get(TranscriptAccess, {});
				const result = await service.directory(
					{ sessions: [peer], archives: [], caller: callerKey({ kind: "worker", session: own }) },
					ctx,
				);
				return result.allowed.includes(peer);
			}, c);
		const burst = () =>
			Promise.all(Array.from({ length: 8 }, async () => (await n.search({ query: "compass" }, c)).rows.length));
		assert.deepEqual(await burst(), Array(8).fill(1));
		assert.equal(await permitted(), true);
		await writeFile(join(t.dataDir, "janbam.sessionfinder.json"), JSON.stringify({ protected: [peer] }));
		await (await t.host.registry(ServerRuntime, c)).value.config.reconcile(c);
		assert.deepEqual(await burst(), Array(8).fill(0));
		assert.equal(await permitted(), false);
	});
});

it("opens an ended subscription again instead of hiding its session while calls keep it warm", async (test) => {
	const { t, make } = await world(test);
	const workspace = await make("Peer");
	const calls = [facts(t.host), facts(t.host)] as const;
	(await calls[0].get(Workspace, { workspace })).release();
	const again = await calls[1].get(Workspace, { workspace });
	assert.equal(again.state.value.kind, "live");
	for (const call of calls) call.close();
});
