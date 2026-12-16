# GameHost 3.5 — Violet File Manager Edition

Один проект поддерживает **два способа запуска**:

| Режим | Как запускать | Что работает |
|---|---|---|
| Локально на Windows | `START.bat` или `START_LOCAL.bat` | Frontend, FastAPI, SQLite, локальные Minecraft-инстансы — на твоём компьютере |
| Публичный сайт | `DEPLOY_VERCEL.bat` или импорт `frontend/` в Vercel | Публичный frontend и страницы сайта на домене Vercel |

**Важно про Vercel:** он публикует frontend, но не заменяет постоянный backend/игровой узел. Для регистрации, заказов, промокодов, файлов, консоли и запуска Minecraft на публичном сайте нужен доступный по HTTPS backend. Сам Minecraft-сервер должен работать на VPS/выделенном компьютере с Java и постоянным диском. Без этого Vercel сможет показать сайт, но полноценная панель не сможет управлять игровыми процессами.

Для локального режима Vercel вообще не нужен: `START.bat` сам запускает API и сайт и открывает браузер. Для Vercel-режима используй `VITE_API_URL` с публичным HTTPS-адресом backend. Эти два режима не мешают друг другу.


GameHost — самостоятельный проект: публичный сайт, личный кабинет, биллинг и панель управления игровыми инстансами. Frontend собран на Vite + JavaScript + Three.js, backend — FastAPI, локальная база — SQLite.

## Что готово в проекте

### Публичный сайт

- Адаптивная главная страница с авторской тёмной визуальной темой GameHost.
- Hero-блок, визуальный макет панели, возможности, этапы запуска, тарифы, дорожная карта, FAQ и подвал.
- Тарифы подгружаются из API, кнопка выбора переводит к регистрации или в заказ услуги.
- SEO title/description, Open Graph, favicon, web manifest и robots.txt.
- Публичная форма активации промокода на главной: после входа код начисляет награду на баланс или выдаёт сервер.
- Функции, которых ещё нет в backend (DNS/поддомены, Firewall, автоустановка ядер и плагинов, MySQL/MariaDB), помечены как разработка/требуют инфраструктуры.

### Личный кабинет и панель

- Регистрация, вход, профиль, баланс, тарифы и заказы.
- Метрики консоли: CPU/RAM процесса Minecraft, фактический размер файлов сервера и сетевой трафик узла. Для CPU/RAM/сети используется psutil; сетевые показатели относятся ко всему компьютеру/узлу, а не только Minecraft.
- Консоль Minecraft, команды, лог, запуск/остановка/перезапуск.
- Файловый менеджер: загрузка, скачивание, редактирование, создание папок и удаление.
- Расписания запуска, остановки и перезапуска.
- SQLite-базы, бэкапы ZIP, пользователи/роли, резервирование портов.
- Startup, настройки, активность, тикеты, админ-раздел и программа лояльности.
- Консоль — первая вкладка сервера.
- При заказе выбираются ядро Paper / Purpur / Vanilla / Fabric и версия Minecraft; backend автоматически загружает server.jar, показывает статус установки и позволяет повторить неудачную установку.
- Администратор создаёт промокоды на рубли или бесплатный сервер, задаёт лимит активаций и может отключить код. Один код можно активировать один раз на аккаунт.

## Важно: как устроен Vercel deployment

**На Vercel размещается только публичный frontend.** Backend и игровые процессы размещаются на VPS/выделенном сервере с постоянным диском и Java. Это принципиально: Vercel Functions — короткоживущие serverless-вызовы, а GameHost должен управлять постоянно работающими Minecraft-процессами, файлами и расписаниями. См. ограничения Vercel Functions и руководство Vercel по Vite/FastAPI:

- https://vercel.com/docs/frameworks/frontend/vite
- https://vercel.com/docs/functions/limitations
- https://vercel.com/docs/frameworks/backend/fastapi

### A. Разместить сайт на Vercel

1. Загрузите папку проекта в GitHub (или используйте Vercel CLI).
2. В Vercel нажмите **Add New → Project** и импортируйте репозиторий.
3. В настройке проекта укажите **Root Directory: `frontend`**.
4. Framework Preset: **Vite**; Build Command: `npm run build`; Output Directory: `dist`.
5. В Project Settings → Environment Variables добавьте:

   `VITE_API_URL=https://api.your-domain.example`

   Укажите URL вашего backend API без завершающего `/`. Это публичный адрес API, не секретный ключ.
