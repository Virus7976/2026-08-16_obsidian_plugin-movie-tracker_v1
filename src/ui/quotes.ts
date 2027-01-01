/**
 * Quotes you marked with ObsiTube, the phone app, as Reel shows them.
 *
 * Two places use the same card: a film's page (its own quotes) and the Quotes screen (every film's).
 * A card shows what you would want at a glance: the words, big, in the colour you marked them, the time,
 * your note and AI's few-word headline. The rest (AI's context, its points, who said it first, and the
 * actions) waits behind one "More" button, so a page of quotes reads like a page of quotes.
 *
 * Nothing here writes to a note. The phone owns its notes; Reel opens them, right at the quote.
 */

import { Menu, Notice, Platform, TFile, setIcon } from "obsidian";
import type ReelPlugin from "../main";
import type { Entry } from "../types";
import { type ObsiQuote, shareQuote } from "../obsitube";
import type { QuoteSource } from "../obsitubeLink";
import { citingNotes, findQuotes, readQuery } from "../cite";
import { type QuoteRow, citationFor, citedList, insertCitation, quoteRows } from "./quotePicker";
import { prettyDate } from "../util/dates";
import { renderEmpty } from "./empty";
import { markJumpRow } from "../util/jump";

export interface QuoteCardContext {
	plugin: ReelPlugin;
	/** The note the quote lives in. */
	file: TFile;
	/** "Blade Runner (1982)": shown on the card when it stands away from its film, used when copying. */
	filmLine: string;
	/** Show the film's name on the card (the Quotes screen in a flat order). */
	showFilm?: boolean;
	/** Open the film's page, when it is in the library. */
	onFilm?: () => void;
	/** The note and film the quote is from, so it can be cited. */
	src?: QuoteSource;
}

/** Open the note at the quote itself when it has a block id, else at the top. */
export function openQuote(plugin: ReelPlugin, file: TFile, q: ObsiQuote | null, newTab = false): void {
	if (q?.block) void plugin.app.workspace.openLinkText(`${file.path}#^${q.block}`, "", newTab);
	else void plugin.app.workspace.getLeaf(newTab).openFile(file);
}

/** A picture saved with a quote, as something an <img> can show. */
function pictureSrc(plugin: ReelPlugin, link: string, from: string): string | null {
	if (/^(https?|app|data):/i.test(link)) return link;
	const f = plugin.app.metadataCache.getFirstLinkpathDest(link.split("#")[0], from);
	return f ? plugin.app.vault.getResourcePath(f) : null;
}

/** The phone app opens at this moment of the film; only a phone has the app. */
function canPlay(q: ObsiQuote): boolean {
	return !!q.link && /^obsitube:\/\//i.test(q.link) && Platform.isAndroidApp;
}

