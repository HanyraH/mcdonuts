const state = {
  menu: [],
  activeCategory: "Все",
  cart: {},
  token: localStorage.getItem("mc_token") || null,
  user: localStorage.getItem("mc_user") || null,
  authMode: "login",
};

const els = {
  categoryTabs: document.getElementById("category-tabs"),
  menuGrid: document.getElementById("menu-grid"),
  cartItems: document.getElementById("cart-items"),
  cartCount: document.getElementById("cart-count"),
  cartTotal: document.getElementById("cart-total"),
  checkoutBtn: document.getElementById("checkout-btn"),
  orderFeedback: document.getElementById("order-feedback"),
  cooksStatus: document.getElementById("cooks-status"),
  ordersList: document.getElementById("orders-list"),
  userBadge: document.getElementById("user-badge"),
  userName: document.getElementById("user-name"),
  openAuthBtn: document.getElementById("open-auth-btn"),
  logoutBtn: document.getElementById("logout-btn"),
  authModal: document.getElementById("auth-modal"),
  modalBackdrop: document.getElementById("modal-backdrop"),
  closeAuthBtn: document.getElementById("close-auth-btn"),
  authForm: document.getElementById("auth-form"),
  authLogin: document.getElementById("auth-login"),
  authPassword: document.getElementById("auth-password"),
  authError: document.getElementById("auth-error"),
  authSubmitBtn: document.getElementById("auth-submit-btn"),
  authTabs: document.querySelectorAll(".auth-tab"),
};

function updateAuthUI() {
  if (state.token && state.user) {
    els.userBadge.classList.remove("hidden");
    els.userName.textContent = state.user;
    els.openAuthBtn.classList.add("hidden");
  } else {
    els.userBadge.classList.add("hidden");
    els.userName.textContent = "";
    els.openAuthBtn.classList.remove("hidden");
  }
}

function openAuthModal(mode = "login") {
  state.authMode = mode;
  els.authTabs.forEach((tab) => {
    tab.classList.toggle("active", tab.dataset.mode === mode);
  });
  els.authSubmitBtn.textContent = mode === "login" ? "Войти" : "Зарегистрироваться";
  els.authError.classList.add("hidden");
  els.authModal.classList.remove("hidden");
  els.authLogin.focus();
}

function closeAuthModal() {
  els.authModal.classList.add("hidden");
}

async function fetchMenu() {
  const res = await fetch("/api/menu");
  const data = await res.json();
  state.menu = data.items || [];
  renderCategories();
  renderMenu();
}

function renderCategories() {
  const categories = ["Все", ...new Set(state.menu.map((item) => item.category))];
  els.categoryTabs.innerHTML = "";
  categories.forEach((cat) => {
    const btn = document.createElement("button");
    btn.className = `cat-btn ${state.activeCategory === cat ? "active" : ""}`;
    btn.textContent = cat;
    btn.addEventListener("click", () => {
      state.activeCategory = cat;
      renderCategories();
      renderMenu();
    });
    els.categoryTabs.appendChild(btn);
  });
}

function renderMenu() {
  const filtered =
    state.activeCategory === "Все"
      ? state.menu
      : state.menu.filter((item) => item.category === state.activeCategory);

  els.menuGrid.innerHTML = "";
  filtered.forEach((item) => {
    const card = document.createElement("div");
    card.className = "menu-card";
    card.innerHTML = `
      <div>
        <div class="menu-top">
          ${item.badge ? `<span class="menu-badge">${item.badge}</span>` : "<span></span>"}
        </div>
        <div class="menu-img-wrap">
          <img class="menu-img" src="${item.image}" alt="${item.name}" loading="lazy" />
        </div>
        <h3 class="menu-title">${item.name}</h3>
        <p class="menu-desc">${item.description}</p>
      </div>
      <div class="menu-bottom">
        <span class="menu-price">${item.price} ₽</span>
        <button class="btn btn-primary btn-sm" data-add="${item.id}">+ В корзину</button>
      </div>
    `;
    card.querySelector(`[data-add="${item.id}"]`).addEventListener("click", () => addToCart(item.id));
    els.menuGrid.appendChild(card);
  });
}

function addToCart(id) {
  state.cart[id] = (state.cart[id] || 0) + 1;
  renderCart();
}

function changeQty(id, delta) {
  const next = (state.cart[id] || 0) + delta;
  if (next <= 0) {
    delete state.cart[id];
  } else {
    state.cart[id] = next;
  }
  renderCart();
}

