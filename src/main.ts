import { handleKey } from "./ui/keys";
import { type Editor, MarkdownView, Notice, Plugin, TFile, WorkspaceLeaf, addIcon, debounce, normalizePath, Command } from "obsidian";
import { DEFAULT_SETTINGS, ReelSettingTab, ReelSettings } from "./settings";
import { canPersist, mergeForSave } from "./util/settingsguard";
import { hideFromGallery } from "./posters";
import { OmniSearch, type OmniScope } from "./ui/omniSearch";
import { keyboardInset, sheetFit, typingLift } from "./util/panewidth";
import { CredentialStore, MissingKeyError } from "./credentials";
import { TmdbClient } from "./tmdb";
import { Library } from "./library";
import { NoteWriter } from "./notes";
import { PosterStore } from "./posters";
import { Importer } from "./importer";
import { DtddClient, OmdbClient } from "./enrich";
import { DiscoverEngine } from "./discover";
import { UndoService } from "./undo";
import { SwatchStore } from "./swatches";
import { reportFailure, offline, pendingRetry } from "./ui/failure";
import { PeopleStore } from "./people";
import { PublishService } from "./publish";
import { OpenRouterClient } from "./ai/openrouter";
import { ObsiTubeLink } from "./obsitubeLink";
import { STARTER_BASES } from "./bases";
import { SearchModal } from "./ui/searchModal";
import { RecipeSheet } from "./ui/recipeSheet";
import type { Recipe } from "./util/recipe";
import { LogSheet } from "./ui/logSheet";
import { SeasonSheet } from "./ui/seasonSheet";
import { ListPicker } from "./ui/listPicker";
import { registerHeaderProcessor } from "./render/header";
import { registerLibraryBlocks } from "./render/library";
import { registerStatsBlock } from "./render/stats";
import { registerUpNextBlock, UpNextService } from "./render/upnext";
import { registerDiaryBlock } from "./render/diary";
import { registerCalendarBlock } from "./render/calendar";
import { REEL_VIEW, ReelView } from "./view";
import { policyBreach, ContentPolicy } from "./content";
import { redact } from "./secrets";
import { uiSnapshot } from "./ui/snapshot";
import { confirm } from "./ui/confirm";
import { showChangelog, showWhatsNewIfUpdated } from "./ui/whatsNew";
import { todayISO } from "./util/dates";
import type { Entry, TmdbSearchResult } from "./types";
import { TitlePage } from "./ui/titlePage";
import { readReelLink, reelLinkFor } from "./reelLink";
import { readObsiEpisode, readObsiMovie, sameFilm } from "./obsitube";
import { ImdbRatings } from "./imdbRatings";
import { GuideFiller } from "./imdbGuide";
import { QuotePicker } from "./ui/quotePicker";
import { listenForFind } from "./findProvider";

/**
 * `addIcon` takes the *contents* of an SVG, not an `<svg>` element — Obsidian
 * supplies the wrapper itself, on a 0 0 100 100 viewBox. Passing a full element
 * nests one svg inside another, which renders at the wrong size.
 */
const REEL_ICON = `<circle cx="50" cy="50" r="42" fill="none" stroke="currentColor" stroke-width="8"/>
<circle cx="50" cy="30" r="9" fill="currentColor"/>
<circle cx="50" cy="70" r="9" fill="currentColor"/>
<circle cx="30" cy="50" r="9" fill="currentColor"/>
<circle cx="70" cy="50" r="9" fill="currentColor"/>`;


export default class ReelPlugin extends Plugin {
	settings!: ReelSettings;
	credentials!: CredentialStore;
	tmdb!: TmdbClient;
	library!: Library;
	notes!: NoteWriter;
	posters!: PosterStore;
	upNext!: UpNextService;
	importer!: Importer;
	omdb!: OmdbClient;
	/** IMDb's rating with no key. */
	imdbRatings!: ImdbRatings;
	/** IMDb's parents guide, filled in the background while a guide filter is on. */
	guides!: GuideFiller;
	dtdd!: DtddClient;
	discover!: DiscoverEngine;
	undo!: UndoService;
	swatches!: SwatchStore;
	people!: PeopleStore;
	/** Sending a review out of the vault. Does nothing until configured. */
	publish!: PublishService;
	/** The one non-deterministic corner of the app. Off without a key. */
	ai!: OpenRouterClient;
	/** Quotes and viewings from ObsiTube, the phone app. */
	obsitube!: ObsiTubeLink;
	/** The note you were last writing in, so a quote can be cited there from Reel's Quotes screen. */
	lastNote: { view: MarkdownView } | null = null;


	/** The Reel screen a key on the bare page is meant for: its top pop-up, else the active view. */
	private keyScreen(): HTMLElement | null {
		const doc = activeDocument;
		if (doc.querySelector(".menu, .suggestion-container, .prompt")) return null;
		const modals = doc.querySelectorAll<HTMLElement>(".modal-container .modal");
		if (modals.length) {
			const top = modals[modals.length - 1];
			return top.hasClass("reel-modal") ? top : null;
		}
		return this.app.workspace.getActiveViewOfType(ReelView)?.contentEl ?? null;
	}

