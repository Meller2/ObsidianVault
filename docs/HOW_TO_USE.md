# ObsidianVault — полная инструкция с нуля

Всё работает **полностью самостоятельно** — без компьютера, терминала и сторонних серверов. Твои пароли шифруются прямо у тебя на устройстве, а в облако попадает только закрытый контейнер в скрытой папке твоего личного Google Диска.

## Прямые ссылки

- **Веб-сайт (работает с любого устройства):** https://meller2.github.io/ObsidianVault/
- **Скачать приложение на Android и расширения для браузеров:** https://github.com/Meller2/ObsidianVault/releases/latest
  - `ObsidianVault-android.apk` — приложение для телефона Android
  - `ObsidianVault-chrome.zip` — расширение для Chrome, Edge, Brave, Yandex Browser
  - `ObsidianVault-firefox.zip` — расширение для Firefox
- **Твой проект на GitHub:** https://github.com/Meller2/ObsidianVault

---

## Шаг 1. Один раз получить бесплатный ключ доступа к Google Диску (2–3 минуты)

Google никому не даёт доступ к твоему Диску без личного ключа. Его нужно создать **один раз**, бесплатно, и сохранить себе.

1. Открой [Google Cloud Console](https://console.cloud.google.com/) и войди в свой Google-аккаунт.
2. Вверху нажми на выбор проекта → **New Project** (Новый проект), назови его `ObsidianVault` и нажми **Create**.
3. В левом меню открой **APIs & Services → Library**, найди **Google Drive API** и нажми **Enable** (Включить).
4. Открой **APIs & Services → OAuth consent screen** (или **Google Auth Platform → Branding / Audience**):
   - Выбери **External** (Внешнее).
   - Введи название приложения `ObsidianVault` и свой Gmail.
   - В разделе **Scopes** (Разрешения) добавь две строки:
     - `https://www.googleapis.com/auth/drive.appdata`
     - `https://www.googleapis.com/auth/userinfo.email`
   - В разделе **Test users** (Тестовые пользователи) добавь свой Gmail-адрес (этого достаточно для личного использования и друзей).
5. Перейди в **APIs & Services → Credentials → Create Credentials → OAuth client ID** и создай ключи для тех устройств, которыми будешь пользоваться:

### Для сайта (`https://meller2.github.io/ObsidianVault/`)
- Тип: **Web application**
- В поле **Authorized JavaScript origins** вставь:
  ```
  https://meller2.github.io
  ```
- Нажми **Create** и скопируй полученный **Client ID** (заканчивается на `.apps.googleusercontent.com`).

### Для телефона Android
- Тип: **Android**
- **Package name:**
  ```
  com.obsidianvault.app
  ```
- **SHA-1 certificate fingerprint:**
  ```
  5E:8F:16:06:2E:A3:CD:2C:4A:0D:54:78:76:BA:A6:F3:8C:AB:F6:25
  ```
- В расширенных настройках клиента обязательно включи галочку **Enable custom URI scheme** — тогда после входа в Google браузер сам вернёт тебя обратно в приложение.
- Нажми **Create** и скопируй **Client ID**.

### Для расширения браузера (Chrome / Edge / Firefox)
- Сначала поставь расширение (см. Шаг 4 ниже) — оно покажет точный адрес возврата (Redirect URI).
- В Google Cloud Console создай ключ типа **Web application**, вставь этот адрес в **Authorized redirect URIs**, нажми **Create** и скопируй **Client ID**.

---

## Шаг 2. Как начать пользоваться сайтом

1. Открой https://meller2.github.io/ObsidianVault/
2. Нажми **«Подключить Google Диск»**.
3. Вставь свой **Client ID** для сайта и нажми **Войти через Google**.
4. Выбери свой Google-аккаунт и разреши доступ к скрытой папке приложения.
5. Придумай надёжный **главный пароль** (его не знает никто, даже Google — обязательно запомни или запиши в надёжное место!).
6. Готово — можешь добавлять пароли, коды 2FA, заметки и карты.

---

## Шаг 3. Как поставить и настроить на Android

1. На телефоне открой https://github.com/Meller2/ObsidianVault/releases/latest
2. Скачай и запусти **`ObsidianVault-android.apk`** (если телефон спросит разрешение на установку из браузера — разреши).
3. Открой **ObsidianVault** и нажми **«Войти через Google Диск»**.
4. Вставь свой **Client ID** для Android и войди в Google-аккаунт.
5. Придумай (или введи тот же, если уже создал на сайте!) **главный пароль**.
6. На последнем шаге нажми кнопку **«Сделать менеджером паролей по умолчанию»** — после этого телефон сам будет подставлять пароли в приложения и на сайтах.

---

## Шаг 4. Как поставить расширение в браузер

### Chrome / Edge / Brave / Яндекс Браузер
1. Скачай **`ObsidianVault-chrome.zip`** со страницы https://github.com/Meller2/ObsidianVault/releases/latest и **распакуй** архив в отдельную папку (например, `C:\ObsidianVault-ext`).
2. Открой в адресной строке `chrome://extensions` (или `edge://extensions`).
3. Справа сверху включи **«Режим разработчика»** (Developer mode).
4. Нажми **«Загрузить распакованное»** (Load unpacked) и выбери распакованную папку.
5. Закрепи иконку кристалла ObsidianVault на панели браузера, открой расширение → **«Подключить Google Диск»**, скопируй адрес возврата для Google Cloud Console, вставь свой Client ID и войди.

### Firefox
1. Скачай **`ObsidianVault-firefox.zip`** со страницы https://github.com/Meller2/ObsidianVault/releases/latest.
2. Открой `about:debugging#/runtime/this-firefox`.
3. Нажми **«Загрузить временное дополнение…»** и выбери скачанный архив (или файл `manifest.json` из распакованной папки).
4. Открой расширение → **«Подключить Google Диск»** → вставь Client ID и войди.

---

## Как работает синхронизация?

- **Один Google-аккаунт + один главный пароль** = одна общая база на телефоне, сайте и во всех браузерах.
- Интернет пропал? Не страшно: все уже сохранённые пароли открываются прямо на устройстве, а изменения улетят на Google Диск, как только появится связь.
- Забыть главный пароль нельзя: расшифровать твои данные без него не сможет ни Google, ни кто-либо ещё.
