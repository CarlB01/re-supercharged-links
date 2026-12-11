// src/utils/shared-utils.ts

import { StateEffect } from "@codemirror/state";
import { getIcon } from "obsidian";

export type IconClassification = "none" | "lucide" | "emoji-or-text" | "invalid-lucide";

/**
 * Global CM6-effekt som tvinger dekoratører til å regenerere visuelle elementer
 * uten å endre på selve dokumentteksten eller ødelegge angrehistorikk (undo-stack).
 */
export const forceStyleUpdateEffect = StateEffect.define<null>();

/**
 * Performs a typesafe structural clone of settings blocks.
 */
export function cloneSettingsObject<T>(obj: T): T {
	return JSON.parse(JSON.stringify(obj)) as T;
}

/**
 * Normalizes metadata keys by swapping internal whitespaces with unified hyphen delimiters.
 */
export function processKey(key: string): string {
	return key.trim().replace(/\s+/g, "-");
}

/**
 * Sanitizes frontmatter strings and slices open internal wikilink brackets for targeted matrices.
 */
export function processValue(key: string, value: string): string {
	if (!value) return value;
	if (key.includes("publishedIn") && value.startsWith("[[") && value.endsWith("]]")) {
		return value.slice(2, -2);
	}
	return value;
}

/**
 * Escapes structural backslashes and quotes within inline runtime nodes to protect CSS generation.
 */
