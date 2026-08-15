// ROLIMAD popup logic — reads/saves toggle state and notifies the background worker.

const els = {
    autoAd: document.getElementById("autoAd"),
    sniping: document.getElementById("sniping"),
    footerText: document.getElementById("footerText"),
    statusDot: document.getElementById("statusDot"),
    topbar: document.getElementById("topbar"),
    mainView: document.getElementById("mainView"),
    // Auto Advertise config
    autoAdCard: document.getElementById("autoAdCard"),
    autoAdView: document.getElementById("autoAdView"),
    autoAdBack: document.getElementById("autoAdBack"),
    autoAdSearch: document.getElementById("autoAdSearch"),
    // Sniping config
    snipingCard: document.getElementById("snipingCard"),
    snipingView: document.getElementById("snipingView"),
    snipingBack: document.getElementById("snipingBack"),
    snipeProjected: document.getElementById("snipeProjected"),
    snipeThreshold: document.getElementById("snipeThreshold"),
    snipeCustomRow: document.getElementById("snipeCustomRow"),
    snipeThresholdCustom: document.getElementById("snipeThresholdCustom"),
    snipeBasis: document.getElementById("snipeBasis"),
    notifyToggle: document.getElementById("notifyToggle"),
    adNotify: document.getElementById("adNotify"),
    tradeNotify: document.getElementById("tradeNotify"),
    clearExpired: document.getElementById("clearExpired"),
};

const DEFAULTS = {
    autoAd: false,
    sniping: false,
    notifications: true,
    adNotifications: true,
    tradeNotifications: false,
    snipeProjected: false,
    snipeThreshold: "20",
    snipeThresholdCustom: "",
    snipeBasis: "value",
};

// Load saved state on open.
chrome.storage.local.get(DEFAULTS, (state) => {
    els.autoAd.checked = state.autoAd;
    els.sniping.checked = state.sniping;
    els.snipeProjected.checked = state.snipeProjected;
    els.notifyToggle.checked = state.notifications;
    els.adNotify.checked = state.adNotifications;
    els.tradeNotify.checked = state.tradeNotifications;
    setThreshold(state.snipeThreshold, state.snipeThresholdCustom);
    setBasis(state.snipeBasis);
    updateStatus();
});

function save(key, value) {
    chrome.storage.local.set({
        [key]: value
    });
    chrome.runtime.sendMessage({ type: "TOGGLE", key, value }, () => {
        void chrome.runtime.lastError;
    });
}

function saveConfig(key, value) {
    chrome.storage.local.set({
        [key]: value
    });
    chrome.runtime.sendMessage({ type: "CONFIG", key, value }, () => {
        void chrome.runtime.lastError;
    });
}

function updateStatus() {
    const active = [];
    if (els.autoAd.checked) active.push("Auto Ad");
    if (els.sniping.checked) active.push("Sniping");
    els.footerText.textContent = active.length ? active.join(" + ") + " active" : "Idle";
    els.statusDot.classList.toggle("on", active.length > 0);
}

els.autoAd.addEventListener("change", () => {
    save("autoAd", els.autoAd.checked);
    updateStatus();
});

els.sniping.addEventListener("change", () => {
    save("sniping", els.sniping.checked);
    updateStatus();
});

// ---- View switching ----

function showView(view) {
    els.topbar.classList.add("hidden");
    els.mainView.classList.add("hidden");
    els.autoAdView.classList.add("hidden");
    els.snipingView.classList.add("hidden");
    view.classList.remove("hidden");
}

function showMain() {
    els.autoAdView.classList.add("hidden");
    els.snipingView.classList.add("hidden");
    els.topbar.classList.remove("hidden");
    els.mainView.classList.remove("hidden");
}

els.autoAdCard.addEventListener("click", (event) => {
    if (event.target.closest(".switch")) return;
    showView(els.autoAdView);
    els.autoAdSearch.focus();
    ensureInventory();
});

els.snipingCard.addEventListener("click", (event) => {
    if (event.target.closest(".switch")) return;
    showView(els.snipingView);
});

els.autoAdBack.addEventListener("click", showMain);
els.snipingBack.addEventListener("click", showMain);

// ---- Sniping config controls ----

