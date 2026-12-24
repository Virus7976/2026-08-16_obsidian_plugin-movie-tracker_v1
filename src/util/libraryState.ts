/**
 * Where a title stands in your library, in one short line.
 *
 * Search rows used to say only "In library", or the raw status word
 * ("watchlist", "completed"). Neither answers the question you have while
 * searching: have I seen this, when, and how far am I. This does, in words a
 * phone row has room for.
 */

import { hasBeenWatched } from "./status";
import { prettyDate } from "./dates";

export interface StateLike {
	type: string;
	status: string;
	seen?: boolean;
	watched: { date: string }[];
	seasons?: { watched?: string }[];
	totalEpisodes?: number;
	lastWatched?: { season: number; episode: number; date: string };
}

const WORDS: Record<string, string> = {
	watchlist: "On watchlist",
	abandoned: "Abandoned",
	completed: "Completed",
	paused: "Paused",
	dropped: "Dropped",
	watching: "Watching",
	watched: "Watched",
};

/** "Watched 3 Nov 2025", "Watched 3x, last 3 Nov 2025", "Watching, at S2 E5", "On watchlist". */
export function libraryState(e: StateLike): string {
	if (e.status === "watchlist") return hasBeenWatched({ ...e, status: "" }) ? "Seen, on watchlist again" : "On watchlist";
	if (e.type === "tv") {
		const at = e.lastWatched ? `S${e.lastWatched.season} E${e.lastWatched.episode}` : "";
		if (e.status === "watching" && at) return `Watching, at ${at}`;
		if ((e.status === "paused" || e.status === "dropped") && at) return `${WORDS[e.status]} at ${at}`;
		return WORDS[e.status] ?? (e.status ? e.status[0].toUpperCase() + e.status.slice(1) : "In library");
	}
	if (e.status === "abandoned") return "Abandoned";
	const n = e.watched.length;
	const last = n ? prettyDate(e.watched[n - 1].date) : "";
	if (n > 1) return `Watched ${n}x, last ${last}`;
	if (n === 1) return `Watched ${last}`;
	return WORDS[e.status] ?? "In library";
}