6. Выполните Deploy. После изменения `VITE_API_URL` сделайте новый deployment.

`frontend/vercel.json` уже настроен для SPA fallback и кеширования production assets. Для локальной разработки `VITE_API_URL` можно не задавать: Vite proxy направит `/api` на локальный FastAPI.

### B. Запустить backend на VPS

Нужен Linux VPS с постоянным SSD-диском, доступом backend к интернету и Java, подходящей выбранной версии Minecraft. Для Minecraft Java 26.4 требуется Java 25 или новее; для старых версий требования могут быть ниже. Пример ниже предполагает Ubuntu/Debian и путь `/opt/gamehost`.

1. Загрузите содержимое проекта на VPS в `/opt/gamehost`.
2. Создайте системного пользователя, каталоги данных и окружение Python:

   ```bash
   sudo useradd --system --home /opt/gamehost --shell /usr/sbin/nologin gamehost
   sudo mkdir -p /opt/gamehost/data /opt/gamehost/servers/instances /opt/gamehost/servers/minecraft
   sudo chown -R gamehost:gamehost /opt/gamehost
   sudo -u gamehost python3 -m venv /opt/gamehost/backend/.venv
   sudo -u gamehost /opt/gamehost/backend/.venv/bin/pip install -r /opt/gamehost/backend/requirements.txt
   ```

3. Создайте каталог конфигурации, затем файл окружения:

   ```bash
   sudo mkdir -p /etc/gamehost
   sudo chown root:gamehost /etc/gamehost
   sudo chmod 750 /etc/gamehost
   sudo cp /opt/gamehost/deploy/gamehost.env.example /etc/gamehost/gamehost.env
   sudo chown root:gamehost /etc/gamehost/gamehost.env
   sudo chmod 640 /etc/gamehost/gamehost.env
   sudo chown -R gamehost:gamehost /opt/gamehost/data /opt/gamehost/servers
   ```

   Отредактируйте `/etc/gamehost/gamehost.env`: замените email, пароль, домены и адреса. Production-пароль администратора должен содержать не менее 16 символов.

5. Установите systemd unit:

   ```bash
   sudo cp /opt/gamehost/deploy/gamehost-api.service /etc/systemd/system/gamehost-api.service
   sudo systemctl daemon-reload
   sudo systemctl enable --now gamehost-api
   sudo systemctl status gamehost-api
   ```

6. Настройте DNS `api.your-domain.example` на VPS и Nginx reverse proxy по образцу `deploy/nginx-api.conf.example`. После этого выпустите TLS-сертификат Let's Encrypt. Порт `8000` оставьте доступным только локально; наружу открывайте HTTPS-порт reverse proxy.
7. В `GAMEHOST_ALLOWED_ORIGINS` укажите точные адреса сайта Vercel и собственного домена, например `https://your-project.vercel.app,https://your-domain.example`.
8. На Vercel установите `VITE_API_URL=https://api.your-domain.example` и повторно выполните Deploy.

### C. Промокоды администратора

1. Войдите в GameHost аккаунтом с ролью администратора.
2. Откройте **Админ-панель → Создать промокод**.
3. Выберите награду: рубли на баланс или бесплатный сервер (тариф, срок, ядро, версия).
4. Установите лимит активаций и создайте код.
5. Пользователь вводит код в блоке **Есть промокод?** на публичной главной странице. При входе в аккаунт код автоматически активируется.

Промокоды выдаются аккаунтам, не email-адресам: повторное использование одного кода тем же аккаунтом запрещено. Для нескольких пользователей настройте общий лимит активаций.

### D. Запуск локально на Windows

1. Установите Python 3.10+ и Node.js 20.19+ или 22.12+.
2. Откройте `START.bat` (или `START_LOCAL.bat`, это удобный ярлык для того же режима).
3. Скрипт установит зависимости (включая psutil для метрик), запустит локальные API + сайт на свободных портах и автоматически откроет браузер.
4. Для остановки закройте окно `GameHost API + Web`. Данные локальной SQLite-базы останутся в папке `data/`.

Демо-администратор только для локальной сборки:

- Email: `admin@gamehost.local`
- Пароль: `admin1234`

Не используйте эти данные в production. Для production задайте собственные `GAMEHOST_ADMIN_EMAIL` и `GAMEHOST_ADMIN_PASSWORD`.

### E. Быстрый запуск сайта на Vercel без публикации backend

