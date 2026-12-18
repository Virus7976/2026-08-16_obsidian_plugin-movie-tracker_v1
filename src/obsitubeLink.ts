/**
 * The link to ObsiTube, the phone app that marks quotes while a movie plays.
 *
 * Two jobs. The film's page asks `quotesFor` for the quotes saved in it. And
 * when an ObsiTube note arrives or changes, `sweep` adds that day to the
 * film's watch history, if "Log films from ObsiTube" is on.
 *
 * A film not yet in the library is added as watched, but only when the TMDB
 * key can be read without a prompt. A passphrase box that opens on its own,
 * because a phone synced a note, would be a surprise. Such a film waits for
 * the next sweep after the keys are unlocked.
 */

import { TFile, debounce } from "obsidian";
import type ReelPlugin from "./main";
import type { Entry } from "./types";
import { type ObsiMovie, type ObsiQuote, isObsiMovie, needsViewing, parseQuotes, readObsiMovie, sameFilm, viewingKey } from "./obsitube";

export interface QuoteNote {
	file: TFile;
	movie: ObsiMovie;
	quotes: ObsiQuote[];
}

export class ObsiTubeLink {
	private running = false;
	private again = false;

	constructor(private plugin: ReelPlugin) {}

	/** Start listening. Call once the layout is ready. */
	watch(): void {
		const soon = debounce(() => void this.sweep(), 2000, true);
		this.plugin.registerEvent(
			this.plugin.app.metadataCache.on("changed", (file) => {
				if (isObsiMovie(this.plugin.app.metadataCache.getFileCache(file)?.frontmatter)) soon();
			})
		);
		soon();
	}

	/** Every ObsiTube note in the vault, with what its frontmatter says. */
	notes(): { file: TFile; movie: ObsiMovie }[] {
		const out: { file: TFile; movie: ObsiMovie }[] = [];
		for (const file of this.plugin.app.vault.getMarkdownFiles()) {
			const fm = this.plugin.app.metadataCache.getFileCache(file)?.frontmatter;
			if (!isObsiMovie(fm)) continue;
			const movie = readObsiMovie(fm as Record<string, unknown>);
			if (movie) out.push({ file, movie });
		}
		return out;
	}

	/** The ObsiTube notes for this film, newest viewing first, with their quotes. */
	async quotesFor(entry: Entry): Promise<QuoteNote[]> {
		if (entry.type !== "film") return [];
		const film = { tmdbId: entry.tmdbId, title: entry.title, year: entry.year };
		const found = this.notes().filter((n) => sameFilm(n.movie, film));
		const out: QuoteNote[] = [];
		for (const n of found) {
			const quotes = parseQuotes(await this.plugin.app.vault.cachedRead(n.file));
			if (quotes.length) out.push({ ...n, quotes });
		}
		return out.sort((a, b) => (b.movie.watched ?? "").localeCompare(a.movie.watched ?? ""));
	}

	/** Log the days ObsiTube saw. Safe to call any time: each day is logged once. */
	async sweep(): Promise<void> {
		if (!this.plugin.settings.obsitubeLog) return;
		if (this.running) {
			this.again = true;
			return;
		}
		this.running = true;
		try {
			do {
				this.again = false;
				for (const n of this.notes()) await this.logOne(n.movie);
			} while (this.again);
		} finally {
			this.running = false;
		}
	}

	private async logOne(m: ObsiMovie): Promise<void> {
		if (!m.watched) return;
		const key = viewingKey(m);
		const done = this.plugin.settings.obsitubeLogged;
		if (done.includes(key)) return;

		const entry =
			(m.tmdbId ? this.plugin.library.byTmdbId(m.tmdbId, "film") : undefined) ??
			this.plugin.library.films().find((e) => sameFilm(m, { tmdbId: e.tmdbId, title: e.title, year: e.year }));

		try {
			if (entry) {
				const file = this.plugin.app.vault.getAbstractFileByPath(entry.path);
				if (!(file instanceof TFile)) return;
				const fm = this.plugin.app.metadataCache.getFileCache(file)?.frontmatter;
				if (needsViewing(fm?.watched, m.watched, done, key)) await this.plugin.notes.logFilm(file, { date: m.watched });
			} else {
				// Not in the library yet. Needs the TMDB number and a key nobody has to type.
				if (!m.tmdbId || !this.plugin.credentials.readyWithoutAsking) return;
				await this.plugin.notes.createFromResult({ id: m.tmdbId, media_type: "movie" }, { date: m.watched });
			}
		} catch {
			// Offline, or TMDB said no. The next sweep tries again.
			return;
		}
		this.plugin.settings.obsitubeLogged = [...done, key].slice(-500);
		await this.plugin.saveSettings();
	}
}
