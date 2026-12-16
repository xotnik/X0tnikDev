# GameHost — подключение Vercel + Neon + Blob

## Что уже добавлено в этот архив
- `frontend/api/health.js` — проверяет доступность Neon и наличие токена Blob.
- `frontend/api/[...path].js` — проксирует существующие `/api/*` запросы на постоянный GameHost backend.
- `frontend/api/blob/upload.js` — выдаёт безопасный токен загрузки Vercel Blob после проверки сессии через backend `/api/me`.
- `database/neon-schema.sql` — начальная схема PostgreSQL для учётных записей, тарифов, заказов, баланса, серверов и тикетов.
- Frontend по-прежнему собирается Vite и использует относительный `/api`.

## Важное ограничение текущего исходника
Исходный FastAPI backend содержит около 80 API маршрутов и использует SQLite, локальные каталоги и управление процессами Minecraft. Добавление Neon-переменной само по себе НЕ переводит эти маршруты на PostgreSQL. В этом архиве запросы старого API проксируются на постоянный backend/игровой VPS. Поэтому учётные записи и заказы пока останутся в БД этого backend, пока не будет выполнена полная миграция всех SQL-операций FastAPI на Neon. Не считайте миграцию БД завершённой.

Vercel Functions не должны запускать Minecraft и хранить игровые файлы на локальном диске. Minecraft, SFTP, расписания, консоль и файловый менеджер требуют постоянно работающего узла. Blob подходит для архивов/бэкапов и загружаемых объектов; метаданные файлов и права доступа должны оставаться в БД.

## 1. Создать Neon
1. Создайте проект в https://neon.tech/
2. Скопируйте pooled connection string.
3. Откройте Neon → SQL Editor и выполните `database/neon-schema.sql`.

## 2. Создать Vercel Blob
1. В Vercel откройте Storage → Create Database → Blob.
2. Подключите Blob к этому проекту. Vercel добавит `BLOB_READ_WRITE_TOKEN`.

## 3. Переменные Vercel
Project → Settings → Environment Variables:
- `DATABASE_URL` — Neon pooled connection string.
- `BLOB_READ_WRITE_TOKEN` — токен Vercel Blob (обычно добавляется интеграцией).
- `GAMEHOST_BACKEND_URL` — HTTPS URL постоянного GameHost FastAPI backend, без завершающего `/`.

Добавьте переменные для Production, Preview и Development где необходимо, затем сделайте Redeploy.

## 4. Настройки проекта
- Root Directory: `frontend`
- Framework: Vite
- Build Command: `npm run build`
- Output Directory: `dist`
- Install Command: `npm install`

## 5. Проверка
Откройте `https://ВАШ-ДОМЕН/api/health`.
Ожидается `status: ok`, `checks.database: ok`, `checks.storage: configured`.
Если backend не настроен, игровые API-запросы вернут 503/502 — это ожидаемо, пока не указан `GAMEHOST_BACKEND_URL`.

## Что нельзя выдавать за подключённое
- Онлайн-платежи: нужен выбранный платёжный провайдер и серверная проверка webhook. Баланс нельзя пополнять только изменением значения в браузере.
- DNS/поддомены, DDoS, SFTP, MySQL, firewall: должны быть реально настроены на узле/у провайдера.
- Blob upload endpoint в этом наборе предоставляет токен загрузки; интерфейс файлового менеджера ещё нужно перевести на клиентский `upload()` из `@vercel/blob/client`, а скачивание/удаление — проверять по владельцу объекта через БД.
- Схема Neon — основа для миграции, не импорт SQLite и не автоматическое переключение FastAPI.

## Безопасность
Не помещайте `DATABASE_URL`, `BLOB_READ_WRITE_TOKEN` и секреты backend в `VITE_*`: такие переменные попадут в клиентский JavaScript. Секреты добавляются только в Vercel Environment Variables без префикса `VITE_`.