export function quoteCard(parent: HTMLElement, q: ObsiQuote, ctx: QuoteCardContext): HTMLElement {
	const { plugin, file } = ctx;
	// One Sidebar Jump stop; h and l step across its buttons.
	const card = markJumpRow(parent.createDiv({ cls: `reel-qcard is-${q.kind ?? "quote"}` }));
	if (q.colour) card.dataset.colour = q.colour;

	for (const link of (q.pictures ?? []).slice(0, 1)) {
		const src = pictureSrc(plugin, link, file.path);
		if (src) card.createEl("img", { cls: "reel-qcard-picture", attr: { src, alt: q.text ? "" : "A saved scene", loading: "lazy" } });
	}
	if (q.headline) card.createDiv({ cls: "reel-qcard-headline", text: q.headline });
	if (q.text) card.createEl("blockquote", { cls: "reel-qcard-text", text: q.text });
	// A moment has no words of the film's: your note is what it says.
	if (q.note) card.createDiv({ cls: q.kind === "moment" ? "reel-qcard-text is-note" : "reel-qcard-note", text: q.note });

	const meta = card.createDiv({ cls: "reel-qcard-meta" });
	if (q.time) {
		if (canPlay(q)) {
			const a = meta.createEl("a", { cls: "reel-qcard-time", text: q.time, href: q.link, attr: { "aria-label": `Play from ${q.time} in ObsiTube` } });
			setIcon(a.createSpan({ cls: "reel-qcard-time-icon" }), "play");
		} else {
			// On a computer the scene is in the note: the time goes there, right at the quote.
			// Enter on the card opens the note at the quote.
			const a = meta.createEl("a", { cls: "reel-qcard-time", text: q.time, href: "#", attr: { "aria-label": `Open the note at ${q.time}`, "data-sidebar-jump-open": "" } });
			a.addEventListener("click", (ev) => {
				ev.preventDefault();
				ev.stopPropagation();
				openQuote(plugin, file, q, ev.ctrlKey || ev.metaKey);
			});
		}
	} else if (q.kind === "moment") meta.createSpan({ cls: "reel-qcard-time", text: "Moment" });
	if (ctx.showFilm) meta.createSpan({ cls: "reel-qcard-film", text: ctx.filmLine });
	for (const t of (q.tags ?? []).slice(0, 4)) meta.createSpan({ cls: "reel-qcard-tag", text: `#${t}` });

	// Everything else waits behind one button.
	const hasContext = !!(q.context || q.points?.length || q.source);
	// Cited somewhere: a dot on this same button, and the list inside it.
	const cited = citingNotes(plugin.obsitube.citedAt(file, q.block)).length;
	const more = meta.createEl("button", {
		cls: `reel-qcard-more clickable-icon${cited ? " is-cited" : ""}`,
		attr: {
			type: "button",
			"aria-expanded": "false",
			"aria-label": (hasContext ? "Show context and actions" : "Show actions") + (cited ? `. Cited in ${cited} ${cited === 1 ? "note" : "notes"}` : ""),
		},
	});
	more.createSpan({ text: hasContext ? "Context" : "More" });
	setIcon(more.createSpan({ cls: "reel-qcard-more-icon" }), "chevron-down");

	let extra: HTMLElement | null = null;
	more.addEventListener("click", (ev) => {
		ev.stopPropagation();
		if (extra) {
			extra.remove();
			extra = null;
			more.setAttr("aria-expanded", "false");
			card.removeClass("is-open");
			return;
		}
		extra = card.createDiv({ cls: "reel-qcard-extra" });
		if (q.context) extra.createDiv({ cls: "reel-qcard-context", text: q.context });
		if (q.points?.length) {
			const ul = extra.createEl("ul", { cls: "reel-qcard-points" });
			for (const p of q.points) ul.createEl("li", { text: p });
		}
		if (q.source) extra.createDiv({ cls: "reel-qcard-source", text: `First said: ${q.source}` });
		citedList(plugin, extra, file, q);
		const row = extra.createDiv({ cls: "reel-qcard-actions" });
		const action = (icon: string, label: string, run: (ev: MouseEvent) => void): void => {
			const b = row.createEl("button", { cls: "reel-btn reel-qcard-action", attr: { type: "button" } });
			setIcon(b.createSpan({ cls: "reel-qcard-action-icon" }), icon);
			b.createSpan({ text: label });
			b.addEventListener("click", run);
		};
		action("file-text", "Open in note", (e) => openQuote(plugin, file, q, e.ctrlKey || e.metaKey));
		action("copy", "Copy", () => {
			void navigator.clipboard.writeText(shareQuote(q, ctx.filmLine)).then(
				() => new Notice("Quote copied."),
				() => new Notice("Could not copy the quote.")
			);
		});
		const src = ctx.src;
		if (src) {
			const target = plugin.lastNote?.view;
			if (target?.file && target.file.path !== file.path) {
				action("quote", `Cite in ${target.file.basename}`, () => citeInLastNote(plugin, q, src));
			}
			action("link", "Copy citation", () => copyCitation(plugin, q, src));
		}
		if (ctx.onFilm) action("clapperboard", "Film page", () => ctx.onFilm?.());
		more.setAttr("aria-expanded", "true");
		card.addClass("is-open");
	});
	return card;
}

