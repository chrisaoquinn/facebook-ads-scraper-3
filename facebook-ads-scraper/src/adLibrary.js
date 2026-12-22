import { ORIGIN } from './input.js';
import { findAd, findDetails, findResults, graphqlErrors, jsonFromGraphql, jsonFromHtml, pageIdFromHtml } from './parse.js';

/** The page did not give usable data. Worth another try with a new session. */
export class RetryableError extends Error {}

const GRAPHQL = /\/api\/graphql\/?(\?|$)/;
const SKIPPED = new Set(['image', 'media', 'font']);
const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

/** One browser tab on the Ad Library, with everything it needs for one search. */
export class AdLibraryTab {
    static async open(browser, { proxy, log, timeouts = {} }) {
        const context = await browser.newContext({ proxy, locale: 'en-US', viewport: { width: 1280, height: 900 } });
        const page = await context.newPage();
        const tab = new AdLibraryTab();
        Object.assign(tab, {
            context, page, log, queue: [], documents: [], searchTemplate: null, detailsTemplate: null, detailsFailed: false,
            timeouts: { load: 60_000, refused: 10_000, scroll: 20_000, details: 15_000, pause: 700, ...timeouts },
        });
        // Pictures and videos are never needed: their links are in the data. Skipping them saves proxy traffic.
        await page.route('**/*', (route) => (SKIPPED.has(route.request().resourceType()) ? route.abort() : route.continue()));
        page.on('request', (request) => tab.onRequest(request));
        page.on('response', (response) => tab.onResponse(response).catch(() => {}));
        return tab;
    }

    async close() {
        await this.context.close().catch(() => {});
    }

    onRequest(request) {
        if (!GRAPHQL.test(request.url())) return;
        const body = request.postData();
        if (!body) return;
        const form = new URLSearchParams(body);
        let variables;
        try { variables = JSON.parse(form.get('variables')); } catch { return; }
        const name = form.get('fb_api_req_friendly_name') ?? '';
        const template = { body, headers: { 'x-fb-lsd': form.get('lsd') ?? '', 'x-fb-friendly-name': name } };
        if (/AdLibrarySearchPagination/.test(name)) this.searchTemplate = template;
        else if (/AdDetails/.test(name) && variables?.adArchiveID) this.detailsTemplate = template;
    }

    async onResponse(response) {
        const isDocument = response.request().resourceType() === 'document' && response.frame() === this.page.mainFrame();
        if (isDocument) {
            if (response.status() >= 300 && response.status() < 400) return;
            const html = await response.text();
            const json = jsonFromHtml(html);
            this.documents.push({ status: response.status(), html, json });
            this.queue.push(...findResults(json));
        } else if (GRAPHQL.test(response.url())) {
            if (this.replaying) return; // replay() reads its own response
            this.queue.push(...findResults(jsonFromGraphql(await response.text())));
        }
    }

    async waitFor(check, ms) {
        const end = Date.now() + ms;
        for (;;) {
            const value = check();
            if (value) return value;
            if (Date.now() > end || this.page.isClosed()) return null;
            await sleep(100);
        }
    }

    async goto(url) {
        try {
            await this.page.goto(url, { waitUntil: 'domcontentloaded', timeout: this.timeouts.load });
        } catch (error) {
            throw new RetryableError(`Page did not load: ${error.message.split('\n')[0]}`);
        }
    }

    blockedReason() {
        const last = this.documents.at(-1);
        if (/\/login|\/checkpoint/.test(this.page.url())) return 'Facebook asked for a login';
        if (last && last.status >= 400) return `Facebook answered with status ${last.status}`;
        return 'the page had no search results in it';
    }

    /** Yields batches of raw ads, in the Ad Library's order, until the search ends. */
    async* search(url) {
        await this.goto(url);
        // A refused page rarely recovers, so do not spend the whole waiting time on it.
        const giveUp = Date.now() + this.timeouts.refused;
        const refused = () => Date.now() > giveUp && this.documents.at(-1)?.status >= 400;
        let batch = await this.waitFor(() => this.queue.shift() ?? (refused() && 'refused'), this.timeouts.load);
        if (!batch || batch === 'refused') throw new RetryableError(this.blockedReason());
        yield batch.ads;

        while (batch.hasNext) {
            // Once the page has shown us its request, only follow our own cursor.
            const next = this.searchTemplate ? await this.replaySearch(batch.cursor) : await this.scroll();
            if (!next) throw new RetryableError('the next batch of ads did not load');
            batch = next;
            yield batch.ads;
        }
    }

