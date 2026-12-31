/**
 * The Reel view — a real tab, not a code block you have to go and find.
 *
 * This is the answer to "make it better on mobile". A code block lives inside
 * some note; to reach it you have to remember which note, open it, and scroll.
 * A registered view opens from the ribbon in one tap and holds its own state:
 * a search box, filter chips, and four sections that keep their scroll position
 * as you move between them.
 */

import { switcher, type ScreenTool, type SetScreenTools } from "./ui/screenTools";
import { DiscoverSuggest } from "./ui/discoverSuggest";
import { ItemView, Menu, Platform, WorkspaceLeaf, setIcon } from "obsidian";
import type ReelPlugin from "./main";
import type { Entry } from "./types";
import { renderPosterGrid, renderRowList } from "./render/grid";
import { DetailScreen } from "./ui/detail";
import { RateScreen } from "./ui/rate";
import { DiscoverScreen } from "./ui/discoverView";
import { paintUpNext } from "./render/upnext";
import { paintOnThisDay } from "./render/onthisday";
import { paintUpcoming } from "./render/calendar";
import { paintStats } from "./render/stats";
import { viewings, paintDiaryRows } from "./render/diary";
import { sortEntries } from "./render/query";
import { redact } from "./secrets";
import { renderEmpty } from "./ui/empty";
import { paintReviews } from "./ui/reviewPane";
import { QuotesScreen } from "./ui/quotes";
import { openAsk } from "./ui/askSheet";
import { handleKey, isTyping, keepFocus } from "./ui/keys";
import { paintHero } from "./ui/hero";
import { setSelected } from "./ui/a11y";
import { suggestions, rememberSearch } from "./util/suggest";
import { FilterSheet, LAYOUTS, activeFilters, clearFilter, emptyFilters, narrow, SORT_OPTIONS, wantsGuides, type FilterState } from "./ui/filterSheet";
import { unlink } from "./library";
import { measure, stampWidth, stampChromeInsets, topInset, sizeBody } from "./util/panewidth";
import { moveJumpCurrent } from "./util/jump";

export const REEL_VIEW = "reel-view";

/** Things over the page that take Escape for themselves: a menu, a pop-up, a suggestion list. */
const OVERLAYS = ".menu, .modal-container, .suggestion-container";

/** What a control is called, to find it again after a redraw. */
function spotName(el: HTMLElement): string {
	// The first class only: the rest come and go with focus and state (is-active).
	const first = String(el.className).split(/\s+/)[0] ?? "";
	return `${el.tagName}.${first}|${el.getAttribute("aria-label") ?? el.textContent?.trim().slice(0, 80) ?? ""}`;
}

type Tab = "library" | "discover" | "rate" | "upnext" | "diary" | "quotes" | "stats";

const TABS: { id: Tab; label: string; icon: string }[] = [
	{ id: "library", label: "Library", icon: "layout-grid" },
	{ id: "discover", label: "Discover", icon: "compass" },
	{ id: "rate", label: "Rate", icon: "star" },
	{ id: "upnext", label: "Up next", icon: "play" },
	{ id: "diary", label: "Diary", icon: "calendar-days" },
	// Only shown once ObsiTube has written a quote into the vault: see ReelView.tabs().
	{ id: "quotes", label: "Quotes", icon: "quote" },
	{ id: "stats", label: "Stats", icon: "bar-chart-3" },
];

/**
 * Which direction reads as "natural" for a field. Titles and years want A–Z
 * and oldest-first; ratings and dates want best and newest first. Guessing
 * this correctly matters more than exposing an asc/desc toggle nobody touches.
 */
function ascending(field: string): 1 | -1 {
	return field === "title" || field === "year" || field === "certification" ? 1 : -1;
}

/** The natural direction, reversed when the user has flipped it. */
function direction(field: string, flip: boolean): 1 | -1 {
	const d = ascending(field);
	return flip ? (d === 1 ? -1 : 1) : d;
}

export class ReelView extends ItemView {
	private tab: Tab = "library";
	private query = "";
	/**
	 * One filter set, shared by every tab.
	 *
	 * These were six separate fields, read only by the Library, and thrown away
	 * on each tab switch along with the search query. "Films, sci-fi" is the
	 * same statement in the Diary as in the Library, and having to re-make it on
	 * arrival is why the other tabs felt like different apps.
	 */
	private filters: FilterState = emptyFilters();
	private diaryYear: number | null = null;
	private bodyEl!: HTMLElement;
	/** Non-null when the detail screen is showing instead of the list. */
	private detail: DetailScreen | null = null;
	/** Kept across repaints so the queue position and skips survive. */
	private rateScreen: RateScreen | null = null;
	/** Kept across repaints so rows aren't refetched on every tab switch. */
	private discoverScreen: DiscoverScreen | null = null;
	/** Kept across repaints so the order, tags and place survive. Made the first time Quotes opens. */
	private quotesScreen: QuotesScreen | null = null;
	/**
	 * Set by the navigation methods, consumed by the next paint.
	 *
	 * `paint()` runs on every library change, not only when you go somewhere —
	 * so animating unconditionally would make the whole screen slide every time
	 * you rated an episode. Only a deliberate move sets this.
	 */
	private moving: "forward" | "back" | "sideways" | null = null;
	/** Where each tab was scrolled to, so coming back lands where you left. */
	private tabScroll = new Map<string, number>();
	/** Last measured pane width, surfaced by the diagnostics dump. */
	private lastWidth = 0;
	/** How far Obsidian's own header reaches over the top of the view. */
	private lastTopInset = 0;

	constructor(
		leaf: WorkspaceLeaf,
		private plugin: ReelPlugin
	) {
		super(leaf);
	}

	getViewType(): string {
		return REEL_VIEW;
	}

	getDisplayText(): string {
		return "Reel";
	}

	getIcon(): string {
		return "reel";
	}

	/** The sections on offer. Quotes only once there are quotes, or while you are on it. */
	private tabs(): typeof TABS {
		return TABS.filter((t) => t.id !== "quotes" || this.tab === "quotes" || this.plugin.obsitube.hasQuotes());
	}

	/** The title whose page is open, if one is. */
	currentTitle(): Entry | undefined {
		return this.detail?.current;
	}

	/** Open Quotes searched for [query]. */
	searchQuotes(query: string): void {
		this.showTab("quotes");
		this.query = query;
		if (this.searchEl) this.searchEl.value = query;
		this.paint();
	}

