/**
 * IMDb, keyless: the parents guide as note lines, and the ratings query.
 *
 * The `parents_guide` lines are a contract with the phone app, which writes and
 * reads the same key in the same shape. A change of case, order or topic name
 * here would split the two apps' filters without either one failing loudly.
 */

import { guideLines, guideRank, guideShort, readGuide } from "../src/parentsGuide";
import { parseRatings, ratingsQuery } from "../src/imdbRatings";

let pass = 0;
let fail = 0;
function eq(actual: unknown, expected: unknown, label: string): void {
	const a = JSON.stringify(actual);
	const b = JSON.stringify(expected);
	if (a === b) pass++;
	else {
		fail++;
		console.log(`FAIL ${label}\n  expected ${b}\n  actual   ${a}`);
	}
}

/* ---- the lines, exactly as the phone writes them ---- */

const cats = [
	{ title: "Sex & Nudity", severity: "None" },
	{ title: "Violence & Gore", severity: "SEVERE" },
	{ title: "Profanity", severity: "moderate" },
	{ title: "Alcohol, Drugs & Smoking", severity: "Mild" },
	{ title: "Frightening & Intense Scenes", severity: "Moderate" },
];
eq(guideLines(cats), ["Sex: None", "Violence: Severe", "Language: Moderate", "Drugs: Mild", "Scary: Moderate"], "five topics, short names, capitalised levels");
eq(guideLines([{ title: "Violence & Gore", severity: "" }, { title: "Profanity", severity: "Mild" }]), ["Language: Mild"], "an unrated topic is left out");
eq(guideLines([{ title: "VIOLENCE_GORE", severity: "Mild" }, { title: "Violence", severity: "Severe" }]), ["Violence: Mild"], "IMDb ids map too; the first of a topic wins");
eq(guideLines([]), [], "no guide, no lines");

eq(guideShort("Frightening & Intense Scenes"), "Scary", "scary");
eq(guideShort("ALCOHOL_DRUGS_SMOKING"), "Drugs", "drugs from an id");
eq([guideRank("None"), guideRank(" mild "), guideRank("Moderate"), guideRank("SEVERE"), guideRank("")], [0, 1, 2, 3, -1], "ranks");

const back = readGuide(["Sex: None", "Violence: Severe", "Language: Moderate", "Drugs: Mild", "Scary: Moderate", "Nonsense", "Other: Huge"]);
eq([...back.entries()], [["Sex", 0], ["Violence", 3], ["Language", 2], ["Drugs", 1], ["Scary", 2]], "lines read back; junk skipped");
eq([...readGuide("Sex: Mild,Violence: None").entries()], [["Sex", 1], ["Violence", 0]], "one comma string, as a text property");
eq(readGuide(undefined).size, 0, "nothing is nothing");

/* ---- the ratings query and its answer ---- */

eq(
	ratingsQuery(["tt0111161", "tt0068646"]),
	'{t0:title(id:"tt0111161"){id ratingsSummary{aggregateRating voteCount}} t1:title(id:"tt0068646"){id ratingsSummary{aggregateRating voteCount}}}',
	"one aliased query for many ids, as the phone sends it"
);
const parsed = parseRatings({
	data: {
		t0: { id: "tt0111161", ratingsSummary: { aggregateRating: 9.3, voteCount: 3012345 } },
		t1: { id: "tt0068646", ratingsSummary: { aggregateRating: null, voteCount: 0 } },
		t2: null,
		t3: { id: "tt0000001", ratingsSummary: { aggregateRating: 0, voteCount: 4 } },
		t4: { id: "tt0000002", ratingsSummary: { aggregateRating: "7.1" } },
	},
});
eq([...parsed.entries()], [["tt0111161", { score: 9.3, votes: 3012345 }], ["tt0000002", { score: 7.1, votes: 0 }]], "rated titles only; zero and null are no rating");
eq(parseRatings(null).size, 0, "no answer");
eq(parseRatings({ errors: [{ message: "nope" }] }).size, 0, "an error answer");

console.log(`\nimdb: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
