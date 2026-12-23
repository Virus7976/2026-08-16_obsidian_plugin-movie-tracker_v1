/**
 * obsidian://reel, the link other apps open Reel with.
 *
 * ObsiTube's movie screens offer "Open in Reel" with it, and a copied link from a film's page opens that
 * film again. Every part is optional, and the first one that finds something wins:
 *
 *     obsidian://reel?imdb=tt0083658                      a film or series by its IMDb id
 *     obsidian://reel?tmdb=78&type=movie                  by TMDB number (type: movie or tv; movie if left out)
 *     obsidian://reel?title=Blade%20Runner&year=1982      by name, when there is no id
 *     obsidian://reel?imdb=tt0083658&tab=quotes           and land on its quotes (or a page tab: cast, content...)
 *     obsidian://reel?view=quotes&q=tears                 a screen of Reel (library, quotes, diary...), searched
 *
 * Obsidian adds `vault=<name>` to pick the vault; Reel never needs it.
 */

export type ReelLinkTarget =
	| { kind: "title"; tmdb?: number; imdb?: string; type?: "film" | "tv"; title?: string; year?: number; tab?: string }
	| { kind: "view"; view: string; query?: string }
	| { kind: "none" };

function str(v: unknown): string {
	return typeof v === "string" ? v.trim() : "";
}

/** What a link's parameters ask for. Never throws: a link with nothing usable is { kind: "none" }. */
export function readReelLink(params: Record<string, unknown>): ReelLinkTarget {
	const tmdb = Number(str(params.tmdb) || str(params.tmdb_id) || str(params.id));
	const imdbRaw = (str(params.imdb) || str(params.imdb_id)).toLowerCase();
	const imdb = /^tt\d+$/.test(imdbRaw) ? imdbRaw : undefined;
	const t = str(params.type).toLowerCase();
	const type = t === "tv" || t === "series" || t === "show" ? "tv" : t === "movie" || t === "film" ? "film" : undefined;
	const title = str(params.title);
	const yearN = Number(str(params.year));
	const year = Number.isInteger(yearN) && yearN > 1800 && yearN < 3000 ? yearN : undefined;
	const tab = str(params.tab).toLowerCase() || undefined;
	if ((Number.isInteger(tmdb) && tmdb > 0) || imdb || title) {
		return {
			kind: "title",
			...(Number.isInteger(tmdb) && tmdb > 0 ? { tmdb } : {}),
			...(imdb ? { imdb } : {}),
			...(type ? { type } : {}),
			...(title ? { title } : {}),
			...(year ? { year } : {}),
			...(tab ? { tab } : {}),
		};
	}
	const view = str(params.view).toLowerCase();
	const query = str(params.q) || str(params.query);
	if (view || query) return { kind: "view", view: view || "library", ...(query ? { query } : {}) };
	return { kind: "none" };
}

/** The link that opens this title in Reel, in this vault. The IMDb id travels too, so it survives a TMDB miss. */
export function reelLinkFor(
	entry: { type: "film" | "tv"; tmdbId: number; imdbId?: string; title: string; year?: number },
	vault: string,
	tab?: string
): string {
	const p = new URLSearchParams();
	if (vault) p.set("vault", vault);
	if (entry.tmdbId) {
		p.set("tmdb", String(entry.tmdbId));
		p.set("type", entry.type === "tv" ? "tv" : "movie");
	}
	if (entry.imdbId) p.set("imdb", entry.imdbId);
	if (!entry.tmdbId && !entry.imdbId) {
		p.set("title", entry.title);
		if (entry.year) p.set("year", String(entry.year));
	}
	if (tab) p.set("tab", tab);
	return `obsidian://reel?${p.toString().replace(/\+/g, "%20")}`;
}