/** Cite the quote at the cursor of the note you were last writing in, and go back to it. */
export function citeInLastNote(plugin: ReelPlugin, q: ObsiQuote, src: QuoteSource): void {
	const view = plugin.lastNote?.view;
	if (!view?.file || !view.leaf.parent) {
		new Notice("Open a note to cite in first.");
		return;
	}
	insertCitation(plugin, view.editor, view.file, q, src, plugin.settings.citeStyle);
	plugin.app.workspace.setActiveLeaf(view.leaf, { focus: true });
	new Notice(`Cited in ${view.file.basename}.`);
}

/** The citation on the clipboard, linked from wherever it is pasted in the vault's root. */
export function copyCitation(plugin: ReelPlugin, q: ObsiQuote, src: QuoteSource): void {
	const from = plugin.lastNote?.view.file?.path ?? "";
	void navigator.clipboard.writeText(citationFor(plugin, q, src, from, plugin.settings.citeStyle)).then(
		() => new Notice("Citation copied."),
		() => new Notice("Could not copy the citation.")
	);
}

/** "Blade Runner (1982)" or "Severance S2 E4". */
export function filmLineOf(s: { title: string; year?: number; label?: string }): string {
	if (s.label) return `${s.title} ${s.label}`;
	return s.year ? `${s.title} (${s.year})` : s.title;
}

/* ------------------------------------------------------------------ */
/* The Quotes screen                                                   */
/* ------------------------------------------------------------------ */

type Order = "film" | "random";
const ORDERS: { id: Order; label: string; icon: string }[] = [
	{ id: "film", label: "By film", icon: "clapperboard" },
	{ id: "random", label: "Shuffle", icon: "shuffle" },
];
const PAGE = 60;

interface Row extends QuoteRow {
	/** Its place in a shuffle. */
	shuffle: number;
}

/**
 * Every quote you have marked, across every film. Kept by the view across repaints, so the order, the
 * tags and how far you have read survive a library change.
 */
export class QuotesScreen {
	private order: Order = "film";
	private tags = new Set<string>();
	private own = "";
	private shown = PAGE;
	private rows: Row[] | null = null;
	private loading: Promise<void> | null = null;
	private stale = true;
	/**
	 * The titles the view's filter keeps, by note path. Null when no filter is
	 * set. A quote shows only when its title is kept; a quote from a film that
	 * is not in the library has no facts to judge, so a filter hides it.
	 */
	scope: Set<string> | null = null;

	constructor(
		private plugin: ReelPlugin,
		private openFilm: (entry: Entry) => void
	) {}

	/** The quotes changed on disk: read them again at the next render. */
	invalidate(): void {
		this.stale = true;
	}

	private async load(): Promise<void> {
		const sources = await this.plugin.obsitube.allQuotes();
		const rows: Row[] = quoteRows(this.plugin, sources).map((r) => ({ ...r, shuffle: Math.random() }));
		// A scene (a picture with no words) has a card too, though it is not searchable by words.
		for (const src of sources) for (const q of src.parts.quotes) if (!q.text && !q.note) rows.push({ q, src, film: filmLineOf(src), shuffle: Math.random() });
		this.rows = rows;
		this.stale = false;
	}

