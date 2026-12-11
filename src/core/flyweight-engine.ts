// src/engine/flyweight-engine.ts

import { App, getLinkpath, TFile } from "obsidian";
import ResuperchargedLinks from "./main";
import { fetchTargetAttributesCached } from "../metadata/metadata-extractor";
import { resolveRuleResolution, RuleResolution } from "../engine/selector-compiler";
import { cleanAttributeKey, extractCleanLinkPath } from "../utils/shared-utils";
import { populatePresentationPool, PreAllocatedPresentation, resolveVirtualPreviewResolution } from "../engine/flyweight-style-pool";
import { CSSLink } from "../types/css-link";

export interface FlyweightResponse {
	readonly hasMatch: boolean;
	readonly signature: string;
	readonly classes: string[];
	readonly styles: {
		readonly color: string;
		readonly backgroundColor: string;
		readonly fontWeight: string;
		readonly iconBefore: string;
		readonly iconAfter: string;
		readonly lucideBeforeClass: string;
		readonly lucideAfterClass: string;
		readonly decorations: readonly string[];
	};
}

const EMPTY_CLASSES: string[] = [];
const EMPTY_DECORATIONS: readonly string[] = [];
const EMPTY_STYLES: FlyweightResponse["styles"] = {
	color: "",
	backgroundColor: "",
	fontWeight: "",
	iconBefore: "",
	iconAfter: "",
	lucideBeforeClass: "",
	lucideAfterClass: "",
	decorations: EMPTY_DECORATIONS
};

export function buildFlyweightResponse(resolution: RuleResolution, signature: string): FlyweightResponse {
	return {
		hasMatch: resolution.hasMatch,
		signature,
		classes: resolution.classes,
		styles: {
			color: resolution.style.color,
			backgroundColor: resolution.style.backgroundColor,
			fontWeight: resolution.style.fontWeight !== "normal" ? resolution.style.fontWeight : "",
			iconBefore: resolution.iconBefore,
			iconAfter: resolution.iconAfter,
			lucideBeforeClass: resolution.iconBefore.length > 0 ? resolution.lucideBeforeClass : "",
			lucideAfterClass: resolution.iconAfter.length > 0 ? resolution.lucideAfterClass : "",
			decorations: resolution.style.decorations
		}
	};
}

export class FlyweightEngine {
	private app: App;
	private plugin: ResuperchargedLinks;

	public activeAttributesSet: Set<string> = new Set();
	public activeAttributesArray: string[] = [];

	public activeSemanticClassesSet: Set<string> = new Set();
	public activePresentationAttributesSet: Set<string> = new Set();

	public activeHyphenatedKeysArray: string[] = [];

	public isDarkMode: boolean = false;

	private readonly reusableTagProps: Record<string, string> = Object.create(null) as Record<string, string>;

	public ruleRegistry: Map<number, { 
		semanticClass: string; 
		color: string; 
		backgroundColor: string; 
		fontWeight: string;
		fontStyle: string;
		iconBefore: string;
		iconAfter: string;
		classes: string[]; 
	}> = new Map();

	constructor(app: App, plugin: ResuperchargedLinks) {
		this.app = app;
		this.plugin = plugin;

		this.syncThemeMode();
		this.compileActiveAttributes();
	}

	public syncThemeMode(): void {
		this.isDarkMode = document.body.hasClass("theme-dark");
	}

