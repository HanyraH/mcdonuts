import asyncio
import hashlib
import json
import os
import random
import secrets
from pathlib import Path
from typing import Dict, List, Optional

from fastapi import FastAPI, Header, HTTPException, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

BASE_DIR = Path(__file__).resolve().parent
STATIC_DIR = BASE_DIR / "static"
USERS_FILE = BASE_DIR / "users.json"
MENU_FILE = BASE_DIR / "menu.json"

app = FastAPI(title="McDonald's FastFood Asyncio")

# Разделение обязанностей среди 20 сотрудников (3 + 4 + 8 + 2 + 3 = 20)
drink_workers = asyncio.Semaphore(3)    # 3 работника: разлив и упаковка напитков
fryer_workers = asyncio.Semaphore(4)    # 4 работника: картофель, наггетсы и снеки
grill_workers = asyncio.Semaphore(8)    # 8 работников: бургеры, сэндвичи и завтраки
dessert_workers = asyncio.Semaphore(2)  # 2 работника: мороженое и десерты
pack_workers = asyncio.Semaphore(3)     # 3 работника: финальная сборка и упаковка заказа

# Ограниченное оборудование кухни
grill_sem = asyncio.Semaphore(8)        # 8 плит (до 8 котлет на плите)
fryer_sem = asyncio.Semaphore(2)        # 2 сотейника
drink_sem = asyncio.Semaphore(4)        # 4 поста для напитков и МакКафе
dessert_sem = asyncio.Semaphore(2)      # 2 поста для десертов
kitchen_lock = asyncio.Lock()

# Профицит/дефицит готовых продуктов на тепловой полке
ready_stock: Dict[str, int] = {
    "grill": 16,     # готовые котлеты/бургеры на полке
    "fryer": 10,     # готовые порции картофеля/наггетсов
    "dessert": 6,    # готовые заготовки десертов
}

order_counter = 0
orders: List[dict] = []
cook_slots: Dict[int, Optional[dict]] = {
    1: None,
    2: None,
}
sessions: Dict[str, str] = {}
ws_clients: List[WebSocket] = []

def _load_menu() -> List[dict]:
    if MENU_FILE.exists():
        try:
            return json.loads(MENU_FILE.read_text(encoding="utf-8"))
        except Exception:
            pass
    return []


MENU_ITEMS = _load_menu()


def _load_users() -> Dict[str, dict]:
    if USERS_FILE.exists():
        try:
            return json.loads(USERS_FILE.read_text(encoding="utf-8"))
        except Exception:
            return {}
    return {}


def _save_users(users: Dict[str, dict]) -> None:
    USERS_FILE.write_text(json.dumps(users, ensure_ascii=False, indent=2), encoding="utf-8")


users_db: Dict[str, dict] = _load_users()


def hash_password(password: str, salt: Optional[str] = None) -> tuple[str, str]:
    if salt is None:
        salt = secrets.token_hex(16)
    dk = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt.encode("utf-8"), 100_000)
    return salt, dk.hex()


class AuthRequest(BaseModel):
    login: str = Field(..., min_length=2, max_length=32)
    password: str = Field(..., min_length=4, max_length=64)


class OrderItem(BaseModel):
    id: str
    qty: int = Field(..., ge=1, le=200)


class CreateOrderRequest(BaseModel):
    items: List[OrderItem]


def get_current_user(authorization: Optional[str] = Header(default=None)) -> str:
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(status_code=401, detail="Требуется авторизация")
    token = authorization.removeprefix("Bearer ").strip()
    username = sessions.get(token)
    if not username:
        raise HTTPException(status_code=401, detail="Сессия истекла или недействительна")
    return username


def _estimate_prep_time(items_counts: Dict[str, int]) -> int:
    """Точный расчёт времени под реальные тайминги станций (с учётом профицита/дефицита и упаковки)."""
    grill_need = max(0, items_counts["grill"] - ready_stock["grill"])
    fryer_need = max(0, items_counts["fryer"] - ready_stock["fryer"])
    dessert_need = max(0, items_counts["dessert"] - ready_stock["dessert"])

    grill_est = 0.0
    rem = grill_need
    while rem > 0:
        batch = min(rem, 32)
        grill_est += 45.0 if batch >= 8 else 25.0
        rem -= batch

    fryer_est = 0.0
    rem = fryer_need
    while rem > 0:
        batch = min(rem, 12)
        fryer_est += 40.0 if batch >= 4 else 20.0
        rem -= batch

    drink_est = min(4.0 + items_counts["drink"] * 1.5, 35.0) if items_counts["drink"] > 0 else 0.0
    dessert_est = min(6.0 + dessert_need * 2.0, 35.0) if dessert_need > 0 else 0.0
    sauce_est = max(1.0, min(items_counts["sauce"] * 0.3 + 2.0, 15.0)) if items_counts["sauce"] > 0 else 0.0

    total_qty = sum(items_counts.values())
    pack_sec = min(10.0, max(2.0, 2.0 + total_qty * 0.15))
    est = max(2, round(max(grill_est, fryer_est, drink_est, dessert_est, sauce_est) + pack_sec))
    return min(est, 210) if total_qty <= 20 else est