export function escCssString(v: string | null | undefined): string {
	return (v ?? "").replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

/**
 * Runtime guard verifying if an abstract unknown node maps to a solid HTMLElement layout layer.
 */
export function isHtmlElement(node: unknown): node is HTMLElement {
	return typeof node === "object" && node !== null && (node as Node).nodeType === 1;
}

/**
 * Isolates core target path layouts by stripping outer wikilink notation, fragments, and alias pipes.
 * Fully harmonizes string tracks by safely shedding trailing markdown extensions.
 */
export function extractCleanLinkPath(rawText: string | null | undefined): string {
	const text: string = rawText ?? "";
	if (text.length === 0) return "";
	
	let cleanText: string = text;
	if (cleanText.startsWith("[[")) {
		cleanText = cleanText.substring(2);
	}
	if (cleanText.endsWith("]]")) {
		cleanText = cleanText.substring(0, cleanText.length - 2);
	}

	const pipeIdx = cleanText.indexOf("|");
	if (pipeIdx !== -1) {
		cleanText = cleanText.substring(0, pipeIdx);
	}

	const hashIdx = cleanText.indexOf("#");
	if (hashIdx !== -1) {
		cleanText = cleanText.substring(0, hashIdx);
	}

	if (cleanText.toLowerCase().endsWith(".md")) {
		cleanText = cleanText.substring(0, cleanText.length - 3);
	}
	
	return cleanText.trim();
}

/**
 * Standardizes configuration selector match keywords into clean, lowercase strings.
 */
export function cleanRuleValue(value: string | null | undefined): string {
	if (!value) return "";
	const trimmed = value.trim().toLowerCase();
	return trimmed.startsWith("#") ? trimmed.substring(1) : trimmed;
}

/**
 * Formats user frontmatter metadata names into lower-hyphen delimitations.
 */
export function cleanAttributeKey(name: string | null | undefined): string {
	return (name ?? "").trim().toLowerCase().replace(/\s+/g, "-");
}

/**
 * Fast-track path string normalization routine specifically tailored for queue ingestion.
 */
export function normalizePathForQueue(input: string | null | undefined): string {
	const text: string = input ?? "";
	if (text.length === 0) return "";
	
	let trimmed: string = text.trim();
	while (trimmed.startsWith("/")) {
		trimmed = trimmed.substring(1);
	}
	
	return trimmed.toLowerCase();
}

export function normalizeCachePath(path: string | null | undefined): string {
	if (!path) return "";
	
	const len = path.length;
	if (len === 0) return "";

	let start = 0;
	let end = len - 1;

	while (start < len && path.charCodeAt(start) <= 32) start++;
	while (end >= start && path.charCodeAt(end) <= 32) end--;

	if (start > end) return "";

	const trimmed = (start === 0 && end === len - 1) ? path : path.substring(start, end + 1);

	let hasUppercase = false;
	const trimmedLen = trimmed.length;
	for (let i = 0; i < trimmedLen; i++) {
		const code = trimmed.charCodeAt(i);
		if (code >= 65 && code <= 90) { // A-Z
			hasUppercase = true;
			break;
		}
	}
	return hasUppercase ? trimmed.toLowerCase() : trimmed;
}

export function hasTagToken(rawTags: string | null | undefined, targetCleanTag: string): boolean {
	if (!rawTags) return false;
	const rawLen: number = rawTags.length;
	const targetLen: number = targetCleanTag.length;
	if (rawLen === 0 || targetLen === 0) return false;

	let i = 0;
	while (i < rawLen) {
		// Hopp over whitespace (<= 32) og '#' (35)
		while (i < rawLen) {
			const c: number = rawTags.charCodeAt(i);
			if (c > 32 && c !== 35) break;
			i++;
		}
		if (i >= rawLen) break;

		// Finn slutten av nåværende tag-token
		const tokenStart: number = i;
		while (i < rawLen && rawTags.charCodeAt(i) > 32) {
			i++;
		}

		// Sammenlign direkte hvis lengden matcher (case-insensitiv ASCII)
		if (i - tokenStart === targetLen) {
			let matched = true;
			for (let j = 0; j < targetLen; j++) {
				let c1: number = rawTags.charCodeAt(tokenStart + j);
				let c2: number = targetCleanTag.charCodeAt(j);
				if (c1 >= 65 && c1 <= 90) c1 += 32;
				if (c2 >= 65 && c2 <= 90) c2 += 32;
				if (c1 !== c2) {
					matched = false;
					break;
				}
			}
			if (matched) return true;
		}
	}

	return false;
}

/**
 * Historical fallback array wrapper preserved for internal configuration parsing.
 */
export function parseSpaceSeparatedTokens(rawInput: string | null | undefined): string[] {
	if (!rawInput) return [];
	
	const len = rawInput.length;
	if (len === 0) return [];

	const result: string[] = [];
	let currentToken = "";

	for (let i = 0; i < len; i++) {
		const code = rawInput.charCodeAt(i);

		// Space: 32, Tab: 9, LF: 10, CR: 13)
		if (code === 32 || code === 9 || code === 10 || code === 13) {
			if (currentToken.length > 0) {
				result.push(currentToken.toLowerCase());
				currentToken = ""; 
			}
		} 
		// skip '#' (ASCII 35)
		else if (code !== 35) {
			currentToken += rawInput[i];
		}
	}

	if (currentToken.length > 0) {
		result.push(currentToken.toLowerCase());
	}
	return result;
}

/**
 * Filters and compacts a list of folder prefixes to purge redundant children from memory trees.
 */
export function compactPrefixes(prefixes: string[]): string[] {
	const len = prefixes.length;
	if (len === 0) return [];

	const cleaned: string[] = [];
	for (let i = 0; i < len; i++) {
		const p = prefixes[i];
		if (p && p.length > 0) {
			cleaned.push(p.endsWith("/") ? p : `${p}/`);
		}
	}

	if (cleaned.length <= 1) return cleaned;
	cleaned.sort();

	const output: string[] = [];
	let currentParent: string = cleaned[0] || ""; 
	if (currentParent.length > 0) {
		output.push(currentParent);
	}

	const cleanedLen = cleaned.length;
	for (let i = 1; i < cleanedLen; i++) {
		const nextPath: string = cleaned[i] || "";
		if (nextPath.length === 0) continue;

		if (!nextPath.startsWith(currentParent)) {
			currentParent = nextPath;
			output.push(currentParent);
		}
	}

	return output;
}

/**
 * Compiles structural runtime index tags used to pin MutationObservers to explicit tab sheets.
 */
export function buildObserverKey(prefix: string, index: number): string {
	return `${prefix.trim().toLowerCase()}-${index}`;
}

/**
 * Strips UI query streams to process layout rule checks across search boxes.
 */
export function cleanSearchQuery(query: string | null | undefined): string {
	return (query ?? "").trim().toLowerCase();
}

/**
 * Slices interface element interaction triggers symmetrically at the trailing underscore character.
 */
export function parseControlValueKey(key: string): { prop: string; uid: string } {
	const rawKey = key ?? "";
	const lastUnderscoreIndex = rawKey.lastIndexOf("_");
	
	if (lastUnderscoreIndex > 0) {
		const firstUnderscoreIndex = rawKey.indexOf("_");
		return {
			prop: rawKey.slice(firstUnderscoreIndex + 1, lastUnderscoreIndex),
			uid: rawKey.slice(lastUnderscoreIndex + 1)
		};
	}
	
	return { prop: "", uid: "" };
}

/**
 * Universally scans a raw text string line for internal Obsidian wikilink patterns.
 */
export function extractWikiLinkFromLine(lineText: string, targetCleanText: string): string | null {
	if (lineText.length === 0 || targetCleanText.length === 0) return null;

	const wikiLinkRegex = /\[\[([^\]]+)\]\]/g;
	let match: RegExpExecArray | null = null;
	const cleanSearchTarget: string | null = targetCleanText !== null ? targetCleanText.trim().toLowerCase() : null;

	while ((match = wikiLinkRegex.exec(lineText)) !== null) {
		const fullContent: string = match[0] ?? "";
		const rawInsideContent: string = match[1] ?? "";
		if (fullContent.length === 0 || rawInsideContent.length === 0) continue;

		const resolvedPath: string = extractCleanLinkPath(fullContent);
		if (resolvedPath.length === 0) continue;

		let displayContent: string = rawInsideContent;
		const pipeIdx = rawInsideContent.indexOf("|");
		if (pipeIdx !== -1) {
			displayContent = rawInsideContent.substring(pipeIdx + 1);
		} else {
			const hashIdx = displayContent.indexOf("#");
			if (hashIdx !== -1) {
				displayContent = displayContent.substring(0, hashIdx);
			}
		}

		const cleanDisplayContent: string = displayContent.trim().toLowerCase();
		const cleanResolvedPath: string = resolvedPath.trim().toLowerCase();

		if (cleanResolvedPath === cleanSearchTarget || cleanDisplayContent === cleanSearchTarget) {
			return resolvedPath;
		}
	}

	return null;
}


