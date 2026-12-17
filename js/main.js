/* Kofa prototype behaviour. Plain JavaScript, no libraries.
   Everything here is demo-only: data lives in the page, saved homes in localStorage. */
(function () {
  "use strict";

  var mainScript = document.currentScript;
  if (mainScript && mainScript.src) {
    var themeStylesheet = document.createElement("link");
    themeStylesheet.rel = "stylesheet";
    themeStylesheet.href = mainScript.src.replace(/js\/main\.js(?:\?.*)?$/, "css/kofa-theme.css");
    document.head.appendChild(themeStylesheet);
  }

  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };
  var digits = function (s) { return parseInt(String(s).replace(/\D/g, ""), 10) || 0; };
  var commas = function (n) { return Number(n).toLocaleString("en-US"); };
  var naira = function (n) { return "\u20A6" + commas(Math.round(n)); };
  var page = (location.pathname.split("/").pop() || "index.html").replace(".html", "");

  var store = {
    get: function (k) { try { return JSON.parse(localStorage.getItem(k)); } catch (e) { return null; } },
    set: function (k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }
  };

  function initThemeToggle() {
    var root = document.documentElement;
    var theme = store.get("kofa.theme");
    if (theme !== "light" && theme !== "dark") theme = "light";
    root.dataset.theme = theme;

    var workspace = location.pathname.match(/\/(admin|agent|landlord|tenant)\//);
    if ($(".app")) document.body.dataset.workspace = workspace ? workspace[1] : "workspace";

    var mount = $(".workspace-topbar-actions") || $(".site-nav") || $(".sidebar") || $("main");
    if (!mount) return;

    var button = document.createElement("button");
    button.type = "button";
    button.className = "theme-toggle";
    var icon = document.createElement("span");
    icon.className = "theme-toggle-icon";
    icon.setAttribute("aria-hidden", "true");
    var label = document.createElement("span");
    button.appendChild(icon);
    button.appendChild(label);

    function updateButton() {
      var nextTheme = theme === "dark" ? "light" : "dark";
      icon.textContent = theme === "dark" ? "☀" : "☾";
      label.textContent = nextTheme === "light" ? "Light mode" : "Dark mode";
      button.setAttribute("aria-label", "Switch to " + nextTheme + " mode");
      button.title = "Switch to " + nextTheme + " mode";
    }

    updateButton();

    if (mount.classList.contains("workspace-topbar-actions")) {
      mount.insertBefore(button, $(".workspace-profile", mount));
    } else if (mount.classList.contains("sidebar")) {
      var sidebarHeader = $(".sidebar > div:first-child", mount);
      if (sidebarHeader) {
        sidebarHeader.classList.add("sidebar-head");
        sidebarHeader.appendChild(button);
      } else {
        var sideUser = $(".side-user", mount);
        mount.insertBefore(button, sideUser);
      }
    } else {
      mount.insertBefore(button, mount.firstElementChild);
    }

    button.addEventListener("click", function () {
      theme = theme === "dark" ? "light" : "dark";
      root.dataset.theme = theme;
      store.set("kofa.theme", theme);
      updateButton();
    });
  }

  function createIcon(name) {
    var svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    var use = document.createElementNS("http://www.w3.org/2000/svg", "use");
    svg.setAttribute("class", "i");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("focusable", "false");
    use.setAttribute("href", "#" + name);
    svg.appendChild(use);
    return svg;
  }

  function createBellIcon() {
    var svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    var bell = document.createElementNS("http://www.w3.org/2000/svg", "path");
    var clapper = document.createElementNS("http://www.w3.org/2000/svg", "path");
    svg.setAttribute("class", "i");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("focusable", "false");
    bell.setAttribute("d", "M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9Z");
    clapper.setAttribute("d", "M10 21h4");
    svg.appendChild(bell);
    svg.appendChild(clapper);
    return svg;
  }

  function createCloseIcon() {
    var svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    var path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    svg.setAttribute("class", "i");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("focusable", "false");
    path.setAttribute("d", "m6 6 12 12M18 6 6 18");
    path.setAttribute("fill", "none");
    path.setAttribute("stroke", "currentColor");
    path.setAttribute("stroke-linecap", "round");
    path.setAttribute("stroke-width", "2");
    svg.appendChild(path);
    return svg;
  }

  function initWorkspaceChrome() {
    var app = $(".app");
    var main = app && $(".app-main", app);
    if (!app || !main || $(".workspace-topbar", main)) return;

    var match = location.pathname.match(/\/(admin|agent|landlord|tenant)\//);
    var role = match ? match[1] : "workspace";
    var sidebar = $(".sidebar", app);

    document.body.dataset.workspace = role;

    var topbar = document.createElement("header");
    topbar.className = "workspace-topbar";
    topbar.setAttribute("aria-label", "Workspace tools");

    var search = document.createElement("form");
    search.className = "workspace-search";
    search.action = "../listings.html";
    search.method = "get";
    search.setAttribute("role", "search");
    search.setAttribute("aria-label", "Search homes");

    var searchLabel = document.createElement("label");
    searchLabel.className = "sr-only";
    searchLabel.htmlFor = "workspace-home-search";
    searchLabel.textContent = "Search homes and locations";

    var searchInput = document.createElement("input");
    searchInput.id = "workspace-home-search";
    searchInput.type = "search";
    searchInput.name = "q";
    searchInput.placeholder = "Search properties, locations...";

    var searchButton = document.createElement("button");
    searchButton.type = "submit";
    searchButton.className = "workspace-search-button";
    searchButton.appendChild(createIcon("i-search"));
    var searchButtonLabel = document.createElement("span");
    searchButtonLabel.className = "sr-only";
    searchButtonLabel.textContent = "Search";
    searchButton.appendChild(searchButtonLabel);
    search.appendChild(searchLabel);
    search.appendChild(createIcon("i-search"));
    search.appendChild(searchInput);
    search.appendChild(searchButton);

    var actions = document.createElement("div");
    actions.className = "workspace-topbar-actions";

    var notificationWrap = document.createElement("div");
    notificationWrap.className = "workspace-notification-wrap";
    var notificationButton = document.createElement("button");
    notificationButton.type = "button";
    notificationButton.className = "workspace-icon-link workspace-notification-button";
    notificationButton.setAttribute("aria-label", "Notifications");
    notificationButton.setAttribute("aria-haspopup", "dialog");
    notificationButton.setAttribute("aria-expanded", "false");
    notificationButton.setAttribute("aria-controls", "workspace-notification-panel");
    notificationButton.appendChild(createBellIcon());
    var notificationBadge = document.createElement("span");
    notificationBadge.className = "workspace-notification-badge";
    notificationBadge.hidden = true;
    notificationBadge.setAttribute("aria-hidden", "true");
    notificationButton.appendChild(notificationBadge);

    var notificationPanel = document.createElement("section");
    notificationPanel.id = "workspace-notification-panel";
    notificationPanel.className = "workspace-notification-panel";
    notificationPanel.setAttribute("role", "dialog");
    notificationPanel.setAttribute("aria-modal", "false");
    notificationPanel.setAttribute("aria-labelledby", "workspace-notification-title");
    notificationPanel.tabIndex = -1;
    notificationPanel.hidden = true;
    var notificationHeader = document.createElement("div");
    notificationHeader.className = "workspace-notification-header";
    var notificationTitle = document.createElement("h2");
    notificationTitle.id = "workspace-notification-title";
    notificationTitle.textContent = "Notifications";
    var markReadButton = document.createElement("button");
    markReadButton.type = "button";
    markReadButton.className = "workspace-notification-mark-read";
    markReadButton.textContent = "Mark all as read";
    markReadButton.setAttribute("data-notification-mark-all", "");
    markReadButton.disabled = true;
    notificationHeader.appendChild(notificationTitle);
    notificationHeader.appendChild(markReadButton);
    var notificationState = document.createElement("p");
    notificationState.className = "workspace-notification-state";
    notificationState.setAttribute("data-notification-state", "");
    notificationState.setAttribute("role", "status");
    notificationState.textContent = "Loading your notifications...";
    var notificationList = document.createElement("div");
    notificationList.className = "workspace-notification-list";
    notificationList.setAttribute("data-notification-list", "");
    notificationPanel.appendChild(notificationHeader);
    notificationPanel.appendChild(notificationState);
    notificationPanel.appendChild(notificationList);
    notificationWrap.appendChild(notificationButton);
    notificationWrap.appendChild(notificationPanel);

    function closeNotifications(returnFocus) {
      notificationPanel.hidden = true;
      notificationButton.setAttribute("aria-expanded", "false");
      if (returnFocus) notificationButton.focus();
    }
    notificationButton.addEventListener("click", function () {
      var isOpening = notificationPanel.hidden;
      notificationPanel.hidden = !isOpening;
      notificationButton.setAttribute("aria-expanded", isOpening ? "true" : "false");
      if (isOpening) notificationPanel.focus();
    });
    notificationPanel.addEventListener("click", function (event) {
      if (event.target.closest && event.target.closest("a")) closeNotifications(false);
    });
    document.addEventListener("click", function (event) {
      if (!notificationWrap.contains(event.target)) closeNotifications(false);
    });
    document.addEventListener("keydown", function (event) {
      if (event.key === "Escape" && !notificationPanel.hidden) closeNotifications(true);
    });

    var profile = document.createElement("a");
    profile.className = "workspace-profile";
    profile.href = "settings.html";
    profile.setAttribute("aria-label", "Open profile settings");
    var avatar = document.createElement("span");
    avatar.className = "workspace-avatar";
    avatar.appendChild(createIcon("i-users"));
    var profileText = document.createElement("span");
    profileText.className = "workspace-profile-copy";
    var profileName = document.createElement("strong");
    var sideUserName = $(".side-user strong", app);
    profileName.textContent = sideUserName ? sideUserName.textContent.trim() : "Account";
    profileName.setAttribute("data-profile-name", "");
    var roleName = document.createElement("span");
    roleName.textContent = $(".role-tag", app) ? $(".role-tag", app).textContent.trim() : "KOFA account";
    profileText.appendChild(profileName);
    profileText.appendChild(roleName);
    profile.appendChild(avatar);
    profile.appendChild(profileText);

    if (sidebar) {
      var sidebarHeader = sidebar.firstElementChild;
      var sidebarNav = $(".side-nav", sidebar);
      var mobileBrand = $(".brand", sidebar).cloneNode(true);
      mobileBrand.classList.add("workspace-mobile-brand");
      topbar.appendChild(mobileBrand);

      sidebar.id = "workspace-navigation";
      sidebar.tabIndex = -1;
      if (sidebarHeader) sidebarHeader.classList.add("sidebar-head");

      var drawerProfile = document.createElement("a");
      drawerProfile.className = "workspace-drawer-profile";
      drawerProfile.href = "settings.html";
      drawerProfile.setAttribute("aria-label", "Open profile settings");
      var drawerAvatar = document.createElement("span");
      drawerAvatar.className = "workspace-drawer-avatar";
      drawerAvatar.appendChild(createIcon("i-users"));
      var drawerProfileCopy = document.createElement("span");
      drawerProfileCopy.className = "workspace-drawer-profile-copy";
      var drawerProfileName = document.createElement("strong");
      drawerProfileName.textContent = sideUserName ? sideUserName.textContent.trim() : "Account";
      drawerProfileName.setAttribute("data-profile-name", "");
      var drawerRoleName = document.createElement("span");
      var roleTag = $(".role-tag", sidebar);
      drawerRoleName.textContent = roleTag
        ? roleTag.textContent.trim().replace(/\s+workspace$/i, "")
        : "KOFA account";
      drawerProfileCopy.appendChild(drawerProfileName);
      drawerProfileCopy.appendChild(drawerRoleName);
      drawerProfile.appendChild(drawerAvatar);
      drawerProfile.appendChild(drawerProfileCopy);
      if (sidebarNav) sidebar.insertBefore(drawerProfile, sidebarNav);

      var closeButton = document.createElement("button");
      closeButton.type = "button";
      closeButton.className = "workspace-drawer-close";
      closeButton.setAttribute("aria-label", "Close navigation");
      closeButton.appendChild(createCloseIcon());
      if (sidebarHeader) sidebarHeader.appendChild(closeButton);

      var menuButton = document.createElement("button");
      menuButton.type = "button";
      menuButton.className = "workspace-menu-button";
      menuButton.setAttribute("aria-label", "Open navigation menu");
      menuButton.setAttribute("aria-controls", sidebar.id);
      menuButton.setAttribute("aria-expanded", "false");
      menuButton.appendChild(createIcon("i-menu"));

      var backdrop = document.createElement("button");
      backdrop.type = "button";
      backdrop.className = "workspace-drawer-backdrop";
      backdrop.setAttribute("aria-label", "Close navigation");
      backdrop.tabIndex = -1;
      backdrop.hidden = true;
      app.appendChild(backdrop);

      var mobileNav = window.matchMedia("(max-width: 900px)");
      var roleLabel = role.charAt(0).toUpperCase() + role.slice(1);

      function setNavigationOpen(isOpen, restoreFocus) {
        if (isOpen && !mobileNav.matches) return;
        document.body.classList.toggle("workspace-navigation-open", isOpen);
        menuButton.setAttribute("aria-expanded", isOpen ? "true" : "false");
        menuButton.setAttribute("aria-label", isOpen ? "Close navigation menu" : "Open navigation menu");
        backdrop.hidden = !isOpen;

        if (isOpen) {
          sidebar.setAttribute("role", "dialog");
          sidebar.setAttribute("aria-modal", "true");
          sidebar.setAttribute("aria-label", roleLabel + " navigation");
          sidebar.removeAttribute("aria-hidden");
          if ("inert" in sidebar) sidebar.inert = false;
          closeButton.focus();
        } else {
          sidebar.removeAttribute("role");
          sidebar.removeAttribute("aria-modal");
          sidebar.removeAttribute("aria-label");
          if (mobileNav.matches) {
            sidebar.setAttribute("aria-hidden", "true");
            if ("inert" in sidebar) sidebar.inert = true;
          } else {
            sidebar.removeAttribute("aria-hidden");
            if ("inert" in sidebar) sidebar.inert = false;
          }
          if (restoreFocus && mobileNav.matches) menuButton.focus();
        }
      }

      menuButton.addEventListener("click", function () {
        setNavigationOpen(menuButton.getAttribute("aria-expanded") !== "true", false);
      });
      closeButton.addEventListener("click", function () { setNavigationOpen(false, true); });
      backdrop.addEventListener("click", function () { setNavigationOpen(false, true); });
      $$("a[href]", sidebar).forEach(function (link) {
        link.addEventListener("click", function () {
          if (mobileNav.matches) setNavigationOpen(false, false);
        });
      });
      document.addEventListener("keydown", function (event) {
        if (document.body.classList.contains("workspace-navigation-open")) {
          if (event.key === "Escape") {
            event.preventDefault();
            setNavigationOpen(false, true);
            return;
          }
          if (event.key === "Tab") {
            var focusable = $$("a[href], button:not([disabled]), [tabindex]:not([tabindex='-1'])", sidebar)
              .filter(function (element) { return !element.hidden; });
            if (!focusable.length) {
              event.preventDefault();
              sidebar.focus();
              return;
            }
            var first = focusable[0];
            var last = focusable[focusable.length - 1];
            if (event.shiftKey && (document.activeElement === first || !sidebar.contains(document.activeElement))) {
              event.preventDefault();
              last.focus();
            } else if (!event.shiftKey && (document.activeElement === last || !sidebar.contains(document.activeElement))) {
              event.preventDefault();
              first.focus();
            }
          }
        }
      });

      var syncNavigationMode = function () { setNavigationOpen(false, false); };
      if (mobileNav.addEventListener) mobileNav.addEventListener("change", syncNavigationMode);
      else mobileNav.addListener(syncNavigationMode);
      syncNavigationMode();
    }

    actions.appendChild(notificationWrap);
    actions.appendChild(profile);
    if (sidebar) actions.appendChild(menuButton);
    topbar.appendChild(search);
    topbar.appendChild(actions);
    main.insertBefore(topbar, main.firstElementChild);
  }

  /* Toast ---------------------------------------------------------------- */
  var toastEl, toastTimer;
  function toast(msg) {
    if (!toastEl) {
      toastEl = document.createElement("div");
      toastEl.className = "toast";
      toastEl.setAttribute("role", "status");
      toastEl.setAttribute("aria-live", "polite");
      document.body.appendChild(toastEl);
    }
    toastEl.textContent = msg;
    toastEl.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { toastEl.classList.remove("show"); }, 3200);
  }

  /* Saved homes ---------------------------------------------------------- */
  function initSaved() {
    var saved = store.get("kofa.saved") || [];
    $$(".lcard .save").forEach(function (btn) {
      var h3 = $("h3", btn.closest(".lcard"));
      var key = h3 ? h3.textContent.trim() : "";
      var on = saved.indexOf(key) > -1 || btn.getAttribute("aria-pressed") === "true";
      set(btn, on);
      btn.addEventListener("click", function () {
        var now = btn.getAttribute("aria-pressed") !== "true";
        set(btn, now);
        saved = saved.filter(function (k) { return k !== key; });
        if (now) saved.push(key);
        store.set("kofa.saved", saved);
        toast(now ? "Saved to your homes." : "Removed from saved homes.");
      });
    });
    function set(btn, on) {
      btn.setAttribute("aria-pressed", on ? "true" : "false");
      btn.setAttribute("aria-label", on ? "Remove from saved homes" : "Save this home");
    }
  }

  /* Money inputs: thousands separators while typing ---------------------- */
  function initMoney() {
    $$(".money input").forEach(function (input) {
      input.addEventListener("input", function () {
        var pos = input.selectionStart, before = input.value.slice(0, pos).replace(/\D/g, "").length;
        var d = input.value.replace(/\D/g, "");
        input.value = d ? commas(d) : "";
        var n = 0, i = 0;
        while (i < input.value.length && n < before) { if (/\d/.test(input.value[i])) n++; i++; }
        try { input.setSelectionRange(i, i); } catch (e) {}
      });
    });
  }

  /* Listings: live filter and sort --------------------------------------- */
  function typeOf(title) {
    var t = title.toLowerCase();
    if (/self-contain/.test(t)) return "self-contain";
    if (/mini flat/.test(t)) return "mini flat";
    if (/duplex/.test(t)) return "duplex";
    if (/terrace/.test(t)) return "terrace";
    if (/bungalow/.test(t)) return "bungalow";
    if (/studio/.test(t)) return "studio";
    return "flat";
  }

  function initListings() {
    var form = $(".filters form");
    if (!form) return;
    var grid = $(".grid-cards", form.closest(".results-layout"));
    var count = $(".results-head p");
    var sort = $("#sort");
    var cards = $$(".lcard", grid).map(function (el, i) {
      var title = $("h3", el).textContent.trim();
      var bedsLi = $$(".facts li", el).filter(function (li) { return /bed/i.test(li.textContent); })[0];
      return {
        el: el, order: i, title: title, type: typeOf(title),
        price: digits($(".price", el).textContent),
        beds: bedsLi ? digits(bedsLi.textContent) : 0,
        text: (title + " " + $(".loc", el).textContent).toLowerCase()
      };
    });
    var empty = document.createElement("p");
    empty.className = "notice";
    empty.hidden = true;
    empty.textContent = "No homes match these filters. Try a wider price range or fewer filters.";
    grid.parentNode.insertBefore(empty, grid.nextSibling);

    var f = function (name) { return form.elements[name]; };

    // Pre-fill from the home page search (?q=...&beds=...&max=...)
    var params = new URLSearchParams(location.search);
    ["q", "type", "beds", "min", "max"].forEach(function (n) {
      var v = params.get(n), el = f(n);
      if (!v || !el) return;
      if (n === "min" || n === "max") el.value = commas(digits(v));
      else if (el.tagName === "SELECT") {
        var want = n === "beds" ? String(digits(v)) + (/more/i.test(v) ? " or more" : "") : v;
        $$("option", el).forEach(function (o) { if (o.textContent.trim().toLowerCase() === want.toLowerCase()) el.value = o.value || o.textContent; });
      } else el.value = v;
    });

    function apply() {
      var q = (f("q").value || "").toLowerCase().trim().split(/\s+/).filter(Boolean);
      var type = (f("type").value || "").toLowerCase();
      var bedsRaw = f("beds").value || "", beds = digits(bedsRaw), more = /more/i.test(bedsRaw);
      var min = digits(f("min").value), max = digits(f("max").value);

      var shown = cards.filter(function (c) {
        var ok = q.every(function (w) { return c.text.indexOf(w) > -1; });
        if (type && c.type !== type) ok = false;
        if (beds && (more ? c.beds < beds : c.beds !== beds)) ok = false;
        if (min && c.price < min) ok = false;
        if (max && c.price > max) ok = false;
        return ok;
      });
      var mode = sort ? sort.value : "";
      shown.sort(function (a, b) {
        if (/low to high/i.test(mode)) return a.price - b.price;
        if (/high to low/i.test(mode)) return b.price - a.price;
        return a.order - b.order;
      });
      cards.forEach(function (c) { c.el.hidden = true; });
      shown.forEach(function (c) { c.el.hidden = false; grid.appendChild(c.el); });
      if (count) count.textContent = shown.length + (shown.length === 1 ? " home" : " homes");
      empty.hidden = shown.length > 0;
    }

    form.addEventListener("input", apply);
    form.addEventListener("change", apply);
    form.addEventListener("submit", function (e) { e.preventDefault(); apply(); });
    if (sort) sort.addEventListener("change", apply);
    apply();
  }

  /* Dashboard search boxes (users table, agent pool) ---------------------- */
  function initToolbarSearch() {
    var form = $(".toolbar[role=search]");
    if (!form) return;
    var items = $$(".table tbody tr").concat($$(".grid-cards .lcard"));
    if (!items.length) return;
    var q = form.elements.q;
    var params = new URLSearchParams(location.search);
    if (params.get("q")) q.value = params.get("q");
    function apply() {
      var words = q.value.toLowerCase().trim().split(/\s+/).filter(Boolean);
      var city = form.elements.city ? form.elements.city.value.toLowerCase() : "";
      var beds = form.elements.beds ? digits(form.elements.beds.value) : 0;
      items.forEach(function (el) {
        var t = el.textContent.toLowerCase();
        var ok = words.every(function (w) { return t.indexOf(w) > -1; });
        if (city && t.indexOf(city) < 0) ok = false;
        if (beds && !new RegExp("\\b" + beds + "\\s*(bed|-bedroom)", "i").test(el.textContent)) ok = false;
        el.hidden = !ok;
      });
    }
    form.addEventListener("input", apply);
    form.addEventListener("change", apply);
    form.addEventListener("submit", function (e) { e.preventDefault(); apply(); });
    apply();
  }

  /* Landlord: live price preview and photo previews ----------------------- */
  function initAddProperty() {
    var rent = $("#rent");
    if (rent) {
      var note = $(".notice-amber p", rent.closest(".card"));
      var original = note ? note.innerHTML : "";
      rent.addEventListener("input", function () {
        var n = digits(rent.value);
        if (!note) return;
        note.innerHTML = n
          ? "Kofa adds 10% when an agent publishes your home. At " + naira(n) + " rent, the public price is <strong>" + naira(n * 1.1) + "</strong>, and you receive the full " + naira(n) + "."
          : original;
      });
    }
    var file = $('input[type=file][name=photos]');
    if (!file) return;
    var strip = document.createElement("ul");
    strip.className = "previews";
    file.closest(".drop").appendChild(strip);
    file.addEventListener("change", function () {
      var files = Array.prototype.slice.call(file.files);
      if (files.length > 10) {
        files = files.slice(0, 10);
        try { var dt = new DataTransfer(); files.forEach(function (f) { dt.items.add(f); }); file.files = dt.files; } catch (e) {}
        toast("Only the first 10 photos are kept.");
      }
      strip.innerHTML = "";
      files.forEach(function (f) {
        var li = document.createElement("li"), img = document.createElement("img");
        img.alt = f.name; img.src = URL.createObjectURL(f);
        img.onload = function () { URL.revokeObjectURL(img.src); };
        li.appendChild(img); strip.appendChild(li);
      });
    });
  }

  /* Forms that post to "#": confirm, then move the demo along ------------- */
  var formFlows = {
    login:          { msg: "Logged in. Taking you to your dashboard.", go: "tenant/index.html" },
    register:       { msg: "Account created. Taking you to your dashboard.", go: function (f) { return (f.elements.role && f.elements.role.value || "tenant") + "/index.html"; } },
    safety:         { msg: "Report sent. The Kofa team will review it." },
    listing:        { msg: "Inspection requested. The agent will confirm the time." },
    checkout:       { msg: "Payment received and recorded. Taking you to your payments.", go: "payments.html" },
    "add-property": { msg: "Property uploaded. It is now in the agent pool.", go: "properties.html" },
    "pool-item":    { msg: "Home published under your agent ID.", go: "my-listings.html" },
    settings:       { msg: "Changes saved." }
  };

  function initForms() {
    $$('form[action="#"]').forEach(function (form) {
      form.addEventListener("submit", function (e) {
        e.preventDefault();
        var flow = formFlows[page] || { msg: "Done." };
        toast(flow.msg);
        var dest = typeof flow.go === "function" ? flow.go(form) : flow.go;
        if (dest) setTimeout(function () { location.href = dest; }, 1400);
        else if (page !== "settings") form.reset();
      });
    });
  }

  /* Dashboard actions: Approve, Reject, Suspend and so on ------------------ */
  var outcomes = {
    "approve": ["Approved", "chip-green"], "reject": ["Rejected", "chip-red"],
    "suspend": ["Suspended", "chip-red"], "restore": ["Active", "chip-green"],
    "release commission": ["Released", "chip-green"], "mark as resolved": ["Resolved", "chip-green"],
    "dismiss report": ["Dismissed", "chip-blue"], "unpublish": ["Unpublished", "chip-amber"],
    "remove from public": ["Removed from public", "chip-amber"], "accept": ["Accepted", "chip-green"],
    "decline": ["Declined", "chip-red"], "cancel": ["Cancelled", "chip-red"]
  };

  /* Filtered tabs (New, Pending review, Live...): when an action moves a row
     out of the tab, take it off the list, drop the counts and show an empty note. */
  function leaveTab(row, wrap) {
    setTimeout(function () {
      var tbody = row.parentNode;
      row.remove();
      var tab = $(".tabs a[aria-current]");
      if (tab) tab.textContent = tab.textContent.replace(/\((\d+)\)/, function (m, n) { return "(" + Math.max(0, n - 1) + ")"; });
      var badge = $(".side-nav a[aria-current] .badge");
      if (badge) { var left = digits(badge.textContent) - 1; if (left > 0) badge.textContent = left; else badge.remove(); }
      if (!$$("tr", tbody).length) {
        var note = document.createElement("div");
        note.className = "notice";
        note.innerHTML = "<p>Nothing left here. You are all caught up.</p>";
        wrap.parentNode.replaceChild(note, wrap);
      }
    }, 1100);
  }

  function initActions() {
    document.addEventListener("click", function (e) {
      var a = e.target.closest('a[href="#"]');
      if (!a) return;
      e.preventDefault();
      if (a.hasAttribute("data-api-action")) return;
      var label = a.textContent.trim().toLowerCase();
      var out = outcomes[label];
      var row = a.closest("tr, li, article, .card");
      var chip = row && $(".chip", row);
      if (!out || !chip) { toast("Demo only: this opens a detail view in the full build."); return; }
      chip.className = "chip " + out[1];
      chip.textContent = out[0];
      var box = a.closest(".actions") || a.parentNode;
      $$("a, button", box).forEach(function (el) {
        el.setAttribute("aria-disabled", "true");
        el.style.pointerEvents = "none"; el.style.opacity = ".45";
      });
      toast(out[0] + ".");
      var wrap = row.closest(".table-wrap[data-leaves]");
      if (wrap && row.tagName === "TR") leaveTab(row, wrap);
    });
  }

  /* Mobile menu: close on Escape or after choosing a link ------------------ */
  function initMenu() {
    var t = $(".nav-toggle");
    if (!t) return;
    document.addEventListener("keydown", function (e) { if (e.key === "Escape" && t.checked) { t.checked = false; t.focus(); } });
    $$(".site-nav a").forEach(function (a) { a.addEventListener("click", function () { t.checked = false; }); });
  }

  function init() {
    initWorkspaceChrome();
    initThemeToggle();
    initSaved(); initMoney(); initListings(); initToolbarSearch();
    initAddProperty(); initForms(); initActions(); initMenu();
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init); else init();
})();