def _format_prep_time(sec: int) -> str:
    if sec < 60:
        return f"~{sec} сек"
    mins, rem = divmod(sec, 60)
    return f"~{mins} мин {rem} сек" if rem else f"~{mins} мин"


def _kitchen_snapshot() -> dict:
    # Активные заказы в очереди: сначала быстрые (Shortest Job First), затем по номеру
    active_queued = sorted(
        [o for o in orders if o["status"] == "queued"],
        key=lambda x: (x["prep_time"], x["order_num"]),
    )
    for idx, o in enumerate(active_queued, start=1):
        o["queue_pos"] = idx

    for o in orders:
        if o["status"] != "queued":
            o["queue_pos"] = None

    return {
        "orders": list(reversed(orders[-25:])),
    }


async def broadcast_kitchen_state() -> None:
    payload = json.dumps(_kitchen_snapshot(), ensure_ascii=False)
    dead: List[WebSocket] = []
    for ws in list(ws_clients):
        try:
            await ws.send_text(payload)
        except Exception:
            dead.append(ws)
    for ws in dead:
        if ws in ws_clients:
            ws_clients.remove(ws)


async def _acquire_n(sem: asyncio.Semaphore, n: int):
    for _ in range(n):
        await sem.acquire()


def _release_n(sem: asyncio.Semaphore, n: int):
    for _ in range(n):
        sem.release()


