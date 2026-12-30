// A draft lives in a stored page slot, not in its view: only a save or Cancel ends it.
import { Markdown } from "@earendil-works/elanor-markdown/react";
import {
	Button,
	Checkbox,
	Dropdown,
	Field,
	Input,
	Link,
	Search,
	SelectionControlAndLabel,
	TextArea,
} from "@earendil-works/elanor-react";
import {
	type Context,
	type EpochMs,
	int,
	nullable,
	obj,
	type Static,
	str,
	withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import {
	ArrowBackIcon,
	CallSplitIcon,
	type EntryRecord,
	ErrorLine,
	type Held,
	NotAvailable,
	plugin,
	slotOf,
	useAction,
	useHeld,
	useHost,
	usePageSlot,
	usePopup,
} from "@earendil-works/pi-roam/v1/web";
import { TimeAgo } from "@earendil-works/pi-roam/v1/web/sessions";
import { type SidePartProps, TranscriptEntryLink } from "@earendil-works/pi-roam/v1/web/transcript";
import { useEffect, useEffectEvent, useState } from "react";
import { type Detail, Pane, type Revision } from "./contract.ts";
import styles from "./notes.module.css";

/** What a person typed, and the version they began from. */
const Draft = obj({ base: int(), headline: str(), text: str() });
/** A draft, as stored. */
type Draft = Static<typeof Draft>;
/** One per note. It outlives another tab, session, page load or plugin apply. */
const Drafts = plugin("janbam.notes").pageSlot<Draft | null>("drafts", {
	initial: null,
	stored: { version: 1, schema: nullable(Draft), evict: "last" },
});
/** Rows on the first page of a list, and with each press of More. */
const PAGE = 50;
/** How long typing must pause before the filter is asked, in milliseconds. */
const PAUSE = 300;
/** What the list can show notes from. */
const SCOPES = [
	{ value: "session", label: "This session" },
	{ value: "project", label: "This project" },
	{ value: "all", label: "Everything" },
] as const;
/** A tab keeps its filter when the reader opens a row and returns. */
type Props = SidePartProps<string | undefined>;
/** The methods available as this person. */
type Access = Held<typeof Pane>;
/** Stop showing old results when a hold is lost. */
export function Notebook(props: Props) {
	const hold = useHeld(Pane, {}, []);
	switch (hold.kind) {
		case "loading":
			return null;
		case "failed":
			return <ErrorLine text={hold.error} />;
		case "unavailable":
			return <NotAvailable />;
		case "ready":
			return <Pages key={props.session} {...props} held={hold.held} />;
	}
}

/**
 * Scope a read to the exact tab operation. Late results cannot replace a different selection. Another `step` reads the
 * same thing again and keeps showing the last answer until then, also if the read fails.
 */
export function useRead<T>(key: string, fetch: (ctx: Context) => Promise<T>, step = 0): { value?: T; error?: string } {
	const { overlap } = useAction();
	const [loaded, setLoaded] = useState<{ key: string; value?: T; error?: string }>();
	const read = useEffectEvent((signal: AbortSignal) => overlap((ctx) => fetch(withAbortSignal(signal, ctx))));
	// biome-ignore lint/correctness/useExhaustiveDependencies: another step asks the same question again.
	useEffect(() => {
		const abort = new AbortController();
		void read(abort.signal).then((result) => {
			if (!abort.signal.aborted)
				setLoaded((last) =>
					result.kind === "done"
						? { key, value: result.value }
						: { ...(last?.key === key ? last : { key }), error: result.error },
				);
		});
		return () => abort.abort();
	}, [key, step]);
	return loaded?.key === key ? loaded : {};
}
/** One of a few values, as Roam's own toolbars offer them. */
function Pick<V extends string>({
	label,
	items,
	value,
	onPick,
}: {
	label: string;
	items: readonly { value: V; label: string }[];
	value: V;
	onPick: (value: V) => void;
}) {
	const popup = usePopup();
	return (
		<Dropdown.Root<V>
			items={items}
			value={value}
			open={popup.open}
			onOpenChange={popup.onOpenChange}
			onValueChange={(next) => next !== null && onPick(next)}
		>
			<Dropdown.Trigger aria-label={label} variant="ghost">
				<Dropdown.Value />
				<Dropdown.Icon />
			</Dropdown.Trigger>
			<Dropdown.Portal>
				<Dropdown.Positioner>
					<Dropdown.Popup>
						<Dropdown.List>
							{items.map((item) => (
								<Dropdown.Item key={item.value} value={item.value}>
									<Dropdown.ItemText>{item.label}</Dropdown.ItemText>
									<Dropdown.ItemIndicator />
								</Dropdown.Item>
							))}
						</Dropdown.List>
					</Dropdown.Popup>
				</Dropdown.Positioner>
			</Dropdown.Portal>
		</Dropdown.Root>
	);
}
/** Show a scoped list or just the named note, with one way back on a phone. */
function Pages({ session, route, held }: Props & { held: Access }) {
	const [scope, setScope] = useState<(typeof SCOPES)[number]["value"]>("session");
	const [filter, setFilter] = useState("");
	const [archived, setArchived] = useState(false);
	const [refresh, reload] = useState(0);
	const [limit, setLimit] = useState(PAGE);
	const note = route.value;
	// Ask once typing paused, not at every key.
	const [asked, ask] = useState(filter);
	useEffect(() => {
		const timer = setTimeout(() => ask(filter), PAUSE);
		return () => clearTimeout(timer);
	}, [filter]);
	const list = useRead(
		JSON.stringify([scope, asked, archived, refresh, note]),
		(ctx) =>
			note
				? Promise.resolve({ rows: [], more: false })
				: held.plain.list({ session, scope, filter: asked, archived, limit }, ctx),
		limit,
	);
	return (
		<div className={styles.pane}>
			{note ? (
				<Page key={note} note={note} held={held} back={() => route.go(undefined)} />
			) : (
				<>
					<div className={styles.bar}>
						<Pick label="Show notes from" items={SCOPES} value={scope} onPick={setScope} />
						<SelectionControlAndLabel
							control={
								<Checkbox.Root checked={archived} onCheckedChange={(on: boolean) => setArchived(on)}>
									<Checkbox.Indicator />
								</Checkbox.Root>
							}
						>
							Archived
						</SelectionControlAndLabel>
						<Button hierarchy="tertiary" onClick={() => reload(refresh + 1)}>
							Refresh
						</Button>
					</div>
					<Search
						rootClassName={styles.filter}
						aria-label="Filter notes"
						placeholder="Filter notes…"
						value={filter}
						onValueChange={(value) => setFilter(value)}
					/>
					<ErrorLine text={list.error} />
					{list.value?.rows.length === 0 ? <p>No notes here.</p> : null}
					<ul className={styles.list} aria-label="Notes">
						{list.value?.rows.map((row) => (
							<li key={row.note}>
								<button type="button" className={styles.row} onClick={() => route.go(row.note)}>
									{row.branch ? (
										<span className={styles.branch}>
											<CallSplitIcon aria-hidden="true" />
											{row.branch}
										</span>
									) : null}
									<span className={styles.headline} data-inside={row.branch === "" ? "" : undefined}>
										{row.headline}
									</span>
									<span>
										{row.pinned ? "Pinned · " : ""}
										{row.closing ? "Closing note · " : ""}
										{row.note} · {row.title === undefined ? "" : `${row.title} · `}
										<TimeAgo at={row.time as EpochMs} />
									</span>
								</button>
							</li>
						))}
					</ul>
					{list.value?.more ? (
						<div className={styles.bar}>
							<Button hierarchy="secondary" onClick={() => setLimit(limit + PAGE)}>
								More
							</Button>
						</div>
					) : null}
				</>
			)}
		</div>
	);
}
/** Read the note again after every save, refused or not: a refusal means there is a newer version to look at. */
function Page({ held, note, back }: { held: Access; note: string; back: () => void }) {
	const [refresh, reload] = useState(0);
	const { value, error } = useRead(note, (ctx) => held.plain.open({ note }, ctx), refresh);
	const action = useAction(held);
	const draft = slotOf(useHost(), Drafts, note);
	const save = async (change: Revision) => {
		const outcome = await action.run((ctx) => held.plain.save(change, ctx));
		if (outcome.kind === "busy") return;
		if (outcome.kind === "done" && change.base !== undefined) draft.remove();
		reload((n) => n + 1);
	};
	return (
		<>
			<div className={styles.bar}>
				<Button hierarchy="tertiary" iconStart={<ArrowBackIcon />} onClick={back}>
					Notes
				</Button>
				<span className={styles.meta}>
					{note}
					{value ? ` · ${value.title}` : ""}
				</span>
			</div>
			<ErrorLine text={action.error ?? error} />
			{value === null ? <p>Note not found.</p> : null}
			{value ? <History detail={value} save={save} pending={action.pending} /> : null}
		</>
	);
}
/** Versions are newest first. Historical text is read-only so an old selection cannot overwrite the latest. */
function History({
	detail,
	pending,
	save,
}: {
	detail: Detail;
	pending: boolean;
	save: (revision: Revision) => Promise<void>;
}) {
	const host = useHost();
	const { versions, note, pinned, archived } = detail;
	// By its number, so a new version arriving meanwhile doesn't change what is looked at.
	const [picked, pick] = useState<number>();
	const index = Math.max(
		0,
		versions.findIndex((v) => v.version === picked),
	);
	const current = versions[index]!;
	const previous = versions[index + 1];
	const [draft, setDraft] = usePageSlot(Drafts, note);
	if (draft && detail.edit) {
		const { headline, text } = draft;
		const newest = versions[0]!;
		const from = versions.find((v) => v.version === draft.base);
		// Saving replaces the version shown here, never one the person hasn't seen: the server refuses any other base.
		const behind = draft.base !== newest.version;
		return (
			<form
				className={styles.form}
				onSubmit={(event) => {
					event.preventDefault();
					// A closing note can be longer than a text may be: unchanged, it isn't sent again and needn't fit.
					void save({ note, base: newest.version, headline, ...(text === newest.text ? {} : { text }) });
				}}
			>
				{behind ? (
					<section aria-label="Changes meanwhile">
						<p>
							{newest.author} wrote version {newest.version} after you began. It changed this:
						</p>
						<Changes before={from ? whole(from) : ""} after={whole(newest)} />
						<p>Saving replaces it with your text below. Take over what should stay.</p>
					</section>
				) : null}
				<Field.Root disabled={pending}>
					<Field.Label>Headline</Field.Label>
					<Input
						required
						maxLength={140}
						value={headline}
						onValueChange={(value) => setDraft({ ...draft, headline: value })}
					/>
				</Field.Root>
				<Field.Root disabled={pending}>
					<Field.Label>Markdown</Field.Label>
					<TextArea
						rows={14}
						maxLength={16000}
						value={text}
						onValueChange={(value) => setDraft({ ...draft, text: value })}
					/>
				</Field.Root>
				<div className={styles.bar}>
					<Button type="submit" pending={pending}>
						{behind ? `Save over version ${newest.version}` : "Save"}
					</Button>
					<Button hierarchy="secondary" disabled={pending} onClick={() => slotOf(host, Drafts, note).remove()}>
						Cancel
					</Button>
				</div>
			</form>
		);
	}
	return (
		<>
			<h3 className={styles.title}>{current.headline}</h3>
			<div className={styles.bar}>
				{versions.length > 1 ? (
					<Pick
						label="Version"
						items={versions.map((v) => ({ value: String(v.version), label: `Version ${v.version}` }))}
						value={String(current.version)}
						onPick={(value) => pick(Number(value))}
					/>
				) : null}
				<span className={styles.meta}>
					{current.author} · <TimeAgo at={current.time as EpochMs} />
					{pinned ? ` · Pinned by ${detail.by}` : ""}
					{archived ? " · Archived" : ""}
				</span>
			</div>
			{current.link ? (
				<TranscriptEntryLink
					session={current.link.session}
					conversation={current.link.conversation}
					entry={current.link.entry as EntryRecord["id"]}
				>
					{(href) => <Link href={href}>Go to the step</Link>}
				</TranscriptEntryLink>
			) : null}
			{detail.edit && index === 0 ? (
				<div className={styles.bar}>
					<Button
						hierarchy="secondary"
						disabled={pending}
						onClick={() => {
							pick(undefined);
							setDraft({ base: current.version, headline: current.headline, text: current.text });
						}}
					>
						Edit
					</Button>
					<Button hierarchy="secondary" disabled={pending} onClick={() => void save({ note, pinned: !pinned })}>
						{pinned ? "Unpin" : "Pin"}
					</Button>
					<Button hierarchy="secondary" disabled={pending} onClick={() => void save({ note, archive: !archived })}>
						{archived ? "Restore" : "Archive"}
					</Button>
				</div>
			) : null}
			<div className={styles.markdown}>
				<Markdown text={current.text} />
			</div>
			{previous ? (
				<details key={index} className={styles.changes}>
					<summary>Changes since version {previous.version}</summary>
					<Changes before={whole(previous)} after={whole(current)} />
				</details>
			) : null}
		</>
	);
}
/** A version as its changes are compared: the headline is its first line. */
function whole(v: { headline: string; text: string }) {
	return `${v.headline}\n${v.text}`;
}
/** Show the changed stretch of lines without a quadratic diff on large texts. */
function Changes({ before, after }: { before: string; after: string }) {
	if (before === after) return <p>Text unchanged.</p>;
	const a = before.split("\n"),
		b = after.split("\n");
	let start = 0,
		end = 0;
	while (a[start] === b[start]) start++;
	while (start + end < Math.min(a.length, b.length) && a.at(-end - 1) === b.at(-end - 1)) end++;
	const lines = (rows: string[], sign: string) =>
		rows.map((row, at) => (
			// biome-ignore lint/suspicious/noArrayIndexKey: lines have no identity, and are only ever drawn anew together.
			<div key={at} className={styles.line}>
				<span className={styles.sign}>{sign} </span>
				{row}
			</div>
		));
	return (
		<div className={styles.diff}>
			<del>{lines(a.slice(start, a.length - end), "−")}</del>
			<ins>{lines(b.slice(start, b.length - end), "+")}</ins>
		</div>
	);
}
