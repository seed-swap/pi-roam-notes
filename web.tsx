// A note is a side-pane address. The transcript card opens the same view as a list row.
import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { type Command, command, DescriptionIcon, useCommand, useHeld } from "@earendil-works/pi-roam/v1/web";
import {
	type ItemCall,
	SessionParts,
	type SideCommandsProps,
	sidePart,
	toolCard,
	useSessionSide,
} from "@earendil-works/pi-roam/v1/web/transcript";
import { Pane } from "./contract.ts";
import { NotesTab as tab } from "./contract.web.ts";
import { Notebook, useRead } from "./notebook.tsx";
import styles from "./notes.module.css";
import { notesPlugin } from "./plugin.ts";

/** Command and pane have the same title. */
const messages = notesPlugin.messages({ en: { title: "Notes" } });
/** Open even in a session without any cards yet. */
const show: Command = { id: notesPlugin.id("show"), title: messages.message("title"), icon: DescriptionIcon };
/** Bind only in a host that can actually open the pane. */
function Commands({ open }: SideCommandsProps<string | undefined>) {
	useCommand(show, () => open());
	return null;
}
/** Never copy another note's headline into this session's durable transcript. */
function Headline({ note, version }: { note: string; version: number }) {
	const hold = useHeld(Pane, {}, []);
	const { value } = useRead(`${note}:${version}:${hold.kind}`, (ctx) =>
		hold.kind === "ready" ? hold.held.plain.headline({ note, version }, ctx) : Promise.resolve(null),
	);
	return value ?? null;
}
/** An explicit headline is already in this transcript. Otherwise ask as the reader, at the version saved. */
function Card({ call }: { call: ItemCall }) {
	const side = useSessionSide();
	const data = call.details;
	if (!data || typeof data !== "object" || !("note" in data) || typeof data.note !== "string") return null;
	const note = data.note;
	return (
		<button type="button" className={styles.card} disabled={!side} onClick={() => side?.open(tab, note)}>
			<span className={styles.meta}>Note {note}</span>
			{call.args.kind === "object" && typeof call.args.value.headline === "string" ? (
				call.args.value.headline
			) : "version" in data && typeof data.version === "number" ? (
				<Headline note={note} version={data.version} />
			) : null}
		</button>
	);
}
export default defineFacet((_host, self) => {
	self.contribute(Translations, messages.translations);
	command(self, show);
	toolCard(self, "note", {
		standalone: (args) => args.kind === "object" && ("note" in args.value || "headline" in args.value),
		item: Card,
	});
	self.contribute(SessionParts, [
		sidePart({
			token: tab,
			component: Notebook,
			title: show.title,
			icon: DescriptionIcon,
			commands: Commands,
			route: {
				parse: ([id, ...rest]) =>
					rest.length || (id !== undefined && !/^n[1-9]\d*$/.test(id)) ? undefined : { value: id, inner: [] },
				format: (id) => (id ? [id] : []),
			},
		}),
	]);
});