function setThreshold(value, customValue) {
    els.snipeThreshold.value = value;
    els.snipeThresholdCustom.value = customValue || "";
    els.snipeCustomRow.classList.toggle("hidden", value !== "custom");
}

function setBasis(value) {
    els.snipeBasis.querySelectorAll(".seg-btn").forEach((btn) => {
        btn.classList.toggle("active", btn.dataset.value === value);
    });
}

els.snipeProjected.addEventListener("change", () => {
    save("snipeProjected", els.snipeProjected.checked);
});

els.notifyToggle.addEventListener("change", () => {
    save("notifications", els.notifyToggle.checked);
});

els.adNotify.addEventListener("change", () => {
    save("adNotifications", els.adNotify.checked);
});

els.tradeNotify.addEventListener("change", () => {
    save("tradeNotifications", els.tradeNotify.checked);
});

els.clearExpired.addEventListener("click", () => {
    els.clearExpired.disabled = true;
    els.footerText.textContent = "Checking inbound trades…";
    chrome.runtime.sendMessage({ type: "CLEAR_EXPIRED" }, (res) => {
        els.clearExpired.disabled = false;
        if (chrome.runtime.lastError || !res) {
            els.footerText.textContent = "No response — reload the extension, then retry.";
            return;
        }
        els.footerText.textContent = res.message || (res.ok ? "Done" : "Clear failed");
    });
});

els.snipeThreshold.addEventListener("change", () => {
    const value = els.snipeThreshold.value;
    els.snipeCustomRow.classList.toggle("hidden", value !== "custom");
    saveConfig("snipeThreshold", value);
    if (value === "custom") els.snipeThresholdCustom.focus();
});

els.snipeThresholdCustom.addEventListener("input", () => {
    saveConfig("snipeThresholdCustom", els.snipeThresholdCustom.value);
});

els.snipeBasis.addEventListener("click", (event) => {
    const btn = event.target.closest(".seg-btn");
    if (!btn) return;
    setBasis(btn.dataset.value);
    saveConfig("snipeBasis", btn.dataset.value);
});

// ---- Auto Advertise: trade ad mini menu ----

const MAX_SLOTS = 4;

const TRADE = {
    target: "offer",
    offer: [],
    request: [],
    requestTags: [],
};

let INVENTORY = [];
let inventoryState = "idle"; // idle | loading | loaded | error
let displayedItems = [];
let searchTimer = null;

const trade = {
    offerSlots: document.getElementById("offerSlots"),
    requestSlots: document.getElementById("requestSlots"),
    offerValue: document.getElementById("offerValue"),
    offerRap: document.getElementById("offerRap"),
    requestValue: document.getElementById("requestValue"),
    requestRap: document.getElementById("requestRap"),
    offerRobux: document.getElementById("offerRobux"),
    submitAd: document.getElementById("submitAd"),
    addTarget: document.getElementById("addTarget"),
    requestTagsEl: document.getElementById("requestTags"),
    invGrid: document.getElementById("invGrid"),
};

function initials(name) {
    return name.split(" ").filter(Boolean).map((w) => w[0]).slice(0, 2).join("").toUpperCase();
}

function thumbHtml(item) {
    if (item.img) {
        return `<img class="thumb" src="${item.img}" alt="${item.name}" loading="lazy" />`;
    }
    return `<div class="thumb">${initials(item.name)}</div>`;
}

function renderSlots(side) {
    const container = side === "offer" ? trade.offerSlots : trade.requestSlots;
    const items = TRADE[side];
    let html = "";
    for (let i = 0; i < MAX_SLOTS; i++) {
        const item = items[i];
        if (item) {
            html += `<div class="slot filled" data-side="${side}" data-index="${i}" title="${item.name}">${thumbHtml(item)}<span class="slot-x">&times;</span></div>`;
        } else if (i === items.length) {
            html += `<div class="slot add" data-side="${side}">+</div>`;
        } else {
            html += `<div class="slot"></div>`;
        }
    }
    container.innerHTML = html;
}

