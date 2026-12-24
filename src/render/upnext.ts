/**
 * Up Next — the screen with no film equivalent, and the one you'd open daily.
 *
 * Every row is one show you're partway through, and the whole row is a single
 * action: tap the button, the range extends by one, `last_watched` moves, done.
 * No modal, no navigation, one thumb.
 */

import { MarkdownPostProcessorContext, MarkdownRenderChild, Menu, Notice, TFile, setIcon } from "obsidian";
import type ReelPlugin from "../main";
import type { Entry } from "../types";
import { nextEpisode, rangeCount } from "../util/ranges";
import { prettyDate, todayISO, formatMinutes } from "../util/dates";
import { onHold } from "../ui/titleMenu";
import { pickTonight } from "../picks";
import { redact } from "../secrets";
import { haptic } from "../util/haptics";
import { renderEmpty } from "../ui/empty";
import { SeasonSheet } from "../ui/seasonSheet";
import { markJumpRow } from "../util/jump";

export interface NextUp {
	season: number;
	episode: number;
}

export class UpNextService {
	constructor(private plugin: ReelPlugin) {}

	/**
	 * The next episode to watch: first gap in the earliest incomplete season,
	 * otherwise episode 1 of the next season that has any episodes at all.
	 */
	nextFor(entry: Entry): NextUp | null {
		if (entry.type !== "tv") return null;
		const seasons = [...entry.seasons].sort((a, b) => a.n - b.n);
		for (const s of seasons) {
			const total = (s as { total?: number }).total ?? 0;
			const seen = rangeCount(s.watched);
			if (total && seen >= total) continue;
			const next = nextEpisode(s.watched, total);
			if (next != null) return { season: s.n, episode: next };
		}
		return null;
	}

	/** Shows with an episode airing today or already waiting unwatched. */
	airingToday(entry: Entry): boolean {
		return !!entry.nextAirDate && entry.nextAirDate <= todayISO();
	}
}

export function registerUpNextBlock(plugin: ReelPlugin): void {
	plugin.registerMarkdownCodeBlockProcessor(
		"up-next",
		(source: string, el: HTMLElement, ctx: MarkdownPostProcessorContext) => {
			const limit = parseInt((source.match(/limit:\s*(\d+)/) ?? [])[1] ?? "0", 10);
			ctx.addChild(new UpNextBlock(plugin, el, limit || undefined));
		}
	);
}

class UpNextBlock extends MarkdownRenderChild {
	constructor(
		private plugin: ReelPlugin,
		containerEl: HTMLElement,
		private limit?: number
	) {
		super(containerEl);
	}

	onload(): void {
		this.containerEl.addClass("reel-block");
		const paint = () => paintUpNext(this.plugin, this.containerEl, this.limit, true);
		paint();
		this.registerEvent(this.plugin.library.on("changed", paint));
	}
}

/** Shared by the code block and the Reel view. */
/**
 * The title line of an Up Next row, with the name in a span that can elide.
 *
 * A helper rather than a convention, because a convention only has to be
 * forgotten once. `.reel-upnext-title` is a flex container — it holds the name
 * *and* a badge — and `text-overflow` applies to the inline content of a block
 * container, so an ellipsis declared on the row itself does nothing at all. The
 * name has to be its own inline box for the browser to have something to elide.
 *
 * That was fixed here in 0.8.14 and the calendar's upcoming rows, which build
 * the same markup in another file, kept cutting titles mid-word — because the
 * fix was a shape the caller had to remember rather than a function it could
 * call. Both go through this now.
 */
export function upnextTitle(body: HTMLElement, text: string): HTMLElement {
	const title = body.createDiv({ cls: "reel-upnext-title" });
	title.createSpan({ cls: "reel-upnext-name", text });
	return title;
}

export function paintUpNext(
	plugin: ReelPlugin,
	containerEl: HTMLElement,
	limit?: number,
	heading = false,
	/** Already narrowed by the view's filters and search, when there are any. */
	entries?: Entry[]
): void {
	new UpNextPainter(plugin, containerEl, limit, heading, entries).render();
}

/** Bumped by Shuffle; resets when Reel reloads. */
let pickSalt = 0;
/** "Show more" stays pressed across repaints; the painter is rebuilt on every library event. */
const expanded = { upNext: false, watchlist: false };

