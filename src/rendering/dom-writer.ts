// src/rendering/dom-writer.ts

import ResuperchargedLinks from "../core/main";
import { populatePresentationPool, PreAllocatedPresentation } from "../engine/flyweight-style-pool";
import { parseSpaceSeparatedTokens } from "../utils/shared-utils";

const REUSABLE_TAG_TOKEN_SET: Set<string> = new Set<string>();

const MANAGED_CSS_VARS: readonly string[] = [
	"--scl-color",
	"--scl-bg",
	"--scl-icon-before",
	"--scl-icon-after",
	"--scl-lucide-before",
	"--scl-lucide-after"
];

export function clearExtraDOMAttributes(link: HTMLElement): void {
	link.removeAttribute("data-scl-signature");

	let i = link.classList.length;
	while (i--) {
		const cls = link.classList.item(i);
		if (cls !== null && cls.startsWith("scl-")) {
			link.classList.remove(cls);
		}
	}

	const style = link.style;
	if (style.length > 0) {
		for (let j = 0; j < MANAGED_CSS_VARS.length; j++) {
			const prop = MANAGED_CSS_VARS[j];
			if (prop !== undefined) {
				style.removeProperty(prop);
			}
		}
	}
}

export function extractTagTokensFromElement(el: HTMLElement): string[] {
	const hrefAttr: string | null = el.getAttribute("href");
	const textContent: string | null = el.textContent;

	const c1: string = el.getAttribute("data-tag") || "";
	const c2: string = el.getAttribute("data-tags") || "";
	const c3: string = hrefAttr || "";
	const c4: string = textContent || "";

	const parts: string[] = [];
	if (c1) parts.push(c1);
	if (c2) parts.push(c2);
	if (c3) parts.push(c3);
	if (c4) parts.push(c4);

	if (parts.length === 0) return [];
	const rawTokens: string[] = parseSpaceSeparatedTokens(parts.join(" "));
	const tokensLen = rawTokens.length;
	if (tokensLen <= 1) return rawTokens;

	REUSABLE_TAG_TOKEN_SET.clear();
	const uniqueTokens: string[] = [];
	for (let i = 0; i < tokensLen; i++) {
		const token = rawTokens[i];
		if (token && !REUSABLE_TAG_TOKEN_SET.has(token)) {
			REUSABLE_TAG_TOKEN_SET.add(token);
			uniqueTokens.push(token);
		}
	}
	return uniqueTokens;
}

export function tagChipStyles(container: HTMLElement, plugin: ResuperchargedLinks): void {
	if (!plugin.settings.enableTagChips) {
		const existingTags = container.querySelectorAll<HTMLElement>(".scl-tag-chip");
		for (let i = 0; i < existingTags.length; i++) {
			const el = existingTags[i] ?? null;
			if (el !== null) {
				const pillParent = el.parentElement;
				if (pillParent !== null && pillParent.hasClass("scl-pill-wrapper")) {
					clearExtraDOMAttributes(pillParent);
					pillParent.removeClass("scl-pill-wrapper");
				}
				clearExtraDOMAttributes(el);
				el.removeClass("scl-tag-chip");
			}
		}
		return;
	}

	if (plugin.cacheManager.compiledTagRules.length === 0) return;

	const tagNodes = container.querySelectorAll<HTMLElement>(
		'a.tag, .metadata-property[data-property-key="tags"] .multi-select-pill-content'
	);
	const tagNodesCount = tagNodes.length;

	for (let i = 0; i < tagNodesCount; i++) {
		const htmlEl = tagNodes[i] ?? null;
		if (htmlEl === null || htmlEl.nodeType !== 1 || !htmlEl.isConnected) continue;

		const rawText = (htmlEl.getAttribute("href") || htmlEl.textContent || "").trim();
		if (rawText.length === 0) continue;

		const visibleText = (htmlEl.textContent || "").trim();
		const resolution = plugin.flyweightEngine.getTagResolution(rawText, visibleText);

		if (htmlEl.getAttribute("data-scl-signature") === resolution.signature && htmlEl.classList.contains("scl-processed")) {
			continue;
		}

		const presentation = populatePresentationPool(resolution);
		applyPoolToLinkElement(htmlEl, presentation);
		htmlEl.classList.add("scl-tag-chip");

		// Promote background, color, and border directly onto .multi-select-pill (without CSS :has())
		const pillParent = htmlEl.parentElement;
		if (pillParent !== null && pillParent.hasClass("multi-select-pill")) {
			clearExtraDOMAttributes(pillParent);
			if (presentation.hasMatch) {
				pillParent.addClass("scl-pill-wrapper");
				if (presentation.color.length > 0) {
					pillParent.style.setProperty("--scl-color", presentation.color);
				}
				if (presentation.backgroundColor.length > 0 && presentation.backgroundColor !== "transparent") {
					pillParent.style.setProperty("--scl-bg", presentation.backgroundColor);
				}
				if (htmlEl.hasClass("scl-has-border")) {
					pillParent.addClass("scl-has-border");
				}
			}
		}
	}
}

