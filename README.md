## VideoCallls MVP – self-hosted WebRTC call link

This is a minimal **WebRTC audio/video calling MVP**:

- **Backend**: Node.js + Express + Socket.IO for signaling (create/join rooms, exchange SDP/ICE).
- **Frontend**: Single HTML page that runs in the browser and sets up a 1:1 WebRTC call.
- **Goal**: You self-host everything, then later a Telegram bot can generate links like  
  `https://your-domain/?room=team-standup`, without using Telegram's own video API.

### 1. Install & run locally

From the project root:

```bash
cd /Users/g.dvoryak/Desktop/videocallls
npm install
npm run dev   # or: npm start
```

The server listens on `http://localhost:3000`.

Then:

1. Open `http://localhost:3000` in Browser A (Chrome/Edge/Firefox).
2. Choose a **room ID** (e.g. `test-123`) and click **“Start / join call”**.
3. Copy the link (or the full URL with `?room=test-123`) and open it in Browser B  
   (another browser, or same browser in incognito / another device).

You should see:

- Your local camera preview on the left.
- Remote video on the right, once the second side joins.
- Buttons to mute/unmute mic, stop/start video, and leave call.

### 2. Architecture overview

- **Signaling server (`server.js`)**
  - Serves static files from `public/`.
  - Manages simple **rooms** in memory (`roomId` → set of socket IDs).
  - Handles:
    - `join(roomId)`: join socket.io room + return existing peers.
    - `signal({ roomId, targetId, data })`:
      - If `targetId` set → send offer/answer directly.
      - If `targetId` absent → broadcast ICE candidates to everyone else in the room.
    - `leave(roomId)` / `disconnect`: remove from room and notify others via `peer-left`.

- **Frontend (`public/index.html` + `public/webrtc.js`)**
  - UI for entering room ID, toggling audio-only mode, and controlling mic/camera.
  - Uses `navigator.mediaDevices.getUserMedia` to get audio/video.
  - Uses `RTCPeerConnection` with configurable `iceServers` for SDP / ICE.
  - Uses Socket.IO to:
    - Join a room.
    - Exchange SDP offer/answer and ICE candidates.

### 3. TURN Server Configuration (Required for Production)

The app now **dynamically loads ICE servers** from the backend endpoint `/api/turn-credentials`. This allows you to configure TURN servers without modifying frontend code.

**Для работы из любой сети (особенно из России) необходим TURN сервер.** Мы используем [coturn](https://github.com/coturn/coturn) - open source решение.

#### Быстрая установка coturn

**Полная инструкция:** См. [COTURN_SETUP.md](COTURN_SETUP.md)

**Краткая версия:**

1. **Установка на VPS:**
```bash
sudo apt update
sudo apt install coturn -y
```

2. **Настройка `/etc/turnserver.conf`:**
```ini
listening-port=3478
listening-ip=0.0.0.0
external-ip=YOUR_SERVER_IP
realm=yourdomain.com
server-name=yourdomain.com
use-auth-secret
static-auth-secret=YOUR_SECRET_KEY_HERE
min-port=49152
max-port=65535
verbose
```

3. **Запуск:**
```bash
sudo systemctl enable coturn
sudo systemctl start coturn
```

4. **Настройка файрвола:**
```bash
sudo ufw allow 3478/tcp
sudo ufw allow 3478/udp
sudo ufw allow 49152:65535/udp
```

#### Настройка в приложении

В Render dashboard добавьте переменные окружения:

```bash
TURN_SERVER_URL=turn:YOUR_SERVER_IP:3478
TURN_SECRET=YOUR_SECRET_KEY_HERE
```

Или если используете домен:

```bash
TURN_SERVER_URL=turn:turn.yourdomain.com:3478
TURN_SECRET=YOUR_SECRET_KEY_HERE
```

**Важно:** `TURN_SECRET` должен совпадать с `static-auth-secret` в конфигурации coturn.

#### Docker вариант (альтернатива)

См. [COTURN_SETUP.md](COTURN_SETUP.md) для инструкций по Docker.

#### Environment Variables

Create a `.env` file in the project root:

```bash
# Server
PORT=3000

# TURN Configuration (coturn с TURN REST API)
TURN_SERVER_URL=turn:your-turn-server.com:3478
TURN_SECRET=your-shared-secret-minimum-32-chars

# Optional: Multiple TURN servers (comma-separated)
# TURN_SERVER_URL=turn:server1.com:3478,turn:server2.com:3478

# Optional: Backup TURN server (static credentials)
# TURN_SERVER_URL_2=turn:backup-turn-server.com:3478
# TURN_USERNAME_2=backup-username
# TURN_CREDENTIAL_2=backup-password
```

#### Генерация секретного ключа

```bash
openssl rand -base64 32
```

### 4. Деплой в Production

#### Шаг 1: Деплой signaling сервера на Render

1. Push код в GitHub
2. Создайте новый Web Service на [Render](https://render.com)
3. Подключите ваш GitHub репозиторий
4. Настройки:
   - **Environment**: Node
   - **Build Command**: `npm install`
   - **Start Command**: `npm start`
   - **Environment Variables**: Добавьте `PORT` (автоматически устанавливается Render)

#### Шаг 2: Настройка TURN сервера (coturn)

**Вариант A: Отдельный VPS для coturn**

1. Следуйте инструкциям в [COTURN_SETUP.md](COTURN_SETUP.md)
2. После настройки получите публичный IP вашего TURN сервера
3. В Render dashboard добавьте:
   ```
   TURN_SERVER_URL=turn:YOUR_TURN_SERVER_IP:3478
   TURN_SECRET=ваш-секретный-ключ
   ```

**Вариант B: Docker на том же VPS**

Если у вас есть VPS, можно запустить coturn в Docker (см. [COTURN_SETUP.md](COTURN_SETUP.md))

#### Шаг 3: Проверка работы

1. Откройте ваше приложение на Render
2. Откройте Developer Tools (F12) → Console
3. Присоединитесь к комнате
4. В консоли должно быть: `Loaded ICE servers:` с вашим TURN сервером
5. Протестируйте звонок между двумя устройствами в разных сетях

### 5. Production Features

The app now includes:

- **Dynamic ICE server loading** - TURN credentials loaded from backend
- **ICE restart on network change** - Automatic reconnection when switching networks (WiFi ↔ mobile)
- **WebSocket auto-reconnect** - Signaling reconnects automatically with state restoration
- **Network change detection** - Proactive reconnection when network quality changes
- **Error handling with retry** - Automatic retries for failed operations
- **Session persistence** - Room state saved for reconnection after page reload

### 6. Next step: Telegram bot (concept)

Once this is deployed on a public URL (say `https://calls.yourdomain.ru`), the flow for Telegram:

1. User writes `/call` to the bot.
2. Bot backend generates `roomId` (e.g. `call-<user>-<timestamp>`).
3. Bot sends back a link: `https://calls.yourdomain.ru/?room=call-abc123`.
4. Clicking the link opens this WebRTC UI in the browser – all media flows through your infra, not Telegram.

We can wire this bot on top of the current code without changing the call logic.