	async onOpen(): Promise<void> {
		// Reopen where you left off — closing the view to check a note and
		// coming back to the Library tab instead of Stats is a small, constant
		// annoyance.
		const saved = this.plugin.settings.lastTab as Tab;
		if (TABS.some((t) => t.id === saved)) this.tab = saved;
		// The layout and sort you chose last time. Not restored, and the dense
		// grid would be a toggle that forgets — which reads as broken rather than
		// as temporary.
		const layout = this.plugin.settings.libraryLayout;
		if (layout === "grid" || layout === "dense" || layout === "list") this.filters.layout = layout;
		if (this.plugin.settings.librarySort) this.filters.sort = this.plugin.settings.librarySort;
		this.filters.sortFlip = this.plugin.settings.librarySortFlip === true;

		this.contentEl.empty();
		this.contentEl.addClass("reel-view");
		// Tells Sidebar Jump its Vim keys work here, trailer or no trailer.
		this.contentEl.setAttr("data-sidebar-jump", "");
		this.contentEl.toggleClass("is-phone", Platform.isPhone);
		this.contentEl.toggleClass("is-mobile", Platform.isMobile);
		// On a computer only (phones and tablets keep their own layout), the controls are Obsidian's own Bases toolbar.
		this.contentEl.toggleClass("is-native", !Platform.isMobile);
		// The compact layout keys off `is-narrow`, which is *measured*.
		//
		// Two previous attempts guessed and both were wrong. A width media
		// query never matched on a real device. `Platform.isPhone` then also
		// failed to produce the compact layout on that same device — so
		// whatever it reports there, it is not the thing that decides whether
		// six filter rows fit.
		//
		// The pane's own width is not a guess. It is also the right question:
		// a narrow pane on a desktop has exactly the same problem as a phone,
		// and neither platform flag can see that.
		this.measureWidth();
		// The pane resizes when the window does, when a sidebar opens, and
		// when the phone rotates. ResizeObserver catches all three; a resize
		// listener on the window catches only the first.
		if (typeof ResizeObserver !== "undefined") {
			const ro = new ResizeObserver(() => this.measureWidth());
			ro.observe(this.contentEl);
			/*
			 * Watch Obsidian's header too, not just our own pane.
			 *
			 * The inset was measured once during `onOpen`, when the header has
			 * not been laid out and reports 0×0 — so the compensation computed
			 * as zero. Nothing re-measured it, because the observer only watched
			 * `contentEl` and *our* size had not changed. The result on a device
			 * was the tab row sitting under Obsidian's header with no way to
			 * reach it.
			 *
			 * The header is the thing whose size we are compensating for, so it
			 * is the thing to watch.
			 */
			const header = this.containerEl.closest(".workspace-leaf")?.querySelector(".view-header");
			if (header instanceof HTMLElement) ro.observe(header);
			this.register(() => ro.disconnect());
		}
		// And once more after layout settles, for the case where the header is
		// not in the tree yet at all. Cheap, and the alternative is a screen
		// nobody can navigate.
		this.app.workspace.onLayoutReady(() => this.measureWidth());
		this.registerDomEvent(window, "resize", () => this.measureWidth());
		/*
		 * The keyboard changes the available height without resizing us.
		 *
		 * A software keyboard does not shrink the layout viewport, so neither
		 * the `ResizeObserver` on `contentEl` nor `window.resize` necessarily
		 * fires when it opens. The body therefore kept the height computed for
		 * the taller screen, and the difference showed as dead space below the
		 * results — better than the 32px collapse, still wrong.
		 *
		 * `visualViewport` is the only thing that reports the change, so it is
		 * the thing to listen to.
		 */
		const vv = window.visualViewport;
		if (vv) {
			const remeasure = (): void => this.measureWidth();
			vv.addEventListener("resize", remeasure);
			vv.addEventListener("scroll", remeasure);
			this.register(() => {
				vv.removeEventListener("resize", remeasure);
				vv.removeEventListener("scroll", remeasure);
			});
		}
		// registerDomEvent, not addEventListener: Obsidian unbinds it when the
		// view closes, so reopening the tab can't stack duplicate handlers.
		this.registerDomEvent(this.contentEl, "keydown", this.onKey);
		// Mouse-only buttons (row arrows, a poster's hover buttons) still work on
		// click but never take the cursor. Otherwise a click leaves the cursor on
		// a button that j, k, h and l skip, and the keys stop moving.
		this.registerDomEvent(this.contentEl, "mousedown", (ev) => {
			const t = ev.target as HTMLElement;
			if (typeof t?.closest === "function" && t.closest("[data-sidebar-jump-ignore]:not([data-sidebar-jump-ignore='reel'])")) ev.preventDefault();
		});
		// Up or down into another row of posters lands on the poster in the same
		// spot, not the row's first one. Sidebar Jump moves row to row; this
		// keeps the column.
		let upDownAt = 0;
		this.registerDomEvent(this.contentEl.ownerDocument, "keydown", (ev) => {
			if (["j", "k", "ArrowUp", "ArrowDown"].includes(ev.key)) upDownAt = Date.now();
		}, { capture: true });
		this.registerDomEvent(this.contentEl, "focusin", (ev) => {
			if (Platform.isMobile || Date.now() - upDownAt > 400) return;
			const to = ev.target as HTMLElement;
			const from = ev.relatedTarget as HTMLElement | null;
			if (typeof to?.closest !== "function" || !from || typeof from.closest !== "function") return;
			const strip = to.closest<HTMLElement>("[data-sidebar-jump-grid]");
			if (!strip || strip.contains(from) || !this.bodyEl.contains(strip)) return;
			const fr = from.getBoundingClientRect();
			const want = fr.left + fr.width / 2;
			const sr = strip.getBoundingClientRect();
			let best: HTMLElement | null = null;
			let bestGap = Infinity;
			strip.querySelectorAll<HTMLElement>("[tabindex='0'], button, a[href]").forEach((el) => {
				if (el.closest("[data-sidebar-jump-ignore]:not([data-sidebar-jump-ignore='reel'])")) return;
				const r = el.getBoundingClientRect();
				const mid = r.left + r.width / 2;
				if (!r.width || mid < sr.left || mid > sr.right) return;
				const gap = Math.abs(mid - want);
				if (gap < bestGap) {
					bestGap = gap;
					best = el;
				}
			});
			const pick = best as HTMLElement | null;
			if (pick && pick !== to) window.setTimeout(() => pick.focus({ preventScroll: true }), 0);
		});
		// Where the keyboard cursor was, so coming back to Reel puts it there again.
		this.registerDomEvent(this.contentEl, "focusin", (ev) => {
			this.lastSpot = ev.target as HTMLElement;
			this.lastSpotName = spotName(this.lastSpot);
		});
		/*
		 * Escape that closes a menu or a pop-up must not also leave Reel.
		 *
		 * Obsidian sends any Escape it did not see used to the last note, when the
		 * active tab is not a note. A menu closes on the same key without marking
		 * it used, so closing a poster's menu also threw the cursor into a note,
		 * even from inside a Reel pop-up. For this one key, Reel says it is a
		 * page you can go back from, which is the case Obsidian leaves alone.
		 */
		this.registerDomEvent(
			window,
			"keydown",
			(ev) => {
				if (ev.key !== "Escape" || ev.defaultPrevented || this.app.workspace.getActiveViewOfType(ReelView) !== this) return;
				if (!this.overlayTookEscape()) return;
				this.navigation = true;
				window.setTimeout(() => (this.navigation = false), 0);
			},
			{ capture: true }
		);
		/*
		 * A menu or pop-up that redrew the screen it came from (a filter, a sort,
		 * a rating) gave the cursor back to a button that no longer exists, and it
		 * fell to the page body, where no key does anything. When the last one
		 * closes and the cursor is nowhere, it comes back to Reel.
		 */
		const doc = this.contentEl.ownerDocument;
		const watch = new MutationObserver((records) => {
			const closed = records.some((r) =>
				Array.from(r.removedNodes).some((n) => n instanceof HTMLElement && n.matches(".modal-container, .menu"))
			);
			if (!closed) return;
			this.overlayClosedAt = performance.now();
			window.setTimeout(() => {
				const now = doc.activeElement;
				if (now && now !== doc.body) return;
				if (doc.querySelector(".modal-container, .menu")) return;
				if (this.app.workspace.getActiveViewOfType(ReelView) !== this) return;
				this.takeFocus();
			}, 0);
		});
		watch.observe(doc.body, { childList: true });
		this.register(() => watch.disconnect());
		// Reached by a command, a hotkey or another tab: the cursor comes too.
		this.registerEvent(
			this.app.workspace.on("active-leaf-change", (leaf) => {
				if (leaf === this.leaf) window.setTimeout(() => this.takeFocus(), 0);
			})
		);
		// l in the side list goes across into the page, as in the file list it goes into a folder.
		this.registerDomEvent(this.contentEl, "keydown", (ev) => {
			if (ev.key !== "l" || ev.ctrlKey || ev.metaKey || ev.altKey || !(ev.target as HTMLElement).closest(".reel-side")) return;
			const first = this.bodyEl.querySelector<HTMLElement>("[tabindex]:not([tabindex='-1']), button, a[href]");
			if (!first) return;
			ev.preventDefault();
			first.focus({ preventScroll: true });
			first.scrollIntoView({ block: "nearest" });
		});
		// "/", H and L are taken here, before any listener on the page can use them up.
		/*
		 * j, k, h and l, as a safety net.
		 *
		 * Sidebar Jump is what moves these. If it has not claimed the key by the end
		 * of this turn of the event loop (it is off, it is older, it did not see the
		 * pane), Reel moves the cursor itself, the way the arrow keys do. When it
		 * has, the key is already marked as used and this does nothing.
		 */
		this.registerDomEvent(this.contentEl, "keydown", (ev) => {
			const arrow = { j: "ArrowDown", k: "ArrowUp", h: "ArrowLeft", l: "ArrowRight" }[ev.key as "j"];
			if (!arrow || ev.ctrlKey || ev.metaKey || ev.altKey || ev.shiftKey || ev.isComposing) return;
			const from = ev.target as HTMLElement;
			if (typeof from?.closest !== "function" || isTyping(from) || from.closest(".reel-view-body.reel-detail")) return;
			window.setTimeout(() => {
				if (!ev.defaultPrevented) handleKey(ev, () => null, arrow);
				// In the top bar, Sidebar Jump takes j and k but finds nothing in the
				// rows below it (Reel moves there itself). If the cursor did not move,
				// Reel moves it.
				else if (from.closest(".reel-toolbar") && from.ownerDocument.activeElement === from) handleKey(ev, () => null, arrow, true);
			}, 0);
		});
		this.registerDomEvent(this.contentEl, "keydown", (ev) => {
			if (ev.key === "/" || ev.key === "H" || ev.key === "L") handleKey(ev, () => null);
		});
		// H and L: the section before or after this one (sent by ui/keys.ts).
		this.contentEl.addEventListener("reel-tab", this.stepTab);
		this.register(() => this.contentEl.removeEventListener("reel-tab", this.stepTab));

		/*
		 * View actions, where Obsidian already draws its own.
		 *
		 * `addAction` puts these in the header alongside the tab and menu
		 * buttons, which is both the native place for them and the one place
		 * guaranteed not to collide with anything — Obsidian owns the layout.
		 * Reel's own header row was competing for that space and losing.
		 */
		this.addAction("plus", "Log a film or series", () => this.plugin.openSearch());
		// No search button here: the search bar inside the view is the one search,
		// and a second magnifier in the header only duplicated it.

		this.build();
		this.registerEvent(
			this.plugin.library.on("changed", () => {
				// Discover does not draw your library, and adding or rating from it
				// is what changes the library, so repainting it here only threw you
				// back to the start of every shelf. It repaints when you come back.
				if (this.tab === "discover" && !this.detail) return;
				// An episode tick or star has already updated its own row; repainting
				// the whole screen for the note write that follows made it jump.
				if (this.detail?.isQuiet) {
					this.detail.syncFromIndex();
					this.detail.extendQuiet();
					return;
				}
				this.paint();
			})
		);
		// A phone synced new quotes: the Quotes screen and the counts on posters catch up.
		this.register(
			this.plugin.obsitube.onChange(() => {
				this.quotesScreen?.invalidate();
				if (!this.detail && (this.tab === "quotes" || this.tab === "library")) this.paint();
			})
		);
	}

