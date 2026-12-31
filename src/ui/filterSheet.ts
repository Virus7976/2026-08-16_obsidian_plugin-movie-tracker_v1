/**
 * Every filter, in one sheet.
 *
 * The filter bar used to be the whole set laid out flat: type chips, then a
 * status row, then up to fourteen genres, then every list, then two sort
 * dropdowns. On a phone that is a stack taller than the screen, and the answer
 * shipped for it was to hide the lot the moment you typed a search — which is
 * how the library came to have no filtering at all. Deleting the controls was
 * never the fix; the fix is that a control you are not currently setting does
 * not need to be on screen.
 *
 * So the bar keeps only what is *true right now* — the filters you have
 * actually set, as chips you can tap to remove — and everything else lives
 * behind one button. That is a row and a half instead of six rows, and nothing
 * had to be taken away to get there.
 */

import { App, Modal, Platform } from "obsidian";
import type { Entry } from "../types";
import { matchesStatus } from "../util/status";
import { setSelected } from "./a11y";
import { GUIDE_LEVELS, GUIDE_TOPICS, readGuide } from "../parentsGuide";

/**
 * What the library is currently narrowed to.
 *
 * One object rather than six fields on the view, because these now travel
 * between tabs: "Films, sci-fi, four stars and up" means the same thing in the
 * Diary as it does in the Library, and it used to be re-asked on each screen.
 */
export interface FilterState {
	type: "all" | "film" | "tv";
	/*
	 * Sets, not single values.
	 *
	 * These were one string each, so choosing Comedy after Action replaced
	 * Action — the sheet looked like a set of toggles and behaved like a radio
	 * group, with nothing on screen to say so. "I can't select all I want" is
	 * the exact symptom of a control whose appearance promises more than its
	 * type allows.
	 *
	 * Within a set the test is *any* — action or comedy. Across sets it is
	 * *all* — a comedy, on the watchlist, in a list. That is what a person
	 * means when they tick several boxes in one group and one in another, and
	 * it is the only combination that does not collapse to nothing.
	 */
	genres: string[];
	statuses: string[];
	lists: string[];
	sort: string;
	/** Reverse the sort's natural direction. Remembered with the sort. */
	sortFlip: boolean;
	/** Applied where the primary ties. Empty means no tiebreaker. */
	sort2: string;
	/**
	 * How much of the library fits on one screen.
	 *
	 * Two posters per row with a caption under each is a good way to look at six
	 * films and a bad way to look at sixty-six — you scroll past your own library
	 * without ever seeing it. Dense drops the captions and the padding and fits
	 * five to a row; list trades the art for a scannable column.
	 */
	layout: LibraryLayout;
	/*
	 * The facts filters. The rule for all of them: only a fact that is known
	 * and outside the filter hides a title. A film with no year, no IMDb score
	 * or no runtime stays in, because "not known" is not "too old" or "too
	 * long". Two exceptions say so in their names: your own rating (a minimum
	 * needs a rating) and "Only films with a guide".
	 */
	/** Released from this year on. Null for no lower bound. */
	yearFrom: number | null;
	/** Released up to this year. Null for no upper bound. */
	yearTo: number | null;
	/** IMDb rating at least this. */
	imdbMin: number | null;
	/** Your own rating at least this, out of 5. Hides unrated titles. */
	myMin: number | null;
	/** Runtime in minutes at most this (an episode, for a series). */
	maxRuntime: number | null;
	/** Any of these certifications. */
	certs: string[];
	/** On any of these services. */
	providers: string[];
	likedOnly: boolean;
	/** Per parents-guide topic, the highest level to keep: 0 none, 1 mild, 2 moderate. */
	guideMax: Record<string, number>;
	/** Hide titles whose guide has not been read. */
	guideKnownOnly: boolean;
}

/** The decade chips. "Before 1990" has only an upper bound. */
export const DECADES: { label: string; from: number | null; to: number | null }[] = [
	{ label: "2020s", from: 2020, to: 2029 },
	{ label: "2010s", from: 2010, to: 2019 },
	{ label: "2000s", from: 2000, to: 2009 },
	{ label: "1990s", from: 1990, to: 1999 },
	{ label: "Before 1990", from: null, to: 1989 },
];
export const IMDB_MINS = [6, 6.5, 7, 7.5, 8];
export const MY_MINS = [3, 3.5, 4, 4.5, 5];
export const RUNTIMES: [number, string][] = [
	[90, "Under 1h 30"],
	[120, "Under 2h"],
	[150, "Under 2h 30"],
];
/** Certifications in the order a person reads them, films then series. Others follow, A to Z. */
export const CERT_ORDER = ["G", "PG", "PG-13", "R", "NC-17", "TV-Y", "TV-Y7", "TV-G", "TV-PG", "TV-14", "TV-MA"];

