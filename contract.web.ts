// A note's address is shared by the Notes pane, transcript cards and the session tree.
import { plugin } from "@earendil-works/pi-roam/v1/web";
/** One tab per session, optionally looking at a particular number. */
export const NotesTab = plugin("janbam.notes").sidePart<string | undefined>("notes");
