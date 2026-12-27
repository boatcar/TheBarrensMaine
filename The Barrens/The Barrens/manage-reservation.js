(function () {
    "use strict";

    var api = window.THE_BARRENS_MANAGE_API || {};
    var siteKey = (window.THE_BARRENS_TURNSTILE || {}).siteKey || "";
    var params = new URLSearchParams(window.location.search);
    var hashParams = new URLSearchParams(window.location.hash.slice(1));
    var token = params.get("token") || hashParams.get("token") || "";
    var claim = params.get("claim") || "";
    var waitlist = params.get("waitlist") || "";
    var message = document.getElementById("manageMessage");
    var widgets = {};
    var turnstileReady = null;
    var reservation = null;
    var refundInfo = null;

    function $(id) { return document.getElementById(id); }

    if (token || claim || waitlist) {
        window.history.replaceState(null, "", window.location.pathname);
    }

    function setMessage(text, state) {
        message.textContent = text;
        message.classList.toggle("is-error", state === "error");
        message.classList.toggle("is-success", state === "success");
        message.hidden = !text;
    }

    function formatDate(value) {
        return new Intl.DateTimeFormat("en-US", {
            timeZone: "America/New_York",
            weekday: "long", month: "long", day: "numeric", year: "numeric",
            hour: "numeric", minute: "2-digit"
        }).format(new Date(value));
    }

    function loadTurnstile() {
        if (turnstileReady) return turnstileReady;
        turnstileReady = new Promise(function (resolve, reject) {
            if (window.turnstile) return resolve();
            var script = document.createElement("script");
            script.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
            script.async = true;
            script.onload = resolve;
            script.onerror = function () { reject(new Error("Verification could not load.")); };
            document.head.appendChild(script);
        });
        return turnstileReady;
    }

    function mountTurnstile(containerId, action) {
        return loadTurnstile().then(function () {
            widgets[containerId] = window.turnstile.render("#" + containerId, {
                sitekey: siteKey,
                action: action
            });
        }).catch(function (error) { setMessage(error.message, "error"); });
    }

    function takeTurnstile(containerId) {
        var value = window.turnstile && widgets[containerId] !== undefined
            ? window.turnstile.getResponse(widgets[containerId]) : "";
        return value || "";
    }

    function resetTurnstile(containerId) {
        if (window.turnstile && widgets[containerId] !== undefined) {
            window.turnstile.reset(widgets[containerId]);
        }
    }

    function post(url, body, containerId) {
        var tsToken = takeTurnstile(containerId);
        if (!tsToken) {
            return Promise.reject(new Error("Please complete the verification first."));
        }
        body.turnstile_token = tsToken;
        return fetch(url, {
            method: "POST",
            headers: { "Content-Type": "application/json", Accept: "application/json" },
            body: JSON.stringify(body)
        }).then(function (response) {
            return response.json().catch(function () { return {}; }).then(function (data) {
                resetTurnstile(containerId);
                if (!response.ok) throw new Error(data.error || "Something went wrong. Please try again.");
                return data;
            });
        }, function () {
            resetTurnstile(containerId);
            throw new Error("Network error. Please try again.");
        });
    }

    function fetchStatus(body) {
        return fetch(api.status, {
            method: "POST",
            headers: { "Content-Type": "application/json", Accept: "application/json" },
            body: JSON.stringify(body)
        }).then(function (response) {
            return response.json().catch(function () { return {}; }).then(function (data) {
                if (!response.ok) throw new Error(data.error || "This pass link is invalid or has expired.");
                return data.reservation;
            });
        });
    }

    function passName(r) {
        if (r.experience !== "private") return "Barrens Field Pass";
        return "Private Barrens Pass" + (r.pass_number ? " " + String(r.pass_number).padStart(2, "0") + "/20" : "");
    }

    function partyText(r) {
        return r.adult_count + " adult" + (r.adult_count === 1 ? "" : "s") +
            ", " + r.child_count + " child" + (r.child_count === 1 ? "" : "ren");
    }

    function badge(r) {
        if (r.status === "offered_to_waitlist") {
            return ["Offered to Waitlist \u2014 Waiting for a Buyer", "is-offered"];
        }
        if (r.transfer_status === "pending_claim") return ["Transfer Pending", "is-offered"];
        if (r.status === "confirmed") return ["Confirmed", "is-ok"];
        if (r.status === "relinquished_refunded") return ["Spot Claimed \u2014 Refund Issued", "is-ok"];
        return [String(r.status).replace(/_/g, " "), ""];
    }

    function render(r) {
        reservation = r;
        var b = badge(r);
        var badgeEl = $("manageBadge");
        badgeEl.textContent = b[0];
        badgeEl.className = "badge " + b[1];
        $("manageExperience").textContent = passName(r);
        $("manageArrival").textContent = formatDate(r.starts_at);
        $("manageParty").textContent = partyText(r);
        $("manageName").textContent = r.first_name || "";
        $("reservationDetails").hidden = false;

        var offered = r.status === "offered_to_waitlist";
        var pending = r.transfer_status === "pending_claim";
        var cutoffText = formatDate(r.transfer_cutoff_at);

        $("transferPanel").hidden = offered;
        $("transferForm").hidden = pending || !r.can_transfer;
        $("transferLink").hidden = !pending;
        if (pending) $("claimLinkField").value = r.claim_url || "";
        $("transferHelp").textContent = pending
            ? "Your transfer link is active. Once your friend claims it, the pass is theirs."
            : r.can_transfer
                ? "Free, one transfer per pass. Available until " + cutoffText + "."
                : r.transfer_status === "completed"
                    ? "This pass has already been transferred."
                    : "Transfers closed " + cutoffText + ".";

        $("offerPanel").hidden = pending || r.transfer_status === "completed" ||
            (!offered && !r.can_offer);
        $("offerHelp").textContent = offered
            ? "Your spot is offered to the waitlist. You are refunded only if another guest purchases it."
            : "Offer your spot to guests on the waitlist. You keep your pass unless someone buys it.";
        $("offerOpen").hidden = offered;
        $("offerWithdraw").hidden = !offered;
        $("offerWithdraw").disabled = Boolean(r.has_active_replacement_hold);
        if (offered && r.has_active_replacement_hold) {
            $("offerHelp").textContent = "A guest is currently checking out for your spot.";
        }
        mountActionTurnstile();
        loadRefund(r);
    }

    function mountActionTurnstile() {
        if (widgets.actionTurnstile === undefined) mountTurnstile("actionTurnstile", "manage_pass");
    }

    function loadRefund(r) {
        $("refundPanel").hidden = true;
        if (r.experience === "private" || r.status !== "confirmed" || r.transfer_status !== "none") return;
        fetch(api.refund, {
            headers: { Accept: "application/json", "X-Reservation-Token": token }
        }).then(function (response) {
            return response.ok ? response.json() : null;
        }).then(function (data) {
            if (!data || !data.reservation || !data.reservation.refund_eligible) return;
            refundInfo = data.reservation;
            $("refundPolicy").textContent = "A full refund is available until " +
                formatDate(refundInfo.refund_deadline) +
                ". The field time is released after Square confirms the refund.";
            $("refundPanel").hidden = false;
        }).catch(function () {});
    }

    function reload() {
        return fetchStatus({ token: token }).then(render).catch(function (error) {
            setMessage(error.message, "error");
        });
    }

    function busy(button, on) { button.disabled = on; }

    function action(button, url, extra, okText, containerId) {
        busy(button, true);
        setMessage("Working on it...");
        return post(url, Object.assign({ token: token }, extra || {}), containerId || "actionTurnstile")
            .then(function (data) {
                setMessage(okText, "success");
                return reload().then(function () {
                    setMessage(okText, "success");
                    return data;
                });
            }).catch(function (error) {
                setMessage(error.message, "error");
            }).then(function (data) {
                busy(button, false);
                return data;
            });
    }

    $("transferForm").addEventListener("submit", function (event) {
        event.preventDefault();
        var email = $("friendEmail").value.trim();
        action($("transferStart"), api.initiateTransfer, {
            friend_name: $("friendName").value.trim(),
            friend_email: email
        }, email ? "Transfer link created and emailed to your friend." : "Transfer link created. Share it with your friend.");
    });

    $("copyClaim").addEventListener("click", function () {
        var field = $("claimLinkField");
        field.select();
        if (navigator.clipboard) navigator.clipboard.writeText(field.value).catch(function () {});
        setMessage("Link copied.", "success");
    });

    $("transferCancel").addEventListener("click", function () {
        action($("transferCancel"), api.cancelTransfer, {}, "Transfer cancelled. The pass is back in your name.");
    });

    $("offerOpen").addEventListener("click", function () { $("offerDialog").showModal(); });
    $("offerDismiss").addEventListener("click", function () { $("offerDialog").close(); });
    $("offerConfirm").addEventListener("click", function () {
        $("offerDialog").close();
        action($("offerOpen"), api.offerToWaitlist, {}, "Your spot is offered to the waitlist. No refund is issued unless another guest purchases it.");
    });
    $("offerWithdraw").addEventListener("click", function () {
        action($("offerWithdraw"), api.withdrawOffer, {}, "Welcome back \u2014 your pass is confirmed again.");
    });

    $("cancelReservation").addEventListener("click", function () {
        if (!refundInfo || !window.confirm("Cancel this reservation and request a full refund? This cannot be undone.")) return;
        var button = $("cancelReservation");
        busy(button, true);
        setMessage("Submitting your full refund securely...");
        fetch(api.refund, {
            method: "POST",
            headers: { "Content-Type": "application/json", Accept: "application/json" },
            body: JSON.stringify({
                reservation_id: refundInfo.id,
                token: token,
                reason: $("cancellationReason").value
            })
        }).then(function (response) {
            return response.json().then(function (data) {
                if (!response.ok) throw new Error(data.error || "Refund could not be started.");
                return data;
            });
        }).then(function (data) {
            $("refundPanel").hidden = true;
            setMessage(data.message || "Your full refund is processing.", "success");
        }).catch(function (error) {
            busy(button, false);
            setMessage(error.message, "error");
        });
    });

    $("recoverForm").addEventListener("submit", function (event) {
        event.preventDefault();
        var email = $("recoverEmail").value.trim();
        if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
            setMessage("Please enter a valid email address.", "error");
            return;
        }
        post(api.recover, { email: email }, "recoverTurnstile").then(function () {
            setMessage("If we found an upcoming pass for that email, we\u2019ve sent your Manage My Pass link.", "success");
        }).catch(function (error) { setMessage(error.message, "error"); });
    });

    $("claimForm").addEventListener("submit", function (event) {
        event.preventDefault();
        var name = $("claimName").value.trim();
        var email = $("claimEmail").value.trim();
        var phone = $("claimPhone").value.trim();
        if (!name || !phone || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
            setMessage("Please enter your name, a valid email, and a phone number.", "error");
            return;
        }
        if (!$("claimRules").checked) {
            setMessage("Please accept the pass terms to continue.", "error");
            return;
        }
        post(api.claimTransfer, {
            claim: claim, name: name, email: email, phone: phone, accepted_rules: true
        }, "claimTurnstile").then(function () {
            $("claimPanel").hidden = true;
            setMessage("This pass is yours! A confirmation is on its way to " + email + ".", "success");
        }).catch(function (error) { setMessage(error.message, "error"); });
    });

    $("waitlistForfeit").addEventListener("click", function () {
        post(api.waitlistForfeit, { token: waitlist }, "waitlistTurnstile").then(function () {
            $("waitlistPanel").hidden = true;
            setMessage("You passed on this spot. The next person on the waitlist has been notified.", "success");
        }).catch(function (error) { setMessage(error.message, "error"); });
    });

    function initWaitlist() {
        $("manageTitle").textContent = "Your waitlist spot";
        fetch(api.waitlistStatus, {
            method: "POST",
            headers: { "Content-Type": "application/json", Accept: "application/json" },
            body: JSON.stringify({ token: waitlist })
        }).then(function (response) {
            return response.json().catch(function () { return {}; }).then(function (data) {
                if (!response.ok) throw new Error(data.error || "This waitlist link is invalid or has expired.");
                return data;
            });
        }).then(function (r) {
            if (!r.active) {
                setMessage(r.claim_status === "claimed"
                    ? "This spot has been booked."
                    : "This spot is no longer reserved for you. It may still be available to book on a first-come basis.", "error");
                return;
            }
            setMessage("");
            [["Experience", passName(r)], ["Arrival", formatDate(r.wave_starts_at)], ["Reserved for you until", formatDate(r.expires_at)]]
                .forEach(function (row) {
                    var div = document.createElement("div");
                    var dt = document.createElement("dt");
                    var dd = document.createElement("dd");
                    dt.textContent = row[0];
                    dd.textContent = row[1];
                    div.appendChild(dt);
                    div.appendChild(dd);
                    $("waitlistDetails").appendChild(div);
                });
            $("waitlistBook").href = "reservations.html?experience=" + encodeURIComponent(r.experience) +
                "&waitlist=" + encodeURIComponent(waitlist);
            $("waitlistPanel").hidden = false;
            mountTurnstile("waitlistTurnstile", "manage_pass");
        }).catch(function (error) { setMessage(error.message, "error"); });
    }

    function init() {
        if (waitlist) { initWaitlist(); return; }
        if (claim) {
            $("manageTitle").textContent = "Claim a pass";
            fetchStatus({ claim: claim }).then(function (r) {
                setMessage("");
                $("claimDetails").innerHTML = "";
                [["Experience", passName(r)], ["Arrival", formatDate(r.starts_at)], ["Party", partyText(r)]]
                    .forEach(function (row) {
                        var div = document.createElement("div");
                        var dt = document.createElement("dt");
                        var dd = document.createElement("dd");
                        dt.textContent = row[0];
                        dd.textContent = row[1];
                        div.appendChild(dt);
                        div.appendChild(dd);
                        $("claimDetails").appendChild(div);
                    });
                $("claimPanel").hidden = false;
                mountTurnstile("claimTurnstile", "manage_claim");
            }).catch(function (error) { setMessage(error.message, "error"); });
        } else if (token) {
            if (token.length < 32) {
                setMessage("This pass link is invalid or incomplete.", "error");
                return;
            }
            setMessage("");
            reload();
        } else {
            setMessage("");
            $("manageTitle").textContent = "Find your pass";
            $("recoverPanel").hidden = false;
            mountTurnstile("recoverTurnstile", "manage_recover");
        }
    }

    init();
}());
