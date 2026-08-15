// ROLIMAD background service worker.
// - Auto Advertise: scheduled trade-ad posting via chrome.alarms (15 min cooldown)
// - Sniping: poll Rolimons deal activity, notify on deals (NO buying — auto-buy is not built)
// - Inventory fetch / limited search for the popup
// - Desktop notifications

const AD_ALARM = "rolimad-autoad";
const AD_PERIOD_MIN = 15; // Rolimons trade ad cooldown
const SNIPE_ALARM = "rolimad-snipe";
const SNIPE_PERIOD_MIN = 1; // chrome.alarms minimum
const TRADE_ALARM = "rolimad-tradecheck";
const TRADE_PERIOD_MIN = 1;
// Sniping dedup cursor (lastDealTs) + baseline flag (snipeBaselined) live in
// chrome.storage.local so they survive service-worker restarts.

chrome.runtime.onInstalled.addListener(syncAlarms);
chrome.runtime.onStartup.addListener(onBrowserStart);

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === AD_ALARM) runAutoAd().catch(logAsyncError);
  else if (alarm.name === SNIPE_ALARM) runSnipeScan().catch(logAsyncError);
  else if (alarm.name === TRADE_ALARM) runTradeScan().catch(logAsyncError);
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg && (msg.type === "TOGGLE" || msg.type === "CONFIG")) {
    console.log(`[ROLIMAD] ${msg.type} ${msg.key} -> ${msg.value}`);
    if (msg.type === "TOGGLE" && msg.key === "autoAd") {
      setAlarm(AD_ALARM, msg.value, AD_PERIOD_MIN);
      maybeNotifyAd("Auto Ad", msg.value ? "Enabled" : "Disabled");
      if (msg.value) runAutoAd(true).catch(logAsyncError); // force: trust msg.value, don't re-read storage
    }
    if (msg.type === "TOGGLE" && msg.key === "sniping") {
      setAlarm(SNIPE_ALARM, msg.value, SNIPE_PERIOD_MIN);
      maybeNotify("Sniping", msg.value ? "Enabled" : "Disabled");
      if (msg.value) {
        // Re-baseline on enable so the existing backlog isn't notified, then scan.
        chrome.storage.local.set({ snipeBaselined: false, lastDealTs: 0 })
          .then(() => runSnipeScan(true))
          .catch(logAsyncError);
      }
    }
    if (msg.type === "TOGGLE" && (msg.key === "notifications" || msg.key === "adNotifications") && msg.value) {
      notify("ROLIMAD", "Notifications enabled");
    }
    if (msg.type === "TOGGLE" && msg.key === "tradeNotifications") {
      setAlarm(TRADE_ALARM, msg.value, TRADE_PERIOD_MIN);
      if (msg.value) {
        notify("ROLIMAD", "Trade notifications enabled");
        // Re-baseline on enable so existing inbound trades aren't notified, then scan.
        chrome.storage.local.set({ tradeBaselined: false, seenTradeIds: [] })
          .then(() => runTradeScan(true))
          .catch(logAsyncError);
      }
    }
    sendResponse({ ok: true });
    return; // synchronous
  }

  if (msg && msg.type === "GET_INVENTORY") {
    getInventory().then(sendResponse).catch((err) => sendResponse({ ok: false, error: errMsg(err) }));
    return true;
  }

  if (msg && msg.type === "SEARCH_LIMITEDS") {
    searchLimiteds(msg.query).then(sendResponse).catch((err) => sendResponse({ ok: false, error: errMsg(err) }));
    return true;
  }

  if (msg && msg.type === "POST_AD") {
    postCurrentAd().then(sendResponse).catch((err) => sendResponse({ ok: false, message: errMsg(err) }));
    return true;
  }

  if (msg && msg.type === "CLEAR_EXPIRED") {
    clearExpiredTrades().then(sendResponse).catch((err) => sendResponse({ ok: false, message: errMsg(err) }));
    return true;
  }

  return false;
});

function errMsg(err) {
  return String((err && err.message) || err);
}

function logAsyncError(err) {
  console.warn("[ROLIMAD] async error:", errMsg(err));
}

// ---- Alarms ----

