# Настройка Google Drive OAuth (2 минуты)

Приложение хранит **только зашифрованные файлы** в скрытой папке Google Диска (`appDataFolder`). Шифрование (`Argon2id` + `AES-256-GCM`) выполняется локально в Rust-ядре — Google никогда не видит мастер-пароль и содержимое сейфа.

Для доступа к твоему Диску нужен бесплатный собственный **OAuth 2.0 Client ID** из Google Cloud Console.

---

## 1. Создай проект и включи Drive API

1. Открой [Google Cloud Console](https://console.cloud.google.com/).
2. Создай новый проект (например, `ObsidianVault-Drive`).
3. Перейди в **APIs & Services → Library**.
4. Найди **Google Drive API** и нажми **Enable**.

## 2. Настрой OAuth Consent Screen

1. Перейди в **Google Auth Platform → Branding / Audience** (или **APIs & Services → OAuth consent screen**).
2. Выбери тип **External** и заполни название приложения и свой email.
3. Добавь scope:
   - `https://www.googleapis.com/auth/drive.appdata`
   - `https://www.googleapis.com/auth/userinfo.email`
4. В разделе **Test users** добавь свой Gmail-аккаунт (пока приложение в режиме Testing, этого достаточно для личного использования и друзей).

## 3. Создай Client ID для нужных платформ

### Веб-приложение (`apps/web`)
1. **Credentials → Create Credentials → OAuth client ID**.
2. Тип: **Web application**.
3. В **Authorized JavaScript origins** добавь адрес, на котором открываешь веб-приложение:
   - Для опубликованного сайта на GitHub Pages: `https://meller2.github.io`
   - Для локальной разработки: `http://localhost:5173` (и/или твой фактический origin из экрана подключения).
   - Для своего домена: `https://твой-домен.com`.
4. Скопируй **Client ID** (`...apps.googleusercontent.com`) и вставь:
   - либо прямо на экране **Подключить Google Диск** в приложении,
   - либо в `apps/web/.env` как `VITE_GOOGLE_CLIENT_ID=...`.

### Расширения браузера (Chrome / Edge / Firefox)
1. Для Chrome/Edge создай **Web application** (или **Chrome Extension** с ID расширения) и добавь redirect URI `https://<EXTENSION_ID>.chromiumapp.org/`.
2. Для Firefox добавь redirect URI из `browser.identity.getRedirectURL()`.
3. Client ID сохраняется прямо в настройках расширения.

### Android-приложение
1. Тип: **Android**.
2. Укажи `package name`: `com.obsidianvault.app`.
3. Укажи **SHA-1** сертификата подписи (для текущей сборки из проекта):
   `5E:8F:16:06:2E:A3:CD:2C:4A:0D:54:78:76:BA:A6:F3:8C:AB:F6:25`
4. Обязательно включи **Enable custom URI scheme** (в расширенных настройках клиента) — тогда после входа в Google браузер сразу вернёт тебя обратно в приложение по адресу `com.obsidianvault.app:/oauth2redirect`.

---

## Что именно лежит в `appDataFolder`?

Все платформы используют одинаковую структуру файлов:

| Файл | Содержимое |
| --- | --- |
| `av_account.json` | Параметры Argon2id (`salt`, `encryptionSettings`) и обёрнутые ключи (`encryptedAccountKey`, `encryptedVek`, ключи аккаунта) |
| `av_vault_state.json` | Ревизии, хэши шифротекста и ссылки на блобы (оптимистическая блокировка и 3-way слияние) |
| `av_manifest_<id>.bin` | Зашифрованный манифест сейфа |
| `av_bucket_<id>_<category>.bin` | Зашифрованные бакеты данных (`settings`, `stats` и т.д.) |
| `av_blob_<id>_<hash>.avb` | Зашифрованные вложения и логотипы |
