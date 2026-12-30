// A real note from a synthetic session; no live agent or provider.
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { BACKGROUND_CONTEXT as c, sessionOf, until } from "@earendil-works/pi-roam/v1";
import { ServerRuntime } from "@earendil-works/pi-roam/v1/server";
import { AgentKind, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { caseServer, ids, owner, thingsStore, within } from "@earendil-works/pi-roam/v1/testing";
import { Notes, Pane } from "../contract.ts";

/** Note n1, by the agent of a new session. */
export async function writeNote() {
	const t = caseServer();
	// Open the test Pi to native readers without enabling hosted inference.
	await writeFile(join(t.dataDir, "janbam.sessionfinder.json"), JSON.stringify({ protected: [] }));
	await (await t.host.registry(ServerRuntime, c)).value.config.reconcile(c);
	const store = await thingsStore(t.host, c);
	const jan = await owner(t, c);
	const session = sessionOf(
		await store.makeWorkspace(
			{
				workspace: store.pi,
				kind: SessionWorkspace.name,
				name: "Test",
				by: { kind: "person", person: jan.person },
				input: { shared: true, model: null, location: null },
			},
			c,
		),
	);
	const agent = (await store.placesIn(session, c)).find((p) => p.kind === AgentKind.name)!;
	await until(store.madePending, (rows) => rows.every((r) => r.thing !== agent.thing), within("agent ready", c));
	await t.host.root(
		async (ctx) =>
			(await ctx.get(Notes, {})).save(
				{
					change: { headline: "First" },
					step: { conversation: ids.conversation("1"), entry: 1, model: "Agent", task: "1" },
				},
				ctx,
			),
		c,
		{ principal: { kind: "worker", session } },
	);
	return session;
}

/** Somebody else commits version 2 between opening and saving. */
export async function overtake() {
	const t = caseServer();
	const editor = await (await t.client(await owner(t, c), c)).get(Pane, {}, c);
	await editor.save({ note: "n1", base: 1, text: "Their change" }, c);
}