function setAlarm(name, on, periodMin) {
  if (on) chrome.alarms.create(name, { periodInMinutes: periodMin });
  else chrome.alarms.clear(name);
}

async function syncAlarms() {
  const { autoAd, sniping, tradeNotifications } = await chrome.storage.local.get({
    autoAd: false,
    sniping: false,
    tradeNotifications: false,
  });
  setAlarm(AD_ALARM, autoAd, AD_PERIOD_MIN);
  setAlarm(SNIPE_ALARM, sniping, SNIPE_PERIOD_MIN);
  setAlarm(TRADE_ALARM, tradeNotifications, TRADE_PERIOD_MIN);
}

// On browser launch: re-arm alarms AND post immediately if Auto Advertise is on,
// so advertising resumes without the user opening the popup.
async function onBrowserStart() {
  try {
    await syncAlarms();
    const { autoAd } = await chrome.storage.local.get({ autoAd: false });
    if (autoAd) await runAutoAd();
  } catch (err) {
    logAsyncError(err);
  }
}

// ---- Notifications ----

let notifyCounter = 0;

chrome.notifications.getPermissionLevel((level) => {
  console.log("[ROLIMAD] notification permission:", level);
});

// Icon embedded as a data URL so notify() is fully synchronous: no fetch, no file
// lookup, no async gap (which could let the worker sleep or the icon fail to download).
const NOTIF_ICON = "data:image/png;base64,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";

function notify(title, message, click) {
  // The icon must be a web_accessible_resource for the worker to load it as a
  // notification image; data URLs / non-exposed paths fail with "Unable to download
  // all specified images". Try the exposed file URL first, fall back to the data URL.
  // Encode the click target in the id: "item" opens the Roblox item, "ads" opens Rolimons trades.
  let prefix = "rolimad";
  if (click && click.type === "item") prefix = `rolimad-item-${click.id}`;
  else if (click && click.type === "ads") prefix = "rolimad-ads";
  else if (click && click.type === "trades") prefix = "rolimad-trades";
  const id = `${prefix}-${Date.now()}-${notifyCounter++}`;
  const base = { type: "basic", title, message, priority: 2 };
  chrome.notifications.create(id, {
    ...base,
    iconUrl: chrome.runtime.getURL("icons/icon48.png"),
  }, () => {
    if (!chrome.runtime.lastError) {
      console.log("[ROLIMAD] notification shown:", title, "-", message);
      return;
    }
    console.warn("[ROLIMAD] file-url icon failed:", chrome.runtime.lastError.message, "— retrying data url");
    chrome.notifications.create(id, { ...base, iconUrl: NOTIF_ICON }, () => {
      if (chrome.runtime.lastError) {
        console.warn("[ROLIMAD] notification error:", chrome.runtime.lastError.message);
      } else {
        console.log("[ROLIMAD] notification shown (data url):", title, "-", message);
      }
    });
  });
}

// Click a notification: deal -> Roblox item page; ad posted -> your Rolimons trade ads;
// incoming trade -> your Roblox trades page.
chrome.notifications.onClicked.addListener((id) => {
  const item = /^rolimad-item-(\d+)-/.exec(id);
  if (item) {
    chrome.tabs.create({ url: `https://www.roblox.com/catalog/${item[1]}` });
  } else if (/^rolimad-ads-/.test(id)) {
    chrome.tabs.create({ url: "https://www.rolimons.com/trades" });
  } else if (/^rolimad-trades-/.test(id)) {
    chrome.tabs.create({ url: "https://www.roblox.com/trades" });
  }
  chrome.notifications.clear(id);
});

async function maybeNotify(title, message, click) {
  try {
    const { notifications } = await chrome.storage.local.get({ notifications: true });
    if (notifications) notify(title, message, click);
  } catch (err) {
    console.warn("[ROLIMAD] maybeNotify failed:", errMsg(err));
  }
}

async function maybeNotifyAd(title, message, click) {
  try {
    const { adNotifications } = await chrome.storage.local.get({ adNotifications: true });
    if (adNotifications) notify(title, message, click);
  } catch (err) {
    console.warn("[ROLIMAD] maybeNotifyAd failed:", errMsg(err));
  }
}

// ---- Auth ----

