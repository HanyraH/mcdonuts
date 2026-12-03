const { useState, useEffect, useMemo } = React;

function DonutLogo() {
  return (
    <svg viewBox="0 0 64 64" width="38" height="38" aria-label="McDonuts">
      <defs>
        <mask id="donut-bite">
          <rect width="64" height="64" fill="#FFFFFF" />
          <circle cx="51" cy="14" r="9" fill="#000000" />
          <circle cx="44" cy="9" r="6" fill="#000000" />
          <circle cx="56" cy="22" r="6" fill="#000000" />
          <circle cx="32" cy="32" r="9" fill="#000000" />
        </mask>
      </defs>
      <g mask="url(#donut-bite)">
        <circle cx="32" cy="32" r="27" fill="#FFC72C" />
        <circle cx="32" cy="32" r="21" fill="#78350F" />
        <circle cx="20" cy="20" r="2.2" fill="#FFC72C" />
        <circle cx="36" cy="15" r="2.2" fill="#FDE68A" />
        <circle cx="45" cy="40" r="2.2" fill="#FFC72C" />
        <circle cx="19" cy="41" r="2.2" fill="#FDE68A" />
      </g>
    </svg>
  );
}

function App() {
  const [menu, setMenu] = useState([]);
  const [activeCategory, setActiveCategory] = useState("Все");
  const [searchQuery, setSearchQuery] = useState("");
  const [mobileCatsOpen, setMobileCatsOpen] = useState(false);
  const [cart, setCart] = useState({});
  const [token, setToken] = useState(() => localStorage.getItem("mc_token"));
  const [user, setUser] = useState(() => localStorage.getItem("mc_user"));
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [authMode, setAuthMode] = useState("login");
  const [authLogin, setAuthLogin] = useState("");
  const [authPassword, setAuthPassword] = useState("");
  const [authError, setAuthError] = useState("");
  const [orderFeedback, setOrderFeedback] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [kitchen, setKitchen] = useState({ orders: [] });
  const [queueTab, setQueueTab] = useState("active");

  useEffect(() => {
    fetch("/api/menu")
      .then((res) => res.json())
      .then((data) => setMenu(data.items || []))
      .catch(() => {});
  }, []);

  useEffect(() => {
    let ws;
    let timer;
    const connect = () => {
      const proto = location.protocol === "https:" ? "wss:" : "ws:";
      ws = new WebSocket(`${proto}//${location.host}/ws/orders`);
      ws.onmessage = (event) => {
        setKitchen(JSON.parse(event.data));
      };
      ws.onclose = () => {
        timer = setTimeout(connect, 2000);
      };
    };
    connect();
    return () => {
      clearTimeout(timer);
      if (ws) ws.close();
    };
  }, []);

  const categories = useMemo(() => {
    const map = new Map();
    menu.forEach((item) => {
      if (!map.has(item.category)) {
        map.set(item.category, item.image);
      }
    });
    const firstImg = menu[0]?.image || "";
    return [
      { name: "Все", image: firstImg },
      ...Array.from(map.entries()).map(([name, image]) => ({ name, image })),
    ];
  }, [menu]);

  const filteredMenu = useMemo(() => {
    const seen = new Set();
    return menu.filter((item) => {
      const matchesCat = activeCategory === "Все" || item.category === activeCategory;
      const matchesQuery =
        !searchQuery.trim() ||
        item.name.toLowerCase().includes(searchQuery.trim().toLowerCase());
      if (!matchesCat || !matchesQuery) return false;
      if (activeCategory === "Все") {
        if (seen.has(item.name)) return false;
        seen.add(item.name);
      }
      return true;
    });
  }, [menu, activeCategory, searchQuery]);

  const cartEntries = useMemo(() => Object.entries(cart), [cart]);
  const cartCount = useMemo(
    () => cartEntries.reduce((sum, [, qty]) => sum + qty, 0),
    [cartEntries]
  );
  const cartTotal = useMemo(() => {
    return cartEntries.reduce((sum, [id, qty]) => {
      const item = menu.find((m) => m.id === id);
      return sum + (item ? item.price * qty : 0);
    }, 0);
  }, [cartEntries, menu]);

  const addToCart = (id) => {
    setCart((prev) => ({ ...prev, [id]: (prev[id] || 0) + 1 }));
  };

  const changeQty = (id, delta) => {
    setCart((prev) => {
      const next = (prev[id] || 0) + delta;
      if (next <= 0) {
        const copy = { ...prev };
        delete copy[id];
        return copy;
      }
      return { ...prev, [id]: next };
    });
  };

  const openAuth = (mode = "login") => {
    setAuthMode(mode);
    setAuthError("");
    setAuthModalOpen(true);
  };

  const handleAuthSubmit = async (e) => {
    e.preventDefault();
    setAuthError("");
    const endpoint = authMode === "login" ? "/api/login" : "/api/register";
    try {
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          login: authLogin.trim(),
          password: authPassword,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.detail || "Ошибка авторизации");
      }
      localStorage.setItem("mc_token", data.token);
      localStorage.setItem("mc_user", data.login);
      setToken(data.token);
      setUser(data.login);
      setAuthModalOpen(false);
      setAuthLogin("");
      setAuthPassword("");
    } catch (err) {
      setAuthError(err.message);
    }
  };

  const handleLogout = async () => {
    if (token) {
      await fetch("/api/logout", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      }).catch(() => {});
    }
    localStorage.removeItem("mc_token");
    localStorage.removeItem("mc_user");
    setToken(null);
    setUser(null);
  };

  const submitOrder = async () => {
    if (!token) {
      openAuth("login");
      return;
    }
    const items = cartEntries.map(([id, qty]) => ({ id, qty }));
    if (items.length === 0) return;

    setSubmitting(true);
    try {
      const res = await fetch("/api/orders", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ items }),
      });

      if (res.status === 401) {
        localStorage.removeItem("mc_token");
        localStorage.removeItem("mc_user");
        setToken(null);
        setUser(null);
        openAuth("login");
        return;
      }

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.detail || "Ошибка оформления заказа");
      }

      setCart({});
      setOrderFeedback(`Заказ №${data.order.order_num} отправлен на кухню!`);
      setTimeout(() => setOrderFeedback(""), 4000);
    } catch (err) {
      alert(err.message);
    } finally {
      setSubmitting(false);
    }
  };

  const handlePickup = async (orderNum) => {
    if (!token) return;
    try {
      const res = await fetch(`/api/orders/${orderNum}/pickup`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) {
        const data = await res.json();
        throw new Error(data.detail || "Не удалось забрать заказ");
      }
    } catch (err) {
      alert(err.message);
    }
  };

  const activeOrders = useMemo(
    () => (kitchen.orders || []).filter((o) => o.status === "queued" || o.status === "cooking"),
    [kitchen.orders]
  );
  const readyOrders = useMemo(
    () => (kitchen.orders || []).filter((o) => o.status === "ready"),
    [kitchen.orders]
  );
  const displayedOrders = queueTab === "active" ? activeOrders : readyOrders;

  const selectCategory = (catName) => {
    setActiveCategory(catName);
    setMobileCatsOpen(false);
  };

  const renderCategoryList = () => (
    <div className="cat-list">
      {categories.map((cat) => (
        <button
          key={cat.name}
          className={`cat-side-btn ${activeCategory === cat.name ? "active" : ""}`}
          onClick={() => selectCategory(cat.name)}
        >
          {cat.image && <img className="cat-thumb" src={cat.image} alt="" loading="lazy" />}
          <span>{cat.name}</span>
        </button>
      ))}
    </div>
  );

  return (
    <div>
      <header className="header">
        <div className="container header-inner">
          <div className="brand">
            <DonutLogo />
            <div className="brand-text">
              <span className="brand-title">McDonuts</span>
            </div>
          </div>

          <div className="header-actions">
            {token && user ? (
              <div className="user-badge">
                <span className="user-name">{user}</span>
                <button className="btn btn-outline btn-sm" onClick={handleLogout}>Выйти</button>
              </div>
            ) : (
              <button className="btn btn-primary btn-sm" onClick={() => openAuth("login")}>
                Войти / Регистрация
              </button>
            )}
          </div>
        </div>
      </header>

      <main className="container main-layout">
        <aside className="cat-sidebar">
          <div className="cat-sidebar-title">Категории</div>
          {renderCategoryList()}
        </aside>

        <section className="menu-section">
          <div className="section-head">
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "12px", flexWrap: "wrap" }}>
              <div className="mobile-cat-bar">
                <button className="btn btn-outline btn-sm" onClick={() => setMobileCatsOpen(true)}>
                  ☰ Категории
                </button>
              </div>
              <h1>{activeCategory === "Все" ? "Full Menu" : activeCategory}</h1>
              <input
                type="search"
                placeholder="Поиск по меню..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                style={{ padding: "8px 14px", borderRadius: "999px", border: "1px solid #e5e7eb", minWidth: "220px" }}
              />
            </div>
          </div>

          <div className="menu-grid">
            {filteredMenu.length === 0 ? (
              <p className="empty-text" style={{ gridColumn: "1 / -1" }}>Ничего не найдено</p>
            ) : (
              filteredMenu.map((item) => (
              <div key={item.id} className="menu-card">
                <div>
                  <div className="menu-img-wrap">
                    <img className="menu-img" src={item.image} alt={item.name} loading="lazy" />
                  </div>
                  <h3 className="menu-title">{item.name}</h3>
                </div>
                <div className="menu-bottom">
                  <span className="menu-price">{item.price} ₽</span>
                  <button className="btn btn-primary btn-sm" onClick={() => addToCart(item.id)}>
                    + В корзину
                  </button>
                </div>
              </div>
            ))
            )}
          </div>
        </section>

        <aside className="sidebar">
          <div className="panel">
            <div className="panel-head">
              <h2>Ваш заказ</h2>
              <span className="pill">{cartCount}</span>
            </div>
            <div className="cart-items">
              {cartEntries.length === 0 ? (
                <p className="empty-text">Корзина пока пуста</p>
              ) : (
                cartEntries.map(([id, qty]) => {
                  const item = menu.find((m) => m.id === id);
                  if (!item) return null;
                  return (
                    <div key={id} className="cart-row">
                      <div className="cart-row-info">
                        <span className="cart-row-name">{item.name}</span>
                        <span className="cart-row-price">{item.price * qty} ₽</span>
                      </div>
                      <div className="qty-controls">
                        <button className="qty-btn" onClick={() => changeQty(id, -1)}>−</button>
                        <input
                          type="number"
                          min="1"
                          max="200"
                          className="qty-input"
                          value={qty}
                          onChange={(e) => {
                            const val = parseInt(e.target.value, 10);
                            if (!isNaN(val)) {
                              const clamped = Math.max(0, Math.min(200, val));
                              setCart((prev) => {
                                if (clamped <= 0) {
                                  const copy = { ...prev };
                                  delete copy[id];
                                  return copy;
                                }
                                return { ...prev, [id]: clamped };
                              });
                            }
                          }}
                        />
                        <button className="qty-btn" onClick={() => changeQty(id, 1)}>+</button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
            <div className="cart-footer">
              <div className="total-row">
                <span>Итого</span>
                <strong>{cartTotal} ₽</strong>
              </div>
              <button
                className="btn btn-primary btn-full"
                disabled={cartEntries.length === 0 || submitting}
                onClick={submitOrder}
              >
                Оформить заказ
              </button>
              {orderFeedback && <p className="feedback">{orderFeedback}</p>}
            </div>
          </div>

          <div className="panel">
            <div className="panel-head">
              <h2>Очередь заказов</h2>
              <span className="pill pill-live">Live</span>
            </div>
            <div className="auth-tabs" style={{ marginBottom: "12px" }}>
              <button
                className={`auth-tab ${queueTab === "active" ? "active" : ""}`}
                onClick={() => setQueueTab("active")}
              >
                Выполняются ({activeOrders.length})
              </button>
              <button
                className={`auth-tab ${queueTab === "ready" ? "active" : ""}`}
                onClick={() => setQueueTab("ready")}
              >
                Готовые ({readyOrders.length})
              </button>
            </div>
            <div className="orders-list">
              {displayedOrders.length === 0 ? (
                <p className="empty-text">
                  {queueTab === "active" ? "Нет выполняющихся заказов" : "Нет готовых заказов"}
                </p>
              ) : (
                displayedOrders.map((order) => (
                  <div key={order.order_num} className="order-item">
                    <div className="order-top">
                      <span>ID #{order.order_num} • {order.user}</span>
                      <span className={`status-badge status-${order.status}`}>
                        {order.queue_pos ? `${order.queue_pos}-й в очереди` : order.status_text}
                      </span>
                    </div>
                    <div className="order-summary">{order.summary} — {order.total} ₽</div>
                    {order.status === "ready" && user && order.user === user && (
                      <button
                        className="btn btn-primary btn-sm"
                        style={{ marginTop: "6px", alignSelf: "flex-end" }}
                        onClick={() => handlePickup(order.order_num)}
                      >
                        Забрать
                      </button>
                    )}
                  </div>
                ))
              )}
            </div>
          </div>
        </aside>
      </main>

      {mobileCatsOpen && (
        <div className="drawer-overlay" role="dialog" aria-modal="true">
          <div className="drawer-backdrop" onClick={() => setMobileCatsOpen(false)} />
          <div className="drawer-panel">
            <div className="drawer-head">
              <h3>Категории</h3>
              <button className="btn btn-outline btn-sm" onClick={() => setMobileCatsOpen(false)}>✕</button>
            </div>
            {renderCategoryList()}
          </div>
        </div>
      )}

      {authModalOpen && (
        <div className="modal" role="dialog" aria-modal="true">
          <div className="modal-backdrop" onClick={() => setAuthModalOpen(false)} />
          <div className="modal-card">
            <button className="modal-close" onClick={() => setAuthModalOpen(false)} aria-label="Закрыть">&times;</button>
            <div className="auth-tabs">
              <button
                className={`auth-tab ${authMode === "login" ? "active" : ""}`}
                onClick={() => setAuthMode("login")}
              >
                Вход
              </button>
              <button
                className={`auth-tab ${authMode === "register" ? "active" : ""}`}
                onClick={() => setAuthMode("register")}
              >
                Регистрация
              </button>
            </div>
            <form className="auth-form" onSubmit={handleAuthSubmit}>
              <label className="field">
                <span>Логин</span>
                <input
                  type="text"
                  required
                  minLength={2}
                  maxLength={32}
                  placeholder="Введите логин"
                  value={authLogin}
                  onChange={(e) => setAuthLogin(e.target.value)}
                />
              </label>
              <label className="field">
                <span>Пароль</span>
                <input
                  type="password"
                  required
                  minLength={4}
                  maxLength={64}
                  placeholder="Введите пароль"
                  value={authPassword}
                  onChange={(e) => setAuthPassword(e.target.value)}
                />
              </label>
              {authError && <p className="error-text">{authError}</p>}
              <button type="submit" className="btn btn-primary btn-full">
                {authMode === "login" ? "Войти" : "Зарегистрироваться"}
              </button>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

ReactDOM.createRoot(document.getElementById("root")).render(<App />);