	/**
	 * Atomiserer komplekse brukerregler til et globalt Flyweight-register med unike tall-ID-er.
	 * Håndterer Light- og Dark-mode som separate, lynraske atomer.
	 */
	public compileActiveAttributes(): void {
		this.activeAttributesSet.clear();
		this.activeAttributesArray = [];
		
		this.activeSemanticClassesSet.clear();
		this.activePresentationAttributesSet.clear();
	
		this.activeHyphenatedKeysArray = ["tags", "path", "data-href"];
		this.ruleRegistry.clear();
		
		const selectorsProxy = this.plugin.settings?.selectors;
		if (!Array.isArray(selectorsProxy)) return;
		
		const len = selectorsProxy.length;
		let ruleIdCounter = 1; 

		for (let i = 0; i < len; i++) {
			const selector: CSSLink | null = selectorsProxy[i] ?? null;
			if (selector === null) continue;

			if (selector.type === "attribute") {
				const attrName: unknown = selector.name;
				if (typeof attrName === "string" && attrName.length > 0) {
					this.activeAttributesSet.add(attrName);
					const cleaned: string = cleanAttributeKey(attrName);
					if (cleaned.length > 0 && !this.activeHyphenatedKeysArray.includes(cleaned)) {
						this.activeHyphenatedKeysArray.push(cleaned);
					}
				}
			}

			let semanticName = "";
			if (selector.type === "attribute" && typeof selector.name === "string") {
				const cleanValue = typeof selector.value === "string" ? cleanAttributeKey(selector.value) : "value";
				semanticName = `scl-match-${cleanAttributeKey(selector.name)}-${cleanValue}`;
			} else if (selector.type === "tag" && typeof selector.value === "string") {
				semanticName = `scl-match-tag-${cleanAttributeKey(selector.value)}`;
			} else if (typeof selector.name === "string") {
				semanticName = `scl-rule-${cleanAttributeKey(selector.name)}`;
			} else {
				semanticName = `scl-rule-atom-${ruleIdCounter}`;
			}

			this.activeSemanticClassesSet.add(semanticName);

			if (selector.iconBefore && selector.iconBefore.length > 0) {
				this.activePresentationAttributesSet.add("--scl-icon-before");
			}
			if (selector.iconAfter && selector.iconAfter.length > 0) {
				this.activePresentationAttributesSet.add("--scl-icon-after");
			}

			const lightId = ruleIdCounter++;
			selector._flyweightIdLight = lightId;
			this.ruleRegistry.set(lightId, {
				semanticClass: semanticName,
				color: selector.lightColor || "",
				backgroundColor: selector.lightBgColor || "",
				fontWeight: selector.fontWeight || "normal",
				fontStyle: selector.fontStyle || "normal",
				iconBefore: selector.iconBefore || "",
				iconAfter: selector.iconAfter || "",
				classes: [semanticName]
			});

			const darkId = ruleIdCounter++;
			selector._flyweightIdDark = darkId;
			this.ruleRegistry.set(darkId, {
				semanticClass: semanticName,
				color: selector.darkColor || "",
				backgroundColor: selector.darkBgColor || "",
				fontWeight: selector.fontWeight || "normal",
				fontStyle: selector.fontStyle || "normal",
				iconBefore: selector.iconBefore || "",
				iconAfter: selector.iconAfter || "",
				classes: [semanticName]
			});
		}

		this.activeAttributesArray = Array.from(this.activeAttributesSet);
	}

	public rebuildRuleEngine(): void {
		this.compileActiveAttributes();
		this.plugin.cacheManager.bumpRuleConfigVersion();
	}

	/**
	 * Henter stil-oppløsningen direkte basert på ferdig oppslåtte attributter.
	 * Isolert for å tillate gjenbruk fra popup-kontekster uten redundant metadata-skanning.
	 */
	public getResolutionFromAttrs(
		dest: TFile,
		rawProps: Record<string, string>,
		visibleText: string,
		includeTagMatchClasses = true
	): FlyweightResponse {
		const ruleVersion: number = this.plugin.cacheManager.getRuleConfigVersion();
		const isDark = document.body.hasClass("theme-dark");

		const resolution = resolveRuleResolution({
			compiledRules: this.plugin.cacheManager.compiledRules,
			resolvedAttrs: rawProps,
			isDark,
			includeTagMatchClasses,
			visibleText: visibleText
		});
		
		const targetSignature: string = `${ruleVersion}|${resolution.matchedFlyweightIdsSignature}|${dest.path}`;
		return buildFlyweightResponse(resolution, targetSignature);
	}