	private build(): void {
		const root = this.contentEl;

		/* ---- header: search ------------------------------------------- */
		/*
		 * `search-input-container` is Obsidian's own class, not a copy of it.
		 *
		 * Reel hand-rolled every control, which meant every theme the user
		 * installs styled the app around Reel and left Reel looking like a web
		 * page dropped into it. Borrowing the real classes means the search
		 * field, the dropdowns and the icon buttons inherit whatever the user
		 * chose, for free and permanently.
		 */
		/*
		 * Two shapes of the same screen, the way a desktop app and its phone
		 * sibling differ. On a phone the sidebar is hidden and everything lives
		 * in the main column. On a wide pane the sidebar carries navigation, your
		 * lists and tags, and the main column keeps the toolbar and the grid.
		 */
		const shell = root.createDiv({ cls: "reel-shell" });
		const side = shell.createDiv({ cls: "reel-side" });
		const main = shell.createDiv({ cls: "reel-main" });
		this.mainEl = main;

		const header = main.createDiv({ cls: "reel-view-header" });
		this.headerEl = header;

		/*
		 * Navigation is a dropdown on a phone, not a row of six tabs.
		 *
		 * The tab row cost 45px of a 823px screen and spent the whole time
		 * fighting Obsidian's floating header for the same strip — first the
		 * search field was buried under it, then the tabs were. A row that must
		 * be exactly clear of a bar whose height nobody controls is a row that
		 * will be wrong again on the next device.
		 *
		 * One control that says where you are and opens a menu cannot collide
		 * with anything, needs no horizontal scrolling, and stops "Stats" being
		 * sliced off the right edge. The full row stays on a wide pane, where
		 * there is room and no floating header to argue with.
		 */
		const nav = header.createEl("button", { cls: "reel-nav-btn", attr: { type: "button" } });
		this.navEl = nav;
		nav.addEventListener("click", () => this.openNav(nav));

		/*
		 * A search button in Reel's own row, not only in Obsidian's header.
		 * On a small phone the header's actions can be squeezed out or hidden
		 * behind its menu, and then there was no search at all. This one is
		 * ours, so it cannot be taken away by the bar above it.
		 */
		const omni = header.createEl("button", {
			cls: "reel-omni-bar",
			attr: { type: "button", "aria-label": "Search everything" },
		});
		setIcon(omni.createSpan({ cls: "reel-omni-bar-icon" }), "search");
		omni.createSpan({ cls: "reel-omni-bar-text", text: "Search titles, people, #tags…" });
		omni.addEventListener("click", () => this.openOmni());

		const searchWrap = header.createDiv({ cls: "reel-search-wrap search-input-container" });
		setIcon(searchWrap.createSpan({ cls: "reel-search-icon" }), "search");
		const search = searchWrap.createEl("input", {
			cls: "reel-input reel-search-input",
			attr: {
				type: "search",
				placeholder: "Search titles, people, characters, plots…",
				enterkeyhint: "search",
				autocapitalize: "off",
				autocorrect: "off",
			},
		});
		// No debounce: the index is in memory and the haystack is prebuilt, so
		// filtering runs in well under a frame even at a few thousand titles.
		search.addEventListener("input", () => {
			this.query = search.value;
			this.syncSearchFocus();
			this.paint();
		});
		this.searchEl = search;
		// As in Bases: Escape empties the box and puts it away.
		search.addEventListener("keydown", (ev) => {
			if (ev.key !== "Escape" || Platform.isMobile) return;
			ev.preventDefault();
			ev.stopPropagation();
			search.value = "";
			this.query = "";
			this.contentEl.removeClass("is-search-open");
			this.paint();
			this.filterEl.querySelector<HTMLElement>(".reel-tool-search .text-icon-button")?.focus();
		});
		// On a wide window, Discover's search is a quick-switcher list under the
		// field: type, arrow, Enter.
		new DiscoverSuggest(this.plugin, search, searchWrap, () => this.tab === "discover" && this.contentEl.hasClass("is-w700"));
		// On a phone the field is a doorway to the shared search rather than a
		// second search of its own. Click, not focus: closing the modal returns
		// focus here, and focus would open it again.
		search.addEventListener("click", () => {
			if (Platform.isMobile && !this.contentEl.hasClass("is-w700")) {
				search.blur();
				this.openOmni();
			}
		});
		const clear = searchWrap.createEl("button", {
			cls: "reel-search-clear clickable-icon",
			text: "×",
			// A screen reader otherwise announces this as "times".
			attr: { "aria-label": "Clear search", type: "button" },
		});
		clear.addEventListener("click", () => {
			search.value = "";
			this.query = "";
			this.paint();
			search.focus();
		});

		// The "Log" button used to live here, in a row of Reel's own making
		// that sat directly under Obsidian's header — which is what buried the
		// search field. It is a view action now: same place Obsidian already
		// draws its own, and one less row of chrome on a phone.

		/* ---- tabs ----------------------------------------------------- */
		const tabBar = side.createDiv({ cls: "reel-tabs" });
		for (const t of TABS) {
			const btn = tabBar.createEl("button", { cls: "reel-tab" });
			setIcon(btn.createSpan({ cls: "reel-tab-icon" }), t.icon);
			btn.createSpan({ cls: "reel-tab-label", text: t.label });
			btn.addEventListener("click", () => {
				this.tab = t.id;
				this.plugin.settings.lastTab = t.id;
				void this.plugin.saveSettings();
				// The query used to be dropped here, on the grounds that a
				// search typed in the Library silently narrowing the Diary reads
				// as missing data. It does — when nothing says so. Every tab now
				// states what it is filtered by, so the query can survive the
				// journey, which is what "search should work the same no matter
				// what tab you are on" asks for.
				this.paint();
			});
			btn.dataset.tab = t.id;
			if (t.id === "quotes") btn.addClass("reel-tab-quotes");
		}
		// The row runs off the right edge on a phone, where "Stats" was sliced
		// in half and read as a rendering fault. A fade says "there is more"; it
		// has to go once there is not, or the last tab looks half-drawn.
		this.trackScrollEnd(tabBar);

		this.sideTagsEl = side.createDiv({ cls: "reel-side-tags" });
		// On a computer the toolbar already has New.
		if (Platform.isMobile) {
			const add = side.createEl("button", { cls: "reel-side-add", attr: { type: "button" } });
			setIcon(add.createSpan({ cls: "reel-side-add-icon" }), "plus");
			add.createSpan({ text: "Add title" });
			add.addEventListener("click", () => this.plugin.openSearch());
		}

		/*
		 * When an undo lands, whatever it took back should come back into view.
		 *
		 * Registered on the view rather than inside Discover so it is torn down
		 * with the leaf. A listener held by a screen that has no unload hook is a
		 * leak that survives every close and reopen.
		 */
		this.register(
			this.plugin.undo.onUndone(() => {
				this.discoverScreen?.restoreLast();
				this.detail?.endQuiet();
				if (this.tab !== "discover") this.paint();
			})
		);

		this.filterEl = main.createDiv({ cls: "reel-view-filters" });
		// The element that scrolls the rows, for Sidebar Jump.
		this.bodyEl = main.createDiv({ cls: "reel-view-body", attr: { "data-sidebar-jump-scroll": "" } });

		/*
		 * Re-measure when the body's contents change, not only when Reel paints.
		 *
		 * `sizeBody` runs at the end of `paintTab`, which is the moment the *view*
		 * draws. Discover does not finish drawing then: it paints a skeleton,
		 * fetches, and re-renders itself from a `.finally()` that the view never
		 * hears about. So the body kept the height it was given while it held six
		 * placeholder cards, and the real results were clipped inside it — a search
		 * showing two half-height posters with no titles, and four hundred pixels
		 * of empty screen underneath.
		 *
		 * Every async screen has this shape, so the fix belongs here rather than in
		 * Discover. `childList` only: setting a height on the body is an attribute
		 * change on the body itself and cannot re-trigger this, so there is no loop
		 * to guard against.
		 */
		if (typeof MutationObserver !== "undefined") {
			let queued = false;
			const mo = new MutationObserver(() => {
				if (queued) return;
				queued = true;
				// One measurement per frame. A screen that appends thirty cards in a
				// loop would otherwise force thirty layouts.
				window.requestAnimationFrame(() => {
					queued = false;
					if (this.bodyEl?.isConnected) sizeBody(this.mainEl, this.bodyEl);
				});
			});
			mo.observe(this.bodyEl, { childList: true });
			this.register(() => mo.disconnect());
		}

		/*
		 * Re-measure when the *viewport* changes, which is what a keyboard is.
		 *
		 * Watching the body's contents is not enough. Opening the keyboard
		 * shrinks the layout viewport on Android while a render is already in
		 * flight, so `sizeBody` measures during the collapse, writes its 120px
		 * floor, and is never asked again — the body has stopped changing, so
		 * the MutationObserver above has nothing to fire on. That is the
		 * clipped row of posters over four hundred pixels of nothing.
		 *
		 * A `ResizeObserver` on the view sees it directly. Nothing here resizes
		 * the view — only the body inside it, which has a fixed height and
		 * cannot push its parent — so there is no feedback loop of the kind
		 * `sizeBody` warns about.
		 *
		 * `visualViewport` is listened to as well, and expected to stay silent
		 * on this device: it reports no keyboard here, which is why two earlier
		 * releases gated on it and never ran. It costs nothing and covers the
		 * platforms where it does work.
		 */
		const remeasure = (): void => {
			if (!this.bodyEl?.isConnected) return;
			stampChromeInsets(this.contentEl);
			sizeBody(this.mainEl, this.bodyEl);
		};
		if (typeof ResizeObserver !== "undefined") {
			const ro = new ResizeObserver(() => window.requestAnimationFrame(remeasure));
			// The border box, not the content box. `remeasure` stamps the top
			// inset as padding on this very element, which changes its content
			// box and would wake the observer that just ran it.
			ro.observe(this.contentEl, { box: "border-box" });
			this.register(() => ro.disconnect());
		}
		this.registerDomEvent(window, "resize", remeasure);
		const vv = window.visualViewport;
		if (vv) {
			const onVv = (): void => remeasure();
			vv.addEventListener("resize", onVv);
			this.register(() => vv.removeEventListener("resize", onVv));
		}

		this.paint();
	}

	private filterEl!: HTMLElement;
	private mainEl!: HTMLElement;
	private sideTagsEl!: HTMLElement;
	/** The search row, collapsed on a phone until the header action asks for it. */
	private headerEl!: HTMLElement;
	/** The dropdown that replaces the tab row on a narrow pane. */
	private navEl: HTMLElement | null = null;
	private searchEl: HTMLInputElement | null = null;
	/** Where the list was when a detail screen was opened over it. */
	private listScroll = 0;
	/**
	 * The tab a filtered view was launched from, so it can offer a way back.
	 *
	 * Tapping a stat drops you into the Library with filters you did not set
	 * by hand, and the only route back was to notice which chips were lit,
	 * clear them, and find the Stats tab again.
	 */
	private cameFrom: { tab: Tab; label: string } | null = null;

	private clearSearch(): void {
		if (!this.query) return;
		this.query = "";
		if (this.searchEl) this.searchEl.value = "";
	}

	/**
	 * Switch tabs from outside the view.
	 *
	 * Not onOpen(): that registers the library listener, so calling it again
	 * stacks a second one that lives until the view unloads. Five uses of the
	 * per-tab commands and every change would repaint six times.
	 */
	/**
	 * Jump to the Library filtered by a term — a cast member, a genre.
	 *
	 * Tapping an actor on the detail screen asks "what else of theirs have I
	 * seen?", and the library search already answers exactly that across
	 * cast, director and genre. Reusing it beats a second lookup screen.
	 */
	/**
	 * Jump to the Library showing one status — watchlist, watched, unrated.
	 *
	 * The stats tiles count these sets; this is how you get from the count to
	 * the titles behind it.
	 */
	filterByStatus(status: string | null, from?: string): void {
		this.rememberOrigin(from);
		this.tab = "library";
		this.detail = null;
		this.clearSearch();
		// A null status means "every status" — the tile that counts the whole
		// library rather than one of its states.
		this.filters.statuses = status ? [status] : [];
		this.plugin.settings.lastTab = "library";
		void this.plugin.saveSettings();
		this.paint();
	}

	searchFor(query: string, from?: string): void {
		this.rememberOrigin(from);
		this.tab = "library";
		this.detail = null;
		this.plugin.settings.lastTab = "library";
		// Only searches made deliberately — a tapped chip, a cast name, a jump
		// from stats. Typing is *not* recorded: every keystroke repaints, so
		// "Christopher Nolan" would otherwise leave seventeen recents, sixteen
		// of them prefixes nobody meant to search for.
		this.plugin.settings.recentSearches = rememberSearch(this.plugin.settings.recentSearches ?? [], query);
		void this.plugin.saveSettings();
		this.paint();
		this.query = query;
		if (this.searchEl) this.searchEl.value = query;
		this.paint();
	}

	/** Note where a jump came from, so the destination can offer a way back. */
	private rememberOrigin(from?: string): void {
		const origin = TABS.find((t) => t.id === from);
		this.cameFrom = origin ? { tab: origin.id as Tab, label: origin.label } : null;
	}