/** The decade chip matching the current years, if one does. */
export function decadeOf(f: Pick<FilterState, "yearFrom" | "yearTo">): (typeof DECADES)[number] | undefined {
	if (f.yearFrom == null && f.yearTo == null) return undefined;
	return DECADES.find((d) => d.from === f.yearFrom && d.to === f.yearTo);
}

function yearOf(e: Entry): number | undefined {
	return e.year ?? e.firstAirYear;
}

/** Minutes: the film, or one episode of a series. */
function runtimeOf(e: Entry): number | undefined {
	return e.type === "tv" ? e.episodeRuntime ?? e.runtime : e.runtime;
}

const certKey = (c: string): string => c.trim().toUpperCase().replace(/\s+/g, "");

/** "Violence up to mild". */
function guideLabel(topic: string, max: number): string {
	return `${topic} up to ${GUIDE_LEVELS[max]?.toLowerCase() ?? max}`;
}

function minutesLabel(m: number): string {
	return RUNTIMES.find(([v]) => v === m)?.[1] ?? `Under ${m} min`;
}

export type LibraryLayout = "grid" | "dense" | "list";

export const LAYOUTS: { id: LibraryLayout; label: string; icon: string }[] = [
	{ id: "grid", label: "Posters", icon: "layout-grid" },
	{ id: "dense", label: "Dense", icon: "grip" },
	{ id: "list", label: "List", icon: "list" },
];

export function emptyFilters(): FilterState {
	return {
		type: "all",
		genres: [],
		statuses: [],
		lists: [],
		sort: "watched",
		sortFlip: false,
		sort2: "",
		layout: "grid",
		yearFrom: null,
		yearTo: null,
		imdbMin: null,
		myMin: null,
		maxRuntime: null,
		certs: [],
		providers: [],
		likedOnly: false,
		guideMax: {},
		guideKnownOnly: false,
	};
}

/** Clear every filter, keeping how the list is sorted and laid out. */
export function clearAllFilters(f: FilterState, keepType = false): void {
	const { sort, sortFlip, sort2, layout, type } = f;
	Object.assign(f, emptyFilters(), { sort, sortFlip, sort2, layout }, keepType ? { type } : {});
}

/** Add or remove one value from a set, in place. */
function toggle(set: string[], value: string): void {
	const at = set.indexOf(value);
	if (at >= 0) set.splice(at, 1);
	else set.push(value);
}

export interface ActiveFilter {
	key: keyof FilterState;
	label: string;
	/** The member of the set this chip stands for, for the multi-select keys. */
	value?: string;
}

/**
 * Everything set by hand, ignoring sort — sort is always *something*.
 *
 * One entry per *value*, not per category, so the bar can offer each one its
 * own x. With three genres set, a single "Genre" chip would make removing the
 * middle one impossible without clearing all three and starting again.
 */
export function activeFilters(f: FilterState): ActiveFilter[] {
	const out: ActiveFilter[] = [];
	if (f.type !== "all") out.push({ key: "type", label: f.type === "film" ? "Films" : "Series" });
	for (const s of f.statuses) out.push({ key: "statuses", label: s, value: s });
	for (const g of f.genres) out.push({ key: "genres", label: g, value: g });
	for (const l of f.lists) out.push({ key: "lists", label: `☰ ${l}`, value: l });
	if (f.yearFrom != null || f.yearTo != null) {
		const d = decadeOf(f);
		const label = d ? d.label : f.yearFrom != null && f.yearTo != null ? `${f.yearFrom} to ${f.yearTo}` : f.yearFrom != null ? `From ${f.yearFrom}` : `Up to ${f.yearTo}`;
		out.push({ key: "yearFrom", label });
	}
	if (f.imdbMin != null) out.push({ key: "imdbMin", label: `IMDb ${f.imdbMin}+` });
	if (f.myMin != null) out.push({ key: "myMin", label: f.myMin >= 5 ? "Mine 5 ★" : `Mine ${f.myMin}+ ★` });
	if (f.maxRuntime != null) out.push({ key: "maxRuntime", label: minutesLabel(f.maxRuntime) });
	for (const c of f.certs ?? []) out.push({ key: "certs", label: c, value: c });
	for (const p of f.providers ?? []) out.push({ key: "providers", label: p, value: p });
	if (f.likedOnly) out.push({ key: "likedOnly", label: "Liked" });
	for (const [topic, max] of Object.entries(f.guideMax ?? {})) out.push({ key: "guideMax", label: guideLabel(topic, max), value: topic });
	if (f.guideKnownOnly) out.push({ key: "guideKnownOnly", label: "Has a guide" });
	return out;
}