async function getAuthedUser() {
  try {
    const res = await fetch("https://users.roblox.com/v1/users/authenticated", { credentials: "include" });
    if (!res.ok) return null;
    return await res.json();
  } catch (err) {
    return null;
  }
}

// ---- Trade ad posting (Auto Advertise) ----

async function postCurrentAd() {
  const cfg = await chrome.storage.local.get({
    tradeOffer: [],
    tradeRequest: [],
    tradeRobux: 0,
    tradeRequestTags: [],
  });
  if (!cfg.tradeOffer.length && !cfg.tradeRequest.length) {
    return { ok: false, message: "Nothing to advertise — add items first." };
  }
  const me = await getAuthedUser();
  if (!me) return { ok: false, message: "Not logged in to Roblox." };

  const requestItemIds = cfg.tradeRequest.map((it) => Number(it.id));
  let requestTags = cfg.tradeRequestTags || [];
  // Rolimons needs at least one requested item or tag — default to "any".
  if (!requestItemIds.length && !requestTags.length) requestTags = ["any"];

  const res = await postTradeAd({
    playerId: me.id,
    offerItemIds: cfg.tradeOffer.map((it) => Number(it.id)),
    requestItemIds,
    requestTags,
    offerRobux: Number(cfg.tradeRobux) || 0,
  });

  // createad needs a Rolimons session (separate from the Roblox login) — surface that clearly.
  if (!res.ok && (res.status === 401 || res.status === 403)) {
    res.message = "Log in to Rolimons (and link your Roblox account) to post ads.";
  }
  if (res.ok) maybeNotifyAd("Trade ad posted", "Your ad is live on Rolimons.", { type: "ads" });
  else maybeNotifyAd("Ad not posted", res.message || `Rolimons returned ${res.status}.`);
  return res;
}

