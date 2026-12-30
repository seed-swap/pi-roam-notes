// Share server subscriptions, not decisions. A caller-specific grant includes the caller key in its params.
import {
	BACKGROUND_CONTEXT,
	type Contract,
	type Host,
	type ParamsOf,
	type PiRoamPrincipal,
	type Reference,
	withAbortSignal,
} from "@earendil-works/pi-roam/v1";

type Server = Host<PiRoamPrincipal>;
type Entry = { pending: Promise<{ release(): void }>; users: number; last: number; ended?: () => boolean };
const pools = new WeakMap<Server, Map<string, Entry>>();
/** Keep at most one short idle generation of references; active requests always finish on their original holds. */
function sweep(host: Server, pool: Map<string, Entry>) {
	setTimeout(() => {
		const cutoff = performance.now() - 120000;
		for (const [key, e] of pool)
			if (!e.users && (e.last <= cutoff || pool.size > 1600)) {
				pool.delete(key);
				void e.pending.then(
					(r) => r.release(),
					() => {},
				);
			}
		if (pool.size) sweep(host, pool);
		else pools.delete(host);
	}, 15000).unref();
}
/** Server facts only. Never pass a request principal's host or store a projected answer here. */
export function facts(host: Server) {
	const leases: Entry[] = [];
	let closed = false;
	let pool = pools.get(host);
	if (!pool) {
		pool = new Map();
		pools.set(host, pool);
		sweep(host, pool);
	}
	const entries = pool;
	return {
		// A failed sibling in Promise.all may end this request while another path is still opening.
		close() {
			closed = true;
			const now = performance.now();
			for (const e of leases.splice(0)) {
				e.users--;
				e.last = now;
			}
		},
		get: async <C extends Contract>(type: C, params: ParamsOf<C>): Promise<Reference<C>> => {
			if (closed) throw new Error("Directory request ended");
			const key = JSON.stringify([type.name, params]);
			let entry = entries.get(key);
			// An ended reference never recovers by itself; kept warm by calls, it would hide its session for good.
			if (entry?.ended?.()) {
				entries.delete(key);
				entry = undefined;
			}
			if (!entry) {
				// One cancellation must not end another reader's subscription. Bound even an orphaned open.
				const pending = host.get(type, params, withAbortSignal(AbortSignal.timeout(1500), BACKGROUND_CONTEXT));
				const opened: Entry = { pending, users: 0, last: 0 };
				entry = opened;
				entries.set(key, opened);
				void pending.then(
					(r) => {
						opened.ended = () => r.state.value.kind === "ended";
					},
					() => entries.delete(key),
				);
			}
			entry.users++;
			leases.push(entry);
			// Each key denotes exactly one contract and its full serialized parameters.
			return (await entry.pending) as Reference<C>;
		},
	};
}
