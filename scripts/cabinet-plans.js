/* Cabinet plan block: one row per plan from `GET /subscription/{id}`.plans[].
 *
 * The row's button never guesses a price or a product. It asks the api —
 * `POST /subscription/{id}/buy` — which answers two questions: may this plan be
 * sold right now (503 `no_live_shard` / `plan_not_configured`, rendered as a
 * human sentence) and what the exact payment-gw call looks like
 * (`payment.routes` + `payment.body`). The price stays in the gateway's
 * `[[app.plans]]`; the cabinet only forwards that body.
 *
 * Super Duper (lite) is sold by traffic package: the row carries a small
 * picker (1/5/10/50 GB, the packages of the `/pay` key catalog), the chosen
 * `traffic_gib` rides into `/buy` and from there into the gateway body — the
 * gateway prices exactly that package and its webhook fulfils the purchase
 * through `POST /subscription/{id}/plan`. The day-based renewal path
 * (no `plan` field) is untouched.
 */
(function () {
  "use strict";

  var PLAN_GATEWAY_READY = true;

  /* Traffic packages sold for Super Duper: the same ladder as the `/pay` key
   * catalog. The gateway prices each of them from its
   * `[[app.plans]] kind = "lite"` rows — a package missing there is refused at
   * checkout, so this list and the gateway config must move together.
   * 300/500 GB were retired: at 567/667 ₽ they cost less than two months of
   * unlimited, which cannibalised the subscription.
   * The price is never shown here — the gateway owns it. */
  var LITE_PACKAGES = [1, 5, 15, 50, 100];

  var LANG =
    (document.documentElement.lang || "ru").toLowerCase().indexOf("en") === 0
      ? "en"
      : "ru";

  var T = {
    ru: {
      title: "Тарифы",
      activeUntil: "активен до",
      activePill: "активен",
      notConnected: "не подключён",
      comingSoon: "Скоро будет доступен",
      traffic: "Трафик",
      unlimited: "без лимита",
      addMore: "Докупить",
      buy: "Купить Super Duper",
      buyStandard: "Купить",
      connect: "Подключить",
      soon: "Скоро",
      soonNote: "Оплата этого тарифа ещё не подключена — скоро.",
      noServersLite: "Super Duper скоро появится — идёт подготовка серверов",
      noServers:
        "Сейчас нет свободных серверов для этого тарифа. Попробуйте позже.",
      notSold: "Этот тариф сейчас не продаётся",
      renewHint: "Продление Standard откроется в окне оплаты",
      creating: "Создаём платёж…",
      failed: "Не удалось начать оплату",
      sbp: "СБП",
      package: "Пакет",
      gbShort: "ГБ",
      refLabel: "Тебя пригласил друг? Вставь его код",
      refPlaceholder: "Код друга (необязательно)",
      refOk: "Код принят: после оплаты ты и друг получите по 5 ГБ Super Duper.",
      refInvalid:
        "Код не подходит: его нет, он просрочен или у друга триальная подписка.",
      liteTitle: "Super Duper — трафик",
      liteSubtitle:
        "Выберите пакет трафика. Оплата картой, СБП или криптой.",
      liteNow: "Сейчас",
      liteNotConnected: "не подключён",
      litePay: "Оплатить",
      litePayWait: "Создаём платёж…",
      liteClose: "Закрыть",
      premiumTitle: "Премиум",
      premiumNote:
        "Выделенный сервер на нашей стороне: срок и протоколы не зависят от тарифа Standard.",
      premiumPreparing: "Слот готовится",
      premiumNoTerm: "срок не указан — напишите в поддержку",
      premiumExpired: "слот истёк",
      premiumOnline: "онлайн",
      premiumOffline: "оффлайн",
      premiumProvisioning: "настраивается",
      daysLeft: function (n) {
        var a = Math.abs(n), m10 = a % 10, m100 = a % 100;
        if (m10 === 1 && m100 !== 11) return "остался " + n + " день";
        if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14))
          return "осталось " + n + " дня";
        return "осталось " + n + " дней";
      },
      units: ["Б", "КБ", "МБ", "ГБ", "ТБ"],
      locale: "ru-RU",
    },
    en: {
      title: "Plans",
      activeUntil: "active until",
      activePill: "active",
      notConnected: "not connected",
      comingSoon: "Coming soon",
      liteByVolume: "Покупается объёмом трафика",
      traffic: "Traffic",
      unlimited: "unlimited",
      addMore: "Add more",
      buy: "Buy Super Duper",
      buyStandard: "Buy",
      connect: "Connect",
      soon: "Soon",
      soonNote: "Checkout for this plan is not live yet — soon.",
      noServersLite: "Super Duper is coming soon — servers are being prepared",
      liteByVolume: "Sold by traffic volume",
      noServers: "No free servers for this plan right now. Try again later.",
      notSold: "This plan is not on sale right now",
      renewHint: "Standard renewal opens in the payment dialog",
      creating: "Creating payment…",
      failed: "Could not start the payment",
      sbp: "SBP",
      package: "Package",
      gbShort: "GB",
      refLabel: "Invited by a friend? Enter their code",
      refPlaceholder: "Friend's code (optional)",
      refOk: "Code accepted: after payment you and your friend get 5 GB Super Duper each.",
      refInvalid:
        "This code does not work: not found, expired, or the friend's subscription is a trial.",
      liteTitle: "Super Duper — traffic",
      liteSubtitle: "Pick a traffic package. Pay by card, SBP or crypto.",
      liteNow: "Now",
      liteNotConnected: "not connected",
      litePay: "Pay",
      litePayWait: "Creating payment…",
      liteClose: "Close",
      premiumTitle: "Premium",
      premiumNote:
        "A dedicated server on our side: its term and protocols are independent of the Standard plan.",
      premiumPreparing: "Slot is being prepared",
      premiumNoTerm: "no term set — contact support",
      premiumExpired: "slot expired",
      premiumOnline: "online",
      premiumOffline: "offline",
      premiumProvisioning: "provisioning",
      daysLeft: function (n) {
        return n === 1 ? "1 day left" : n + " days left";
      },
      units: ["B", "KB", "MB", "GB", "TB"],
      locale: "en-GB",
    },
  }[LANG];

  var lastState = null;

  function el(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    return node;
  }

  function apiBase() {
    try {
      if (typeof API_BASE !== "undefined") return API_BASE;
    } catch (e) {}
    return window.location.hostname.endsWith(".onion")
      ? window.location.origin + "/api"
      : "https://api.frkn.org";
  }

  function paymentBase() {
    try {
      if (typeof PAYMENT_API_BASE !== "undefined") return PAYMENT_API_BASE;
    } catch (e) {}
    return apiBase();
  }

  function fmtBytes(bytes) {
    var value = Number(bytes) || 0;
    if (value <= 0) return "0 " + T.units[3];
    var i = 0;
    while (value >= 1024 && i < T.units.length - 1) {
      value /= 1024;
      i++;
    }
    var shown = i === 0 || value >= 10 ? Math.round(value) : value.toFixed(1);
    return shown + " " + T.units[i];
  }

  /* Super Duper is bought by traffic volume, and volume + price belong in a
   * dialog, not on the plan row: a price list sitting in the list makes the
   * cabinet read like a checkout, and the row is a plan list. The dialog borrows
   * the `.renew-modal` classes of the Standard renewal dialog so the two look
   * like one product. Prices come from the gateway catalogue through
   * `plans.js` (`litePlan(gb)` + `money`), so a reprice needs no change here. */

  var liteGb = 5; // 5 GB — the everyday middle

  function litePrice(gib) {
    var plans = window.FRKNPlans;
    var entry = plans && plans.litePlan ? plans.litePlan(gib) : null;
    if (entry && entry.price != null && plans.money) return plans.money(entry.price);
    return null;
  }

  /* Styles for the package grid. They live here, not in the page CSS, because
   * the dialog is built by this script for both languages — duplicating the
   * block in subscription/index.html and en/subscription/index.html would drift
   * apart on the first edit. */
  function ensureLiteStyle() {
    if (document.getElementById("lite-modal-style")) return;
    var style = document.createElement("style");
    style.id = "lite-modal-style";
    style.textContent =
      // Five packages must sit in one row on a desktop dialog: at 84px minimum
      // the widest of them (100 GB · 750 ₽) still fits without wrapping.
      ".lite-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(84px,1fr));gap:8px;margin:16px 0}" +
      ".lite-pack{padding:13px 6px;border-radius:12px;border:1px solid var(--border);background:rgba(255,255,255,.03);color:var(--text);font:inherit;font-size:13px;text-align:center;cursor:pointer;transition:all .15s ease}" +
      ".lite-pack:hover{border-color:#5b7cfa}" +
      ".lite-pack.active{border-color:#5b7cfa;background:rgba(91,124,250,.16);color:#fff;font-weight:700}" +
      ".lite-now{font-size:13px;color:var(--muted);margin-bottom:2px}" +
      ".lite-ref{margin-top:10px;display:flex;flex-direction:column;gap:5px}" +
      ".lite-ref label{font-size:12px;color:var(--muted)}" +
      ".lite-ref input{padding:10px;border-radius:10px;border:1px solid var(--border);background:rgba(255,255,255,.03);color:var(--text);font:inherit;font-size:13px;outline:none}" +
      ".lite-ref-hint{font-size:12px;min-height:14px}";
    document.head.appendChild(style);
  }

  function closeLiteDialog() {
    var node = document.getElementById("lite-modal");
    if (node) node.remove();
  }

  /* ctx: { plan, subId, note, reasonEl } — note/reasonEl are where a refusal is
   * written, same place the row would have put it. */
  function openLiteDialog(ctx) {
    closeLiteDialog();
    ensureLiteStyle();

    var wrap = el("div", "renew-modal");
    wrap.id = "lite-modal";
    var content = el("div", "renew-modal-content");
    content.style.maxWidth = "520px";

    var close = el("button", "renew-modal-close", "\u00d7");
    close.type = "button";
    close.setAttribute("aria-label", T.liteClose);

    var title = el("h2", "renew-modal-title", T.liteTitle);
    var sub = el("p", "renew-modal-subtitle", T.liteSubtitle);

    // What the account holds right now: the reason to buy more, or the honest
    // "nothing yet" instead of a zero traffic bar.
    var now = el("div", "lite-now");
    now.textContent =
      T.liteNow +
      ": " +
      (ctx.plan.active
        ? fmtBytes(ctx.plan.traffic_used) +
          " / " +
          (ctx.plan.traffic_limit == null
            ? T.unlimited
            : fmtBytes(ctx.plan.traffic_limit))
        : T.liteNotConnected);

    var grid = el("div", "lite-grid");
    var payBtn = el("button", "action-btn primary", T.litePay);
    payBtn.type = "button";
    payBtn.style.width = "100%";
    var error = el("div", "renew-error");

    var buttons = {};
    function paintPrices() {
      LITE_PACKAGES.forEach(function (gib) {
        var b = buttons[gib];
        if (!b) return;
        var price = litePrice(gib);
        b.textContent = gib + " " + T.gbShort + (price ? " \u00b7 " + price : "");
      });
      var price = litePrice(liteGb);
      payBtn.textContent = price ? T.litePay + " " + price : T.litePay;
    }
    function pick(gib) {
      liteGb = gib;
      LITE_PACKAGES.forEach(function (g) {
        if (buttons[g]) buttons[g].classList.toggle("active", g === gib);
      });
      paintPrices();
    }

    LITE_PACKAGES.forEach(function (gib) {
      var b = el("button", "lite-pack", gib + " " + T.gbShort);
      b.type = "button";
      b.addEventListener("click", function () {
        pick(gib);
      });
      buttons[gib] = b;
      grid.appendChild(b);
    });

    content.appendChild(close);
    content.appendChild(title);
    content.appendChild(sub);
    content.appendChild(now);
    content.appendChild(grid);

    // Most Super Duper sales are top-ups by a Standard customer, so the invite
    // code has to be as reachable here as it is in the renewal dialog.
    var refWrap = el("div", "lite-ref");
    var refLabel = el("label", "", T.refLabel);
    refLabel.setAttribute("for", "liteRefCode");
    var refInput = el("input", "");
    refInput.type = "text";
    refInput.id = "liteRefCode";
    refInput.autocomplete = "off";
    refInput.placeholder = T.refPlaceholder;
    var refHint = el("div", "lite-ref-hint");
    refWrap.appendChild(refLabel);
    refWrap.appendChild(refInput);
    refWrap.appendChild(refHint);
    content.appendChild(refWrap);

    content.appendChild(payBtn);
    content.appendChild(error);
    wrap.appendChild(content);

    function dismiss() {
      closeLiteDialog();
      document.removeEventListener("keydown", onKey);
    }
    function onKey(e) {
      if (e.key === "Escape") dismiss();
    }
    close.addEventListener("click", dismiss);
    wrap.addEventListener("click", function (e) {
      if (e.target === wrap) dismiss();
    });
    document.addEventListener("keydown", onKey);

    payBtn.addEventListener("click", function () {
      if (payBtn.disabled) return;
      var code = (refInput.value || "").trim();
      if (code) {
        checkLiteRef(refInput, refHint).then(function (ok) {
          if (!ok) {
            error.textContent = T.refInvalid;
            return;
          }
          startPurchase(ctx.plan, payBtn, error, ctx.subId, liteGb, ctx.reasonEl, code);
        });
        return;
      }
      startPurchase(ctx.plan, payBtn, error, ctx.subId, liteGb, ctx.reasonEl);
    });

    document.body.appendChild(wrap);
    pick(liteGb);
    // The catalogue may still be in flight: repaint when it lands.
    if (window.FRKNPlans && window.FRKNPlans.ready) {
      window.FRKNPlans.ready.then(paintPrices);
    }
    close.focus();
  }

  function fmtDate(iso) {
    var date = new Date(iso);
    if (isNaN(date.getTime())) return "";
    return date.toLocaleDateString(T.locale, {
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
    });
  }

  function planIcon(plan) {
    var wrap = el("div", "plan-icon");
    var svg =
      plan === "lite"
        ? // bolt — Super Duper buys traffic bursts
          '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M13 2 4 14h6l-1 8 9-12h-6l1-8z"/></svg>'
        : // shield — Standard is the everyday plan
          '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l7 3v6c0 4.4-3 7.6-7 9-4-1.4-7-4.6-7-9V6l7-3z"/></svg>';
    wrap.innerHTML = svg;
    return wrap;
  }

  // Standard: active -> «Докупить» (the renewal dialog with key activation,
  // promo code and duration); not active -> «Купить» (straight to checkout).
  function buttonLabel(plan) {
    if (plan.plan === "lite") return plan.active ? T.addMore : T.buy;
    return plan.active ? T.addMore : T.buyStandard;
  }

  /* Why the button cannot be pressed right now, or "" when it can. */
  function blockReason(plan) {
    if (!plan.purchasable) {
      return plan.plan === "lite" ? T.noServersLite : T.notSold;
    }
    if (!PLAN_GATEWAY_READY && plan.plan !== "standard") return T.soon;
    return "";
  }

  function trafficLine(plan) {
    if (plan.traffic_limit == null) {
      return plan.active ? T.traffic + ": " + T.unlimited : "";
    }
    var line =
      T.traffic +
      ": " +
      fmtBytes(plan.traffic_used) +
      " / " +
      fmtBytes(plan.traffic_limit);
    return line;
  }

  function row(plan, subId) {
    var root = el("div", "plan-row");
    root.setAttribute("data-plan", plan.plan || "");

    // Why this plan cannot be bought right now: shown as part of the plan
    // description, not as a floating note, so the row reads top to bottom.
    var reason = blockReason(plan);

    root.appendChild(planIcon(plan.plan));

    var body = el("div", "plan-body");
    var titleRow = el("div", "plan-title-row");
    titleRow.appendChild(el("span", "plan-title", plan.title || plan.plan));
    if (plan.active) {
      titleRow.appendChild(el("span", "plan-pill", T.activePill));
    }
    body.appendChild(titleRow);

    // Super Duper is on sale: «Coming soon» was left over from the days when the
    // shard had no nodes, and it made a working Buy button look dead. A lite plan
    // that is not connected says it is bought by volume instead — that is what
    // the row actually offers.
    var isLitePlan = String(plan.plan || "").toLowerCase() === "lite"
      || String(plan.plan || "").toLowerCase() === "super-duper";
    // A volume pack has no term: it works until the traffic runs out, so there
    // is no date to print. `new Date(null)` used to render «01.01.1970» here.
    // The pill already says «активен», and the bar below shows what is left.
    var hasTerm = isLitePlan
      ? !!plan.expires_at && !isNaN(new Date(plan.expires_at).getTime())
      : true;
    var statusText = !plan.active
      ? (isLitePlan ? T.liteByVolume : T.notConnected)
      : hasTerm
        ? T.activeUntil + " " + fmtDate(plan.expires_at)
        : "";
    if (statusText) {
      body.appendChild(el("div", "plan-status", statusText));
    }

    var traffic = trafficLine(plan);
    if (traffic) {
      var trafficRow = el("div", "plan-traffic", traffic);
      if (plan.traffic_limit != null && plan.traffic_limit > 0) {
        var bar = el("div", "plan-bar");
        var fill = el("div", "plan-bar-fill");
        var pct = Math.min(
          100,
          Math.max(0, (Number(plan.traffic_used) / plan.traffic_limit) * 100),
        );
        fill.style.width = pct.toFixed(1) + "%";
        bar.appendChild(fill);
        trafficRow.appendChild(bar);
      }
      body.appendChild(trafficRow);
    }

    var reasonEl = null;
    if (reason) {
      reasonEl = el("div", "plan-reason", reason);
      body.appendChild(reasonEl);
    }

    var note = el("div", "plan-note");
    body.appendChild(note);
    root.appendChild(body);

    var actions = el("div", "plan-actions");

    var btn = el("button", "plan-buy-btn");
    btn.type = "button";
    btn.textContent = buttonLabel(plan);

    if (reason) {
      btn.disabled = true;
      btn.setAttribute("title", reason);
      btn.setAttribute("aria-disabled", "true");
    }

    btn.addEventListener("click", function () {
      if (btn.disabled) return;
      // An active Standard is topped up through the renewal dialog: it holds the
      // key activation, the promo code and the duration picker. `POST /buy`
      // would jump straight to the gateway and lose all three.
      if (plan.plan === "standard" && plan.active) {
        openRenewDialog();
        return;
      }
      // Super Duper opens its own dialog instead of jumping to the gateway from
      // the row: the buyer sees the packages and the price before any money
      // moves, the same way Standard renewal works.
      if (plan.plan === "lite") {
        openLiteDialog({ plan: plan, subId: subId, note: note, reasonEl: reasonEl });
        return;
      }
      startPurchase(plan, btn, note, subId, 0, reasonEl);
    });
    actions.appendChild(btn);

    // Only Platega is offered in the cabinet: the second provider (SBP/planta)
    // stays in payment.routes but is not shown to users.

    root.appendChild(actions);

    return root;
  }

  function refusalMessage(payload, plan) {
    var inner = payload && payload.response ? payload.response : payload || {};
    var code = inner.error;
    if (code === "no_live_shard") {
      return plan.plan === "lite" ? T.noServersLite : T.noServers;
    }
    if (code === "plan_not_configured") return T.notSold;
    return T.failed;
  }

  function newTraceId() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, function (c) {
      var r = (Math.random() * 16) | 0;
      var v = c === "x" ? r : (r & 3) | 8;
      return v.toString(16);
    });
  }

  async function pollPlanta(txid) {
    var MAX_ATTEMPTS = 20;
    for (var attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
      if (attempt > 0) {
        await new Promise(function (resolve) {
          setTimeout(resolve, 3000);
        });
      }
      var res = await fetch(paymentBase() + "/payment/check/" + txid);
      var data = await res.json().catch(function () {
        return {};
      });
      if (data.paymentUrl) return data.paymentUrl;
      if (data.status === "failed" || data.status === "cancelled") {
        throw new Error(T.failed);
      }
    }
    throw new Error(T.failed);
  }

  /* Starts the gateway payment from the api's `payment` description — the body
   * is forwarded verbatim, so no price or product is ever built here. */
  async function pay(payment, provider) {
    var route = payment.routes && payment.routes[provider];
    if (!route) throw new Error(T.failed);
    var res = await fetch(paymentBase() + route, {
      method: payment.method || "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Trace-Id": newTraceId(),
      },
      body: JSON.stringify(payment.body || {}),
    });
    var data = await res.json().catch(function () {
      return {};
    });
    if (!res.ok) throw new Error(data.error || T.failed);

    if (data.transactionId) {
      try {
        localStorage.setItem("frkn_last_transaction_id", data.transactionId);
      } catch (e) {}
    }
    if (payment.body && payment.body.subscription_id) {
      try {
        localStorage.setItem(
          "frkn_last_subscription_id",
          payment.body.subscription_id,
        );
      } catch (e) {}
    }

    if (provider === "planta") {
      if (!data.transactionId) throw new Error(T.failed);
      if (data.paymentUrl) {
        window.location.href = data.paymentUrl;
        return;
      }
      window.location.href = await pollPlanta(data.transactionId);
      return;
    }
    if (data.status === "PENDING" && data.url) {
      window.location.href = data.url;
      return;
    }
    throw new Error(T.failed);
  }

  /* Same verdict the api gave at checkout: a code that belongs to a trial or
   * an expired subscription earns nothing, and paying while believing the
   * opposite is worse than a red field. */
  function checkLiteRef(input, hint) {
    var code = (input.value || "").trim();
    if (!code) return Promise.resolve(true);
    return fetch(apiBase() + "/check/ref_code?code=" + encodeURIComponent(code))
      .then(function (r) {
        return r.ok ? r.json() : {};
      })
      .then(function (data) {
        var ok = data && data.valid === true;
        input.style.borderColor = ok ? "#22c55e" : "#ff4444";
        hint.textContent = ok ? T.refOk : T.refInvalid;
        hint.style.color = ok ? "#22c55e" : "#ff4444";
        return ok;
      })
      .catch(function () {
        return true;
      });
  }

  function openRenewDialog() {
    var renew = document.getElementById("renew-modal");
    if (renew) renew.classList.remove("hidden");
  }

  /* `gib` is the Super Duper package the dialog picked; 0 for every other plan.
   * The gateway prices that package from its own catalogue, so the charge always
   * matches the button the buyer pressed. */
  async function startPurchase(plan, btn, note, subId, gib, reasonEl, refCode) {
    note.textContent = "";
    var label = btn.textContent;
    var refused = false;
    btn.disabled = true;
    btn.textContent = T.creating;
    try {
      var buyBody = { plan: plan.plan };
      if (plan.plan === "lite") {
        if (!(gib > 0)) {
          note.textContent = T.failed;
          refused = true;
          return;
        }
        buyBody.traffic_gib = gib;
      }
      var res = await fetch(apiBase() + "/subscription/" + subId + "/buy", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(buyBody),
      });
      var payload = await res.json().catch(function () {
        return {};
      });
      if (!res.ok) {
        var message = refusalMessage(payload, plan);
        // The row already explains the same thing when the plan was listed as
        // unsellable: replace that reason instead of printing it twice.
        if (reasonEl && reasonEl.parentNode) {
          reasonEl.textContent = message;
        } else {
          note.textContent = message;
        }
        refused = true;
        return;
      }
      var body = payload.response || payload;
      var payment = body && body.payment;
      if (!PLAN_GATEWAY_READY || !payment || !payment.routes) {
        // The api can place the buyer; the gateway cannot take `plan` yet.
        if (plan.plan === "standard") {
          openRenewDialog();
        } else {
          note.textContent = T.soonNote;
        }
        return;
      }
      // The friend's code rides in the gateway body: the bonus belongs to the
      // payment, so it can only be attached here, not stored earlier.
      if (refCode) {
        payment.body = payment.body || {};
        payment.body.refCode = refCode;
      }
      await pay(payment, "platega");
    } catch (e) {
      note.textContent = e && e.message ? e.message : T.failed;
    } finally {
      if (btn.isConnected) {
        btn.textContent = label;
        // A 503 means the plan stopped being sellable since the page loaded:
        // keep the button down instead of inviting a retry that must fail.
        btn.disabled = refused;
      }
    }
  }

  /* A premium slot is sold like a plan, so it is drawn as one more row of the
   * plans list — same icon tile, title, pill and status line — instead of a
   * card of its own. Data comes from `scope` of GET /subscription/{id}:
   * `kind/env/protos/premium_until/nodes`. No emoji: the site uses stroke SVG
   * icons everywhere, so the slot gets a star in the same style. */
  var PREMIUM_PROTO_NAMES = {
    AmneziaPeer: "AmneziaWG",
    AmneziaWg: "AmneziaWG",
    AmneziaWgMobile: "AmneziaWG Mobile",
    Wireguard: "WireGuard",
    Hysteria2: "Hysteria2",
    VlessXhttpCdn: "VLESS",
    VlessTcpReality: "VLESS Reality",
    VlessGrpcReality: "VLESS gRPC",
    VlessXhttpReality: "VLESS XHTTP",
    Vmess: "VMess",
    Mtproto: "MTProto",
  };

  function premiumIcon() {
    var wrap = el("div", "plan-icon");
    wrap.innerHTML =
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" ' +
      'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
      '<path d="M12 3.2l2.5 5.4 5.9.8-4.3 4.1 1.1 5.9-5.2-2.9-5.2 2.9 1.1-5.9L3.6 9.4l5.9-.8L12 3.2z"/>' +
      "</svg>";
    return wrap;
  }

  function premiumRow(scope) {
    var t = T; // T is already resolved for the page language
    var root = el("div", "plan-row plan-row-premium");
    root.setAttribute("data-plan", "premium");

    root.appendChild(premiumIcon());

    var nodes = Array.isArray(scope.nodes) ? scope.nodes : [];
    var node = nodes[0] || null;
    var online = nodes.some(function (n) {
      return String(n && n.status).toLowerCase() === "online";
    });

    var body = el("div", "plan-body");
    var titleRow = el("div", "plan-title-row");
    titleRow.appendChild(el("span", "plan-title", t.premiumTitle));
    titleRow.appendChild(
      el(
        "span",
        "plan-pill" + (online ? "" : " plan-pill-muted"),
        !nodes.length
          ? t.premiumProvisioning
          : online
            ? t.premiumOnline
            : t.premiumOffline,
      ),
    );
    body.appendChild(titleRow);

    var until = scope.premium_until ? new Date(scope.premium_until) : null;
    var days = until ? Math.ceil((until.getTime() - Date.now()) / 86400000) : null;
    var statusText;
    if (!until || isNaN(until.getTime())) {
      statusText = t.premiumNoTerm;
    } else if (days < 0) {
      statusText = t.premiumExpired + " " + fmtDate(scope.premium_until);
    } else {
      statusText =
        t.activeUntil + " " + fmtDate(scope.premium_until) + " · " + t.daysLeft(days);
    }
    var statusEl = el("div", "plan-status", statusText);
    if (until && !isNaN(until.getTime()) && days < 0) {
      statusEl.classList.add("plan-status-expired");
    }
    body.appendChild(statusEl);

    // What the slot serves and where: one line, same slot as a plan's traffic
    // line, so the row keeps a single vertical rhythm.
    var detail = [];
    if (node) {
      detail.push(String(node.address || "").split("/")[0]);
      if (node.country) detail.push(node.country);
    }
    if (Array.isArray(scope.protos) && scope.protos.length) {
      detail.push(
        scope.protos
          .map(function (tag) {
            return PREMIUM_PROTO_NAMES[tag] || tag;
          })
          .join(" · "),
      );
    }
    if (detail.length) {
      body.appendChild(el("div", "plan-traffic", detail.join(" · ")));
    }

    body.appendChild(el("div", "plan-note", t.premiumNote));
    root.appendChild(body);

    return root;
  }

  function render(data, subId) {
    var card = document.getElementById("plans-card");
    var list = document.getElementById("plans-list");
    if (!card || !list) return;

    var plans =
      data && Array.isArray(data.plans) ? data.plans.filter(Boolean) : [];
    if (!plans.length) {
      card.classList.add("hidden");
      return;
    }

    var heading = card.querySelector(".card-header h2");
    if (heading) heading.textContent = T.title;

    plans.sort(function (a, b) {
      return (a.plan === "standard" ? 0 : 1) - (b.plan === "standard" ? 0 : 1);
    });

    lastState = { subId: subId };
    list.innerHTML = "";
    plans.forEach(function (plan) {
      list.appendChild(row(plan, subId));
    });
    // The premium slot comes from its own field: `scope_env` holds a single env,
    // so an account that runs an own node *and* rents a slot used to lose the
    // slot here. Older backends only send `scope`, hence the fallback.
    var slot =
      (data && data.premium) ||
      (data && data.scope && data.scope.kind === "premium" ? data.scope : null);
    if (slot) {
      list.appendChild(premiumRow(slot));
    }
    card.classList.remove("hidden");
  }

  /* Re-reads the cabinet state — used when the browser restores the page after
   * the redirect back from the payment provider, so a plan just bought shows up
   * as active without the user reloading by hand. */
  async function refresh() {
    if (!lastState || !lastState.subId) return;
    try {
      var res = await fetch(apiBase() + "/subscription/" + lastState.subId);
      if (!res.ok) return;
      render(await res.json(), lastState.subId);
    } catch (e) {}
  }

  window.addEventListener("pageshow", function (event) {
    if (event.persisted) refresh();
  });

  window.frknCabinetPlans = { render: render, refresh: refresh };
})();