export function clearFilter(f: FilterState, key: keyof FilterState, value?: string): void {
	if (key === "type") f.type = "all";
	else if (key === "statuses") f.statuses = value ? f.statuses.filter((v) => v !== value) : [];
	else if (key === "genres") f.genres = value ? f.genres.filter((v) => v !== value) : [];
	else if (key === "lists") f.lists = value ? f.lists.filter((v) => v !== value) : [];
	else if (key === "yearFrom" || key === "yearTo") {
		f.yearFrom = null;
		f.yearTo = null;
	} else if (key === "imdbMin") f.imdbMin = null;
	else if (key === "myMin") f.myMin = null;
	else if (key === "maxRuntime") f.maxRuntime = null;
	else if (key === "certs") f.certs = value ? f.certs.filter((v) => v !== value) : [];
	else if (key === "providers") f.providers = value ? f.providers.filter((v) => v !== value) : [];
	else if (key === "likedOnly") f.likedOnly = false;
	else if (key === "guideMax") {
		if (value) {
			const next = { ...f.guideMax };
			delete next[value];
			f.guideMax = next;
		} else f.guideMax = {};
	} else if (key === "guideKnownOnly") f.guideKnownOnly = false;
}

/** Apply the shared filters to a pool. Sorting stays with the caller. */
export function narrow(rows: Entry[], f: FilterState): Entry[] {
	let out = rows;
	if (f.type !== "all") out = out.filter((e) => e.type === f.type);
	if (f.statuses.length) {
		/*
		 * "Watched" means you have seen it, which is a fact about your history
		 * — not a label a later intent can overwrite. Putting a film you have
		 * already seen back on the watchlist sets `status` to "watchlist", and
		 * filtering the raw field then dropped it out of "watched" entirely, so
		 * the app appeared to forget you had ever seen it.
		 *
		 * That reasoning is right and the code got it backwards: it *replaced*
		 * the status test with the dates test instead of adding to it. So a
		 * film marked watched but carrying no logged dates — an import, or
		 * anything ticked off without a date — matched neither branch and
		 * vanished from its own filter. Selecting watched, watching and
		 * completed then returned far fewer titles than the library holds,
		 * with no way to tell which ones had gone or why.
		 *
		 * Either signal counts. A date proves it; the label claims it; both
		 * mean you have seen it.
		 *
		 * And it was still only half fixed, for two reasons that both bit.
		 *
		 * Series were excluded from the whole idea — `e.type !== "tv"` — so a
		 * show only matched "watched" if its status said that word, which for a
		 * series it never does: shows are "watching" or "completed". And
		 * "completed" itself was tested against the raw label, so finishing a
		 * series and then queuing it for a rewatch dropped it out of
		 * "completed" as well.
		 *
		 * The reasoning now lives in `matchesStatus`, where every screen can
		 * reach it, rather than being an expression inside one filter.
		 */
		out = out.filter((e) => f.statuses.some((s) => matchesStatus(e, s)));
	}
	if (f.genres.length) out = out.filter((e) => f.genres.some((g) => e.genres.includes(g)));
	if (f.lists.length) out = out.filter((e) => f.lists.some((l) => e.lists.includes(l)));

	// The facts filters: an unknown fact never hides a title.
	const from = f.yearFrom ?? null;
	const to = f.yearTo ?? null;
	if (from != null || to != null) {
		out = out.filter((e) => {
			const y = yearOf(e);
			return !y || ((from == null || y >= from) && (to == null || y <= to));
		});
	}
	const imdbMin = f.imdbMin ?? null;
	if (imdbMin != null) out = out.filter((e) => e.imdbRating == null || e.imdbRating >= imdbMin);
	const myMin = f.myMin ?? null;
	// A minimum of your own needs a rating of your own: unrated is not "at least 4".
	if (myMin != null) out = out.filter((e) => e.rating != null && e.rating >= myMin);
	const maxRuntime = f.maxRuntime ?? null;
	if (maxRuntime != null) {
		out = out.filter((e) => {
			const m = runtimeOf(e);
			return !m || m <= maxRuntime;
		});
	}
	if (f.certs?.length) {
		const want = new Set(f.certs.map(certKey));
		out = out.filter((e) => !e.certification || want.has(certKey(e.certification)));
	}
	if (f.providers?.length) out = out.filter((e) => !e.providers?.length || f.providers.some((p) => e.providers.includes(p)));
	if (f.likedOnly) out = out.filter((e) => e.liked === true);
	const caps = Object.entries(f.guideMax ?? {});
	if (caps.length || f.guideKnownOnly) {
		out = out.filter((e) => {
			const guide = readGuide(e.parentsGuide);
			if (f.guideKnownOnly && !guide.size) return false;
			for (const [topic, max] of caps) {
				const level = guide.get(topic);
				if (level != null && level > max) return false;
			}
			return true;
		});
	}
	return out;
}