	showTab(tab: string): void {
		if (!TABS.some((t) => t.id === tab)) return;
		// Where you were on the tab you are leaving, so returning to it does not
		// dump you at the top of a library you had scrolled halfway down.
		if (!this.detail) this.tabScroll.set(this.tab, this.bodyEl?.scrollTop ?? 0);
		this.moving = tab === this.tab ? null : "sideways";
		this.tab = tab as Tab;
		this.detail = null;
		this.clearSearch();
		// Choosing a tab yourself is not a detour, so the breadcrumb goes.
		this.cameFrom = null;
		// Persisted here rather than by the caller, so every route into a tab
		// remembers it — a command, a click, or anything added later.
		this.plugin.settings.lastTab = tab;
		void this.plugin.saveSettings();
		this.paint();
		// After the paint, since the body has no height to scroll until then.
		this.bodyEl.scrollTop = this.tabScroll.get(this.tab) ?? 0;
	}

	/** The first title on screen and how far down it sits, to put it back after a repaint. */
	private anchorSnapshot(): { path: string; offset: number } | null {
		const top = this.bodyEl.getBoundingClientRect().top;
		for (const el of Array.from(this.bodyEl.querySelectorAll<HTMLElement>("[data-reel-path]"))) {
			const r = el.getBoundingClientRect();
			if (r.bottom > top + 4) return { path: el.dataset.reelPath ?? "", offset: r.top - top };
		}
		return null;
	}

	private restoreAnchor(anchor: { path: string; offset: number } | null, fallback: number): void {
		if (anchor) {
			const hit = Array.from(this.bodyEl.querySelectorAll<HTMLElement>("[data-reel-path]")).find(
				(el) => el.dataset.reelPath === anchor.path
			);
			if (hit) {
				const top = this.bodyEl.getBoundingClientRect().top;
				this.bodyEl.scrollTop += hit.getBoundingClientRect().top - top - anchor.offset;
				return;
			}
		}
		if (fallback > 0) this.bodyEl.scrollTop = fallback;
	}

	private paint(): void {
		// Runs once this redraw is done, so a keyboard user stays where they were.
		// Opening a title or going back is not a redraw: the cursor starts fresh there.
		if (!this.moving) {
			queueMicrotask(keepFocus(this.bodyEl));
			queueMicrotask(keepFocus(this.filterEl));
		}

		this.contentEl.findAll(".reel-tab").forEach((el) => {
			// aria-current, not aria-pressed: this is "which screen am I on",
			// and a tab announced as "pressed" describes the wrong thing.
			setSelected(el, el.dataset.tab === this.tab, "tab");
			if (el.dataset.tab === "quotes") el.toggleAttribute("hidden", !this.tabs().some((t) => t.id === "quotes"));
			// On a title page H and L belong to that page's own tabs.
			el.toggleAttribute("data-sidebar-jump-tab", !this.detail);
		});

		// Every library change repaints, and rebuilding the body resets its
		// scroll to the top — so rating something halfway down your library
		// threw you back to the start of it.
		const scroll = this.bodyEl.scrollTop;
		// And hold the *title* you were looking at, not just the distance from the
		// top: reversing the sort or ticking a filter changes what sits at that
		// distance, which read as the list jumping to somewhere else.
		const anchor = this.anchorSnapshot();

		this.filterEl.empty();
		this.bodyEl.empty();
		// Tabs that add no filters would otherwise leave an empty bar taking
		// up vertical space above the content.
		this.filterEl.toggleClass("is-empty", true);

		if (this.detail) {
			// Repaints are driven by the library 'changed' event, which fires
			// once metadataCache has reparsed the file — so this is the moment
			// a re-read is guaranteed to return what was just written.
			this.detail.syncFromIndex();
			this.detail.render(this.bodyEl);
			// The detail screen needs this more than the library does: rating
			// episodes is the one thing you do repeatedly without leaving the
			// screen, and each rating repaints it.
			if (scroll > 0) this.bodyEl.scrollTop = scroll;
			this.playMove();
			return;
		}

		try {
			this.paintTab();
			// After the DOM exists, or there is nothing to scroll yet.
			this.restoreAnchor(anchor, scroll);
			this.playMove();
		} catch (e) {
			// A thrown paint used to leave an empty pane with no explanation.
			// Showing the error keeps the rest of the view usable and tells you
			// which tab is broken.
			this.bodyEl.createDiv({ cls: "reel-error", text: redact(e) });
		}
	}

	/**
	 * Give the freshly-painted body a direction, once.
	 *
	 * Tapping a title used to empty the container and rebuild it, which is
	 * instant and tells you nothing about where you went. A short move in the
	 * direction you travelled says the detail came *from* the list rather than
	 * replacing it, and going back reverses it.
	 *
	 * The class is not removed afterwards. It only needs clearing so the same
	 * animation can be re-triggered, and the reflow below does that — a timer
	 * would be one more thing to cancel when the view closes.
	 */
	private playMove(): void {
		const move = this.moving;
		this.moving = null;
		if (!move) return;

		this.bodyEl.removeClasses(["reel-move-forward", "reel-move-back", "reel-move-sideways"]);
		// Reading a layout property flushes the class removal, so re-adding it
		// restarts the animation instead of being coalesced into a no-op.
		void this.bodyEl.offsetWidth;
		this.bodyEl.addClass(`reel-move-${move}`);
	}

	/**
	 * Every screen paints into the same element, so every screen has to let go
	 * of it.
	 *
	 * `paintStats`, `DetailScreen` and `DiscoverScreen` each add their own class
	 * to the shared body and none of them removed it. After a few tab switches a
	 * device snapshot showed
	 * `reel-view-body reel-discover reel-detail reel-move-back reel-stats` — four
	 * screens' worth of layout rules applied at once.
	 *
	 * That is what made the stats page look broken rather than merely plain: the
	 * facts block came out 171px wide inside a 349px body, and the charts sat in
	 * a narrow indented column with dead space either side. Nothing was wrong
	 * with the stats styling. It was competing with Discover's centring and the
	 * detail screen's column rules.
	 *
	 * Cleared before each paint rather than by each screen on the way out: a
	 * screen that throws never gets to clean up, and this has to hold even then.
	 */
	private clearScreenClasses(): void {
		this.bodyEl.removeClasses(["reel-discover", "reel-detail", "reel-stats", "reel-rate", "reel-upnext", "reel-diary", "reel-quotes-screen"]);
	}

	/**
	 * Draw the current tab, and never leave half a page behind.
	 *
	 * A throw partway through a screen used to leave exactly what had been
	 * drawn so far and no explanation — two stats tiles and then nothing, which
	 * photographs as a blank white area and reads as a layout bug. It is not a
	 * layout bug; it is an exception with nobody catching it.
	 *
	 * Discover already had this guard and it is the reason its white screen
	 * became diagnosable. Every other tab was still unprotected, which is the
	 * kind of gap that only shows up as "the search error still exists" three
	 * releases running.
	 */
	private paintTab(): void {
		try {
			this.drawTab();
			/*
			 * Re-measure after drawing, not only on resize.
			 *
			 * The body's height is the view minus its siblings, and the siblings
			 * change height as a result of painting — opening the search row
			 * adds 61px, hiding the filters removes 110. `ResizeObserver` does
			 * not fire for that, because the *view* never changed size, so the
			 * body kept a height computed for a layout that no longer existed.
			 * A snapshot caught it at 120px with 377px available.
			 */
			if (this.bodyEl) sizeBody(this.mainEl, this.bodyEl);
		} catch (e) {
			this.bodyEl.empty();
			const box = this.bodyEl.createDiv({ cls: "reel-error-state" });
			box.createDiv({ cls: "reel-empty-title", text: `${this.tab} hit a problem` });
			// Redacted: an error can carry a request URL, and a URL can carry
			// the API key.
			box.createDiv({ cls: "reel-empty-body", text: redact(e) });
			const again = box.createEl("button", { cls: "reel-btn mod-cta", text: "Try again" });
			again.addEventListener("click", () => this.paint());
			console.error(`Reel: ${this.tab} render failed`, e);
		}
	}

	private drawTab(): void {
		this.clearScreenClasses();
		this.paintNav();
		this.paintSideTags();
		this.fillFacts();
		if (this.tab === "library") {
			this.paintFilters();
			this.paintLibrary();
		} else if (this.tab === "discover") {
			if (!this.discoverScreen) this.discoverScreen = new DiscoverScreen(this.plugin);
			/*
			 * One filter, not two. Discover reads the same state as every other
			 * tab: its type, genres, decade and IMDb minimum are the Library's,
			 * so "series from the 2010s, IMDb 7+" set here is still set when you
			 * go back, and the other way round. The filters that only mean
			 * something for titles you own (status, lists, your rating) are
			 * kept but not drawn here.
			 *
			 * The search box is the same box, and typing in it searches TMDB,
			 * which is the only sensible reading of a query on a screen about
			 * titles you do not own.
			 */
			this.discoverScreen.shared = this.filters;
			this.discoverScreen.query = this.query;
			if (!Platform.isMobile) this.paintToolbar({ sort: false, filter: false });
			this.discoverScreen.tools = this.toolSlot;
			this.discoverScreen.render(this.bodyEl);
		} else if (this.tab === "rate") {
			if (!this.rateScreen) this.rateScreen = new RateScreen(this.plugin);
			this.paintFilters({ showSort: false });
			this.rateScreen.scope = this.narrowed() ? this.scoped() : null;
			this.rateScreen.tools = this.toolSlot;
			this.rateScreen.render(this.bodyEl);
		} else if (this.tab === "upnext") {
			this.paintFilters({ showSort: false });
			this.paintBarCount(this.scoped().filter((e) => e.status === "watchlist").length, "on the watchlist");
			this.paintUpNextHero();
			// Above Up Next, not below: it is a grace note on the way to the
			// thing you opened the screen for, and it renders nothing at all on
			// the days it has nothing to say.
			paintOnThisDay(this.plugin, this.bodyEl);
			paintUpNext(this.plugin, this.bodyEl, undefined, false, this.narrowed() ? this.scoped() : undefined);
			// Upcoming lives here rather than in its own tab: "what am I part
			// way through" and "what's about to air" are the same question.
			paintUpcoming(this.plugin, this.bodyEl.createDiv({ cls: "reel-upcoming-section" }));
		} else if (this.tab === "diary") {
			this.paintFilters({ showSort: false });
			this.paintDiary();
		} else if (this.tab === "quotes") {
			// The quotes of the titles the filter keeps. The search box searches the quotes.
			this.paintFilters({ showSort: false, suggest: false });
			this.quotesScreen ??= new QuotesScreen(this.plugin, (entry) => this.openDetail(entry, "quotes"));
			this.quotesScreen.scope = activeFilters(this.filters).length
				? new Set(narrow(this.pool(), this.filters).map((e) => e.path))
				: null;
			this.quotesScreen.render(this.bodyEl, this.query, Platform.isMobile && !this.contentEl.hasClass("is-w700"));
		} else {
			// Films and shows answer different questions — hours of film and
			// episodes watched aren't comparable — so the tab scopes. It used to
			// keep a `statsScope` of its own, which meant choosing "Films" here
			// and choosing "Films" in the Library were two unrelated acts.
			this.paintFilters({ showSort: false });
			paintStats(this.plugin, this.bodyEl, {
				include: this.filters.type,
				entries: this.scoped(),
				query: this.query,
				tools: this.toolSlot,
			});
		}
	}

