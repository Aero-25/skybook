/* SkyBook site analytics dashboard.
 *
 * Reads GET /admin/analytics from the booking API with the signed-in admin's
 * token. Charts are inline SVG built here — no chart library, so the page has
 * no external dependency and works on a slow connection.
 */
(() => {
  'use strict';
  const booking = window.TrueTravelBooking;
  const $ = id => document.getElementById(id);
  const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const state = { brand: 'iventure', from: '', to: '', tab: 'ads', data: null };

  const fmt = n => Number(n || 0).toLocaleString('en-GB');
  const dur = s => {
    s = Number(s || 0);
    if (!s) return '0s';
    const m = Math.floor(s / 60);
    return m ? `${m}m ${s % 60}s` : `${s}s`;
  };
  const isoDay = d => d.toISOString().slice(0, 10);
  const money = (v, cur) => `${cur || 'NAD'} ${Number(v || 0).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const ms = v => (Number(v || 0) >= 1000 ? (Number(v) / 1000).toFixed(2) + 's' : Math.round(Number(v || 0)) + 'ms');
  // A delta chip. `invert` marks metrics where a rise is bad (bounce rate).
  function delta(v, invert) {
    if (v === undefined || v === null) return '';
    const n = Number(v);
    if (!n) return '<span class="d flat">no change</span>';
    const good = invert ? n < 0 : n > 0;
    const arrow = n > 0 ? '▲' : '▼';
    return `<span class="d ${good ? 'up' : 'down'}">${arrow} ${Math.abs(n)}${invert ? ' pts' : '%'}</span>`;
  }

  function setRange(days) {
    const to = new Date();
    const from = new Date(Date.now() - (days - 1) * 86400000);
    state.from = isoDay(from);
    state.to = isoDay(to);
    $('from').value = state.from;
    $('to').value = state.to;
  }

  async function token() {
    const client = await booking.createSupabaseClient();
    const { data } = await client.auth.getSession();
    const t = data && data.session && data.session.access_token;
    if (!t) throw new Error('AUTH');
    return t;
  }

  async function load() {
    const cfg = booking.readConfig();
    const jwt = await token();
    // Inclusive of the whole end day.
    const url = `${cfg.apiBase}/admin/analytics?brand=${encodeURIComponent(state.brand)}`
      + `&from=${encodeURIComponent(state.from + 'T00:00:00.000Z')}`
      + `&to=${encodeURIComponent(state.to + 'T23:59:59.999Z')}`;
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${jwt}`, 'x-brand-code': state.brand, apikey: cfg.supabaseAnonKey || '' }
    });
    if (res.status === 401 || res.status === 403) throw new Error('AUTH');
    if (!res.ok) throw new Error(`Analytics request failed (${res.status}).`);
    return res.json();
  }

  async function api(method, path, body) {
    const cfg = booking.readConfig();
    const jwt = await token();
    const res = await fetch(`${cfg.apiBase}${path}`, {
      method,
      headers: { Authorization: `Bearer ${jwt}`, 'x-brand-code': state.brand, apikey: cfg.supabaseAnonKey || '', 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined
    });
    const out = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(out.error || out.message || `Request failed (${res.status}).`);
    return out;
  }

  /* ---- Ranked bars: single series, every bar directly labelled ---- */
  function bars(rows, opts) {
    opts = opts || {};
    if (!rows || !rows.length) return '<p class="empty">No data in this period.</p>';
    const max = Math.max.apply(null, rows.map(r => r.count)) || 1;
    const total = rows.reduce((s, r) => s + r.count, 0) || 1;
    return '<div class="bars">' + rows.map(r => {
      const pct = Math.round((r.count / total) * 100);
      const label = opts.label ? opts.label(r.label) : (r.label || 'Unknown');
      return `<div class="bar">
        <span class="lbl" title="${esc(r.label)}">${esc(label)}</span>
        <span class="num">${fmt(r.count)}<span style="color:var(--text-muted);font-weight:400"> · ${pct}%</span></span>
        <span class="track"><span class="fill" style="width:${Math.max(2, (r.count / max) * 100)}%"></span></span>
      </div>`;
    }).join('') + '</div>';
  }

  function revenue(rows, cur, lab) {
    if (!rows || !rows.length) return '<p class="empty">No bookings could be attributed to a traffic source in this period.</p>';
    return '<div class="rev"><span class="h">Source</span><span class="h">Bookings</span><span class="h">Revenue</span>'
      + rows.map(r => `<span class="lbl">${esc((lab ? lab(r.label) : r.label) || 'Unknown')}</span><span class="c">${fmt(r.count)}</span><span class="r">${esc(money(r.revenue, cur))}</span>`).join('')
      + '</div>';
  }

  function tableView(rows, head) {
    if (!rows || !rows.length) return '';
    return `<details><summary>Table view</summary><table><thead><tr><th>${esc(head)}</th><th class="n">Views</th></tr></thead><tbody>`
      + rows.map(r => `<tr><td>${esc(r.label || 'Unknown')}</td><td class="n">${fmt(r.count)}</td></tr>`).join('')
      + '</tbody></table></details>';
  }

  /* ---- Timeline: 2 series, crosshair + tooltip ---- */
  function timeline(points) {
    const box = $('tlbox');
    box.innerHTML = '';
    if (!points || !points.length) { box.innerHTML = '<p class="empty">No visits recorded in this period yet.</p>'; return; }

    const W = Math.max(560, box.clientWidth || 900), H = 260;
    const pad = { t: 14, r: 16, b: 30, l: 46 };
    const iw = W - pad.l - pad.r, ih = H - pad.t - pad.b;
    const max = Math.max(1, ...points.map(p => Math.max(p.views, p.visitors)));
    const x = i => pad.l + (points.length === 1 ? iw / 2 : (i / (points.length - 1)) * iw);
    const y = v => pad.t + ih - (v / max) * ih;
    const path = key => points.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p[key]).toFixed(1)}`).join(' ');

    // Recessive gridlines with a tabular scale.
    const ticks = 4, grid = [];
    for (let i = 0; i <= ticks; i++) {
      const v = Math.round((max / ticks) * i), gy = y(v);
      grid.push(`<line x1="${pad.l}" y1="${gy}" x2="${W - pad.r}" y2="${gy}" stroke="var(--grid)" stroke-width="1"/>`
        + `<text x="${pad.l - 8}" y="${gy + 4}" text-anchor="end" font-size="10" fill="var(--text-muted)">${fmt(v)}</text>`);
    }
    // Label roughly every eighth point, plus the final one — but drop the final
    // label when it would sit on top of its neighbour.
    const step = Math.ceil(points.length / 8), xlab = [];
    let lastLabelX = -Infinity;
    points.forEach((p, i) => {
      const isLast = i === points.length - 1;
      if (i % step && !isLast) return;
      const px = x(i);
      if (px - lastLabelX < 36) { if (!isLast) return; xlab.pop(); }
      lastLabelX = px;
      xlab.push(`<text x="${px}" y="${H - 10}" text-anchor="middle" font-size="10" fill="var(--text-muted)">${esc(p.date.slice(5))}</text>`);
    });

    box.innerHTML = `<svg viewBox="0 0 ${W} ${H}" width="100%" height="${H}" role="img" aria-label="Page views and unique visitors per day">
      ${grid.join('')}
      <path d="${path('views')}" fill="none" stroke="var(--series-1)" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>
      <path d="${path('visitors')}" fill="none" stroke="var(--series-2)" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>
      ${points.map((p, i) => `<circle cx="${x(i)}" cy="${y(p.views)}" r="3" fill="var(--series-1)" stroke="var(--surface-1)" stroke-width="2"/>`).join('')}
      ${points.map((p, i) => `<circle cx="${x(i)}" cy="${y(p.visitors)}" r="3" fill="var(--series-2)" stroke="var(--surface-1)" stroke-width="2"/>`).join('')}
      ${xlab.join('')}
      <line id="cross" x1="0" y1="${pad.t}" x2="0" y2="${pad.t + ih}" stroke="var(--border-strong)" stroke-width="1" opacity="0"/>
      <rect id="hit" x="${pad.l}" y="${pad.t}" width="${iw}" height="${ih}" fill="transparent"/>
    </svg><div class="tip" id="tip"></div>`;

    const svg = box.querySelector('svg'), tip = $('tip'), cross = box.querySelector('#cross');
    box.querySelector('#hit').addEventListener('mousemove', ev => {
      const r = svg.getBoundingClientRect();
      const sx = (ev.clientX - r.left) * (W / r.width);
      let idx = 0, best = Infinity;
      points.forEach((p, i) => { const d = Math.abs(x(i) - sx); if (d < best) { best = d; idx = i; } });
      const p = points[idx];
      cross.setAttribute('x1', x(idx)); cross.setAttribute('x2', x(idx)); cross.setAttribute('opacity', '1');
      tip.innerHTML = `<div style="font-weight:700;margin-bottom:4px">${esc(p.date)}</div>
        <div><span style="color:var(--series-1)">■</span> Views <b>${fmt(p.views)}</b></div>
        <div><span style="color:var(--series-2)">■</span> Visitors <b>${fmt(p.visitors)}</b></div>`;
      tip.classList.add('on');
      const px = (x(idx) / W) * r.width;
      tip.style.left = Math.min(Math.max(px - 60, 0), r.width - 150) + 'px';
      tip.style.top = '8px';
    });
    box.querySelector('#hit').addEventListener('mouseleave', () => { tip.classList.remove('on'); cross.setAttribute('opacity', '0'); });
  }

  function panel(title, desc, rows, head, labeller) {
    return `<section class="panel"><h2>${esc(title)}</h2><p class="desc">${esc(desc)}</p>${bars(rows, { label: labeller })}${tableView(rows, head)}</section>`;
  }

  function detailTable(rows, cols) {
    if (!rows || !rows.length) return '<p class="empty">No data in this period.</p>';
    return '<div class="scrollx"><table><thead><tr>'
      + cols.map(c => `<th${c.n ? ' class="n"' : ''}>${esc(c.h)}</th>`).join('')
      + '</tr></thead><tbody>'
      + rows.map(r => '<tr>' + cols.map(c => `<td${c.n ? ' class="n"' : ''}>${esc(c.f ? c.f(r) : r[c.k])}</td>`).join('') + '</tr>').join('')
      + '</tbody></table></div>';
  }

  function tiles(d) {
    const t = d.totals || {}, dl = d.deltas || {};
    const cur = t.currency;
    const list = [
      ['Page views', fmt(t.page_views), 'total pages opened', delta(dl.page_views)],
      ['Unique visitors', fmt(t.visitors), 'distinct browsers', delta(dl.visitors)],
      ['Sessions', fmt(t.sessions), 'separate visits', delta(dl.sessions)],
      ['Pages per session', (t.views_per_session || 0).toFixed(2), 'depth of visit', ''],
      ['Bounce rate', (t.bounce_rate || 0) + '%', 'one page, under 10s', delta(dl.bounce_rate, true)],
      ['Avg time on page', dur(t.avg_duration_seconds), 'engaged time', delta(dl.avg_duration_seconds)],
      ['Median time', dur(t.median_duration_seconds), 'typical visit', ''],
      ['Total engaged', (t.total_engaged_minutes || 0) + 'm', 'attention across all visits', ''],
      ['New visitors', fmt(t.new_visitors), 'first ever visit', ''],
      ['Online bookings', fmt(t.website_bookings ?? t.total_bookings), 'booked on the website', ''],
      ['Conversion rate', (t.conversion_rate || 0) + '%', 'sessions that booked', ''],
      ['Attributed revenue', money(t.attributed_revenue, cur), 'from tracked sessions', '']
    ];
    // Long values (a formatted currency total) get a smaller step so the tile
    // row keeps one height.
    $('tiles').innerHTML = list.map(([k, v, n, dd]) =>
      `<div class="tile"><div class="k">${esc(k)}</div><div class="v${String(v).length > 12 ? ' long' : ''}">${esc(v)}</div><div class="n">${esc(n)}</div>${dd}</div>`).join('');
  }

  const CHAN = {
    direct: 'Direct / typed in', search: 'Search (Google, Bing…)', paid_ads: 'Google Ads & other paid', social: 'Social media',
    paid_social: 'Paid social ads', messaging: 'WhatsApp & Messenger', ai: 'AI assistants (ChatGPT…)', travel: 'Travel sites',
    email: 'Email', referral: 'Other websites', paid: 'Paid ads', internal: 'Internal'
  };
  // Where the guest heard about the business, as asked by staff on the booking form.
  const HEARD = {
    tiktok: 'TikTok', instagram: 'Instagram', facebook: 'Facebook', google: 'Google search', getyourguide: 'GetYourGuide', website: 'Our website',
    word_of_mouth: 'Friend / word of mouth', returning: 'Returning guest', hotel: 'Hotel / lodge / guesthouse',
    agent: 'Tour agent / reseller', travel_site: 'TripAdvisor / travel site', walk_in: 'Walk-in / saw us in town', other: 'Other'
  };
  const SITE_URLS = { 'iventure': 'https://iventuretours.net/', 'true-travel': 'https://www.truetravelnam.net/' };
  // Meta ads pass the campaign id unless the URL parameters ask for the name.
  const campaignName = l => /^\d{12,}$/.test(String(l || '')) ? `Meta campaign …${String(l).slice(-6)}` : (l || 'None');

  /* Small multiples: one column chart per platform, all on the same scale so they compare. */
  function socialDaily(daily, platforms) {
    if (!daily || !daily.length) return '<p class="empty">No data in this period.</p>';
    let rows = daily, unit = 'day';
    if (daily.length > 62) {
      unit = 'week';
      rows = [];
      for (let i = 0; i < daily.length; i += 7) {
        const chunk = daily.slice(i, i + 7);
        const row = { date: chunk[0].date, to: chunk[chunk.length - 1].date };
        platforms.forEach(p => { row[p] = chunk.reduce((t, r) => t + (r[p] || 0), 0); });
        rows.push(row);
      }
    }
    const max = Math.max(1, ...rows.map(r => Math.max(...platforms.map(p => r[p] || 0))));
    const W = 360, H = 120, pad = { t: 8, r: 4, b: 18, l: 4 }, iw = W - pad.l - pad.r, ih = H - pad.t - pad.b;
    const slot = iw / rows.length, bw = Math.max(1, Math.min(14, slot - 2));
    const mini = p => {
      const total = rows.reduce((t, r) => t + (r[p] || 0), 0);
      const marks = rows.map((r, i) => {
        const v = r[p] || 0, h = (v / max) * ih, x = pad.l + slot * i + (slot - bw) / 2;
        const when = unit === 'week' ? `week of ${r.date}` : r.date;
        return `<rect class="hit" x="${(pad.l + slot * i).toFixed(1)}" y="${pad.t}" width="${slot.toFixed(1)}" height="${ih}" fill="transparent"><title>${esc(p)} · ${esc(when)}: ${fmt(v)} visit${v === 1 ? '' : 's'}</title></rect>`
          + (v ? `<rect x="${x.toFixed(1)}" y="${(pad.t + ih - h).toFixed(1)}" width="${bw.toFixed(1)}" height="${Math.max(1, h).toFixed(1)}" rx="${Math.min(2, bw / 2)}" fill="var(--series-1)" pointer-events="none"/>` : '');
      }).join('');
      return `<div class="mini"><div class="mini-h"><b>${esc(p)}</b><span>${fmt(total)} visit${total === 1 ? '' : 's'}</span></div>
        <svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="${esc(p)} visits per ${unit}">
          <line x1="${pad.l}" y1="${pad.t + ih}" x2="${W - pad.r}" y2="${pad.t + ih}" stroke="var(--grid)" stroke-width="1"/>
          ${marks}
          <text x="${pad.l}" y="${H - 4}" font-size="10" fill="var(--text-muted)">${esc(rows[0].date.slice(5))}</text>
          <text x="${W - pad.r}" y="${H - 4}" font-size="10" text-anchor="end" fill="var(--text-muted)">${esc((rows[rows.length - 1].to || rows[rows.length - 1].date).slice(5))}</text>
        </svg></div>`;
    };
    return `<p class="desc" style="margin:-8px 0 12px">Visits per ${unit}, same scale on every chart (busiest ${unit}: ${fmt(max)}) — hover a column for the number</p><div class="grid3">${platforms.map(mini).join('')}</div>`;
  }

  /* Promotion link builder: tagged links make every promotion show up by name. */
  state.lb = { source: 'tiktok', medium: 'social', campaign: '', url: '' };
  function linkBuilder() {
    const lb = state.lb, url = lb.url || SITE_URLS[state.brand] || '';
    const opt = (list, value) => list.map(([v, l]) => `<option value="${v}"${v === value ? ' selected' : ''}>${esc(l)}</option>`).join('');
    return `<section class="panel" id="linkbuilder"><h2>Promotion link builder</h2>
      <p class="desc">Make one link per promotion and use it in the TikTok or Instagram bio, a story link sticker, a post, a WhatsApp status or an ad. Every visit, WhatsApp tap and booking from it then shows under “Promotions &amp; campaigns” by name.</p>
      <div class="lb">
        <label>Platform<select data-lb="source">${opt([['tiktok', 'TikTok'], ['instagram', 'Instagram'], ['facebook', 'Facebook'], ['whatsapp', 'WhatsApp'], ['google', 'Google'], ['email', 'Email']], lb.source)}</select></label>
        <label>Where it goes<select data-lb="medium">${opt([['social', 'Post, story or bio link'], ['paid_social', 'Paid ad'], ['message', 'Message or status']], lb.medium)}</select></label>
        <label>Promotion name<input data-lb="campaign" value="${esc(lb.campaign)}" placeholder="e.g. October kayak special"></label>
        <label class="full">Page on your site<input data-lb="url" value="${esc(url)}" placeholder="https://…"></label>
      </div>
      <div class="lb-out"><input readonly data-lb="out" aria-label="Tagged link" value="${esc(buildLink())}"><button class="btn primary" type="button" data-lb="copy">Copy link</button></div>
    </section>`;
  }
  function buildLink() {
    const lb = state.lb;
    const slug = String(lb.campaign || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    if (!slug) return 'Give the promotion a name to get its link';
    let url;
    try { url = new URL(String(lb.url || SITE_URLS[state.brand] || '').trim()); } catch (e) { return 'Enter a full page address, starting with https://'; }
    url.searchParams.set('utm_source', lb.source);
    url.searchParams.set('utm_medium', lb.medium);
    url.searchParams.set('utm_campaign', slug);
    return url.toString();
  }

  function socialSection(d) {
    const s = d.social || {}, cur = (d.totals || {}).currency, platforms = s.platforms || ['TikTok', 'Instagram', 'Facebook'];
    const now = s.sessions || {}, prev = s.previous_sessions || {};
    const tile = (k, v, n, dd) => `<div class="tile"><div class="k">${esc(k)}</div><div class="v${String(v).length > 12 ? ' long' : ''}">${esc(v)}</div><div class="n">${esc(n)}</div>${dd || ''}</div>`;
    const change = p => prev[p] ? delta(Math.round(((now[p] - prev[p]) / prev[p]) * 100)) : (now[p] ? '<span class="d up">new this period</span>' : '');
    const tiles = '<div class="tiles" style="margin:0">'
      + platforms.map(p => tile(`${p} visits`, fmt(now[p]), `visits that started on ${p}`, change(p))).join('')
      + tile('WhatsApp taps from social', fmt(s.whatsapp), 'social visitors who tapped WhatsApp')
      + tile('Online bookings from social', fmt(s.bookings), 'website bookings credited to social')
      + tile('Revenue from social', money(s.revenue, cur), 'from those bookings')
      + '</div>';
    const sources = detailTable(d.sources, [
      { h: 'Source', k: 'label' },
      { h: 'Channel', k: 'channel', f: r => CHAN[r.channel] || r.channel },
      { h: 'Visits', k: 'count', n: 1, f: r => fmt(r.count) },
      { h: 'From ads', k: 'paid_sessions', n: 1, f: r => r.paid_sessions ? fmt(r.paid_sessions) : '—' },
      { h: 'Visitors', k: 'visitors', n: 1, f: r => fmt(r.visitors) },
      { h: 'WhatsApp taps', k: 'whatsapp', n: 1, f: r => fmt(r.whatsapp) },
      { h: 'Calls & emails', k: 'contacts', n: 1, f: r => fmt(Math.max(0, (r.contacts || 0) - (r.whatsapp || 0))) },
      { h: 'Online bookings', k: 'bookings', n: 1, f: r => fmt(r.bookings) },
      { h: 'Revenue', k: 'revenue', n: 1, f: r => r.revenue ? money(r.revenue, cur) : '—' }
    ]);
    const hasMetaId = (d.campaigns || []).some(c => /^\d{12,}$/.test(String(c.label)));
    const campaigns = (d.campaigns && d.campaigns.length)
      ? detailTable(d.campaigns, [
          { h: 'Promotion / campaign', k: 'label', f: r => campaignName(r.label) },
          { h: 'Platform', k: 'source' },
          { h: 'Type', k: 'medium', f: r => r.medium || '—' },
          { h: 'Visits', k: 'count', n: 1, f: r => fmt(r.count) },
          { h: 'Contact taps', k: 'contacts', n: 1, f: r => fmt(r.contacts) },
          { h: 'Online bookings', k: 'bookings', n: 1, f: r => fmt(r.bookings) },
          { h: 'Revenue', k: 'revenue', n: 1, f: r => r.revenue ? money(r.revenue, cur) : '—' }
        ])
      : '<p class="empty">No tagged promotion links were used in this period. Make them with the link builder below.</p>';
    const metaTip = hasMetaId ? '<div class="tip-note"><b>Meta ads show a campaign number, not its name.</b> In Ads Manager, open each ad → Tracking → URL parameters and use <code>utm_source={{site_source_name}}&amp;utm_medium=paid&amp;utm_campaign={{campaign.name}}&amp;utm_content={{ad.name}}</code> so campaigns appear here by name.</div>' : '';
    const ha = d.heard_about || {}, haRows = (ha.rows || []).map(r => ({ label: HEARD[r.label] || r.label, count: r.count, revenue: r.revenue }));
    const heard = (ha.asked
        ? bars(haRows) + `<details><summary>Table view</summary><table><thead><tr><th>Heard about us</th><th class="n">Bookings</th><th class="n">Value</th></tr></thead><tbody>${haRows.map(r => `<tr><td>${esc(r.label)}</td><td class="n">${fmt(r.count)}</td><td class="n">${esc(money(r.revenue, cur))}</td></tr>`).join('')}</tbody></table></details>`
        : '<p class="empty">No answers yet.</p>')
      + `<p class="desc" style="margin:10px 0 0">${fmt(ha.asked)} of ${fmt(ha.desk_bookings)} bookings taken by staff in this period have “Heard about us” filled in. Ask every guest — WhatsApp and phone bookings never touch the website, so this is the only way to see which promotion they came from.</p>`;
    const wide = (t, desc, inner) => `<section class="panel"><h2>${esc(t)}</h2><p class="desc">${esc(desc)}</p>${inner}</section>`;
    return tiles
      + wide('Where visitors came from', 'Each visit is credited to the platform it started on: tagged links first, then the TikTok, Instagram or Facebook app it opened in, then ad click ids, then the referring site. Online bookings are credited to the guest’s last visit from a known source before they booked.', sources)
      + wide('TikTok, Instagram and Facebook over time', 'When promotions brought people to the site', socialDaily(s.daily, platforms))
      + wide('Promotions & campaigns', 'Visits, taps and bookings from tagged links and ads', campaigns + metaTip)
      + wide('Bookings taken by staff — where the guest heard about you', 'From the “Heard about us” field on the booking form', heard)
      + linkBuilder();
  }

  /* ---- Ad performance: one card per platform ---- */
  const AD_PLATFORM_OPTIONS = ['TikTok', 'Facebook', 'Instagram', 'GetYourGuide', 'Google', 'Viator', 'TripAdvisor'];
  state.adForm = { platform: 'TikTok', campaign: '', period_start: '', period_end: '', spend: '', impressions: '', clicks: '', platform_bookings: '', platform_revenue: '', notes: '', msg: '', err: false };
  const pct = (a, b) => b ? (Math.round((a / b) * 1000) / 10) + '%' : '—';
  const per = (spend, n, cur) => spend && n ? money(spend / n, cur) : '—';
  const roas = (rev, spend) => spend ? (rev / spend).toFixed(2) + '×' : '—';

  function adCard(r, cur, metaUnsplit) {
    const enquiries = r.contacts || 0;
    const hasReport = r.entries > 0;
    const row = (k, v, sep) => `<dt${sep ? ' class="sep"' : ''}>${esc(k)}</dt><dd${sep ? ' class="sep"' : ''}>${esc(v)}</dd>`;
    const website = r.platform === 'GetYourGuide'
      ? row('Bookings on GetYourGuide', fmt(r.platform_bookings), true) + row('Staff bookings via GetYourGuide', fmt(r.staff_bookings))
      : row('Website visits', fmt(r.visits), true)
        + row('…of which tagged as ads', r.ad_visits ? fmt(r.ad_visits) : '—')
        + row('Engaged visits', `${fmt(r.engaged_visits)} (${pct(r.engaged_visits, r.visits)})`)
        + row('WhatsApp taps', fmt(r.whatsapp))
        + row('Calls & emails', fmt(Math.max(0, enquiries - (r.whatsapp || 0))))
        + row('Online bookings', fmt(r.online_bookings))
        + row('Staff bookings (heard about us)', fmt(r.staff_bookings))
        + (r.platform_bookings ? row('Bookings reported by platform', fmt(r.platform_bookings)) : '');
    const note = !hasReport
      ? `<p class="none">No ad results entered for ${esc(r.platform)} in this period — add spend, impressions and clicks below to see cost per booking and return on ad spend.</p>`
      : '';
    const unsplit = metaUnsplit && (r.platform === 'Facebook' || r.platform === 'Instagram')
      ? `<p class="none">Plus ${fmt(metaUnsplit)} visit${metaUnsplit === 1 ? '' : 's'} from a Meta link where Facebook and Instagram can’t be told apart — tag your Meta ads (see below) to split them.</p>` : '';
    return `<article class="adcard">
      <h3>${esc(r.platform)}<span>${hasReport ? 'spent ' + esc(money(r.spend, cur)) : 'no spend entered'}</span></h3>
      <div class="big">
        <div><small>Bookings</small><b>${fmt(r.bookings)}</b></div>
        <div><small>Revenue</small><b>${esc(Number(r.revenue || 0).toLocaleString('en-GB', { maximumFractionDigits: 0 }))}</b></div>
        <div><small>Return</small><b>${esc(roas(r.revenue, r.spend))}</b></div>
      </div>
      <dl>
        ${row('Impressions', hasReport ? fmt(r.impressions) : '—')}
        ${row('Clicks', hasReport ? fmt(r.clicks) : '—')}
        ${row('Click-through rate', hasReport ? pct(r.clicks, r.impressions) : '—')}
        ${row('Cost per click', per(r.spend, r.clicks, cur))}
        ${website}
        ${row('Cost per enquiry', r.platform === 'GetYourGuide' ? '—' : per(r.spend, enquiries, cur), true)}
        ${row('Cost per booking', per(r.spend, r.bookings, cur))}
        ${row('Revenue', money(r.revenue, cur))}
      </dl>${note}${unsplit}
    </article>`;
  }

  function adForm() {
    const f = state.adForm, opt = AD_PLATFORM_OPTIONS.map(p => `<option${p === f.platform ? ' selected' : ''}>${esc(p)}</option>`).join('');
    const inp = (k, label, type, ph, cls) => `<label${cls ? ` class="${cls}"` : ''}>${esc(label)}<input data-ad="${k}" type="${type}" ${type === 'number' ? 'min="0" step="any" inputmode="decimal"' : ''} value="${esc(f[k])}" placeholder="${esc(ph || '')}"></label>`;
    return `<div class="adform">
        <label>Platform<select data-ad="platform">${opt}</select></label>
        ${inp('period_start', 'From', 'date')}
        ${inp('period_end', 'To', 'date')}
        ${inp('spend', 'Amount spent (NAD)', 'number', '0.00')}
        ${inp('impressions', 'Impressions', 'number', '0')}
        ${inp('clicks', 'Link clicks', 'number', '0')}
        ${inp('platform_bookings', 'Bookings on the platform', 'number', 'GetYourGuide only')}
        ${inp('platform_revenue', 'Revenue on the platform (NAD)', 'number', 'GetYourGuide only')}
        ${inp('campaign', 'Campaign (optional)', 'text', 'e.g. December kayak promo')}
        ${inp('notes', 'Notes (optional)', 'text', '', 'full')}
      </div>
      <div class="adform-actions"><button class="btn primary" type="button" data-ad="save">Save ad results</button><span class="adform-msg${f.err ? ' err' : ''}" id="admsg">${esc(f.msg)}</span></div>`;
  }

  function adsSection(d) {
    const a = d.ads || {}, cur = (d.totals || {}).currency, rows = a.rows || [];
    const sum = k => rows.reduce((t, r) => t + Number(r[k] || 0), 0);
    const spend = sum('spend'), revenueTotal = sum('revenue'), bookingsTotal = sum('bookings');
    const tile = (k, v, n) => `<div class="tile"><div class="k">${esc(k)}</div><div class="v${String(v).length > 12 ? ' long' : ''}">${esc(v)}</div><div class="n">${esc(n)}</div></div>`;
    const tiles = '<div class="tiles" style="margin:0 0 16px">'
      + tile('Ad spend', money(spend, cur), 'entered ad results, this period')
      + tile('Ad clicks', fmt(sum('clicks')), `${fmt(sum('impressions'))} impressions`)
      + tile('Website visits', fmt(sum('visits')), 'from these platforms')
      + tile('Enquiries', fmt(sum('contacts')), 'WhatsApp, call and email taps')
      + tile('Bookings', fmt(bookingsTotal), 'online, by staff and on the platform')
      + tile('Revenue', money(revenueTotal, cur), 'from those bookings')
      + tile('Cost per booking', per(spend, bookingsTotal, cur), 'spend ÷ bookings')
      + tile('Return on ad spend', roas(revenueTotal, spend), 'revenue ÷ spend')
      + '</div>';
    const wide = (t, desc, inner, id) => `<section class="panel"${id ? ` id="${id}"` : ''}><h2>${esc(t)}</h2><p class="desc">${esc(desc)}</p>${inner}</section>`;
    const compare = detailTable(rows, [
      { h: 'Platform', k: 'platform' },
      { h: 'Spend', k: 'spend', n: 1, f: r => r.entries ? money(r.spend, cur) : '—' },
      { h: 'Clicks', k: 'clicks', n: 1, f: r => r.entries ? fmt(r.clicks) : '—' },
      { h: 'CTR', k: 'ctr', n: 1, f: r => r.entries ? pct(r.clicks, r.impressions) : '—' },
      { h: 'Site visits', k: 'visits', n: 1, f: r => fmt(r.visits) },
      { h: 'Enquiries', k: 'contacts', n: 1, f: r => fmt(r.contacts) },
      { h: 'Bookings', k: 'bookings', n: 1, f: r => fmt(r.bookings) },
      { h: 'Revenue', k: 'revenue', n: 1, f: r => r.revenue ? money(r.revenue, cur) : '—' },
      { h: 'Cost / booking', k: 'cpb', n: 1, f: r => per(r.spend, r.bookings, cur) },
      { h: 'Return', k: 'roas', n: 1, f: r => roas(r.revenue, r.spend) }
    ]);
    const entries = (a.entries || []).length
      ? '<div class="scrollx"><table><thead><tr><th>Platform</th><th>Period</th><th>Campaign</th><th class="n">Spend</th><th class="n">Impr.</th><th class="n">Clicks</th><th class="n">Platform bookings</th><th></th></tr></thead><tbody>'
        + a.entries.map(e => `<tr><td>${esc(e.platform)}</td><td>${esc(e.period_start)} → ${esc(e.period_end)}</td><td>${esc(e.campaign || '—')}</td><td class="n">${esc(money(e.spend, cur))}</td><td class="n">${fmt(e.impressions)}</td><td class="n">${fmt(e.clicks)}</td><td class="n">${e.platform_bookings ? fmt(e.platform_bookings) : '—'}</td><td class="n"><button class="linkbtn" type="button" data-ad-del="${esc(e.id)}">Delete</button></td></tr>`).join('')
        + '</tbody></table></div>'
      : '<p class="empty">No ad results entered for this period yet.</p>';
    const tagging = `<div class="tip-note"><b>Tag every ad’s link so its visits count as ads.</b>
      <br>TikTok Ads Manager → ad → URL parameters: <code>utm_source=tiktok&amp;utm_medium=paid&amp;utm_campaign=__CAMPAIGN_NAME__</code>
      <br>Meta Ads Manager (Facebook &amp; Instagram) → ad → Tracking → URL parameters: <code>utm_source={{site_source_name}}&amp;utm_medium=paid&amp;utm_campaign={{campaign.name}}&amp;utm_content={{ad.name}}</code>
      <br>Google Ads tags clicks itself. GetYourGuide sends no visits to the website: enter its bookings and revenue from the GetYourGuide supplier portal above, and put <b>GetYourGuide</b> as the Agent on bookings staff enter for GetYourGuide guests.</div>`;
    return tiles
      + `<div class="adcards">${rows.map(r => adCard(r, cur, a.meta_unsplit_visits)).join('')}</div>`
      + wide('Platforms side by side', 'Spend and clicks from the ad platforms; visits, enquiries and bookings from SkyBook', compare)
      + `<div class="grid2">`
      + wide('Bookings by platform', 'Online, staff and platform bookings together', bars(rows.filter(r => r.bookings).map(r => ({ label: r.platform, count: r.bookings }))))
      + wide('Revenue by platform', 'From those bookings', revenue(rows.filter(r => r.revenue).map(r => ({ label: r.platform, count: r.bookings, revenue: r.revenue })), cur))
      + `</div>`
      + wide('Website visits by platform over time', 'When each platform brought people to the site', socialDaily(a.daily, (a.platforms || []).filter(p => p !== 'GetYourGuide')))
      + wide('Enter ad results', 'Copy spend, impressions and clicks from each platform’s ads dashboard for any period (a week, a month). A period that only partly falls in the dates above is counted in proportion.', adForm() + tagging, 'adresults')
      + wide('Ad results entered', 'Entries that fall in the dates above', entries);
  }

  function sections(d) {
    const cur = (d.totals || {}).currency;
    if (state.tab === 'ads') return { grid: '', wide: adsSection(d) };
    const P = (t, desc, rows, head, lab) => panel(t, desc, rows, head, lab);
    const wide = (t, desc, inner) => `<section class="panel"><h2>${esc(t)}</h2><p class="desc">${esc(desc)}</p>${inner}</section>`;

    if (state.tab === 'overview') return {
      grid: [
        P('Where visitors came from', 'Visits by platform — see Social & promotions for the detail', d.sources, 'Source'),
        P('How they arrived', 'Visits by channel', d.channels, 'Channel', l => CHAN[l] || l),
        P('Referring sites', 'The domain that linked them here', d.referrers, 'Referrer', l => (!l || l === 'Unknown') ? 'Direct (no referrer)' : l),
        P('Most viewed pages', 'By page views', d.top_pages, 'Path'),
        P('Countries', 'From the visitor’s timezone', d.countries, 'Country'),
        P('Devices', 'Phone, tablet or desktop', d.devices, 'Device'),
        P('New vs returning', 'Visitors by type', d.visitor_split, 'Type')
      ].join(''), wide: ''
    };

    if (state.tab === 'social') return { grid: '', wide: socialSection(d) };

    if (state.tab === 'acquisition') return {
      grid: [
        P('Channels', 'Visits by how they arrived', d.channels, 'Channel', l => CHAN[l] || l),
        P('Sources', 'Visits by platform', d.sources, 'Source'),
        P('Referring sites', 'Linking domain', d.referrers, 'Referrer', l => (!l || l === 'Unknown') ? 'Direct (no referrer)' : l),
        P('Landing pages', 'First page of the visit', d.landing_pages, 'Path'),
        P('Campaign sources', 'utm_source', d.utm_sources, 'Source'),
        P('Campaigns', 'utm_campaign', d.utm_campaigns, 'Campaign'),
        P('Campaign mediums', 'utm_medium', d.utm_mediums, 'Medium')
      ].join(''), wide: ''
    };

    if (state.tab === 'behaviour') return {
      grid: [
        P('Landing pages', 'Where visits start', d.landing_pages, 'Path'),
        P('Exit pages', 'Where visits end', d.exit_pages, 'Path'),
        P('Time on page', 'Engaged time per view', d.engagement_time, 'Bucket'),
        P('Scroll depth', 'How far down the page', d.scroll_depth, 'Depth'),
        P('Outbound clicks', 'Links off the site', d.outbound, 'Destination'),
        P('Contact clicks', 'Phone, email and WhatsApp taps', d.contact_clicks, 'Type',
          l => ({ contact_phone: 'Phone tap', contact_email: 'Email tap', contact_whatsapp: 'WhatsApp tap' })[l] || l)
      ].join(''),
      wide: wide('Page detail', 'Views, entries, exits, engaged time and scroll for every page',
          detailTable(d.page_table, [
            { h: 'Page', k: 'label' }, { h: 'Views', k: 'count', n: 1, f: r => fmt(r.count) },
            { h: 'Entries', k: 'entries', n: 1, f: r => fmt(r.entries) },
            { h: 'Exits', k: 'exits', n: 1, f: r => fmt(r.exits) },
            { h: 'Exit rate', k: 'exit_rate', n: 1, f: r => r.exit_rate + '%' },
            { h: 'Avg time', k: 'avg_seconds', n: 1, f: r => dur(r.avg_seconds) },
            { h: 'Avg scroll', k: 'avg_scroll', n: 1, f: r => r.avg_scroll + '%' }
          ]))
        + wide('Common journeys', 'The first pages of a session, in order', bars(d.journeys) + tableView(d.journeys, 'Journey'))
        + wide('Tracked interactions', 'Events fired on the sites', bars(d.events, { label: l => ({ cta: 'Tagged CTA', outbound: 'Outbound link', contact_phone: 'Phone tap', contact_email: 'Email tap', contact_whatsapp: 'WhatsApp tap' })[l] || l }))
    };

    if (state.tab === 'audience') return {
      grid: [
        P('Countries', 'From the visitor’s timezone', d.countries, 'Country'),
        P('Timezones', 'Raw browser timezone', d.timezones, 'Timezone'),
        P('Languages', 'Browser language', d.languages, 'Language'),
        P('New vs returning', 'Visitors by type', d.visitor_split, 'Type'),
        P('Local time of day', 'The visitor’s own clock', d.by_local_hour, 'Hour'),
        P('Preferences', 'What their device asks for', d.preferences, 'Preference')
      ].join(''), wide: ''
    };

    if (state.tab === 'technology') return {
      grid: [
        P('Devices', 'Phone, tablet or desktop', d.devices, 'Device'),
        P('Browsers', 'Browser in use', d.browsers, 'Browser'),
        P('Browser versions', 'Major version', d.browser_versions, 'Version'),
        P('Operating systems', 'Platform', d.operating_systems, 'OS'),
        P('OS versions', 'Platform version', d.os_versions, 'Version'),
        P('Screen sizes', 'Physical screen', d.screen_sizes, 'Resolution'),
        P('Viewport sizes', 'Actual browser window', d.viewport_sizes, 'Size'),
        P('Orientation', 'Portrait or landscape', d.orientations, 'Orientation'),
        P('Connection quality', 'Reported network type', d.connections, 'Connection'),
        P('CPU cores', 'Logical processors', d.cpu_cores, 'Cores'),
        P('Device memory', 'Reported RAM (GB)', d.device_memory, 'GB')
      ].join(''), wide: ''
    };

    if (state.tab === 'speed') {
      const sp = d.speed || {};
      const tile = (k, v, n) => `<div class="tile"><div class="k">${esc(k)}</div><div class="v">${esc(v)}</div><div class="n">${esc(n)}</div></div>`;
      return {
        grid: '',
        wide: wide('Real-user page speed', `Measured in visitors’ own browsers · ${fmt(sp.samples)} samples`,
            '<div class="tiles" style="margin:0">'
            + tile('Server response', ms(sp.ttfb_median), 'median time to first byte')
            + tile('First paint', ms(sp.fcp_median), 'median first contentful paint')
            + tile('Fully loaded', ms(sp.load_median), 'median load complete')
            + tile('Avg response', ms(sp.ttfb_avg), 'mean TTFB')
            + tile('Avg first paint', ms(sp.fcp_avg), 'mean FCP')
            + tile('Avg loaded', ms(sp.load_avg), 'mean load')
            + '</div>')
          + wide('Slowest pages', 'Median full load time — the pages worth optimising first',
              detailTable(d.slowest_pages, [{ h: 'Page', k: 'label' }, { h: 'Median load', k: 'count', n: 1, f: r => ms(r.count) }]))
      };
    }

    // Revenue
    return {
      grid: '',
      wide: wide('Revenue by channel', 'Bookings attributed to how the guest arrived', revenue(d.revenue_by_channel, cur, l => CHAN[l] || l))
        + wide('Revenue by source', 'The platform the guest came from (TikTok, Instagram, Google…)', revenue(d.revenue_by_source, cur))
        + wide('Revenue by campaign', 'The promotion or ad campaign on the link they came from', revenue(d.revenue_by_campaign, cur, campaignName))
        + wide('Revenue by country', 'Where the booking guest was browsing from', revenue(d.revenue_by_country, cur))
        + wide('Revenue by device', 'What they booked on', revenue(d.revenue_by_device, cur))
    };
  }

  function render(d) {
    state.data = d;
    tiles(d);
    timeline(d.timeline || []);
    const since = (d.range || {}).since;
    let sinceEl = $('since');
    if (!sinceEl) { sinceEl = document.createElement('p'); sinceEl.id = 'since'; sinceEl.className = 'since'; $('tiles').after(sinceEl); }
    sinceEl.textContent = since ? `Counting from ${new Date(since).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })} — the last fresh start. Nothing from before then is included.` : '';

    const s = sections(d);
    $('panels').innerHTML = s.grid;
    $('wide').innerHTML = s.wide;

    // A missing table and genuinely-zero traffic look identical from the
    // numbers alone, so say which one it is.
    const diag = d.diagnostics || {};
    const none = !(d.totals || {}).page_views;
    $('nodata').classList.toggle('hide', !none);
    if (diag.visits_table_missing) {
      $('nodata').innerHTML = '<b>The analytics tables do not exist in the database yet.</b> This is a setup step, not a '
        + 'traffic problem — the site_visits table has not been created, so nothing can be recorded. Run the analytics '
        + 'migration (<code>supabase/migrations/202609080001_skybook_site_analytics.sql</code>) against this project, '
        + 'then reload.' + (diag.visits_probe_error ? ' Database said: <code>' + esc(diag.visits_probe_error) + '</code>.' : '');
    } else if (none) {
      $('nodata').innerHTML = '<b>No visits recorded for this brand yet.</b> Analytics counts visits from the moment the '
        + 'tracking script goes live on the site — it cannot show traffic from before then. If the site was deployed '
        + 'recently, check back in a few minutes.';
    }
  }

  function csv() {
    const d = state.data;
    if (!d) return;
    const rows = [['section', 'label', 'count', 'extra']];
    [['channel', d.channels], ['referrer', d.referrers], ['page', d.top_pages], ['landing_page', d.landing_pages],
     ['exit_page', d.exit_pages], ['journey', d.journeys], ['country', d.countries], ['timezone', d.timezones],
     ['language', d.languages], ['device', d.devices], ['orientation', d.orientations], ['browser', d.browsers],
     ['browser_version', d.browser_versions], ['os', d.operating_systems], ['os_version', d.os_versions],
     ['connection', d.connections], ['screen_size', d.screen_sizes], ['viewport_size', d.viewport_sizes],
     ['cpu_cores', d.cpu_cores], ['device_memory', d.device_memory], ['preference', d.preferences],
     ['utm_source', d.utm_sources], ['utm_campaign', d.utm_campaigns], ['utm_medium', d.utm_mediums],
     ['engagement_time', d.engagement_time], ['scroll_depth', d.scroll_depth], ['event', d.events],
     ['outbound', d.outbound], ['contact_click', d.contact_clicks], ['slowest_page_ms', d.slowest_pages],
     ['local_hour', d.by_local_hour], ['hour_utc', d.by_hour], ['weekday', d.by_weekday]]
      .forEach(([name, list]) => (list || []).forEach(r => rows.push([name, r.label, r.count, ''])));
    [['revenue_by_channel', d.revenue_by_channel], ['revenue_by_source', d.revenue_by_source],
     ['revenue_by_campaign', d.revenue_by_campaign], ['revenue_by_country', d.revenue_by_country],
     ['revenue_by_device', d.revenue_by_device]]
      .forEach(([name, list]) => (list || []).forEach(r => rows.push([name, r.label, r.count, r.revenue])));
    (d.sources || []).forEach(r => rows.push(['source_visits', r.label, r.count,
      `channel=${r.channel};from_ads=${r.paid_sessions};visitors=${r.visitors};whatsapp_taps=${r.whatsapp};contact_taps=${r.contacts};online_bookings=${r.bookings};revenue=${r.revenue}`]));
    (d.campaigns || []).forEach(r => rows.push(['campaign_visits', r.label, r.count,
      `platform=${r.source};type=${r.medium};contact_taps=${r.contacts};online_bookings=${r.bookings};revenue=${r.revenue}`]));
    ((d.heard_about || {}).rows || []).forEach(r => rows.push(['heard_about_bookings', HEARD[r.label] || r.label, r.count, r.revenue]));
    ((d.social || {}).daily || []).forEach(p => (d.social.platforms || []).forEach(name => rows.push([`daily_${name.toLowerCase()}_visits`, p.date, p[name] || 0, ''])));
    (d.page_table || []).forEach(r => rows.push(['page_detail', r.label, r.count,
      `entries=${r.entries};exits=${r.exits};exit_rate=${r.exit_rate}%;avg_s=${r.avg_seconds};avg_scroll=${r.avg_scroll}%`]));
    ((d.ads || {}).rows || []).forEach(r => rows.push(['ad_platform', r.platform, r.bookings,
      `spend=${r.spend};impressions=${r.impressions};clicks=${r.clicks};site_visits=${r.visits};ad_visits=${r.ad_visits};engaged_visits=${r.engaged_visits};whatsapp_taps=${r.whatsapp};contact_taps=${r.contacts};online_bookings=${r.online_bookings};staff_bookings=${r.staff_bookings};platform_bookings=${r.platform_bookings};revenue=${r.revenue}`]));
    Object.entries(d.totals || {}).forEach(([k, v]) => rows.push(['total', k, v, '']));
    Object.entries(d.speed || {}).forEach(([k, v]) => rows.push(['speed_ms', k, v, '']));
    (d.timeline || []).forEach(p => {
      rows.push(['daily_views', p.date, p.views, '']);
      rows.push(['daily_visitors', p.date, p.visitors, '']);
      rows.push(['daily_sessions', p.date, p.sessions, '']);
    });
    const body = rows.map(r => r.map(v => `"${String(v ?? '').replace(/"/g, '""')}"`).join(',')).join('\r\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([body], { type: 'text/csv' }));
    a.download = `skybook-analytics-${state.brand}-${state.from}-to-${state.to}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }

  async function refresh() {
    $('sub').textContent = 'Loading…';
    try {
      render(await load());
      $('sub').textContent = `${state.brand === 'iventure' ? 'Iventure' : 'True Travel'} · ${state.from} to ${state.to}`;
    } catch (err) {
      if (err && err.message === 'AUTH') {
        location.href = 'login.html?next=analytics.html';
        return;
      }
      $('sub').textContent = (err && err.message) || 'Could not load analytics.';
    }
  }

  function bind() {
    document.querySelectorAll('[data-brand]').forEach(b => b.addEventListener('click', () => {
      document.querySelectorAll('[data-brand]').forEach(o => o.setAttribute('aria-pressed', String(o === b)));
      state.brand = b.dataset.brand;
      state.lb.url = '';
      refresh();
    }));
    document.querySelectorAll('[data-days]').forEach(b => b.addEventListener('click', () => {
      document.querySelectorAll('[data-days]').forEach(o => o.setAttribute('aria-pressed', String(o === b)));
      setRange(Number(b.dataset.days));
      refresh();
    }));
    $('apply').addEventListener('click', () => {
      state.from = $('from').value || state.from;
      state.to = $('to').value || state.to;
      document.querySelectorAll('[data-days]').forEach(o => o.setAttribute('aria-pressed', 'false'));
      refresh();
    });
    document.querySelectorAll('#tabs button').forEach(b => b.addEventListener('click', () => {
      document.querySelectorAll('#tabs button').forEach(o => o.setAttribute('aria-selected', String(o === b)));
      state.tab = b.dataset.tab;
      if (state.data) render(state.data);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }));
    $('csv').addEventListener('click', csv);
    // Promotion link builder (re-rendered with the tab, so listen on its container).
    const lbInput = ev => {
      const el = ev.target && ev.target.closest && ev.target.closest('[data-lb]');
      if (!el || !['source', 'medium', 'campaign', 'url'].includes(el.dataset.lb)) return;
      state.lb[el.dataset.lb] = el.value;
      const out = document.querySelector('[data-lb="out"]');
      if (out) out.value = buildLink();
    };
    $('wide').addEventListener('input', lbInput);
    $('wide').addEventListener('change', lbInput);
    $('wide').addEventListener('click', async ev => {
      const btn = ev.target && ev.target.closest && ev.target.closest('[data-lb="copy"]');
      if (!btn) return;
      const out = document.querySelector('[data-lb="out"]');
      if (!out || !/^https?:\/\//.test(out.value)) { const name = document.querySelector('[data-lb="campaign"]'); if (name) name.focus(); return; }
      try { await navigator.clipboard.writeText(out.value); } catch (e) { out.select(); try { document.execCommand('copy'); } catch (err) {} }
      btn.textContent = 'Copied ✓';
      setTimeout(() => { btn.textContent = 'Copy link'; }, 1600);
    });
    // Ad results form (also re-rendered with the tab).
    const adInput = ev => {
      const el = ev.target && ev.target.closest && ev.target.closest('[data-ad]');
      if (!el || el.dataset.ad === 'save') return;
      state.adForm[el.dataset.ad] = el.value;
    };
    $('wide').addEventListener('input', adInput);
    $('wide').addEventListener('change', adInput);
    $('wide').addEventListener('click', async ev => {
      const save = ev.target && ev.target.closest && ev.target.closest('[data-ad="save"]');
      const del = ev.target && ev.target.closest && ev.target.closest('[data-ad-del]');
      const f = state.adForm;
      if (save) {
        save.disabled = true;
        try {
          await api('POST', '/admin/ad-results', { ...f, brand: state.brand });
          Object.assign(f, { campaign: '', spend: '', impressions: '', clicks: '', platform_bookings: '', platform_revenue: '', notes: '', msg: `Saved ${f.platform} results.`, err: false });
          await refresh();
          const box = $('adresults'); if (box) box.scrollIntoView({ block: 'start' });
        } catch (e) {
          f.msg = e.message || 'Could not save.'; f.err = true;
          const m = $('admsg'); if (m) { m.textContent = f.msg; m.className = 'adform-msg err'; }
        } finally { save.disabled = false; }
      }
      if (del) {
        if (!confirm('Delete these ad results?')) return;
        try { await api('DELETE', `/admin/ad-results/${encodeURIComponent(del.dataset.adDel)}`); await refresh(); }
        catch (e) { alert(e.message || 'Could not delete.'); }
      }
    });
    $('reset').addEventListener('click', async () => {
      const name = state.brand === 'iventure' ? 'Iventure' : 'True Travel';
      if (!confirm(`Start ${name} analytics fresh from now?\n\nEvery visit and click recorded so far for ${name} is moved to the archive and the dashboard counts from this moment. Ad results you entered are kept. Managers only.`)) return;
      try { await api('POST', '/admin/analytics/reset', { brand: state.brand }); await refresh(); }
      catch (e) { alert(e.message || 'Could not clear analytics.'); }
    });
    let resizeTimer = null;
    window.addEventListener('resize', () => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => { if (state.data) render(state.data); }, 180);
    });
  }

  (async () => {
    if (!booking || !booking.createSupabaseClient) {
      $('gate').textContent = 'The SkyBook shared library did not load. Reload the page.';
      return;
    }
    try {
      await token();
    } catch (e) {
      location.href = 'login.html?next=analytics.html';
      return;
    }
    $('gate').classList.add('hide');
    $('app').classList.remove('hide');
    setRange(30);
    state.adForm.period_start = state.from;
    state.adForm.period_end = state.to;
    bind();
    refresh();
  })();
})();
