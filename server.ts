// Bind all calls to their admitted principal. Only session facts, never a worker route, supply the directory.
// Needs our fork of Pi Roam: session descriptions. Upstream has no such module, so this facet fails to build there.
import "@earendil-works/pi-roam/v1/janbam-fork";
import {
	allow,
	type Context,
	constant,
	defineFacet,
	deny,
	forbidden,
	invalid,
	method,
	obj,
	SessionId,
} from "@earendil-works/pi-roam/v1";
import { ConfigFiles, ServerRuntime, serveSelections } from "@earendil-works/pi-roam/v1/server";
import { SessionDescription, SessionRemoved } from "@earendil-works/pi-roam/v1/server/sessions";
import { boundaries, directory, Sessions } from "./access.ts";
import { chapters, describe, index } from "./chapters.ts";
import { Margins, Notes } from "./contract.ts";
import { servePane } from "./pane.ts";
import { notesPlugin } from "./plugin.ts";
import { Reader } from "./reading.ts";
import { Book, NOT_SEALED } from "./store.ts";

/** The same words for every number, so they reveal nothing. An empty answer would read as "nothing is known". */
const UNAVAILABLE = "Notes of other sessions can't be read right now: the protection settings are unavailable.";
/** Only the permanent-removal hook can discard records. */
const Cleanup = notesPlugin.local("cleanup", {
	version: 1,
	params: {},
	members: { remove: method(obj({ session: SessionId })) },
});
export default defineFacet((host, facet) => {
	serveSelections(host, [Sessions]);
	servePane(host);
	facet.contribute(SessionRemoved, async (session, ctx) => {
		await (await ctx.get(Cleanup, {})).remove({ session }, ctx);
	});
	// The server joins annotations to an already authorized transcript, never to the last editor's session.
	host.serve(
		Margins,
		(_params, self) => {
			const runtime = self.registry(ServerRuntime);
			const book = self.open(
				async () => new Book(runtime.value.dataDir),
				(b) => b.db.close(),
			);
			return {
				get: async ({ session, title }) => {
					const db = book.value;
					const rows = db.db
						.prepare(
							`SELECT n.id,CASE WHEN n.id=(SELECT max(id) FROM notes WHERE owner=n.owner AND branch=n.branch) THEN n.branch END outcome,v.version,v.entry written,v.person,v.headline,v.text,v.time,v.author,(SELECT json_group_array(DISTINCT source) FROM versions WHERE id=n.id AND source<>'') writers,o.entry,o.conversation FROM notes n JOIN latest v USING(id) JOIN versions o ON o.id=n.id AND o.version=(SELECT min(version) FROM versions WHERE id=n.id AND source=n.owner) WHERE n.owner=? AND NOT n.archived AND ${NOT_SEALED}`,
						)
						.all(session);
					return {
						chapters: chapters(db, new Map([[session, { title }]]), session, true),
						notes: rows.map((r) => ({
							note: `n${r.id}`,
							writers: JSON.parse(String(r.writers)),
							// A legacy session can have a closing note long before its worker publishes origins.
							...(r.outcome
								? {
										outcome: {
											conversation: String(r.outcome) as import("./contract.ts").Step["conversation"],
											version: Number(r.version),
											entry: Number(r.written),
											...(r.person ? { editedAt: Number(r.time) } : {}),
										},
									}
								: {}),
							headline: String(r.headline),
							text: String(r.text),
							at: Number(r.time),
							by: String(r.author),
							conversation: String(r.conversation) as import("./contract.ts").Step["conversation"],
							step: Number(r.entry),
						})),
					};
				},
			};
		},
		{ untraced: true },
	);
	host.serve(Cleanup, (_params, self) => {
		const runtime = self.registry(ServerRuntime);
		const book = self.open(
			async () => new Book(runtime.value.dataDir),
			(b) => b.db.close(),
		);
		return {
			remove: async ({ session }) => {
				book.value.remove(session);
				return null;
			},
		};
	});
	host.serve(
		Notes,
		(_params, principal, _admitted, self) => {
			if (principal.kind !== "worker") throw forbidden("Session only");
			const { session } = principal;
			const runtime = self.registry(ServerRuntime);
			const files = self.registry(ConfigFiles);
			const book = self.open(
				async () => new Book(runtime.value.dataDir),
				(b) => b.db.close(),
			);
			const run = <T>(ctx: Context, fn: (reader: Reader, walls: boolean) => T) =>
				runtime.value.host.root(async (root) => {
					return directory(
						root,
						runtime.value.host,
						principal,
						() => boundaries(files.value, runtime.value.config),
						book.value,
						(places, walls) => {
							if (!places.has(session)) throw forbidden("Session not available");
							return fn(new Reader(book.value, places, session), walls);
						},
					);
				}, ctx);
			/** Refuse rather than answer from the caller's own session alone. */
			const across = <T>(ctx: Context, fn: (reader: Reader) => T) =>
				run(ctx, (r, walls) => {
					if (!walls) throw invalid("args", UNAVAILABLE);
					return fn(r);
				});
			return {
				// The same Durable tool task may come back after the move, or after this commit: it changes nothing then.
				chapters: ({ origins }, ctx) =>
					run(ctx, (r) => {
						if (origins) r.book.transaction(() => index(r.book, session, origins));
						return chapters(r.book, r.directory, session);
					}),
				describe: ({ origins, step, conversation, change }, ctx) =>
					run(ctx, (r) =>
						r.book.transaction(() => {
							index(r.book, session, origins);
							return describe(r.book, r.directory, session, conversation, { session, step }, change);
						}),
					),
				moved: ({ move: { origins, ...move }, closing, recover = [] }, ctx) =>
					run(ctx, (r) => {
						const refusal = r.book.transaction(() => {
							index(r.book, session, origins ?? []);
							r.book.moved(session, move);
							for (const letter of closing ? [...recover, closing] : recover) {
								const { step, first, headline, message } = letter;
								// Pre-index workers used the old move shape. Keep accepting their final reports during reload.
								if (!origins) {
									r.book.save(r.directory, { session, step, first }, { headline, text: message });
									continue;
								}
								// Even the first delivery may arrive after work on the destination. A replay already recorded is a success.
								if (
									r.book.db
										.prepare("SELECT 1 FROM descriptions WHERE session=? AND task=?")
										.get(session, step.task)
								)
									continue;
								const latest = r.book.db
									.prepare(
										"SELECT archived,entry,person,time FROM notes JOIN latest USING(id) WHERE owner=? AND branch=? ORDER BY id DESC LIMIT 1",
									)
									.get(session, step.conversation);
								if (
									latest &&
									(latest.archived ||
										(latest.person
											? Number(latest.time) >= (step.at ?? letter.at ?? 0)
											: Number(latest.entry) >= step.entry))
								) {
									if (letter === closing) return latest.archived ? "archived" : "newer";
									continue;
								}
								describe(
									r.book,
									r.directory,
									session,
									step.conversation,
									{ session, step, first },
									{ headline, text: message },
								);
							}
						});
						// Report the missing note only after committing the move and the new address.
						if (refusal)
							throw invalid(
								"args",
								`Moved; kept the ${refusal} branch result. The message remains in the letter.`,
							);
						return null;
					}),
				// Even a visible note cannot give a destination in somebody else's transcript.
				destination: ({ note }, ctx) =>
					run(ctx, (r) => {
						const n = r.book.find(r.directory, note);
						return n && !n.archived && n.source === session ? n.entry : null;
					}),
				carry: (args, ctx) => run(ctx, (r) => r.carry(args)),
				list: (args, ctx) => across(ctx, (r) => r.list(args)),
				read: (args, ctx) => across(ctx, (r) => r.read(args)),
				search: (args, ctx) => across(ctx, (r) => r.search(args)),
				start: (args, ctx) => run(ctx, (r, walls) => (walls ? r.start(args) : null)),
				save: async ({ step, change }, ctx) => {
					const { session: description, ...fields } = change;
					if (
						description &&
						((!description.title?.trim() && description.summary === undefined) ||
							description.title?.trim() === "")
					)
						throw invalid("args", "Give a title or summary.");
					let text = "";
					const saved =
						description && !Object.keys(fields).length
							? undefined
							: await (change.note === undefined ? run : across)(ctx, (r) => {
									const receipt = r.book.save(r.directory, { session, step }, change);
									const { headline, owner } = r.book.find(r.directory, receipt.note)!;
									text = `${receipt.note} saved${receipt.version > 1 ? `, version ${receipt.version}` : ""}.`;
									if (r.directory.get(owner)!.private)
										text += " This session is Private: only its own agents can read the note.";
									// Others often see only the headline, so a new text under an old one goes unnoticed.
									if (change.headline === undefined && (change.text !== undefined || change.edits))
										text += ` The headline is still ${JSON.stringify(headline)}. Does it say what is known now? If not, change it too.`;
									return receipt;
								});
					if (description) {
						// Session metadata has its own compare-and-set. A retry of the same note task cannot append twice.
						try {
							const result = await (await ctx.get(SessionDescription, {})).set({ session, ...description }, ctx);
							text +=
								description.title && result === "kept"
									? " Title unchanged: a person named this session."
									: " Session updated.";
							if (description.summary !== undefined && description.title && result === "kept")
								text += " Summary saved.";
						} catch (error) {
							if (!saved) throw error;
							text += " Session update incomplete; retry with session only.";
						}
					}
					return { text: text.trim(), ...saved };
				},
			};
		},
		{ admit: (_params, p) => constant(p.kind === "worker" ? allow({}) : deny("Session only")), untraced: true },
	);
});