	/** The left of the bar, where Bases says how many results there are. */
	private paintBarCount(n: number, what: string): void {
		const bar = this.filterEl.querySelector<HTMLElement>(".reel-toolbar > .bases-toolbar");
		if (!bar) return;
		const count = bar.createDiv({ cls: "bases-toolbar-item reel-tool-count", text: `${n} ${what}` });
		const views = bar.querySelector(".bases-toolbar-views-menu");
		bar.insertBefore(count, views ? views.nextSibling : bar.firstChild);
	}

	/* ---------------------------------------------------------------- */

	/**
	 * What to offer under an empty search box.
	 *
	 * Only when nothing is typed and no filter is set — once you are looking
	 * at a narrowed list, a row of other searches is a distraction from the
	 * one you are making.
	 *
	 * Every suggestion is built from your own library, so tapping one always
	 * returns something. A generic list would sometimes return nothing, which
	 * reads as the library being emptier than it is.
	 */
	private paintSuggestions(): void {
		if (this.query || activeFilters(this.filters).length) return;

		const rows = this.pool();
		if (rows.length < 4) return; // too small to have a shape worth guessing at

		const picks = suggestions({
			recent: this.plugin.settings.recentSearches ?? [],
			people: rows.flatMap((e) => (e.type === "tv" ? e.creators : e.director).map(unlink)),
			genres: rows.flatMap((e) => e.genres),
			years: rows.map((e) => e.year ?? e.firstAirYear ?? 0),
		});
		if (!picks.length) return;

		const wrap = this.filterEl.createDiv({ cls: "reel-suggest" });
		wrap.createSpan({ cls: "reel-suggest-label", text: "Try" });
		for (const s of picks) {
			const chip = wrap.createEl("button", {
				cls: `reel-chip reel-suggest-chip is-${s.kind}`,
				text: s.label,
				attr: { type: "button" },
			});
			if (s.kind === "recent") setIcon(chip.createSpan({ cls: "reel-suggest-icon" }), "history");
			chip.addEventListener("click", () => this.searchFor(s.query));
		}
	}

	/**
	 * Decide the compact layout from the pane's real width.
	 *
	 * 600px, because the filter stack is search + tabs + suggestions + type
	 * chips + status chips + sort. Below that it wraps onto four rows and
	 * pushes the first poster off the bottom of a phone screen — which is
	 * what "I can't see anything on the library page" actually was.
	 */
	/**
	 * The tab list, as a menu.
	 *
	 * Uses Obsidian's own `Menu`, so it inherits the theme, the dismiss
	 * behaviour and the safe-area handling rather than reimplementing three
	 * things that are easy to get subtly wrong on a phone.
	 */
	private openNav(el: HTMLElement): void {
		const menu = new Menu();
		for (const t of this.tabs()) {
			menu.addItem((item) =>
				item
					.setTitle(t.label)
					.setIcon(t.icon)
					// A tick, so the menu also answers "where am I" — which is
					// the other half of what the tab row was doing.
					.setChecked(this.tab === t.id)
					.onClick(() => {
						this.tab = t.id;
						this.plugin.settings.lastTab = t.id;
						void this.plugin.saveSettings();
						this.clearSearch();
						this.paint();
					})
			);
		}
		this.openMenuUnder(menu, el);
	}

	/** Keep the dropdown's label in step with the tab it names. */
	private paintNav(): void {
		if (!this.navEl) return;
		this.navEl.empty();
		const current = TABS.find((t) => t.id === this.tab);
		setIcon(this.navEl.createSpan({ cls: "reel-nav-icon" }), current?.icon ?? "layout-grid");
		this.navEl.createSpan({ cls: "reel-nav-label", text: current?.label ?? "Library" });
		setIcon(this.navEl.createSpan({ cls: "reel-nav-chevron" }), "chevron-down");
		this.navEl.setAttr("aria-label", `${current?.label ?? "Library"}. Change section`);
	}

	/**
	 * Show or hide the search row.
	 *
	 * On a phone the field is collapsed until asked for: a persistent search
	 * box costs a row of a screen that had roughly a third of it spent on
	 * chrome, and searching is something you do occasionally rather than
	 * continuously. On a wide pane there is room, so it simply stays.
	 *
	 * Clearing on collapse is deliberate. A hidden filter still filtering is
	 * indistinguishable from missing data, which is the bug this view already
	 * had once when a Library search silently filtered the Diary.
	 */
	/**
	 * While you are searching, the filters step aside.
	 *
	 * With a keyboard up the view has about 288px of usable height, and the
	 * search row plus two rows of filter chips take 171 of it — sixty percent of
	 * the screen spent on controls, leaving barely one row of results. A device
	 * screenshot showed two matching posters clipped to a third of their height
	 * with the count above them.
	 *
	 * Searching and filtering are two ways of narrowing the same list, and
	 * nobody does both at once. The chips come back the moment the field is
	 * empty.
	 */
	private syncSearchFocus(): void {
		const searching = this.headerEl.hasClass("is-open") && this.query.length > 0;
		this.contentEl.toggleClass("is-searching", searching);
		/*
		 * Borrow Obsidian's class where Obsidian draws the box; drop it where
		 * Reel does.
		 *
		 * `search-input-container` is what makes the field inherit the user's
		 * theme in the header, and that is worth having. Docked at the bottom
		 * it is the opposite: the wrap is a pill Reel draws itself, and both
		 * Obsidian and the theme still style that class — a border and a
		 * background on the container, another border on the input inside it,
		 * and the magnifier positioned absolutely at the left edge. That is the
		 * two rounded rectangles and the icon sitting on top of the text.
		 *
		 * Themes load after plugins, so this cannot be won in the cascade at
		 * equal specificity. Removing the hook is the version that keeps
		 * working when the theme changes.
		 */
		this.searchEl?.parentElement?.toggleClass("search-input-container", !searching);
		// The filter row changing height changes what the body has left.
		this.measureWidth();
	}

	/** The one search, started from wherever you are: Discover looks outward, the rest inward. */
	private openOmni(): void {
		this.plugin.openOmni(this.query, this.tab === "discover" ? "new" : "all");
	}

	private toggleSearch(): void {
		const open = this.headerEl.hasClass("is-open");
		this.headerEl.toggleClass("is-open", !open);
		if (open) {
			this.clearSearch();
			this.paint();
		} else {
			this.searchEl?.focus();
		}
	}

	/**
	 * Keep `is-scroll-end` in step with a horizontally scrolling row.
	 *
	 * The edge fade that advertises "there is more this way" becomes a lie the
	 * moment there is not — the last item then looks permanently half-painted.
	 * Also applied when the row does not overflow at all, which is the common
	 * case on a wide pane.
	 */
	private trackScrollEnd(row: HTMLElement): void {
		const sync = (): void => {
			const done = row.scrollLeft + row.clientWidth >= row.scrollWidth - 2;
			row.toggleClass("is-scroll-end", done);
		};
		this.registerDomEvent(row, "scroll", sync);
		if (typeof ResizeObserver !== "undefined") {
			const ro = new ResizeObserver(sync);
			ro.observe(row);
			this.register(() => ro.disconnect());
		}
		sync();
	}

	private measureWidth(): void {
		this.lastWidth = measure(this.contentEl);
		stampWidth(this.contentEl, this.lastWidth);
		this.measureTopInset();
		if (this.bodyEl) sizeBody(this.mainEl, this.bodyEl);
	}



	/**
	 * How much of the view's top edge Obsidian is already covering.
	 *
	 * On a phone Obsidian draws its own header — the sidebar toggle, the view
	 * title, the tab and menu buttons — and on this device it lands *over* the
	 * top of the content rather than above it. Reel's search field is the first
	 * thing in the view, so it ended up underneath: visible, and untappable.
	 * "I can't search" was literally that.
	 *
	 * The bottom toolbar had the same shape of problem and the fix there was to
	 * move out of its way, because guessing the toolbar's height means guessing
	 * at the user's settings and their phone's gesture bar. The top is
	 * different: there is nowhere above it to move to. So measure the overlap
	 * instead of assuming it — zero when Obsidian stacks the header properly,
	 * and exactly the covered distance when it does not.
	 */
	private measureTopInset(): void {
		// Searched from the document rather than this view's container, because
		// on a phone Obsidian's header is not inside the leaf it covers.
		stampChromeInsets(this.contentEl);
		this.lastTopInset = topInset(this.contentEl);
	}

	/**
	 * What the layout currently believes about itself, in one string.
	 *
	 * Two layout bugs have now been reported on a device I cannot see, and
	 * neither reproduced in the harness. Guessing a fourth time is worse than
	 * asking. This is what the Copy diagnostics button in settings reads.
	 */
	diagnostics(): string {
		const el = this.contentEl;
		const cls = Array.from(el.classList).filter((c) => c.startsWith("is-"));
		return [
			`tab: ${this.tab}`,
			`pane width: ${this.lastWidth || "unmeasured"} (clientWidth ${el.clientWidth}, rect ${Math.round(el.getBoundingClientRect().width)})`,
			`window: ${window.innerWidth}×${window.innerHeight}`,
			`top inset: ${this.lastTopInset}px (Obsidian header overlap)`,
			`classes: ${cls.join(" ") || "none"}`,
			`platform: phone=${Platform.isPhone} mobile=${Platform.isMobile}`,
			`ResizeObserver: ${typeof ResizeObserver !== "undefined"}`,
		].join("\n");
	}