/** Is any parents-guide filter set? The view reads guides in the background while one is. */
export function wantsGuides(f: FilterState): boolean {
	return f.guideKnownOnly || Object.keys(f.guideMax ?? {}).length > 0;
}

export const SORT_OPTIONS: [string, string][] = [
	["watched", "Recently watched"],
	["added", "Recently added"],
	["rating", "My rating"],
	["imdb_rating", "IMDb rating"],
	["metacritic", "Metacritic"],
	["tmdb_rating", "TMDB rating"],
	["title", "Title"],
	["year", "Year"],
	["runtime", "Runtime"],
	["popularity", "Popularity"],
	["certification", "Certification"],
	["random", "Shuffle"],
];

/**
 * What Discover adds: it filters TMDB's catalogue, not your library, so the
 * type is a switch, genres come from TMDB, and "something like" a title is a
 * filter of its own. Same sheet and the same state; only the sections that
 * mean something for titles you do not own are drawn.
 */
export interface DiscoverHooks {
	/** TMDB's genres for the current type. May still be loading. */
	genres: () => { id: number; name: string }[];
	/** Films or series: Discover always shows one of the two. */
	currentType: () => "film" | "tv";
	setType: (type: "film" | "tv") => void;
	seedTitle: () => string | null;
	pickSeed: (done: () => void) => void;
	clearSeed: () => void;
	/** Clear everything Discover shows, the seed included. */
	clearAll: () => void;
}

interface Options {
	/** The pool the chips are built from, so no chip returns nothing. Empty on Discover. */
	pool: Entry[];
	lists: string[];
	/** Sorting is meaningless on the Diary and Stats, so those tabs hide it. */
	showSort: boolean;
	onChange: () => void;
	/** Set when the sheet is opened from Discover. */
	discover?: DiscoverHooks;
}

/**
 * The sheet.
 *
 * Every option is drawn, at full height, with room to read it — the opposite
 * trade to the bar, and the right one for a surface you opened deliberately.
 * Changes apply as you make them rather than on a Done button: you are looking
 * at a list, and the point of a filter is to watch it narrow.
 *
 * Three things had made that untrue in practice.
 *
 * Each section was single-select, so a second genre replaced the first.
 *
 * Every tap called `redraw()`, which emptied the body and rebuilt it. That
 * threw away the scroll position, so choosing a genre — which is two thirds of
 * the way down — bounced the sheet back to the top and you had to find your
 * place again for the next one. Nothing about picking a genre changes which
 * genres are on offer, so almost every one of those rebuilds was avoidable;
 * only Type changes what the other sections contain.
 *
 * And there was no foot: no count, and nothing to press when you were done, so
 * the only way out was the x in the corner, which reads as "cancel".
 */
export class FilterSheet extends Modal {
	private body!: HTMLElement;
	private countEl: HTMLElement | null = null;

	constructor(
		app: App,
		private filters: FilterState,
		private opts: Options
	) {
		super(app);
	}