	private listenForKeys(doc: Document): void {
		this.registerDomEvent(doc, "keydown", (e) => handleKey(e, () => this.keyScreen()));
		/*
		 * One menu per Menu key.
		 *
		 * The Menu key and Shift+F10 open a right-click menu twice: the browser
		 * sends its own right-click, and Sidebar Jump sends one for the same key.
		 * Two menus opened on top of each other, Escape closed only the top one,
		 * and the one left behind swallowed every key after it. A second
		 * right-click on the same Reel control within a moment is the same press.
		 */
		let last: { el: EventTarget | null; at: number } = { el: null, at: -Infinity };
		// On the window, and first: an open menu closes itself on any right-click
		// it sees, so the repeat has to be stopped before it reaches the menu.
		const win = doc.defaultView;
		if (!win) return;
		this.registerDomEvent(
			win,
			"contextmenu",
			(e) => {
				const el = e.target as HTMLElement;
				if (typeof el?.closest !== "function" || !el.closest(".reel-view, .reel-modal, .reel-block")) return;
				if (last.el === el && e.timeStamp - last.at < 400) {
					e.preventDefault();
					e.stopImmediatePropagation();
					return;
				}
				last = { el, at: e.timeStamp };
			},
			{ capture: true }
		);
	}

	async onload(): Promise<void> {
		await this.loadSettings();
		this.listenForKeys(document);
		this.registerEvent(this.app.workspace.on("window-open", (w) => this.listenForKeys(w.doc)));
		// Your quotes in the Clips plugin's Find and cite. Nothing runs until its picker opens.
		this.registerEvent(listenForFind(this));

		this.credentials = new CredentialStore(this);
		this.tmdb = new TmdbClient(this);
		this.library = new Library(this);
		this.notes = new NoteWriter(this);
		this.posters = new PosterStore(this);
		this.upNext = new UpNextService(this);
		this.importer = new Importer(this);
		this.omdb = new OmdbClient(this);
		this.imdbRatings = new ImdbRatings(this);
		this.guides = new GuideFiller(this);
		this.dtdd = new DtddClient(this);
		this.discover = new DiscoverEngine(this);
		this.swatches = new SwatchStore();
		this.people = new PeopleStore(this);
		this.publish = new PublishService(this);
		this.ai = new OpenRouterClient(this);
		this.undo = new UndoService(this);
		this.obsitube = new ObsiTubeLink(this);
		// Steps hold a path, and a path stops meaning anything the moment the
		// note behind it is renamed or deleted.
		this.undo.watch();

		// Sheets are pinned to the bottom of the screen, and a phone keyboard is
		// drawn over that. Without this the passphrase prompt appears behind the
		// keyboard — focused, invisible, and impossible to complete.
		this.register(keyboardInset());
		// And how tall a sheet may be, measured from the layout viewport rather
		// than asked of a viewport unit that may or may not know about the
		// keyboard. See sheetFit().
		this.register(sheetFit());
		// And while a field has focus, pin the sheet to the top so the keys
		// cannot cover what is being typed. See typingLift().
		this.register(typingLift());

		addIcon("reel", REEL_ICON);

		this.registerView(REEL_VIEW, (leaf: WorkspaceLeaf) => new ReelView(leaf, this));

		this.app.workspace.onLayoutReady(() => {
			this.library.load();
			// Cache files written before the filename carried a hash are long
			// enough to break `git add` in a vault under version control, and
			// nothing will ever read them again. Cleared silently on load —
			// a cache file is never worth a notice.
			void this.tmdb.pruneLegacyCache();
			if (this.settings.checkNewEpisodes) void this.checkNewEpisodes();

			/*
			 * After the layout is ready, not during `onload`.
			 *
			 * A modal opened while Obsidian is still assembling its workspace
			 * lands behind it on a phone, and the plugin would appear to have
			 * hung on a screen the user cannot dismiss. This also puts the
			 * dialog after the library load, so nothing races it for the
			 * screen.
			 */
			void showWhatsNewIfUpdated(this);
			// Keep the saved cast photos under their cap, and the folder hidden from the gallery.
			if (this.settings.savePortraits) void this.people.trim();
			// Titles that become watched get their poster saved, when that is the setting.
			const sync = debounce(() => void this.posters.syncWatched(), 3000, true);
			this.registerEvent(this.library.on("changed", sync));
			sync();
			void hideFromGallery(this.app.vault, normalizePath(this.settings.posterFolder));
			// Films you marked quotes in on the phone become viewings here.
			this.obsitube.watch();
			const remember = (leaf: WorkspaceLeaf | null): void => {
				if (leaf?.view instanceof MarkdownView && leaf.view.file) this.lastNote = { view: leaf.view };
			};
			remember(this.app.workspace.getMostRecentLeaf());
			this.registerEvent(this.app.workspace.on("active-leaf-change", remember));
			// Right-click in a note: cite a quote there, or find the selected words among your quotes.
			this.registerEvent(
				this.app.workspace.on("editor-menu", (menu, editor, info) => {
					if (!this.obsitube.hasQuotes()) return;
					const picked = this.quoteQuery(editor);
					menu.addItem((i) =>
						i
							.setTitle(picked ? "Find this quote" : "Insert a quote")
							.setIcon("quote")
							.setSection("insert")
							.onClick(() => new QuotePicker(this, "cite", editor, info.file ?? null, picked).open())
					);
				})
			);
		});

		registerHeaderProcessor(this);
		registerLibraryBlocks(this);
		registerStatsBlock(this);
		registerUpNextBlock(this);
		registerDiaryBlock(this);
		registerCalendarBlock(this);

		this.registerCommands();
		// obsidian://reel?imdb=tt0083658 and friends: how ObsiTube, and any copied link, opens a title here.
		this.registerObsidianProtocolHandler("reel", (params) => void this.openFromLink(params));

		const ribbon = this.addRibbonIcon("reel", "Reel", () => this.openView());
		ribbon.addClass("reel-ribbon");

		this.addSettingTab(new ReelSettingTab(this.app, this));
	}

	onunload(): void {
		this.credentials?.unload();
	}

	/* ------------------------------------------------------------------ */
	/* Content policy                                                      */
	/* ------------------------------------------------------------------ */