	/**
	 * One row that says what you are looking at, and one button for the rest.
	 *
	 * The old bar drew the entire filter set flat: type chips, a status row, up
	 * to fourteen genres, every list, and two sort dropdowns. That is six rows on
	 * a phone, and the fix shipped for it was to hide all of it the moment a
	 * search was typed — which is how the library ended up with no filtering.
	 *
	 * A filter you have not set does not need to be on screen. So this shows only
	 * what is currently true, each chip tappable to undo it, and everything else
	 * lives in a sheet one tap away. Same function, one row, and it survives the
	 * keyboard being open.
	 */
	private paintFilters(opts: { showSort?: boolean; suggest?: boolean } = {}): HTMLElement {
		const showSort = opts.showSort !== false;
		this.filterEl.removeClass("is-empty");

		// A way back, when you arrived here by tapping a number somewhere else.
		//
		// Filters you did not set by hand are hard to undo: you have to work out
		// which chips are lit, clear them, and then find your way back to the tab
		// you came from. One button does all three.
		if (this.cameFrom) {
			const origin = this.cameFrom;
			const crumb = this.filterEl.createDiv({ cls: "reel-crumb" });
			const back = crumb.createEl("button", { cls: "reel-btn reel-crumb-btn", attr: { type: "button" } });
			setIcon(back.createSpan(), "arrow-left");
			back.createSpan({ text: `Back to ${origin.label}` });
			back.addEventListener("click", () => this.showTab(origin.tab));
		}

		const set = activeFilters(this.filters);
		if (!Platform.isMobile) {
			this.paintToolbar({ sort: showSort, filter: true });
			// A second row only while something is narrowing the list.
			const tags = this.filterEl.createDiv({ cls: "reel-chips reel-filterbar reel-tagbar" });
			this.paintFilterTags(tags, showSort);
			if (!tags.childElementCount) tags.remove();
			return tags;
		}

		if (opts.suggest !== false) this.paintSuggestions();

		const bar = this.filterEl.createDiv({ cls: "reel-chips reel-filterbar" });

		const open = bar.createEl("button", {
			cls: "reel-chip reel-filter-btn",
			attr: { type: "button", "aria-label": "Filters" },
		});
		setIcon(open.createSpan({ cls: "reel-filter-btn-icon" }), "sliders-horizontal");
		open.createSpan({ text: "Filters" });
		if (set.length) open.createSpan({ cls: "reel-filter-count", text: String(set.length) });
		open.addEventListener("click", () => this.openFilters(showSort));

		if (showSort) this.paintLayoutControl(bar);

		/*
		 * Ask, beside the filters, because that is what it is.
		 *
		 * It shipped reachable only from the command palette, which on a phone
		 * is three taps and a keyboard — for the feature whose entire pitch is
		 * describing a mood in one sentence. Here it sits next to Filters, where
		 * you already are when the question is \u201cwhat should I watch\u201d.
		 *
		 * Only when a key exists. A chip that opens a panel explaining why it
		 * cannot work is worse than no chip, and Filters is not a shelf for
		 * advertising features you have not set up.
		 */
		if (showSort) this.paintSortControls(bar);

		if (this.plugin.ai.configured) {
			const askBtn = bar.createEl("button", {
				cls: "reel-chip reel-ask-btn",
				attr: { type: "button", "aria-label": "Ask for something to watch" },
			});
			setIcon(askBtn.createSpan({ cls: "reel-filter-btn-icon" }), "sparkles");
			askBtn.createSpan({ text: "Ask" });
			askBtn.addEventListener("click", () => openAsk(this.plugin, (entry) => this.openDetail(entry)));
		}

		this.paintFilterTags(bar, showSort);
		return bar;
	}

	/** What is narrowing the list right now, each with its own way off. */
	private paintFilterTags(bar: HTMLElement, showSort: boolean): void {
		const set = activeFilters(this.filters);

		/*
		 * The search reads as a filter, because it is one.
		 *
		 * The query now survives a tab switch, which is what makes it useful — and
		 * also what would make an unexplained three-item Diary look like data loss.
		 * Saying "search: nolan" with an x on it is the difference between a filter
		 * and a bug.
		 */
		if (this.query) {
			const tag = bar.createEl("button", {
				cls: "reel-chip is-active reel-filter-tag",
				attr: { type: "button", "aria-label": `Clear the search for ${this.query}` },
			});
			tag.createSpan({ text: `“${this.query}”` });
			setIcon(tag.createSpan({ cls: "reel-filter-x" }), "x");
			tag.addEventListener("click", () => {
				this.clearSearch();
				this.paint();
			});
		}

		/*
		 * An active filter is two controls, not one.
		 *
		 * The whole chip used to clear the filter, so tapping "watched" to see
		 * what else was set threw it away instead — and since the Filters
		 * button scrolls off the left of this row once a few tags are on, the
		 * tag is often the only filter-shaped thing on screen. Tapping the one
		 * visible filter control and having it delete a filter is the opposite
		 * of what it looks like it does.
		 *
		 * The label opens the sheet; the x removes it. Two buttons rather than
		 * one with a hit-test inside it, so the keyboard and assistive tech get
		 * the same two choices the thumb does — and a button cannot be nested
		 * inside another button, so the pill is a group holding both.
		 */
		const tagged = new Set<string>();
		for (const f of set) {
			if (tagged.has(`${f.key}:${f.value}`)) continue;
			const tag = bar.createDiv({ cls: "reel-chip is-active reel-filter-tag" });
			tag.setAttr("role", "group");
			tag.setAttr("aria-label", `${f.label} filter`);

			const label = tag.createEl("button", {
				cls: "reel-filter-tag-label",
				text: f.label,
				attr: { type: "button", "aria-label": `${f.label}. Change the filters` },
			});
			label.addEventListener("click", () => this.openFilters(showSort));

			const drop = tag.createEl("button", {
				cls: "reel-filter-tag-x",
				attr: { type: "button", "aria-label": `Remove the ${f.label} filter` },
			});
			setIcon(drop.createSpan({ cls: "reel-filter-x" }), "x");
			drop.addEventListener("click", () => {
				clearFilter(this.filters, f.key, f.value);
				this.paint();
			});
		}
	}

	/**
	 * The controls as Obsidian's Bases draws them: one slim row of flat buttons,
	 * with Obsidian's own classes, so a theme styles it like any other base.
	 */
	private paintToolbar(opts: { sort: boolean; filter: boolean }): void {
		this.filterEl.removeClass("is-empty");
		this.contentEl.toggleClass("is-search-open", this.contentEl.hasClass("is-search-open") || Boolean(this.query));
		// A grid to Sidebar Jump: h and l move along the row, j goes down into the page.
		const header = this.filterEl.createDiv({ cls: "bases-header reel-toolbar", attr: { "data-sidebar-jump-grid": "" } });
		const bar = header.createDiv({ cls: "bases-toolbar" });
		const tool = (cls: string, icon: string, label: string, run: (el: HTMLElement) => void, aux = false): HTMLElement => {
			const item = bar.createDiv({ cls: `bases-toolbar-item ${cls}` });
			const b = item.createDiv({
				cls: "text-icon-button",
				attr: { tabindex: "0", role: "button", "aria-label": label },
			});
			setIcon(b.createSpan({ cls: "text-button-icon" }), icon);
			b.createSpan({ cls: "text-button-label", text: label });
			if (aux) setIcon(b.createSpan({ cls: "text-button-icon mod-aux" }), "chevrons-up-down");
			b.addEventListener("click", () => run(b));
			return b;
		};

		const current = TABS.find((t) => t.id === this.tab);
		tool("bases-toolbar-views-menu", current?.icon ?? "layout-grid", current?.label ?? "Library", (el) => this.openNav(el), true);
		if (this.tab === "library") {
			const n = this.scoped().length;
			bar.createDiv({ cls: "bases-toolbar-item reel-tool-count", text: `${n} title${n === 1 ? "" : "s"}` });
		}
		if (opts.sort) {
			const layout = LAYOUTS.find((l) => l.id === this.filters.layout) ?? LAYOUTS[0];
			tool("reel-tool-layout", layout.icon, "View", (el) => this.openLayoutMenu(el));
			tool("reel-tool-sort", "arrow-up-down", "Sort", (el) => this.openSortMenu(el));
		}
		if (opts.filter) {
			const b = tool("reel-tool-filter", "list-filter", "Filter", () => this.openFilters(opts.sort));
			const n = activeFilters(this.filters).length;
			if (n) b.createSpan({ cls: "flair toolbar-badge", text: String(n) });
		}
		if (this.plugin.ai.configured && opts.filter) {
			tool("reel-tool-ask", "sparkles", "Ask", () => openAsk(this.plugin, (entry) => this.openDetail(entry)));
		}
		tool("reel-tool-search", "search", "Search", () => {
			this.contentEl.addClass("is-search-open");
			this.measureWidth();
			this.searchEl?.focus();
		});
		tool("reel-tool-new", "plus", "New", () => this.plugin.openSearch());
	}

	/** Put a screen's own controls into the top bar, replacing what it put there last. */
	private screenTools(tools: ScreenTool[]): void {
		const bar = this.filterEl.querySelector<HTMLElement>(".reel-toolbar > .bases-toolbar");
		if (!bar) return;
		// A screen redraws itself after a choice; the cursor stays on the button.
		const held = bar.querySelector<HTMLElement>(".reel-screen-tool:focus-within")?.dataset.slot;
		bar.findAll(".reel-screen-tool").forEach((el) => el.remove());
		const before = bar.querySelector(".reel-tool-search");
		const views = bar.querySelector(".bases-toolbar-views-menu");
		tools.forEach((t, slot) => {
			const item = bar.createDiv({ cls: "bases-toolbar-item reel-screen-tool", attr: { "data-slot": String(slot) } });
			const b = item.createDiv({ cls: "text-icon-button", attr: { tabindex: "0", role: "button", "aria-label": t.label } });
			setIcon(b.createSpan({ cls: "text-button-icon" }), t.icon);
			b.createSpan({ cls: "text-button-label", text: t.label });
			if (t.left) setIcon(b.createSpan({ cls: "text-button-icon mod-aux" }), "chevrons-up-down");
			if (t.badge) b.createSpan({ cls: "flair toolbar-badge", text: String(t.badge) });
			if (t.pressed !== undefined) b.setAttr("aria-pressed", String(t.pressed));
			b.addEventListener("click", () => t.run(b));
			if (t.left) {
				item.addClass("reel-screen-left");
				bar.insertBefore(item, views ? views.nextSibling : bar.firstChild);
			} else bar.insertBefore(item, before);
			if (held === String(slot)) b.focus({ preventScroll: true });
		});
	}

	/** The way a screen reaches the top bar. Phones have no such bar. */
	private get toolSlot(): SetScreenTools | undefined {
		if (Platform.isMobile) return undefined;
		const tab = this.tab;
		// A screen that finishes loading after you left it must not take over the bar.
		return (tools) => {
			if (this.tab === tab && !this.detail) this.screenTools(tools);
		};
	}

	private lastSpot: HTMLElement | null = null;
	/** The last spot's name and class, to find it again after a redraw replaced it. */
	private lastSpotName = "";
	/** When a menu or pop-up last left the page (performance.now()). */
	private overlayClosedAt = -Infinity;

	/**
	 * Whether the Escape being handled belongs to a menu or pop-up. Obsidian
	 * closes a menu on this same key before any plugin hears it, so "one is
	 * open" also has to mean "one closed a moment ago".
	 */
	private overlayTookEscape(): boolean {
		return performance.now() - this.overlayClosedAt < 80 || !!this.contentEl.ownerDocument.querySelector(OVERLAYS);
	}