/** The Watchlist section's own choices, kept across repaints for the session. */
type WatchSort = "added" | "oldest" | "short" | "long" | "rated" | "newest" | "oldrelease" | "title" | "service";
const watchState: { kind: "all" | "film" | "tv"; sort: WatchSort; genres: string[]; streaming: boolean } = {
	kind: "all",
	sort: "added",
	genres: [],
	streaming: false,
};

const WATCH_SORTS: [WatchSort, string][] = [
	["added", "Recently added"],
	["oldest", "Waiting longest"],
	["short", "Shortest first"],
	["long", "Longest first"],
	["rated", "Highest rated"],
	["newest", "Newest release"],
	["oldrelease", "Oldest release"],
	["service", "On a service first"],
	["title", "Title A to Z"],
];

class UpNextPainter {
	constructor(
		private plugin: ReelPlugin,
		private containerEl: HTMLElement,
		private limit?: number,
		private heading = false,
		private entries?: Entry[]
	) {}

	render(): void {
		const el = this.containerEl;
		el.empty();
		if (this.heading) el.createDiv({ cls: "reel-block-title", text: "Up next" });

		/*
		 * `inProgress()` reads the whole index, so a search or a genre filter set
		 * in the view had no effect here at all — the tab looked like it was
		 * ignoring you. Narrowing the caller's set to the part-watched shows keeps
		 * one definition of "in progress" while honouring what you asked for.
		 */
		const inProgress = this.plugin.visible(this.plugin.library.inProgress());
		const everything = this.entries
			? inProgress.filter((e) => this.entries?.some((v) => v.path === e.path))
			: inProgress;
		// Up Next answers "what do I watch tonight", so a long tail of shows
		// you last touched months ago is noise. The rest stay one tap away.
		const cap = expanded.upNext && !this.heading ? everything.length : (this.limit ?? 12);
		let rows = everything.slice(0, cap);
		const hidden = everything.length - rows.length;

		// The code block (heading) is "tonight"; the view owns the watchlist.
		const watchAll = this.heading ? [] : this.watchlist();
		if (!rows.length && !watchAll.length) {
			// The library may be full and simply have nothing part-watched, or
			// it may be a fresh install. Those want different offers, and the
			// old single sentence made the same one to both.
			const bare = !this.plugin.library.shows().length;
			renderEmpty(el, {
				icon: "tv",
				title: bare ? "No series yet" : "Nothing part-watched",
				body: bare
					? "Add a series to see it here. One row per show, one tap ticks the next episode."
					: "Every series you have is either finished or not started. Tick an episode and it appears here.",
				actions: [
					{
						label: bare ? "Find a series" : "Add a series",
						primary: true,
						onClick: () => this.plugin.openSearch(),
					},
				],
			});
			return;
		}

		if (!rows.length) {
			el.createDiv({ cls: "reel-upnext-none", text: "Nothing part-watched. Tick an episode and it appears here." });
		}
		const list = el.createDiv({ cls: "reel-upnext" });
		if (hidden > 0) {
			const more = el.createDiv({ cls: "reel-block-count" });
			const btn = more.createEl("button", { cls: "reel-chip", text: `Show ${hidden} more` });
			btn.addEventListener("click", () => {
				// Append the rest rather than re-rendering, and remember it, so a
				// repaint after the next tick does not fold the list back up.
				expanded.upNext = true;
				for (const entry of everything.slice(cap)) list.appendChild(this.row(entry));
				more.remove();
			});
		}
		for (const entry of rows) list.appendChild(this.row(entry));

				if (watchAll.length) this.paintWatchlist(el, watchAll);
	}

	/** Everything you have saved for later, narrowed like the rest of the view. */
	private watchlist(): Entry[] {
		const all = this.plugin.visible(this.plugin.library.all()).filter((e) => e.status === "watchlist");
		return this.entries ? all.filter((e) => this.entries?.some((v) => v.path === e.path)) : all;
	}