async def _run_grill(needed: int) -> None:
    if needed <= 0:
        return
    async with grill_workers:
        remaining = needed
        while remaining > 0:
            batch = min(remaining, 32)
            slots = min(4, max(1, (batch + 7) // 8))
            await _acquire_n(grill_sem, slots)
            try:
                await asyncio.sleep(45 if batch >= 8 else 25)
            finally:
                _release_n(grill_sem, slots)
            remaining -= batch


async def _run_fryer(needed: int) -> None:
    if needed <= 0:
        return
    async with fryer_workers:
        remaining = needed
        while remaining > 0:
            batch = min(remaining, 12)
            await fryer_sem.acquire()
            try:
                await asyncio.sleep(40 if batch >= 4 else 20)
            finally:
                fryer_sem.release()
            remaining -= batch


async def _run_drinks(needed: int) -> None:
    if needed <= 0:
        return
    async with drink_workers:
        await drink_sem.acquire()
        try:
            await asyncio.sleep(min(4 + needed * 1.5, 35))
        finally:
            drink_sem.release()


async def _run_desserts(needed: int) -> None:
    if needed <= 0:
        return
    async with dessert_workers:
        await dessert_sem.acquire()
        try:
            await asyncio.sleep(min(6 + needed * 2.0, 35))
        finally:
            dessert_sem.release()


async def process_order(order_num: int, items_counts: Dict[str, int]) -> None:
    async with kitchen_lock:
        target = next((o for o in orders if o["order_num"] == order_num), None)
        if target is None:
            return

        # Проверяем профицит/дефицит готовых продуктов на полке
        grill_need = max(0, items_counts["grill"] - ready_stock["grill"])
        ready_stock["grill"] = max(0, ready_stock["grill"] - items_counts["grill"])

        fryer_need = max(0, items_counts["fryer"] - ready_stock["fryer"])
        ready_stock["fryer"] = max(0, ready_stock["fryer"] - items_counts["fryer"])

        dessert_need = max(0, items_counts["dessert"] - ready_stock["dessert"])
        ready_stock["dessert"] = max(0, ready_stock["dessert"] - items_counts["dessert"])

        target["status"] = "cooking"
        target["status_text"] = f"Готовится ({_format_prep_time(target['prep_time'])})"

    await broadcast_kitchen_state()

    # Параллельная работа специализированных потоков (напитки, фритюр, гриль, десерты)
    await asyncio.gather(
        _run_grill(grill_need),
        _run_fryer(fryer_need),
        _run_drinks(items_counts["drink"]),
        _run_desserts(dessert_need),
        asyncio.sleep(max(1.0, min(items_counts["sauce"] * 0.3 + 2.0, 15.0))),
    )

    # Финальная упаковка заказа (3 выделенных упаковщика)
    total_qty = sum(items_counts.values())
    pack_sec = min(10.0, max(2.0, 2.0 + total_qty * 0.15))
    async with pack_workers:
        async with kitchen_lock:
            target = next((o for o in orders if o["order_num"] == order_num), None)
            if target is not None:
                target["status_text"] = "Упаковка заказа..."
        await broadcast_kitchen_state()
        await asyncio.sleep(pack_sec)

    async with kitchen_lock:
        if grill_need > 0:
            ready_stock["grill"] = min(24, ready_stock["grill"] + 4)
        if fryer_need > 0:
            ready_stock["fryer"] = min(16, ready_stock["fryer"] + 2)

        target = next((o for o in orders if o["order_num"] == order_num), None)
        if target is not None:
            target["status"] = "ready"
            target["status_text"] = "Готово! Заберите заказ"

    await broadcast_kitchen_state()


@app.get("/")
async def index():
    return FileResponse(STATIC_DIR / "index.html")


@app.get("/api/menu")
async def get_menu():
    return {"items": MENU_ITEMS}


@app.post("/api/register")
async def register(body: AuthRequest):
    login = body.login.strip()
    async with kitchen_lock:
        if login in users_db:
            raise HTTPException(status_code=400, detail="Этот логин уже занят")
        salt, pwd_hash = hash_password(body.password)
        users_db[login] = {"salt": salt, "hash": pwd_hash}
        _save_users(users_db)
        token = secrets.token_urlsafe(24)
        sessions[token] = login
    return {"token": token, "login": login}


@app.post("/api/login")
async def login(body: AuthRequest):
    login_name = body.login.strip()
    user = users_db.get(login_name)
    if not user:
        raise HTTPException(status_code=401, detail="Неверный логин или пароль")
    _, pwd_hash = hash_password(body.password, user["salt"])
    if not secrets.compare_digest(pwd_hash, user["hash"]):
        raise HTTPException(status_code=401, detail="Неверный логин или пароль")
    token = secrets.token_urlsafe(24)
    sessions[token] = login_name
    return {"token": token, "login": login_name}


@app.post("/api/logout")
async def logout(authorization: Optional[str] = Header(default=None)):
    if authorization and authorization.startswith("Bearer "):
        token = authorization.removeprefix("Bearer ").strip()
        sessions.pop(token, None)
    return {"ok": True}


@app.get("/api/me")
async def me(authorization: Optional[str] = Header(default=None)):
    username = get_current_user(authorization)
    return {"login": username}


@app.post("/api/orders")
async def create_order(body: CreateOrderRequest, authorization: Optional[str] = Header(default=None)):
    username = get_current_user(authorization)
    if not body.items:
        raise HTTPException(status_code=400, detail="Корзина пуста")

    menu_map = {item["id"]: item for item in MENU_ITEMS}
    total = 0
    parts = []
    for req_item in body.items:
        menu_item = menu_map.get(req_item.id)
        if not menu_item:
            raise HTTPException(status_code=400, detail=f"Неизвестное блюдо: {req_item.id}")
        total += menu_item["price"] * req_item.qty
        parts.append(f"{menu_item['name']} ×{req_item.qty}")

    summary = ", ".join(parts)

    items_counts = {"grill": 0, "fryer": 0, "drink": 0, "dessert": 0, "sauce": 0}
    for req_item in body.items:
        cat = menu_map[req_item.id].get("category", "")
        if cat == "Соусы":
            items_counts["sauce"] += req_item.qty
        elif cat in ("Напитки", "МакКафе"):
            items_counts["drink"] += req_item.qty
        elif cat == "Десерты":
            items_counts["dessert"] += req_item.qty
        elif cat in ("Картофель и закуски", "Наггетсы и стрипсы"):
            items_counts["fryer"] += req_item.qty
        else:
            items_counts["grill"] += req_item.qty
    prep_time = _estimate_prep_time(items_counts)

    # Мьютекс asyncio.Lock() для безопасного инкремента order_counter
    async with kitchen_lock:
        global order_counter
        order_counter += 1
        my_order_num = order_counter
        order_record = {
            "order_num": my_order_num,
            "user": username,
            "summary": summary,
            "total": total,
            "prep_time": prep_time,
            "queue_pos": None,
            "status": "queued",
            "status_text": f"В очереди ({_format_prep_time(prep_time)})",
            "cook_id": None,
        }
        orders.append(order_record)

    await broadcast_kitchen_state()
    asyncio.create_task(process_order(my_order_num, items_counts))
    return {"order": order_record}


@app.post("/api/orders/{order_num}/pickup")
async def pickup_order(order_num: int, authorization: Optional[str] = Header(default=None)):
    username = get_current_user(authorization)
    async with kitchen_lock:
        target = next((o for o in orders if o["order_num"] == order_num), None)
        if not target:
            raise HTTPException(status_code=404, detail="Заказ не найден")
        if target["user"] != username:
            raise HTTPException(status_code=403, detail="Можно забрать только свой заказ")
        if target["status"] != "ready":
            raise HTTPException(status_code=400, detail="Заказ ещё не готов")
        orders.remove(target)

    await broadcast_kitchen_state()
    return {"ok": True}


@app.websocket("/ws/orders")
async def websocket_orders(websocket: WebSocket):
    await websocket.accept()
    ws_clients.append(websocket)
    try:
        await websocket.send_text(json.dumps(_kitchen_snapshot(), ensure_ascii=False))
        while True:
            await websocket.receive_text()
    except WebSocketDisconnect:
        if websocket in ws_clients:
            ws_clients.remove(websocket)
    except Exception:
        if websocket in ws_clients:
            ws_clients.remove(websocket)


app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")
