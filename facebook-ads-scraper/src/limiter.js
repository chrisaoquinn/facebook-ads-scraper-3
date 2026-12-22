/**
 * Caps how many ads are kept from each advertiser over the whole run.
 * `state` is a plain object, so it can be persisted and survive a migration.
 */
export class AdvertiserLimiter {
    constructor(limit, state = {}) {
        this.limit = limit;
        this.counts = (state.counts ??= {});
        this.ids = (state.ids ??= {});
    }

    get enabled() {
        return this.limit > 0;
    }

    static keyOf(ad) {
        if (ad.pageId) return `id:${ad.pageId}`;
        if (ad.pageName) return `name:${ad.pageName.trim().toLowerCase()}`;
        return null;
    }

    isFull(pageId) {
        return this.enabled && (this.counts[`id:${pageId}`] ?? 0) >= this.limit;
    }

    /** Returns true and counts the ad if it may be kept. */
    accept(ad) {
        if (!this.enabled) return true;
        // The same ad found by two searches must not use up two slots.
        if (this.ids[ad.adArchiveId]) return false;
        const key = AdvertiserLimiter.keyOf(ad);
        if (key) {
            const count = this.counts[key] ?? 0;
            if (count >= this.limit) return false;
            this.counts[key] = count + 1;
        }
        this.ids[ad.adArchiveId] = 1;
        return true;
    }
}
