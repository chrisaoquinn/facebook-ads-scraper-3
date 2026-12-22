/** Visits every object nested in a JSON value. Return true from `visit` to skip an object's children. */
function walk(value, visit) {
    const stack = [value];
    while (stack.length) {
        const v = stack.pop();
        if (!v || typeof v !== 'object') continue;
        if (!Array.isArray(v) && visit(v)) continue;
        const children = Array.isArray(v) ? v : Object.values(v);
        for (let i = children.length - 1; i >= 0; i--) stack.push(children[i]);
    }
}

/** All JSON blobs embedded in a Facebook page. */
export function jsonFromHtml(html) {
    const blobs = [];
    for (const [, body] of html.matchAll(/<script\b[^>]*\btype="application\/json"[^>]*>([\s\S]*?)<\/script>/g)) {
        try { blobs.push(JSON.parse(body)); } catch { /* not JSON */ }
    }
    return blobs;
}

/** GraphQL responses can hold several JSON documents, one per line. */
export function jsonFromGraphql(text) {
    const body = text.replace(/^for \(;;\);/, '');
    try { return [JSON.parse(body)]; } catch { /* several documents */ }
    const docs = [];
    for (const line of body.split('\n')) {
        if (!line.trim()) continue;
        try { docs.push(JSON.parse(line)); } catch { /* incomplete line */ }
    }
    return docs;
}

/** Search results in any JSON: [{ ads: [raw], cursor, hasNext }]. */
export function findResults(json) {
    const found = [];
    walk(json, (o) => {
        const c = o.search_results_connection;
        if (!c || typeof c !== 'object' || !Array.isArray(c.edges)) return false;
        found.push({
            ads: c.edges.flatMap((e) => e?.node?.collated_results ?? []).filter((ad) => ad?.ad_archive_id),
            cursor: c.page_info?.end_cursor ?? null,
            hasNext: Boolean(c.page_info?.has_next_page && c.page_info?.end_cursor),
        });
        return true;
    });
    return found;
}

export function findAd(json, adId) {
    let ad = null;
    walk(json, (o) => {
        if (!ad && String(o.ad_archive_id ?? '') === adId && o.snapshot) ad = o;
        return Boolean(ad);
    });
    return ad;
}

export function findDetails(json) {
    let details = null;
    walk(json, (o) => {
        if (!details && o.ad_details && typeof o.ad_details === 'object') details = o.ad_details;
        return Boolean(details);
    });
    return details;
}

export function graphqlErrors(json) {
    const messages = [];
    for (const doc of [json].flat()) {
        for (const e of doc?.errors ?? []) messages.push(e?.message ?? 'unknown error');
        if (doc?.error) messages.push(doc.errorSummary ?? `error ${doc.error}`);
    }
    return messages;
}

