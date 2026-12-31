/**
 * IMDb's score as the phone app shows it: a gold star and the number.
 *
 * Small and on a line that already exists (a card's year line), never a new
 * badge. The star is decoration; the number is the score, and the card's own
 * label carries "IMDb 7.8" for a screen reader.
 */

/** Append "★ 7.8" to a line, after a dot when the line already says something. */
export function imdbMark(line: HTMLElement, score: number): HTMLElement {
	if (line.childNodes.length) line.append(" • ");
	const mark = line.createSpan({ cls: "reel-imdb" });
	mark.createSpan({ cls: "reel-imdb-star", text: "★", attr: { "aria-hidden": "true" } });
	mark.createSpan({ cls: "reel-imdb-score", text: score.toFixed(1) });
	return mark;
}
