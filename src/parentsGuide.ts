/**
 * IMDb's parents guide as note lines.
 *
 * The guide itself is read by `imdbGuide.ts`. This is the small, pure part:
 * turning IMDb's five categories into the lines both Reel and ObsiTube write
 * under `parents_guide`, and reading them back.
 *
 *   parents_guide:
 *     - "Sex: None"
 *     - "Violence: Severe"
 *     - "Language: Moderate"
 *     - "Drugs: Mild"
 *     - "Scary: Moderate"
 *
 * The phone app writes and reads exactly this shape, so a note filled on one
 * device filters the same way on the other. A topic IMDb has not rated is left
 * out rather than written as unknown: a missing line is the honest "not known".
 */

/** The short names, in IMDb's order. */
export const GUIDE_TOPICS = ["Sex", "Violence", "Language", "Drugs", "Scary"] as const;
export type GuideTopic = (typeof GUIDE_TOPICS)[number];

/** The levels, mildest first. Their index is the rank. */
export const GUIDE_LEVELS = ["None", "Mild", "Moderate", "Severe"] as const;

/** 0 none, 1 mild, 2 moderate, 3 severe, -1 not rated. */
export function guideRank(level: string | undefined): number {
	switch (String(level ?? "").trim().toLowerCase()) {
		case "none":
			return 0;
		case "mild":
			return 1;
		case "moderate":
			return 2;
		case "severe":
			return 3;
		default:
			return -1;
	}
}

/** "Violence & Gore" or "VIOLENCE_GORE" to "Violence". Matches the phone app's rule. */
export function guideShort(title: string): string {
	const t = title.toLowerCase();
	if (t.includes("sex") || t.includes("nudity")) return "Sex";
	if (t.includes("violence")) return "Violence";
	if (t.includes("profan") || t.includes("language")) return "Language";
	if (t.includes("alcohol") || t.includes("drug")) return "Drugs";
	if (t.includes("frighten") || t.includes("intense") || t.includes("scary")) return "Scary";
	return title.split(/[\s_]/)[0] ?? title;
}

/** The guide as note lines, in IMDb's order. Unrated topics are left out; a repeated topic keeps its first line. */
export function guideLines(cats: { title: string; severity: string }[]): string[] {
	const out: string[] = [];
	const seen = new Set<string>();
	for (const c of cats) {
		const rank = guideRank(c.severity);
		if (rank < 0) continue;
		const short = guideShort(c.title);
		if (seen.has(short)) continue;
		seen.add(short);
		out.push(`${short}: ${GUIDE_LEVELS[rank]}`);
	}
	return out;
}

/** Note lines back into topic ranks. Lines that do not parse, or carry no known level, are skipped. */
export function readGuide(lines: unknown): Map<string, number> {
	const out = new Map<string, number>();
	const list = Array.isArray(lines) ? lines : typeof lines === "string" ? lines.split(",") : [];
	for (const raw of list) {
		const line = String(raw ?? "");
		const at = line.indexOf(":");
		if (at <= 0) continue;
		const topic = guideShort(line.slice(0, at).trim());
		const rank = guideRank(line.slice(at + 1));
		if (rank >= 0 && !out.has(topic)) out.set(topic, rank);
	}
	return out;
}