function renderGrid(list, emptyMsg) {
    displayedItems = list;
    if (!list.length) {
        trade.invGrid.innerHTML = `<div class="inv-status">${emptyMsg || "No items."}</div>`;
        return;
    }
    trade.invGrid.innerHTML = list.map((it) => `
        <div class="inv-card" data-id="${it.id}">
            ${thumbHtml(it)}
            <div class="inv-name" title="${it.name}">${it.name}</div>
            <div class="inv-stats"><span>RAP ${it.rap.toLocaleString()}</span><span>${it.value ? "Val " + it.value.toLocaleString() : "Val -"}</span></div>
        </div>
    `).join("");
}

// Decide what the inventory grid shows based on the active tab + search query.
function refreshGrid() {
    const query = (els.autoAdSearch.value || "").trim();

    if (TRADE.target === "offer") {
        // Your inventory, filtered locally — you can only offer what you own.
        if (inventoryState === "loading") return renderGrid([], "Loading inventory&hellip;");
        if (inventoryState === "error") return renderGrid([], "Inventory unavailable.");
        const q = query.toLowerCase();
        return renderGrid(INVENTORY.filter((it) => it.name.toLowerCase().includes(q)), "No items match.");
    }

    // target === "request": your items by default, but searching hits all limiteds.
    if (!query) {
        if (inventoryState === "loading") return renderGrid([], "Loading inventory&hellip;");
        if (inventoryState === "error") return renderGrid([], "Inventory unavailable.");
        return renderGrid(INVENTORY, "No limiteds in your inventory.");
    }

    renderGrid([], "Searching&hellip;");
    clearTimeout(searchTimer);
    const term = query;
    searchTimer = setTimeout(() => {
        chrome.runtime.sendMessage({ type: "SEARCH_LIMITEDS", query: term }, (res) => {
            // Ignore stale responses if the query changed in the meantime.
            if ((els.autoAdSearch.value || "").trim() !== term) return;
            if (chrome.runtime.lastError || !res || !res.ok) {
                return renderGrid([], (res && res.error) || "Search failed.");
            }
            renderGrid(res.items || [], "No limiteds found.");
        });
    }, 300);
}

function updateTotals() {
    const sum = (arr, key) => arr.reduce((total, it) => total + (it[key] || 0), 0);
    trade.offerValue.textContent = sum(TRADE.offer, "value").toLocaleString();
    trade.offerRap.textContent = sum(TRADE.offer, "rap").toLocaleString();
    trade.requestValue.textContent = sum(TRADE.request, "value").toLocaleString();
    trade.requestRap.textContent = sum(TRADE.request, "rap").toLocaleString();
}

function addItem(item) {
    const side = TRADE.target;
    const used = side === "request" ? TRADE.request.length + TRADE.requestTags.length : TRADE[side].length;
    if (used >= MAX_SLOTS) return;
    if (TRADE[side].some((it) => it.id === item.id)) return;
    TRADE[side].push(item);
    renderSlots(side);
    updateTotals();
    saveTrade();
}

function removeItem(side, index) {
    TRADE[side].splice(index, 1);
    renderSlots(side);
    updateTotals();
    saveTrade();
}

function ensureInventory() {
    if (inventoryState === "loaded") return refreshGrid();
    if (inventoryState === "loading") return;
    loadInventory();
}

function loadInventory() {
    inventoryState = "loading";
    refreshGrid();
    chrome.runtime.sendMessage({ type: "GET_INVENTORY" }, (res) => {
        if (chrome.runtime.lastError || !res) {
            inventoryState = "error";
            INVENTORY = [];
            return refreshGrid();
        }
        if (!res.ok) {
            inventoryState = "error";
            INVENTORY = [];
            trade.invGrid.innerHTML = `<div class="inv-status">${res.error || "Failed to load inventory."}</div>`;
            return;
        }
        INVENTORY = res.items || [];
        inventoryState = "loaded";
        refreshGrid();
    });
}

trade.invGrid.addEventListener("click", (event) => {
    const card = event.target.closest(".inv-card");
    if (!card) return;
    const item = displayedItems.find((it) => it.id === card.dataset.id);
    if (item) addItem(item);
});

// Middle-click an item (card or filled slot) to open its Roblox catalog page in a background tab.
function openItemPage(assetId) {
    if (assetId) {
        chrome.tabs.create({ url: `https://www.roblox.com/catalog/${assetId}`, active: false });
    }
}

trade.invGrid.addEventListener("auxclick", (event) => {
    if (event.button !== 1) return;
    const card = event.target.closest(".inv-card");
    if (!card) return;
    event.preventDefault();
    openItemPage(card.dataset.id);
});