// Endpoint + payload verified from rolimons.com tradeadcatalog4.js (submit_trade_ad);
// success response is {"success":true}.
async function postTradeAd({ playerId, offerItemIds, requestItemIds, requestTags, offerRobux }) {
  const body = {
    player_id: playerId,
    offer_item_ids: offerItemIds,
    request_item_ids: requestItemIds,
    request_tags: requestTags || [],
  };
  if (offerRobux && offerRobux > 0) body.offer_robux = offerRobux;

  try {
    const res = await fetch("https://api.rolimons.com/tradeads/v1/createad", {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    return {
      ok: res.ok && (data.success === true || data.success === 1),
      status: res.status,
      message: data.message || (res.ok ? "" : `HTTP ${res.status}`),
    };
  } catch (err) {
    return { ok: false, status: 0, message: errMsg(err) };
  }
}

async function runAutoAd(force) {
  if (!force) {
    const { autoAd } = await chrome.storage.local.get({ autoAd: false });
    if (!autoAd) return;
  }
  await postCurrentAd();
}

// ---- Sniping: deal tracking (notify only, NO buying) ----

async function runSnipeScan(force) {
  const cfg = await chrome.storage.local.get({
    sniping: false,
    snipeBasis: "value",
    snipeThreshold: "20",
    snipeThresholdCustom: "",
    snipeProjected: false,
    lastDealTs: 0,
    snipeBaselined: false,
  });
  if (!force && !cfg.sniping) return;

  let pct = cfg.snipeThreshold === "custom" ? Number(cfg.snipeThresholdCustom) : Number(cfg.snipeThreshold);
  if (!pct || pct <= 0) pct = 20;
  const minDiscount = pct / 100;

  let activities;
  try {
    const res = await fetch("https://api.rolimons.com/market/v2/dealactivity");
    if (!res.ok) return;
    const data = await res.json();
    activities = Array.isArray(data.activities) ? data.activities : (Array.isArray(data) ? data : []);
  } catch (err) {
    return;
  }

  const all = await getAllLimiteds().catch(() => []);
  // Catalog unavailable: skip WITHOUT advancing the cursor so a transient failure
  // doesn't permanently bury those deals.
  if (!all.length) return;
  const detail = {};
  for (const it of all) detail[it.id] = it;

  // Row = [timestamp, type, item_id, item_type, price]; type 0 = best price, 1 = RAP.
  const lastSeen = cfg.lastDealTs || 0;
  let newestTs = lastSeen;
  const deals = [];
  for (const row of activities) {
    const ts = row[0];
    const type = row[1];
    const itemId = String(row[2]);
    const price = row[4];
    if (type !== 0) continue;          // only "best price" rows are live listings
    if (ts <= lastSeen) continue;      // only activity we haven't seen
    if (ts > newestTs) newestTs = ts;

    const d = detail[itemId];
    if (!d) continue;
    if (!cfg.snipeProjected && d.projected) continue;
    const baseline = cfg.snipeBasis === "value" ? d.value : d.rap;
    if (!baseline || baseline <= 0 || !price) continue;

    const discount = (baseline - price) / baseline;
    if (discount >= minDiscount) {
      deals.push({ id: itemId, name: d.name, price, pct: Math.round(discount * 100), basis: cfg.snipeBasis });
    }
  }

  console.log(`[ROLIMAD] snipe scan: ${activities.length} rows, ${deals.length} deals >= ${pct}%, baselined=${cfg.snipeBaselined}`);

  // Persist the cursor so it survives service-worker restarts.
  await chrome.storage.local.set({ lastDealTs: newestTs });

  // First scan after enabling just sets the baseline — don't spew the backlog.
  if (!cfg.snipeBaselined) {
    await chrome.storage.local.set({ snipeBaselined: true });
    return;
  }

  // Surface the biggest discounts first, capped to avoid spam.
  deals.sort((a, b) => b.pct - a.pct);
  for (const deal of deals.slice(0, 5)) {
    maybeNotify(
      `Deal: ${deal.name}`,
      `${deal.price.toLocaleString()} R$ — ${deal.pct}% below ${deal.basis.toUpperCase()}`,
      { type: "item", id: deal.id }
    );
  }
}

// ---- Incoming trade notifications (Notifications 2) ----

// Guards against a stalled fetch overlapping the next alarm scan, which would
// double-notify the same trades. Worker restart resets it along with the fetch.
let tradeScanActive = false;

async function runTradeScan(force) {
  if (tradeScanActive) return;
  tradeScanActive = true;
  try {
    const cfg = await chrome.storage.local.get({
      tradeNotifications: false,
      seenTradeIds: [],
      tradeBaselined: false,
      lastTradeTs: null,
    });
    if (!force && !cfg.tradeNotifications) return;

    // Migration from the old timestamp-based build: its baseline flag predates
    // seenTradeIds, so re-baseline instead of notifying the whole backlog.
    if (cfg.lastTradeTs !== null) {
      cfg.tradeBaselined = false;
      chrome.storage.local.remove("lastTradeTs").catch(logAsyncError);
    }

    let trades;
    try {
      const res = await fetch("https://trades.roblox.com/v1/trades/inbound?limit=100&sortOrder=Desc", {
        credentials: "include",
      });
      if (!res.ok) {
        console.warn(`[ROLIMAD] trade scan: inbound fetch ${res.status}${res.status === 401 ? " (not logged in to Roblox)" : ""}`);
        return;
      }
      const data = await res.json();
      trades = Array.isArray(data.data) ? data.data : [];
    } catch (err) {
      console.warn("[ROLIMAD] trade scan: fetch failed —", errMsg(err), "(missing trades.roblox.com permission? reload the extension)");
      return;
    }

    // Dedup by trade id — immune to timestamp format/ordering surprises.
    const seen = new Set(cfg.seenTradeIds);
    const fresh = trades.filter((t) => !seen.has(t.id));

    console.log(`[ROLIMAD] trade scan: ${trades.length} inbound, ${fresh.length} new, baselined=${cfg.tradeBaselined}`);

    // Union old + current ids (capped) so a trade dropping off page 1 and
    // reappearing later can't re-notify.
    const merged = [...new Set([...cfg.seenTradeIds, ...trades.map((t) => t.id)])].slice(-500);
    await chrome.storage.local.set({ seenTradeIds: merged, tradeBaselined: true });

    // First scan after enabling just records the backlog — don't notify it.
    if (!cfg.tradeBaselined) return;

    const shown = fresh.slice(0, 3);
    for (const t of shown) {
      const partner = (t.user && (t.user.displayName || t.user.name)) || "Someone";
      notify("New trade received", `${partner} sent you a trade.`, { type: "trades" });
    }
    if (fresh.length > shown.length) {
      notify("New trades received", `+${fresh.length - shown.length} more inbound trades.`, { type: "trades" });
    }
  } finally {
    tradeScanActive = false;
  }
}

// ---- Clear Expired Trades: decline inbound trades whose sender no longer owns the items ----

let robloxCsrf = "";

// Roblox POSTs need an X-CSRF-TOKEN; a 403 returns the fresh token in the header.
async function robloxPost(url) {
  const doPost = () => fetch(url, {
    method: "POST",
    credentials: "include",
    headers: robloxCsrf ? { "X-CSRF-TOKEN": robloxCsrf } : {},
  });
  let res = await doPost();
  if (res.status === 403) {
    const token = res.headers.get("x-csrf-token");
    if (token) {
      robloxCsrf = token;
      res = await doPost();
    }
  }
  return res;
}

async function getAllInboundTrades() {
  let all = [];
  let cursor = "";
  do {
    const url =
      `https://trades.roblox.com/v1/trades/inbound?limit=100&sortOrder=Desc` +
      `${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
    const res = await fetch(url, { credentials: "include" });
    if (!res.ok) throw new Error(`Inbound trades fetch failed (${res.status}).`);
    const page = await res.json();
    all = all.concat(page.data || []);
    cursor = page.nextPageCursor || "";
  } while (cursor && all.length < 200);
  return all;
}

// null = inventory private/unavailable — caller must NOT decline blind.
async function getOwnedUserAssetIds(userId) {
  const owned = new Set();
  let cursor = "";
  do {
    const url =
      `https://inventory.roblox.com/v1/users/${userId}/assets/collectibles` +
      `?limit=100&sortOrder=Asc${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
    let res;
    try {
      res = await fetch(url, { credentials: "include" });
    } catch (err) {
      return null;
    }
    if (!res.ok) return null;
    const page = await res.json();
    for (const it of page.data || []) owned.add(it.userAssetId);
    cursor = page.nextPageCursor || "";
  } while (cursor);
  return owned;
}

let clearExpiredActive = false;

async function clearExpiredTrades() {
  if (clearExpiredActive) return { ok: false, message: "Already running." };
  clearExpiredActive = true;
  try {
    const me = await getAuthedUser();
    if (!me) return { ok: false, message: "Not logged in to Roblox." };

    const inbound = await getAllInboundTrades();
    if (!inbound.length) return { ok: true, message: "No inbound trades." };

    const invCache = {}; // partner id -> Set of owned userAssetIds, or null (private)
    let declined = 0;
    let skipped = 0;

    for (const t of inbound) {
      let detail;
      try {
        const res = await fetch(`https://trades.roblox.com/v1/trades/${t.id}`, { credentials: "include" });
        if (!res.ok) { skipped++; continue; }
        detail = await res.json();
      } catch (err) {
        skipped++;
        continue;
      }

      const partnerOffer = (detail.offers || []).find((o) => o.user && o.user.id !== me.id);
      if (!partnerOffer || !Array.isArray(partnerOffer.userAssets) || !partnerOffer.userAssets.length) continue;

      const pid = partnerOffer.user.id;
      if (!(pid in invCache)) invCache[pid] = await getOwnedUserAssetIds(pid);
      const owned = invCache[pid];
      if (!owned) { skipped++; continue; }

      const missingItem = partnerOffer.userAssets.some((ua) => !owned.has(ua.id));
      if (!missingItem) continue;

      try {
        const res = await robloxPost(`https://trades.roblox.com/v1/trades/${t.id}/decline`);
        if (res.ok) {
          declined++;
          console.log(`[ROLIMAD] declined trade ${t.id} (${partnerOffer.user.name}: item no longer owned)`);
        } else {
          skipped++;
          console.warn(`[ROLIMAD] decline failed for trade ${t.id}: HTTP ${res.status}`);
        }
      } catch (err) {
        skipped++;
      }
    }

    const parts = [`${inbound.length} checked`, `${declined} declined`];
    if (skipped) parts.push(`${skipped} skipped`);
    const message = parts.join(", ");
    console.log("[ROLIMAD] clear expired:", message);
    return { ok: true, message, checked: inbound.length, declined, skipped };
  } finally {
    clearExpiredActive = false;
  }
}

