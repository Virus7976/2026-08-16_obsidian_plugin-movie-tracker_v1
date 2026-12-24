/**
 * Where a citation may go: never in the frontmatter (a new note opens with the cursor on its first "---") and never
 * inside a fenced code block. The same helper is in Clips and Spaced Writing.
 */

import { frontmatterEnd, safeSpot } from "../src/util/safeSpot";

let passed = 0;
let failed = 0;
function ok(name: string, cond: boolean, detail = ""): void {
	if (cond) {
		passed++;
		console.log(`  ok   ${name}`);
	} else {
		failed++;
		console.log(`  FAIL ${name}${detail ? `\n       ${detail}` : ""}`);
	}
}
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

const fm = ["---", "tags: [film]", "---", "", "My essay."];
ok("frontmatter ends at its closing line", frontmatterEnd(fm) === 2);
ok("a cursor in the frontmatter goes to the end of the note", same(safeSpot(fm, 0), { line: 4, ch: 9 }), JSON.stringify(safeSpot(fm, 0)));
ok("a cursor under the frontmatter stays", safeSpot(fm, 3) === null && safeSpot(fm, 4) === null);
ok("a note that is only frontmatter: after it", same(safeSpot(["---", "a: 1", "---"], 0), { line: 2, ch: 3 }));
ok("an unclosed --- is not frontmatter", safeSpot(["---", "text"], 0) === null);
const code = ["Intro", "```js", "let a = 1;", "```", "After"];
ok("a cursor in a code block goes after its fence", same(safeSpot(code, 2), { line: 3, ch: 3 }) && same(safeSpot(code, 1), { line: 3, ch: 3 }));
ok("outside a code block stays", safeSpot(code, 0) === null && safeSpot(code, 4) === null);
ok("an unclosed block runs to the end", same(safeSpot(["a", "```", "b"], 2), { line: 2, ch: 1 }));
ok("a longer fence holds a shorter one", same(safeSpot(["````", "```", "x", "```", "````", "y"], 3), { line: 4, ch: 4 }));

console.log(`\nsafespot: ${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
