/** The one-line library state shown on search rows. */

import { libraryState } from "../src/util/libraryState";

let passed = 0;
let failed = 0;
function ok(name: string, got: string, want: string): void {
	if (got === want) {
		passed++;
		console.log(`  ok   ${name}`);
	} else {
		failed++;
		console.log(`  FAIL ${name}\n       got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
	}
}

const film = (status: string, dates: string[] = [], seen?: boolean) => ({ type: "film", status, seen, watched: dates.map((date) => ({ date })) });
ok("film seen once says when", libraryState(film("watched", ["2025-11-03"])), "Watched 3 Nov 2025");
ok("rewatches count and give the last", libraryState(film("watched", ["2020-01-01", "2025-11-03"])), "Watched 2x, last 3 Nov 2025");
ok("imported with no dates", libraryState(film("watched")), "Watched");
ok("watchlist", libraryState(film("watchlist")), "On watchlist");
ok("a rewatch on the watchlist keeps that you saw it", libraryState(film("watchlist", ["2019-05-02"])), "Seen, on watchlist again");
ok("seen flag counts too", libraryState(film("watchlist", [], true)), "Seen, on watchlist again");
ok("abandoned", libraryState(film("abandoned", ["2024-02-02"])), "Abandoned");

const show = (status: string, at?: [number, number]) => ({ type: "tv", status, watched: [], seasons: at ? [{ watched: `1-${at[1]}` }] : [], lastWatched: at ? { season: at[0], episode: at[1], date: "2025-01-01" } : undefined });
ok("series in progress says where you are", libraryState(show("watching", [2, 5])), "Watching, at S2 E5");
ok("paused says where you stopped", libraryState(show("paused", [1, 3])), "Paused at S1 E3");
ok("completed", libraryState(show("completed", [3, 8])), "Completed");
ok("series on watchlist", libraryState(show("watchlist")), "On watchlist");
ok("an odd status is still readable", libraryState(show("rewatching")), "Rewatching");

console.log(`\nlibrarystate: ${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
