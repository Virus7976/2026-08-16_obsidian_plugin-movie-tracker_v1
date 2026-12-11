import { Menu } from "obsidian";

/**
 * A control a screen wants in the top bar, on a computer.
 *
 * Every screen has one bar, laid out like a Bases view: what you are looking
 * at on the left, what you can do to it on the right. A screen that draws its
 * own row of buttons under that bar is a second toolbar.
 */
export interface ScreenTool {
	icon: string;
	label: string;
	/** The left-hand slot, where Bases puts the view switcher. */
	left?: boolean;
	pressed?: boolean;
	badge?: number;
	run: (el: HTMLElement) => void;
}

export type SetScreenTools = (tools: ScreenTool[]) => void;

/** A one-of-many choice, shown as the left-hand switcher. */
export function switcher<T>(
	icon: string,
	choices: { value: T; label: string }[],
	current: T,
	pick: (value: T) => void
): ScreenTool {
	return {
		icon,
		label: choices.find((c) => c.value === current)?.label ?? choices[0].label,
		left: true,
		run: (el) => {
			const menu = new Menu();
			for (const c of choices) {
				menu.addItem((i) => i.setTitle(c.label).setChecked(c.value === current).onClick(() => pick(c.value)));
			}
			const r = el.getBoundingClientRect();
			menu.showAtPosition({ x: r.left, y: r.bottom + 4 });
		},
	};
}
