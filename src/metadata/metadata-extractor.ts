// src/metadata/metadata-extractor.ts

import { App, getAllTags, TFile } from "obsidian";
import { cleanAttributeKey, normalizeCachePath, parseSpaceSeparatedTokens } from "../utils/shared-utils";
import ResuperchargedLinks from "../core/main";
import { DataviewAPI, getDataviewApiInstance } from "./obsidian-framework-bridge";

export type AttrCache = Map<string, Record<string, string>>;

const REUSABLE_SEEN_TAGS: Set<string> = new Set<string>();
const REUSABLE_RAW_VALUES: Record<string, string> = Object.create(null) as Record<string, string>;
const REUSABLE_FOUND_KEYS: string[] = [];

let cachedDvApi: DataviewAPI | null = null;

/**
 * Safely resolves, caches, and validates the Dataview global API instance.
 */
function getDataviewApi(app: App): DataviewAPI | null {
	const liveApi: DataviewAPI | null = getDataviewApiInstance(app);
	
	if (liveApi === null) {
		cachedDvApi = null;
		return null;
	}

	if (cachedDvApi !== null && cachedDvApi === liveApi) {
		return cachedDvApi;
	}

	cachedDvApi = liveApi;
	return cachedDvApi;
}

/**
 * Gathers and compiles all targeted user metadata attributes synchronously from a document instance.
 * Optimized with mechanical sympathy for V8 execution and zero transient buffer allocations.
 */
export function fetchTargetAttributesSync(
	app: App,
	plugin: ResuperchargedLinks,
	dest: TFile,
	addDataHref: boolean
): Record<string, string> {
	const hyphenatedProps: Record<string, string> = Object.create(null) as Record<string, string>;

	const pluginInstance: ResuperchargedLinks | null = plugin ?? null;
	if (pluginInstance === null || !pluginInstance.settings) return hyphenatedProps;

	const settings = pluginInstance.settings;
	const cache = app.metadataCache.getFileCache(dest) ?? null;
	if (cache === null) return hyphenatedProps;

	const activeAttributes: string[] = pluginInstance.flyweightEngine.activeAttributesArray;
	const activeAttrsLen = activeAttributes.length;

	REUSABLE_SEEN_TAGS.clear();
	let foundKeysCount = 0;
	let compiledTags = "";

	// 1. Frontmatter
	if (cache.frontmatter !== null && cache.frontmatter !== undefined && activeAttrsLen > 0) {
		const fm = cache.frontmatter as Record<string, unknown>;

		for (let i = 0; i < activeAttrsLen; i++) {
			const attribute = activeAttributes[i] ?? null;
			if (attribute === null) continue;

			const value: unknown = fm[attribute] ?? null;
			if (value === null) continue;

			if (attribute === "tag" || attribute === "tags") {
				const frontmatterTags: string[] = parseSpaceSeparatedTokens(String(value));
				const fmTagsLen = frontmatterTags.length;
				for (let j = 0; j < fmTagsLen; j++) {
					const t: string | null = frontmatterTags[j] ?? null;
					if (t !== null && t.length > 0 && !REUSABLE_SEEN_TAGS.has(t)) {
						REUSABLE_SEEN_TAGS.add(t);
						compiledTags += (compiledTags.length === 0 ? "" : " ") + t;
					}
				}
			} else {
				REUSABLE_RAW_VALUES[attribute] = String(value);
				REUSABLE_FOUND_KEYS[foundKeysCount++] = attribute;
			}
		}
	}

	// 2. Native Obsidian Tags
	const allTags: string[] = getAllTags(cache) ?? [];
	const allTagsLen = allTags.length;
	for (let j = 0; j < allTagsLen; j++) {
		const rawTagNode: string | null = allTags[j] ?? null;
		if (rawTagNode !== null) {
			const cacheTags: string[] = parseSpaceSeparatedTokens(rawTagNode);
			const cacheTagsLen = cacheTags.length;
			for (let k = 0; k < cacheTagsLen; k++) {
				const cleanCacheTag: string | null = cacheTags[k] ?? null;
				if (cleanCacheTag !== null && cleanCacheTag.length > 0 && !REUSABLE_SEEN_TAGS.has(cleanCacheTag)) {
					REUSABLE_SEEN_TAGS.add(cleanCacheTag);
					compiledTags += (compiledTags.length === 0 ? "" : " ") + cleanCacheTag;
				}
			}
		}
	}

	// 3. Dataview Inline Fields
	if (settings.getFromInlineField) {
		const api: DataviewAPI | null = getDataviewApi(app);
		if (api !== null) {
			const page: Record<string, unknown> | null = api.page(dest.path) ?? null;
			if (page !== null) {
				for (let i = 0; i < activeAttrsLen; i++) {
					const field = activeAttributes[i] ?? null;
					if (field === null) continue;

					// Skip if already resolved from frontmatter
					if (REUSABLE_RAW_VALUES[field] !== undefined) continue;

					const value: unknown = page[field] ?? null;
					if (value !== null) {
						REUSABLE_RAW_VALUES[field] = String(value);
						REUSABLE_FOUND_KEYS[foundKeysCount++] = field;
					}
				}
			}
		}
	}

	// 4. Populate final prototype-less object using only discovered keys, then clear staging slots
	for (let i = 0; i < foundKeysCount; i++) {
		const key = REUSABLE_FOUND_KEYS[i] ?? null;
		if (key !== null) {
			const value = REUSABLE_RAW_VALUES[key];
			delete REUSABLE_RAW_VALUES[key];
			REUSABLE_FOUND_KEYS[i] = "";

			if (value !== undefined) {
				const cleanKey: string = cleanAttributeKey(key);
				if (cleanKey.length > 0) {
					hyphenatedProps[cleanKey] = value;
				}
			}
		}
	}

	if (compiledTags.length > 0) hyphenatedProps.tags = compiledTags;
	if (addDataHref) hyphenatedProps["data-href"] = dest.basename;
	hyphenatedProps.path = dest.path;

	return hyphenatedProps;
}