Можно развернуть только витрину/дизайн сайта на Vercel для показа. В этом режиме Vercel не обрабатывает реальные аккаунты, промокоды, заказы, биллинг и управление серверами. Для полной функциональности нужен backend из раздела B.

1. Импортируйте репозиторий в Vercel.
2. Укажите Root Directory `frontend`, Framework `Vite`, Build Command `npm run build`, Output Directory `dist`.
3. Для полностью работающей панели задайте `VITE_API_URL` — публичный HTTPS URL backend. Если backend ещё нет, можно опубликовать только витрину, но API-функции не будут работать.
4. При последующем добавлении backend задайте `GAMEHOST_ALLOWED_ORIGINS` на backend точным адресом сайта Vercel и повторно разверните frontend.

### Пополнение баланса банковской картой

- Обычный пользователь не может начислить деньги себе через демо-кнопку: старый endpoint тестового пополнения отключён.
- Пользователь создаёт заявку на сумму от 50 до 50 000 ₽, затем связывается с `@danik747`, согласует перевод картой и отправляет подтверждение.
- Заявка появляется в **Админ-панель → Заявки на оплату картой**. Администратор вручную подтверждает её только после фактической проверки поступления денег; только после этого сумма зачисляется в баланс и историю транзакций.
- Это ручной сценарий, не автоматический эквайринг: платёжный шлюз и webhook банка пока не подключены. Никогда не просите пользователя отправлять CVV, PIN или пароль от банка.

### Метрики консоли

В консоли показываются CPU и RAM процесса Minecraft, размер каталога файлов сервера относительно дискового лимита тарифа и скорость/счётчики сетевого узла. Сетевые счётчики `psutil.net_io_counters()` системные — они включают весь трафик компьютера/узла, а не только процесс Minecraft. Для точной сетевой статистики на каждый игровой процесс понадобится отдельный агент/сбор сетевых счётчиков по PID.

## Production-конфигурация backend

Пример переменных находится в `deploy/gamehost.env.example`:

| Переменная | Назначение |
|---|---|
| `GAMEHOST_ENV` | `production` отключает стандартный демо-аккаунт администратора |
| `GAMEHOST_MODE` | Строка режима, возвращаемая health endpoint |
| `GAMEHOST_ADMIN_EMAIL` | Email первичного администратора |
| `GAMEHOST_ADMIN_PASSWORD` | Пароль первичного администратора, минимум 16 символов |
| `GAMEHOST_ALLOWED_ORIGINS` | Список разрешённых frontend origins через запятую |
| `GAMEHOST_DATA_DIR` | Папка SQLite и резервных копий |
| `GAMEHOST_INSTANCES_DIR` | Папка игровых инстансов |
| `GAMEHOST_TEMPLATE_DIR` | Шаблон Minecraft-сервера |
| `GAMEHOST_BACKUPS_DIR` | Папка ZIP-бэкапов |

Systemd unit намеренно запускает Uvicorn с `--workers 1`: текущая версия хранит состояние запущенных дочерних процессов и планировщика в памяти одного процесса. Не увеличивайте число workers без переработки управления процессами/очередью задач.

## Что нужно подключить перед настоящей коммерческой эксплуатацией

Текущая сборка — рабочий прототип панели для одного узла, а не готовый безопасный multi-tenant хостинг. Перед продажей услуг клиентам необходимы:

- изоляция каждого игрового инстанса (контейнеры/отдельные системные пользователи), CPU/RAM/диск-квоты и ограничения доступа;
- постоянный VPS/игровые узлы, внешний мониторинг и агент метрик;
- реальная настройка firewall, публичных портов и сетевой маршрутизации;
- платёжный провайдер и webhook-проверка платежей (сейчас заявки на карточную оплату подтверждаются администратором вручную);
- внешний MySQL/MariaDB, DNS-поддомены, SFTP и безопасная система установки ядер/плагинов;
- резервное хранилище вне игрового узла, TLS, ротация секретов, аудит и проверка восстановления;
- юридические документы, реквизиты владельца услуги и политика обработки данных.

Текущий раздел баз данных создаёт локальные SQLite-файлы, а раздел Network резервирует номера портов в базе GameHost — он не открывает firewall и не гарантирует внешний доступ. В панели эти ограничения также обозначены.

## Данные и безопасность

