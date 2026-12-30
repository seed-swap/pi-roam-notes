// A person can request a list or one history. Never send a hidden session's name or link to the page.
import {
	allow,
	type Context,
	constant,
	deny,
	type FacetHost,
	forbidden,
	invalid,
	type PiRoamPrincipal,
} from "@earendil-works/pi-roam/v1";
import { ConfigFiles, People, ServerRuntime } from "@earendil-works/pi-roam/v1/server";
import { boundaries, type Directory, directory, type Place } from "./access.ts";
import { branches } from "./branches.ts";
import { chapters, describe } from "./chapters.ts";
import { Pane } from "./contract.ts";
import { Book } from "./store.ts";

/** A session's title in a list. */
function named(p: Place) {
	return p.archived ? `${p.title} · archived` : p.title;
}
/** Person access is native Read and Editor on the note's original session, including for protected projects. */
export function servePane(host: FacetHost<PiRoamPrincipal>) {
	host.serve(
		Pane,
		(_params, principal, _admitted, self) => {
			if (principal.kind !== "person") throw forbidden("Person only");
			const runtime = self.registry(ServerRuntime);
			const files = self.registry(ConfigFiles);
			const book = self.open(
				async () => new Book(runtime.value.dataDir),
				(b) => b.db.close(),
			);
			const run = <T>(ctx: Context, fn: (places: Directory, book: Book) => T) =>
				runtime.value.host.root(
					(root) =>
						directory(
							root,
							runtime.value.host,
							principal,
							() => boundaries(files.value, runtime.value.config),
							book.value,
							(places) => fn(places, book.value),
						),
					ctx,
				);
			return {
				chapters: ({ session }, ctx) =>
					run(ctx, (places, book) => ({
						edit: !!places.get(session)?.edit,
						rows: chapters(book, places, session),
					})),
				describe: async ({ session, conversation, base, names, change }, ctx) => {
					const author = await (await ctx.get(People, {})).named({ person: principal.person }, ctx);
					if (!author) throw invalid("args", "Unknown person.");
					return run(ctx, (places, book) => {
						describe(book, places, session, conversation, { person: author.name, base }, { ...change, names });
						return null;
					});
				},
				list: ({ session, scope, archived, filter, limit }, ctx) =>
					run(ctx, (places, book) => {
						const here = places.get(session);
						if (!here) return { rows: [], more: false };
						// Each word may be in the row or begin a word of the text, which only the index reads.
						const words = (filter.toLowerCase().match(/\S+/g) ?? []).map((word) => {
							const terms = word.match(/[\p{L}\p{N}]+/gu);
							return { word, hits: terms && book.hits(terms) };
						});
						const rows = book
							.visible(places, archived)
							.filter((n) => {
								const p = places.get(n.owner)!;
								if (
									(scope === "session" && !n.writers.includes(session)) ||
									(scope === "project" && here.project !== p.project)
								)
									return false;
								// Every jump leaves one: among other sessions' findings they are noise until somebody looks for them.
								if (scope !== "session" && n.closes !== null && !n.pinned && !archived && !words.length)
									return false;
								const corpus = `n${n.id} ${p.title} ${n.headline}`.toLowerCase();
								return words.every((w) => corpus.includes(w.word) || w.hits?.has(n.id));
							})
							.sort((a, b) => b.pinned - a.pinned);
						return {
							rows: (scope === "session"
								? branches(book, session, rows, places)
								: rows.map((note) => ({ note, branch: undefined }))
							)
								.slice(0, limit)
								.map(({ note: n, branch }) => ({
									...(branch === undefined ? {} : { branch }),
									note: `n${n.id}`,
									headline: n.headline,
									...(scope === "session" ? {} : { title: named(places.get(n.owner)!) }),
									time: n.time,
									pinned: !!n.pinned,
									closing: n.closes !== null,
								})),
							more: rows.length > limit,
						};
					}),
				// Read both the transcript and the note as this person. A person edit reuses a step.
				marks: ({ session }, ctx) =>
					run(ctx, (places, book) => {
						if (!places.has(session)) return [];
						return book
							.visible(places)
							.filter((n) => n.writers.includes(session))
							.flatMap((n) => {
								const entries = new Set(
									book
										.versions(n)
										.filter((v) => v.source === session)
										.map((v) => v.entry),
								);
								return [...entries].map((entry) => ({ note: `n${n.id}`, entry }));
							});
					}),
				// An edit or pin may have inherited a headline from a session the person cannot read.
				headline: ({ note, version }, ctx) =>
					run(ctx, (places, book) => {
						const n = book.find(places, note);
						if (!n) return null;
						return n.version === version
							? n.headline
							: (book.versions(n).find((v) => v.version === version)?.headline ?? null);
					}),
				open: ({ note }, ctx) =>
					run(ctx, (places, book) => {
						const n = book.find(places, note);
						if (!n) return null;
						const owner = places.get(n.owner)!;
						return {
							note,
							title: named(owner),
							edit: owner.edit,
							archived: !!n.archived,
							pinned: !!n.pinned,
							by: n.by,
							versions: book
								.versions(n)
								.map(({ version, author, headline, text, time, source, conversation, entry }) => ({
									version,
									author,
									headline,
									text,
									time,
									// An archived session's transcript can't be opened.
									...(places.get(source)?.archived === false
										? { link: { session: source, conversation, entry } }
										: {}),
								})),
						};
					}),
				save: async ({ note, base, archive, ...change }, ctx) => {
					const author = await (await ctx.get(People, {})).named({ person: principal.person }, ctx);
					if (!author) throw invalid("args", "Unknown person.");
					return run(ctx, (places, book) => {
						book.save(places, { person: author.name, base, archive }, { note, ...change });
						return null;
					});
				},
			};
		},
		{ admit: (_params, p) => constant(p.kind === "person" ? allow({}) : deny("Person only")), untraced: true },
	);
}
