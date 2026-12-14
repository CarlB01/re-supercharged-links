// src/engine/flyweight-style-pool.ts

import { buildFlyweightResponse, FlyweightResponse } from "../core/flyweight-engine";
import ResuperchargedLinks from "../core/main";
import { cleanAttributeKey, cleanRuleValue } from "../utils/shared-utils";
import { resolveRuleResolution } from "./selector-compiler";

export interface PreAllocatedPresentation {
	hasMatch: boolean;
	signature: string;
	color: string;
	backgroundColor: string;
	classesCount: number;
	stylesCount: number;
	readonly classes: string[];
	readonly styleKeys: string[];
	readonly styleValues: string[];
}

const SHARED_PRESENTATION_POOL: PreAllocatedPresentation = {
	hasMatch: false,
	signature: "",
	color: "",
	backgroundColor: "",
	classesCount: 0,
	stylesCount: 0,
	classes: new Array<string>(64).fill(""),       
	styleKeys: new Array<string>(32).fill(""),     
	styleValues: new Array<string>(32).fill("")
};

export function populatePresentationPool(
	resolution: FlyweightResponse,
	skipIconBefore = false,
	skipIconAfter = false
): PreAllocatedPresentation {
	const pool = SHARED_PRESENTATION_POOL;
	
	const oldClassesCount = pool.classesCount;
	for (let i = 0; i < oldClassesCount; i++) pool.classes[i] = "";
	const oldStylesCount = pool.stylesCount;
	for (let i = 0; i < oldStylesCount; i++) {
		pool.styleKeys[i] = "";
		pool.styleValues[i] = "";
	}

	pool.hasMatch = resolution.hasMatch;
	pool.signature = resolution.signature;
	pool.classesCount = 0;
	pool.stylesCount = 0;
	
	if (!resolution.hasMatch) {
		pool.color = "";
		pool.backgroundColor = "";
		return pool;
	}
	
	const s = resolution.styles;

	pool.color = s.color;
	pool.backgroundColor = s.backgroundColor;

	if (s.color.length > 0) {
		pool.styleKeys[pool.stylesCount] = "--scl-color";
		pool.styleValues[pool.stylesCount++] = s.color;
	}

	if (s.backgroundColor.length > 0 && s.backgroundColor !== "transparent") {
		pool.styleKeys[pool.stylesCount] = "--scl-bg";
		pool.styleValues[pool.stylesCount++] = s.backgroundColor;
	}

	if (s.fontWeight === "bold") pool.classes[pool.classesCount++] = "scl-weight-bold";
	if (s.fontWeight === "lighter") pool.classes[pool.classesCount++] = "scl-weight-lighter";

	const decosCount: number = s.decorationsCount;

	for (let i = 0; i < decosCount; i++) {
		const dec = s.decorations[i];
		if (dec === "italic") pool.classes[pool.classesCount++] = "scl-style-italic";
		if (dec === "underline") pool.classes[pool.classesCount++] = "scl-decor-underline";
		if (dec === "line-through") pool.classes[pool.classesCount++] = "scl-decor-linethrough";
	}

	if (s.iconBefore.length > 0 && !skipIconBefore) {
		if (s.lucideBeforeClass.length > 0) {
			const varName: string = `--scl-li-${s.lucideBeforeClass.slice(8)}`;
			pool.classes[pool.classesCount++] = "scl-lucide-before";
			pool.styleKeys[pool.stylesCount] = "--scl-lucide-before";
			pool.styleValues[pool.stylesCount++] = `var(${varName})`;
		} else {
			pool.classes[pool.classesCount++] = "scl-with-before";
			pool.styleKeys[pool.stylesCount] = "--scl-icon-before";
			pool.styleValues[pool.stylesCount++] = `"${s.iconBefore}"`;
		}
	}

	if (s.iconAfter.length > 0 && !skipIconAfter) {
		if (s.lucideAfterClass.length > 0) {
			const varName: string = `--scl-li-${s.lucideAfterClass.slice(8)}`;
			pool.classes[pool.classesCount++] = "scl-lucide-after";
			pool.styleKeys[pool.stylesCount] = "--scl-lucide-after";
			pool.styleValues[pool.stylesCount++] = `var(${varName})`;
		} else {
			pool.classes[pool.classesCount++] = "scl-with-after";
			pool.styleKeys[pool.stylesCount] = "--scl-icon-after";
			pool.styleValues[pool.stylesCount++] = `"${s.iconAfter}"`;
		}
	}

	const maxCapacity: number = pool.classes.length; // Guard against out-of-bounds (64)
	const resClassesCount: number = resolution.classesCount;
	
	for (let i = 0; i < resClassesCount; i++) {
		if (pool.classesCount >= maxCapacity) break;
		const cls: string = resolution.classes[i] ?? "";
		if (cls.length > 0) {
			pool.classes[pool.classesCount++] = cls;
		}
	}

	return pool;
}

/**
 * Dedikert virtuell kanal for eksterne applikasjoner (Mybrain) og innstillingspanelet.
 * Isolert utenfor den hotte scroll-banen for å beskytte V8-motorens inlining-optimalisering.
 */
export function resolveVirtualPreviewResolution(
	plugin: ResuperchargedLinks,
	cleanPath: string,
	visibleText: string,
	ruleVersion: number,
	isDark: boolean
): FlyweightResponse {
	const ruleIndexStr = cleanPath.replace("virtual://preview/", "");
	const ruleIndex = parseInt(ruleIndexStr, 10);
	const rawProps: Record<string, string> = Object.create(null) as Record<string, string>;

	const selectors = plugin.settings?.selectors ?? [];
	const rule = selectors[ruleIndex];
	
	if (rule) {
		const rawValue = cleanRuleValue(rule.value);
		if (rule.type === "tag" && rawValue.length > 0) rawProps["tags"] = `#${rawValue}`;
		if (rule.type === "path" && rawValue.length > 0) rawProps["path"] = rawValue;
		if (rule.type === "attribute" && rawValue.length > 0) {
			const attrKey = cleanAttributeKey(rule.name);
			if (attrKey.length > 0) rawProps[attrKey] = rawValue;
		}
	}
	
	const resolution = resolveRuleResolution({
		compiledRules: plugin.cacheManager.compiledRules,
		resolvedAttrs: rawProps,
		isDark,
		includeTagMatchClasses: true,
		visibleText: visibleText
	});

	const previewSignature: string = `preview|${ruleVersion}|${ruleIndex}|${isDark ? "dark" : "light"}|${resolution.matchedFlyweightIdsSignature}`;
	return buildFlyweightResponse(resolution, previewSignature);
}