	/**
	 * Put the keyboard cursor in Reel when Reel becomes the active tab and the
	 * cursor is nowhere (on the page body). Back on the item you left, or on the
	 * first thing in the screen. A cursor already in Reel, or in another pane the
	 * user chose, is left alone.
	 */
	takeFocus(): void {
		if (Platform.isMobile) return;
		const doc = this.contentEl.ownerDocument;
		const now = doc.activeElement as HTMLElement | null;
		if (now && now !== doc.body && !this.containerEl.contains(now) || now && this.contentEl.contains(now)) return;
		const usable = (el: HTMLElement | null | undefined): el is HTMLElement =>
			!!el &&
			el.isConnected &&
			this.contentEl.contains(el) &&
			el.getClientRects().length > 0 &&
			!el.closest("[data-sidebar-jump-ignore]:not([data-sidebar-jump-ignore='reel'])");
		// A redraw replaced the element: the one with the same name and class is it.
		const again =
			usable(this.lastSpot) || !this.lastSpotName
				? null
				: Array.from(this.contentEl.querySelectorAll<HTMLElement>("[tabindex='0'], button, a[href]")).find(
						(el) => usable(el) && spotName(el) === this.lastSpotName
					);
		const spot = usable(this.lastSpot)
			? this.lastSpot
			: (again ?? this.bodyEl.querySelector<HTMLElement>("[tabindex='0'], button, a[href]"));
		spot?.focus({ preventScroll: true });
		spot?.scrollIntoView({ block: "nearest" });
	}

	private openMenuUnder(menu: Menu, el: HTMLElement): void {
		// Out of the button that asked for it, by mouse or by keyboard.
		const r = el.getBoundingClientRect();
		menu.showAtPosition({ x: r.left, y: r.bottom + 4 });
	}

	private openLayoutMenu(el: HTMLElement): void {
		const menu = new Menu();
		for (const l of LAYOUTS) {
			menu.addItem((i) =>
				i
					.setTitle(l.label)
					.setIcon(l.icon)
					.setChecked(l.id === this.filters.layout)
					.onClick(() => {
						this.filters.layout = l.id;
						void this.persistLayout();
						this.paint();
					})
			);
		}
		this.openMenuUnder(menu, el);
	}

	private stepTab = (ev: Event): void => {
		if (this.detail) return;
		const by = (ev as CustomEvent<number>).detail;
		const tabs = this.tabs();
		const at = tabs.findIndex((t) => t.id === this.tab);
		const next = tabs[(at + by + tabs.length) % tabs.length];
		this.showTab(next.id);
	};

	/** The tags on offer: your lists, then your most-used genres. */
	private tagList(max: number): { key: "lists" | "genres"; value: string; n: number }[] {
		const pool = this.pool();
		const out: { key: "lists" | "genres"; value: string; n: number }[] = [];
		for (const l of this.plugin.library.lists().slice(0, max)) {
			out.push({ key: "lists", value: l, n: pool.filter((e) => e.lists.includes(l)).length });
		}
		const counts = new Map<string, number>();
		for (const e of pool) for (const g of e.genres) counts.set(g, (counts.get(g) ?? 0) + 1);
		for (const [g, n] of [...counts.entries()].sort((x, y) => y[1] - x[1]).slice(0, max)) {
			out.push({ key: "genres", value: g, n });
		}
		return out;
	}

	private toggleTag(key: "lists" | "genres", value: string): void {
		const set = this.filters[key];
		const at = set.indexOf(value);
		if (at >= 0) set.splice(at, 1);
		else set.push(value);
		this.paint();
	}

	private tagSlug(t: string): string {
		return `#${t.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}`;
	}

	/** The desktop sidebar's lists and tags, with how many titles each holds. */
	private paintSideTags(): void {
		const el = this.sideTagsEl;
		if (!el) return;
		el.empty();
		const tags = this.tagList(12);
		const group = (title: string, key: "lists" | "genres"): void => {
			const items = tags.filter((t) => t.key === key);
			if (!items.length) return;
			el.createDiv({ cls: "reel-side-heading", text: title });
			for (const t of items) {
				const row = el.createEl("button", { cls: "reel-side-tag", attr: { type: "button" } });
				// Genres are not Obsidian tags, so on a computer they get no "#".
				row.createSpan({ cls: "reel-side-tag-name", text: Platform.isMobile ? this.tagSlug(t.value) : t.value });
				row.createSpan({ cls: "reel-side-tag-count", text: String(t.n) });
				setSelected(row, this.filters[t.key].includes(t.value));
				row.addEventListener("click", () => this.toggleTag(t.key, t.value));
			}
		};
		group("Lists", "lists");
		group("Genres", "genres");
	}

	/** The one place the filter sheet is opened from. */
	private openFilters(showSort: boolean): void {
		new FilterSheet(this.app, this.filters, {
			pool: this.pool(),
			lists: this.plugin.library.lists(),
			showSort,
			onChange: () => this.paint(),
		}).open();
	}

	/**
	 * Sort and layout, in the same row as the filters.
	 *
	 * They were three stacked rows — filters, then a "Sort" label with a
	 * dropdown, then the grid. Three rows of controls above two posters is a
	 * control panel with a preview pane attached, which is what the screenshot
	 * showed. They are all one row now; on a phone it scrolls, and the two
	 * controls you cannot switch off sit at the start where they are always
	 * reachable without scrolling.
	 */
	private paintSortControls(bar: HTMLElement): void {
		const dir = direction(this.filters.sort, this.filters.sortFlip);
		const label = SORT_OPTIONS.find(([v]) => v === this.filters.sort)?.[1] ?? this.filters.sort;
		const btn = bar.createEl("button", {
			cls: "reel-chip reel-sort-btn",
			attr: { type: "button", "aria-label": `Sort: ${label}, ${dir === 1 ? "ascending" : "descending"}. Change.` },
		});
		setIcon(btn.createSpan({ cls: "reel-sort-icon" }), "arrow-up-down");
		btn.createSpan({ cls: "reel-sort-label", text: label });
		setIcon(btn.createSpan({ cls: "reel-sort-dir" }), dir === 1 ? "arrow-up" : "arrow-down");
		btn.addEventListener("click", () => this.openSortMenu(btn));

		// The tiebreaker lives in the sheet. It is a real feature and a rare one,
		// and it was costing a phone a permanent dropdown.
		if (this.filters.sort2) {
			const label = SORT_OPTIONS.find(([v]) => v === this.filters.sort2)?.[1] ?? this.filters.sort2;
			bar.createSpan({ cls: "reel-dim reel-sort-then", text: `then ${label.toLowerCase()}` });
		}
	}

	private openSortMenu(el: HTMLElement): void {
			const menu = new Menu();
			for (const [value, text] of SORT_OPTIONS) {
				menu.addItem((i) =>
					i
						.setTitle(text)
						.setChecked(value === this.filters.sort)
						.onClick(() => {
							this.filters.sort = value;
							void this.persistLayout();
							this.paint();
						})
				);
			}
			menu.addSeparator();
			menu.addItem((i) =>
				i
					.setTitle("Reverse order")
					.setIcon("arrow-down-up")
					.setChecked(this.filters.sortFlip)
					.onClick(() => {
						this.filters.sortFlip = !this.filters.sortFlip;
						void this.persistLayout();
						this.paint();
					})
			);
			this.openMenuUnder(menu, el);
	}

	/**
	 * How much of the library you can see at once.
	 *
	 * Cycles rather than opening a menu: there are three states, they are
	 * instantly legible from the result, and a menu to choose between three
	 * things you can see is a tap spent on nothing. The icon shows the mode you
	 * are in, and the label says what the next tap gives you.
	 */
	private paintLayoutControl(bar: HTMLElement): void {
		// One control showing all three, so the choice is visible and one tap away.
		const seg = bar.createDiv({ cls: "reel-seg reel-layout-seg", attr: { role: "group", "aria-label": "View" } });
		for (const l of LAYOUTS) {
			const b = seg.createEl("button", {
				cls: "reel-seg-btn",
				attr: { type: "button", "aria-label": l.label, "aria-pressed": String(l.id === this.filters.layout) },
			});
			b.toggleClass("is-active", l.id === this.filters.layout);
			setIcon(b, l.icon);
			b.addEventListener("click", () => {
				if (this.filters.layout === l.id) return;
				this.filters.layout = l.id;
				void this.persistLayout();
				this.paint();
			});
		}
	}

	/** Remember the view you chose, so opening Reel does not undo it. */
	private async persistLayout(): Promise<void> {
		const s = this.plugin.settings;
		if (
			s.libraryLayout === this.filters.layout &&
			s.librarySort === this.filters.sort &&
			s.librarySortFlip === this.filters.sortFlip
		) return;
		s.libraryLayout = this.filters.layout;
		s.librarySort = this.filters.sort;
		s.librarySortFlip = this.filters.sortFlip;
		await this.plugin.saveSettings();
	}

	/** Is anything narrowing the list at all? */
	private narrowed(): boolean {
		return Boolean(this.query) || activeFilters(this.filters).length > 0;
	}

	/** Escape backs out of the detail screen, as it does from every modal. */
	private onKey = (ev: KeyboardEvent): void => {
		if (ev.key !== "Escape" || !this.detail) return;
		// A menu open on this page takes the Escape: it closes, the page stays.
		if (this.overlayTookEscape()) return;
		ev.preventDefault();
		this.closeDetail();
	};

	/**
	 * One exit for both the back button and Escape.
	 *
	 * Repaints restore the scroll they captured, which is the *detail
	 * screen's* — so leaving a deeply-scrolled episode list would drop the
	 * library at a matching offset rather than where you left it. The
	 * position to return to is the one saved when the detail was opened.
	 */
	private closeDetail(): void {
		this.detail = null;
		this.moving = "back";
		this.paint();
		this.bodyEl.scrollTop = this.listScroll;
		// Back on the title you came from.
		if (this.openedFrom) {
			const from = this.bodyEl.querySelector<HTMLElement>(`[aria-label="${CSS.escape(this.openedFrom)}"]`);
			from?.focus({ preventScroll: true });
			// Sidebar Jump starts on it too.
			if (from) moveJumpCurrent(this.bodyEl, from);
		}
	}

	/** The label of the poster a title page was opened from with the keyboard. */
	private openedFrom: string | null = null;

	openDetail(entry: Entry, tab?: string): void {
		this.listScroll = this.bodyEl.scrollTop;
		const from_ = this.bodyEl.ownerDocument.activeElement as HTMLElement | null;
		const byKeys = !!from_ && this.bodyEl.contains(from_) && from_.matches(":focus-visible");
		this.openedFrom = byKeys ? from_.getAttribute("aria-label") : null;
		this.moving = "forward";
		const from = TABS.find((t) => t.id === this.tab)?.label ?? "Library";
		this.detail = new DetailScreen(
			this.plugin,
			entry,
			() => this.closeDetail(),
			from,
			tab
		);
		this.paint();
		this.bodyEl.scrollTop = 0;
		if (byKeys) this.bodyEl.querySelector<HTMLElement>("[data-sidebar-jump-back]")?.focus({ preventScroll: true });
	}

