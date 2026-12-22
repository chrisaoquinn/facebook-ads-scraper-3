import { AdLibraryTab, RetryableError } from './adLibrary.js';
import { adLibraryUrl, pageAdsUrl, pageRef, searchTermUrl } from './input.js';
import { adText, keywordMatcher } from './match.js';
import { normalizeAd, normalizeDetails } from './parse.js';

const MAX_TRIES = 6;
/** With the advertiser limit on: give up on a search after this many ads in a row from advertisers that are already full. */
export const MAX_FRUITLESS_ADS = 3000;
/** The same for ads without the main keyword. Meta puts looser matches further down, so this can be shorter. */
export const MAX_UNMATCHED_ADS = 1000;
/** A search that keeps sending ads we already have is over. */
const MAX_REPEATED_BATCHES = 5;

/**
 * Runs one search and saves its ads.
 * progress: { saved, skipped, seen: {id: 1}, done } - persisted, so a restart carries on without duplicates.
 */
export async function runSearch(search, { settings, limiter, progress, newTab, save, log }) {
    const { filters, maxAds, includeAdDetails } = settings;
    progress.saved ??= 0;
    progress.skipped ??= 0;
    progress.unmatched ??= 0;
    progress.seen ??= {};
    const reachedMax = () => maxAds > 0 && progress.saved >= maxAds;

    const mains = (search.mustContain ?? settings.mainKeywords ?? []).map(keywordMatcher);
    const phrase = search.phrase ? keywordMatcher(search.phrase) : null;
    const matches = (ad) => {
        if (!mains.length && !phrase) return true;
        const text = adText(ad);
        return (!mains.length || mains.some((m) => m(text))) && (!phrase || phrase(text));
    };

    let tries = 0;
    let emptyTries = 0;
    let target = null;

    while (!progress.done) {
        let tab = null;
        const savedBefore = progress.saved;
        const seenBefore = Object.keys(progress.seen).length;
        try {
            if (reachedMax()) break;
            target ??= await findTarget(search, filters, newTab, log);
            if (target.pageId && limiter.isFull(target.pageId)) {
                log.info(`"${search.value}": this advertiser already reached the limit of ${limiter.limit}.`);
                break;
            }
            tab = await newTab();

            const handleBatch = async (rawAds) => {
                const keep = [];
                let fresh = 0;
                for (const raw of rawAds) {
                    if (reachedMax() || (maxAds > 0 && progress.saved + keep.length >= maxAds)) break;
                    const id = String(raw.ad_archive_id);
                    if (progress.seen[id]) continue;
                    progress.seen[id] = 1;
                    fresh++;
                    const ad = normalizeAd(raw, search);
                    // Checked first, so an ad that does not match never uses up its advertiser's limit.
                    if (!target.adId && !matches(ad)) progress.unmatched++;
                    else if (limiter.accept(ad)) keep.push(ad);
                    else progress.skipped++;
                }
                if (includeAdDetails) {
                    for (const ad of keep) {
                        const details = await tab.details(ad);
                        if (details) ad.details = normalizeDetails(details);
                    }
                }
                if (keep.length) await save(keep);
                progress.saved += keep.length;
                return { kept: keep.length, fresh };
            };

            if (target.adId) {
                const raw = await tab.singleAd(target.url, target.adId);
                if (raw) await handleBatch([raw]);
                else log.warning(`Ad ${target.adId} is not in the Ad Library.`);
                break;
            }

            let total = 0;
            let fruitless = 0;
            let repeated = 0;
            for await (const rawAds of tab.search(target.url)) {
                total += rawAds.length;
                const { kept, fresh } = await handleBatch(rawAds);
                fruitless = kept ? 0 : fruitless + fresh;
                repeated = fresh ? 0 : repeated + 1;
                log.info(`"${search.value}": ${progress.saved} ads saved${progress.skipped ? `, ${progress.skipped} skipped by the advertiser limit` : ''}${progress.unmatched ? `, ${progress.unmatched} without the keywords` : ''}.`);
                if (reachedMax()) break;
                if (target.pageId && limiter.isFull(target.pageId)) break;
                if (repeated >= MAX_REPEATED_BATCHES) break;
                const filtered = mains.length || phrase;
                if ((filtered && fruitless >= MAX_UNMATCHED_ADS) || (limiter.enabled && fruitless >= MAX_FRUITLESS_ADS)) {
                    log.warning(`"${search.value}": stopped early. None of the last ${fruitless} ads could be used (${filtered ? 'keywords missing or ' : ''}advertiser already at the limit).`);
                    break;
                }
            }
            // A blocked session can look like an empty search, so check once more.
            if (!total && !progress.saved && ++emptyTries < 2) continue;
            if (!total && !progress.saved) log.warning(`"${search.value}": the Ad Library lists no ads for this search.`);
            break;
        } catch (error) {
            if (!(error instanceof RetryableError) && !/closed|crashed|Execution context/i.test(error.message)) throw error;
            // Count tries only while nothing new comes in, so long searches are not cut short.
            if (progress.saved > savedBefore || Object.keys(progress.seen).length > seenBefore) tries = 0;
            if (++tries >= MAX_TRIES) throw new Error(`gave up after ${MAX_TRIES} tries: ${error.message}`);
            log.warning(`"${search.value}": ${error.message}. Trying again with a new session (${tries}/${MAX_TRIES - 1}).`);
            await new Promise((resolve) => { setTimeout(resolve, settings.retryPause ?? 2000 * tries); });
        } finally {
            await tab?.close();
        }
    }
    progress.done = true;
    progress.seen = {}; // no longer needed; keeps the saved state small
}

async function findTarget(search, filters, newTab, log) {
    if (search.type === 'searchTerm') return { url: searchTermUrl(search.query ?? search.value, search.query ? { ...filters, exactPhrase: false } : filters) };
    if (search.type === 'adLibraryUrl') return adLibraryUrl(search.value, filters);

    const ref = pageRef(search.value);
    let { pageId } = ref;
    if (!pageId) {
        const tab = await newTab();
        try {
            pageId = await tab.resolvePageId(ref);
        } finally {
            await tab.close();
        }
    }
    if (!pageId && ref.handle) {
        const tab = await newTab();
        try {
            pageId = await tab.findPageByHandle(ref.handle);
        } finally {
            await tab.close();
        }
    }
    if (!pageId) throw new RetryableError('could not find the Page id (the numeric id from an Ad Library link always works)');
    log.info(`"${search.value}": Page id ${pageId}.`);
    return { url: pageAdsUrl(pageId, filters), pageId };
}

export { AdLibraryTab };