/** The numeric Page id in a Facebook Page's HTML. */
export function pageIdFromHtml(html) {
    const patterns = [
        /"delegate_page":\{[^{}]*?"id":"(\d+)"/,
        /"delegate_page_id":"(\d+)"/,
        /"associated_page_id":"(\d+)"/,
        /"pageID":"(\d+)"/,
        /fb:\/\/page\/\??(?:id=)?(\d+)/,
    ];
    for (const p of patterns) {
        const id = html.match(p)?.[1];
        if (id && id !== '0') return id;
    }
    return null;
}

const text = (v) => {
    const s = v && typeof v === 'object' ? v.text ?? v.markup?.__html ?? null : v;
    return s === undefined || s === null || s === '' ? null : String(s);
};
const str = (v) => (v === undefined || v === null || v === '' ? null : String(v));
const num = (v) => (v === undefined || v === null || v === '' || Number.isNaN(Number(v)) ? null : Number(v));
const int = (v) => (num(v) === null ? null : Math.round(num(v)));
const bool = (v) => (typeof v === 'boolean' ? v : null);
const time = (s) => (num(s) ? new Date(num(s) * 1000).toISOString() : null);
const list = (v) => (Array.isArray(v) ? v : []);

/** "$100K-$125K", ">1M", "<$100" or { lower_bound, upper_bound } -> { text, lowerBound, upperBound }. */
export function parseRange(value) {
    if (value === undefined || value === null || value === '') return null;
    if (typeof value === 'object') {
        const lowerBound = num(value.lower_bound);
        const upperBound = num(value.upper_bound);
        const label = text(value.text);
        if (lowerBound === null && upperBound === null) return label ? parseRange(label) : null;
        return { text: label ?? (upperBound === null ? `>${lowerBound}` : `${lowerBound ?? 0}-${upperBound}`), lowerBound, upperBound };
    }
    const label = String(value).trim();
    const scale = { K: 1e3, M: 1e6, B: 1e9 };
    const numbers = [...label.matchAll(/(\d[\d,]*(?:\.\d+)?)\s*([KMB])?/gi)]
        .map(([, n, unit]) => Math.round(Number(n.replace(/,/g, '')) * (scale[unit?.toUpperCase()] ?? 1)));
    let [lowerBound = null, upperBound = null] = numbers;
    if (numbers.length === 1) {
        if (/^\s*[<≤]/.test(label)) [lowerBound, upperBound] = [0, numbers[0]];
        else if (!/[>≥+]/.test(label)) upperBound = lowerBound;
    }
    return { text: label, lowerBound, upperBound };
}

const image = (i) => ({ originalUrl: str(i?.original_image_url), resizedUrl: str(i?.resized_image_url) });

function contact(snapshot, raw) {
    let found = null;
    walk([snapshot.additional_info, raw.advertiser_contact, raw.finserv_ad_data], (o) => {
        const c = {
            phone: str(o.phone ?? o.phone_number),
            email: str(o.email),
            website: str(o.website ?? o.website_url),
            address: text(o.address),
            submittedOn: str(o.submitted_on ?? o.submittedOn),
        };
        if (!found && (c.phone || c.email || c.website || c.address)) found = c;
        return Boolean(found);
    });
    return found;
}

export function normalizeAd(raw, source, scrapedAt = new Date().toISOString()) {
    const s = raw.snapshot ?? {};
    const id = str(raw.ad_archive_id);
    const partner = s.branded_content;
    return {
        adArchiveId: id,
        adId: str(raw.ad_id),
        url: id && `https://www.facebook.com/ads/library/?id=${id}`,
        pageId: str(raw.page_id ?? s.page_id),
        pageName: str(raw.page_name ?? s.page_name ?? s.current_page_name),
        pageUrl: str(s.page_profile_uri),
        pageProfilePictureUrl: str(s.page_profile_picture_url),
        pageLikeCount: int(s.page_like_count),
        pageCategories: list(s.page_categories).map(text),
        pageIsDeleted: bool(raw.page_is_deleted ?? s.page_is_deleted),
        isActive: bool(raw.is_active),
        startDate: time(raw.start_date),
        endDate: time(raw.end_date),
        publisherPlatforms: list(raw.publisher_platform).map((p) => String(p).toLowerCase()),
        displayFormat: str(s.display_format),
        body: text(s.body),
        title: text(s.title),
        caption: text(s.caption),
        linkUrl: str(s.link_url),
        linkDescription: text(s.link_description),
        ctaText: text(s.cta_text),
        ctaType: str(s.cta_type),
        images: list(s.images).map(image),
        videos: list(s.videos).map((v) => ({
            hdUrl: str(v?.video_hd_url),
            sdUrl: str(v?.video_sd_url),
            previewImageUrl: str(v?.video_preview_image_url),
        })),
        cards: list(s.cards).map((c) => ({
            title: text(c?.title),
            body: text(c?.body),
            caption: text(c?.caption),
            linkUrl: str(c?.link_url),
            linkDescription: text(c?.link_description),
            ctaText: text(c?.cta_text),
            ctaType: str(c?.cta_type),
            originalImageUrl: str(c?.original_image_url),
            resizedImageUrl: str(c?.resized_image_url),
            videoHdUrl: str(c?.video_hd_url),
            videoSdUrl: str(c?.video_sd_url),
            videoPreviewImageUrl: str(c?.video_preview_image_url),
        })),
        extraTexts: list(s.extra_texts).map(text).filter(Boolean),
        extraLinks: list(s.extra_links).map((l) => str(typeof l === 'object' ? l?.link_url ?? l?.url : l)).filter(Boolean),
        extraImages: list(s.extra_images).map(image),
        brandedContent: partner ? {
            pageId: str(partner.page_id ?? partner.id),
            pageName: str(partner.page_name ?? partner.current_page_name ?? partner.name),
            pageUrl: str(partner.page_profile_uri ?? partner.url),
        } : null,
        collationId: str(raw.collation_id),
        collationCount: int(raw.collation_count),
        categories: list(raw.categories).map(String),
        byline: text(s.byline ?? raw.byline),
        disclaimerLabel: text(s.disclaimer_label),
        spend: parseRange(raw.spend),
        currency: str(raw.currency),
        impressions: parseRange(raw.impressions_with_index?.impressions_text),
        reachEstimate: parseRange(raw.reach_estimate),
        targetedOrReachedCountries: list(raw.targeted_or_reached_countries).map(text),
        containsSensitiveContent: bool(raw.contains_sensitive_content),
        containsDigitallyCreatedMedia: bool(raw.contains_digital_created_media),
        stateMediaLabel: text(raw.state_media_run_label),
        gatedType: str(raw.gated_type),
        hideDataStatus: str(raw.hide_data_status),
        isAaaEligible: bool(raw.is_aaa_eligible),
        advertiserContact: contact(s, raw),
        details: null,
        input: source.value,
        inputType: source.type,
        scrapedAt,
    };
}

export function normalizeDetails(d) {
    const aaa = d.aaa_info;
    const { aaa_info: _eu, advertiser, ...rest } = d;
    const page = advertiser?.page;
    const info = advertiser?.ad_library_page_info?.page_info;

    // Political ads: found by shape, because these fields' names are not documented.
    let ages = null;
    let regions = null;
    walk(rest, (o) => {
        for (const v of Object.values(o)) {
            if (!Array.isArray(v) || !v[0] || typeof v[0] !== 'object') continue;
            const first = v[0];
            if (!ages && 'age_range' in first && ('male' in first || 'female' in first)) {
                ages = v.map((r) => ({ ageRange: str(r.age_range), female: num(r.female), male: num(r.male), unknown: num(r.unknown) }));
            } else if (!regions && 'region' in first && ['reach', 'percentage', 'share'].some((k) => k in first)) {
                regions = v.map((r) => ({ region: text(r.region), share: num(r.reach ?? r.percentage ?? r.share) }))
                    .sort((a, b) => (b.share ?? 0) - (a.share ?? 0));
            }
        }
        return Boolean(ages && regions);
    });

    return {
        ageGenderDistribution: ages,
        regionDistribution: regions,
        euTransparency: aaa ? {
            totalReach: int(aaa.eu_total_reach),
            targetedAgeMin: int(aaa.age_audience?.min),
            targetedAgeMax: int(aaa.age_audience?.max),
            targetedGender: str(aaa.gender_audience),
            targetedLocations: list(aaa.location_audience).map((l) => ({ name: str(l?.name), type: str(l?.type), excluded: bool(l?.excluded) })),
            reachByCountryAgeGender: list(aaa.age_country_gender_reach_breakdown).flatMap((c) => list(c?.age_gender_breakdowns).map((b) => ({
                country: str(c.country), ageRange: str(b?.age_range), male: num(b?.male), female: num(b?.female), unknown: num(b?.unknown),
            }))),
        } : null,
        payerBeneficiaries: aaa ? list(aaa.payer_beneficiary_data).map((p) => ({ payer: str(p?.payer), beneficiary: str(p?.beneficiary) })) : null,
        advertiser: page || info ? {
            pageAlias: str(info?.page_alias),
            pageCategory: str(info?.page_category),
            pageLikes: int(info?.likes),
            pageVerification: str(info?.page_verification),
            entityType: str(info?.entity_type),
            about: text(page?.about),
            profilePhotoUrl: str(info?.profile_photo),
            coverPhotoUrl: str(info?.page_cover_photo),
            instagramUsername: str(info?.ig_username),
            instagramFollowers: int(info?.ig_followers),
            instagramVerified: bool(info?.ig_verification),
        } : null,
    };
}
