import { App, Modal, Notice, Platform, TFile } from "obsidian";
import type ReelPlugin from "../main";
import type { Entry } from "../types";
import { redact } from "../secrets";
import { exactTag, rankTags, type TagCount } from "../util/tagRank";

/**
 * List membership for one title.
 *
 * Lists are stored as a `lists:` array in each note's frontmatter rather than
 * as separate index files. That means a list can never fall out of sync with
 * its members, and deleting a note removes it from every list automatically —
 * which a file full of links would not do.
 *
 * One box both finds and creates, like Obsidian's quick switcher: typing
 * filters the chips loosely, Enter picks the tag you named or makes it. Each
 * chip carries how many titles use it, and the most used come first.
 */
export class ListPicker extends Modal {
	private selected: Set<string>;

	constructor(
		app: App,
		private plugin: ReelPlugin,
		private entry: Entry,
		private file: TFile
	) {
		super(app);
		this.selected = new Set(entry.lists);
	}

	onOpen(): void {
		const { contentEl, modalEl } = this;
		modalEl.addClass("reel-modal");
		if (Platform.isPhone) modalEl.addClass("reel-sheet");

		contentEl.createEl("h3", { cls: "reel-log-title", text: "Tags and lists" });
		contentEl.createDiv({ cls: "reel-log-sub", text: this.entry.title });

		const counts = this.plugin.library.listCounts();
		const tags: TagCount[] = [];
		const known = new Set([...counts.keys(), ...this.selected]);
		for (const name of known) tags.push({ name, count: counts.get(name) ?? 0 });

		const wrap = contentEl.createDiv({ cls: "search-input-container" });
		const input = wrap.createEl("input", {
			cls: "reel-input",
			attr: {
				type: "search",
				placeholder: tags.length ? "Find or create a tag" : "Name a new tag, e.g. Halloween 2026",
				enterkeyhint: "done",
				"aria-label": "Find or create a tag",
			},
		});

		const picked = contentEl.createDiv({ cls: "reel-dim" });
		const chipRow = contentEl.createDiv({ cls: "reel-flag-row" });
		const hint = contentEl.createDiv({ cls: "reel-dim" });

		const paintPicked = () => {
			const names = [...this.selected].sort((a, b) => a.localeCompare(b));
			picked.setText(names.length ? `On this title: ${names.join(", ")}` : "No tags on this title yet.");
		};

		const toggle = (name: string) => {
			if (this.selected.has(name)) this.selected.delete(name);
			else this.selected.add(name);
		};

		const create = (raw: string): boolean => {
			const name = raw.trim();
			if (!name) return false;
			const hit = exactTag(tags, name);
			if (hit) {
				this.selected.add(hit.name);
			} else {
				tags.push({ name, count: 0 });
				this.selected.add(name);
			}
			return true;
		};

		const paint = () => {
			chipRow.empty();
			const query = input.value;
			const shown = rankTags(tags, query);
			for (const t of shown) {
				const chip = chipRow.createEl("button", { cls: "reel-chip", attr: { type: "button" } });
				chip.createSpan({ text: t.name });
				if (t.count) chip.createSpan({ cls: "reel-chip-count", text: String(t.count) });
				const on = this.selected.has(t.name);
				chip.toggleClass("is-active", on);
				chip.setAttr("aria-pressed", on ? "true" : "false");
				chip.addEventListener("click", () => {
					toggle(t.name);
					const now = this.selected.has(t.name);
					chip.toggleClass("is-active", now);
					chip.setAttr("aria-pressed", now ? "true" : "false");
					paintPicked();
				});
			}

			const q = query.trim();
			if (!tags.length && !q) hint.setText("No tags yet. Type a name and press Enter to make one.");
			else if (q && !exactTag(tags, q)) {
				hint.setText(shown.length ? `Press Enter to make a new tag "${q}".` : `No tag matches. Press Enter to make "${q}".`);
			} else hint.setText("");
			hint.toggle(hint.getText() !== "");
		};

		input.addEventListener("input", paint);
		input.addEventListener("keydown", (e) => {
			if (e.key !== "Enter") return;
			e.preventDefault();
			if (create(input.value)) {
				input.value = "";
				paint();
				paintPicked();
			}
		});

		const actions = contentEl.createDiv({ cls: "reel-log-actions" });
		actions.createEl("button", { cls: "reel-btn", text: "Cancel" }).addEventListener("click", () => this.close());
		const save = actions.createEl("button", { cls: "reel-btn mod-cta", text: "Save" });
		save.addEventListener("click", async () => {
			// Keep a new name typed but not submitted. Text that matches an existing
			// tag was a search, and turning it into a tag would add one you never meant.
			if (!rankTags(tags, input.value).length) create(input.value);
			try {
				await this.plugin.notes.setLists(this.file, [...this.selected]);
				this.plugin.undo.offer("Lists updated");
			} catch (e) {
				new Notice(`Reel: ${redact(e)}`);
			}
			this.close();
		});

		paint();
		paintPicked();
		// The keyboard is the point on a desktop. On a phone it would cover the
		// chips you most likely came to tap.
		if (!Platform.isPhone) window.setTimeout(() => input.focus(), 0);
	}

	onClose(): void {
		this.contentEl.empty();
	}
}