	/**
	 * @param query the view's search, when it has one
	 * @param ownSearch draw a search field of its own (a phone, where the view's field opens the shared search)
	 */
	render(el: HTMLElement, query: string, ownSearch: boolean): void {
		el.addClass("reel-quotes-screen");
		if (this.stale || !this.rows) {
			const wait = el.createDiv({ cls: "reel-quotes-loading", text: "Reading your quotes…" });
			this.loading ??= this.load().finally(() => (this.loading = null));
			void this.loading.then(() => {
				if (!wait.isConnected) return;
				el.empty();
				this.render(el, query, ownSearch);
			});
			return;
		}
		const rows = this.rows;
		if (!rows.length) {
			renderEmpty(el, {
				icon: "quote",
				title: "No quotes yet",
				body: "Mark lines in ObsiTube while a film plays. Once your vault syncs, they show here and on each film's page.",
			});
			return;
		}

		if (ownSearch) {
			const wrap = el.createDiv({ cls: "reel-quotes-search search-input-container" });
			const input = wrap.createEl("input", {
				cls: "reel-input",
				attr: { type: "search", placeholder: "Search quotes: words, film:, year:, #tag, has:cited", enterkeyhint: "search", "aria-label": "Search quotes" },
			});
			input.value = this.own;
			input.addEventListener("input", () => {
				this.own = input.value;
				this.shown = PAGE;
				this.paintList(list, summary, chips, query);
			});
		}
		const summary = el.createDiv({ cls: "reel-summary" });
		const chips = el.createDiv({ cls: "reel-chips reel-quotes-bar" });
		const list = el.createDiv({ cls: "reel-quotes-list" });
		this.keys(list, el);
		this.paintList(list, summary, chips, query);
	}

	/**
	 * The list by keyboard: up and down (or j and k) move from quote to quote, Enter opens it in its note,
	 * c copies the citation, i cites it in the note you were writing, f opens the film, / goes to the search.
	 */
	private keys(list: HTMLElement, root: HTMLElement): void {
		// One owner of these keys in the list: Sidebar Jump leaves them alone. At either end j and k are not
		// used here, and the view's own keys move on to the bar (view.ts).
		list.setAttr("data-sidebar-jump-own-keys", "j k c i f Enter Home End /");
		list.addEventListener("keydown", (ev) => {
			const card = (ev.target as HTMLElement).closest<HTMLElement>(".reel-qcard");
			if (!card || ev.target !== card) return;
			const cards = Array.from(list.querySelectorAll<HTMLElement>(".reel-qcard"));
			const i = cards.indexOf(card);
			const row = this.byCard.get(card);
			const go = (n: number): void => {
				const next = cards[Math.max(0, Math.min(cards.length - 1, n))];
				next?.focus();
				next?.scrollIntoView({ block: "nearest" });
			};
			const key = ev.key;
			let done = true;
			// Up from the first quote goes on to the bar above (and down from the
			// last to what is below), instead of standing still: the list is not a
			// box you have to Tab out of.
			if ((key === "ArrowUp" || key === "k") && i === 0) return;
			if ((key === "ArrowDown" || key === "j") && i === cards.length - 1) return;
			if (key === "ArrowDown" || key === "j") go(i + 1);
			else if (key === "ArrowUp" || key === "k") go(i - 1);
			else if (key === "Home") go(0);
			else if (key === "End") go(cards.length - 1);
			else if (key === "Enter" && row) openQuote(this.plugin, row.src.file, row.q, ev.ctrlKey || ev.metaKey);
			else if (key === "c" && row) copyCitation(this.plugin, row.q, row.src);
			else if (key === "i" && row) citeInLastNote(this.plugin, row.q, row.src);
			else if (key === "f" && row?.src.entry) this.openFilm(row.src.entry);
			else if (key === "/") root.querySelector<HTMLInputElement>(".reel-quotes-search input")?.focus();
			else done = false;
			if (done) {
				ev.preventDefault();
				ev.stopPropagation();
			}
		});
	}

	/** The row behind each card on screen, for the keys. */
	private byCard = new WeakMap<HTMLElement, Row>();

