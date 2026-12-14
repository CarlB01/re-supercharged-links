// src/engine/selector-compiler.ts

import { CSSLink } from "../types/css-link";
import { classifyIconToken, cleanAttributeKey, cleanRuleValue, hasTagToken, IconClassification, normalizeCachePath } from "../utils/shared-utils";

export type CompiledRuleType = "tag" | "path" | "attribute";
export type DecorationToken = "italic" | "underline" | "line-through";

const DECOR_ITALIC = 1;
const DECOR_UNDERLINE = 2;
const DECOR_LINE_THROUGH = 4;
const EMPTY_STRING_LIST: string[] = [];
const EMPTY_DECORATION_LIST: readonly DecorationToken[] = [];

// Pre-allocated resolution buffers to eliminate GC pressure on hot paths
const MAX_RESOLUTION_CLASSES = 64;
const MAX_RESOLUTION_DECORATIONS = 4;

interface MutableRuleResolution {
	hasMatch: boolean;
	matchedFlyweightIdsSignature: string;
	classesCount: number;
	readonly classes: string[];
	iconBefore: string;
	iconAfter: string;
	lucideBeforeClass: string;
	lucideAfterClass: string;
	readonly style: {
		color: string;
		backgroundColor: string;
		fontWeight: "normal" | "lighter" | "bold";
		decorationsCount: number;
		readonly decorations: DecorationToken[];
	};
}


interface ResolveRuleResolutionInput {
	readonly compiledRules: readonly CompiledRule[];
	readonly resolvedAttrs: Readonly<Record<string, string>>;
	readonly isDark: boolean;
	readonly includeTagMatchClasses: boolean;
	readonly visibleText?: string;
	readonly fallbackText?: string;
	readonly skipIconBefore?: boolean;
	readonly skipIconAfter?: boolean;
	readonly skipStyles?: boolean;
}

export interface CompiledRule {
	readonly index: number;
	readonly type: CompiledRuleType;
	readonly cleanValue: string;
	readonly cleanAttrKey: string;
	readonly match: (attrs: Readonly<Record<string, string>>) => boolean;

	// 🔥 FLYWEIGHT RUNTIME REFS: Knytter den kompilerte regelen til de uforanderlige atomene i registeret
	readonly flyweightIdLight: number;
	readonly flyweightIdDark: number;

	readonly lightColor: string;
	readonly darkColor: string;
	readonly lightBgColor: string;
	readonly darkBgColor: string;
	readonly fontWeight: "normal" | "lighter" | "bold";
	readonly fontStyle: "normal" | "italic" | "underline" | "line-through";
	readonly iconBefore: string;
	readonly iconAfter: string;
	readonly iconBeforeKind: IconClassification;
	readonly iconAfterKind: IconClassification;
	readonly lucideBeforeClass: string;
	readonly lucideAfterClass: string;
	readonly hasBorder: boolean;
}

export interface RuleResolution {
	readonly hasMatch: boolean;
	readonly matchedFlyweightIdsSignature: string;
	readonly classesCount: number;
	readonly classes: readonly string[];
	readonly iconBefore: string;
	readonly iconAfter: string;
	readonly lucideBeforeClass: string;
	readonly lucideAfterClass: string;
	readonly style: {
		readonly color: string;
		readonly backgroundColor: string;
		readonly fontWeight: "normal" | "lighter" | "bold";
		readonly decorationsCount: number;
		readonly decorations: readonly DecorationToken[];
	};
}

const SHARED_RULE_RESOLUTION: MutableRuleResolution = {
	hasMatch: false,
	matchedFlyweightIdsSignature: "",
	classesCount: 0,
	classes: new Array<string>(MAX_RESOLUTION_CLASSES).fill(""),
	iconBefore: "",
	iconAfter: "",
	lucideBeforeClass: "",
	lucideAfterClass: "",
	style: {
		color: "",
		backgroundColor: "",
		fontWeight: "normal",
		decorationsCount: 0,
		decorations: new Array<DecorationToken>(MAX_RESOLUTION_DECORATIONS).fill("italic")
	}
};

const NO_MATCH_RESOLUTION: RuleResolution = {
	hasMatch: false,
	matchedFlyweightIdsSignature: "",
	classesCount: 0,
	classes: EMPTY_STRING_LIST,
	iconBefore: "",
	iconAfter: "",
	lucideBeforeClass: "",
	lucideAfterClass: "",
	style: {
		color: "",
		backgroundColor: "",
		fontWeight: "normal",
		decorationsCount: 0,
		decorations: EMPTY_DECORATION_LIST
	}
};

