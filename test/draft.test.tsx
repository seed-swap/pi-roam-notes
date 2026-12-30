// roam-test: plugins ../session-search
import assert from "node:assert/strict";
import { it } from "node:test";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { Notebook } from "../notebook.tsx";
import { overtake, writeNote } from "./draft.node.ts";

it(
	"keeps unsaved text when a new version wins the race or the view goes away, and saves it only over what was shown",
	{ timeout: 20000 },
	async () => {
		const page = await componentPage({
			as: "owner",
			builtIns: ["things", "transcript", "preferences", "sessions", "mentions"],
		});
		const session = await writeNote();
		const view = (
			<Notebook
				session={session}
				conversation={ids.conversation("1")}
				route={{ value: "n1", inner: [], go: () => {}, replace: () => {} }}
			/>
		);
		page.render(view);
		await page.user.click(await page.screen.findByRole("button", { name: "Edit" }));
		const draft = () => page.screen.getByRole("textbox", { name: "Markdown" }) as HTMLTextAreaElement;
		await page.user.type(draft(), "My draft");
		await overtake();
		await page.user.click(page.screen.getByRole("button", { name: "Save" }));
		await page.loaded();
		assert.match(document.body.innerText, /Changed since/);
		assert.equal(draft().value, "My draft");
		// Another tab, session or page load: the view is gone, and with it everything but the stored draft and its base.
		page.render(null);
		page.render(view);
		await page.screen.findByRole("button", { name: "Save over version 2" });
		assert.equal(draft().value, "My draft");
		assert.match(document.body.innerText, /\+ Their change/);
		await page.user.click(page.screen.getByRole("button", { name: "Save over version 2" }));
		await page.screen.findByRole("button", { name: "Edit" });
		await page.loaded();
		assert.match(document.body.innerText, /Version 3[\s\S]*My draft/);
	},
);
