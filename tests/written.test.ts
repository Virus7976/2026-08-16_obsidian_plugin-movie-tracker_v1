/**
 * What you wrote: which headings count, and where the text under one stops.
 */
import { textUnder, writtenAbout } from "../src/written";

let failed = 0;
function ok(name: string, cond: boolean, detail = ""): void {
	if (!cond) failed++;
	console.log(`  ${cond ? "ok  " : "FAIL"} ${name}${!cond && detail ? `\n       ${detail}` : ""}`);
}

const DAY = [
	"# Tuesday", // 0
	"I saw [[Arrival (2016)]] today.", // 1
	"## [[Arrival (2016)|Arrival]]", // 2
	"", // 3
	"Louise is ==🟢laconic==.", // 4
	"", // 5
	"```", // 6
	"# not a heading", // 7
	"```", // 8
	"## Next", // 9
	"Other text.", // 10
	"## [[Arrival (2016)]]", // 11
].join("\n");

ok("stops at the next heading, not at one in a code block", textUnder(DAY, 2) === "Louise is ==🟢laconic==.\n\n```\n# not a heading\n```", textUnder(DAY, 2));
ok("Windows line ends", textUnder(DAY.replace(/\n/g, "\r\n"), 9) === "Other text.");
ok("nothing under the last heading", textUnder(DAY, 11) === "");

const FILM = "Movies/Arrival (2016).md";
const at = (line: number) => ({ position: { start: { line } } });
const app = {
	metadataCache: {
		resolvedLinks: { "Day.md": { [FILM]: 3 }, "Other.md": { "x.md": 1 }, [FILM]: { [FILM]: 1 } },
		getFileCache: () => ({
			headings: [0, 2, 7 + 2, 11].map(at),
			links: [1, 2, 11].map((n) => ({ link: "Arrival (2016)", ...at(n) })),
		}),
		getFirstLinkpathDest: (l: string) => (l === "Arrival (2016)" ? { path: FILM } : null),
	},
	vault: { getFileByPath: (path: string) => ({ path, basename: "Day", stat: { ctime: 1 } }), cachedRead: async () => DAY },
};

void (async () => {
	const got = await writtenAbout(app as never, FILM);
	ok("only a heading with text under it counts", got.length === 1 && got[0].line === 2, JSON.stringify(got));
	ok("another film has none", (await writtenAbout(app as never, "Movies/Dune.md")).length === 0);
	process.exit(failed ? 1 : 0);
})();