export function fetchTargetAttributesCached(
	app: App,
	plugin: ResuperchargedLinks,
	dest: TFile,
	cache: AttrCache
): Record<string, string> {
	const ruleConfigVersion: number = plugin.cacheManager.getRuleConfigVersion();
	const normalizedPath: string = normalizeCachePath(dest.path);

	// Pure file tracking independent of layout context
	const cleanKey: string = `${ruleConfigVersion}-${normalizedPath}`;
	const hit: Record<string, string> | null = cache.get(cleanKey) ?? null;

	if (hit !== null) {
		const tracker = plugin.telemetry;
		if (tracker !== null) {
			tracker.logHit();
		}
		plugin.cacheManager.touchAttrCacheKey(cleanKey);
		return hit;
	}

	const tracker = plugin.telemetry;
	if (tracker !== null) {
		tracker.logMiss();
	}

	// Fetch pure metadata (always invoke sync without addDataHref payload inside)
	const resolved: Record<string, string> = fetchTargetAttributesSync(app, plugin, dest, false);

	cache.set(cleanKey, resolved);
	plugin.cacheManager.touchAttrCacheKey(cleanKey);
	plugin.cacheManager.registerIndexedKey(normalizedPath, cleanKey);

	return resolved;
}

/**
 * HIGH-PERFORMANCE FLATTENING: Transforms raw file metadata records into normalized data attributes.
 * Consolidated into the metadata module to eliminate standalone file noise while keeping V8 engine optimal.
 */
export function mapRawAttrsToDataAttrs(rawAttrs: Record<string, string>): Record<string, string> {
	const domAttributes: Record<string, string> = Object.create(null) as Record<string, string>;
	
	const keys = Object.keys(rawAttrs);
	const keysLen = keys.length;
	
	for (let i = 0; i < keysLen; i++) {
		const key = keys[i];
		
		if (key !== undefined) {
			if (key === "iconBefore" || key === "iconAfter" || key === "color") {
				continue;
			}
			const val = rawAttrs[key]; 
			
			if (val !== undefined && val !== null && val.length > 0) {
				domAttributes[`data-link-${key}`] = val;
			}
		}
	}
	return domAttributes;
}