	private paintList(list: HTMLElement, summary: HTMLElement, chips: HTMLElement, viewQuery: string): void {
		const scope = this.scope;
		const rows = scope ? (this.rows ?? []).filter((r) => !!r.src.entry && scope.has(r.src.entry.path)) : this.rows ?? [];
		const query = (this.own || viewQuery).trim();
		let pick = this.tags.size ? rows.filter((r) => [...this.tags].every((t) => r.q.tags?.includes(t))) : rows;
		let ranked: Row[] | null = null;
		if (query) {
			pick = findQuotes(query, pick);
			// Filters alone keep the screen's order; words rank.
			ranked = readQuery(query).words.trim() ? pick : null;
		}

		// The line above the list: how much there is, and what narrows it.
		summary.empty();
		summary.createSpan({ cls: "reel-summary-label", text: query || this.tags.size || scope ? "Found" : "Quotes" });
		summary.createSpan({ text: `${pick.length} quote${pick.length === 1 ? "" : "s"}` });
		const films = new Set(pick.map((r) => r.src.file.path)).size;
		summary.createSpan({ text: `${films} ${films === 1 ? "film" : "films"}` });
		const withContext = pick.filter((r) => r.q.context).length;
		if (withContext) summary.createSpan({ text: `${withContext} with context` });
		const cited = pick.filter((r) => r.cited).length;
		if (cited) summary.createSpan({ text: `${cited} cited` });

		this.paintChips(chips, rows, () => this.paintList(list, summary, chips, viewQuery));

		list.empty();
		if (!pick.length) {
			renderEmpty(list, {
				icon: "search-x",
				title: query ? `No quote matches "${query}"` : this.tags.size ? "No quote has all those tags" : "No quotes from the titles this filter keeps",
				actions: [
					{
						label: "Show every quote",
						onClick: () => {
							this.own = "";
							this.tags.clear();
							const box = list.parentElement?.querySelector<HTMLInputElement>(".reel-quotes-search input");
							if (box) box.value = "";
							this.paintList(list, summary, chips, "");
						},
					},
				],
			});
			return;
		}

		const ordered = ranked ? pick : this.sorted(pick);
		const page = ordered.slice(0, this.shown);
		if (!ranked && this.order === "film") this.paintByFilm(list, page);
		else for (const r of page) this.card(list, r, true);

		if (ordered.length > page.length) {
			const more = list.createEl("button", {
				cls: "reel-btn reel-quotes-more",
				text: `Show ${Math.min(PAGE, ordered.length - page.length)} more of ${ordered.length - page.length}`,
				attr: { type: "button" },
			});
			more.addEventListener("click", () => {
				this.shown += PAGE;
				const top = list.scrollTop;
				this.paintList(list, summary, chips, viewQuery);
				list.scrollTop = top;
			});
		}
	}

	private sorted(rows: Row[]): Row[] {
		const out = [...rows];
		if (this.order === "random") return out.sort((a, b) => a.shuffle - b.shuffle);
		// Films newest watched first, each film's quotes in movie order.
		return out.sort(
			(a, b) =>
				(b.src.watched ?? "").localeCompare(a.src.watched ?? "") ||
				a.src.file.path.localeCompare(b.src.file.path) ||
				(a.q.seconds < 0 ? 1e9 : a.q.seconds) - (b.q.seconds < 0 ? 1e9 : b.q.seconds)
		);
	}

	private paintByFilm(list: HTMLElement, rows: Row[]): void {
		let group: HTMLElement | null = null;
		let at = "";
		for (const r of rows) {
			if (r.src.file.path !== at) {
				at = r.src.file.path;
				group = list.createDiv({ cls: "reel-quotes-film", attr: { "data-sidebar-jump-group-box": "" } });
				const total = (this.rows ?? []).filter((x) => x.src.file.path === at).length;
				this.filmHead(group, r.src, total);
			}
			this.card(group!, r, false);
		}
	}

