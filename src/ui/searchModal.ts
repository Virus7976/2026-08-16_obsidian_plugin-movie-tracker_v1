/**
 * The add flow: type, pick, log.
 *
 * `SuggestModal` gives keyboard navigation and the mobile-correct keyboard
 * handling for free. Queries are debounced 300ms — TMDB is rate limited, and
 * firing per keystroke on a phone keyboard is both slow and rude.
 */

import { App, Notice, SuggestModal, TFile, debounce } from "obsidian";
import type ReelPlugin from "../main";
import type { TmdbSearchResult } from "../types";
import { redact } from "../secrets";
import { todayISO, yearOf } from "../util/dates";
import { libraryState } from "../util/libraryState";
import { reportFailure } from "./failure";
import { LogSheet } from "./logSheet";

export class SearchModal extends SuggestModal<TmdbSearchResult> {
	private results: TmdbSearchResult[] = [];
	private lastQuery = "";
	private seq = 0;
	private startQuery = "";
	private resolveResults: ((r: TmdbSearchResult[]) => void) | null = null;

	constructor(
		app: App,
		private plugin: ReelPlugin,
		private opts: {
			watchlist?: boolean;
			query?: string;
			/**
			 * Hand the chosen title back instead of creating a note.
			 *
			 * Lets this double as a title picker — Discover uses it to choose
			 * a seed for "something like this" — rather than a second, nearly
			 * identical TMDB search modal drifting alongside it.
			 */
			onPick?: (item: TmdbSearchResult) => void;
			placeholder?: string;
		} = {}
	) {
		super(app);
		this.setPlaceholder(
			opts.placeholder ??
				(opts.watchlist ? "Add to your watchlist: type a film or series" : "Type a film or series to log")
		);
		this.limit = 20;
		this.modalEl.addClass("reel-modal", "reel-search");
		this.emptyStateText = "Type two letters or more.";
		// Obsidian's own wording ("to navigate"), so this reads like the
		// quick switcher. Shift+Enter is the one-step watchlist add: no sheet.
		this.setInstructions(
			opts.onPick
				? [
						{ command: "↑↓", purpose: "to navigate" },
						{ command: "↵", purpose: "to choose" },
						{ command: "esc", purpose: "to dismiss" },
					]
				: [
						{ command: "↑↓", purpose: "to navigate" },
						{ command: "↵", purpose: opts.watchlist ? "to add" : "to log" },
						{ command: "shift ↵", purpose: "to add to watchlist now" },
						{ command: "esc", purpose: "to dismiss" },
					]
		);
		if (!opts.onPick) {
			this.scope.register(["Shift"], "Enter", (evt) => {
				(this as unknown as { chooser?: { useSelectedItem(e: KeyboardEvent): void } }).chooser?.useSelectedItem(evt);
				return false;
			});
		}

		// Arriving from a library search that found nothing: carry the words
		// across rather than making you type them a second time.
		this.startQuery = opts.query ?? "";
	}

	/** Obsidian's onOpen empties the box, so a carried-over query is set after it. */
	onOpen(): void {
		super.onOpen();
		if (this.startQuery) {
			this.inputEl.value = this.startQuery;
			this.inputEl.dispatchEvent(new Event("input"));
		}
	}

	/** 300ms debounce, with a sequence guard so a slow reply can't overwrite a fast one. */
	private runSearch = debounce(
		async (query: string) => {
			const ticket = ++this.seq;
			try {
				const results = await this.plugin.tmdb.searchMulti(query);
				if (ticket !== this.seq) return;
				this.results = results;
			} catch (e) {
				if (ticket !== this.seq) return;
				this.results = [];
				// Says why (offline, key, rate limit) and offers Retry when it could work.
				reportFailure(e, {
					context: "Search failed",
					retry: () => {
						this.lastQuery = "";
						this.inputEl.dispatchEvent(new Event("input"));
					},
				});
			}
			this.emptyStateText = this.results.length ? "" : "Nothing found. Check the spelling, or try the original title.";
			this.resolveResults?.(this.results);
			this.resolveResults = null;
		},
		300,
		true
	);