	/**
	 * Fill in the facts the filters and cards read, in the background.
	 *
	 * IMDb's rating, with no key, on titles that have none; and while a
	 * parents-guide filter is on, the guides of titles that have none. Both
	 * try each title once a session, so calling this on every paint is cheap.
	 * The notes change as answers land, and the index repaints the screen.
	 */
	private fillFacts(): void {
		const pool = this.pool();
		void this.plugin.imdbRatings?.fillNotes(pool).catch(() => {});
		if (wantsGuides(this.filters)) this.plugin.guides?.fill(pool);
	}

	/** Everything visible under the content policy, before UI filters. */
	private pool(): Entry[] {
		return this.plugin.visible(this.plugin.library.all());
	}

	/**
	 * The pool as the current filters and search leave it.
	 *
	 * Every tab draws from this rather than from `pool()`, which is the whole
	 * of "search should work the same no matter what tab you are on": the Diary,
	 * Up Next, Rate and Stats were all reading the unfiltered library and
	 * ignoring the search box entirely.
	 */
	private scoped(): Entry[] {
		return this.plugin.library.search(this.query, narrow(this.pool(), this.filters));
	}

	private paintLibrary(): void {
		let rows = this.scoped();
		// Secondary sort first, primary second: a stable sort preserves the
		// earlier order within ties, so sorting by the tiebreaker first is what
		// makes it act as a tiebreaker.
		if (this.filters.sort2) rows = sortEntries(rows, this.filters.sort2, ascending(this.filters.sort2));
		rows = sortEntries(rows, this.filters.sort, direction(this.filters.sort, this.filters.sortFlip));

		const hiddenCount = this.plugin.hiddenCount(this.plugin.library.all());

		/*
		 * The library wears what you last watched.
		 *
		 * This replaces the bare "39 titles" line rather than sitting above it —
		 * the count is the band's headline, and two of them would be one more row
		 * of chrome on the screen that has fought hardest for its vertical space.
		 *
		 * The subtitle is where the count used to say what it could not: how many
		 * of these are on a watchlist rather than watched, and how many the content
		 * filter is holding back. A filtered library that does not explain itself
		 * reads as missing data.
		 */
		if (rows.length) {
			const toWatch = rows.filter((e) => e.status === "watchlist").length;
			const rated = rows.filter((e) => e.rating != null);
			const avg = rated.length ? rated.reduce((n, e) => n + (e.rating ?? 0), 0) / rated.length : null;
			// A flat line of numbers, not a banner: it is a summary, and the posters
			// under it are the content.
			const strip = this.bodyEl.createDiv({ cls: "reel-summary" });
			strip.createSpan({ cls: "reel-summary-label", text: this.narrowed() ? "Filtered" : "Library" });
			strip.createSpan({ text: `${rows.length} title${rows.length === 1 ? "" : "s"}` });
			if (toWatch) strip.createSpan({ text: `${toWatch} to watch` });
			if (avg != null) strip.createSpan({ text: `avg ${avg.toFixed(1)} ★` });
			if (hiddenCount) strip.createSpan({ cls: "reel-dim", text: `${hiddenCount} hidden` });
		} else if (hiddenCount) {
			const count = this.bodyEl.createDiv({ cls: "reel-block-count" });
			count.createSpan({ cls: "reel-dim", text: `${hiddenCount} hidden by content filter` });
		}

		if (!rows.length) {
			if (this.query) {
				// A dead end otherwise: the reason a title isn't in your library
				// is usually that you haven't added it yet, and that is exactly
				// what you came here to do.
				const carried = this.query;
				renderEmpty(this.bodyEl, {
					icon: "search-x",
					title: `Nothing matches "${carried}"`,
					body: "Nothing in your library, at least. It may just not be in there yet.",
					actions: [
						{ label: "Search TMDB for it", primary: true, onClick: () => this.plugin.openSearch({ query: carried }) },
						{ label: "Clear search", onClick: () => this.searchFor("") },
					],
				});
			} else {
				this.renderFirstRun(this.bodyEl);
			}
			return;
		}

		/*
		 * Three ways to look at the same list.
		 *
		 * Two captioned posters per row is right for six films and wrong for
		 * sixty-six — you scroll past your own library without ever seeing it, which
		 * is what "an easy way to view all of these at once" is asking about. Dense
		 * drops the captions and fits five to a row; list trades the art for a
		 * column you can read down.
		 */
		if (this.filters.layout === "list") {
			renderRowList(this.plugin, this.bodyEl, rows, false, (entry) => this.openDetail(entry));
		} else {
			const grid = this.bodyEl.createDiv({ cls: "reel-gridwrap" });
			grid.toggleClass("is-dense", this.filters.layout === "dense");
			renderPosterGrid(this.plugin, grid, rows, (entry) => this.openDetail(entry));
		}
	}

	/**
	 * What an empty library says.
	 *
	 * "Nothing here yet" is useless when the real reason is that no API key is
	 * set — you'd tap Log, get a notice, and still have to work out where to
	 * go. The two cases are told apart, and each says the next thing to do.
	 */
	private renderFirstRun(el: HTMLElement): void {
		const needsKey = !this.plugin.credentials.hasStoredKey && this.plugin.settings.keyMode !== "session";
		const box = el.createDiv({ cls: "reel-firstrun" });

		if (needsKey) {
			box.createDiv({ cls: "reel-firstrun-title", text: "Add a TMDB key to get started" });
			box.createDiv({
				cls: "reel-firstrun-body",
				text:
					"Reel looks films and series up through TMDB, so it needs a key of your own. A free one takes " +
					"a minute, and it's encrypted before it's written into your vault.",
			});
			const steps = box.createEl("ol", { cls: "reel-firstrun-steps" });
			steps.createEl("li", { text: "Create a free key at themoviedb.org/settings/api" });
			steps.createEl("li", { text: "Open Settings → Community plugins → Reel" });
			steps.createEl("li", { text: "Paste it under “TMDB key”, then Save" });
			const link = box.createEl("a", {
				cls: "reel-btn mod-cta reel-firstrun-btn",
				text: "Get a TMDB key",
				href: "https://www.themoviedb.org/settings/api",
			});
			link.setAttr("target", "_blank");
			link.setAttr("rel", "noopener");
			return;
		}

		box.createDiv({ cls: "reel-firstrun-title", text: "Your library is empty" });
		box.createDiv({
			cls: "reel-firstrun-body",
			text: "Search for anything you've watched and it becomes a note you can link to, write in, and back up.",
		});
		const add = box.createEl("button", { cls: "reel-btn mod-cta reel-firstrun-btn", text: "Log your first film" });
		add.addEventListener("click", () => this.plugin.openSearch());
	}

	/**
	 * What Up Next is wearing tonight.
	 *
	 * The show you are furthest into, which is very nearly always the one you are
	 * about to put on. Silent when nothing is part-watched: a band announcing
	 * "0 series" over a blurred poster would be a decorated way of saying there
	 * is nothing here, and the empty state below already says it better.
	 */
	private paintUpNextHero(): void {
		const all = this.plugin.visible(this.plugin.library.inProgress());
		const rows = this.narrowed() ? all.filter((e) => this.scoped().some((s) => s.path === e.path)) : all;
		if (!rows.length) return;

		const lead = rows[0];
		const at = lead.lastWatched;
		paintHero(this.plugin, this.bodyEl, {
			label: "Tonight",
			title: `${rows.length} on the go`,
			sub: at ? `${lead.title}, up to S${at.season}E${at.episode}` : lead.title,
			subject: lead,
			compact: true,
		});
	}

	private paintDiary(): void {
		// The ```diary``` block took a year and the tab didn't, so the tab
		// could only ever show everything.
		const all = viewings(this.scoped());
		const years = [...new Set(all.map((v) => v.date.slice(0, 4)))].sort().reverse();
		if (years.length > 1 && !Platform.isMobile) {
			this.screenTools([
				switcher<number | null>(
					"calendar",
					[{ value: null, label: "All time" }, ...years.map((y) => ({ value: Number(y), label: y }))],
					this.diaryYear,
					(year) => {
						this.diaryYear = year;
						this.paint();
					}
				),
			]);
		} else if (years.length > 1) {
			this.filterEl.removeClass("is-empty");
			const bar = this.filterEl.createDiv({ cls: "reel-chips" });
			const chip = (label: string, active: boolean, year: number | null) => {
				const b = bar.createEl("button", { cls: "reel-chip", text: label });
				setSelected(b, active);
				b.addEventListener("click", () => {
					this.diaryYear = year;
					this.paint();
				});
			};
			chip("All time", this.diaryYear == null, null);
			for (const y of years) chip(y, this.diaryYear === Number(y), Number(y));
		}

		const rows = this.diaryYear ? all.filter((v) => v.date.startsWith(String(this.diaryYear))) : all;

		/*
		 * The diary wears the most recent thing in it — which, unlike the other
		 * tabs, changes when you change the year filter. That is the point: the
		 * band is a statement about the set you are looking at, not about the
		 * library in general.
		 */
		if (rows.length) {
			const newest = rows[0];
			paintHero(this.plugin, this.bodyEl, {
				label: this.diaryYear ? String(this.diaryYear) : "Diary",
				title: `${rows.length} viewing${rows.length === 1 ? "" : "s"}`,
				sub: `Most recently: ${newest.entry.title}`,
				subject: newest.entry,
				compact: true,
			});
		}

		if (!rows.length) {
			const none = this.bodyEl.createDiv({ cls: "reel-empty" });
			none.createDiv({ text: "No viewings logged yet." });
			const first = none.createEl("button", { cls: "reel-btn mod-cta", text: "Log something you've watched" });
			first.addEventListener("click", () => this.plugin.openSearch());
			return;
		}

		const list = this.bodyEl.createDiv({ cls: "reel-diary" });
		/*
		 * The same renderer the ```diary``` block uses.
		 *
		 * This loop used to be written out again here, and the two copies had
		 * drifted: the block's rows announce themselves to a screen reader and
		 * carry the year, and this one — the screen actually opened every day —
		 * did neither. Sharing it is what stops that happening a second time.
		 *
		 * The review pane is the one real difference. The diary is a list of
		 * viewings and a review is a fact about one viewing, so this is the only
		 * screen where the date match is exact: a rewatch shows its own review
		 * rather than the most recent one. Silent when there is nothing, because
		 * an empty prompt on four hundred rows would be four hundred pieces of
		 * furniture.
		 */
		paintDiaryRows(this.plugin, list, rows.slice(0, 400), (v) => this.openDetail(v.entry), {
			extras: (body, v) =>
				paintReviews(this.plugin, body, v.entry, { onlyDate: v.date, heading: "", lazy: true }),
		});
	}

	async onClose(): Promise<void> {
		this.contentEl.empty();
	}
}

/** Unused import guard — `renderRowList` is kept for the compact layout. */
void renderRowList;
