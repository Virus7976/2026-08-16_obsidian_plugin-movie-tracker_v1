/**
 * Find a quote you marked in ObsiTube and cite it in the note you are writing.
 *
 * It is Obsidian's own quick switcher: type words you remember (one slip is fine), or narrow with film:,
 * year:, #tag, is: and has:. With nothing typed, the films the current note already links to come first,
 * then the films you watched last.
 *
 * Enter cites the quote in the style set in Settings. Shift+Enter cites it inline, inside your sentence.
 * Alt+Enter adds your note and its context under it. Ctrl/Cmd+Enter opens it in its note instead.
 *
 * Each row says how many notes already cite it, and whether this note is one, so a quote is not cited twice
 * by accident.
 */

import { type Editor, MarkdownView, Notice, Platform, SuggestModal, type TFile, setIcon } from "obsidian";
import type ReelPlugin from "../main";
import { type CiteFilm, type CiteStyle, type QuoteRowLike, citation, citingNotes, findQuotes, placeAtCursor } from "../cite";
import type { ObsiQuote } from "../obsitube";
import type { QuoteSource } from "../obsitubeLink";
import { reelLinkFor } from "../reelLink";
import { safeSpot } from "../util/safeSpot";
import { filmLineOf, openQuote } from "./quotes";
import { pickerHints } from "../util/jump";

export interface QuoteRow extends QuoteRowLike {
	src: QuoteSource;
}

/** The film a quote is from, for a citation: the library's name and year when it is there, and its Reel link. */
export function citeFilmOf(plugin: ReelPlugin, src: QuoteSource): CiteFilm {
	const vault = plugin.app.vault.getName();
	const e = src.entry;
	if (e) {
		return {
			title: e.title,
			year: src.label ? undefined : (e.year ?? e.firstAirYear ?? src.year),
			label: src.label,
			reelLink: reelLinkFor({ type: e.type, tmdbId: e.tmdbId, imdbId: e.imdbId, title: e.title, year: e.year ?? e.firstAirYear }, vault),
		};
	}
	return {
		title: src.title,
		year: src.label ? undefined : src.year,
		label: src.label,
		reelLink: reelLinkFor({ type: src.type ?? "film", tmdbId: src.tmdbId ?? 0, imdbId: src.imdbId, title: src.title, year: src.year }, vault),
	};
}

/** The quote as it goes into the note at [sourcePath], linked the way your link settings say. */
export function citationFor(plugin: ReelPlugin, q: ObsiQuote, src: QuoteSource, sourcePath: string, style: CiteStyle, withNotes = false): string {
	const link = (shown: string): string =>
		plugin.app.fileManager.generateMarkdownLink(src.file, sourcePath, q.block ? `#^${q.block}` : undefined, shown);
	return citation(q, citeFilmOf(plugin, src), link, { style, withNotes });
}

/**
 * Put the citation at the cursor, on lines of its own unless it is inline. After a selection, never over it: Find and
 * cite searches by the words you selected, and those words are yours. Never in the frontmatter (a note just opened
 * has the cursor on its first line) or in a code block either: then it goes after them, on lines of its own.
 */
export function insertCitation(plugin: ReelPlugin, editor: Editor, file: TFile | null, q: ObsiQuote, src: QuoteSource, style: CiteStyle, withNotes = false): void {
	const text = citationFor(plugin, q, src, file?.path ?? "", style, withNotes);
	const to = editor.getCursor("to");
	const lines: string[] = [];
	for (let i = 0; i < editor.lineCount(); i++) lines.push(editor.getLine(i));
	const spot = safeSpot(lines, to.line);
	const at = spot ?? to;
	const line = editor.getLine(at.line);
	const prev = at.line > 0 ? editor.getLine(at.line - 1) : "";
	// Moved out of the frontmatter or a code block, an inline citation goes on lines of its own too.
	const put = placeAtCursor(text, spot && style === "inline" ? "quote" : style, line.slice(0, at.ch), line.slice(at.ch), prev);
	editor.replaceRange(put.text, at);
	editor.setCursor(editor.offsetToPos(editor.posToOffset(at) + put.cursor));
	editor.focus();
}