	public getTagResolution(rawTag: string, visibleText: string): FlyweightResponse {
		const ruleVersion: number = this.plugin.cacheManager.getRuleConfigVersion();
		const isDark = document.body.hasClass("theme-dark");

		const cleanTag = rawTag.startsWith("#") ? rawTag : `#${rawTag}`;
		this.reusableTagProps["tags"] = cleanTag;

		const resolution = resolveRuleResolution({
			compiledRules: this.plugin.cacheManager.compiledTagRules,
			resolvedAttrs: this.reusableTagProps,
			isDark,
			includeTagMatchClasses: true,
			visibleText
		});

		const tagSignature: string = `tag|${ruleVersion}|${isDark ? "dark" : "light"}|${resolution.matchedFlyweightIdsSignature}|${cleanTag}`;
		return buildFlyweightResponse(resolution, tagSignature);
	}

	public getResolution(pathOrFile: string | TFile, visibleText: string): FlyweightResponse {
		const ruleVersion: number = this.plugin.cacheManager.getRuleConfigVersion();
		const isDark = document.body.hasClass("theme-dark");

		// 1. FAST PATH: Hvis visningslaget allerede har sendt oss en ferdig TFile
		if (pathOrFile instanceof TFile) {
			const rawProps = fetchTargetAttributesCached(this.app, this.plugin, pathOrFile, this.plugin.attrCycleCache);
			return this.getResolutionFromAttrs(pathOrFile, rawProps, visibleText, true);
		}

		// 2. SLOW PATH: Fallback hvis vi kun mottar en rå streng-sti
		const cleanPath: string = extractCleanLinkPath(pathOrFile);

		if (cleanPath.length === 0) {
			return { 
				hasMatch: false, 
				signature: `v${ruleVersion}||empty`, 
				classes: EMPTY_CLASSES,
				styles: EMPTY_STYLES
			};
		}

		if (cleanPath.startsWith("virtual://preview/")) {
			return resolveVirtualPreviewResolution(this.plugin, cleanPath, visibleText, ruleVersion, isDark);
		}

		const dest = this.app.metadataCache.getFirstLinkpathDest(getLinkpath(cleanPath), "") ?? null;
		
		if (dest === null) {
			return { 
				hasMatch: false, 
				signature: `v${ruleVersion}||${cleanPath}`, 
				classes: EMPTY_CLASSES,
				styles: EMPTY_STYLES
			};
		}

		const rawProps = fetchTargetAttributesCached(this.app, this.plugin, dest, this.plugin.attrCycleCache);
		return this.getResolutionFromAttrs(dest, rawProps, visibleText, true);
	}

	/**
	 * Varmer opp cachen for en TFile, kjører regelmotor + ikon-deduplisering mot visibleText,
	 * og returnerer pekeren til den statiske SHARED_PRESENTATION_POOL uten heap-allokering.
	 */
	public prepareLinkPresentation(file: TFile, visibleText: string): PreAllocatedPresentation {
		const rawProps = fetchTargetAttributesCached(
			this.app,
			this.plugin,
			file,
			this.plugin.attrCycleCache
		);

		const resolution = this.getResolutionFromAttrs(file, rawProps, visibleText, true);
		return populatePresentationPool(resolution);
	}

	public async prepareBatchForExternal<T>(
		items: Iterable<T>,
		getFile: (item: T) => TFile,
		getVisibleText: (item: T) => string,
		onItemPrepared: (item: T, pool: PreAllocatedPresentation) => void,
		budgetMs = 5
	): Promise<void> {
		if (this.plugin.cacheManager.compiledRules.length === 0) return;

		let sliceStart = performance.now();

		for (const item of items) {
			const pool = this.prepareLinkPresentation(getFile(item), getVisibleText(item));
			onItemPrepared(item, pool);

			if (performance.now() - sliceStart >= budgetMs) {
				await new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()));
				sliceStart = performance.now();
			}
		}
	}

	public destroy(): void {
		this.activeAttributesSet.clear();
		this.activeSemanticClassesSet.clear();
		this.activePresentationAttributesSet.clear();
		this.ruleRegistry.clear();
		this.activeAttributesArray = [];
		this.activeHyphenatedKeysArray = [];
	}
}