// ---- Rolimons full limited catalog (cached in memory) ----

let limitedsCache = null;
let limitedsCacheTime = 0;
const LIMITEDS_TTL = 5 * 60 * 1000;

async function getAllLimiteds() {
  const now = Date.now();
  if (limitedsCache && now - limitedsCacheTime < LIMITEDS_TTL) return limitedsCache;
  const res = await fetch("https://api.rolimons.com/items/v1/itemdetails");
  if (!res.ok) throw new Error(`Rolimons fetch failed (${res.status}).`);
  const data = await res.json();
  // items: { id: [name, acronym, rap, value, default_value, demand, trend, projected, ...] }
  const list = [];
  for (const [id, arr] of Object.entries(data.items || {})) {
    list.push({
      id: String(id),
      name: arr[0],
      rap: arr[2] || 0,
      value: arr[3] > 0 ? arr[3] : (arr[2] || 0),
      projected: arr[7] === 1,
    });
  }
  limitedsCache = list;
  limitedsCacheTime = now;
  return list;
}

// ---- Your inventory (Add to Offer) ----

async function getInventory() {
  const meRes = await fetch("https://users.roblox.com/v1/users/authenticated", {
    credentials: "include",
  });
  if (meRes.status === 401) return { ok: false, error: "Not logged in to Roblox." };
  if (!meRes.ok) return { ok: false, error: `Auth check failed (${meRes.status}).` };
  const me = await meRes.json();

  let raw = [];
  let cursor = "";
  do {
    const url =
      `https://inventory.roblox.com/v1/users/${me.id}/assets/collectibles` +
      `?limit=100&sortOrder=Asc${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
    const invRes = await fetch(url, { credentials: "include" });
    if (!invRes.ok) return { ok: false, error: `Inventory fetch failed (${invRes.status}).` };
    const page = await invRes.json();
    raw = raw.concat(page.data || []);
    cursor = page.nextPageCursor || "";
  } while (cursor);

  const valueMap = {};
  try {
    const all = await getAllLimiteds();
    for (const it of all) valueMap[it.id] = it.value;
  } catch (err) {
    // values optional
  }

  const thumbMap = await getThumbnails(raw.map((it) => it.assetId));

  const items = raw.map((it) => ({
    id: String(it.assetId),
    userAssetId: it.userAssetId,
    name: it.name,
    rap: it.recentAveragePrice || 0,
    value: valueMap[String(it.assetId)] || 0,
    img: thumbMap[String(it.assetId)] || "",
  }));

  return { ok: true, user: { id: me.id, name: me.name }, items };
}

// ---- Search all limiteds (Add to Request) ----

async function searchLimiteds(query) {
  const q = (query || "").trim().toLowerCase();
  if (!q) return { ok: true, items: [] };
  const all = await getAllLimiteds();
  const matches = all.filter((it) => it.name.toLowerCase().includes(q)).slice(0, 30);
  const thumbMap = await getThumbnails(matches.map((it) => it.id));
  const items = matches.map((it) => ({
    id: it.id,
    name: it.name,
    rap: it.rap,
    value: it.value,
    img: thumbMap[it.id] || "",
  }));
  return { ok: true, items };
}

// ---- Thumbnails (batched, max 100 per request) ----

async function getThumbnails(assetIds) {
  const map = {};
  for (let i = 0; i < assetIds.length; i += 100) {
    const batch = assetIds.slice(i, i + 100);
    if (!batch.length) break;
    const url =
      `https://thumbnails.roblox.com/v1/assets` +
      `?assetIds=${batch.join(",")}&size=150x150&format=Png&isCircular=false`;
    try {
      const res = await fetch(url);
      if (res.ok) {
        const data = await res.json();
        for (const t of data.data || []) {
          if (t.imageUrl) map[String(t.targetId)] = t.imageUrl;
        }
      }
    } catch (err) {
      // skip a failed thumbnail batch
    }
  }
  return map;
}