    /** Lets the page load its next batch by itself. This also shows us the request it uses. */
    async scroll() {
        const end = Date.now() + this.timeouts.scroll;
        while (Date.now() < end) {
            await this.page.evaluate(() => {
                window.scrollTo(0, Math.max(0, document.documentElement.scrollHeight - window.innerHeight * 2));
                window.scrollTo(0, document.documentElement.scrollHeight);
            });
            const batch = await this.waitFor(() => this.queue.shift(), 2000);
            if (batch) return batch;
        }
        return null;
    }

    /** Repeats a request the page made itself, with some variables changed. */
    async replay(template, changes) {
        const form = new URLSearchParams(template.body);
        const variables = JSON.parse(form.get('variables'));
        for (const [key, value] of Object.entries(changes)) if (key in variables) variables[key] = value;
        form.set('variables', JSON.stringify(variables));
        this.replaying = true;
        try {
            const result = await this.page.evaluate(async ({ body, headers }) => {
                const response = await fetch('/api/graphql/', {
                    method: 'POST',
                    credentials: 'include',
                    headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers },
                    body,
                    signal: AbortSignal.timeout(30_000),
                });
                return { status: response.status, text: await response.text() };
            }, { body: form.toString(), headers: template.headers });
            return { status: result.status, json: jsonFromGraphql(result.text) };
        } catch (error) {
            return { status: 0, json: [], error: error.message.split('\n')[0] };
        } finally {
            this.replaying = false;
        }
    }

    async replaySearch(cursor) {
        for (let attempt = 1; attempt <= 3; attempt++) {
            await sleep(this.timeouts.pause * attempt ** 2);
            const { status, json, error } = await this.replay(this.searchTemplate, { cursor });
            const [batch] = findResults(json);
            if (batch) return batch;
            this.log.debug(`Next batch failed (attempt ${attempt}): ${error ?? (graphqlErrors(json).join('; ') || `status ${status}`)}`);
        }
        return null;
    }

    /** The raw ad behind an ad link (?id=...), or null when the Ad Library no longer has it. */
    async singleAd(url, adId) {
        await this.goto(url);
        const lookup = () => {
            for (const doc of this.documents) {
                const ad = findAd(doc.json, adId);
                if (ad) return { ad };
            }
            for (const batch of this.queue) {
                const ad = batch.ads.find((a) => String(a.ad_archive_id) === adId);
                if (ad) return { ad };
            }
            return null;
        };
        const found = await this.waitFor(lookup, this.timeouts.scroll);
        if (found) return found.ad;
        if (this.queue.length) return null;
        throw new RetryableError(this.blockedReason());
    }

    /** Raw details of an ad from the open search, or null. */
    async details(ad) {
        if (this.detailsFailed) return null;
        if (!this.detailsTemplate) {
            // Open the panel once: this shows us the request, which is then repeated for every ad.
            const button = this.page.getByRole('button', { name: 'See ad details' }).first();
            await button.click({ timeout: this.timeouts.details }).catch(() => {});
            await this.waitFor(() => this.detailsTemplate, this.timeouts.details);
            await this.page.keyboard.press('Escape').catch(() => {});
            if (!this.detailsTemplate) {
                this.detailsFailed = true;
                this.log.warning('Could not open the ad details panel. These ads are saved with "details": null.');
                return null;
            }
        }
        for (let attempt = 1; attempt <= 3; attempt++) {
            await sleep(this.timeouts.pause * attempt ** 2);
            const { json } = await this.replay(this.detailsTemplate, {
                adArchiveID: ad.adArchiveId,
                pageID: ad.pageId,
                isAdNonPolitical: !ad.categories.some((c) => /POLITICAL/i.test(c)),
                isAdNotAAAEligible: ad.isAaaEligible !== true,
            });
            const details = findDetails(json);
            if (details) return details;
        }
        this.log.warning(`Could not read the details of ad ${ad.adArchiveId}.`);
        return null;
    }

    /** Opens a Facebook Page and reads its numeric id. */
    async resolvePageId(ref) {
        await this.goto(ref.open);
        const id = await this.waitFor(() => {
            for (const doc of this.documents) {
                const found = pageIdFromHtml(doc.html);
                if (found) return found;
            }
            return null;
        }, 5000);
        return id ?? ref.idInUrl ?? null;
    }

    /** Second way to find a Page: search the Ad Library for its @name and compare Page links. */
    async findPageByHandle(handle) {
        const params = new URLSearchParams({
            active_status: 'all', ad_type: 'all', country: 'ALL', media_type: 'all', search_type: 'keyword_unordered', q: handle, locale: 'en_US',
        });
        let batches = 0;
        for await (const ads of this.search(`${ORIGIN}/ads/library/?${params}`)) {
            for (const ad of ads) {
                const path = ad.snapshot?.page_profile_uri?.match(/facebook\.com\/([^/?#]+)/i)?.[1];
                if (path?.toLowerCase() === handle) return String(ad.page_id);
            }
            if (++batches >= 5) break;
        }
        return null;
    }
}
