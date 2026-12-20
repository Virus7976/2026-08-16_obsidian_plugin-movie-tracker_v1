/**
 * The Obsi family list at the bottom of Settings.
 *
 * It mirrors obsi-core/tools/ecosystem/members.json. Reel must not list
 * itself, and every "Get it" must go somewhere real: an app's latest release,
 * or a plugin's page in Obsidian.
 */
import { OBSI_FAMILY, memberDesc, otherMembers } from "../src/obsiFamily";

let passed = 0;
let failed = 0;

function ok(name: string, cond: boolean, detail = ""): void {
	if (cond) {
		passed++;
	} else {
		failed++;
		console.error(`  ✗ ${name}${detail ? ` — ${detail}` : ""}`);
	}
}

ok("four apps", OBSI_FAMILY.filter((m) => m.kind === "Android app").length === 4);
ok("four plugins", OBSI_FAMILY.filter((m) => m.kind === "Obsidian plugin").length === 4);
ok("each member once", new Set(OBSI_FAMILY.map((m) => m.id)).size === OBSI_FAMILY.length);

const others = otherMembers("reel");
ok("Reel is not listed in its own settings", others.length === 7 && !others.some((m) => m.id === "reel"));

for (const m of OBSI_FAMILY) {
	if (m.kind === "Android app") {
		ok(`${m.name} links to its latest release`, /^https:\/\/github\.com\/Virus7976\/[^/]+\/releases\/latest$/.test(m.url), m.url);
	} else {
		ok(`${m.name} links to its page in Obsidian`, m.url === `obsidian://show-plugin?id=${m.id}`, m.url);
	}
	ok(`${m.name} has one sentence`, memberDesc(m).startsWith(`${m.kind}. `) && m.what.endsWith("."));
}

console.log(`family: ${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