- Не загружайте `data/`, `servers/instances/`, миры Minecraft, `.env` и секреты в публичный Git-репозиторий.
- Не используйте Vite-переменные с префиксом `VITE_` для паролей, токенов и API-ключей: они встраиваются в публичный frontend bundle.
- Делайте бэкапы SQLite и игровых миров вне VPS.
- Для production используйте HTTPS и отдельный домен API.


### Примечания по установщику

- Paper скачивается через актуальный PaperMC Fill API v3 и выбирает стабильный канал. Purpur, Vanilla и Fabric используют публичные API соответствующих проектов.
- Установка ядра запускается фоновым потоком backend. При сбое статус становится «Ошибка установки», причина отображается в консоли, доступна повторная установка.
- Первое включение требует принятия Minecraft EULA пользователем.
- Minecraft 26.4 требует Java 25 или новее. Для production установите подходящую Java на VPS и обеспечьте backend доступ к сети для скачивания JAR.
- На Vercel нельзя размещать долгоживущий Minecraft-процесс: сайт размещается на Vercel, API и игровые процессы должны работать на VPS.


## Версия 3.3 — интерфейс и хранение данных

- Консоль очищена: убраны быстрые кнопки команд, ручное обновление, пауза автообновления и фильтр поиска по логам. Оставлены только скачивание и копирование логов. Автообновление работает само.
- RAM и SSD показывают занятое место и лимит в одной строке, например `60 MB / 1 GB`.
- Убраны буквенные аватары и буква G в логотипах: используется знак GameHost из `frontend/public/gamehost-mark.svg`.
- Личный кабинет получил единую фиолетовую тему.
- Аккаунты, сессии и сервера хранятся в SQLite в папке `data/gamehost.sqlite3`; файлы инстансов — в `servers/instances`. Не удаляй эти папки при обновлении проекта. Токен входа хранится в браузере и серверная сессия действует 30 дней.


## Версия 3.5 — File Manager & Trash

- Убрана отдельная вкладка «Обзор» в панели сервера: основные показатели уже доступны в списке серверов и консоли.
- В файловом менеджере добавлен поиск по названию файла/папки.
- Кнопка «Корзина» открывает удалённые элементы; срок хранения — 7 дней, после чего элементы очищаются при следующем обращении к файловому менеджеру/корзине.
- У каждого элемента есть меню `⋯`, также меню открывается правой кнопкой мыши: переименовать, переместить, архивировать в `.tar.gz`, удалить в корзину или удалить навсегда.
- Удаление в корзину сохраняет исходный путь; восстановление возвращает элемент туда, где он был. Если исходный путь уже занят, восстановление не перезаписывает существующие данные.
- Добавлены иконки папок, обычных файлов и архивов: папки жёлтые, документы нейтральные, ZIP/RAR/7z/TAR/GZ — синие.
- Все операции проверяют права доступа и безопасные пути внутри каталога конкретного сервера.


## GameHost 3.5 — исправление логотипа

- Удалён старый растровый логотип `gamehost-mark.png`.
- Новый знак из `favicon.svg` используется в логине, регистрации, боковой панели, аватаре, публичной шапке и превью панели.
- Ограничены размеры SVG-иконок, поэтому логотип не может растянуть карточку авторизации.
- Обновлён Open Graph знак.


## GameHost 3.6 — Startup profiles

Вкладка Startup предлагает «Обычный запуск» и «Ускоренный запуск · Aikar». Ручные поля памяти и JSON-переменных удалены; лимит Java heap рассчитывается автоматически по тарифу. Изменения БД добавляются автоматически без удаления существующих данных.


## GameHost 3.7 — Startup fix and SFTP preview

- Fixed the Startup tab: previous frontend referenced an undefined `coreNames` object, which caused the tab renderer to throw before displaying content.
- Added a visible retry/error panel if the Startup API fails.
- Removed the server description field from Settings; only the server name can be changed there.
- Added an SFTP tab with a clearly marked example for WinSCP/FileZilla. The shown hostname and login are placeholders; no SFTP daemon or real credentials are enabled in this local demo.
- Existing database `description` column is retained for backward compatibility, but the Settings form and update API no longer expose or modify it.

Upgrade: keep `data/` and `servers/instances/` when replacing the project.


## GameHost 3.8 — Free tariff and resource cards
See `UPDATE_3.8_FREE_TARIFFS.txt`. The Free tier costs 0 ₽ and the API enforces its zero backup, database and extra-port quotas. Its primary Minecraft port remains automatically assigned. DDoS is an informational label only in local mode.