	async getSuggestions(query: string): Promise<TmdbSearchResult[]> {
		const q = query.trim();
		if (q.length < 2) {
			this.results = [];
			this.emptyStateText = "Type two letters or more.";
			return [];
		}
		if (q === this.lastQuery && this.results.length) return this.results;
		this.lastQuery = q;

		return new Promise<TmdbSearchResult[]>((resolve) => {
			// Typing again before the debounce fires replaces this resolver.
			// Settling the previous one first stops a pending promise per
			// keystroke piling up for the life of the modal.
			this.resolveResults?.(this.results);
			this.resolveResults = resolve;
			this.runSearch(q);
		});
	}

	renderSuggestion(item: TmdbSearchResult, el: HTMLElement): void {
		el.addClass("reel-suggestion");
		const isTv = item.media_type === "tv";
		const title = isTv ? (item.name ?? "Untitled") : (item.title ?? "Untitled");
		const year = yearOf(isTv ? item.first_air_date : item.release_date);

		const thumb = el.createDiv({ cls: "reel-suggestion-thumb" });
		const url = this.plugin.tmdb.posterUrl(item.poster_path, "w92");
		if (url) {
			const img = thumb.createEl("img", { attr: { src: url, loading: "lazy", alt: "" } });
			img.addEventListener("error", () => {
				img.remove();
				thumb.addClass("is-empty");
			});
		} else {
			thumb.addClass("is-empty");
		}

		const body = el.createDiv({ cls: "reel-suggestion-body" });
		const line = body.createDiv({ cls: "reel-suggestion-title" });
		line.createSpan({ text: title });
		if (year) line.createSpan({ cls: "reel-dim", text: ` ${year}` });

		const meta = body.createDiv({ cls: "reel-suggestion-meta" });
		meta.createSpan({ cls: `reel-badge ${isTv ? "tv" : "film"}`, text: isTv ? "Series" : "Film" });

		// Not just "In library": whether you saw it, when, or how far you are.
		const existing = this.plugin.library.byTmdbId(item.id, isTv ? "tv" : "film");
		if (existing) {
			meta.createSpan({ cls: "reel-badge in-library", text: libraryState(existing) });
			if (existing.rating != null) meta.createSpan({ cls: "reel-dim", text: `★ ${existing.rating}` });
		}

		// Named, so it is not read as your own rating.
		if (item.vote_average) meta.createSpan({ cls: "reel-dim", text: `TMDB ${item.vote_average.toFixed(1)}` });
	}

	async onChooseSuggestion(item: TmdbSearchResult, evt: MouseEvent | KeyboardEvent): Promise<void> {
		// A picker, not an add: hand the choice back and write nothing.
		if (this.opts.onPick) {
			this.opts.onPick(item);
			return;
		}
		const isTv = item.media_type === "tv";
		const type = isTv ? "tv" : "film";
		const existing = this.plugin.library.byTmdbId(item.id, type);
		const title = (isTv ? item.name : item.title) ?? "";

		// Shift+Enter: straight onto the watchlist, no sheet. One step, with Undo.
		if (evt.shiftKey && !existing) {
			try {
				await this.plugin.notes.createFromResult({ ...item, media_type: isTv ? "tv" : "movie" }, { date: todayISO(), watchlist: true });
				this.plugin.undo.offer(`${title} added to your watchlist`);
			} catch (e) {
				new Notice(`Reel: ${redact(e)}`, 8000);
			}
			return;
		}

		if (existing) {
			const file = this.app.vault.getAbstractFileByPath(existing.path);
			if (file instanceof TFile) {
				new LogSheet(this.app, this.plugin, { file, entry: existing }).open();
				return;
			}
		}

		new LogSheet(this.app, this.plugin, {
			pending: { id: item.id, type, title },
			watchlist: this.opts.watchlist,
		}).open();
	}
}
