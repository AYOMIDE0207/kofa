/* Kofa API integration. The server is the source of truth for account and transaction data. */
(function () {
  "use strict";

  var $ = function (selector, root) { return (root || document).querySelector(selector); };
  var $$ = function (selector, root) { return Array.prototype.slice.call((root || document).querySelectorAll(selector)); };
  var params = new URLSearchParams(location.search);
  var currentUser = null;
  var isDemoAccount = false;
  var accountSavedHomesPromise = null;
  var naira = function (amount) {
    return "\u20A6" + Number(amount || 0).toLocaleString("en-NG");
  };
  var formatDate = function (value) {
    var date = value instanceof Date ? value : typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)
      ? new Date(Number(value.slice(0, 4)), Number(value.slice(5, 7)) - 1, Number(value.slice(8, 10)))
      : new Date(value);
    return date.toLocaleDateString("en-GB", { day: "2-digit", month: "2-digit", year: "numeric" });
  };
  var formatTime = function (value) {
    var time = String(value || "").trim();
    if (/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)) return time;
    if (/^(?:morning|afternoon|evening)$/i.test(time)) return "Exact time not set";
    var twelveHour = /^(\d{1,2}):([0-5]\d)\s*(am|pm)$/i.exec(time);
    if (!twelveHour) return time || "—";
    var hour = Number(twelveHour[1]) % 12;
    if (twelveHour[3].toLowerCase() === "pm") hour += 12;
    return String(hour).padStart(2, "0") + ":" + twelveHour[2];
  };
  function initRelativeDates() {
    $$("[data-date-offset]").forEach(function (element) {
      var offset = Number(element.dataset.dateOffset);
      if (!Number.isInteger(offset)) return;
      var date = new Date();
      date.setHours(0, 0, 0, 0);
      date.setDate(date.getDate() + offset);
      element.textContent = formatDate(date);
      element.dateTime = date.getFullYear() + "-" + String(date.getMonth() + 1).padStart(2, "0") + "-" +
        String(date.getDate()).padStart(2, "0");
    });
    $$('[data-relative-date="next-saturday"]').forEach(function (element) {
      var date = new Date();
      date.setHours(0, 0, 0, 0);
      var daysUntilSaturday = (6 - date.getDay() + 7) % 7 || 7;
      date.setDate(date.getDate() + daysUntilSaturday);
      element.textContent = "Next one: " + formatDate(date);
      element.dateTime = date.getFullYear() + "-" + String(date.getMonth() + 1).padStart(2, "0") + "-" +
        String(date.getDate()).padStart(2, "0");
    });
  }
  var toast = function (message) {
    var el = $(".toast");
    if (!el) {
      el = document.createElement("div");
      el.className = "toast";
      el.setAttribute("role", "status");
      el.setAttribute("aria-live", "polite");
      document.body.appendChild(el);
    }
    el.textContent = message;
    el.classList.add("show");
    setTimeout(function () { el.classList.remove("show"); }, 3500);
  };
  var api = function (url, options) {
    options = options || {};
    options.credentials = "same-origin";
    return fetch(url, options).then(function (response) {
      return response.json().catch(function () { return {}; }).then(function (body) {
        if (!response.ok) {
          var error = new Error(body.error || "The request could not be completed.");
          error.status = response.status;
          error.code = body.code;
          throw error;
        }
        return body;
      });
    });
  };
  var objectFromForm = function (form) {
    var result = {};
    new FormData(form).forEach(function (value, key) {
      if (value instanceof File) return;
      if (Object.prototype.hasOwnProperty.call(result, key)) {
        if (!Array.isArray(result[key])) result[key] = [result[key]];
        result[key].push(value);
      } else result[key] = value;
    });
    return result;
  };
  var renderText = function (element, text) {
    if (element) element.textContent = text == null ? "" : String(text);
  };
  function renderProfileName(name) {
    var firstName = String(name || "").trim().split(/\s+/)[0];
    $$(".side-user strong, [data-profile-name]").forEach(function (element) {
      renderText(element, name);
    });
    $$("[data-profile-first-name]").forEach(function (element) {
      renderText(element, firstName);
    });
    var heading = $(".app-main .page-head h1");
    if (heading && /^(Hello|Welcome back),/i.test(heading.textContent)) {
      renderText(heading, (currentUser.role === "tenant" ? "Welcome back, " : "Hello, ") + firstName);
    }
  }
  function updateAgentVerificationUI() {
    var isAgent = currentUser && currentUser.role === "agent";
    var isPending = isAgent && currentUser.status === "pending";
    var hasDocument = isAgent && Boolean(currentUser.has_id_document);
    var message = hasDocument
      ? "Your identity is under review. Explore the property pool while we review it; publishing opens after approval."
      : "Your account is unverified. Browse the property pool now, then upload your identity before publishing.";
    document.body.classList.toggle("agent-verification-pending", isPending);
    $$("[data-agent-verification-banner]").forEach(function (element) {
      element.hidden = !isPending;
      if (isPending) element.setAttribute("aria-label", message);
    });
    $$("[data-agent-verification-copy]").forEach(function (element) {
      renderText(element, message);
    });
    $$("[data-agent-overview-intro]").forEach(function (element) {
      renderText(element, isPending
        ? "Browse the property pool and explore your agent workspace."
        : "Your listings, requests and commission.");
    });
    $$("[data-agent-workspace-heading]").forEach(function (element) {
      renderText(element, isPending ? "Your agent workspace is open." : "Keep every opportunity moving.");
    });
    $$("[data-agent-workspace-copy]").forEach(function (element) {
      renderText(element, !isPending
        ? "Find the right homes, follow up on inspections and track your commissions."
        : hasDocument
          ? "Your identity is under review. Explore the workspace now; publishing unlocks after approval."
          : "Explore the property pool and your agent tools. Complete verification before publishing a home.");
    });
    $$("[data-agent-verification-link]").forEach(function (element) {
      element.href = "/agent/settings.html#verification";
      renderText(element, hasDocument ? "Review status" : "Upload identity");
    });
    $$("[data-agent-verification-badge]").forEach(function (element) {
      element.hidden = !isAgent;
      element.className = isAgent && !isPending ? "chip chip-green" : "chip chip-amber";
      renderText(element, isAgent && !isPending ? "Verified" : "Unverified");
    });
    $$("[data-agent-review-status]").forEach(function (element) {
      renderText(element, !isAgent ? "" : !isPending
        ? "Your account has been verified by the Kofa team."
        : hasDocument
          ? "Your identity document has been received. Your account will remain unverified while the Kofa team reviews it."
          : "Upload an identity document to begin review. Your account will remain unverified until it is approved.");
    });
    $$("[data-agent-identity-needed]").forEach(function (element) {
      element.hidden = !isPending || hasDocument;
    });
    $$("[data-agent-id-submitted]").forEach(function (element) {
      element.hidden = !isPending || !hasDocument;
    });
    $$("[data-agent-pending-only]").forEach(function (element) {
      element.hidden = !isPending;
    });
    $$("[data-agent-pending-copy]").forEach(function (element) {
      renderText(element, hasDocument
        ? "Your identity is under review. You can browse the property pool and use your agent workspace; publishing unlocks after approval."
        : "Browse the property pool and explore your agent workspace. Upload your identity from Profile before publishing.");
    });
    $$("[data-agent-workspace-only]").forEach(function (element) {
      element.hidden = !isAgent ||
        (element.hasAttribute("data-demo-only") && !isDemoAccount) ||
        (element.hasAttribute("data-user-only") && isDemoAccount);
    });
  }
  var cell = function (row, text, className) {
    var td = document.createElement("td");
    if (className) td.className = className;
    td.textContent = text == null ? "" : String(text);
    row.appendChild(td);
    return td;
  };
  var actionLink = function (label, action, id, className) {
    var link = document.createElement("a");
    link.href = "#";
    link.className = className || "btn btn-ghost btn-sm";
    link.textContent = label;
    link.dataset.apiAction = action;
    link.dataset.id = id;
    return link;
  };
  function agentIdActionLink(id) {
    var link = actionLink("View ID", "view-agent-id", id);
    link.addEventListener("click", function (event) {
      event.preventDefault();
      event.stopPropagation();
      openAgentIdPreview(id);
    });
    return link;
  }
  var agentIdPreviewUrl = null;
  var agentIdPreviewRequest = 0;

  function openAgentIdPreview(id) {
    var dialog = $("[data-agent-id-preview]");
    if (!dialog) {
      dialog = document.createElement("dialog");
      dialog.className = "agent-id-preview";
      dialog.setAttribute("aria-labelledby", "agent-id-preview-title");

      var header = document.createElement("div");
      header.className = "agent-id-preview-head";
      var title = document.createElement("h2");
      title.id = "agent-id-preview-title";
      title.textContent = "Agent identity document";
      var close = document.createElement("button");
      close.type = "button";
      close.className = "btn btn-ghost btn-sm";
      close.textContent = "Close";
      header.appendChild(title);
      header.appendChild(close);

      var status = document.createElement("p");
      status.dataset.agentIdPreviewStatus = "";
      status.setAttribute("role", "status");
      var image = document.createElement("img");
      image.className = "agent-id-preview-image";
      image.alt = "Agent identity document";
      image.hidden = true;
      var frame = document.createElement("iframe");
      frame.className = "agent-id-preview-frame";
      frame.title = "Agent identity document PDF";
      frame.hidden = true;
      dialog.appendChild(header);
      dialog.appendChild(status);
      dialog.appendChild(image);
      dialog.appendChild(frame);
      document.body.appendChild(dialog);

      close.addEventListener("click", function () { dialog.close(); });
      dialog.addEventListener("close", function () {
        agentIdPreviewRequest++;
        if (agentIdPreviewUrl) URL.revokeObjectURL(agentIdPreviewUrl);
        agentIdPreviewUrl = null;
        image.removeAttribute("src");
        frame.removeAttribute("src");
      });
    }

    var status = $("[data-agent-id-preview-status]", dialog);
    var image = $(".agent-id-preview-image", dialog);
    var frame = $(".agent-id-preview-frame", dialog);
    var requestId = ++agentIdPreviewRequest;
    if (agentIdPreviewUrl) URL.revokeObjectURL(agentIdPreviewUrl);
    agentIdPreviewUrl = null;
    image.hidden = true;
    frame.hidden = true;
    image.removeAttribute("src");
    frame.removeAttribute("src");
    status.hidden = false;
    status.textContent = "Loading identity document...";
    if (!dialog.open) dialog.showModal();

    fetch("/api/admin/users/" + encodeURIComponent(id) + "/id-document", {
      credentials: "same-origin"
    }).then(function (response) {
      if (!response.ok) {
        return response.json().catch(function () { return {}; }).then(function (body) {
          throw new Error(body.error || "The identity document could not be loaded.");
        });
      }
      var contentType = (response.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
      if (["application/pdf", "image/jpeg", "image/png", "image/webp"].indexOf(contentType) === -1) {
        throw new Error("This identity document format cannot be previewed.");
      }
      return response.blob().then(function (blob) {
        return { blob: blob, contentType: contentType };
      });
    }).then(function (documentFile) {
      if (requestId !== agentIdPreviewRequest || !dialog.open) return;
      agentIdPreviewUrl = URL.createObjectURL(documentFile.blob);
      if (documentFile.contentType === "application/pdf") {
        frame.src = agentIdPreviewUrl;
        frame.hidden = false;
      } else {
        image.src = agentIdPreviewUrl;
        image.hidden = false;
      }
      status.hidden = true;
    }).catch(function (error) {
      if (requestId !== agentIdPreviewRequest || !dialog.open) return;
      status.textContent = error.message || "The identity document could not be loaded.";
    });
  }

  function showError(error) {
    if (error.status === 401 && location.pathname !== "/login.html" &&
        location.pathname !== "/register.html" && location.pathname !== "/payment-callback.html") {
      location.href = "/login.html";
      return;
    }
    toast(error.message || "The request could not be completed.");
  }

  function initUserProfile() {
    if (!/^\/(admin|tenant|landlord|agent)\//.test(location.pathname)) return Promise.resolve(null);
    return api("/api/auth/me").then(function (data) {
      if (!data.user) {
        location.href = "/login.html";
        return null;
      }
      currentUser = data.user;
      isDemoAccount = Number(currentUser.is_demo) === 1;
      $$("[data-demo-only]").forEach(function (element) {
        element.hidden = !isDemoAccount;
      });
      $$("[data-user-only]").forEach(function (element) {
        element.hidden = isDemoAccount;
      });
      updateAgentVerificationUI();
      var firstName = currentUser.name.trim().split(/\s+/)[0];
      renderProfileName(currentUser.name);
      if (!isDemoAccount) {
        var sideSummary = $(".side-user span");
        if (sideSummary) {
          renderText(sideSummary, currentUser.role === "agent"
            ? "AGT " + String(currentUser.id).padStart(4, "0") +
              (currentUser.status === "pending" ? " · Unverified" : "")
            : currentUser.role === "landlord" ? "0 properties"
              : currentUser.role === "admin" ? "Kofa team" : "Tenant account");
        }
      }
      ["name", "phone", "email"].forEach(function (field) {
        var input = $("#" + field);
        if (input && input.form && input.form.classList.contains("profile-form")) {
          input.value = currentUser[field] || "";
        }
      });
      $$("[data-account-field]").forEach(function (element) {
        var field = element.dataset.accountField;
        if (["name", "email", "phone"].indexOf(field) !== -1) {
          element.value = currentUser[field] || "";
        }
      });
      $$("[data-profile-first-name]").forEach(function (element) {
        renderText(element, firstName);
      });
      $$("[data-profile-field]").forEach(function (element) {
        var field = element.dataset.profileField;
        if (["name", "email", "phone"].indexOf(field) !== -1) {
          element.value = currentUser[field] || "";
        }
      });
      $$("[data-profile-status]").forEach(function (element) {
        renderText(element, currentUser.status === "active" ? "Verified" : "Unverified");
      });
      $$("[data-agent-code]").forEach(function (element) {
        renderText(element, "AGT " + String(currentUser.id).padStart(4, "0"));
      });
      $$("[data-agent-public-profile]").forEach(function (element) {
        element.href = "/agent.html?id=" + encodeURIComponent(currentUser.id);
        element.hidden = currentUser.role !== "agent" || currentUser.status !== "active";
      });
      document.body.classList.remove("workspace-loading");
      document.body.classList.add("workspace-ready");
      return currentUser;
    });
  }

  function initNotifications() {
    var button = $(".workspace-notification-button");
    var badge = $(".workspace-notification-badge");
    var state = $("[data-notification-state]");
    var list = $("[data-notification-list]");
    var markAll = $("[data-notification-mark-all]");
    if (!button || !badge || !state || !list || !markAll || !currentUser) return;

    var storageKey = "kofa.notifications.read." + currentUser.id;
    var notifications = [];
    var readIds = [];
    function saveReadIds() {
      try {
        localStorage.setItem(storageKey, JSON.stringify(readIds));
      } catch (error) {
        toast("Read status could not be saved in this browser.");
      }
    }
    function refreshUnreadCount() {
      var unreadCount = notifications.filter(function (item) {
        return readIds.indexOf(item.id) === -1;
      }).length;
      badge.hidden = unreadCount === 0;
      badge.textContent = unreadCount > 99 ? "99+" : String(unreadCount);
      button.setAttribute("aria-label", unreadCount
        ? unreadCount + " unread notification" + (unreadCount === 1 ? "" : "s")
        : "Notifications");
      markAll.disabled = unreadCount === 0;
      state.textContent = notifications.length
        ? unreadCount ? "You have " + unreadCount + " new notification" + (unreadCount === 1 ? "" : "s") + "."
          : "You're all caught up."
        : "You don't have any notifications yet.";
    }
    function markRead(id) {
      if (readIds.indexOf(id) !== -1) return;
      readIds.push(id);
      saveReadIds();
      refreshUnreadCount();
    }

    list.addEventListener("click", function (event) {
      var item = event.target.closest && event.target.closest("[data-notification-id]");
      if (item) {
        markRead(item.dataset.notificationId);
        item.classList.remove("is-unread");
      }
    });
    markAll.addEventListener("click", function () {
      readIds = notifications.map(function (item) { return item.id; });
      saveReadIds();
      refreshUnreadCount();
      list.querySelectorAll(".workspace-notification-item").forEach(function (item) {
        item.classList.remove("is-unread");
      });
    });

    if (isDemoAccount) {
      state.textContent = "Notifications are unavailable for demo accounts.";
      markAll.disabled = true;
      return;
    }
    state.textContent = "Loading your notifications...";
    api("/api/notifications").then(function (data) {
      if (!data || !Array.isArray(data.notifications)) {
        throw new Error("The notification list could not be loaded.");
      }
      notifications = data.notifications.map(function (item) {
        return {
          id: String(item.id),
          title: String(item.title || "Account update"),
          message: String(item.message || ""),
          href: String(item.href || "settings.html"),
          created_at: item.created_at
        };
      });
      try {
        var storedReadIds = JSON.parse(localStorage.getItem(storageKey) || "[]");
        readIds = Array.isArray(storedReadIds)
          ? storedReadIds.filter(function (id) { return typeof id === "string"; })
          : [];
      } catch (error) {
        readIds = [];
      }
      var currentIds = new Set(notifications.map(function (item) { return item.id; }));
      readIds = readIds.filter(function (id) { return currentIds.has(id); });
      saveReadIds();
      list.textContent = "";
      notifications.forEach(function (notice) {
        var isUnread = readIds.indexOf(notice.id) === -1;
        var link = document.createElement("a");
        link.className = "workspace-notification-item" + (isUnread ? " is-unread" : "");
        link.href = notice.href;
        link.dataset.notificationId = notice.id;
        var dot = document.createElement("span");
        dot.className = "notification-dot";
        dot.setAttribute("aria-hidden", "true");
        var copy = document.createElement("span");
        copy.className = "workspace-notification-copy";
        var title = document.createElement("strong");
        title.textContent = notice.title;
        var message = document.createElement("span");
        message.textContent = notice.message;
        copy.appendChild(title);
        copy.appendChild(message);
        if (notice.created_at) {
          var date = new Date(notice.created_at);
          if (!Number.isNaN(date.getTime())) {
            var time = document.createElement("time");
            time.dateTime = date.toISOString();
            time.textContent = date.toLocaleDateString(undefined, {
              day: "numeric", month: "short", year: "numeric"
            });
            copy.appendChild(time);
          }
        }
        link.appendChild(dot);
        link.appendChild(copy);
        list.appendChild(link);
      });
      refreshUnreadCount();
    }).catch(function (error) {
      state.textContent = "Notifications could not be loaded. Please try again.";
      showError(error);
    });
  }

  function initPublicNavigation() {
    var nav = $(".site-nav");
    if (!nav) return;
    var loginLink = $("[data-public-login]", nav);
    var registerLink = $("[data-public-register]", nav);
    if (!loginLink || !registerLink) return;
    api("/api/auth/me").then(function (data) {
      if (!data.user) {
        loginLink.hidden = false;
        registerLink.hidden = false;
        return;
      }
      var destinations = {
        tenant: "/tenant/index.html",
        landlord: "/landlord/index.html",
        agent: "/agent/index.html",
        admin: "/admin/index.html"
      };
      var canOpenDashboard = data.user.status === "active" ||
        (data.user.role === "agent" && data.user.status === "pending");
      var dashboard = document.createElement(canOpenDashboard ? "a" : "span");
      dashboard.className = registerLink.className;
      if (canOpenDashboard) {
        dashboard.href = destinations[data.user.role] || "/";
        dashboard.textContent = data.user.status === "pending" ? "Agent dashboard" : "My dashboard";
      } else {
        dashboard.textContent = data.user.status === "pending"
          ? "Awaiting approval" : "Account unavailable";
      }
      nav.insertBefore(dashboard, loginLink);
      loginLink.hidden = true;
      registerLink.hidden = true;
    }).catch(function (error) {
      loginLink.hidden = false;
      registerLink.hidden = false;
      showError(error);
    });
  }

  function initPasswordToggles() {
    $$("[data-password-toggle]").forEach(function (button) {
      var input = document.getElementById(button.getAttribute("aria-controls"));
      if (!input || input.type !== "password") return;
      button.addEventListener("click", function () {
        var showPassword = input.type === "password";
        input.type = showPassword ? "text" : "password";
        button.setAttribute("aria-label", showPassword ? "Hide password" : "Show password");
        button.setAttribute("aria-pressed", showPassword ? "true" : "false");
        var icon = $("use", button);
        if (icon) icon.setAttribute("href", showPassword ? "#i-eye-off" : "#i-eye");
      });
    });
  }

  function initPropertyPhotoSelection() {
    var form = $('form[data-api-form="property"]');
    if (!form) return;
    var input = $("[data-property-photo-input]", form);
    var selection = $("[data-property-photo-selection]", form);
    var count = $("[data-property-photo-count]", form);
    var list = $("[data-property-photo-list]", form);
    var status = $("[data-property-photo-status]", form);
    var clearButton = $("[data-clear-property-photos]", form);
    if (!input || !selection || !count || !list || !status || !clearButton) return;

    var selectedPhotos = [];
    var previewUrls = new Map();
    function photoCountText() {
      return selectedPhotos.length + (selectedPhotos.length === 1 ? " photo selected" : " photos selected");
    }

    function releasePreview(file) {
      var previewUrl = previewUrls.get(file);
      if (!previewUrl) return;
      URL.revokeObjectURL(previewUrl);
      previewUrls.delete(file);
    }

    function renderSelection() {
      count.textContent = photoCountText();
      selection.hidden = selectedPhotos.length === 0;
      clearButton.hidden = selectedPhotos.length === 0;
      list.textContent = "";
      selectedPhotos.forEach(function (file, index) {
        var item = document.createElement("li");
        item.className = "landlord-photo-item";
        var image = document.createElement("img");
        image.alt = "Preview of " + file.name;
        image.src = previewUrls.get(file);
        var footer = document.createElement("div");
        footer.className = "landlord-photo-item-footer";
        var filename = document.createElement("span");
        filename.className = "landlord-photo-filename";
        filename.textContent = file.name;
        var removeButton = document.createElement("button");
        removeButton.type = "button";
        removeButton.className = "landlord-photo-remove";
        removeButton.textContent = "×";
        removeButton.setAttribute("aria-label", "Remove " + file.name);
        removeButton.addEventListener("click", function () {
          releasePreview(file);
          selectedPhotos.splice(index, 1);
          renderSelection();
          status.textContent = file.name + " removed. " + photoCountText() + ".";
          status.hidden = false;
        });
        footer.appendChild(filename);
        item.appendChild(image);
        item.appendChild(footer);
        item.appendChild(removeButton);
        list.appendChild(item);
      });
    }

    input.addEventListener("change", function () {
      var chosen = Array.prototype.slice.call(input.files || []);
      if (!chosen.length) return;
      var existing = selectedPhotos.slice();
      var additions = chosen.filter(function (file, index) {
        var duplicate = existing.concat(chosen.slice(0, index)).some(function (selected) {
          return selected.name === file.name && selected.size === file.size &&
            selected.lastModified === file.lastModified;
        });
        return !duplicate;
      });
      additions.forEach(function (file) {
        selectedPhotos.push(file);
        previewUrls.set(file, URL.createObjectURL(file));
      });
      input.value = "";
      renderSelection();

      var message = additions.length
        ? "Added " + additions.length + (additions.length === 1 ? " photo. " : " photos. ")
        : "No new photos added. ";
      message += photoCountText() + ".";
      status.textContent = message;
      status.hidden = false;
    });

    clearButton.addEventListener("click", function () {
      selectedPhotos.forEach(releasePreview);
      selectedPhotos = [];
      input.value = "";
      renderSelection();
      status.textContent = "All selected photos removed.";
      status.hidden = false;
    });

    form.addEventListener("reset", function () {
      selectedPhotos.forEach(releasePreview);
      selectedPhotos = [];
      renderSelection();
      status.textContent = "";
      status.hidden = true;
    });

    form.addEventListener("formdata", function (event) {
      event.formData.delete(input.name);
      selectedPhotos.forEach(function (file) {
        event.formData.append(input.name, file, file.name);
      });
    });
  }

  function initApiForms() {
    $$("form[data-api-form]").forEach(function (form) {
      form.addEventListener("submit", function (event) {
        event.preventDefault();
        var type = form.dataset.apiForm;
        if (type === "profile" && currentUser && currentUser.is_demo) {
          toast("Demo account details cannot be changed.");
          return;
        }
        if (type === "publish" && currentUser && currentUser.role === "agent" &&
            currentUser.status === "pending") {
          sessionStorage.setItem("kofa.notice", currentUser.has_id_document
            ? "Your identity is under review. Publishing will be available after an admin approves your account."
            : "Complete your verification by uploading an identity document before publishing.");
          location.href = "/agent/settings.html#verification";
          return;
        }
        if (type === "payment") {
          toast("Payments are coming soon. You will not be charged.");
          return;
        }
        var url = form.getAttribute("action");
        var options = { method: type === "profile" ? "PATCH" : "POST" };
        if (form.enctype === "multipart/form-data") {
          options.body = new FormData(form);
        } else {
          var data = objectFromForm(form);
          if (type === "reset-password") {
            var password = $('input[name="password"]', form);
            var confirmation = $('input[name="password_confirm"]', form);
            if (!password || !confirmation || password.value !== confirmation.value) {
              toast("The passwords do not match.");
              return;
            }
            data.token = params.get("token") || "";
          }
          if (type === "inspection") data.property_id = params.get("id");
          if (type === "payment") data.inspection_id = params.get("inspection_id");
          if (type === "report") {
            data.name = data.name || data.contact || "";
            data.message = [data.what, data.ref, data.message].filter(Boolean).join(" — ");
          }
          options.headers = { "Content-Type": "application/json" };
          options.body = JSON.stringify(data);
        }
        if (type === "publish") {
          var propertyId = params.get("id");
          if (!propertyId) { toast("Open a property from the agent pool first."); return; }
          url = "/api/agent/properties/" + encodeURIComponent(propertyId) + "/publish";
        }
        api(url, options).then(function (result) {
          if (type === "profile") {
            currentUser = result.user;
            isDemoAccount = Number(currentUser.is_demo) === 1;
            renderProfileName(currentUser.name);
            toast("Your profile has been updated.");
            return;
          }
          if (type === "forgot-password") {
            toast(result.message);
            form.reset();
            return;
          }
          if (type === "reset-password") {
            sessionStorage.setItem("kofa.notice", "Password updated. Log in using your new password.");
            location.href = "/login.html";
            return;
          }
          if (type === "login" || type === "register") {
            var user = result.user;
            if (user.role === "agent" && user.status === "pending") {
              location.href = "/agent/index.html";
              return;
            }
            if (user.status === "pending") {
              sessionStorage.setItem("kofa.notice", type === "register"
                ? "Registration received. Your account is awaiting review."
                : "Your account is still awaiting review.");
              location.href = "/login.html";
              return;
            }
            var destinations = {
              tenant: "/tenant/index.html",
              landlord: "/landlord/index.html",
              agent: "/agent/index.html",
              admin: "/admin/index.html"
            };
            location.href = destinations[user.role] || "/";
            return;
          }
          if (type === "payment") {
            location.href = result.authorization_url;
            return;
          }
          if (type === "property") {
            location.href = "/landlord/properties-pool.html";
            return;
          }
          if (type === "publish") {
            location.href = "/agent/my-listings.html";
            return;
          }
          if (type === "inspection") {
            toast("Inspection request sent.");
            form.reset();
            return;
          }
          if (type === "report") {
            toast("Report sent to the Kofa team.");
            form.reset();
            return;
          }
          if (type === "agent-verification") {
            currentUser.has_id_document = Boolean(result.user && result.user.has_id_document);
            updateAgentVerificationUI();
            form.reset();
            toast("Identity submitted. Your account remains unverified until an admin approves it.");
          }
        }).catch(function (error) {
          if (type === "publish" && error.code === "AGENT_VERIFICATION_REQUIRED") {
            sessionStorage.setItem("kofa.notice",
              "Verify your agent account before publishing. Upload or review your identity from Profile.");
            location.href = "/agent/settings.html#verification";
            return;
          }
          showError(error);
        });
      });
    });
  }

  function makeUploadedPhoto(src, alt) {
    var photo = document.createElement("img");
    photo.className = "photo";
    photo.src = src;
    photo.alt = alt;
    photo.loading = "lazy";
    photo.dataset.uploadedPhoto = "true";
    return photo;
  }

  function renderPropertyGallery(gallery, photos, title) {
    if (!gallery) return;
    var uploadedPhotos = Array.isArray(photos) ? photos.slice(0, 4) : [];
    gallery.textContent = "";
    gallery.classList.toggle("single-photo", uploadedPhotos.length <= 1);
    if (!uploadedPhotos.length) {
      var empty = document.createElement("div");
      empty.className = "photo gallery-empty";
      empty.textContent = "No property photos were uploaded.";
      gallery.appendChild(empty);
      return;
    }
    uploadedPhotos.forEach(function (src, index) {
      gallery.appendChild(makeUploadedPhoto(
        src,
        title + (uploadedPhotos.length > 1 ? " photo " + (index + 1) : "")
      ));
    });
  }

  function makeLandlordPropertyCard(property) {
    var card = document.createElement("article");
    card.className = "landlord-property-card";
    var photoLink = document.createElement("a");
    photoLink.className = "landlord-property-photo";
    photoLink.href = "property.html?id=" + encodeURIComponent(property.id);
    photoLink.setAttribute("aria-label", "Manage " + property.title);
    if (property.photos.length) {
      photoLink.appendChild(makeUploadedPhoto(property.photos[0], property.title));
    } else {
      var photoPlaceholder = document.createElement("span");
      photoPlaceholder.className = "landlord-property-no-photo";
      photoPlaceholder.setAttribute("aria-hidden", "true");
      photoPlaceholder.appendChild(createIcon("i-building"));
      photoLink.appendChild(photoPlaceholder);
    }
    card.appendChild(photoLink);

    var details = document.createElement("div");
    details.className = "landlord-property-details";
    var title = document.createElement("a");
    title.className = "landlord-property-title";
    title.href = photoLink.href;
    title.textContent = property.title;
    var location = document.createElement("span");
    location.className = "landlord-property-location";
    location.textContent = [property.area, property.state].filter(Boolean).join(", ");
    var footer = document.createElement("div");
    footer.className = "landlord-property-footer";
    var status = document.createElement("span");
    status.className = property.status === "published" ? "chip chip-green"
      : property.status === "rented" ? "chip chip-blue"
        : property.status === "pool" ? "chip chip-amber" : "chip";
    status.textContent = property.status === "pool" ? "In agent pool"
      : property.status === "published" ? "Published"
        : property.status === "rented" ? "Rented" : "In progress";
    var rent = document.createElement("strong");
    rent.className = "landlord-property-rent";
    rent.textContent = naira(property.rent) + " / year";
    footer.appendChild(status);
    footer.appendChild(rent);
    details.appendChild(title);
    details.appendChild(location);
    details.appendChild(footer);
    card.appendChild(details);
    return card;
  }

  function initPhotoCarousel(gallery) {
    if (!gallery) return;
    var photos = $$(".photo:not(.gallery-empty)", gallery);
    if (photos.length < 2) {
      gallery.classList.remove("photo-carousel");
      return;
    }
    if ($(".photo-carousel-controls", gallery)) return;

    gallery.classList.add("photo-carousel");
    gallery.setAttribute("role", "group");
    gallery.setAttribute("aria-roledescription", "carousel");
    gallery.setAttribute("aria-label", "Property photos");
    var controls = document.createElement("div");
    controls.className = "photo-carousel-controls";
    var previous = document.createElement("button");
    previous.type = "button";
    previous.className = "carousel-arrow";
    previous.setAttribute("aria-label", "Previous photo");
    previous.textContent = "‹";
    var indicators = document.createElement("div");
    indicators.className = "carousel-indicators";
    var counter = document.createElement("span");
    counter.className = "carousel-count";
    counter.setAttribute("aria-live", "polite");
    var next = document.createElement("button");
    next.type = "button";
    next.className = "carousel-arrow";
    next.setAttribute("aria-label", "Next photo");
    next.textContent = "›";
    var current = 0;
    var dots = photos.map(function (photo, index) {
      var dot = document.createElement("button");
      dot.type = "button";
      dot.className = "carousel-dot";
      dot.setAttribute("aria-label", "Show photo " + (index + 1));
      dot.addEventListener("click", function () { show(index); });
      indicators.appendChild(dot);
      return dot;
    });

    function show(index) {
      current = (index + photos.length) % photos.length;
      photos.forEach(function (photo, photoIndex) {
        photo.hidden = photoIndex !== current;
        photo.setAttribute("aria-hidden", photoIndex !== current ? "true" : "false");
        dots[photoIndex].setAttribute("aria-current", photoIndex === current ? "true" : "false");
      });
      counter.textContent = (current + 1) + " / " + photos.length;
    }

    previous.addEventListener("click", function () { show(current - 1); });
    next.addEventListener("click", function () { show(current + 1); });
    controls.appendChild(previous);
    controls.appendChild(indicators);
    controls.appendChild(counter);
    controls.appendChild(next);
    gallery.appendChild(controls);
    show(0);
  }

  function makeMapPreviewDialog() {
    var dialog = $("[data-map-preview-dialog]");
    if (dialog) return dialog;

    dialog = document.createElement("dialog");
    dialog.className = "map-preview-dialog";
    dialog.setAttribute("aria-labelledby", "map-preview-title");
    dialog.dataset.mapPreviewDialog = "";
    var header = document.createElement("div");
    header.className = "map-preview-head";
    var text = document.createElement("div");
    var title = document.createElement("h2");
    title.id = "map-preview-title";
    title.textContent = "Approximate area";
    var location = document.createElement("p");
    location.className = "muted";
    location.dataset.mapPreviewLocation = "";
    text.appendChild(title);
    text.appendChild(location);
    var close = document.createElement("button");
    close.type = "button";
    close.className = "btn btn-ghost btn-sm";
    close.textContent = "Close";
    close.addEventListener("click", function () { dialog.close(); });
    header.appendChild(text);
    header.appendChild(close);
    var frame = document.createElement("iframe");
    frame.title = "Approximate property area map";
    frame.loading = "lazy";
    frame.referrerPolicy = "no-referrer-when-downgrade";
    dialog.appendChild(header);
    dialog.appendChild(frame);
    document.body.appendChild(dialog);
    return dialog;
  }

  function addMapPreviewButton(locationLine) {
    if (!locationLine || $(".map-preview-trigger", locationLine)) return;
    var locationText = locationLine.textContent.trim();
    if (!locationText) return;
    var button = document.createElement("button");
    button.type = "button";
    button.className = "map-preview-trigger";
    button.setAttribute("aria-label", "Preview approximate location for " + locationText);
    var icon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    icon.classList.add("i");
    icon.setAttribute("viewBox", "0 0 24 24");
    icon.setAttribute("aria-hidden", "true");
    var use = document.createElementNS("http://www.w3.org/2000/svg", "use");
    use.setAttribute("href", "#i-pin");
    icon.appendChild(use);
    button.appendChild(icon);
    button.appendChild(document.createTextNode("View area"));
    button.addEventListener("click", function () {
      var dialog = makeMapPreviewDialog();
      var place = $("[data-map-preview-location]", dialog);
      var frame = $("iframe", dialog);
      renderText(place, locationText);
      frame.src = "https://maps.google.com/maps?q=" + encodeURIComponent(locationText + ", Nigeria") + "&output=embed";
      frame.title = "Approximate location near " + locationText;
      dialog.showModal();
    });
    locationLine.appendChild(button);
  }

  function initMapPreviews() {
    $$(".lcard .loc").forEach(addMapPreviewButton);
  }

  function makePublicCard(item, index) {
    var article = document.createElement("article");
    article.className = "lcard";
    var photo;
    if (item.photos && item.photos.length) {
      photo = makeUploadedPhoto(item.photos[0], item.title);
    } else {
      photo = document.createElement("div");
      photo.className = "photo p" + (index % 7 + 1);
      photo.setAttribute("role", "img");
      photo.setAttribute("aria-label", item.title);
    }
    article.appendChild(photo);

    var save = document.createElement("button");
    save.className = "save";
    save.type = "button";
    function updateSaveState(isSaved) {
      save.setAttribute("aria-pressed", isSaved ? "true" : "false");
      save.setAttribute("aria-label", isSaved ? "Remove from saved homes" : "Save this home");
      save.title = isSaved ? "Remove from saved homes" : "Save this home";
    }
    save.setAttribute("aria-label", "Save this home");
    var heart = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    heart.classList.add("i");
    heart.setAttribute("viewBox", "0 0 24 24");
    heart.setAttribute("aria-hidden", "true");
    var heartPath = document.createElementNS("http://www.w3.org/2000/svg", "use");
    heartPath.setAttribute("href", "#i-heart");
    heart.appendChild(heartPath);
    save.appendChild(heart);
    var savedIds = [];
    try { savedIds = JSON.parse(localStorage.getItem("kofa.saved") || "[]"); } catch (error) {}
    updateSaveState(savedIds.indexOf(String(item.id)) > -1);
    if (!accountSavedHomesPromise) {
      accountSavedHomesPromise = api("/api/auth/me").then(function (session) {
        if (!session.user || session.user.role !== "tenant" || Number(session.user.is_demo) === 1) return null;
        return api("/api/saved-homes").then(function (data) {
          return data.listings.map(function (listing) { return String(listing.id); });
        });
      });
    }
    accountSavedHomesPromise.then(function (ids) {
      if (ids) updateSaveState(ids.indexOf(String(item.id)) > -1);
    }).catch(showError);
    save.addEventListener("click", function () {
      var shouldSave = save.getAttribute("aria-pressed") !== "true";
      api("/api/auth/me").then(function (session) {
        if (session.user && session.user.role !== "tenant") {
          toast("Only tenant accounts can save homes.");
          return;
        }
        if (session.user && Number(session.user.is_demo) !== 1) {
          return api("/api/saved-homes/" + encodeURIComponent(item.id), {
            method: shouldSave ? "PUT" : "DELETE"
          }).then(function () {
            updateSaveState(shouldSave);
            toast(shouldSave ? "Saved to your homes." : "Removed from saved homes.");
          });
        }
        var keys = [];
        try { keys = JSON.parse(localStorage.getItem("kofa.saved") || "[]"); } catch (error) {}
        var key = String(item.id);
        keys = keys.filter(function (saved) { return saved !== key; });
        if (shouldSave) keys.push(key);
        localStorage.setItem("kofa.saved", JSON.stringify(keys));
        updateSaveState(shouldSave);
        toast(shouldSave ? "Saved to your homes." : "Removed from saved homes.");
      }).catch(showError);
    });
    article.appendChild(save);

    var body = document.createElement("div");
    body.className = "lcard-body";
    var price = document.createElement("p");
    price.className = "price";
    price.textContent = naira(item.public_price);
    var perYear = document.createElement("small");
    perYear.textContent = " a year";
    price.appendChild(perYear);
    body.appendChild(price);

    var title = document.createElement("h3");
    var titleLink = document.createElement("a");
    titleLink.href = "/listing.html?id=" + encodeURIComponent(item.id);
    titleLink.textContent = item.title;
    title.appendChild(titleLink);
    body.appendChild(title);

    var locationLine = document.createElement("p");
    locationLine.className = "loc";
    locationLine.textContent = item.area + ", " + item.state;
    addMapPreviewButton(locationLine);
    body.appendChild(locationLine);

    var facts = document.createElement("ul");
    facts.className = "facts";
    var bedrooms = document.createElement("li");
    bedrooms.textContent = item.beds + " beds";
    facts.appendChild(bedrooms);
    var bathrooms = document.createElement("li");
    bathrooms.textContent = item.baths + " baths";
    facts.appendChild(bathrooms);
    body.appendChild(facts);
    article.appendChild(body);

    var footer = document.createElement("div");
    footer.className = "lcard-foot";
    if (item.agent_code) {
      var agentCode = document.createElement("span");
      agentCode.className = "plate";
      agentCode.title = "Registered agent " + item.agent_code;
      agentCode.textContent = item.agent_code;
      footer.appendChild(agentCode);
    }
    if (item.agent_id) {
      var agentLink = document.createElement("a");
      agentLink.href = "/agent.html?id=" + encodeURIComponent(item.agent_id);
      agentLink.textContent = item.agent_name;
      footer.appendChild(agentLink);
    } else if (item.agent_name) {
      footer.appendChild(document.createTextNode(item.agent_name));
    }
    article.appendChild(footer);
    return article;
  }

  function makeAgentPoolPreviewCard(item, index) {
    var article = document.createElement("article");
    article.className = "lcard";
    var photo = item.photos && item.photos.length
      ? makeUploadedPhoto(item.photos[0], item.title)
      : document.createElement("div");
    if (!item.photos || !item.photos.length) {
      photo.className = "photo p" + (index % 7 + 1);
      photo.setAttribute("role", "img");
      photo.setAttribute("aria-label", item.title);
    }
    article.appendChild(photo);

    var body = document.createElement("div");
    body.className = "lcard-body";
    var price = document.createElement("p");
    price.className = "price";
    price.textContent = naira(item.rent);
    var perYear = document.createElement("small");
    perYear.textContent = " landlord rent a year";
    price.appendChild(perYear);
    body.appendChild(price);

    var title = document.createElement("h3");
    var link = document.createElement("a");
    link.href = "/agent/pool-item.html?id=" + encodeURIComponent(item.id);
    link.textContent = item.title;
    title.appendChild(link);
    body.appendChild(title);

    var locationLine = document.createElement("p");
    locationLine.className = "loc";
    locationLine.textContent = [item.area, item.state].filter(Boolean).join(", ");
    body.appendChild(locationLine);

    var facts = document.createElement("ul");
    facts.className = "facts";
    if (item.beds) {
      var bedrooms = document.createElement("li");
      bedrooms.textContent = item.beds + " beds";
      facts.appendChild(bedrooms);
    }
    if (item.baths) {
      var bathrooms = document.createElement("li");
      bathrooms.textContent = item.baths + " baths";
      facts.appendChild(bathrooms);
    }
    if (facts.childNodes.length) body.appendChild(facts);
    article.appendChild(body);

    var footer = document.createElement("div");
    footer.className = "lcard-foot";
    var owner = document.createElement("span");
    owner.textContent = item.owner_name || "Landlord listing";
    footer.appendChild(owner);
    var details = document.createElement("a");
    details.href = link.href;
    details.textContent = "View details";
    footer.appendChild(details);
    article.appendChild(footer);
    return article;
  }

  function initAgentOverviewPanels() {
    var poolGrid = $("[data-agent-pool-preview]");
    var inspectionList = $("[data-agent-overview-inspections]");
    if (location.pathname !== "/agent/index.html" || !currentUser ||
        currentUser.role !== "agent" || isDemoAccount) return;

    if (poolGrid) {
      var poolLoading = $("[data-agent-pool-loading]");
      var poolEmpty = $("[data-agent-pool-empty]");
      api("/api/agent/pool").then(function (data) {
        poolGrid.textContent = "";
        data.properties.slice(0, 2).forEach(function (item, index) {
          poolGrid.appendChild(makeAgentPoolPreviewCard(item, index));
        });
        if (poolLoading) poolLoading.hidden = true;
        if (poolEmpty) poolEmpty.hidden = data.properties.length > 0;
      }).catch(function (error) {
        if (poolLoading) renderText(poolLoading, error.message);
        showError(error);
      });
    }

    if (inspectionList) {
      var inspectionLoading = $("[data-agent-inspections-loading]");
      var inspectionEmpty = $("[data-agent-inspections-empty]");
      var inspectionSummary = $("[data-agent-inspections-summary]");
      api("/api/inspections").then(function (data) {
        var pending = data.inspections.filter(function (inspection) {
          return inspection.status === "pending";
        }).sort(function (a, b) {
          return (a.visit_date + " " + a.visit_time).localeCompare(b.visit_date + " " + b.visit_time);
        });
        inspectionList.textContent = "";
        pending.slice(0, 3).forEach(function (inspection) {
          var row = document.createElement("li");
          var details = document.createElement("div");
          details.className = "grow";
          var tenant = document.createElement("strong");
          tenant.textContent = inspection.tenant_name || "Tenant";
          var context = document.createElement("span");
          context.className = "muted small";
          context.textContent = (inspection.title || "Property inspection") + " · " +
            formatDate(inspection.visit_date) + " · " + formatTime(inspection.visit_time);
          details.appendChild(tenant);
          details.appendChild(context);
          row.appendChild(details);
          var status = document.createElement("span");
          status.className = "chip chip-amber";
          status.textContent = "Pending";
          row.appendChild(status);
          inspectionList.appendChild(row);
        });
        if (inspectionLoading) inspectionLoading.hidden = true;
        if (inspectionEmpty) inspectionEmpty.hidden = pending.length > 0;
        if (inspectionSummary) {
          inspectionSummary.hidden = pending.length <= 3;
          renderText(inspectionSummary, pending.length - 3 + " more pending " +
            (pending.length - 3 === 1 ? "request" : "requests") + " need your attention.");
        }
      }).catch(function (error) {
        if (inspectionLoading) renderText(inspectionLoading, error.message);
        showError(error);
      });
    }
  }

  function initTenantOverviewPanels() {
    if (location.pathname !== "/tenant/index.html" || !currentUser ||
        currentUser.role !== "tenant" || isDemoAccount) return;

    var discovery = $("[data-tenant-discovery]");
    var discoveryLoading = $("[data-tenant-discovery-loading]");
    var discoveryEmpty = $("[data-tenant-discovery-empty]");
    if (discovery) {
      api("/api/listings").then(function (data) {
        discovery.textContent = "";
        data.listings.slice(0, 2).forEach(function (item, index) {
          discovery.appendChild(makePublicCard(item, index));
        });
        if (discoveryLoading) discoveryLoading.hidden = true;
        if (discoveryEmpty) discoveryEmpty.hidden = data.listings.length > 0;
      }).catch(function (error) {
        if (discoveryLoading) renderText(discoveryLoading, error.message);
        showError(error);
      });
    }

    var inspectionPanel = $("[data-tenant-next-inspection]");
    if (inspectionPanel) {
      api("/api/inspections").then(function (data) {
        var today = new Date().toISOString().slice(0, 10);
        var upcoming = data.inspections.filter(function (inspection) {
          return ["pending", "confirmed"].indexOf(inspection.status) !== -1 &&
            inspection.visit_date >= today;
        }).sort(function (a, b) {
          return (a.visit_date + " " + a.visit_time).localeCompare(b.visit_date + " " + b.visit_time);
        });
        inspectionPanel.textContent = "";
        if (!upcoming.length) {
          var empty = document.createElement("p");
          empty.className = "workspace-data-state";
          empty.textContent = "No upcoming inspections yet. Your appointments will appear here.";
          inspectionPanel.appendChild(empty);
          return;
        }
        var next = upcoming[0];
        var details = document.createElement("div");
        details.className = "tenant-inspection-details";
        var title = document.createElement("strong");
        title.textContent = next.title || "Property inspection";
        var locationLine = document.createElement("span");
        locationLine.textContent = [next.area, next.state].filter(Boolean).join(", ");
        var date = document.createElement("span");
        date.textContent = formatDate(next.visit_date) + " at " + formatTime(next.visit_time);
        var status = document.createElement("span");
        status.className = "chip " + (next.status === "confirmed" ? "chip-green" : "chip-amber");
        status.textContent = next.status === "confirmed" ? "Confirmed" : "Awaiting confirmation";
        details.appendChild(title);
        details.appendChild(locationLine);
        details.appendChild(date);
        details.appendChild(status);
        inspectionPanel.appendChild(details);
      }).catch(showError);
    }
  }

  function initListings() {
    var grid = $(".results-layout .grid-cards");
    if (!grid) return;
    var form = $("[data-api-listing-filters]");
    var count = $(".results-head p");
    var empty = $("[data-listings-empty]");
    function load() {
      var query = new URLSearchParams();
      if (form) new FormData(form).forEach(function (value, key) {
        if (value) query.set(key, value);
      });
      var fromUrl = new URLSearchParams(location.search);
      fromUrl.forEach(function (value, key) { if (!query.has(key)) query.set(key, value); });
      grid.textContent = "";
      grid.hidden = true;
      if (count) renderText(count, "Loading current listings…");
      if (empty) {
        renderText(empty, "Loading current listings…");
        empty.hidden = false;
      }
      api("/api/listings?" + query.toString()).then(function (data) {
        grid.textContent = "";
        data.listings.forEach(function (item, index) {
          grid.appendChild(makePublicCard(item, index));
        });
        renderText(count, data.listings.length + (data.listings.length === 1 ? " home" : " homes"));
        grid.hidden = data.listings.length === 0;
        if (empty) {
          renderText(empty, "No live homes match your search right now.");
          empty.hidden = data.listings.length > 0;
        }
        var sort = $("#sort");
        if (sort) sort.onchange = function () {
          var cards = $$(".lcard", grid);
          cards.sort(function (a, b) {
            var priceA = Number(a.querySelector(".price").textContent.replace(/[^\d]/g, ""));
            var priceB = Number(b.querySelector(".price").textContent.replace(/[^\d]/g, ""));
            return /high to low/i.test(sort.value) ? priceB - priceA : priceA - priceB;
          });
          if (/newest/i.test(sort.value)) return load();
          cards.forEach(function (card) { grid.appendChild(card); });
        };
      }).catch(function (error) {
        if (count) renderText(count, "Listings could not be loaded.");
        if (empty) {
          renderText(empty, "Live listings are temporarily unavailable. Please try again shortly.");
          empty.hidden = false;
        }
        showError(error);
      });
    }
    if (form) {
      form.addEventListener("submit", function (event) {
        event.preventDefault();
        var query = new URLSearchParams(new FormData(form));
        history.replaceState(null, "", location.pathname + (query.toString() ? "?" + query : ""));
        load();
      });
      form.addEventListener("change", load);
      form.addEventListener("input", load);
    }
    load();
  }

  function initHomeListings() {
    if (location.pathname !== "/" && location.pathname !== "/index.html") return;
    var heroVisual = $(".hero-visual");
    var featuredPromo = $("[data-home-featured-empty]", heroVisual);
    var featuredSection = $$(".section").filter(function (section) {
      var heading = $("h2", section);
      return heading && /latest homes/i.test(heading.textContent);
    })[0];
    var grid = featuredSection && $(".grid-cards", featuredSection);
    var empty = featuredSection && $("[data-home-listings-empty]", featuredSection);
    if (grid) {
      grid.textContent = "";
      grid.hidden = true;
    }
    api("/api/listings").then(function (data) {
      if (data.listings.length && featuredPromo && featuredPromo.parentNode) {
        featuredPromo.parentNode.replaceChild(makePublicCard(data.listings[0], 0), featuredPromo);
      }
      if (grid) {
        data.listings.slice(0, 4).forEach(function (item, index) {
          grid.appendChild(makePublicCard(item, index));
        });
        grid.hidden = data.listings.length === 0;
      }
      if (empty) {
        renderText(empty, "No homes are currently listed. Check back soon.");
        empty.hidden = data.listings.length > 0;
      }
    }).catch(function (error) {
      if (empty) {
        renderText(empty, "Live listings are temporarily unavailable. Please try again shortly.");
        empty.hidden = false;
      }
      showError(error);
    });
  }

  function initListingDetail() {
    var form = $('form[data-api-form="inspection"]');
    var id = params.get("id");
    if (!form) return;
    if (!id) {
      return;
    }
    api("/api/listings/" + encodeURIComponent(id)).then(function (data) {
      var listing = data.listing;
      renderPropertyGallery($(".gallery"), listing.photos, listing.title);
      initPhotoCarousel($(".gallery"));
      renderText($("main h1"), listing.title);
      renderText($(".agent-box h2"), listing.agent_name);
      var agentPlate = $(".agent-box .plate");
      renderText(agentPlate, listing.agent_code);
      if (agentPlate) agentPlate.title = "Registered agent " + listing.agent_code;
      var locationText = listing.area + ", " + listing.state;
      initDirections(locationText);
      renderText($(".detail-title .loc"), locationText);
      renderText($(".detail-title .price"), naira(listing.public_price) + " a year");
      var mapQuery = [listing.area, listing.state, "Nigeria"].filter(Boolean).join(", ");
      var mapFrame = $(".map iframe");
      if (mapFrame) {
        mapFrame.src = "https://maps.google.com/maps?q=" + encodeURIComponent(mapQuery) + "&output=embed";
        mapFrame.title = "Approximate map location in " + locationText;
      }
      renderText($(".detail .spec-grid dd:nth-of-type(1)"), listing.type);
      var specs = $$(".detail .spec-grid dd");
      if (specs[1]) renderText(specs[1], listing.beds);
      if (specs[2]) renderText(specs[2], listing.baths);
      if (specs[3]) renderText(specs[3], listing.toilets);
      if (specs[4]) renderText(specs[4], listing.available || "Not provided");
      renderText($(".detail h2 + p"), listing.description);
      renderText($(".map figcaption"), "Approximate area: " + locationText);
      var amenities = $(".detail .amenities");
      if (amenities) {
        amenities.textContent = "";
        listing.amenities.forEach(function (name) {
          var item = document.createElement("li");
          item.textContent = name;
          amenities.appendChild(item);
        });
      }
      var call = $('.agent-box a[href^="tel:"]');
      if (call) {
        if (listing.agent_phone) call.href = "tel:" + listing.agent_phone.replace(/[^\d+]/g, "");
        else call.hidden = true;
      }
      var profileLink = $('.agent-box a[href="agent.html"]');
      if (profileLink) {
        profileLink.hidden = !listing.agent_id;
        if (listing.agent_id) profileLink.href = "agent.html?id=" + encodeURIComponent(listing.agent_id);
      }
      var date = $('input[name="date"]', form);
      if (date) date.min = new Date().toISOString().slice(0, 10);
      var livePage = $("[data-live-listing-page]");
      var emptyState = $("[data-listing-empty-state]");
      if (livePage) livePage.hidden = false;
      if (emptyState) emptyState.hidden = true;
      document.title = listing.title + " | Kofa";
    }).catch(function (error) {
      var emptyState = $("[data-listing-empty-state]");
      renderText(emptyState, error.status === 404
        ? "This home is no longer available. Browse current listings to find another."
        : "We could not load this home. Please try again later.");
      if (emptyState) emptyState.hidden = false;
      showError(error);
    });
  }

  function initAgentProfile() {
    if (location.pathname !== "/agent.html") return;
    var content = $("[data-agent-content]");
    var message = $("[data-agent-message]");
    var id = params.get("id");
    if (!id) {
      renderText(message, "Open an agent profile from one of their published homes.");
      if (message) message.hidden = false;
      return;
    }
    api("/api/agents/" + encodeURIComponent(id)).then(function (data) {
      var agent = data.agent;
      var since = formatDate(new Date(agent.created_at + "Z"));
      var details = [];
      if (agent.agency) details.push(agent.agency);
      if (agent.property_state) details.push(agent.property_state + " agent");
      details.push("On Kofa since " + since);
      renderText($("[data-agent-code]"), agent.agent_code);
      renderText($("[data-agent-name]"), agent.name);
      renderText($("[data-agent-meta]"), details.join(" · "));
      renderText($("[data-agent-phone]"), agent.phone ? "Phone: " + agent.phone : "");
      renderText($("[data-agent-rentals]"), agent.rented_homes);
      renderText($("[data-agent-listing-count]"), data.listings.length +
        (data.listings.length === 1 ? " published home" : " published homes"));
      renderText($("[data-agent-listings-heading]"), "Homes published by " + agent.name);
      document.title = agent.name + " | Kofa";
      var call = $("[data-agent-call]");
      if (call && agent.phone) {
        call.href = "tel:" + agent.phone.replace(/[^\d+]/g, "");
        renderText($("[data-agent-call-label]"), "Call " + agent.name);
      } else if (call) {
        call.hidden = true;
      }
      var listings = $("[data-agent-listings]");
      if (listings) {
        listings.textContent = "";
        data.listings.forEach(function (listing, index) {
          listings.appendChild(makePublicCard(listing, index));
        });
      }
      var emptyListings = $("[data-agent-empty]");
      if (emptyListings) emptyListings.hidden = data.listings.length > 0;
      if (content) content.hidden = false;
      if (message) message.hidden = true;
    }).catch(function (error) {
      renderText(message, error.message);
      if (message) message.hidden = false;
      showError(error);
    });
  }

  function initDirections(locationText) {
    var trigger = $("[data-directions-trigger]");
    var dialog = $("[data-location-consent-dialog]");
    var allow = $("[data-location-allow]", dialog);
    var cancel = $("[data-location-cancel]", dialog);
    var status = $("[data-directions-status]");
    var link = $("[data-directions-link]");
    if (!trigger || !dialog || !allow || !cancel || !status || !link) return;

    trigger.addEventListener("click", function () {
      link.hidden = true;
      renderText(status, "");
      dialog.showModal();
    });
    cancel.addEventListener("click", function () { dialog.close(); });
    allow.addEventListener("click", function () {
      dialog.close();
      if (!navigator.geolocation) {
        renderText(status, "Location access is not available in this browser.");
        return;
      }
      trigger.disabled = true;
      renderText(status, "Waiting for your browser's location permission...");
      navigator.geolocation.getCurrentPosition(function (position) {
        var directions = new URL("https://www.google.com/maps/dir/");
        directions.searchParams.set("api", "1");
        directions.searchParams.set("origin",
          position.coords.latitude + "," + position.coords.longitude);
        directions.searchParams.set("destination", locationText + ", Nigeria");
        directions.searchParams.set("travelmode", "driving");
        link.href = directions.toString();
        link.hidden = false;
        trigger.disabled = false;
        renderText(status, "Location found. Open Google Maps to view your route.");
      }, function (error) {
        trigger.disabled = false;
        var message = error.code === 1
          ? "Location permission was denied. Allow it in your browser settings to get directions."
          : error.code === 2
            ? "Your location is unavailable. Try again when your device has a location signal."
            : "Location took too long to load. Please try again.";
        renderText(status, message);
      }, { enableHighAccuracy: false, timeout: 10000, maximumAge: 0 });
    });
  }

  function initCheckout() {
    if (location.pathname !== "/tenant/checkout.html") return;
    if (isDemoAccount) return;
    var inspectionId = params.get("inspection_id");
    var columns = $(".app-main .cols");
    if (!inspectionId) {
      if (columns) {
        renderText(columns, "Choose a completed inspection before starting payment.");
        columns.hidden = false;
      }
      return;
    }
    if (columns) columns.hidden = true;
    api("/api/inspections").then(function (data) {
      var inspection = data.inspections.filter(function (item) {
        return String(item.id) === inspectionId && item.status === "done";
      })[0];
      if (!inspection) throw new Error("A completed inspection is required before payment.");
      var rent = Number(inspection.rent);
      var commission = Math.round(rent * 0.1);
      renderText($(".cols .stack .card .grow strong"), inspection.title);
      renderText($(".ledger dd", $(".cols aside")), naira(rent));
      var amounts = $$(".ledger dd", $(".cols aside"));
      if (amounts[1]) renderText(amounts[1], naira(commission));
      if (amounts[2]) renderText(amounts[2], naira(rent + commission));
      var submit = $('button[type="submit"]', $('form[data-api-form="payment"]'));
      if (submit) submit.textContent = "Pay " + naira(rent + commission);
      if (columns) columns.hidden = false;
    }).catch(function (error) {
      if (columns) {
        renderText(columns, error.message);
        columns.hidden = false;
      }
      showError(error);
    });
  }

  function initTenantPayments() {
    if (location.pathname !== "/tenant/payments.html") return;
    if (isDemoAccount) return;
    var tbody = $(".table tbody");
    if (!tbody) return;
    tbody.textContent = "";
    tbody.hidden = false;
    api("/api/payments").then(function (data) {
      data.payments.forEach(function (payment) {
        var row = document.createElement("tr");
        var home = cell(row, payment.property_title);
        var reference = document.createElement("span");
        reference.className = "cell-sub";
        reference.textContent = payment.reference;
        home.appendChild(reference);
        cell(row, naira(payment.rent_amount), "num");
        cell(row, naira(payment.commission_amount), "num");
        cell(row, naira(payment.total_amount), "num");
        cell(row, payment.status);
        cell(row, "");
        tbody.appendChild(row);
      });
      if (!data.payments.length) {
        var row = document.createElement("tr");
        var empty = cell(row, "You have no recorded payments.");
        empty.colSpan = 6;
        tbody.appendChild(row);
      }
    }).catch(showError);
  }

  function initSavedHomes() {
    if (location.pathname !== "/tenant/saved.html" || isDemoAccount) return;
    var grid = $("[data-saved-homes]");
    var empty = $("[data-saved-empty]");
    if (!grid || !empty) return;
    api("/api/saved-homes").then(function (data) {
      grid.textContent = "";
      data.listings.forEach(function (item, index) {
        var card = makePublicCard(item, index);
        var save = $(".save", card);
        save.setAttribute("aria-pressed", "true");
        save.setAttribute("aria-label", "Remove from saved homes");
        grid.appendChild(card);
      });
      empty.hidden = data.listings.length > 0;
    }).catch(showError);
  }

  function initDashboards() {
    if (isDemoAccount) return;
    if (location.pathname === "/tenant/index.html") {
      initTenantOverviewPanels();
      api("/api/tenant/overview").then(function (data) {
        renderText($("[data-tenant-saved-count]"), data.saved_homes);
        renderText($("[data-tenant-inspection-count]"), data.upcoming_inspections);
        renderText($("[data-tenant-payment-due]"), naira(data.payments_due));
      }).catch(showError);
    }
    if (location.pathname === "/landlord/index.html") {
      api("/api/landlord/overview").then(function (data) {
        renderText($("[data-landlord-property-count]"), data.properties);
        renderText($("[data-landlord-pool-count]"), data.in_pool);
        renderText($("[data-landlord-published-count]"), data.published);
        renderText($("[data-landlord-rent-received]"), naira(data.rent_received));
        renderText($("[data-landlord-rented-count]"), data.rented);
        renderText($("[data-landlord-other-count]"), data.other);
        renderText($("[data-landlord-total-label]"), data.properties + (data.properties === 1 ? " property" : " properties"));
        renderText($("[data-landlord-pool-legend]"), data.in_pool);
        renderText($("[data-landlord-published-legend]"), data.published);
        var statusSegments = [
          ["[data-landlord-pool-segment]", data.in_pool],
          ["[data-landlord-published-segment]", data.published],
          ["[data-landlord-rented-segment]", data.rented],
          ["[data-landlord-other-segment]", data.other]
        ];
        statusSegments.forEach(function (entry) {
          var segment = $(entry[0]);
          if (segment) segment.style.width = data.properties
            ? (entry[1] / data.properties * 100) + "%"
            : "0%";
        });
        var statusBar = $(".landlord-status-bar");
        if (statusBar) {
          statusBar.setAttribute("aria-label", "Portfolio status: " + data.in_pool + " in agent pool, " +
            data.published + " published, " + data.rented + " rented, " + data.other + " other");
        }
        var sideSummary = $(".side-user span");
        if (sideSummary) {
          renderText(sideSummary, data.properties + (data.properties === 1 ? " property" : " properties"));
        }
        var propertyGrid = $("[data-landlord-property-grid]");
        if (propertyGrid) {
          propertyGrid.textContent = "";
          data.recent_properties.forEach(function (property) {
            propertyGrid.appendChild(makeLandlordPropertyCard(property));
          });
        }
        var emptyProperties = $("[data-landlord-properties-empty]");
        if (emptyProperties) emptyProperties.hidden = data.recent_properties.length > 0;
      }).catch(showError);
    }
    if (/^\/agent\//.test(location.pathname)) {
      api("/api/agent/overview").then(function (data) {
        var badge = $("[data-agent-inspection-badge]");
        if (badge) {
          renderText(badge, data.new_inspections);
          badge.hidden = data.new_inspections === 0;
          badge.setAttribute("aria-label", data.new_inspections + " pending inspection requests");
        }
        if (location.pathname === "/agent/index.html") {
          renderText($("[data-agent-listing-count]"), data.live_listings);
          renderText($("[data-agent-inspection-count]"), data.new_inspections);
          renderText($("[data-agent-held-commission]"), naira(data.commission_held));
          renderText($("[data-agent-released-commission]"), naira(data.commission_released));
        }
      }).catch(showError);
      if (location.pathname === "/agent/index.html") initAgentOverviewPanels();
    }
  }

  function initLandlordPayments() {
    if (location.pathname !== "/landlord/payments.html" || isDemoAccount) return;
    var tbody = $("[data-landlord-payments]");
    if (!tbody) return;
    tbody.textContent = "";
    api("/api/landlord/payments").then(function (data) {
      data.payments.forEach(function (payment) {
        var row = document.createElement("tr");
        var property = cell(row, payment.property_title);
        var area = document.createElement("span");
        area.className = "cell-sub";
        area.textContent = payment.area + ", " + payment.state;
        property.appendChild(area);
        cell(row, payment.tenant_name);
        cell(row, payment.paid_at ? formatDate(new Date(payment.paid_at + "Z")) : "—");
        cell(row, naira(payment.rent_amount), "num");
        cell(row, payment.status === "paid" ? "Received" : payment.status);
        tbody.appendChild(row);
      });
      if (!data.payments.length) {
        var row = document.createElement("tr");
        var empty = cell(row, "You have not received any rent payments yet.");
        empty.colSpan = 5;
        tbody.appendChild(row);
      }
      return api("/api/landlord/overview");
    }).then(function (data) {
      if (!data) return;
      renderText($("[data-landlord-rent-received]"), naira(data.rent_received));
      renderText($("[data-landlord-rent-pending]"), naira(data.rent_pending));
    }).catch(showError);
  }

  function initAgentCommissions() {
    if (location.pathname !== "/agent/commissions.html" || isDemoAccount) return;
    var tbody = $("[data-agent-commissions]");
    if (!tbody) return;
    tbody.textContent = "";
    api("/api/agent/commissions").then(function (data) {
      data.payments.forEach(function (payment) {
        var row = document.createElement("tr");
        cell(row, payment.property_title);
        cell(row, payment.tenant_name);
        cell(row, naira(payment.rent_amount), "num");
        cell(row, naira(payment.commission_amount), "num");
        cell(row, payment.status !== "paid"
          ? "Waiting for tenant payment"
          : payment.commission_status === "released" ? "Released" : "Held");
        tbody.appendChild(row);
      });
      if (!data.payments.length) {
        var row = document.createElement("tr");
        var empty = cell(row, "You have not earned any commissions yet.");
        empty.colSpan = 5;
        tbody.appendChild(row);
      }
      return api("/api/agent/overview");
    }).then(function (data) {
      if (!data) return;
      renderText($("[data-agent-commission-held]"), naira(data.commission_held));
      renderText($("[data-agent-commission-released]"), naira(data.commission_released));
      renderText($("[data-agent-commission-pending]"), naira(data.commission_pending));
    }).catch(showError);
  }

  function initLandlordProperty() {
    if (location.pathname !== "/landlord/property.html" || isDemoAccount) return;
    var propertyId = params.get("id");
    var details = $("[data-property-details]");
    var deletionPanel = $("[data-property-deletion]");
    if (!details) return;
    if (!propertyId) {
      renderText(details, "Choose one of your properties to view its details.");
      if (deletionPanel) deletionPanel.hidden = true;
      return;
    }
    details.hidden = true;
    api("/api/landlord/properties/" + encodeURIComponent(propertyId)).then(function (data) {
      var property = data.property;
      renderPropertyGallery($("[data-landlord-property-gallery]"), property.photos, property.title);
      renderText($(".page-head h1"), property.title);
      renderText($(".page-head p"), property.area + ", " + property.state);
      var values = $$(".ledger dd", details);
      [property.type, property.beds, property.baths, naira(property.rent),
        naira(property.public_price || Math.round(property.rent * 1.1))]
        .forEach(function (value, index) { renderText(values[index], value); });
      renderText($("[data-property-status]", details), property.status);
      var agentBody = $("[data-property-agents] tbody", details);
      if (agentBody) {
        agentBody.textContent = "";
        if (property.agent_name) {
          var row = document.createElement("tr");
          cell(row, property.agent_name);
          cell(row, naira(property.public_price), "num");
          cell(row, "—");
          cell(row, "—", "num");
          agentBody.appendChild(row);
        } else {
          var row = document.createElement("tr");
          var empty = cell(row, "No agent has published this property yet.");
          empty.colSpan = 4;
          agentBody.appendChild(row);
        }
      }
      if (deletionPanel) {
        var directDelete = $("[data-direct-property-delete]", deletionPanel);
        var requestDelete = $("[data-request-property-delete]", deletionPanel);
        var requestStatus = $("[data-deletion-request-status]", deletionPanel);
        var requestForm = $("[data-deletion-request-form]", deletionPanel);
        var deleteButton = $('[data-api-action="delete-landlord-property"]', deletionPanel);
        var request = property.deletion_request;
        var hasAgentPublished = property.agent_id !== null;
        renderText($("[data-deletion-guidance]", deletionPanel), hasAgentPublished
          ? "An agent has published this home. Explain the reason and an admin will approve or reject your request. The public listing remains available while your request is pending."
          : "This home has not been published by an agent, so you can remove it immediately.");
        if (directDelete) directDelete.hidden = hasAgentPublished || property.status === "deleted";
        if (requestDelete) requestDelete.hidden = !hasAgentPublished;
        if (deleteButton) deleteButton.dataset.id = property.id;
        if (request) {
          if (requestStatus) requestStatus.hidden = false;
          renderText($("[data-deletion-request-label]", deletionPanel),
            request.status === "pending" ? "Deletion request pending review"
              : request.status === "approved" ? "Deletion request approved"
                : "Deletion request rejected");
          renderText($("[data-deletion-request-response]", deletionPanel),
            request.admin_response || (request.status === "pending" ? "The property stays listed until an admin decides." : ""));
          if (requestForm) requestForm.hidden = request.status !== "rejected";
        }
        if (property.status === "deleted" && !request) {
          renderText($("[data-deletion-guidance]", deletionPanel), "This property has been deleted.");
        }
        if (requestForm) {
          requestForm.addEventListener("submit", function (event) {
            event.preventDefault();
            var reason = $('textarea[name="reason"]', requestForm).value.trim();
            api("/api/landlord/properties/" + encodeURIComponent(property.id) + "/deletion-requests", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ reason: reason })
            }).then(function () {
              toast("Deletion request sent for admin review.");
              setTimeout(function () { location.reload(); }, 600);
            }).catch(showError);
          });
        }
      }
      details.hidden = false;
    }).catch(function (error) {
      renderText(details, error.message);
      details.hidden = false;
      if (deletionPanel) deletionPanel.hidden = true;
      showError(error);
    });
  }

  function initPool() {
    var grid = $("[data-agent-pool]");
    if (!grid || location.pathname !== "/agent/pool.html") return;
    if (isDemoAccount) return;
    grid.textContent = "";
    api("/api/agent/pool").then(function (data) {
      data.properties.forEach(function (item, index) {
        var card = document.createElement("article");
        card.className = "lcard";
        var photo = item.photos && item.photos.length
          ? document.createElement("img") : document.createElement("div");
        photo.className = "photo";
        if (item.photos && item.photos.length) {
          photo.src = item.photos[0];
          photo.alt = item.title;
          photo.loading = "lazy";
          photo.dataset.uploadedPhoto = "true";
        } else {
          photo.setAttribute("role", "img");
          photo.setAttribute("aria-label", item.title + " photo not provided");
        }
        card.appendChild(photo);
        var badge = document.createElement("span");
        badge.className = "chip chip-blue lock-badge";
        badge.textContent = "Agents only";
        card.appendChild(badge);
        var body = document.createElement("div");
        body.className = "lcard-body";
        var price = document.createElement("p");
        price.className = "price";
        price.textContent = naira(item.rent) + " landlord rent a year";
        body.appendChild(price);
        var heading = document.createElement("h3");
        var link = document.createElement("a");
        link.href = "pool-item.html?id=" + encodeURIComponent(item.id);
        link.textContent = item.title;
        heading.appendChild(link);
        body.appendChild(heading);
        var place = document.createElement("p");
        place.className = "loc";
        place.textContent = item.area + ", " + item.state;
        body.appendChild(place);
        var priceNote = document.createElement("p");
        priceNote.className = "small muted mb-0";
        priceNote.textContent = "Public price after 10%: " + naira(item.public_price || Math.round(item.rent * 1.1));
        body.appendChild(priceNote);
        card.appendChild(body);
        var footer = document.createElement("div");
        footer.className = "lcard-foot";
        footer.textContent = "Uploaded by " + item.owner_name;
        card.appendChild(footer);
        grid.appendChild(card);
      });
      if (!data.properties.length) {
        var empty = document.createElement("p");
        empty.className = "notice";
        empty.textContent = "There are no landlord uploads in the pool yet.";
        grid.appendChild(empty);
      }
    }).catch(showError);
  }

  function initPoolItem() {
    if (location.pathname !== "/agent/pool-item.html") return;
    if (isDemoAccount) return;
    var id = params.get("id");
    var form = $('form[data-api-form="publish"]');
    var columns = $(".app-main .cols");
    if (!id || !form) {
      if (columns) {
        renderText(columns, "Choose a home from the property pool before publishing.");
        columns.hidden = false;
      }
      return;
    }
    if (columns) columns.hidden = true;
    api("/api/agent/pool").then(function (data) {
      var item = data.properties.filter(function (property) { return String(property.id) === id; })[0];
      if (!item) throw new Error("This property is no longer in the agent pool.");
      renderText($(".app-main .page-head h1"), item.title);
      renderText($(".app-main .card h2"), item.title);
      renderText($(".app-main .ledger .total dd"), naira(item.public_price || Math.round(item.rent * 1.1)));
      renderText($(".app-main .ledger dd"), naira(item.rent));
      var gallery = $(".gallery");
      renderPropertyGallery(gallery, item.photos, item.title);
      renderText($(".gallery + section.card .small.muted"), "Uploaded by " + item.owner_name);
      renderText($(".gallery + section.card .loc"), item.area + ", " + item.state);
      if (columns) columns.hidden = false;
    }).catch(function (error) {
      if (columns) {
        renderText(columns, error.message);
        columns.hidden = false;
      }
      showError(error);
    });
  }

  function initMyProperties() {
    if (isDemoAccount) return;
    var page = location.pathname;
    if (/^\/landlord\/properties(?:-pool|-published|-rented)?\.html$/.test(page)) {
      var ownerBody = $(".table tbody");
      if (!ownerBody) return;
      ownerBody.textContent = "";
      ownerBody.hidden = false;
      var filter = page.indexOf("-pool") > -1 ? "pool"
        : page.indexOf("-published") > -1 ? "published"
          : page.indexOf("-rented") > -1 ? "rented" : "";
      api("/api/landlord/properties").then(function (data) {
        var counts = { all: data.properties.length, pool: 0, published: 0, rented: 0 };
        data.properties.forEach(function (property) {
          if (Object.prototype.hasOwnProperty.call(counts, property.status)) counts[property.status]++;
        });
        var tabs = $$(".tabs a");
        if (tabs[0]) tabs[0].textContent = "All (" + counts.all + ")";
        if (tabs[1]) tabs[1].textContent = "In agent pool (" + counts.pool + ")";
        if (tabs[2]) tabs[2].textContent = "Published (" + counts.published + ")";
        if (tabs[3]) tabs[3].textContent = "Rented (" + counts.rented + ")";
        data.properties.filter(function (property) { return !filter || property.status === filter; })
          .forEach(function (property) {
            var row = document.createElement("tr");
          var details = cell(row, "");
          var titleLink = document.createElement("a");
          titleLink.className = "cell-main";
          titleLink.href = "property.html?id=" + encodeURIComponent(property.id);
          titleLink.textContent = property.title;
          details.appendChild(titleLink);
            var sub = document.createElement("span");
            sub.className = "cell-sub";
            sub.textContent = property.area + ", " + property.state;
            details.appendChild(sub);
            cell(row, naira(property.rent), "num");
            var statusCell = cell(row, property.status);
            if (property.deletion_request) {
              var requestNote = document.createElement("span");
              requestNote.className = "cell-sub";
              requestNote.textContent = "Deletion request: " + property.deletion_request.status;
              if (property.deletion_request.admin_response) {
                requestNote.textContent += " — " + property.deletion_request.admin_response;
              }
              statusCell.appendChild(requestNote);
            }
            cell(row, property.agent_name || "None yet");
            var actions = document.createElement("td");
            var manage = document.createElement("a");
            manage.className = "btn btn-ghost btn-sm";
            manage.href = "property.html?id=" + encodeURIComponent(property.id);
            manage.textContent = "Manage";
            actions.appendChild(manage);
            row.appendChild(actions);
            ownerBody.appendChild(row);
          });
        if (!ownerBody.children.length) {
          var row = document.createElement("tr");
          var empty = cell(row, "You do not have any active properties.");
          empty.colSpan = 5;
          ownerBody.appendChild(row);
        }
        var sideSummary = $(".side-user span");
        if (sideSummary) {
          renderText(sideSummary, data.properties.length +
            (data.properties.length === 1 ? " property" : " properties"));
        }
      }).catch(showError);
    }

    if (/^\/agent\/my-listings(?:-live|-rented)?\.html$/.test(page)) {
      var agentBody = $(".table tbody");
      if (!agentBody) return;
      agentBody.textContent = "";
      agentBody.hidden = false;
      var statusFilter = page.indexOf("-live") > -1 ? "published"
        : page.indexOf("-rented") > -1 ? "rented" : "";
      api("/api/agent/properties").then(function (data) {
        var counts = { all: data.properties.length, published: 0, rented: 0 };
        data.properties.forEach(function (property) {
          if (property.status === "published") counts.published++;
          if (property.status === "rented") counts.rented++;
        });
        var tabs = $$(".tabs a");
        if (tabs[0]) tabs[0].textContent = "All (" + counts.all + ")";
        if (tabs[1]) tabs[1].textContent = "Live (" + counts.published + ")";
        if (tabs[2]) tabs[2].textContent = "Rented (" + counts.rented + ")";
        var properties = data.properties.filter(function (property) {
          return !statusFilter || property.status === statusFilter;
        });
        properties
          .forEach(function (property) {
            var row = document.createElement("tr");
            var details = cell(row, "");
            var titleLink = document.createElement("a");
            titleLink.className = "cell-main";
            titleLink.href = property.status === "published"
              ? "../listing.html?id=" + encodeURIComponent(property.id)
              : "../listing.html?id=" + encodeURIComponent(property.id);
            titleLink.textContent = property.title;
            details.appendChild(titleLink);
            var sub = document.createElement("span");
            sub.className = "cell-sub";
            sub.textContent = property.area + ", " + property.state;
            details.appendChild(sub);
            cell(row, naira(property.public_price || Math.round(property.rent * 1.1)), "num");
            cell(row, "—", "num");
            cell(row, "—", "num");
            cell(row, property.status);
            var actions = document.createElement("td");
            if (property.status === "published") {
              var view = document.createElement("a");
              view.className = "btn btn-ghost btn-sm";
              view.href = "../listing.html?id=" + encodeURIComponent(property.id);
              view.textContent = "View";
              actions.appendChild(view);
              actions.appendChild(actionLink("Unpublish", "unpublish-agent-property", property.id, "btn btn-danger btn-sm"));
            }
            row.appendChild(actions);
            agentBody.appendChild(row);
          });
        if (!properties.length) {
          var row = document.createElement("tr");
          var empty = cell(row, "You have not published any listings yet.");
          empty.colSpan = 6;
          agentBody.appendChild(row);
        }
      }).catch(showError);
    }
  }

  function updateAgentInspectionTabs(inspections) {
    var counts = { all: inspections.length, pending: 0, confirmed: 0, done: 0 };
    inspections.forEach(function (inspection) {
      if (Object.prototype.hasOwnProperty.call(counts, inspection.status)) counts[inspection.status]++;
    });
    var labels = {
      "inspections.html": ["All", counts.all],
      "inspections-new.html": ["New", counts.pending],
      "inspections-confirmed.html": ["Confirmed", counts.confirmed],
      "inspections-done.html": ["Done", counts.done]
    };
    $$(".tabs a").forEach(function (tab) {
      var file = tab.getAttribute("href").split("/").pop();
      if (labels[file]) tab.textContent = labels[file][0] + " (" + labels[file][1] + ")";
    });
  }

  function initInspections() {
    if (isDemoAccount) return;
    if (/^\/tenant\/inspections(?:-upcoming|-past)?\.html$/.test(location.pathname)) {
      var tbody = $(".table tbody");
      if (!tbody) return;
      tbody.textContent = "";
      tbody.hidden = false;
      var tenantInspectionView = location.pathname.indexOf("-upcoming") > -1 ? "upcoming"
        : location.pathname.indexOf("-past") > -1 ? "past" : "all";
      api("/api/inspections").then(function (data) {
        var today = new Date().toISOString().slice(0, 10);
        var inspections = data.inspections.filter(function (item) {
          if (tenantInspectionView === "upcoming") {
            return ["pending", "confirmed"].indexOf(item.status) > -1 && item.visit_date >= today;
          }
          if (tenantInspectionView === "past") {
            return item.visit_date < today || ["done", "declined", "cancelled"].indexOf(item.status) > -1;
          }
          return true;
        });
        inspections.forEach(function (item) {
          var row = document.createElement("tr");
          var home = cell(row, item.title);
          if (item.property_id) {
            home.textContent = "";
            var homeLink = document.createElement("a");
            homeLink.className = "cell-main";
            homeLink.href = "/listing.html?id=" + encodeURIComponent(item.property_id);
            homeLink.textContent = item.title;
            home.appendChild(homeLink);
          }
          var subtitle = document.createElement("span");
          subtitle.className = "cell-sub";
          subtitle.textContent = item.area + ", " + item.state;
          home.appendChild(subtitle);
          cell(row, item.agent_name || "Awaiting agent");
          cell(row, formatDate(item.visit_date) + ", " + formatTime(item.visit_time));
          cell(row, item.status);
          var actions = document.createElement("td");
          if (item.status === "done") {
            var pay = document.createElement("a");
            pay.className = "btn btn-plate btn-sm";
            pay.href = "checkout.html?inspection_id=" + encodeURIComponent(item.id);
            pay.textContent = "Continue to payment";
            actions.appendChild(pay);
          } else if (item.status === "pending" || item.status === "confirmed") {
            var cancel = actionLink("Cancel", "cancel-inspection", item.id, "btn btn-danger btn-sm");
            actions.appendChild(cancel);
          }
          row.appendChild(actions);
          tbody.appendChild(row);
        });
        if (!inspections.length) {
          var row = document.createElement("tr");
          var empty = cell(row, tenantInspectionView === "upcoming"
            ? "You have no upcoming inspections."
            : tenantInspectionView === "past" ? "You have no past inspections."
              : "You have not requested any inspections yet.");
          empty.colSpan = 5;
          tbody.appendChild(row);
        }
      }).catch(showError);
    }
    if (location.pathname === "/agent/inspections.html") {
      var allAgentInspections = $(".table tbody");
      if (!allAgentInspections) return;
      allAgentInspections.textContent = "";
      allAgentInspections.hidden = false;
      api("/api/inspections").then(function (data) {
        updateAgentInspectionTabs(data.inspections);
        data.inspections.forEach(function (item) {
          var row = document.createElement("tr");
          var tenant = cell(row, item.tenant_name);
          var phone = document.createElement("span");
          phone.className = "cell-sub";
          phone.textContent = item.tenant_phone;
          tenant.appendChild(phone);
          cell(row, item.title);
          cell(row, formatDate(item.visit_date) + ", " + formatTime(item.visit_time));
          cell(row, item.status);
          var actions = document.createElement("td");
          if (item.status === "pending") {
            actions.appendChild(actionLink("Accept", "accept-inspection", item.id, "btn btn-plate btn-sm"));
            actions.appendChild(actionLink("Decline", "decline-inspection", item.id, "btn btn-danger btn-sm"));
          } else if (item.status === "confirmed") {
            actions.appendChild(actionLink("Mark done", "complete-inspection", item.id, "btn btn-plate btn-sm"));
          }
          row.appendChild(actions);
          allAgentInspections.appendChild(row);
        });
        if (!data.inspections.length) {
          var row = document.createElement("tr");
          var empty = cell(row, "You have no inspection requests yet.");
          empty.colSpan = 5;
          allAgentInspections.appendChild(row);
        }
      }).catch(showError);
    }
    if (location.pathname === "/agent/inspections-new.html") {
      var agentTbody = $(".table tbody");
      if (!agentTbody) return;
      agentTbody.textContent = "";
      agentTbody.hidden = false;
      api("/api/inspections").then(function (data) {
        updateAgentInspectionTabs(data.inspections);
        var pendingInspections = data.inspections.filter(function (item) { return item.status === "pending"; });
        pendingInspections.forEach(function (item) {
          var row = document.createElement("tr");
          var tenant = cell(row, item.tenant_name);
          var phone = document.createElement("span");
          phone.className = "cell-sub";
          phone.textContent = item.tenant_phone;
          tenant.appendChild(phone);
          cell(row, item.title);
          cell(row, formatDate(item.visit_date) + ", " + formatTime(item.visit_time));
          cell(row, "New");
          var actions = document.createElement("td");
          actions.className = "actions";
          actions.appendChild(actionLink("Accept", "accept-inspection", item.id, "btn btn-plate btn-sm"));
          actions.appendChild(actionLink("Decline", "decline-inspection", item.id, "btn btn-danger btn-sm"));
          row.appendChild(actions);
          agentTbody.appendChild(row);
        });
        if (!pendingInspections.length) {
          var row = document.createElement("tr");
          var empty = cell(row, "You have no new inspection requests.");
          empty.colSpan = 5;
          agentTbody.appendChild(row);
        }
      }).catch(showError);
    }
    if (location.pathname === "/agent/inspections-confirmed.html" ||
        location.pathname === "/agent/inspections-done.html") {
      var statusBody = $(".table tbody");
      if (!statusBody) return;
      statusBody.textContent = "";
      statusBody.hidden = false;
      var wanted = location.pathname.indexOf("-done") > -1 ? "done" : "confirmed";
      api("/api/inspections").then(function (data) {
        updateAgentInspectionTabs(data.inspections);
        var statusInspections = data.inspections.filter(function (item) { return item.status === wanted; });
        statusInspections.forEach(function (item) {
          var row = document.createElement("tr");
          var tenant = cell(row, item.tenant_name);
          var phone = document.createElement("span");
          phone.className = "cell-sub";
          phone.textContent = item.tenant_phone;
          tenant.appendChild(phone);
          cell(row, item.title);
          cell(row, formatDate(item.visit_date) + ", " + formatTime(item.visit_time));
          cell(row, wanted === "done" ? "Done" : "Confirmed");
          var actions = document.createElement("td");
          if (wanted === "confirmed") {
            actions.appendChild(actionLink("Mark done", "complete-inspection", item.id, "btn btn-plate btn-sm"));
          }
          row.appendChild(actions);
          statusBody.appendChild(row);
        });
        if (!statusInspections.length) {
          var row = document.createElement("tr");
          var empty = cell(row, wanted === "done" ? "You have no completed inspections." : "You have no confirmed inspections.");
          empty.colSpan = 5;
          statusBody.appendChild(row);
        }
      }).catch(showError);
    }
  }

  function initAdmin() {
    if (location.pathname.indexOf("/admin/") !== 0) return;
    if (location.pathname === "/admin/property.html") {
      var id = params.get("id");
      var details = $("[data-admin-property-details]");
      if (!id) {
        renderText($("[data-admin-property-location]"), "Choose a property from the Properties page.");
        return;
      }
      api("/api/admin/properties/" + encodeURIComponent(id)).then(function (data) {
        var property = data.property;
        renderText($("[data-admin-property-title]"), property.title);
        renderText($("[data-admin-property-location]"), property.area + ", " + property.state);
        renderPropertyGallery($("[data-admin-property-gallery]"), property.photos, property.title);
        renderText($("[data-admin-property-description]"), property.description || "No description provided.");
        var ledger = $("[data-admin-property-ledger]");
        ledger.textContent = "";
        [
          ["Type", property.type],
          ["Status", property.status],
          ["Bedrooms", property.beds],
          ["Bathrooms", property.baths],
          ["Landlord rent", naira(property.rent)],
          ["Public price", naira(property.public_price || Math.round(property.rent * 1.1))]
        ].forEach(function (entry) {
          var row = document.createElement("div");
          var label = document.createElement("dt");
          var value = document.createElement("dd");
          label.textContent = entry[0];
          value.textContent = entry[1];
          row.appendChild(label);
          row.appendChild(value);
          ledger.appendChild(row);
        });
        renderText($("[data-admin-property-owner]"), "Landlord: " + (property.owner_name || "Not available") +
          (property.owner_phone ? " · " + property.owner_phone : ""));
        renderText($("[data-admin-property-agent]"), "Agent: " + (property.agent_name || "None yet") +
          (property.agent_phone ? " · " + property.agent_phone : ""));
        if (details) details.hidden = false;
      }).catch(function (error) {
        renderText($("[data-admin-property-location]"), error.message);
        showError(error);
      });
    }
    api("/api/admin/overview").then(function (data) {
      var pendingBadge = $("[data-admin-pending-badge]");
      if (pendingBadge) {
        renderText(pendingBadge, data.agents_pending);
        pendingBadge.hidden = data.agents_pending === 0;
      }
      $$("[data-admin-pending-tab-count]").forEach(function (count) {
        renderText(count, data.agents_pending);
      });
      var complaintsBadge = $("[data-admin-open-complaints-badge]");
      if (complaintsBadge) {
        renderText(complaintsBadge, data.reports_open);
        complaintsBadge.hidden = data.reports_open === 0;
      }
      if (location.pathname !== "/admin/index.html") return;
      $$("[data-admin-stat]").forEach(function (stat) {
        renderText(stat, data[stat.dataset.adminStat]);
      });
      renderText($("[data-deletion-request-count]"), data.deletion_requests_pending);
      var deletionNotice = $("[data-deletion-request-notice]");
      if (deletionNotice) deletionNotice.hidden = data.deletion_requests_pending === 0;

      var pendingSection = $("[data-admin-pending-section]");
      var pendingList = $("[data-admin-pending-preview]");
      renderText($("[data-admin-pending-count]"), data.agents_pending);
      if (pendingSection && pendingList) {
        pendingList.textContent = "";
        (data.pending_agent_preview || []).forEach(function (user) {
          var row = document.createElement("li");
          var details = document.createElement("div");
          details.className = "grow";
          var name = document.createElement("strong");
          name.textContent = user.name;
          var meta = document.createElement("span");
          meta.className = "muted small";
          var applied = formatDate(new Date(user.created_at + "Z"));
          meta.textContent = (user.property_state ? user.property_state + ", " : "") + "applied " + applied;
          details.appendChild(name);
          details.appendChild(meta);
          row.appendChild(details);
          var review = document.createElement("a");
          review.className = "btn btn-ghost btn-sm";
          review.href = "users-pending.html";
          review.textContent = "Review";
          row.appendChild(review);
          pendingList.appendChild(row);
        });
        pendingSection.hidden = !data.pending_agent_preview.length;
      }

      var complaintsSection = $("[data-admin-complaints-section]");
      var complaintsList = $("[data-admin-complaints-preview]");
      if (complaintsSection && complaintsList) {
        complaintsList.textContent = "";
        (data.latest_complaints || []).forEach(function (report) {
          var row = document.createElement("li");
          var details = document.createElement("div");
          details.className = "grow";
          var message = document.createElement("strong");
          var summary = String(report.message || "").replace(/\s+/g, " ").trim();
          message.textContent = summary.length > 100 ? summary.slice(0, 97) + "…" : summary;
          var context = document.createElement("span");
          context.className = "muted small";
          context.textContent = report.property_title || report.name || report.contact;
          details.appendChild(message);
          details.appendChild(context);
          row.appendChild(details);
          var status = document.createElement("span");
          status.className = "chip chip-amber";
          status.textContent = "Open";
          row.appendChild(status);
          complaintsList.appendChild(row);
        });
        complaintsSection.hidden = !data.latest_complaints.length;
      }

      var recentUsers = $("[data-admin-recent-users]");
      if (recentUsers) {
        recentUsers.textContent = "";
        (data.recent_users || []).forEach(function (user) {
          var row = document.createElement("li");
          var details = document.createElement("div");
          details.className = "grow";
          var name = document.createElement("strong");
          name.textContent = user.name;
          var meta = document.createElement("span");
          meta.className = "muted small";
          meta.textContent = user.role + " · " + user.status + " · " +
            formatDate(new Date(user.created_at + "Z"));
          details.appendChild(name);
          details.appendChild(meta);
          row.appendChild(details);
          recentUsers.appendChild(row);
        });
        if (!(data.recent_users || []).length) {
          var row = document.createElement("li");
          row.textContent = "No users have registered yet.";
          recentUsers.appendChild(row);
        }
      }

      var recentProperties = $("[data-admin-recent-properties]");
      if (recentProperties) {
        recentProperties.textContent = "";
        (data.recent_properties || []).forEach(function (property) {
          var row = document.createElement("li");
          var details = document.createElement("div");
          details.className = "grow";
          var title = document.createElement("strong");
          title.textContent = property.title;
          var meta = document.createElement("span");
          meta.className = "muted small";
          meta.textContent = [property.owner_name, property.area, property.state, property.status]
            .filter(Boolean).join(" · ");
          details.appendChild(title);
          details.appendChild(meta);
          row.appendChild(details);
          recentProperties.appendChild(row);
        });
        if (!(data.recent_properties || []).length) {
          var row = document.createElement("li");
          row.textContent = "No properties have been added yet.";
          recentProperties.appendChild(row);
        }
      }
    }).catch(showError);
    if (location.pathname === "/admin/users-pending.html") {
      var tbody = $(".table tbody");
      if (!tbody) return;
      api("/api/admin/users?role=agent&status=pending").then(function (data) {
        tbody.textContent = "";
        tbody.setAttribute("aria-busy", "false");
        data.users.forEach(function (user) {
          var row = document.createElement("tr");
          var details = cell(row, user.name);
          var sub = document.createElement("span");
          sub.className = "cell-sub";
          sub.textContent = user.phone + " · " + user.email;
          details.appendChild(sub);
          cell(row, "Agent");
          cell(row, user.property_state || "—");
          cell(row, formatDate(new Date(user.created_at + "Z")));
          cell(row, user.has_id_document ? "Ready for review" : "Identity required");
          var actions = document.createElement("td");
          actions.className = "actions";
          if (user.has_id_document) {
            actions.appendChild(agentIdActionLink(user.id));
            actions.appendChild(actionLink("Approve", "approve-user", user.id, "btn btn-plate btn-sm"));
          } else {
            var identityRequired = document.createElement("span");
            identityRequired.className = "chip chip-amber";
            identityRequired.textContent = "Identity required";
            actions.appendChild(identityRequired);
          }
          actions.appendChild(actionLink("Reject", "reject-user", user.id, "btn btn-danger btn-sm"));
          row.appendChild(actions);
          tbody.appendChild(row);
        });
        if (!data.users.length) {
          var row = document.createElement("tr");
          var empty = cell(row, "No agents are waiting for review.");
          empty.colSpan = 6;
          tbody.appendChild(row);
        }
      }).catch(function (error) {
        tbody.setAttribute("aria-busy", "false");
        showError(error);
      });
    }
    if (/\/admin\/users(?:-agents|-landlords|-tenants)?\.html$/.test(location.pathname)) {
      var userBody = $(".table tbody");
      if (userBody && location.pathname !== "/admin/users-pending.html") {
        var userQuery = new URLSearchParams(location.search);
        var filename = location.pathname.split("/").pop();
        var role = filename === "users-agents.html" ? "agent"
          : filename === "users-landlords.html" ? "landlord"
            : filename === "users-tenants.html" ? "tenant" : "";
        var apiUrl = "/api/admin/users?" + (role ? "role=" + role + "&" : "") +
          (userQuery.get("q") ? "q=" + encodeURIComponent(userQuery.get("q")) : "");
        api(apiUrl).then(function (data) {
          userBody.textContent = "";
          userBody.setAttribute("aria-busy", "false");
          data.users.forEach(function (user) {
            var row = document.createElement("tr");
            var details = cell(row, user.name);
            var sub = document.createElement("span");
            sub.className = "cell-sub";
            sub.textContent = user.phone + " · " + user.email;
            details.appendChild(sub);
            cell(row, user.role.charAt(0).toUpperCase() + user.role.slice(1));
            cell(row, user.property_state || "—");
            cell(row, formatDate(new Date(user.created_at + "Z")));
            cell(row, user.status);
            var actions = document.createElement("td");
            actions.className = "actions";
            if (user.role === "agent" && user.has_id_document) {
              actions.appendChild(agentIdActionLink(user.id));
            }
            if (user.status === "active") {
              actions.appendChild(actionLink("Suspend", "suspend-user", user.id, "btn btn-danger btn-sm"));
            } else if (user.status === "suspended" || user.status === "rejected") {
              actions.appendChild(actionLink("Restore", "restore-user", user.id));
            } else if (user.status === "pending") {
              if (user.role !== "agent" || user.has_id_document) {
                actions.appendChild(actionLink("Approve", "approve-user", user.id, "btn btn-plate btn-sm"));
              } else {
                var identityRequired = document.createElement("span");
                identityRequired.className = "chip chip-amber";
                identityRequired.textContent = "Identity required";
                actions.appendChild(identityRequired);
              }
              actions.appendChild(actionLink("Reject", "reject-user", user.id, "btn btn-danger btn-sm"));
            }
            row.appendChild(actions);
            userBody.appendChild(row);
          });
          if (!data.users.length) {
            var row = document.createElement("tr");
            var empty = cell(row, "No users found.");
            empty.colSpan = 6;
            userBody.appendChild(row);
          }
        }).catch(function (error) {
          userBody.setAttribute("aria-busy", "false");
          showError(error);
        });
      }
    }
    if (/\/admin\/properties(?:-pool|-published|-rented)?\.html$/.test(location.pathname)) {
      var propertyBody = $(".table tbody");
      if (propertyBody) {
        var propertyFilter = location.pathname.indexOf("-pool") > -1 ? "pool"
          : location.pathname.indexOf("-published") > -1 ? "published"
            : location.pathname.indexOf("-rented") > -1 ? "rented" : "";
        api("/api/admin/properties").then(function (data) {
          propertyBody.textContent = "";
          var properties = data.properties.filter(function (property) {
            return !propertyFilter || property.status === propertyFilter;
          });
          properties.forEach(function (property) {
            var row = document.createElement("tr");
            var titleCell = cell(row, "");
            var titleLink = document.createElement("a");
            titleLink.className = "cell-main";
            titleLink.href = "property.html?id=" + encodeURIComponent(property.id);
            titleLink.textContent = property.title;
            titleCell.appendChild(titleLink);
            cell(row, property.owner_name || (property.is_demo ? "Demo listing" : "—"));
            cell(row, property.deleted_at ? "Deleted" : property.status);
            cell(row, property.agent_name || "None yet");
            cell(row, naira(property.rent), "num");
            cell(row, naira(property.public_price || Math.round(property.rent * 1.1)), "num");
            var actions = document.createElement("td");
            actions.className = "actions";
            if (property.status === "published") {
              actions.appendChild(actionLink("Remove from public", "unpublish-property", property.id, "btn btn-danger btn-sm"));
              actions.appendChild(actionLink("Mark rented", "rent-property", property.id, "btn btn-ghost btn-sm"));
            } else if (property.status === "pool") {
              actions.appendChild(actionLink("Reject", "reject-property", property.id, "btn btn-danger btn-sm"));
            } else if (property.status === "unpublished" && !property.deleted_at) {
              actions.appendChild(actionLink("Republish", "republish-property", property.id, "btn btn-plate btn-sm"));
            }
            row.appendChild(actions);
            propertyBody.appendChild(row);
          });
          if (!properties.length) {
            var row = document.createElement("tr");
            var empty = cell(row, "No properties to show.");
            empty.colSpan = 7;
            propertyBody.appendChild(row);
          }
        }).catch(showError);
      }
    }
    if (/\/admin\/properties(?:-pool|-published|-rented)?\.html$/.test(location.pathname)) {
      var deletionBody = $("[data-deletion-requests] tbody");
      if (deletionBody) {
        api("/api/admin/property-deletion-requests").then(function (data) {
          deletionBody.textContent = "";
          var pendingCount = data.requests.filter(function (request) {
            return request.status === "pending";
          }).length;
          renderText($("[data-admin-deletion-count]"), pendingCount);
          data.requests.forEach(function (request) {
            var row = document.createElement("tr");
            var property = cell(row, request.property_title);
            var propertyInfo = document.createElement("span");
            propertyInfo.className = "cell-sub";
            propertyInfo.textContent = request.area + ", " + request.state + " · " +
              request.owner_name + " · " + request.owner_email;
            property.appendChild(propertyInfo);
            cell(row, request.reason);
            var result = cell(row, request.status);
            if (request.admin_response) {
              var reply = document.createElement("span");
              reply.className = "cell-sub";
              reply.textContent = request.admin_response;
              result.appendChild(reply);
            }
            var actions = document.createElement("td");
            if (request.status === "pending") {
              var response = document.createElement("textarea");
              response.maxLength = 2000;
              response.required = true;
              response.setAttribute("aria-label", "Reply to " + request.owner_name);
              response.placeholder = "Write a message for the landlord (required)";
              actions.appendChild(response);
              actions.appendChild(actionLink("Approve deletion", "approve-property-deletion", request.id,
                "btn btn-danger btn-sm"));
              actions.appendChild(actionLink("Reject", "reject-property-deletion", request.id,
                "btn btn-ghost btn-sm"));
            } else {
              actions.textContent = request.reviewed_by_name
                ? "Reviewed by " + request.reviewed_by_name : "Reviewed";
            }
            row.appendChild(actions);
            deletionBody.appendChild(row);
          });
          if (!data.requests.length) {
            var row = document.createElement("tr");
            var empty = cell(row, "There are no property deletion requests.");
            empty.colSpan = 4;
            deletionBody.appendChild(row);
          }
        }).catch(showError);
      }
    }
    if (location.pathname === "/admin/complaints.html") {
      var reportBody = $(".table tbody");
      if (reportBody) {
        api("/api/admin/reports").then(function (data) {
          reportBody.textContent = "";
          data.reports.forEach(function (report) {
            var row = document.createElement("tr");
            var reportNumber = cell(row, "C-" + report.id);
            var created = document.createElement("span");
            created.className = "cell-sub";
            created.textContent = formatDate(new Date(report.created_at + "Z"));
            reportNumber.appendChild(created);
            cell(row, report.property_title || "General report");
            cell(row, report.message);
            cell(row, report.name + " (" + report.contact + ")");
            var statusCell = cell(row, "");
            var status = document.createElement("span");
            status.className = "chip " + (report.status === "open" ? "chip-red"
              : report.status === "resolved" ? "chip-green" : "chip-amber");
            status.textContent = report.status;
            statusCell.appendChild(status);
            var actions = document.createElement("td");
            if (report.status === "open") {
              actions.appendChild(actionLink("Resolve", "resolve-report", report.id, "btn btn-plate btn-sm"));
              actions.appendChild(actionLink("Dismiss", "dismiss-report", report.id, "btn btn-ghost btn-sm"));
            }
            row.appendChild(actions);
            reportBody.appendChild(row);
          });
          if (!data.reports.length) {
            var row = document.createElement("tr");
            var empty = cell(row, "No complaints have been reported.");
            empty.colSpan = 6;
            reportBody.appendChild(row);
          }
        }).catch(showError);
      }
    }
    if (location.pathname === "/admin/payments.html") {
      var paymentBody = $(".table tbody");
      if (!paymentBody) return;
      api("/api/admin/payments").then(function (data) {
        paymentBody.textContent = "";
        data.payments.forEach(function (payment) {
          var row = document.createElement("tr");
          cell(row, payment.reference);
          cell(row, payment.property_title);
          cell(row, payment.tenant_name);
          cell(row, naira(payment.rent_amount), "num");
          cell(row, naira(payment.commission_amount), "num");
          cell(row, naira(payment.total_amount), "num");
          cell(row, payment.status === "paid"
            ? (payment.commission_status === "released" ? "Commission released" : "Commission held")
            : payment.status);
          var actions = document.createElement("td");
          if (payment.status === "paid" && payment.commission_status === "held") {
            actions.appendChild(actionLink("Mark commission released", "release-commission", payment.id, "btn btn-plate btn-sm"));
          }
          row.appendChild(actions);
          paymentBody.appendChild(row);
        });
      }).catch(showError);
    }
  }

  function handleActions() {
    document.addEventListener("click", function (event) {
      var link = event.target.closest("[data-api-action]");
      if (!link) return;
      event.preventDefault();
      var id = encodeURIComponent(link.dataset.id);
      var action = link.dataset.apiAction;
      var request;
      if (action === "accept-inspection" || action === "decline-inspection") {
        request = api("/api/agent/inspections/" + id, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ status: action === "accept-inspection" ? "confirmed" : "declined" })
        });
      } else if (action === "complete-inspection") {
        request = api("/api/agent/inspections/" + id, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ status: "done" })
        });
      } else if (action === "cancel-inspection") {
        request = api("/api/inspections/" + id + "/cancel", { method: "PATCH" });
      } else if (action === "approve-user" || action === "reject-user") {
        request = api("/api/admin/users/" + id + "/status", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ status: action === "approve-user" ? "active" : "rejected" })
        });
      } else if (action === "suspend-user" || action === "restore-user") {
        request = api("/api/admin/users/" + id + "/status", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ status: action === "suspend-user" ? "suspended" : "active" })
        });
      } else if (action === "release-commission") {
        request = api("/api/admin/payments/" + id + "/commission", { method: "PATCH" });
      } else if (action === "unpublish-agent-property") {
        request = api("/api/agent/properties/" + id + "/status", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ status: "unpublished" })
        });
      } else if (action === "delete-landlord-property") {
        if (!window.confirm("Delete this property? This cannot be undone.")) return;
        request = api("/api/landlord/properties/" + id, { method: "DELETE" });
      } else if (action === "approve-property-deletion" || action === "reject-property-deletion") {
        var reply = link.closest("tr").querySelector("textarea");
        var response = reply ? reply.value.trim() : "";
        if (!response) {
          toast("Write a message to the landlord before deciding.");
          if (reply) reply.focus();
          return;
        }
        request = api("/api/admin/property-deletion-requests/" + id, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            decision: action === "approve-property-deletion" ? "approve" : "reject",
            response: response
          })
        });
      } else if (action === "unpublish-property" || action === "rent-property" ||
          action === "reject-property" || action === "republish-property") {
        var propertyStatus = {
          "unpublish-property": "unpublished",
          "rent-property": "rented",
          "reject-property": "rejected",
          "republish-property": "published"
        }[action];
        request = api("/api/admin/properties/" + id + "/status", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ status: propertyStatus })
        });
      } else if (action === "resolve-report" || action === "dismiss-report") {
        request = api("/api/admin/reports/" + id + "/status", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ status: action === "resolve-report" ? "resolved" : "dismissed" })
        });
      }
      if (request) request.then(function (data) {
        toast(data.note || "Saved.");
        if (action === "delete-landlord-property") {
          location.href = "/landlord/properties.html";
          return;
        }
        setTimeout(function () { location.reload(); }, 600);
      }).catch(showError);
    });
  }

  function initLogout() {
    $$(".side-user a").forEach(function (link) {
      if (!/login\.html$/.test(link.getAttribute("href") || "")) return;
      link.addEventListener("click", function (event) {
        event.preventDefault();
        api("/api/auth/logout", { method: "POST" }).catch(function (error) {
          toast(error.message);
        }).then(function () {
          location.href = link.href;
        });
      });
    });
  }

  function initPaymentCallback() {
    if (location.pathname !== "/payment-callback.html") return;
    var reference = params.get("reference");
    var message = $("#payment-result");
    if (!reference) {
      renderText(message, "No payment reference was provided.");
      return;
    }
    api("/api/payments/verify?reference=" + encodeURIComponent(reference)).then(function (data) {
      renderText(message, data.status === "success"
        ? "Payment confirmed. Your payment has been recorded."
        : "Payment status: " + data.status + ". No successful charge was recorded.");
    }).catch(function (error) { renderText(message, error.message); });
  }

  function initPaymentComingSoon() {
    document.addEventListener("click", function (event) {
      var link = event.target.closest && event.target.closest('a[href*="checkout.html"]');
      if (!link) return;
      event.preventDefault();
      toast("Payments are coming soon. You will not be charged.");
    });
  }

  function init() {
    initPasswordToggles();
    initRelativeDates();
    initMapPreviews();
    initPhotoCarousel($(".gallery"));
    initPropertyPhotoSelection();
    var dashboardPath = location.pathname.match(/(?:^|\/)(admin|agent|landlord|tenant)\//);
    if (dashboardPath) {
      document.body.classList.add("dashboard-theme", "dashboard-theme-" + dashboardPath[1]);
    }
    if (/^\/(admin|tenant|landlord|agent)\//.test(location.pathname)) {
      document.body.classList.add("workspace-loading");
    }
    var notice = sessionStorage.getItem("kofa.notice");
    if (notice) {
      sessionStorage.removeItem("kofa.notice");
      toast(notice);
    }
    initUserProfile().then(function (user) {
      if (/^\/(admin|tenant|landlord|agent)\//.test(location.pathname) && !user) return;
      initNotifications();
      initPublicNavigation();
      initPaymentComingSoon();
      initApiForms();
      initMapPreviews();
      initHomeListings();
      initListings();
      initListingDetail();
      initAgentProfile();
      initPool();
      initPoolItem();
      initMyProperties();
      initInspections();
      initCheckout();
      initTenantPayments();
      initAdmin();
      initLogout();
      initPaymentCallback();
      handleActions();
      initSavedHomes();
      initDashboards();
      initLandlordPayments();
      initAgentCommissions();
      initLandlordProperty();
    }).catch(showError);
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
