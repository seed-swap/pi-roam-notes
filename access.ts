// Decide visibility from server facts at the point of use; no path here reaches a session worker.
import {
	awaitWithContext,
	type Ctx,
	isChordError,
	PI_WORKSPACE,
	type PiRoamPrincipal,
	type Reference,
	SelectionList,
	type SessionId,
	sessionOf,
	Workspace,
	type WorkspaceId,
	withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import {
	type ConfigCandidates,
	type ConfigFileDef,
	callerKey,
	type ServerConfig,
	SessionAccess,
	Things,
} from "@earendil-works/pi-roam/v1/server";
import { type SessionSummary, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { TranscriptAccess } from "./contract.ts";
import { facts } from "./facts.ts";
import { notesPlugin } from "./plugin.ts";
import type { Book } from "./store.ts";

/** Only server-side session facts; never a transcript or a worker hold. */
export const Sessions = notesPlugin.selection("sessions", { kinds: [SessionWorkspace], depth: "everything", sort: [] });
/** The fields safe to use in lists, links and counts. */
export type Place = {
	id: SessionId;
	title: string;
	summary: string;
	time: number;
	working: boolean;
	project: string;
	name: string;
	/** The project, or Pi itself outside projects. */
	place: WorkspaceId;
	edit: boolean;
	archived: boolean;
	/** Private or behind a protected place, or not known to be open. */
	walled: boolean;
	/** A Private session itself: no other session's agents get in. */
	private: boolean;
};
/** Only visible sessions, including the caller for agent requests. */
export type Directory = Map<SessionId, Place>;

/** Use Finder's own validated declaration, including device exclusions. No reliable settings means no cross-session access. */
export function boundaries(files: ConfigCandidates, config: ServerConfig) {
	const defs = files.get("janbam.sessionfinder.json");
	if (defs?.length !== 1) return null;
	// The registry erases the phantom layer types. Narrow the values before trusting the field we share.
	const state = config.state(defs[0]!.token as ConfigFileDef<unknown, unknown>);
	if (!state || state.problems.length || state.layers.pi.kind !== "read" || state.layers.admin.kind === "unreadable")
		return null;
	const ids = new Set<string>();
	for (const layer of Object.values(state.layers)) {
		if (layer.kind !== "read") continue;
		const value = layer.value;
		if (!value || typeof value !== "object" || !("protected" in value) || !Array.isArray(value.protected))
			return null;
		for (const id of value.protected) {
			if (typeof id !== "string") return null;
			ids.add(id);
		}
	}
	return ids;
}

/** A place that goes away between a list and its hold is no place of the caller's, and no failure of the call. */
async function given<T>(hold: Promise<T>): Promise<T | undefined> {
	try {
		return await hold;
	} catch (error) {
		if (isChordError(error, "forbidden")) return undefined;
		throw error;
	}
}

/** Keep references in the request's server scope until all asynchronous lookups finish. */
export async function directory<T>(
	ctx: Ctx<PiRoamPrincipal>,
	host: import("@earendil-works/pi-roam/v1/server").ServerRuntime["host"],
	principal: PiRoamPrincipal,
	walls: () => Set<string> | null,
	book: Book,
	use: (places: Directory, walls: boolean) => T,
) {
	const list = await ctx.get(SelectionList, {
		screen: notesPlugin.id("directory"),
		selection: Sessions.name,
		workspace: PI_WORKSPACE,
	});
	const subscriptions = facts(host);
	const watch = await list.list.watch(ctx);
	watch.start(async () => {});
	try {
		while (list.list.value.moreAfter) await list.more(ctx);
		const places = new Map<WorkspaceId, Reference<typeof Workspace>>();
		const grants = new Map<SessionId, Reference<typeof SessionAccess> | undefined>();
		const hold = async (from: WorkspaceId) => {
			let key: WorkspaceId | null = from;
			while (key && !places.has(key)) {
				const place: Reference<typeof Workspace> | undefined = await given(
					subscriptions.get(Workspace, { workspace: key }),
				);
				if (!place) return;
				places.set(key, place);
				key = place.info.value.parent;
			}
		};
		const sessions = list.list.value.rows.map((row) => sessionOf(row.row as WorkspaceId));
		// Share parent lookups. A move onto an unexamined path will fail closed below.
		await Promise.all(
			sessions.map(async (id) => {
				if (principal.kind === "person")
					grants.set(
						id,
						await given(subscriptions.get(SessionAccess, { session: id, callerKey: callerKey(principal) })),
					);
				await hold(id);
			}),
		);
		// Roam says that a session is archived, but neither where it was nor whether it was Private: that is our record.
		const listed = new Set(sessions);
		const absent = [...book.known()].filter(([id, k]) => !listed.has(id) && !k.walled);
		const archived = new Set<SessionId>();
		const opened = new Map<WorkspaceId, readonly string[]>();
		if (absent.length) {
			const things = await ctx.get(Things, {});
			for (const row of await things.archivedOf({ workspaces: absent.map(([id]) => id) }, ctx))
				if (row.archived) archived.add(sessionOf(row.workspace));
			await Promise.all(
				[...new Set(absent.filter(([id]) => archived.has(id)).map(([, k]) => k.place))].map(async (place) => {
					await hold(place);
					if (principal.kind !== "person") return;
					const answer = await things.answerOf(
						{ workspace: place, thing: place, callerKey: callerKey(principal) },
						ctx,
					);
					opened.set(place, answer?.ticks ?? []);
				}),
			);
		}
		// Only Finder can see participant-managed protection. Never wait indefinitely for an absent facet.
		const authorization = async () => {
			const limited = withAbortSignal(AbortSignal.timeout(1500), ctx);
			const service = await awaitWithContext(ctx.get(TranscriptAccess, {}), limited);
			const archives = absent.flatMap(([id, k]) => (archived.has(id) ? [{ id, place: k.place }] : []));
			return awaitWithContext(
				service.directory({ caller: callerKey(principal), sessions, archives }, limited),
				limited,
			);
		};
		const rules = walls() ? await authorization().catch(() => undefined) : undefined;
		ctx.abortSignal?.throwIfAborted();
		const allowed = new Set(rules?.allowed),
			marked = new Set(rules?.marked);
		// From here to returning the result or committing a write there must be no further I/O waits.
		const path = (id: WorkspaceId) => {
			const route = [];
			let key: WorkspaceId | null = id;
			while (key) {
				const ref = places.get(key);
				if (ref?.state.value.kind !== "live") return [];
				const info = ref.info.value;
				if (!info.present) return [];
				route.push(info);
				key = info.parent;
			}
			return route;
		};
		const visible: Directory = new Map();
		const inside = new Set(principal.kind === "worker" ? path(principal.session).map((p) => p.workspace) : []);
		const protectedPlaces = rules ? walls() : null;
		const wall = (p: { private: boolean; workspace: WorkspaceId }) =>
			p.private || !protectedPlaces || protectedPlaces.has(p.workspace);
		/** An agent is let in where every wall on the way also stands around its own session. */
		const within = (route: ReturnType<typeof path>) =>
			!!inside.size && !!protectedPlaces && route.every((p) => !wall(p) || inside.has(p.workspace));
		const live: Place[] = [];
		// Read again: a session restored meanwhile is judged as live, never by the record.
		const present = new Set<SessionId>();
		for (const row of list.list.value.rows) {
			const id = sessionOf(row.row as WorkspaceId);
			present.add(id);
			const route = path(id);
			if (!route.length) continue;
			const grant = grants.get(id);
			const ticks = grant?.state.value.kind === "live" ? grant.answer.value?.ticks : undefined;
			const project = route.find((p) => p.kind === Project.name);
			const summary = row.summary as SessionSummary | null;
			const place: Place = {
				id,
				title: route[0]!.name,
				summary: summary?.description ?? "",
				time: row.touchedAt,
				working: summary?.run === "busy" || !!summary?.busy,
				project: project?.workspace ?? "outside",
				name: project?.name ?? "Outside projects",
				place: (project ?? route.at(-1)!).workspace,
				edit: ticks?.includes("configure") ?? false,
				archived: false,
				walled: marked.has(id) || route.some(wall),
				private: route[0]!.private,
			};
			live.push(place);
			const readable =
				principal.kind === "person"
					? ticks?.includes("read")
					: principal.kind === "worker" && (principal.session === id || within(route));
			if (
				readable &&
				((principal.kind === "worker" && principal.session === id) || (protectedPlaces && allowed.has(id)))
			)
				visible.set(id, place);
		}
		// An archived session's notes stay with those who may open its project now, if it was open itself when last seen.
		const known = book.known();
		for (const id of archived) {
			if (!protectedPlaces || !allowed.has(id)) continue;
			const k = known.get(id);
			const route = k && !k.walled && !present.has(id) ? path(k.place) : [];
			if (!k || !route.length) continue;
			const ticks = opened.get(k.place);
			if (principal.kind === "person" ? route.some(wall) || !ticks?.includes("present") : !within(route)) continue;
			const project = route[0]!.kind === Project.name ? route[0] : undefined;
			visible.set(id, {
				id,
				title: k.title,
				summary: k.summary,
				time: k.time,
				working: false,
				project: project?.workspace ?? "outside",
				name: project?.name ?? "Outside projects",
				place: k.place,
				edit: ticks?.includes("move") ?? false,
				archived: true,
				walled: false,
				private: false,
			});
		}
		// A transient policy outage says nothing about the previous archive status.
		if (protectedPlaces) book.refresh(live, known);
		return use(visible, protectedPlaces !== null);
	} finally {
		subscriptions.close();
		await watch.stop();
	}
}