/**
 * Verifies if a search token consists strictly of alphanumeric characters from start to end.
 * Performance: Used to guard minimum character length validations for plain text strings.
 */
export const isPureAlphanumeric = (token: string): boolean => {
	return /^[a-z0-9]+$/i.test(token);
};

/**
 * Compiles a unified, versioned string checkpoint token for attribute cache lookups.
 * Synchronizes key structural formats perfectly across fetchers, indexers, and pruners.
 */
export function buildCacheKey(ruleVersion: number, path: string, addDataHref: boolean): string {
	const cleanPath: string = path.trim();
	const hrefFlag: string = addDataHref ? "1" : "0";
	return `v${ruleVersion}::${cleanPath}::${hrefFlag}`;
}

export function extractPathFromCacheKey(key: string): string | null {
	const firstIdx = key.indexOf("::");
	if (firstIdx === -1) return null;

	const startPos = firstIdx + 2;

	const secondIdx = key.indexOf("::", startPos);
	if (secondIdx === -1) return null;

	if (secondIdx + 2 >= key.length) {
		return null; 
	}
	return key.substring(startPos, secondIdx);
}

/**
 * Fast linear scan that builds a unified space-separated hashtag string from raw tokens.
 */
export function stringifyTags(tags: string[]): string {
	const len = tags.length;
	if (len === 0) return "";

	let result = "";
	let isFirst = true;
	
	for (let i = 0; i < len; i++) {
		const t = tags[i];
		
		if (!t || t.length === 0) continue;

		if (!isFirst) {
			result += " ";
		} else {
			isFirst = false;
		}

		if (t.charCodeAt(0) === 35) { // ASCII/Unicode '#'
			result += t;
		} else {
			result += `#${t}`;
		}
	}
	return result;
}

/**
 * Én samlet sannhetskilde for klassifisering av ikon-strenger på tvers av
 * regelmotor (deduplisering), cache-manager (SVG-injeksjon) og settings-UI.
 */
export function classifyIconToken(rawIcon: string): IconClassification {
	const trimmed: string = rawIcon.trim();
	if (trimmed.length === 0) return "none";

	// 1. Inneholder strengen Unicode-emoji/piktogram eller ikke-ASCII-tegn? -> Emoji/tekst
	if (/\p{Extended_Pictographic}/u.test(trimmed) || !/^[a-z0-9-]+$/i.test(trimmed)) {
		return "emoji-or-text";
	}

	// 2. Sjekk om Obsidian har et registrert Lucide-ikon med dette navnet
	if (getIcon(trimmed) !== null) {
		return "lucide";
	}

	// 3. Rene ASCII-bokstaver/bindestreker som ikke finnes i Lucide -> Ugyldig Lucide-navn
	return "invalid-lucide";
}