	private paintWatchlist(el: HTMLElement, all: Entry[]): void {
		const wrap = el.createDiv({ cls: "reel-watchlist" });
		this.paintPicks(wrap, all);
		const head = wrap.createDiv({ cls: "reel-watchlist-head" });
		head.createDiv({ cls: "reel-block-title", text: "Watchlist" });
		const counts = {
			film: all.filter((e) => e.type === "film").length,
			tv: all.filter((e) => e.type === "tv").length,
		};

		const bar = head.createDiv({ cls: "reel-chips reel-filterbar reel-watchbar" });
		for (const [id, label, n] of [
			["all", "All", all.length],
			["film", "Films", counts.film],
			["tv", "Series", counts.tv],
		] as const) {
			if (id !== "all" && !n) continue;
			const chip = bar.createEl("button", { cls: "reel-chip", attr: { type: "button" } });
			chip.createSpan({ text: label });
			chip.createSpan({ cls: "reel-chip-count", text: String(n) });
			chip.toggleClass("is-active", watchState.kind === id);
			chip.setAttr("aria-pressed", String(watchState.kind === id));
			chip.addEventListener("click", () => {
				watchState.kind = id;
				this.render();
			});
		}
		const sortLabel = WATCH_SORTS.find(([v]) => v === watchState.sort)?.[1] ?? "Sort";
		const sort = bar.createEl("button", { cls: "reel-chip reel-sort-btn", attr: { type: "button", "aria-label": `Sort: ${sortLabel}` } });
		setIcon(sort.createSpan({ cls: "reel-sort-icon" }), "arrow-up-down");
		sort.createSpan({ cls: "reel-sort-label", text: sortLabel });
		sort.addEventListener("click", (ev) => {
			const menu = new Menu();
			for (const [value, text] of WATCH_SORTS) {
				menu.addItem((i) =>
					i
						.setTitle(text)
						.setChecked(watchState.sort === value)
						.onClick(() => {
							watchState.sort = value;
							this.render();
						})
				);
			}
			menu.showAtMouseEvent(ev);
		});

		// Genre and streaming narrow the list, like the Library's filters.
		const allGenres = [...new Set(all.flatMap((e) => e.genres))].sort();
		if (allGenres.length) {
			const g = watchState.genres;
			const genre = bar.createEl("button", { cls: "reel-chip", attr: { type: "button" } });
			setIcon(genre.createSpan({ cls: "reel-filter-btn-icon" }), "tags");
			genre.createSpan({ text: g.length ? g.join(", ") : "Genre" });
			genre.toggleClass("is-active", g.length > 0);
			genre.addEventListener("click", (ev) => {
				const menu = new Menu();
				for (const name of allGenres) {
					menu.addItem((i) =>
						i
							.setTitle(name)
							.setChecked(watchState.genres.includes(name))
							.onClick(() => {
								watchState.genres = watchState.genres.includes(name)
									? watchState.genres.filter((x) => x !== name)
									: [...watchState.genres, name];
								this.render();
							})
					);
				}
				menu.showAtMouseEvent(ev);
			});
		}
		if (all.some((e) => e.providers.length)) {
			const svc = bar.createEl("button", { cls: "reel-chip", attr: { type: "button" } });
			svc.createSpan({ text: "On a service" });
			svc.toggleClass("is-active", watchState.streaming);
			svc.setAttr("aria-pressed", String(watchState.streaming));
			svc.addEventListener("click", () => {
				watchState.streaming = !watchState.streaming;
				this.render();
			});
		}

		let rows = watchState.kind === "all" ? all : all.filter((e) => e.type === watchState.kind);
		if (watchState.genres.length) rows = rows.filter((e) => watchState.genres.every((x) => e.genres.includes(x)));
		if (watchState.streaming) rows = rows.filter((e) => e.providers.length > 0);
		const year = (e: Entry): number => e.year ?? e.firstAirYear ?? 0;
		rows = [...rows].sort((a, b) => {
			switch (watchState.sort) {
				case "oldest": return (a.added ?? 1e15) - (b.added ?? 1e15);
				case "short": return (a.runtime ?? 1e6) - (b.runtime ?? 1e6);
				case "long": return (b.runtime ?? 0) - (a.runtime ?? 0);
				case "rated": return (b.tmdbRating ?? 0) - (a.tmdbRating ?? 0);
				case "newest": return year(b) - year(a);
				case "oldrelease": return (year(a) || 1e6) - (year(b) || 1e6);
				case "service": return b.providers.length - a.providers.length || (b.added ?? 0) - (a.added ?? 0);
				case "title": return a.title.localeCompare(b.title);
				default: return (b.added ?? 0) - (a.added ?? 0);
			}
		});
		if (!rows.length) wrap.createDiv({ cls: "reel-dim", text: "Nothing on your watchlist matches." });

		const list = wrap.createDiv({ cls: "reel-upnext reel-watchlist-list" });
		const shownCap = expanded.watchlist ? rows.length : 40;
		for (const entry of rows.slice(0, shownCap)) list.appendChild(this.watchRow(entry));
		if (rows.length > shownCap) {
			const more = wrap.createDiv({ cls: "reel-block-count" });
			const btn = more.createEl("button", { cls: "reel-chip", text: `Show ${rows.length - 40} more` });
			btn.addEventListener("click", () => {
				expanded.watchlist = true;
				for (const entry of rows.slice(shownCap)) list.appendChild(this.watchRow(entry));
				more.remove();
			});
		}
	}

