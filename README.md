# CS-BLAZE — сайт

Сайт сервера CS2: вход через Steam, онлайн сервера, магазин, правила и **скинченджер** (`#skins`).

## Запуск

```
npm install
node server.js        → http://localhost:3000
```

Нужен Node.js 22.13+. Настройки задаются переменными окружения (не в коде):

| Переменная | Зачем |
|---|---|
| `BASE_URL` | адрес сайта (для возврата из Steam), например `https://cs-blaze.example` |
| `STEAM_API_KEY` | ключ https://steamcommunity.com/dev/apikey |
| `SESSION_SECRET` | любая длинная случайная строка |
| `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_NAME` | база MariaDB игрового сервера (`csblaze`) — для скинченджера |
| `RCON_HOST`, `RCON_PORT`, `RCON_PASSWORD` | RCON игрового сервера — чтобы скины применялись сразу (необязательно). CS2 слушает RCON на основном адресе, а не на 127.0.0.1: даже на том же VDS указывайте `RCON_HOST=45.139.84.23` |

## Скинченджер

Игрок входит через Steam и выбирает скины оружия (износ, паттерн, StatTrak, бирка), нож, перчатки,
агента (только VIP), набор музыки и значок — отдельно для CT и T. Есть «Скопировать на другую команду»
и «Сбросить всё».

Как это работает: сайт пишет в те же таблицы, которые читает плагин WeaponPaints на сервере
(`wp_player_skins`, `wp_player_knife`, `wp_player_gloves`, `wp_player_agents`, `wp_player_music`,
`wp_player_pins`). Если задан RCON, через 2–3 секунды после изменения сайт отправляет
`css_skins_refresh <steamid64>` (BlazeCore 0.20.1+; дважды вызывает `wp_refresh` у WeaponPaints и убирает лишние ножи) — выбор игрока перечитывается, и скины появляются без перезахода
(работает, только когда игрок на сервере и идёт раунд). Без RCON скины появятся при следующем входе или после `!wp`.

Без `DB_HOST` страница работает в **демо-режиме**: выбор хранится в памяти и в игру не попадает.

Проще всего держать сайт на том же VDS, что и сервер: тогда `DB_HOST=127.0.0.1` и база не открыта в интернет.
Если сайт на другом хостинге, заведите для него отдельного пользователя MariaDB с правами только на `wp_player_*`
(и `SELECT` на `blaze_players`, `sa_admins` для проверки VIP) и откройте порт 3306 только для IP сайта.

### Каталог скинов

`data/catalog.json` собирается из файлов WeaponPaints (`plugins/WeaponPaints/data/*_uk.json`).
После обновления WeaponPaints пересоберите его, чтобы появились новые скины:

```
node tools/build-catalog.js <папка WeaponPaints/data> [skins.json]
```

Второй файл необязательный: `skins.json` из ByMykel CSGO-API
(https://raw.githubusercontent.com/ByMykel/CSGO-API/main/public/api/en/skins.json) — добавляет цвета редкости
и диапазон износа. Картинки берутся с GitHub WeaponPaints.

## Файлы

- `server.js` — сервер (Express), вход через Steam, защита от ботов, API
- `skins.js` — API скинченджера (`/api/skins/*`), `rcon.js` — RCON-клиент
- `db.js` — SQLite сайта (пользователи, баланс), `query.js` — онлайн сервера (A2S)
- `index.html` — весь фронтенд; тексты на русском переводятся через словарь `D` (uk / en / pl)
