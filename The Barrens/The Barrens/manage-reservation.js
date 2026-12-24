(function () {
    "use strict";

    var config = window.THE_BARRENS_SQUARE || {};
    var token = new URLSearchParams(window.location.hash.slice(1)).get("token") || "";
    var message = document.getElementById("manageMessage");
    var details = document.getElementById("reservationDetails");
    var refundPanel = document.getElementById("refundPanel");
    var refundPolicy = document.getElementById("refundPolicy");
    var cancelButton = document.getElementById("cancelReservation");
    var cancellationReason = document.getElementById("cancellationReason");
    var reservation = null;

    function setMessage(text, state) {
        message.textContent = text;
        message.classList.toggle("is-error", state === "error");
        message.classList.toggle("is-success", state === "success");
    }

    function formatDate(value) {
        return new Intl.DateTimeFormat("en-US", {
            timeZone: "America/New_York",
            weekday: "long",
            month: "long",
            day: "numeric",
            year: "numeric",
            hour: "numeric",
            minute: "2-digit"
        }).format(new Date(value));
    }

    function render(data) {
        reservation = data;
        document.getElementById("manageExperience").textContent =
            data.experience === "private" ? "Private Barrens Pass" : "Standard field access";
        document.getElementById("manageArrival").textContent = formatDate(data.starts_at);
        document.getElementById("manageParty").textContent =
            data.adult_count + " adult" + (data.adult_count === 1 ? "" : "s") +
            ", " + data.child_count + " child" + (data.child_count === 1 ? "" : "ren");
        document.getElementById("manageAmount").textContent =
            new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" })
                .format(data.total_cents / 100);
        document.getElementById("manageStatus").textContent =
            data.payment_status === "refund_pending" ? "Refund processing" : data.status;
        details.hidden = false;

        if (data.refund_eligible) {
            refundPolicy.textContent =
                "A full refund is available until " + formatDate(data.refund_deadline) +
                ". The field time is released after Square confirms the refund.";
            cancelButton.disabled = false;
        } else {
            refundPanel.hidden = true;
            if (data.payment_status === "refund_pending") {
                setMessage("Your full refund is processing with Square.", "success");
            } else if (data.status === "cancelled" || data.payment_status === "refunded") {
                setMessage("This reservation has been cancelled and refunded.", "success");
            } else {
                setMessage(
                    "Online refunds close 72 hours before arrival. Please contact The Barrens for help.",
                    "error"
                );
            }
        }
    }

    function loadReservation() {
        if (!config.managementApi || token.length < 32) {
            setMessage("This reservation link is invalid or incomplete.", "error");
            return;
        }
        fetch(config.managementApi, {
            headers: {
                Accept: "application/json",
                "X-Reservation-Token": token
            }
        }).then(function (response) {
            return response.json().then(function (data) {
                if (!response.ok) throw new Error(data.error || "Reservation could not be loaded.");
                return data;
            });
        }).then(function (data) {
            setMessage("Your private reservation details are below.");
            render(data.reservation);
        }).catch(function (error) {
            setMessage(error.message, "error");
        });
    }

    cancelButton.addEventListener("click", function () {
        if (!reservation || !window.confirm(
            "Cancel this reservation and request a full refund? This cannot be undone."
        )) return;
        cancelButton.disabled = true;
        setMessage("Submitting your full refund securely...");
        fetch(config.managementApi, {
            method: "POST",
            headers: { "Content-Type": "application/json", Accept: "application/json" },
            body: JSON.stringify({
                reservation_id: reservation.id,
                token: token,
                reason: cancellationReason.value
            })
        }).then(function (response) {
            return response.json().then(function (data) {
                if (!response.ok) throw new Error(data.error || "Refund could not be started.");
                return data;
            });
        }).then(function (data) {
            refundPanel.hidden = true;
            document.getElementById("manageStatus").textContent = "Refund processing";
            setMessage(data.message, "success");
        }).catch(function (error) {
            cancelButton.disabled = false;
            setMessage(error.message, "error");
        });
    });

    loadReservation();
}());