	private filmHead(parent: HTMLElement, src: QuoteSource, total: number): void {
		const head = parent.createEl("button", {
			cls: "reel-quotes-film-head",
			attr: {
				type: "button",
				"aria-label": src.entry ? `Open ${src.entry.title}` : `Open the note for ${filmLineOf(src)}`,
			},
		});
		const thumb = head.createDiv({ cls: "reel-quotes-film-thumb" });
		if (src.entry) this.plugin.posters.attach(thumb, src.entry);
		else setIcon(thumb, "film");
		const words = head.createDiv({ cls: "reel-quotes-film-words" });
		words.createDiv({ cls: "reel-quotes-film-title", text: src.entry?.title ?? src.title });
		const facts: string[] = [];
		if (src.label) facts.push(src.label);
		else {
			// The library's year wins: the phone may have guessed the film from a player's title.
			const year = src.entry ? (src.entry.year ?? src.entry.firstAirYear) : src.year;
			if (year) facts.push(String(year));
		}
		facts.push(`${total} quote${total === 1 ? "" : "s"}`);
		if (src.watched) facts.push(prettyDate(src.watched));
		words.createDiv({ cls: "reel-quotes-film-facts", text: facts.join(" · ") });
		// A heading { and } stop on, that Enter opens.
		markJumpRow(head, { label: src.entry?.title ?? src.title, open: true, group: true });
		head.addEventListener("click", (ev) => {
			if (src.entry) this.openFilm(src.entry);
			else openQuote(this.plugin, src.file, null, ev.ctrlKey || ev.metaKey);
		});
	}

	private card(parent: HTMLElement, r: Row, showFilm: boolean): void {
		const entry = r.src.entry;
		const card = quoteCard(parent, r.q, {
			plugin: this.plugin,
			file: r.src.file,
			filmLine: filmLineOf(r.src),
			showFilm,
			onFilm: entry ? () => this.openFilm(entry) : undefined,
			src: r.src,
		});
		card.tabIndex = 0;
		this.byCard.set(card, r);
	}

	/** The order, then the tags you use most. A tag on narrows to quotes that have it. */
	private paintChips(bar: HTMLElement, rows: Row[], repaint: () => void): void {
		bar.empty();
		const order = ORDERS.find((o) => o.id === this.order) ?? ORDERS[0];
		const sort = bar.createEl("button", { cls: "reel-chip reel-quotes-order", attr: { type: "button", "aria-label": `Order: ${order.label}. Change.` } });
		setIcon(sort.createSpan({ cls: "reel-quotes-chip-icon" }), order.icon);
		sort.createSpan({ text: order.label });
		sort.addEventListener("click", () => {
			const menu = new Menu();
			for (const o of ORDERS) {
				menu.addItem((i) =>
					i
						.setTitle(o.label)
						.setIcon(o.icon)
						.setChecked(o.id === this.order)
						.onClick(() => {
							// Shuffle again each time it is picked: that is what a shuffle button is for.
							if (o.id === "random") for (const r of this.rows ?? []) r.shuffle = Math.random();
							this.order = o.id;
							this.shown = PAGE;
							repaint();
						})
				);
			}
			const box = sort.getBoundingClientRect();
			menu.showAtPosition({ x: box.left, y: box.bottom + 4 });
		});

		const counts = new Map<string, number>();
		for (const r of rows) for (const t of r.q.tags ?? []) counts.set(t, (counts.get(t) ?? 0) + 1);
		const top = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 10).map(([t]) => t);
		// A tag that is on stays in the row, even when it is not one of the most used.
		for (const t of this.tags) if (!top.includes(t)) top.unshift(t);
		for (const t of top) {
			const on = this.tags.has(t);
			const chip = bar.createEl("button", {
				cls: `reel-chip reel-quotes-tag${on ? " is-active" : ""}`,
				text: `#${t}`,
				attr: { type: "button", "aria-pressed": String(on) },
			});
			chip.addEventListener("click", () => {
				if (on) this.tags.delete(t);
				else this.tags.add(t);
				this.shown = PAGE;
				repaint();
			});
		}
	}
}