function slotAux(event) {
    if (event.button !== 1) return;
    const slot = event.target.closest(".slot.filled");
    if (!slot) return;
    event.preventDefault();
    const item = TRADE[slot.dataset.side][Number(slot.dataset.index)];
    if (item) openItemPage(item.id);
}

trade.offerSlots.addEventListener("auxclick", slotAux);
trade.requestSlots.addEventListener("auxclick", slotAux);

// Stop the middle-click autoscroll cursor from appearing.
function preventMiddleScroll(event) {
    if (event.button === 1 && event.target.closest(".inv-card, .slot.filled")) {
        event.preventDefault();
    }
}

trade.invGrid.addEventListener("mousedown", preventMiddleScroll);
trade.offerSlots.addEventListener("mousedown", preventMiddleScroll);
trade.requestSlots.addEventListener("mousedown", preventMiddleScroll);

function slotClick(event) {
    const slot = event.target.closest(".slot.filled");
    if (!slot) return;
    removeItem(slot.dataset.side, Number(slot.dataset.index));
}

trade.offerSlots.addEventListener("click", slotClick);
trade.requestSlots.addEventListener("click", slotClick);

trade.addTarget.addEventListener("click", (event) => {
    const btn = event.target.closest(".seg-btn");
    if (!btn) return;
    TRADE.target = btn.dataset.value;
    trade.addTarget.querySelectorAll(".seg-btn").forEach((b) => {
        b.classList.toggle("active", b.dataset.value === TRADE.target);
    });
    trade.requestTagsEl.classList.toggle("hidden", TRADE.target !== "request");
    refreshGrid();
});

// ---- Request tags (fill request slots; sent as request_tags) ----

function renderTags() {
    trade.requestTagsEl.querySelectorAll(".tag").forEach((btn) => {
        btn.classList.toggle("active", TRADE.requestTags.includes(btn.dataset.tag));
    });
}

trade.requestTagsEl.addEventListener("click", (event) => {
    const btn = event.target.closest(".tag");
    if (!btn) return;
    const tag = btn.dataset.tag;
    const i = TRADE.requestTags.indexOf(tag);
    if (i >= 0) {
        TRADE.requestTags.splice(i, 1);
    } else {
        if (TRADE.request.length + TRADE.requestTags.length >= MAX_SLOTS) return; // 4 requests max
        TRADE.requestTags.push(tag);
    }
    renderTags();
    saveTrade();
});

trade.submitAd.addEventListener("click", () => {
    saveTrade();
    trade.submitAd.disabled = true;
    trade.submitAd.textContent = "Posting…";
    chrome.runtime.sendMessage({ type: "POST_AD" }, (res) => {
        trade.submitAd.disabled = false;
        trade.submitAd.textContent = "Submit Ad";
        if (chrome.runtime.lastError || !res) return;
        els.footerText.textContent = res.ok ? "Ad posted ✓" : (res.message || "Ad failed");
    });
});

els.autoAdSearch.addEventListener("input", refreshGrid);
trade.offerRobux.addEventListener("input", saveTrade);

function loadTrade() {
    chrome.storage.local.get({ tradeOffer: [], tradeRequest: [], tradeRobux: 0, tradeRequestTags: [] }, (s) => {
        TRADE.offer = Array.isArray(s.tradeOffer) ? s.tradeOffer.slice(0, MAX_SLOTS) : [];
        TRADE.request = Array.isArray(s.tradeRequest) ? s.tradeRequest.slice(0, MAX_SLOTS) : [];
        TRADE.requestTags = Array.isArray(s.tradeRequestTags) ? s.tradeRequestTags.slice(0, MAX_SLOTS) : [];
        trade.offerRobux.value = s.tradeRobux ? String(s.tradeRobux) : "";
        renderSlots("offer");
        renderSlots("request");
        renderTags();
        updateTotals();
    });
}

function saveTrade() {
    chrome.storage.local.set({
        tradeOffer: TRADE.offer,
        tradeRequest: TRADE.request,
        tradeRequestTags: TRADE.requestTags,
        tradeRobux: Number(trade.offerRobux.value) || 0,
    });
}

loadTrade();