	get policy(): ContentPolicy {
		return {
			hideFlags: this.settings.hideFlags as ContentPolicy["hideFlags"],
			maxCertification: this.settings.maxCertification,
			hideUnrated: this.settings.hideUnrated,
		};
	}

	/**
	 * Apply the content policy to any list of titles. Every surface that shows
	 * titles routes through here, so turning a filter on hides consistently
	 * rather than in some views and not others.
	 */
	visible(entries: Entry[]): Entry[] {
		const policy = this.policy;
		if (!policy.hideFlags.length && !policy.maxCertification && !policy.hideUnrated) return entries;
		return entries.filter((e) => policyBreach(e, policy) == null);
	}

	/**
	 * How many of *these* entries the policy hides.
	 *
	 * Takes the list rather than reporting on whatever called `visible()` last:
	 * several surfaces filter on every repaint, so a shared counter meant the
	 * Library could show a number produced by Stats.
	 */
	hiddenCount(entries: Entry[]): number {
		return entries.length - this.visible(entries).length;
	}

	/* ------------------------------------------------------------------ */

	async openView(targetTab = false): Promise<void> {
		// Keys may be unlocked now, so films that waited for them can be added.
		void this.obsitube.sweep();
		const existing = this.app.workspace.getLeavesOfType(REEL_VIEW);
		if (existing.length) {
			// A command that targets a tab has to switch it explicitly;
			// revealing alone would leave you wherever you already were.
			if (targetTab) {
				const view = existing[0].view;
				if (view instanceof ReelView) view.showTab(this.settings.lastTab);
			}
			await this.app.workspace.revealLeaf(existing[0]);
			this.app.workspace.setActiveLeaf(existing[0], { focus: true });
			const view = existing[0].view;
			if (view instanceof ReelView) view.takeFocus();
			return;
		}
		// On a phone the main area is the only sensible place; a sidebar leaf
		// would open in a drawer the user then has to swipe away.
		const leaf = this.app.workspace.getLeaf(true);
		await leaf.setViewState({ type: REEL_VIEW, active: true });
		await this.app.workspace.revealLeaf(leaf);
		this.app.workspace.setActiveLeaf(leaf, { focus: true });
		if (leaf.view instanceof ReelView) window.setTimeout(() => (leaf.view as ReelView).takeFocus(), 300);
	}

	/**
	 * The one way to open a title from a search result, a card, a credit or a
	 * strip. A title in your library opens its own page; anything else opens the
	 * same page from TMDB. Both have the same tabs, so a title looks the same
	 * wherever you reached it.
	 */
	openTitle(
		item: TmdbSearchResult,
		opts: { tab?: string; role?: string; onAdded?: () => void; beforeOpenMine?: () => void } = {}
	): void {
		const isTv = item.media_type === "tv" || (!!item.name && !item.title);
		const own = this.library.byTmdbId(item.id, isTv ? "tv" : "film");
		if (own) {
			opts.beforeOpenMine?.();
			void this.openDetail(own, opts.tab);
			return;
		}
		new TitlePage(this, { ...item, media_type: isTv ? "tv" : "movie" }, opts.onAdded, opts.role, opts.tab).open();
	}

	/** Open a title's detail screen in the Reel view, opening the view if needed. */
	async openDetail(entry: Entry, tab?: string): Promise<void> {
		await this.openView();
		const leaf = this.app.workspace.getLeavesOfType(REEL_VIEW)[0];
		const view = leaf?.view;
		if (view instanceof ReelView) view.openDetail(entry, tab);
	}

	/**
	 * Show a title that was just created, on its Reel screen rather than as a
	 * raw note full of properties. The index learns about a new file a moment
	 * after it exists, so wait for it; if it never shows, fall back to the note.
	 */
	async openAfterCreate(file: TFile): Promise<void> {
		for (let i = 0; i < 30; i++) {
			const entry = this.library.byPath(file.path);
			if (entry) {
				await this.openDetail(entry);
				return;
			}
			await new Promise((r) => window.setTimeout(r, 100));
		}
		await this.app.workspace.getLeaf(false).openFile(file);
	}

	/** The title on the Reel view's page right now, if one is open. */
	activeTitle(): Entry | undefined {
		const view = this.app.workspace.getLeavesOfType(REEL_VIEW)[0]?.view;
		return view instanceof ReelView ? view.currentTitle() : undefined;
	}

	/** Copy the obsidian://reel link that opens this title again, from any app. */
	copyLink(entry: Entry, tab?: string): void {
		const url = reelLinkFor(entry, this.app.vault.getName(), tab);
		void navigator.clipboard.writeText(url).then(
			() => new Notice("Link copied. It opens this title in Reel."),
			() => new Notice("Could not copy the link.")
		);
	}