	onOpen(): void {
		const { contentEl, modalEl } = this;
		modalEl.addClass("reel-modal");
		modalEl.addClass("reel-filter-sheet");
		if (Platform.isPhone) modalEl.addClass("reel-sheet");

		contentEl.addClass("reel-filter-content");
		const head = contentEl.createDiv({ cls: "reel-filter-head" });
		head.createEl("h3", { cls: "reel-log-title", text: "Filters" });

		this.body = contentEl.createDiv({ cls: "reel-filter-body" });
		this.redraw();

		/*
		 * The foot: what you are about to get, and the way out.
		 *
		 * `reel-log-actions` as well as its own class, so it inherits the
		 * sticky treatment every other sheet foot uses — including reaching the
		 * bottom of the sheet rather than floating above the strip reserved for
		 * Obsidian's + button.
		 *
		 * The count is the honest part. Narrowing to nothing is easy to do by
		 * accident with several sets active, and "Show 0 titles" says so while
		 * you can still fix it, rather than after the sheet has closed over an
		 * empty screen.
		 */
		const foot = contentEl.createDiv({ cls: "reel-log-actions reel-filter-actions" });
		const clear = foot.createEl("button", { cls: "reel-btn reel-filter-clear", text: "Clear all", attr: { type: "button" } });
		clear.addEventListener("click", () => {
			if (this.opts.discover) this.opts.discover.clearAll();
			else {
				clearAllFilters(this.filters);
				this.opts.onChange();
			}
			this.redraw();
		});
		const done = foot.createEl("button", { cls: "reel-btn mod-cta reel-filter-done" });
		this.countEl = done.createSpan();
		done.addEventListener("click", () => this.close());
		this.paintCount();
	}

	/** Called when Discover's genre list arrives after the sheet is already open. */
	refresh(): void {
		if (this.body?.isConnected) this.redraw();
	}

	/** How many titles the current set would show. */
	private paintCount(): void {
		if (!this.countEl) return;
		if (this.opts.discover) {
			this.countEl.setText("Show results");
			return;
		}
		const n = narrow(this.opts.pool, this.filters).length;
		this.countEl.setText(n === 1 ? "Show 1 title" : `Show ${n} titles`);
	}

