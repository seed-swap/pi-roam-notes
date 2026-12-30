// The start section as a model gets it: a real worker on a scripted model, beside other sessions that come and go.
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as c, type SessionId, sessionOf } from "@earendil-works/pi-roam/v1";
import { conversationKey } from "@earendil-works/pi-roam/v1/harness";
import { ServerRuntime, uuidv7 } from "@earendil-works/pi-roam/v1/server";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { owner, TEST_MODEL_PROVIDER, testHarness, testServer, thingsStore } from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage } from "@earendil-works/pi-roam/v1/worker";
import { Notes, type Step } from "../contract.ts";

it("keeps a conversation's start whatever becomes of the other sessions, in a fork too, and has none before the walls are known", async (test) => {
	const t = await testServer({ plugins: [".", "../session-search", TEST_MODEL_PROVIDER] }, c);
	test.after(() => t.close(c));
	const h = await testHarness(t, { plugins: ["."] }, c);
	test.after(() => h.close(c));
	const jan = await owner(t, c);
	const by = { kind: "person", person: jan.person } as const;
	const store = await thingsStore(t.host, c);
	const make = async (name: string) =>
		sessionOf(
			await store.makeWorkspace(
				{
					workspace: store.pi,
					kind: SessionWorkspace.name,
					name,
					by,
					input: { shared: true, model: null, location: null },
				},
				c,
			),
		);
	const save = (session: SessionId, headline: string, task: string) =>
		t.host.root(
			async (ctx) =>
				(await ctx.get(Notes, {})).save(
					{
						change: { headline },
						step: { conversation: "1" as Step["conversation"], entry: 1, model: "M", task },
					},
					ctx,
				),
			c,
			{ principal: { kind: "worker", session } },
		);
	const writer = await make("Writer"),
		bystander = await make("Bystander");
	await save(writer, "The clock ran ahead", "1");

	h.respond([fauxAssistantMessage("one"), fauxAssistantMessage("two"), fauxAssistantMessage("three")]);
	await h.ask("Before there are settings", c);
	assert.equal(h.sections().get("notes"), undefined);
	await writeFile(join(t.dataDir, "janbam.sessionfinder.json"), JSON.stringify({ protected: [] }));
	await (await t.host.registry(ServerRuntime, c)).value.config.reconcile(c);
	await h.ask("Now they are known", c);
	const start = h.sections().get("notes");
	assert.match(start ?? "", /3 sessions, 1 notes[\s\S]*The clock ran ahead/);

	// One session without any note leaves; the one whose headline was shown closes and gets another note.
	await store.setArchived({ parent: store.pi, workspace: bystander, archived: true }, c);
	await store.setPrivate({ workspace: writer, private: true }, c);
	await save(writer, "Later", "2");
	await h.ask("Afterwards", c);
	assert.equal(h.sections().get("notes"), start);

	const open = await h.harness(c);
	const main = await open.durable.root(c);
	const at = (await main.entries({}, 1, undefined, c)).items[0]!.id;
	const fork = await main.fork(at, { ownership: { kind: "ownerless" } }, c);
	let sent = "";
	h.respond([
		(context) => {
			sent = JSON.stringify(context.messages);
			return fauxAssistantMessage("forked");
		},
	]);
	const id = await open.submit(
		conversationKey(fork.id),
		{ text: "In the fork", requestId: uuidv7(), author: { kind: "person", person: jan.person, name: "Jan" } },
		c,
	);
	await (await open.durable.submission(id, c))!.wait(c);
	assert.match(sent, /The clock ran ahead/);
	// Sent once, as inherited: no second system entry with another text.
	assert.equal(sent.split("<notes>").length, 2);
	assert.doesNotMatch(sent, /Later/);
});