export function sanitizeRule(rule: CSSLink): CSSLink {
	const rawProto: unknown = Object.getPrototypeOf(rule);
	const validProto: object = typeof rawProto === "object" && rawProto !== null ? rawProto : Object.prototype;

	const prototypeObject: Record<string, unknown> = Object.create(validProto) as Record<string, unknown>;
	const out: CSSLink = Object.assign(prototypeObject, rule);

	if (out.type === "tag" && typeof out.value === "string" && out.value.length > 0) {
		out.value = out.value.trim().replace(/^#/, "");
	}

	if (out.type === "tag" || out.type === "attribute") {
		out.match = "exact";
	} else if (out.type === "path") {
		out.match = "contains";
	}

	return out;
}

export function sanitizeRuleset(rules: CSSLink[] | null): { sanitized: CSSLink[]; hasChanges: boolean } {
	if (rules === null || !Array.isArray(rules)) {
		return { sanitized: [], hasChanges: false };
	}

	let hasChanges = false;
	const sanitized: CSSLink[] = [];

	for (let i = 0; i < rules.length; i++) {
		const originalRule: CSSLink | null = rules[i] ?? null;
		if (originalRule === null) continue;

		const cleanedRule: CSSLink = sanitizeRule(originalRule);
		if (cleanedRule.match !== originalRule.match || cleanedRule.value !== originalRule.value) {
			hasChanges = true;
		}
		sanitized.push(cleanedRule);
	}

	return { sanitized, hasChanges };
}

export function compileSelectors(
	selectors: readonly CSSLink[],
	registerLucide?: (iconName: string, position: "before" | "after") => string | null
): CompiledRule[] {
	const out: CompiledRule[] = [];

	for (let i = 0; i < selectors.length; i++) {
		const s: CSSLink | null = selectors[i] ?? null;
		if (s === null) continue;

		const type: CompiledRuleType = s.type;
		const cleanValue: string = cleanRuleValue(s.value);
		if (cleanValue.length === 0) continue;

		const cleanAttrKey: string = type === "attribute" ? cleanAttributeKey(s.name) : "";
		const matchFn = createMatcher(type, cleanValue, cleanAttrKey);

		const iconBefore: string = (s.iconBefore ?? "").trim();
		const iconAfter: string = (s.iconAfter ?? "").trim();
		const iconBeforeKind: IconClassification = classifyIconToken(iconBefore);
		const iconAfterKind: IconClassification = classifyIconToken(iconAfter);

		const lucideBeforeClass: string = (registerLucide && (iconBeforeKind === "lucide" || iconBeforeKind === "invalid-lucide"))
			? (registerLucide(iconBefore, "before") ?? "")
			: "";
		const lucideAfterClass: string = (registerLucide && (iconAfterKind === "lucide" || iconAfterKind === "invalid-lucide"))
			? (registerLucide(iconAfter, "after") ?? "")
			: "";

		out.push({
			index: i,
			type,
			cleanValue,
			cleanAttrKey,
			match: matchFn,

			// Sikre overføring av Flyweight-koblinger fra main.ts
			flyweightIdLight: s._flyweightIdLight || 0,
			flyweightIdDark: s._flyweightIdDark || 0,

			lightColor: s.lightColor ?? "",
			darkColor: s.darkColor ?? "",
			lightBgColor: s.lightBgColor ?? "",
			darkBgColor: s.darkBgColor ?? "",
			fontWeight: (s.fontWeight === "lighter" || s.fontWeight === "bold") ? s.fontWeight : "normal",
			fontStyle: (s.fontStyle === "italic" || s.fontStyle === "underline" || s.fontStyle === "line-through") ? s.fontStyle : "normal",
			iconBefore,
			iconAfter,
			iconBeforeKind,
			iconAfterKind,
			lucideBeforeClass,
			lucideAfterClass,
			hasBorder: Boolean(s.hasBorder)
		});
	}

	return out;
}

function createMatcher(
	type: CompiledRuleType,
	cleanValue: string,
	cleanAttrKey: string
): (attrs: Readonly<Record<string, string>>) => boolean {
	if (type === "tag") {
		return (attrs: Readonly<Record<string, string>>): boolean => {
			const rawTags: string = attrs["tags"] ?? attrs["data-link-tags"] ?? "";
			return hasTagToken(rawTags, cleanValue);
		};
	}

	if (type === "path") {
		return (attrs: Readonly<Record<string, string>>): boolean => {
			const rawPath: string = attrs["path"] ?? attrs["data-link-path"] ?? "";
			const cleanPath: string = normalizeCachePath(rawPath);
			return cleanPath.includes(cleanValue);
		};
	}

	return (attrs: Readonly<Record<string, string>>): boolean => {
		if (cleanAttrKey.length === 0) return false;
		const rawAttrVal: string = attrs[cleanAttrKey] ?? attrs[`data-link-${cleanAttrKey}`] ?? "";
		const cleanAttrVal: string = normalizeCachePath(rawAttrVal);
		return cleanAttrVal === cleanValue;
	};
}

interface MutableRuleResolution {
	hasMatch: boolean;
	matchedFlyweightIdsSignature: string;
	classesCount: number;
	readonly classes: string[];
	iconBefore: string;
	iconAfter: string;
	lucideBeforeClass: string;
	lucideAfterClass: string;
	readonly style: {
		color: string;
		backgroundColor: string;
		fontWeight: "normal" | "lighter" | "bold";
		decorationsCount: number;
		readonly decorations: DecorationToken[];
	};
}


export interface RuleResolution {
	readonly hasMatch: boolean;
	readonly matchedFlyweightIdsSignature: string;
	readonly classesCount: number;
	readonly classes: readonly string[];
	readonly iconBefore: string;
	readonly iconAfter: string;
	readonly lucideBeforeClass: string;
	readonly lucideAfterClass: string;
	readonly style: {
		readonly color: string;
		readonly backgroundColor: string;
		readonly fontWeight: "normal" | "lighter" | "bold";
		readonly decorationsCount: number;
		readonly decorations: readonly DecorationToken[];
	};
}



export function resolveRuleResolution(input: ResolveRuleResolutionInput): RuleResolution {
	const compiledRules: readonly CompiledRule[] = input.compiledRules;
	const resolvedAttrs: Readonly<Record<string, string>> = input.resolvedAttrs;
	const isDark: boolean = input.isDark;
	const includeTagMatchClasses: boolean = input.includeTagMatchClasses;

	let hasMatch = false;
	let matchedIdsSig = "";
	let compositeClass = "";
	let color = "";
	let backgroundColor = "";
	let fontWeight: "normal" | "lighter" | "bold" = "normal";
	let decorationBits = 0;
	let iconBefore = "";
	let iconAfter = "";
	let iconBeforeKind: IconClassification = "none";
	let iconAfterKind: IconClassification = "none";
	let lucideBeforeClass = "";
	let lucideAfterClass = "";
	let hasBorder = false;

	const rulesLen = compiledRules.length;
	for (let i = 0; i < rulesLen; i++) {
		const rule: CompiledRule | null = compiledRules[i] ?? null;
		if (rule === null || !rule.match(resolvedAttrs)) continue;

		hasMatch = true;
		compositeClass = compositeClass.length === 0
			? `scl-composite-${rule.index}`
			: `${compositeClass}-${rule.index}`;

		const targetId = isDark ? rule.flyweightIdDark : rule.flyweightIdLight;
		if (targetId > 0) {
			matchedIdsSig = matchedIdsSig.length === 0 ? `${targetId}` : `${matchedIdsSig},${targetId}`;
		}

		// Last matching rule overwrites color and background linearly
		const textSelection: string = isDark ? rule.darkColor : rule.lightColor;
		if (textSelection.length > 0) color = textSelection;

		const bgSelection: string = isDark ? rule.darkBgColor : rule.lightBgColor;
		if (bgSelection.length > 0 && bgSelection !== "transparent") backgroundColor = bgSelection;

		// Bold or lighter overwrites previous; normal preserves existing weight
		if (rule.fontWeight === "bold" || rule.fontWeight === "lighter") {
			fontWeight = rule.fontWeight;
		}

		// Accumulate text decorations stably via bitwise OR
		if (rule.fontStyle === "italic") decorationBits |= DECOR_ITALIC;
		if (rule.fontStyle === "underline") decorationBits |= DECOR_UNDERLINE;
		if (rule.fontStyle === "line-through") decorationBits |= DECOR_LINE_THROUGH;

		// Last matching rule replaces icons completely
		if (rule.iconBefore.length > 0) {
			iconBefore = rule.iconBefore;
			iconBeforeKind = rule.iconBeforeKind;
			lucideBeforeClass = rule.lucideBeforeClass;
		}
		if (rule.iconAfter.length > 0) {
			iconAfter = rule.iconAfter;
			iconAfterKind = rule.iconAfterKind;
			lucideAfterClass = rule.lucideAfterClass;
		}
		if (rule.hasBorder) hasBorder = true;
	}

	if (!hasMatch) {
		return NO_MATCH_RESOLUTION;
	}

	const pool = SHARED_RULE_RESOLUTION;
	pool.hasMatch = true;
	pool.matchedFlyweightIdsSignature = matchedIdsSig;

	// Populate decorations into pre-allocated buffer
	let decCount = 0;
	if (decorationBits !== 0) {
		if ((decorationBits & DECOR_ITALIC) !== 0) pool.style.decorations[decCount++] = "italic";
		if ((decorationBits & DECOR_UNDERLINE) !== 0) pool.style.decorations[decCount++] = "underline";
		if ((decorationBits & DECOR_LINE_THROUGH) !== 0) pool.style.decorations[decCount++] = "line-through";
	}
	pool.style.decorationsCount = decCount;

	let clsCount = 0;
	if (compositeClass.length > 0) {
		pool.classes[clsCount++] = compositeClass;
	}

	// Deduplicate icons against visible text; use UTF-16 surrogate threshold (0xD800) to skip European letters (e.g. Æ, Ø, Å)
	const targetText: string = (input.visibleText ?? "").trim();
	const textLen: number = targetText.length;

	if (input.skipIconBefore) {
		iconBefore = "";
		lucideBeforeClass = "";
	} else if (iconBefore.length > 0 && textLen > 0) {
		const firstCode: number = targetText.charCodeAt(0);
		const isSurrogateOrSymbol: boolean = firstCode >= 0x2600;
		const hasBeforeConflict: boolean = (isSurrogateOrSymbol && /^\p{Extended_Pictographic}/u.test(targetText)) ||
			(iconBeforeKind === "emoji-or-text" && targetText.startsWith(iconBefore));
		if (hasBeforeConflict) {
			iconBefore = "";
			lucideBeforeClass = "";
		}
	}

	if (input.skipIconAfter) {
		iconAfter = "";
		lucideAfterClass = "";
	} else if (iconAfter.length > 0 && textLen > 0) {
		const lastCode: number = targetText.charCodeAt(textLen - 1);
		const isSurrogateOrSymbol: boolean = lastCode >= 0x2600;
		const hasAfterConflict: boolean = (isSurrogateOrSymbol && /\p{Extended_Pictographic}$/u.test(targetText)) ||
			(iconAfterKind === "emoji-or-text" && targetText.endsWith(iconAfter));
		if (hasAfterConflict) {
			iconAfter = "";
			lucideAfterClass = "";
		}
	}

	if (hasBorder && clsCount < MAX_RESOLUTION_CLASSES) {
		pool.classes[clsCount++] = "scl-has-border";
	}

	if (includeTagMatchClasses) {
		const rawTagsField: string = resolvedAttrs["tags"] ?? "";
		const rawLen: number = rawTagsField.length;
		let pos = 0;
		while (pos < rawLen && clsCount < MAX_RESOLUTION_CLASSES) {
			while (pos < rawLen) {
				const c: number = rawTagsField.charCodeAt(pos);
				if (c > 32 && c !== 35) break;
				pos++;
			}
			if (pos >= rawLen) break;

			const start: number = pos;
			while (pos < rawLen && rawTagsField.charCodeAt(pos) > 32) {
				pos++;
			}
			pool.classes[clsCount++] = `scl-match-tag-${rawTagsField.substring(start, pos).toLowerCase()}`;
		}
	}

	// Clear any stale entries beyond current count
	for (let i = clsCount; i < pool.classesCount; i++) {
		pool.classes[i] = "";
	}
	pool.classesCount = clsCount;

	pool.iconBefore = iconBefore;
	pool.iconAfter = iconAfter;
	pool.lucideBeforeClass = lucideBeforeClass;
	pool.lucideAfterClass = lucideAfterClass;
	pool.style.color = color;
	pool.style.backgroundColor = backgroundColor;
	pool.style.fontWeight = fontWeight;

	return pool;
}