	/**
	 * Open what an obsidian://reel link asks for (see reelLink.ts). A title in the library opens its page;
	 * one that is not opens TMDB's page for it, ready to add; a name with no match searches the library.
	 */
	async openFromLink(params: Record<string, unknown>): Promise<void> {
		const target = readReelLink(params);
		if (target.kind === "none") {
			await this.openView();
			return;
		}
		if (target.kind === "view") {
			if (target.view === "quotes") {
				if (target.query) await this.openQuotesSearch(target.query);
				else await this.openTab("quotes");
			} else if (target.query) await this.openViewWithSearch(target.query);
			else await this.openTab(target.view);
			return;
		}
		// The library is read after the layout is ready; a link that starts Obsidian arrives before that.
		if (!this.app.workspace.layoutReady) await new Promise<void>((r) => this.app.workspace.onLayoutReady(() => r()));
		const kinds: ("film" | "tv")[] = target.type ? [target.type] : ["film", "tv"];
		let entry: Entry | undefined;
		if (target.tmdb) for (const k of kinds) entry ??= this.library.byTmdbId(target.tmdb, k);
		if (!entry && target.imdb) entry = this.library.all().find((e) => e.imdbId?.toLowerCase() === target.imdb);
		if (!entry && target.title) {
			const hits = this.library
				.all()
				.filter((e) => (!target.type || e.type === target.type) && sameFilm({ title: target.title ?? "", year: target.year }, { tmdbId: 0, title: e.title, year: e.year ?? e.firstAirYear }));
			if (hits.length === 1) entry = hits[0];
		}
		if (entry) {
			await this.openDetail(entry, target.tab);
			return;
		}
		// Not in the library, but the phone has its quotes: show those, which is what the link asked for.
		if (target.tab === "quotes") {
			const want = { tmdbId: target.tmdb ?? 0, title: target.title ?? "", year: target.year, imdbId: target.imdb };
			const film = target.type !== "tv" ? this.obsitube.notes().find((n) => sameFilm(n.movie, want)) : undefined;
			const show =
				!film && target.type !== "film"
					? this.obsitube.episodes().find((n) => (want.tmdbId && n.episode.tmdbTvId === want.tmdbId) || (want.imdbId && n.episode.imdbId === want.imdbId) || (!!want.title && sameFilm({ title: n.episode.title }, { tmdbId: 0, title: want.title })))
					: undefined;
			const name = film?.movie.title ?? show?.episode.title;
			if (name) {
				await this.openQuotesSearch(`film:"${name}"`);
				return;
			}
		}
		// Not in the library. TMDB's own page for it, when the key can be read without asking.
		try {
			let found: { id: number; media_type: "movie" | "tv" } | null = null;
			if (target.tmdb) found = { id: target.tmdb, media_type: target.type === "tv" ? "tv" : "movie" };
			else if (target.imdb) found = await this.tmdb.findByImdb(target.imdb);
			if (found) {
				await this.openView();
				this.openTitle({ id: found.id, media_type: found.media_type } as TmdbSearchResult, { tab: target.tab });
				return;
			}
		} catch (e) {
			if (!(e instanceof MissingKeyError)) reportFailure(e, { context: "Could not look that title up" });
		}
		if (target.title) {
			await this.openViewWithSearch(target.title);
			new Notice(`${target.title} is not in your library yet.`);
		} else {
			await this.openView();
			new Notice("That title is not in your library yet.");
		}
	}

	/** The words selected in a note, when they look like a line to search for (one short line). */
	private quoteQuery(editor: Editor): string {
		const sel = editor.getSelection().trim();
		return sel && sel.length <= 160 && !sel.includes("\n") ? sel.replace(/^[>\s"\u201C]+|["\u201D\s]+$/g, "") : "";
	}

	/**
	 * How to show the quotes of the film this note is about: a film or series note in the library opens its
	 * page at the quotes; an ObsiTube note opens its film's page, or the Quotes screen on that film when the
	 * film is not in the library. Null when the note is about no film with quotes.
	 */
	private quotesTargetFor(file: TFile): (() => Promise<void>) | null {
		const entry = this.library.byPath(file.path);
		if (entry && this.obsitube.quoteCount(entry) > 0) return () => this.openDetail(entry, "quotes");
		// Only this note's own properties are read: the palette asks on every open.
		const fm = this.app.metadataCache.getFileCache(file)?.frontmatter as Record<string, unknown> | undefined;
		const movie = fm ? readObsiMovie(fm) : null;
		if (movie) {
			const film =
				(movie.tmdbId ? this.library.byTmdbId(movie.tmdbId, "film") : undefined) ??
				this.library.films().find((e) => sameFilm(movie, { tmdbId: e.tmdbId, title: e.title, year: e.year, imdbId: e.imdbId }));
			if (film) return () => this.openDetail(film, "quotes");
			return () => this.openQuotesSearch(`film:"${movie.title}"`);
		}
		const ep = fm ? readObsiEpisode(fm) : null;
		if (ep) return () => this.openQuotesSearch(`film:"${ep.title}"`);
		return null;
	}

	/** The Quotes screen with a search in its box. */
	async openQuotesSearch(query: string): Promise<void> {
		await this.openTab("quotes");
		this.app.workspace.getLeavesOfType(REEL_VIEW).forEach((l) => l.view instanceof ReelView && l.view.searchQuotes(query));
	}

	/** Open the Reel view on a named tab. */
	async openTab(tab: string): Promise<void> {
		await this.openView();
		const leaf = this.app.workspace.getLeavesOfType(REEL_VIEW)[0];
		const view = leaf?.view;
		if (view instanceof ReelView) view.showTab(tab);
	}

	/** Open the Library showing one status — used by the stats tiles. */
	async openLibraryWithStatus(status: string | null, from?: string): Promise<void> {
		await this.openView();
		const leaf = this.app.workspace.getLeavesOfType(REEL_VIEW)[0];
		const view = leaf?.view;
		if (view instanceof ReelView) view.filterByStatus(status, from);
	}

	/** Open the Library filtered by a term — used by cast and genre taps. */
	async openViewWithSearch(query: string, from?: string): Promise<void> {
		await this.openView();
		const leaf = this.app.workspace.getLeavesOfType(REEL_VIEW)[0];
		const view = leaf?.view;
		if (view instanceof ReelView) view.searchFor(query, from);
	}