	/**
	 * Rebuild the body, keeping your place in it.
	 *
	 * Called only when the offered chips could actually have changed — Type,
	 * and Clear all. Everything else toggles in place.
	 */
	private redraw(): void {
		const el = this.body;
		const keepScroll = el.scrollTop;
		el.empty();

		const section = (label: string, asOptions = false): HTMLElement => {
			const box = el.createDiv({ cls: "reel-filter-section" });
			box.createDiv({ cls: "reel-filter-label", text: label });
			return box.createDiv({ cls: asOptions ? "reel-opts" : "reel-chips reel-filter-chips" });
		};

		/** Long lists show their first few and fold the rest behind one button. */
		const fold = (group: HTMLElement, limit: number): void => {
			const all = Array.from(group.children) as HTMLElement[];
			const hidden = all.slice(limit).filter((c) => !c.hasClass("is-active"));
			if (!hidden.length) return;
			hidden.forEach((c) => c.addClass("is-folded"));
			const more = group.parentElement?.createEl("button", {
				cls: "reel-filter-more",
				text: `Show ${hidden.length} more`,
				attr: { type: "button", "aria-expanded": "false" },
			});
			more?.addEventListener("click", () => {
				const open = more.getAttr("aria-expanded") !== "true";
				hidden.forEach((c) => c.toggleClass("is-folded", !open));
				more.setAttr("aria-expanded", String(open));
				more.setText(open ? "Show less" : `Show ${hidden.length} more`);
			});
		};

		/**
		 * The number on a chip.
		 *
		 * Written as its own element rather than into the label, so it can be
		 * dimmed and so a screen reader announces "Watchlist, 23 titles" rather
		 * than the string "Watchlist 23".
		 *
		 * This is the answer to "how many films are on my watchlist", put where
		 * the question is actually asked. It was answerable before — tick the
		 * chip, read the count at the bottom — but that is a question you have
		 * to already suspect the answer to, and the whole point of a number is
		 * being able to see it without asking.
		 */
		const withCount = (b: HTMLElement, label: string, n: number | undefined): void => {
			if (b.hasClass("reel-opt")) {
				b.createSpan({ cls: "reel-opt-mark" });
				b.createSpan({ cls: "reel-opt-label", text: label });
			} else b.setText(label);
			if (n == null) return;
			b.createSpan({ cls: "reel-chip-count", text: String(n) });
			b.setAttr("aria-label", `${label}, ${n} title${n === 1 ? "" : "s"}`);
		};

		/** A chip that switches one of several exclusive values. */
		const one = (
			into: HTMLElement,
			label: string,
			active: boolean,
			onClick: () => void,
			count?: number
		): void => {
			const b = into.createEl("button", { cls: into.hasClass("reel-opts") ? "reel-opt" : "reel-chip", attr: { type: "button" } });
			withCount(b, label, count);
			setSelected(b, active);
			b.addEventListener("click", () => {
				onClick();
				this.opts.onChange();
				this.redraw();
			});
		};

		/**
		 * A chip that ticks on and off, and does not disturb anything else.
		 *
		 * No redraw: the chip repaints itself, the count updates, the library
		 * behind the sheet re-narrows, and the sheet stays exactly where you
		 * left it. That is the difference between ticking four genres in four
		 * taps and ticking one, scrolling back down, ticking another.
		 */
		const many = (
			into: HTMLElement,
			label: string,
			set: string[],
			value: string,
			count?: number
		): void => {
			const b = into.createEl("button", { cls: into.hasClass("reel-opts") ? "reel-opt" : "reel-chip", attr: { type: "button" } });
			withCount(b, label, count);
			setSelected(b, set.includes(value));
			b.addEventListener("click", () => {
				toggle(set, value);
				// "Watchlist" means not seen yet, and "watched" means seen: ticking
				// both returned everything and read as the watchlist showing other
				// films. Choosing one of them drops the other.
				if (set === this.filters.statuses && set.includes(value)) {
					const clash = value === "watchlist" ? "watched" : value === "watched" ? "watchlist" : "";
					const at = clash ? set.indexOf(clash) : -1;
					if (at >= 0) {
						set.splice(at, 1);
						this.opts.onChange();
						this.redraw();
						return;
					}
				}
				setSelected(b, set.includes(value));
				this.opts.onChange();
				this.paintCount();
			});
		};

		/** An on/off chip for a yes/no filter. No redraw, like `many`. */
		const flag = (into: HTMLElement, label: string, get: () => boolean, set: (on: boolean) => void, count?: number): void => {
			const b = into.createEl("button", { cls: "reel-chip", attr: { type: "button" } });
			withCount(b, label, count);
			setSelected(b, get());
			b.addEventListener("click", () => {
				set(!get());
				setSelected(b, get());
				this.opts.onChange();
				this.paintCount();
			});
		};

		/** Single choice among thresholds, with "Any" first. */
		const choice = <T,>(label: string, values: [T, string, number?][], current: T | null, setTo: (v: T | null) => void): void => {
			const row = section(label);
			one(row, "Any", current == null, () => setTo(null));
			for (const [v, text, n] of values) one(row, text, current === v, () => setTo(current === v ? null : v), n);
		};

		const decadeSection = (pool: Entry[] | null): void => {
			const current = decadeOf(this.filters);
			const offered = DECADES.map((d) => {
				const n = pool
					? pool.filter((e) => {
							const y = yearOf(e);
							return !!y && (d.from == null || y >= d.from) && (d.to == null || y <= d.to);
						}).length
					: undefined;
				return { d, n };
			}).filter(({ d, n }) => n == null || n > 0 || d === current);
			if (!offered.length) return;
			const row = section("Decade");
			one(row, "Any", !current && this.filters.yearFrom == null && this.filters.yearTo == null, () => {
				this.filters.yearFrom = null;
				this.filters.yearTo = null;
			});
			for (const { d, n } of offered) {
				one(
					row,
					d.label,
					current === d,
					() => {
						const off = current === d;
						this.filters.yearFrom = off ? null : d.from;
						this.filters.yearTo = off ? null : d.to;
					},
					n
				);
			}
		};

		const imdbSection = (): void =>
			choice(
				"IMDb rating",
				IMDB_MINS.map((m) => [m, `${m}+`] as [number, string]),
				this.filters.imdbMin ?? null,
				(v) => (this.filters.imdbMin = v)
			);

		if (this.opts.discover) {
			const hooks = this.opts.discover;
			const kindsRow = section("Type", true);
			for (const [value, label] of [
				["film", "Films"],
				["tv", "Series"],
			] as const) {
				one(kindsRow, label, hooks.currentType() === value, () => hooks.setType(value));
			}

			const like = section("Similar to");
			const seed = hooks.seedTitle();
			if (seed) one(like, `${seed}  ✕`, true, () => hooks.clearSeed());
			else {
				const b = like.createEl("button", { cls: "reel-chip", text: "Pick a title…", attr: { type: "button" } });
				b.addEventListener("click", () =>
					hooks.pickSeed(() => {
						this.opts.onChange();
						this.redraw();
					})
				);
			}

			const genres = hooks.genres();
			const gbox = section("Genre");
			if (!genres.length) gbox.createSpan({ cls: "reel-dim", text: "Loading…" });
			// Several at once: Action and Comedy together means action comedies.
			for (const g of genres) many(gbox, g.name, this.filters.genres, g.name);
			fold(gbox, Platform.isPhone ? 8 : 99);

			decadeSection(null);
			imdbSection();
			el.scrollTop = keepScroll;
			this.paintCount();
			return;
		}

		const kinds = section("Type", true);
		for (const [value, label] of [
			["all", "Everything"],
			["film", "Films"],
			["tv", "Series"],
		] as const) {
			/*
			 * Counted against this section's own pool, like every other count
			 * in the sheet — not against the filters as they currently stand.
			 *
			 * The first version did the latter, on the reasoning that a number
			 * should predict the tap. Rendered, it was plainly wrong: "Films 3"
			 * sat directly above "watched 34", because Type was being narrowed
			 * by two ticked genres and Status was not. Two rows of numbers
			 * computed against different pools, four millimetres apart, read as
			 * a bug however defensible each one is alone.
			 *
			 * So a count follows the same rule as the chip it sits on. Status
			 * chips are built from the pool after Type, and count that way;
			 * Type chips are built from everything, and count that way. The
			 * button at the bottom is the one that answers "what will I get" —
			 * it is labelled "Show N titles" and it is the only number here
			 * that moves with every filter at once.
			 */
			one(
				kinds,
				label,
				this.filters.type === value,
				() => (this.filters.type = value),
				value === "all"
					? this.opts.pool.length
					: this.opts.pool.filter((e) => e.type === value).length
			);
		}

		// Built from the pool as it stands *after* Type, so a chip is never
		// offered that would empty the screen. The other sets are excluded
		// deliberately: which genres exist does not depend on which genres you
		// have ticked, and rebuilding the list from the narrowed pool would
		// make chips vanish from under your thumb as you used them.
		const pool = narrow(this.opts.pool, { ...emptyFilters(), type: this.filters.type });

		const statuses = [...new Set(pool.map((e) => e.status))].filter(Boolean).sort();
		if (statuses.length > 1) {
			const row = section("Status", true);
			/*
			 * Counted with `matchesStatus`, not `e.status === s`.
			 *
			 * The chip *list* is built from the raw labels, because those are
			 * the words in your notes — but ticking one filters through
			 * `matchesStatus`, where "watched" and "completed" are answered from
			 * your logged dates and episode progress rather than from a label a
			 * later intention can overwrite. Counting the labels would print a
			 * number next to the chip that the chip then disagrees with.
			 */
			for (const s of statuses) {
				many(row, s, this.filters.statuses, s, pool.filter((e) => matchesStatus(e, s)).length);
			}
		}

		const genres = [...new Set(pool.flatMap((e) => e.genres))].filter(Boolean).sort();
		if (genres.length > 1) {
			const row = section("Genre");
			// Every genre, not the first fourteen. The cap existed because the
			// bar was one line; a sheet scrolls.
			for (const g of genres) many(row, g, this.filters.genres, g);
			fold(row, 8);
		}

		if (this.opts.lists.length) {
			const row = section("Lists");
			for (const name of this.opts.lists) many(row, name, this.filters.lists, name);
			fold(row, 6);
		}

		/* ---- Facts about the title. Each section only when there is something to pick. ---- */

		decadeSection(pool);

		if (pool.some((e) => e.imdbRating != null)) imdbSection();

		if (pool.some((e) => e.rating != null)) {
			choice(
				"Your rating",
				MY_MINS.map((m) => [m, m >= 5 ? "5 ★" : `${m}+ ★`] as [number, string]),
				this.filters.myMin ?? null,
				(v) => (this.filters.myMin = v)
			);
		}

		if (pool.some((e) => runtimeOf(e))) {
			choice(
				"Runtime",
				RUNTIMES.map(([m, text]) => [m, text] as [number, string]),
				this.filters.maxRuntime ?? null,
				(v) => (this.filters.maxRuntime = v)
			);
		}

		const certCounts = new Map<string, number>();
		for (const e of pool) if (e.certification) certCounts.set(e.certification, (certCounts.get(e.certification) ?? 0) + 1);
		for (const c of this.filters.certs) if (!certCounts.has(c)) certCounts.set(c, 0);
		if (certCounts.size) {
			const rank = (c: string): number => {
				const at = CERT_ORDER.indexOf(certKey(c));
				return at < 0 ? CERT_ORDER.length : at;
			};
			const certs = [...certCounts.keys()].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
			const row = section("Age rating");
			for (const c of certs) many(row, c, this.filters.certs, c, certCounts.get(c));
			fold(row, 8);
		}

		const provCounts = new Map<string, number>();
		for (const e of pool) for (const p of e.providers ?? []) provCounts.set(p, (provCounts.get(p) ?? 0) + 1);
		for (const p of this.filters.providers) if (!provCounts.has(p)) provCounts.set(p, 0);
		if (provCounts.size) {
			const row = section("Streaming on");
			const names = [...provCounts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([p]) => p);
			for (const p of names) many(row, p, this.filters.providers, p, provCounts.get(p));
			fold(row, 6);
		}

		const liked = pool.filter((e) => e.liked).length;
		if (liked || this.filters.likedOnly) {
			const row = section("Show only");
			flag(row, "Liked", () => this.filters.likedOnly, (on) => (this.filters.likedOnly = on), liked);
		}

		/*
		 * The parents guide, one row per topic.
		 *
		 * The guide is read from IMDb, so most titles start without one. A title
		 * with no guide stays in until its guide is known; while any of these is
		 * set, Reel reads the missing guides in the background and the list
		 * narrows as they arrive.
		 */
		const guidable = pool.filter((e) => e.parentsGuide?.length || e.imdbId).length;
		if (guidable || wantsGuides(this.filters)) {
			const box = el.createDiv({ cls: "reel-filter-section reel-filter-guide" });
			box.createDiv({ cls: "reel-filter-label", text: "Parents guide" });
			for (const topic of GUIDE_TOPICS) {
				const sub = box.createDiv({ cls: "reel-filter-guide-row" });
				sub.createDiv({ cls: "reel-filter-sublabel", text: topic });
				const row = sub.createDiv({ cls: "reel-chips reel-filter-chips" });
				const current = this.filters.guideMax[topic];
				const setMax = (v: number | null): void => {
					const next = { ...this.filters.guideMax };
					if (v == null) delete next[topic];
					else next[topic] = v;
					this.filters.guideMax = next;
				};
				one(row, "Any", current == null, () => setMax(null));
				for (const lvl of [0, 1, 2]) one(row, GUIDE_LEVELS[lvl], current === lvl, () => setMax(current === lvl ? null : lvl));
			}
			const known = pool.filter((e) => e.parentsGuide?.length).length;
			const only = box.createDiv({ cls: "reel-chips reel-filter-chips" });
			flag(only, "Only films with a guide", () => this.filters.guideKnownOnly, (on) => (this.filters.guideKnownOnly = on), known);
			box.createDiv({ cls: "reel-dim reel-filter-note", text: "Read from IMDb. Titles with no guide yet stay in." });
		}

		if (this.opts.showSort) {
			const sortBox = el.createDiv({ cls: "reel-filter-section" });
			sortBox.createDiv({ cls: "reel-filter-label", text: "Sort" });
			const firstRow = sortBox.createDiv({ cls: "reel-sort-row" });
			const first = firstRow.createEl("select", { cls: "reel-select dropdown" });
			for (const [value, label] of SORT_OPTIONS) first.createEl("option", { value, text: label });
			first.value = this.filters.sort;
			const flip = firstRow.createEl("button", { cls: "reel-chip reel-sort-flip", attr: { type: "button" } });
			setSelected(flip, this.filters.sortFlip);
			flip.setText("Reverse");
			flip.addEventListener("click", () => {
				this.filters.sortFlip = !this.filters.sortFlip;
				setSelected(flip, this.filters.sortFlip);
				this.opts.onChange();
			});
			first.addEventListener("change", () => {
				this.filters.sort = first.value;
				this.opts.onChange();
				this.redraw();
			});

			// "Highest rated, and among equals the most recent" is a real
			// question a single sort cannot answer.
			sortBox.createDiv({ cls: "reel-filter-label", text: "Then by" });
			const second = sortBox.createEl("select", { cls: "reel-select dropdown" });
			second.createEl("option", { value: "", text: "—" });
			for (const [value, label] of SORT_OPTIONS) {
				if (value === this.filters.sort || value === "random") continue;
				second.createEl("option", { value, text: label });
			}
			second.value = this.filters.sort2;
			second.addEventListener("change", () => {
				this.filters.sort2 = second.value;
				this.opts.onChange();
			});
		}

		el.scrollTop = keepScroll;
		this.paintCount();
	}

	onClose(): void {
		this.contentEl.empty();
	}
}