	/**
	 * A few titles chosen for tonight, with the reason for each. See picks.ts.
	 * What was offered is remembered, so tomorrow's choice is not today's.
	 */
	private paintPicks(wrap: HTMLElement, all: Entry[]): void {
		const settings = this.plugin.settings;
		const now = new Date();
		const picks = pickTonight(all, this.plugin.library.all(), { now, salt: pickSalt, shown: settings.watchPicksShown });
		if (!picks.length) return;

		const box = wrap.createDiv({ cls: "reel-picks" });
		const head = box.createDiv({ cls: "reel-picks-head" });
		head.createDiv({ cls: "reel-block-title", text: "Tonight" });
		const shuffle = head.createEl("button", {
			cls: "reel-chip reel-picks-shuffle",
			attr: { type: "button", "aria-label": "Pick again" },
		});
		setIcon(shuffle.createSpan({ cls: "reel-filter-btn-icon" }), "shuffle");
		shuffle.createSpan({ text: "Shuffle" });
		shuffle.addEventListener("click", () => {
			haptic("tick");
			pickSalt += 1;
			this.render();
		});

		const list = box.createDiv({ cls: "reel-upnext reel-picks-list" });
		for (const pick of picks) {
			const row = this.watchRow(pick.entry);
			row.addClass("reel-pick-row");
			const body = row.querySelector(".reel-upnext-body");
			body?.createDiv({ cls: "reel-pick-reason", text: pick.reason });
			list.appendChild(row);
		}

		// Remember what was offered, once a day per title: a title shown
		// yesterday is passed over today unless nothing else is left.
		const today = now.toISOString().slice(0, 10);
		let changed = false;
		for (const pick of picks) {
			if (settings.watchPicksShown[pick.entry.path]?.slice(0, 10) !== today) {
				settings.watchPicksShown[pick.entry.path] = now.toISOString();
				changed = true;
			}
		}
		const cutoff = now.getTime() - 14 * 86400000;
		for (const [path, when] of Object.entries(settings.watchPicksShown)) {
			if (new Date(when).getTime() < cutoff) {
				delete settings.watchPicksShown[path];
				changed = true;
			}
		}
		if (changed) void this.plugin.saveSettings();
	}

	private watchRow(entry: Entry): HTMLElement {
		const row = createDiv({ cls: "reel-upnext-row reel-watch-row" });
		row.dataset.reelPath = entry.path;
		// One Sidebar Jump stop; Enter opens the title through its poster, not the tick.
		markJumpRow(row, { label: entry.title });
		const thumb = row.createDiv({ cls: "reel-upnext-thumb", attr: { role: "button", tabindex: "0", "aria-label": `Open ${entry.title}`, "data-sidebar-jump-open": "" } });
		this.plugin.posters.attach(thumb, entry);
		const open = () => void this.plugin.openDetail(entry);
		thumb.addEventListener("click", open);

		const body = row.createDiv({ cls: "reel-upnext-body" });
		body.addEventListener("click", open);
		upnextTitle(body, entry.title);
		const meta = body.createDiv({ cls: "reel-upnext-meta" });
		const year = entry.year ?? entry.firstAirYear;
		if (year) meta.createSpan({ cls: "reel-dim", text: String(year) });
		if (entry.type === "film" && entry.runtime) meta.createSpan({ cls: "reel-dim", text: formatMinutes(entry.runtime) });
		if (entry.type === "tv") meta.createSpan({ cls: "reel-dim", text: entry.seasons.length ? `${entry.seasons.length} season${entry.seasons.length === 1 ? "" : "s"}` : "Series" });
		if (entry.tmdbRating) meta.createSpan({ cls: "reel-dim", text: `★ ${entry.tmdbRating.toFixed(1)}` });
		if (entry.genres.length) body.createDiv({ cls: "reel-upnext-meta reel-dim", text: entry.genres.slice(0, 3).join(" · ") });

		const actions = row.createDiv({ cls: "reel-upnext-actions" });
		const file = this.plugin.app.vault.getAbstractFileByPath(entry.path);
		if (file instanceof TFile) {
			const tick = actions.createEl("button", { cls: "reel-tick", text: entry.type === "tv" ? "▶" : "✓", attr: { type: "button" } });
			tick.setAttr("aria-label", entry.type === "tv" ? `Start ${entry.title}` : `Mark ${entry.title} watched`);
			tick.addEventListener("click", async (e) => {
				e.stopPropagation();
				haptic("tick");
				try {
					await this.plugin.notes.setStatus(file, entry.type === "tv" ? "watching" : "watched");
					this.plugin.undo.offer(`${entry.title} ${entry.type === "tv" ? "started" : "marked watched"}`);
				} catch (err) {
					new Notice(`Reel: ${redact(err)}`);
				}
			});
		}
		// No dots: press and hold the row for everything else.
		onHold(this.plugin, row, entry);
		return row;
	}