/** Every quote as a row the picker and the Quotes screen can search. */
export function quoteRows(plugin: ReelPlugin, sources: QuoteSource[]): QuoteRow[] {
	const rows: QuoteRow[] = [];
	for (const src of sources) {
		const year = src.entry ? (src.entry.year ?? src.entry.firstAirYear) : src.year;
		for (const q of src.parts.quotes) {
			if (!q.text && !q.note) continue;
			rows.push({ q, src, film: filmLineOf(src), year, cited: citingNotes(plugin.obsitube.citedAt(src.file, q.block)).length });
		}
	}
	return rows;
}

type Mode = "cite" | "find";

export class QuotePicker extends SuggestModal<QuoteRow> {
	private rows: QuoteRow[] | null = null;
	/** Films (library notes and quote notes) the note being written links to. */
	private linked = new Set<string>();
	/** "notePath#block" of the quotes this note already cites. */
	private here = new Set<string>();

	constructor(
		private plugin: ReelPlugin,
		private mode: Mode,
		private editor: Editor | null,
		private file: TFile | null,
		private initial = ""
	) {
		super(plugin.app);
		this.limit = 80;
		this.modalEl.addClass("reel-quote-picker");
		this.setPlaceholder("Find a quote: words, film:, year:, #tag");
		this.emptyStateText = "Reading your quotes\u2026";
		const mod = Platform.isMacOS ? "cmd" : "ctrl";
		// The quick switcher's words; ctrl Enter opens the quote's note in a new tab in both modes.
		this.setInstructions(
			mode === "cite"
				? pickerHints("cite", {
						mod,
						newTab: true,
						extra: [
							{ command: "shift \u21B5", purpose: "cite inline" },
							{ command: "alt \u21B5", purpose: "cite with your note" },
						],
					})
				: pickerHints("open", { mod, newTab: true, extra: [{ command: "alt \u21B5", purpose: "copy the citation" }] })
		);
		// Enter with a modifier picks the row too; the event carries which one.
		for (const mods of [["Shift"], ["Alt"], ["Mod"]] as const) {
			this.scope.register([...mods], "Enter", (evt) => {
				(this as unknown as { chooser?: { useSelectedItem(e: KeyboardEvent): void } }).chooser?.useSelectedItem(evt);
				return false;
			});
		}
	}

	onOpen(): void {
		super.onOpen();
		if (this.initial) {
			this.inputEl.value = this.initial;
			this.inputEl.select();
		}
		this.readContext();
		void this.plugin.obsitube.allQuotes().then((sources) => {
			this.rows = quoteRows(this.plugin, sources);
			this.emptyStateText = this.rows.length ? "No quote matches. Try fewer words, film: or #tag." : "No quotes yet. Mark lines in ObsiTube while a film plays.";
			this.inputEl.dispatchEvent(new Event("input"));
		});
	}

	/** What the note being written links to and cites already. */
	private readContext(): void {
		if (!this.file) return;
		const { metadataCache } = this.plugin.app;
		const cache = metadataCache.getFileCache(this.file);
		for (const l of [...(cache?.links ?? []), ...(cache?.embeds ?? [])]) {
			const [note, sub] = l.link.split("#");
			const to = metadataCache.getFirstLinkpathDest(note, this.file.path);
			if (!to) continue;
			this.linked.add(to.path);
			if (sub?.startsWith("^")) this.here.add(`${to.path}#${sub.slice(1)}`);
		}
	}

	getSuggestions(query: string): QuoteRow[] {
		if (!this.rows) return [];
		if (query.trim()) return findQuotes(query, this.rows);
		// Nothing typed: the films this note is about first.
		const near = (r: QuoteRow): number => (this.linked.has(r.src.file.path) || (r.src.entry && this.linked.has(r.src.entry.path)) ? 0 : 1);
		return [...this.rows].sort((a, b) => near(a) - near(b));
	}

