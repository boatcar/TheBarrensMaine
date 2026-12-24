(function () {
  "use strict";

  var config = window.THE_BARRENS_ADMIN || {};
  var sessionKey = "the-barrens-admin-session";
  var session = readSession();
  var activeReservation = null;
  var loginPanel = document.getElementById("loginPanel");
  var calendarPanel = document.getElementById("calendarPanel");
  var loginForm = document.getElementById("loginForm");
  var loginMessage = document.getElementById("loginMessage");
  var calendarMessage = document.getElementById("calendarMessage");
  var waveList = document.getElementById("waveList");
  var dateInput = document.getElementById("adminDate");
  var logoutButton = document.getElementById("logoutButton");
  var moveDialog = document.getElementById("moveDialog");
  var moveSlotSelect = document.getElementById("moveSlotSelect");
  var moveMessage = document.getElementById("moveMessage");
  var confirmMove = document.getElementById("confirmMove");
  var exportTravelReport = document.getElementById("exportTravelReport");

  function readSession() {
    try {
      return JSON.parse(sessionStorage.getItem(sessionKey) || "null");
    } catch (error) {
      return null;
    }
  }

  function storeSession(value) {
    session = value;
    if (value) {
      sessionStorage.setItem(sessionKey, JSON.stringify(value));
    } else {
      sessionStorage.removeItem(sessionKey);
    }
  }

  function setMessage(element, message, isError) {
    element.textContent = message || "";
    element.classList.toggle("is-error", Boolean(isError));
  }

  function configured() {
    return typeof config.supabaseUrl === "string" &&
      typeof config.supabaseAnonKey === "string" &&
      config.supabaseAnonKey !== "SET_SUPABASE_ANON_KEY" &&
      typeof config.apiUrl === "string";
  }

  function maineToday() {
    var parts = new Intl.DateTimeFormat("en-US", {
      timeZone: "America/New_York",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(new Date());
    var values = {};
    parts.forEach(function (part) {
      values[part.type] = part.value;
    });
    return values.year + "-" + values.month + "-" + values.day;
  }

  function formatTime(value) {
    return new Intl.DateTimeFormat("en-US", {
      timeZone: "America/New_York",
      hour: "numeric",
      minute: "2-digit",
    }).format(new Date(value));
  }

  function formatSlot(value) {
    return new Intl.DateTimeFormat("en-US", {
      timeZone: "America/New_York",
      weekday: "short",
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    }).format(new Date(value));
  }

  function element(tag, className, text) {
    var node = document.createElement(tag);
    if (className) {
      node.className = className;
    }
    if (typeof text === "string") {
      node.textContent = text;
    }
    return node;
  }

  function badge(text, modifier) {
    return element(
      "span",
      "badge" + (modifier ? " badge-" + modifier : ""),
      text,
    );
  }

  function paymentUrl(paymentId) {
    if (!paymentId || typeof config.squarePaymentUrlTemplate !== "string") {
      return "";
    }
    var productionHostname =
      window.location.hostname === "thebarrensmaine.com" ||
      window.location.hostname === "www.thebarrensmaine.com";
    if (productionHostname && config.squareEnvironment !== "production") {
      return "";
    }
    return config.squarePaymentUrlTemplate.replace(
      "{payment_id}",
      encodeURIComponent(paymentId),
    );
  }

  async function signIn(email, password) {
    var response = await fetch(
      config.supabaseUrl + "/auth/v1/token?grant_type=password",
      {
        method: "POST",
        headers: {
          apikey: config.supabaseAnonKey,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ email: email, password: password }),
      },
    );
    var payload = await response.json().catch(function () {
      return {};
    });
    if (!response.ok || !payload.access_token) {
      throw new Error(
        payload.error_description || payload.msg || "Sign-in failed.",
      );
    }
    storeSession({
      accessToken: payload.access_token,
      refreshToken: payload.refresh_token,
      expiresAt: Date.now() + (payload.expires_in || 3600) * 1000,
    });
  }

  async function refreshSession() {
    if (!session || !session.refreshToken) {
      throw new Error("Your session has expired.");
    }
    var response = await fetch(
      config.supabaseUrl + "/auth/v1/token?grant_type=refresh_token",
      {
        method: "POST",
        headers: {
          apikey: config.supabaseAnonKey,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ refresh_token: session.refreshToken }),
      },
    );
    var payload = await response.json().catch(function () {
      return {};
    });
    if (!response.ok || !payload.access_token) {
      storeSession(null);
      throw new Error("Your session has expired.");
    }
    storeSession({
      accessToken: payload.access_token,
      refreshToken: payload.refresh_token || session.refreshToken,
      expiresAt: Date.now() + (payload.expires_in || 3600) * 1000,
    });
  }

  async function adminFetch(path, options, retry) {
    if (!session) {
      throw new Error("Sign in to continue.");
    }

    if (session.expiresAt < Date.now() + 30000) {
      await refreshSession();
    }
    var requestOptions = options || {};
    requestOptions.headers = Object.assign({}, requestOptions.headers, {
      Authorization: "Bearer " + session.accessToken,
      Accept: "application/json",
    });
    var response = await fetch(config.apiUrl + path, requestOptions);
    if (response.status === 401 && retry !== false) {
      await refreshSession();
      return adminFetch(path, options, false);
    }
    var payload = await response.json().catch(function () {
      return { error: "The admin API returned an invalid response." };
    });
    if (!response.ok) {
      var error = new Error(payload.error || "Admin request failed.");
      error.payload = payload;
      throw error;
    }
    return payload;
  }

  async function downloadWithAuth(path, retry) {
    if (!session) {
      throw new Error("Sign in to continue.");
    }
    if (session.expiresAt < Date.now() + 30000) {
      await refreshSession();
    }
    var response = await fetch(config.apiUrl + path, {
      headers: {
        Authorization: "Bearer " + session.accessToken,
        Accept: "text/csv",
      },
    });
    if (response.status === 401 && retry !== false) {
      await refreshSession();
      return downloadWithAuth(path, false);
    }
    if (!response.ok) {
      var payload = await response.json().catch(function () {
        return {};
      });
      throw new Error(payload.error || "Report download failed.");
    }
    return response.blob();
  }

  async function downloadTravelZipReport() {
    exportTravelReport.disabled = true;
    setMessage(calendarMessage, "Preparing travel ZIP report...", false);
    try {
      var blob = await downloadWithAuth("/travel-report.csv");
      var url = URL.createObjectURL(blob);
      var link = document.createElement("a");
      link.href = url;
      link.download = "the-barrens-travel-zip-report.csv";
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
      setMessage(calendarMessage, "Travel ZIP report downloaded.", false);
    } catch (error) {
      setMessage(calendarMessage, error.message, true);
    } finally {
      exportTravelReport.disabled = false;
    }
  }

  async function requestRefund(reservation, reason) {
    if (!session) {
      throw new Error("Sign in to continue.");
    }
    if (session.expiresAt < Date.now() + 30000) {
      await refreshSession();
    }
    var response = await fetch(config.managementApiUrl, {
      method: "POST",
      headers: {
        Authorization: "Bearer " + session.accessToken,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        reservation_id: reservation.id,
        reason: reason,
      }),
    });
    var payload = await response.json().catch(function () {
      return {};
    });
    if (!response.ok) {
      throw new Error(payload.error || "Refund could not be started.");
    }
    return payload;
  }

  async function cancelAndRefund(reservation, reason) {
    var label = reason === "weather_closure"
      ? "Weather refund"
      : "Cancel & refund";
    if (!window.confirm(
      label + " for " + reservation.customer_name +
      "? A full Square refund will be requested and this cannot be undone."
    )) {
      return;
    }
    setMessage(calendarMessage, "Submitting full refund securely...", false);
    try {
      await requestRefund(reservation, reason);
      setMessage(
        calendarMessage,
        "Full refund submitted. The slot will release after Square confirms it.",
        false,
      );
      await loadDay();
    } catch (error) {
      setMessage(calendarMessage, error.message, true);
    }
  }

  async function refundWave(reservations) {
    var refundable = reservations.filter(function (reservation) {
      return reservation.status === "confirmed" &&
        reservation.payment_status === "paid";
    });
    if (!refundable.length || !window.confirm(
      "Issue full weather refunds for " + refundable.length +
      " reservation" + (refundable.length === 1 ? "" : "s") +
      " in this wave? This cannot be undone."
    )) {
      return;
    }
    setMessage(calendarMessage, "Submitting weather refunds...", false);
    var results = await Promise.allSettled(refundable.map(function (reservation) {
      return requestRefund(reservation, "weather_closure");
    }));
    var failed = results.filter(function (result) {
      return result.status === "rejected";
    });
    setMessage(
      calendarMessage,
      failed.length
        ? (refundable.length - failed.length) + " refund(s) submitted; " +
          failed.length + " require manual review."
        : "All weather refunds were submitted. Slots release after Square confirmation.",
      failed.length > 0,
    );
    await loadDay();
  }

  function showCalendar() {
    loginPanel.hidden = true;
    calendarPanel.hidden = false;
    logoutButton.hidden = false;
  }

  function showLogin(message) {
    storeSession(null);
    loginPanel.hidden = false;
    calendarPanel.hidden = true;
    logoutButton.hidden = true;
    waveList.replaceChildren();
    setMessage(loginMessage, message || "", Boolean(message));
  }

  function renderGuest(reservation) {
    var inactive = reservation.status !== "confirmed";
    var card = element(
      "article",
      "guest-card" + (inactive ? " is-inactive" : ""),
    );
    var heading = element("div", "guest-heading");
    heading.appendChild(element("h3", "", reservation.customer_name));
    heading.appendChild(badge(
      reservation.tier_type === "standard" ? "Standard" : "Private Pass",
      reservation.tier_type === "standard" ? "" : "private",
    ));
    card.appendChild(heading);

    var details = element("div", "guest-details");
    details.appendChild(element(
      "span",
      "",
      reservation.adult_count + " adult" +
        (reservation.adult_count === 1 ? "" : "s") +
        " + " + reservation.child_count + " kid" +
        (reservation.child_count === 1 ? "" : "s") + " under 13",
    ));
    details.appendChild(element("span", "", reservation.vehicle_type));
    details.appendChild(element("span", "", reservation.customer_email));
    if (reservation.contact_postal_code) {
      details.appendChild(element(
        "span",
        "",
        "Home ZIP: " + reservation.contact_postal_code,
      ));
    }
    card.appendChild(details);

    var statuses = element("div", "guest-details");
    statuses.appendChild(badge(reservation.status, reservation.status));
    statuses.appendChild(badge(
      reservation.payment_status,
      reservation.payment_status,
    ));
    card.appendChild(statuses);

    var actions = element("div", "guest-actions");
    if (reservation.status === "confirmed") {
      var moveButton = element("button", "button button-primary", "Move Slot");
      moveButton.type = "button";
      moveButton.addEventListener("click", function () {
        openMoveDialog(reservation);
      });
      actions.appendChild(moveButton);
      if (reservation.payment_status === "paid") {
        var refundButton = element(
          "button",
          "button button-danger",
          "Cancel & Refund",
        );
        refundButton.type = "button";
        refundButton.addEventListener("click", function () {
          cancelAndRefund(reservation, "staff_cancellation");
        });
        actions.appendChild(refundButton);
      }
    }
    var url = paymentUrl(reservation.square_payment_id);
    if (url) {
      var squareLink = element("a", "square-link", "Open in Square");
      squareLink.href = url;
      squareLink.target = "_blank";
      squareLink.rel = "noopener noreferrer";
      actions.appendChild(squareLink);
    }
    card.appendChild(actions);
    return card;
  }

  function renderDay(data) {
    waveList.replaceChildren();
    var waves = Array.isArray(data.waves) ? data.waves : [];
    if (!waves.length) {
      waveList.appendChild(element(
        "div",
        "panel empty-state",
        "No reservation waves are scheduled for this date.",
      ));
      return;
    }
    waves.forEach(function (wave) {
      var waveCard = element("section", "wave-card");
      var heading = element("header", "wave-heading");
      var headingCopy = element("div");
      headingCopy.appendChild(
        element("h2", "", formatTime(wave.wave_starts_at) + " wave"),
      );
      headingCopy.appendChild(element(
        "p",
        "",
        wave.has_private
          ? "Private Pass holds this wave"
          : wave.standard_count + " of 4 standard vehicle slots booked",
      ));
      heading.appendChild(headingCopy);
      heading.appendChild(element(
        "span",
        "capacity-badge",
        wave.has_private
          ? "Private"
          : wave.remaining_standard_capacity + " remaining",
      ));
      var waveReservations = [];
      (wave.slots || []).forEach(function (slot) {
        (slot.reservations || []).forEach(function (reservation) {
          waveReservations.push(reservation);
        });
      });
      if (waveReservations.some(function (reservation) {
        return reservation.status === "confirmed" &&
          reservation.payment_status === "paid";
      })) {
        var weatherRefundButton = element(
          "button",
          "button button-danger",
          "Refund Wave",
        );
        weatherRefundButton.type = "button";
        weatherRefundButton.addEventListener("click", function () {
          refundWave(waveReservations);
        });
        heading.appendChild(weatherRefundButton);
      }
      waveCard.appendChild(heading);

      var slots = element("div", "slot-list");
      (wave.slots || []).forEach(function (slot) {
        var slotCard = element("article", "slot-card");
        var slotHeading = element("div", "slot-heading");
        slotHeading.appendChild(element("h3", "", formatTime(slot.starts_at)));
        slotHeading.appendChild(element(
          "span",
          "",
          slot.experience + (slot.is_open ? "" : " / closed"),
        ));
        slotCard.appendChild(slotHeading);
        var guestList = element("div", "guest-list");
        var reservations = Array.isArray(slot.reservations)
          ? slot.reservations
          : [];
        if (!reservations.length) {
          guestList.appendChild(element("p", "empty-state", "Open"));
        } else {
          reservations.forEach(function (reservation) {
            guestList.appendChild(renderGuest(reservation));
          });
        }
        slotCard.appendChild(guestList);
        slots.appendChild(slotCard);
      });
      waveCard.appendChild(slots);
      waveList.appendChild(waveCard);
    });
  }

  async function loadDay() {
    setMessage(calendarMessage, "Loading field waves...", false);
    waveList.replaceChildren();
    try {
      var data = await adminFetch(
        "/day-view?date=" + encodeURIComponent(dateInput.value),
      );
      renderDay(data);
      setMessage(calendarMessage, "", false);
    } catch (error) {
      if (error.message === "Your session has expired.") {
        showLogin(error.message);
        return;
      }
      setMessage(calendarMessage, error.message, true);
    }
  }

  async function openMoveDialog(reservation) {
    activeReservation = reservation;
    moveSlotSelect.replaceChildren();
    moveSlotSelect.disabled = true;
    confirmMove.disabled = true;
    document.getElementById("moveDialogTitle").textContent = "Move " +
      reservation.customer_name;
    document.getElementById("moveDialogParty").textContent =
      reservation.adult_count + " adults + " + reservation.child_count +
      " kids / " + reservation.vehicle_type;
    setMessage(moveMessage, "Loading compatible open slots...", false);
    moveDialog.showModal();
    try {
      var data = await adminFetch(
        "/open-slots?reservation_id=" + encodeURIComponent(reservation.id),
      );
      var slots = Array.isArray(data.slots) ? data.slots : [];
      if (!slots.length) {
        setMessage(moveMessage, "No compatible future slots are open.", true);
        return;
      }
      slots.forEach(function (slot) {
        var option = document.createElement("option");
        option.value = slot.id;
        option.textContent = formatSlot(slot.starts_at);
        moveSlotSelect.appendChild(option);
      });
      moveSlotSelect.disabled = false;
      confirmMove.disabled = false;
      setMessage(moveMessage, "", false);
    } catch (error) {
      setMessage(moveMessage, error.message, true);
    }
  }

  async function moveReservation() {
    if (!activeReservation || !moveSlotSelect.value) {
      return;
    }
    confirmMove.disabled = true;
    setMessage(moveMessage, "Moving reservation and emailing guest...", false);
    try {
      await adminFetch("/reschedule", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Request-ID": crypto.randomUUID(),
        },
        body: JSON.stringify({
          reservation_id: activeReservation.id,
          new_slot_id: moveSlotSelect.value,
          reason: "weather_reschedule",
        }),
      });
      moveDialog.close();
      setMessage(
        calendarMessage,
        "Reservation moved and guest emailed.",
        false,
      );
      await loadDay();
    } catch (error) {
      if (error.payload && error.payload.reservation) {
        moveDialog.close();
        setMessage(
          calendarMessage,
          "Reservation moved, but the email failed. Contact the guest manually.",
          true,
        );
        await loadDay();
        return;
      }
      setMessage(moveMessage, error.message, true);
      confirmMove.disabled = false;
    }
  }

  function changeDay(offset) {
    var parts = dateInput.value.split("-").map(Number);
    var date = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]));
    date.setUTCDate(date.getUTCDate() + offset);
    dateInput.value = date.toISOString().slice(0, 10);
    loadDay();
  }

  loginForm.addEventListener("submit", async function (event) {
    event.preventDefault();
    if (!configured()) {
      setMessage(loginMessage, "Admin configuration is incomplete.", true);
      return;
    }
    var submit = loginForm.querySelector('button[type="submit"]');
    submit.disabled = true;
    setMessage(loginMessage, "Signing in...", false);
    try {
      await signIn(
        document.getElementById("adminEmail").value.trim(),
        document.getElementById("adminPassword").value,
      );
      loginForm.reset();
      showCalendar();
      await loadDay();
    } catch (error) {
      setMessage(loginMessage, error.message, true);
    } finally {
      submit.disabled = false;
    }
  });

  logoutButton.addEventListener("click", function () {
    showLogin("");
  });
  document.getElementById("refreshDay").addEventListener("click", loadDay);
  exportTravelReport.addEventListener("click", downloadTravelZipReport);
  document.getElementById("previousDay").addEventListener("click", function () {
    changeDay(-1);
  });
  document.getElementById("nextDay").addEventListener("click", function () {
    changeDay(1);
  });
  dateInput.addEventListener("change", loadDay);
  confirmMove.addEventListener("click", moveReservation);
  moveDialog.addEventListener("close", function () {
    activeReservation = null;
    setMessage(moveMessage, "", false);
  });

  dateInput.value = maineToday();
  if (!configured()) {
    setMessage(
      loginMessage,
      "Set the public Supabase anon key in admin-config.js.",
      true,
    );
  } else if (session) {
    showCalendar();
    loadDay();
  }
})();