	/**
	 * Find, confirm, then remove. Lives here rather than in either caller so
	 * the command and the settings button cannot drift apart — a confirmation
	 * added to one and not the other is worse than none, because the missing
	 * one is the surprise.
	 */
	async prunePosters(): Promise<void> {
		// A backfill in flight is writing posters this would judge unreferenced,
		// because the frontmatter that will point at them is not written yet.
		if (this.posters.busy) {
			new Notice("Reel: posters are still downloading. Try again when they finish.");
			return;
		}
		const orphans = this.posters.findOrphans();
		if (!orphans.length) {
			new Notice("Reel: no orphaned posters.");
			return;
		}
		const ok = await confirm(this.app, {
			title: "Remove unused posters",
			body: `${orphans.length} cached poster${orphans.length === 1 ? "" : "s"} ${
				orphans.length === 1 ? "is" : "are"
			} no longer used by any note. They move to the system trash, so this can be undone.`,
			confirmText: `Move ${orphans.length} to trash`,
			danger: true,
		});
		if (!ok) return;

		const n = await this.posters.removeOrphans(orphans);
		new Notice(`Reel: moved ${n} poster${n === 1 ? "" : "s"} to the trash.`);
	}

	/** Set while the whole-library enrichment runs, so a second call stops it. */
	private enriching = false;
	private cancelEnrich = false;

	/**
	 * The guided flow, or one you saved.
	 *
	 * Gated on the same two things a search is: without a key there is nothing
	 * to recommend from, and offline the whole thing is a spinner that ends in
	 * an error.
	 */
	openRecipe(saved?: Recipe): void {
		if (!this.credentials.hasStoredKey && this.settings.keyMode !== "session") {
			new Notice("Reel: add a TMDB key in Settings → Reel first.", 6000);
			return;
		}
		if (offline()) {
			new Notice("Reel: finding new things needs a connection. Your library still works.", 7000);
			return;
		}
		new RecipeSheet(this, saved).open();
	}