	renderSuggestion(r: QuoteRow, el: HTMLElement): void {
		el.addClass("reel-qpick");
		if (r.q.colour) el.dataset.colour = r.q.colour;
		const words = el.createDiv({ cls: "reel-qpick-text" });
		words.setText(r.q.text ? `\u201C${r.q.text}\u201D` : (r.q.note ?? ""));
		const meta = el.createDiv({ cls: "reel-qpick-meta" });
		meta.createSpan({ cls: "reel-qpick-film", text: r.film });
		if (r.q.time) meta.createSpan({ text: r.q.time });
		for (const t of (r.q.tags ?? []).slice(0, 3)) meta.createSpan({ cls: "reel-qpick-tag", text: `#${t}` });
		const inHere = !!r.q.block && this.here.has(`${r.src.file.path}#${r.q.block}`);
		if (inHere) meta.createSpan({ cls: "reel-qpick-cited is-here", text: "In this note" });
		else if (r.cited) meta.createSpan({ cls: "reel-qpick-cited", text: `Cited in ${r.cited} ${r.cited === 1 ? "note" : "notes"}` });
		// Why it is near the top with nothing typed: this note links to its film.
		else if (this.linked.has(r.src.file.path) || (r.src.entry && this.linked.has(r.src.entry.path))) {
			meta.createSpan({ cls: "reel-qpick-cited", text: "Film linked here" });
		}
		if (r.q.headline) el.createDiv({ cls: "reel-qpick-headline", text: r.q.headline });
	}

	onChooseSuggestion(r: QuoteRow, evt: MouseEvent | KeyboardEvent): void {
		const modKey = Platform.isMacOS ? evt.metaKey : evt.ctrlKey;
		if (this.mode === "cite" && this.editor) {
			if (modKey) return openQuote(this.plugin, r.src.file, r.q, true);
			const style: CiteStyle = evt.shiftKey ? "inline" : this.plugin.settings.citeStyle;
			insertCitation(this.plugin, this.editor, this.file, r.q, r.src, style, evt.altKey);
			return;
		}
		if (evt.altKey) {
			const view = this.plugin.app.workspace.getActiveViewOfType(MarkdownView);
			const text = citationFor(this.plugin, r.q, r.src, view?.file?.path ?? "", this.plugin.settings.citeStyle);
			void navigator.clipboard.writeText(text).then(
				() => new Notice("Citation copied."),
				() => new Notice("Could not copy the citation.")
			);
			return;
		}
		if (modKey || !r.src.entry) return openQuote(this.plugin, r.src.file, r.q, modKey);
		void this.plugin.openDetail(r.src.entry, "quotes");
	}
}

/** A small icon-and-words row, used by the "Cited in" list on a quote card. */
export function citedList(plugin: ReelPlugin, parent: HTMLElement, file: TFile, q: ObsiQuote): void {
	const at = citingNotes(plugin.obsitube.citedAt(file, q.block));
	if (!at.length) return;
	const box = parent.createDiv({ cls: "reel-qcard-cited" });
	box.createDiv({ cls: "reel-qcard-cited-title", text: `Cited in ${at.length} ${at.length === 1 ? "note" : "notes"}` });
	for (const c of at) {
		const row = box.createEl("a", { cls: "reel-qcard-cited-row", href: "#", attr: { "aria-label": `Open ${c.path} at the citation` } });
		setIcon(row.createSpan({ cls: "reel-qcard-cited-icon" }), "file-text");
		row.createSpan({ text: c.path.replace(/\.md$/, "").split("/").pop() ?? c.path });
		row.addEventListener("click", (ev) => {
			ev.preventDefault();
			void plugin.app.workspace.openLinkText(c.path, "", ev.ctrlKey || ev.metaKey, { eState: { line: c.line } });
		});
	}
}