export function applyStylesAndAttributesToLink(
	link: HTMLElement,
	rawAttrs: Record<string, string>,
	plugin: ResuperchargedLinks
): void {
	const pathKey: string = rawAttrs["path"] ?? "";
	const visibleText: string = (link.textContent ?? "").trim();

	const resolution = plugin.flyweightEngine.getResolution(pathKey, visibleText);

	// V8 inlined early exit before populatePresentationPool
	if (link.getAttribute("data-scl-signature") === resolution.signature && link.classList.contains("scl-processed")) {
		return;
	}
	const presentation = populatePresentationPool(resolution);
	applyPoolToLinkElement(link, presentation);
}

/**
 * Applies pre-populated SHARED_PRESENTATION_POOL onto an HTML element in-place.
 * Performs differential updates instead of tearing down existing styles first to prevent layout flicker.
 */
export function applyPoolToLinkElement(
	link: HTMLElement,
	presentation: PreAllocatedPresentation
): void {
	link.setAttribute("data-scl-signature", presentation.signature);

	if (!presentation.hasMatch) {
		clearExtraDOMAttributes(link);
		link.setAttribute("data-scl-signature", presentation.signature);
		link.classList.add("scl-processed");
		return;
	}

	const inlineStyle = link.style;
	const stylesCount = presentation.stylesCount;

	// 1. Set active CSS custom properties directly
	for (let i = 0; i < stylesCount; i++) {
		const key = presentation.styleKeys[i];
		const val = presentation.styleValues[i];
		if (key !== undefined && key.length > 0 && val !== undefined && val.length > 0) {
			inlineStyle.setProperty(key, val);
		}
	}

	// 2. Remove only managed CSS variables that are no longer active in this presentation
	for (let i = 0; i < MANAGED_CSS_VARS.length; i++) {
		const managedProp = MANAGED_CSS_VARS[i];
		if (managedProp === undefined) continue;

		let isStillActive = false;
		for (let j = 0; j < stylesCount; j++) {
			if (presentation.styleKeys[j] === managedProp) {
				isStillActive = true;
				break;
			}
		}
		if (!isStillActive && inlineStyle.getPropertyValue(managedProp).length > 0) {
			inlineStyle.removeProperty(managedProp);
		}
	}

	// 3. Add new classes first, then prune stale scl-* classes
	const classesCount = presentation.classesCount;
	for (let i = 0; i < classesCount; i++) {
		const cls = presentation.classes[i];
		if (cls !== undefined && cls.length > 0 && !link.classList.contains(cls)) {
			link.classList.add(cls);
		}
	}
	if (!link.classList.contains("scl-processed")) {
		link.classList.add("scl-processed");
	}

	let idx = link.classList.length;
	while (idx--) {
		const existingCls = link.classList.item(idx);
		if (
			existingCls === null ||
			!existingCls.startsWith("scl-") ||
			existingCls === "scl-processed" ||
			existingCls === "scl-tag-chip"
		) {
			continue;
		}

		let isTargetClass = false;
		for (let j = 0; j < classesCount; j++) {
			if (presentation.classes[j] === existingCls) {
				isTargetClass = true;
				break;
			}
		}
		if (!isTargetClass) {
			link.classList.remove(existingCls);
		}
	}
}