	/** One row. Detached, so it can be appended lazily by 'show more'. */
	private row(entry: Entry): HTMLElement {
		const next = this.plugin.upNext.nextFor(entry);
		const row = createDiv({ cls: "reel-upnext-row" });
		row.dataset.reelPath = entry.path;

		onHold(this.plugin, row, entry);
		markJumpRow(row, { label: entry.title });
		const thumb = row.createDiv({ cls: "reel-upnext-thumb", attr: { role: "button", tabindex: "0", "aria-label": `Open ${entry.title}`, "data-sidebar-jump-open": "" } });
		this.plugin.posters.attach(thumb, entry);
		// Opens the detail screen rather than the raw note — the note in
		// Live Preview shows frontmatter, not the season strip.
		thumb.addEventListener("click", () => void this.plugin.openDetail(entry));

		const body = row.createDiv({ cls: "reel-upnext-body" });
		const title = upnextTitle(body, entry.title);
		if (this.plugin.upNext.airingToday(entry)) {
			title.createSpan({ cls: "reel-badge new", text: "New" });
		}

		const total = entry.totalEpisodes ?? 0;
		const seen = entry.seasons.reduce((n, s) => n + rangeCount(s.watched), 0);

		const meta = body.createDiv({ cls: "reel-upnext-meta" });
		if (next) meta.createSpan({ cls: "reel-upnext-ep", text: `S${next.season}E${next.episode}` });
		else meta.createSpan({ cls: "reel-dim", text: "All caught up" });
		// How far through, in words as well as a bar — a 3px bar alone is
		// not readable at a glance, and the count is the useful number.
		if (total) meta.createSpan({ cls: "reel-dim", text: `${seen}/${total} · ${Math.round((seen / total) * 100)}%` });
		if (entry.lastWatched?.date) meta.createSpan({ cls: "reel-dim", text: prettyDate(entry.lastWatched.date) });

		if (total) {
			const bar = body.createDiv({ cls: "reel-progress" });
			bar.setCssProps({ "--reel-fill": String(Math.min(1, seen / total)) });
			bar.setAttr("aria-label", `${seen} of ${total} episodes`);
		}

		const actions = row.createDiv({ cls: "reel-upnext-actions" });
		if (next) {
			const tick = actions.createEl("button", {
				cls: "reel-tick",
				text: "✓",
				attr: { type: "button" },
			});
			tick.setAttr("aria-label", `Mark S${next.season}E${next.episode} watched`);
			tick.addEventListener("click", async (e) => {
				e.stopPropagation();
				const file = this.plugin.app.vault.getAbstractFileByPath(entry.path);
				if (!(file instanceof TFile)) return;
				// The signature interaction of the whole app — one thumb, one
				// tap, a row at a time. It is the one that most wants a tick.
				haptic("tick");
				tick.setAttr("disabled", "true");
				try {
					await this.plugin.notes.markEpisode(file, next.season, next.episode);
				} catch (err) {
					new Notice(`Reel: ${redact(err)}`);
					tick.removeAttribute("disabled");
				}
			});
		}
		const more = actions.createEl("button", { cls: "reel-more", text: "⋯" });
		more.setAttr("aria-label", "Open season");
		more.addEventListener("click", (e) => {
			e.stopPropagation();
			new SeasonSheet(this.plugin.app, this.plugin, entry, next?.season ?? 1).open();
		});
		return row;
	}
}
