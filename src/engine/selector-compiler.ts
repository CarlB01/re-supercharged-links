// src/engine/selector-compiler.ts

import { CSSLink } from "../types/css-link";
import { classifyIconToken, cleanAttributeKey, cleanRuleValue, hasTagToken, IconClassification, normalizeCachePath, parseSpaceSeparatedTokens } from "../utils/shared-utils";

export type CompiledRuleType = "tag" | "path" | "attribute";
export type DecorationToken = "italic" | "underline" | "line-through";

const DECOR_ITALIC = 1;
const DECOR_UNDERLINE = 2;
const DECOR_LINE_THROUGH = 4;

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
	readonly classes: string[]; 
	readonly iconBefore: string;
	readonly iconAfter: string;
	readonly lucideBeforeClass: string;
	readonly lucideAfterClass: string;
	readonly style: {
		readonly color: string;
		readonly backgroundColor: string;
		readonly fontWeight: "normal" | "lighter" | "bold";
		readonly decorations: readonly DecorationToken[];
	};
}

const EMPTY_STRING_LIST: string[] = [];
const EMPTY_DECORATION_LIST: readonly DecorationToken[] = [];

const NO_MATCH_RESOLUTION: RuleResolution = {
	hasMatch: false,
	matchedFlyweightIdsSignature: "",
	classes: EMPTY_STRING_LIST,
	iconBefore: "",
	iconAfter: "",
	lucideBeforeClass: "",
	lucideAfterClass: "",
	style: {
		color: "",
		backgroundColor: "",
		fontWeight: "normal",
		decorations: EMPTY_DECORATION_LIST
	}
};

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

		// 🎨 Siste regel overskriver farge og bakgrunn helt lineært
		const textSelection: string = isDark ? rule.darkColor : rule.lightColor;
		if (textSelection.length > 0) color = textSelection;

		const bgSelection: string = isDark ? rule.darkBgColor : rule.lightBgColor;
		if (bgSelection.length > 0 && bgSelection !== "transparent") backgroundColor = bgSelection;

		// 💪 Fet eller tynn overskriver forrige. Normal gjør ingenting.
		if (rule.fontWeight === "bold" || rule.fontWeight === "lighter") {
			fontWeight = rule.fontWeight;
		}

		// 🪄 Tekstpynt akkumuleres stabilt via bitwise OR (|=)
		if (rule.fontStyle === "italic") decorationBits |= DECOR_ITALIC;
		if (rule.fontStyle === "underline") decorationBits |= DECOR_UNDERLINE;
		if (rule.fontStyle === "line-through") decorationBits |= DECOR_LINE_THROUGH;

		// 🐕 Siste regel erstatter forrige ikon fullstendig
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

	const decorations: DecorationToken[] = decorationBits === 0 ? (EMPTY_DECORATION_LIST as DecorationToken[]) : [];
	if (decorationBits !== 0) {
		if ((decorationBits & DECOR_ITALIC) !== 0) decorations.push("italic");
		if ((decorationBits & DECOR_UNDERLINE) !== 0) decorations.push("underline");
		if ((decorationBits & DECOR_LINE_THROUGH) !== 0) decorations.push("line-through");
	}

	const classList: string[] = [];
	if (compositeClass.length > 0) {
		classList.push(compositeClass);
	}
	
	// Sjekk for emoji-konflikter i lenketeksten (unngå falsk deduplisering på Lucide-navn som "star" i [[star-wars]])
	const targetText: string = (input.visibleText ?? "").trim();
	const textLen: number = targetText.length;

	if (input.skipIconBefore) {
		iconBefore = "";
		lucideBeforeClass = "";
	} else if (iconBefore.length > 0 && textLen > 0) {
		const startsWithNonAscii: boolean = targetText.charCodeAt(0) > 127;
		const hasBeforeConflict: boolean = (startsWithNonAscii && /^\p{Extended_Pictographic}/u.test(targetText)) ||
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
		const endsWithNonAscii: boolean = targetText.charCodeAt(textLen - 1) > 127;
		const hasAfterConflict: boolean = (endsWithNonAscii && /\p{Extended_Pictographic}$/u.test(targetText)) ||
			(iconAfterKind === "emoji-or-text" && targetText.endsWith(iconAfter));
		if (hasAfterConflict) {
			iconAfter = "";
			lucideAfterClass = "";
		}
	}

	if (hasBorder) {
		classList.push("scl-has-border");
	}
	
	if (includeTagMatchClasses) {
		const rawTagsField: string = resolvedAttrs["tags"] ?? "";
		const rawLen: number = rawTagsField.length;
		let pos = 0;
		while (pos < rawLen) {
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
			classList.push(`scl-match-tag-${rawTagsField.substring(start, pos).toLowerCase()}`);
		}
	}

	return {
		hasMatch: true,
		matchedFlyweightIdsSignature: matchedIdsSig,
		classes: classList,
		iconBefore,
		iconAfter,
		lucideBeforeClass,
		lucideAfterClass,
		style: { color, backgroundColor, fontWeight, decorations }
	};
}