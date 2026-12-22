import http from 'node:http';

/** A small stand-in for facebook.com that speaks the Ad Library's data format. */
export async function startMock({ failFirst = 0, breakReplayAt = null, empty = false } = {}) {
    const stats = { pages: 0, graphql: [], details: [] };
    const advertisers = [['1', 'Nike'], ['1', 'Nike'], ['1', 'Nike'], ['2', 'HOKA'], ['1', 'Nike'], ['3', 'Altra'], ['1', 'Nike'], ['2', 'HOKA'], ['4', 'On'], ['1', 'Nike']];
    const ad = (i, [pageId, name] = advertisers[i % 10]) => ({
        ad_archive_id: String(1000 + i), page_id: pageId, page_name: name, is_active: true, start_date: 1750921200, end_date: null,
        publisher_platform: ['FACEBOOK', 'INSTAGRAM'], categories: ['UNKNOWN'], collation_count: 2, collation_id: '9', currency: 'USD',
        spend: '$100K-$125K', impressions_with_index: { impressions_text: '>1M', impressions_index: 5 }, reach_estimate: { lower_bound: 10, upper_bound: 20 },
        is_aaa_eligible: true, gated_type: 'ELIGIBLE', hide_data_status: 'NONE', contains_digital_created_media: false, contains_sensitive_content: false,
        snapshot: {
            body: { text: `Ad ${i} </script> text` }, title: 'T', caption: 'nike.com', link_url: 'https://nike.com', cta_text: 'Shop now', cta_type: 'SHOP_NOW',
            display_format: 'IMAGE', page_profile_uri: `https://www.facebook.com/${name.toLowerCase()}/`, page_like_count: 5, page_categories: ['Shoes'],
            images: [{ original_image_url: 'o', resized_image_url: 'r' }], videos: [{ video_hd_url: 'h', video_sd_url: 's', video_preview_image_url: 'p' }],
            cards: [{ title: 'c', body: 'b', original_image_url: 'o' }], extra_texts: [{ text: 'x' }], extra_links: ['l'], extra_images: [],
        },
    });
    const TOTAL = 95;
    const results = (from, page) => {
        const pool = Array.from({ length: TOTAL }, (_, i) => ad(i)).filter((a) => !page || a.page_id === page);
        const slice = empty ? [] : pool.slice(from, from + 10);
        const end = from + 10;
        return { search_results_connection: { count: pool.length, edges: slice.map((a) => ({ node: { collated_results: [a] } })), page_info: { end_cursor: String(end), has_next_page: !empty && end < pool.length } } };
    };
    const details = { ad_details: {
        aaa_info: { eu_total_reach: 16, age_audience: { min: 18, max: 65 }, gender_audience: 'All', location_audience: [{ name: 'Germany', type: 'countries', excluded: false }],
            age_country_gender_reach_breakdown: [{ country: 'DE', age_gender_breakdowns: [{ age_range: '18-24', male: 1, female: 3, unknown: null }] }], payer_beneficiary_data: [{ payer: 'P', beneficiary: 'B' }] },
        advertiser: { page: { about: { text: 'About' } }, ad_library_page_info: { page_info: { page_category: 'Shoes', likes: 7, page_verification: 'BLUE_VERIFIED', ig_username: 'nike', ig_followers: 3, ig_verification: true } } },
    } };
    const server = http.createServer(async (req, res) => {
        const url = new URL(req.url, 'http://x');
        if (url.pathname === '/api/graphql/') {
            let body = '';
            for await (const c of req) body += c;
            const form = new URLSearchParams(body);
            const v = JSON.parse(form.get('variables'));
            res.setHeader('content-type', 'text/html');
            if (form.get('fb_api_req_friendly_name') === 'AdLibraryAdDetailsV2Query') {
                stats.details.push(v);
                return res.end(JSON.stringify({ data: { ad_library_main: details } }));
            }
            stats.graphql.push(v.cursor);
            if (breakReplayAt === Number(v.cursor)) return res.end('for (;;);{"error":1675004,"errorSummary":"Rate limit exceeded"}');
            return res.end(`${JSON.stringify({ data: { ad_library_main: results(Number(v.cursor), v.viewAllPageID) } })}\n${JSON.stringify({ label: 'x' })}`);
        }
        res.setHeader('content-type', 'text/html');
        if (url.pathname === '/nike') return res.end('<script>{"delegate_page":{"is_business_page_active":false,"id":"1"}}</script>');
        if (url.pathname === '/hoka') return res.end('<p>nothing useful</p>');
        if (url.pathname !== '/ads/library/') { res.statusCode = 404; return res.end(); }
        stats.pages++;
        stats.lastUrl = url;
        if (stats.pages <= failFirst) { res.statusCode = 403; return res.end('no'); }
        const id = url.searchParams.get('id');
        const page = url.searchParams.get('view_all_page_id');
        const main = id ? { deeplink: Number(id) < 1000 + TOTAL ? ad(Number(id) - 1000) : null, ...results(0) } : results(0, page);
        const json = JSON.stringify({ require: [['ScheduledServerJS', null, null, [{ __bbox: { result: { data: { ad_library_main: main } } } }]]] }).replace(/</g, '\\u003C');
        return res.end(`<!DOCTYPE html><script type="application/json" data-sjs>${json}</script><div style="height:3000px">ads</div>
<div role="button" onclick="gql('AdLibraryAdDetailsV2Query',{adArchiveID:'1',pageID:'1',isAdNonPolitical:true,isAdNotAAAEligible:false})">See ad details</div>
<script>
const gql=(n,v)=>fetch('/api/graphql/',{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({fb_api_req_friendly_name:n,lsd:'L',variables:JSON.stringify(v)})});
let c=10,busy=false;addEventListener('scroll',async()=>{if(busy)return;busy=true;await gql('AdLibrarySearchPaginationQuery',{cursor:String(c),viewAllPageID:${JSON.stringify(page)}});c+=10;busy=false});
</script>`);
    });
    await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
    return { origin: `http://127.0.0.1:${server.address().port}`, stats, close: () => server.close() };
}