	/**
	 * Where the images live, whether the gallery can see them, and whether they
	 * share a folder with Obsidian's attachments. Also re-stamps `.nomedia`:
	 * it used to be written only when a new image was saved, so a folder that
	 * already existed was never checked.
	 */
	async imageStorageReport(): Promise<string> {
		const vault = this.app.vault;
		const folder = normalizePath(this.settings.posterFolder);
		await hideFromGallery(vault, folder);
		let hidden = false;
		try {
			hidden = await vault.adapter.exists(normalizePath(`${folder}/.nomedia`));
		} catch {
			/* unknown */
		}
		const attach = String(
			(vault as unknown as { getConfig?: (k: string) => unknown }).getConfig?.("attachmentFolderPath") ?? ""
		).replace(/^\.?\//, "");
		const clash = attach && attach !== "/" && (folder === normalizePath(attach) || folder.startsWith(normalizePath(attach) + "/"));
		const stats = this.people.cacheStats();
		const kb = Math.round(stats.bytes / 1024);
		return [
			`Images live in ${folder}, not your attachments folder${clash ? ". That folder is inside it, so pick another" : ""}.`,
			hidden ? "Hidden from the phone gallery." : "NOT hidden from the gallery: could not write .nomedia.",
			`${stats.count} cast photos saved (${kb} KB).`,
		].join(" ");
	}

	/** One box for the library and TMDB. See OmniSearch. */
	openOmni(query = "", scope: OmniScope = "all", similar?: { id: number; type: "movie" | "tv"; title: string }): void {
		new OmniSearch(this.app, this, query, scope, undefined, similar).open();
	}

	openSearch(opts: { watchlist?: boolean; query?: string } = {}): void {
		if (!this.credentials.hasStoredKey && this.settings.keyMode !== "session") {
			new Notice("Reel: add a TMDB key in Settings → Reel first.", 6000);
			return;
		}
		// Checked before opening, not after failing. Searching TMDB is the one
		// thing in Reel that genuinely cannot work offline, and a modal that
		// opens, spins, then errors is a worse way to learn that than a
		// sentence saying so.
		if (offline()) {
			new Notice(
				"Reel: you're offline. Searching TMDB needs a connection. Everything already in your library still works.",
				7000
			);
			return;
		}
		new SearchModal(this.app, this, opts).open();
	}

	private currentEntry() {
		const file = this.app.workspace.getActiveFile();
		return file ? this.library.byPath(file.path) : undefined;
	}

	private withEntry(checking: boolean, fn: (entry: Entry, file: TFile) => void, needTv = false): boolean {
		const entry = this.currentEntry();
		if (!entry) return false;
		if (needTv && entry.type !== "tv") return false;
		if (!checking) {
			const file = this.app.vault.getAbstractFileByPath(entry.path);
			if (file instanceof TFile) fn(entry, file);
		}
		return true;
	}

	/** Occasional actions, run from Settings rather than the command palette. */
	readonly tools: Command[] = [];

	private registerCommands(): void {
		// The palette holds only what you do often. Upkeep goes in `tools`,
		// which Settings lists as buttons.
		this.addCommand({ id: "open-view", name: "Open library", icon: "reel", callback: () => void this.openView() });

		// Reopenable on purpose. The dialog shows once per update, and "what was
		// that thing it said?" is a question with an answer.
		this.tools.push({
			id: "whats-new",
			name: "Show what's new",
			icon: "reel",
			callback: () => showChangelog(this),
		});

		// Named after what it would actually do, so the palette tells you
		// whether pressing it is safe before you press it.
		this.addCommand({
			id: "undo",
			name: "Undo the last change",
			checkCallback: (checking) => {
				const last = this.undo.last;
				if (!last) return false;
				if (!checking) void this.undo.undo();
				return true;
			},
		});

		// The Retry button on a failure notice, for a keyboard: a notice cannot be reached with keys.
		this.addCommand({
			id: "retry",
			name: "Retry what just failed",
			checkCallback: (checking) => {
				const retry = pendingRetry();
				if (!retry) return false;
				if (!checking) retry();
				return true;
			},
		});

		this.addCommand({
			id: "find-something",
			name: "Find something to watch",
			icon: "compass",
			callback: () => this.openRecipe(),
		});

		this.addCommand({ id: "search-all", name: "Search everything", icon: "search", callback: () => this.openOmni() });
		// Only offered once there are quotes: a command for an empty screen is noise in the palette.
		this.addCommand({
			id: "open-quotes",
			name: "Open all quotes",
			icon: "quote",
			checkCallback: (checking) => {
				if (!this.obsitube.hasQuotes()) return false;
				if (!checking) void this.openTab("quotes");
				return true;
			},
		});
		this.addCommand({
			id: "insert-quote",
			name: "Insert a quote",
			icon: "quote",
			editorCheckCallback: (checking, editor, ctx) => {
				if (!this.obsitube.hasQuotes()) return false;
				if (!checking) new QuotePicker(this, "cite", editor, ctx.file ?? null, this.quoteQuery(editor)).open();
				return true;
			},
		});
		this.addCommand({
			id: "find-quote",
			name: "Find a quote",
			icon: "quote",
			checkCallback: (checking) => {
				if (!this.obsitube.hasQuotes()) return false;
				if (!checking) new QuotePicker(this, "find", null, null).open();
				return true;
			},
		});
		this.addCommand({
			id: "film-quotes",
			name: "Show this film's quotes",
			icon: "quote",
			checkCallback: (checking) => {
				const file = this.app.workspace.getActiveFile();
				if (!file) return false;
				const target = this.quotesTargetFor(file);
				if (!target) return false;
				if (!checking) void target();
				return true;
			},
		});
		this.addCommand({
			id: "copy-link",
			name: "Copy link to this title",
			icon: "link",
			checkCallback: (checking) => {
				const file = this.app.workspace.getActiveFile();
				const entry = this.activeTitle() ?? (file ? this.library.byPath(file.path) : undefined);
				if (!entry) return false;
				if (!checking) this.copyLink(entry);
				return true;
			},
		});
		this.addCommand({ id: "log", name: "Log a film or series", icon: "reel", callback: () => this.openSearch() });


		/*
		 * What the layout thinks it is, on the device it is running on.
		 *
		 * Two layout bugs have been reported from a phone, and neither
		 * reproduced in the harness — so the harness and that phone disagree
		 * about something, and no amount of guessing from here will say what.
		 * This reports the measured pane width, the classes that came out of
		 * it, and what the platform flags claim, which is the whole input to
		 * every layout decision Reel makes.
		 *
		 * No vault contents, no key, nothing but geometry.
		 */

		/*
		 * Capture when the keyboard appears, rather than on a countdown.
		 *
		 * The countdown was the wrong shape twice over. Obsidian draws its notice
		 * across the top of the screen, covering the very header action you have to
		 * tap to open search — and making it `pointer-events: none` so taps could
		 * pass through also made it impossible to dismiss. The tool obstructed the
		 * action it was asking for, then refused to go away.
		 *
		 * The keyboard is the signal, so wait for the keyboard. `visualViewport`
		 * shrinks when it opens; that fires, the layout is given a moment to
		 * settle, and the snapshot is taken with no timer and nothing on screen.
		 */
		/*
		 * Ten seconds of silence, then a capture.
		 *
		 * The countdown used to tick in a Notice, which Obsidian draws across the
		 * top of the screen — directly over the header action you have to tap. The
		 * message describing the task was obstructing the task.
		 *
		 * So the notice says one thing, briefly, and gets out of the way. Nothing
		 * is on screen while the shot is set up, which is the point: a diagnostic
		 * that alters the screen it is measuring is measuring the wrong screen.
		 */
		this.tools.push({
			id: "copy-ui-snapshot-delayed",
			name: "Copy UI snapshot after 10 seconds",
			callback: () => {
				new Notice("Snapshot in 10s.", 1500);
				const timer = window.setTimeout(() => {
					void uiSnapshot().then((text) =>
						navigator.clipboard
							.writeText(text)
							.then(() => new Notice(`Snapshot copied (${text.length.toLocaleString()} characters).`, 5000))
							.catch(() => void this.writeSnapshotFile(text))
					);
				}, 10000);
				this.register(() => window.clearTimeout(timer));
			},
		});


		this.tools.push({
			id: "copy-layout-diagnostics",
			name: "Copy layout diagnostics",
			checkCallback: (checking) => {
				const view = this.app.workspace.getLeavesOfType(REEL_VIEW)[0]?.view;
				if (!(view instanceof ReelView)) return false;
				if (!checking) {
					const text = view.diagnostics();
					void navigator.clipboard
						.writeText(text)
						.then(() => new Notice("Layout diagnostics copied."))
						// A clipboard that refuses is not a reason to lose the
						// answer — show it instead, so it can still be read.
						.catch(() => new Notice(text, 15000));
				}
				return true;
			},
		});

		this.addCommand({ id: "add-watchlist", name: "Add to watchlist", callback: () => this.openSearch({ watchlist: true }) });

		this.addCommand({
			id: "log-current",
			name: "Log the film or series in this note",
			checkCallback: (checking) =>
				this.withEntry(checking, (entry, file) => new LogSheet(this.app, this, { file, entry }).open()),
		});

		this.addCommand({
			id: "mark-next-episode",
			name: "Mark next episode watched",
			checkCallback: (checking) => {
				const entry = this.currentEntry();
				if (!entry || entry.type !== "tv") return false;
				const next = this.upNext.nextFor(entry);
				if (!next) return false;
				if (!checking) {
					const file = this.app.vault.getAbstractFileByPath(entry.path);
					if (file instanceof TFile) {
						void this.notes
							.markEpisode(file, next.season, next.episode, todayISO())
							.then(() => this.undo.offer(`${entry.title} S${next.season} E${next.episode} watched`))
							.catch((e) => new Notice(`Reel: ${redact(e)}`));
					}
				}
				return true;
			},
		});








		this.tools.push({
			id: "backfill-headshots",
			name: "Download missing headshots",
			callback: async () => {
				try {
					const n = await this.people.backfill();
					if (n < 0) {
						new Notice("Reel: stopping after the current headshot.");
						return;
					}
					new Notice(
						n
							? `Reel: cached ${n} headshot${n === 1 ? "" : "s"}.`
							: "Reel: nothing to fetch. Add or refresh a title first so its note has cast ids."
					);
				} catch (e) {
					new Notice(`Reel: ${redact(e)}`);
				}
			},
		});


		this.tools.push({
			id: "import-legacy",
			name: "Import notes from another tracker",
			callback: async () => {
				try {
					// Rewriting frontmatter across the vault on a single command,
					// with the rating scale decided silently, was too much to do
					// without asking.
					const plan = this.importer.preview();
					if (!plan.scanned) {
						new Notice("Reel: found no notes to convert.");
						return;
					}
					const ok = await confirm(this.app, {
						title: "Import notes from another tracker",
						body:
							`${plan.scanned} note${plan.scanned === 1 ? "" : "s"} will be converted in place. ` +
							(plan.scaleHalved
								? "Ratings look like they are out of 10, so they will be halved."
								: "Ratings look like they are already out of 5, so they will be kept as they are.") +
							" Only frontmatter is rewritten.",
						confirmText: `Convert ${plan.scanned}`,
					});
					if (!ok) return;

					// Reuse the scan the preview already did.
					const report = await this.importer.run(plan);
					const scale = report.scaleHalved
						? " Ratings were treated as out of 10 and halved."
						: " Ratings were treated as already out of 5.";
					new Notice(
						`Reel: converted ${report.converted} of ${report.scanned} notes.${scale}` +
							(report.skipped ? ` ${report.skipped} skipped.` : ""),
						12000
					);
					if (report.errors.length) console.warn("Reel: import issues —", report.errors);
				} catch (e) {
					new Notice(`Reel: ${redact(e)}`);
				}
			},
		});


		this.tools.push({
			id: "enrich-all",
			name: "Fetch ratings and content notes for the whole library",
			callback: async () => {
				const rows = this.library.all().filter((e) => e.imdbRating == null || !e.contentTopics.length);
				if (!rows.length) {
					new Notice("Reel: everything is already enriched.");
					return;
				}
				// Same shape as the poster backfill: minutes of work behind a
				// frozen notice. It gets the same treatment — a running count
				// and a second invocation that calls it off.
				if (this.enriching) {
					this.cancelEnrich = true;
					new Notice("Reel: stopping after the current title.");
					return;
				}
				this.enriching = true;
				this.cancelEnrich = false;

				const notice = new Notice("", 0);
				let done = 0;
				try {
					for (const [i, entry] of rows.entries()) {
						if (this.cancelEnrich) break;
						notice.setMessage(
							`Reel: enriching ${i + 1} of ${rows.length}… (press Run again to stop)`
						);
						const file = this.app.vault.getAbstractFileByPath(entry.path);
						if (!(file instanceof TFile)) continue;
						try {
							await this.notes.enrich(file, {
								title: entry.title,
								year: entry.year ?? entry.firstAirYear,
								imdbId: entry.imdbId,
							});
							done++;
						} catch (e) {
							console.warn("Reel: enrich skipped", entry.title, redact(e));
						}
						// Both services are free tiers; pace accordingly.
						await new Promise((r) => window.setTimeout(r, 350));
					}
				} finally {
					this.enriching = false;
					this.cancelEnrich = false;
					notice.hide();
				}
				new Notice(`Reel: enriched ${done} of ${rows.length}.`);
			},
		});

		this.tools.push({
			id: "create-bases",
			name: "Create starter Bases views",
			callback: async () => {
				const folder = `${this.settings.filmFolder}/Bases`;
				try {
					await this.notes.ensureFolder(folder);
					let written = 0;
					for (const base of STARTER_BASES) {
						const path = `${folder}/${base.name}`;
						// Never overwrite — these are meant to be edited, and
						// clobbering a view you tuned would be worse than
						// skipping one that already exists.
						if (this.app.vault.getAbstractFileByPath(path)) continue;
						await this.app.vault.create(path, base.content);
						written++;
					}
					new Notice(
						written
							? `Reel: created ${written} Bases view${written === 1 ? "" : "s"} in ${folder}.`
							: "Reel: those Bases views already exist. Nothing was changed."
					);
				} catch (e) {
					new Notice(`Reel: ${redact(e)}`);
				}
			},
		});

		this.tools.push({
			id: "lock-key",
			name: "Lock the API keys",
			checkCallback: (checking) => {
				if (!this.credentials.isUnlocked) return false;
				if (!checking) {
					this.credentials.lock();
					new Notice("Reel: keys locked.");
				}
				return true;
			},
		});

		this.tools.push({
			id: "rebuild-index",
			name: "Rebuild the library index",
			callback: () => {
				this.library.rebuild();
				new Notice(`Reel: indexed ${this.library.size} titles.`);
			},
		});
	}

	/* ------------------------------------------------------------------ */

	private async checkNewEpisodes(): Promise<void> {
		// Stored in plugin data, not localStorage. localStorage is app-wide, so
		// three vaults would share one "already checked today" flag and only
		// the first to open would ever refresh — a real bug, not just a
		// review-guideline preference.
		if (this.settings.lastEpisodeCheck === todayISO()) return;

		const returning = this.library.shows().filter((s) => s.showStatus === "Returning Series" && s.status !== "dropped");
		if (!returning.length) {
			await this.markEpisodeCheckDone();
			return;
		}

		// Silent by design: no key, no check, no nag.
		if (!this.credentials.isUnlocked && this.settings.keyMode !== "plain") return;

		for (const show of returning) {
			try {
				await this.notes.refreshMetadata(show);
			} catch (e) {
				if (e instanceof MissingKeyError) return;
				console.warn("Reel: episode check skipped", show.title, redact(e));
			}
			await new Promise((r) => window.setTimeout(r, 400));
		}
		await this.markEpisodeCheckDone();
	}

	private async markEpisodeCheckDone(): Promise<void> {
		this.settings.lastEpisodeCheck = todayISO();
		await this.saveSettings();
	}

	/* ------------------------------------------------------------------ */

	/**
	 * True once settings have been read *successfully*. Nothing may be written
	 * before that, because writing what we failed to read destroys it.
	 */
	private settingsLoaded = false;
	/**
	 * The stored object exactly as it was on disk.
	 *
	 * Kept so a save re-emits fields this version does not know about. Rolling
	 * back to an older Reel should not silently strip whatever a newer one
	 * added — an unknown key is somebody's data, not litter.
	 */
	private storedRaw: Record<string, unknown> = {};

	/**
	 * Last resort for the snapshot: write it into the vault.
	 *
	 * Obsidian mobile does not always grant clipboard access, and a diagnostic
	 * that cannot leave the phone is no diagnostic at all.
	 */
	private async writeSnapshotFile(text: string): Promise<void> {
		const path = "Reel UI snapshot.md";
		try {
			const existing = this.app.vault.getAbstractFileByPath(path);
			const body = `\`\`\`\n${text}\n\`\`\`\n`;
			if (existing instanceof TFile) await this.app.vault.modify(existing, body);
			else await this.app.vault.create(path, body);
			new Notice(`Clipboard unavailable. Snapshot saved to "${path}".`, 8000);
		} catch (e) {
			new Notice(`Reel: could not save the snapshot. ${redact(e)}`, 8000);
		}
	}

	/** Where Obsidian keeps this plugin's `data.json`. */
	private dataPath(): string {
		return `${this.app.vault.configDir}/plugins/${this.manifest.id}/data.json`;
	}

	/**
	 * Read settings, and refuse to guess when the read fails.
	 *
	 * `loadData()` returns null for two unrelated reasons: there is no file
	 * yet, and the file could not be read or parsed. The old code treated both
	 * as "fresh install" and fell back to defaults — where `keyBlob` is null.
	 * Since `saveSettings()` runs on ordinary actions (switching tabs writes
	 * `lastTab`), the first tap after a bad read wrote null over the encrypted
	 * keys. That is almost certainly the update that "forgot my APIs", and it
	 * was unrecoverable.
	 *
	 * The file's *existence* is what separates the two cases, and the adapter
	 * can answer that even when parsing cannot.
	 */
	async loadSettings(): Promise<void> {
		let stored: Partial<ReelSettings> | null = null;
		let read = false;
		try {
			stored = (await this.loadData()) as Partial<ReelSettings> | null;
			read = true;
		} catch (e) {
			console.error("Reel: settings could not be read", e);
		}

		if (!canPersist({ read, stored, fileExists: await this.dataFileExists() })) {
			// A file is there and we could not make sense of it. Run on
			// defaults so the plugin still works, but never persist them.
			this.settingsLoaded = false;
			this.settings = Object.assign({}, DEFAULT_SETTINGS);
			console.error("Reel: settings file exists but could not be parsed — saving is disabled to protect it.");
			new Notice(
				"Reel: your settings file could not be read, so saving is switched off to avoid overwriting it. " +
					"Your API keys are still in data.json. Reload Obsidian; if this repeats, that file needs a look.",
				0
			);
			return;
		}

		this.storedRaw = (stored ?? {}) as Record<string, unknown>;
		this.settings = Object.assign({}, DEFAULT_SETTINGS, stored ?? {});
		this.settingsLoaded = true;
	}

	private async dataFileExists(): Promise<boolean> {
		try {
			return await this.app.vault.adapter.exists(this.dataPath());
		} catch {
			// If we cannot even ask, assume it is there. Declining to save is
			// recoverable; overwriting an encrypted key blob is not.
			return true;
		}
	}

	/**
	 * Persist settings.
	 *
	 * `clearingKeys` is how a caller says it means to remove the stored
	 * credentials — switching to session-only storage, or "forget my keys".
	 * Without it, a save that would blank a credential that previously had a
	 * value is treated as a bug and the old value is kept.
	 *
	 * The asymmetry is deliberate. Every other field here is a preference worth
	 * seconds; `keyBlob` is an encrypted secret typed once, with no recovery.
	 * Refusing a legitimate clear costs one more tap. Writing an accidental one
	 * costs the key.
	 */
	async saveSettings(opts: { clearingKeys?: boolean } = {}): Promise<void> {
		if (!this.settingsLoaded) {
			console.warn("Reel: refusing to save settings — they were never read successfully.");
			return;
		}

		const merged = mergeForSave(
			this.settings as unknown as Record<string, unknown>,
			this.storedRaw,
			opts.clearingKeys
		);
		if (!opts.clearingKeys && merged.keyBlob !== this.settings.keyBlob) {
			console.warn("Reel: a save would have cleared the encrypted keys; kept the stored value.");
		}
		await this.saveData(merged);
		this.storedRaw = merged;
		// Keep the in-memory copy consistent with what is now on disk.
		this.settings.keyBlob = merged.keyBlob as ReelSettings["keyBlob"];
		this.settings.keysPlain = merged.keysPlain as ReelSettings["keysPlain"];
	}
}