function renderCart() {
  const entries = Object.entries(state.cart);
  const totalCount = entries.reduce((sum, [, qty]) => sum + qty, 0);
  els.cartCount.textContent = totalCount;

  if (entries.length === 0) {
    els.cartItems.innerHTML = `<p class="empty-text">Корзина пока пуста</p>`;
    els.cartTotal.textContent = "0 ₽";
    els.checkoutBtn.disabled = true;
    return;
  }

  let total = 0;
  els.cartItems.innerHTML = "";
  entries.forEach(([id, qty]) => {
    const item = state.menu.find((m) => m.id === id);
    if (!item) return;
    total += item.price * qty;

    const row = document.createElement("div");
    row.className = "cart-row";
    row.innerHTML = `
      <div class="cart-row-info">
        <span class="cart-row-name">${item.name}</span>
        <span class="cart-row-price">${item.price * qty} ₽</span>
      </div>
      <div class="qty-controls">
        <button class="qty-btn" data-dec="${id}">−</button>
        <span>${qty}</span>
        <button class="qty-btn" data-inc="${id}">+</button>
      </div>
    `;
    row.querySelector(`[data-dec="${id}"]`).addEventListener("click", () => changeQty(id, -1));
    row.querySelector(`[data-inc="${id}"]`).addEventListener("click", () => changeQty(id, 1));
    els.cartItems.appendChild(row);
  });

  els.cartTotal.textContent = `${total} ₽`;
  els.checkoutBtn.disabled = false;
}

async function submitOrder() {
  if (!state.token) {
    openAuthModal("login");
    return;
  }

  const items = Object.entries(state.cart).map(([id, qty]) => ({ id, qty }));
  if (items.length === 0) return;

  els.checkoutBtn.disabled = true;
  try {
    const res = await fetch("/api/orders", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${state.token}`,
      },
      body: JSON.stringify({ items }),
    });

    if (res.status === 401) {
      localStorage.removeItem("mc_token");
      localStorage.removeItem("mc_user");
      state.token = null;
      state.user = null;
      updateAuthUI();
      openAuthModal("login");
      return;
    }

    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.detail || "Ошибка оформления заказа");
    }

    state.cart = {};
    renderCart();
    els.orderFeedback.textContent = `Заказ №${data.order.order_num} отправлен на кухню!`;
    els.orderFeedback.classList.remove("hidden");
    setTimeout(() => els.orderFeedback.classList.add("hidden"), 4000);
  } catch (err) {
    alert(err.message);
  } finally {
    els.checkoutBtn.disabled = Object.keys(state.cart).length === 0;
  }
}

function renderKitchenSnapshot(snapshot) {
  els.cooksStatus.innerHTML = "";
  (snapshot.cooks || []).forEach((cook) => {
    const card = document.createElement("div");
    card.className = `cook-card ${cook.order ? "busy" : ""}`;
    card.innerHTML = `
      <div class="cook-title">Повар №${cook.id}</div>
      <div class="cook-state">${
        cook.order ? `Готовит заказ №${cook.order.order_num}` : "Свободен"
      }</div>
    `;
    els.cooksStatus.appendChild(card);
  });

  const orders = snapshot.orders || [];
  if (orders.length === 0) {
    els.ordersList.innerHTML = `<p class="empty-text">Заказов пока нет</p>`;
    return;
  }

  els.ordersList.innerHTML = "";
  orders.forEach((order) => {
    const item = document.createElement("div");
    item.className = "order-item";
    item.innerHTML = `
      <div class="order-top">
        <span>Заказ №${order.order_num} • ${order.user}</span>
        <span class="status-badge status-${order.status}">${order.status_text}</span>
      </div>
      <div class="order-summary">${order.summary} — ${order.total} ₽</div>
    `;
    els.ordersList.appendChild(item);
  });
}

function connectWebSocket() {
  const proto = location.protocol === "https:" ? "wss:" : "ws:";
  const ws = new WebSocket(`${proto}//${location.host}/ws/orders`);
  ws.onmessage = (event) => {
    const snapshot = JSON.parse(event.data);
    renderKitchenSnapshot(snapshot);
  };
  ws.onclose = () => {
    setTimeout(connectWebSocket, 2000);
  };
}

els.openAuthBtn.addEventListener("click", () => openAuthModal("login"));
els.closeAuthBtn.addEventListener("click", closeAuthModal);
els.modalBackdrop.addEventListener("click", closeAuthModal);

els.authTabs.forEach((tab) => {
  tab.addEventListener("click", () => openAuthModal(tab.dataset.mode));
});

els.authForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  els.authError.classList.add("hidden");
  const endpoint = state.authMode === "login" ? "/api/login" : "/api/register";

  try {
    const res = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        login: els.authLogin.value.trim(),
        password: els.authPassword.value,
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.detail || "Ошибка авторизации");
    }
    state.token = data.token;
    state.user = data.login;
    localStorage.setItem("mc_token", data.token);
    localStorage.setItem("mc_user", data.login);
    updateAuthUI();
    closeAuthModal();
    els.authForm.reset();
  } catch (err) {
    els.authError.textContent = err.message;
    els.authError.classList.remove("hidden");
  }
});

els.logoutBtn.addEventListener("click", async () => {
  if (state.token) {
    await fetch("/api/logout", {
      method: "POST",
      headers: { Authorization: `Bearer ${state.token}` },
    }).catch(() => {});
  }
  state.token = null;
  state.user = null;
  localStorage.removeItem("mc_token");
  localStorage.removeItem("mc_user");
  updateAuthUI();
});

els.checkoutBtn.addEventListener("click", submitOrder);

updateAuthUI();
fetchMenu();
connectWebSocket();
