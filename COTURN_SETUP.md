# Полная инструкция по установке и настройке Coturn TURN сервера

[Coturn](https://github.com/coturn/coturn) - это open source TURN/STUN сервер, необходимый для работы WebRTC из любых сетей (особенно из России).

## Вариант 1: Установка на VPS (Ubuntu/Debian)

### Шаг 1: Установка coturn

```bash
# Обновить систему
sudo apt update
sudo apt upgrade -y

# Установить coturn
sudo apt install coturn -y
```

### Шаг 2: Настройка coturn

Отредактируйте конфигурационный файл:

```bash
sudo nano /etc/turnserver.conf
```

Добавьте следующую конфигурацию:

```ini
# Основные настройки
listening-port=3478
tls-listening-port=5349
listening-ip=0.0.0.0
external-ip=YOUR_SERVER_IP

# Realm (домен вашего сервера)
realm=yourdomain.com
server-name=yourdomain.com

# TURN REST API для временных credentials (рекомендуется)
use-auth-secret
static-auth-secret=YOUR_SECRET_KEY_HERE

# Логирование
log-file=/var/log/turn.log
verbose

# Безопасность
no-cli
no-tcp-relay
no-multicast-peers

# Ограничения (настройте под ваши нужды)
max-bps=1000000
max-allocate-lifetime=3600
max-allocate-timeout=60

# Relay диапазон портов (важно для NAT)
min-port=49152
max-port=65535

# Дополнительные настройки для лучшей совместимости
fingerprint
lt-cred-mech
no-loopback-peers
no-stdout-log
```

**Важно:**
- Замените `YOUR_SERVER_IP` на публичный IP вашего сервера
- Замените `YOUR_SECRET_KEY_HERE` на случайную строку (минимум 32 символа)
- Замените `yourdomain.com` на ваш домен (или IP)

### Шаг 3: Включение coturn

```bash
# Включить автозапуск
sudo systemctl enable coturn

# Запустить сервис
sudo systemctl start coturn

# Проверить статус
sudo systemctl status coturn
```

### Шаг 4: Настройка файрвола

```bash
# Открыть порты для TURN/STUN
sudo ufw allow 3478/tcp
sudo ufw allow 3478/udp
sudo ufw allow 5349/tcp
sudo ufw allow 5349/udp
sudo ufw allow 49152:65535/udp
```

### Шаг 5: Проверка работы

```bash
# Проверить логи
sudo tail -f /var/log/turn.log

# Тест STUN
turnutils_stunclient YOUR_SERVER_IP

# Тест TURN (требует credentials)
turnutils_peer -u username -w password YOUR_SERVER_IP
```

## Вариант 2: Docker (рекомендуется для простоты)

### Шаг 1: Создать конфигурационный файл

Создайте файл `turnserver.conf`:

```ini
listening-port=3478
tls-listening-port=5349
listening-ip=0.0.0.0
external-ip=YOUR_SERVER_IP
realm=yourdomain.com
server-name=yourdomain.com
use-auth-secret
static-auth-secret=YOUR_SECRET_KEY_HERE
log-file=stdout
verbose
fingerprint
lt-cred-mech
min-port=49152
max-port=65535
```

### Шаг 2: Запустить Docker контейнер

```bash
docker run -d \
  --name coturn \
  --restart=always \
  -p 3478:3478/tcp \
  -p 3478:3478/udp \
  -p 5349:5349/tcp \
  -p 5349:5349/udp \
  -p 49152-65535:49152-65535/udp \
  -v $(pwd)/turnserver.conf:/etc/turnserver.conf:ro \
  coturn/coturn \
  -c /etc/turnserver.conf
```

Или используйте docker-compose:

```yaml
# docker-compose.yml
version: '3.8'

services:
  coturn:
    image: coturn/coturn:latest
    container_name: coturn
    restart: always
    ports:
      - "3478:3478/tcp"
      - "3478:3478/udp"
      - "5349:5349/tcp"
      - "5349:5349/udp"
      - "49152-65535:49152-65535/udp"
    volumes:
      - ./turnserver.conf:/etc/turnserver.conf:ro
    command: -c /etc/turnserver.conf
```

Запуск:
```bash
docker-compose up -d
```

## Настройка в вашем приложении

### Шаг 1: Получить публичный IP сервера

```bash
curl ifconfig.me
```

### Шаг 2: Настроить переменные окружения

В Render dashboard или в `.env` файле:

```bash
TURN_SERVER_URL=turn:YOUR_SERVER_IP:3478
TURN_SECRET=YOUR_SECRET_KEY_HERE
```

Или если используете домен:

```bash
TURN_SERVER_URL=turn:turn.yourdomain.com:3478
TURN_SECRET=YOUR_SECRET_KEY_HERE
```

### Шаг 3: Перезапустить приложение

После настройки переменных окружения перезапустите ваше приложение на Render.

## Проверка работы

1. Откройте ваше приложение в браузере
2. Откройте Developer Tools (F12) → Console
3. Присоединитесь к комнате
4. В консоли должно появиться: `Loaded ICE servers:` с вашим TURN сервером

## Troubleshooting

### Проблема: TURN сервер не отвечает

**Решение:**
```bash
# Проверить что сервис запущен
sudo systemctl status coturn

# Проверить логи
sudo tail -50 /var/log/turn.log

# Проверить порты
sudo netstat -tulpn | grep 3478
```

### Проблема: Не работает из-за NAT

**Решение:**
- Убедитесь что `external-ip` в конфигурации правильный
- Проверьте что порты открыты в файрволе
- Убедитесь что relay порты (49152-65535) открыты

### Проблема: Credentials не работают

**Решение:**
- Убедитесь что `TURN_SECRET` в приложении совпадает с `static-auth-secret` в coturn
- Проверьте формат времени (Unix timestamp в секундах)
- Проверьте что используется `use-auth-secret` в конфигурации

### Проблема: Высокая нагрузка

**Решение:**
- Увеличьте `max-bps` для большего трафика
- Настройте несколько TURN серверов (load balancing)
- Используйте DNS SRV записи для балансировки

## Безопасность

1. **Используйте сильный секретный ключ:**
   ```bash
   openssl rand -base64 32
   ```

2. **Ограничьте доступ:**
   - Используйте файрвол для ограничения доступа
   - Рассмотрите использование TLS (порт 5349)

3. **Мониторинг:**
   - Регулярно проверяйте логи
   - Настройте алерты на необычную активность

## Дополнительные ресурсы

- [Официальная документация coturn](https://github.com/coturn/coturn)
- [TURN REST API спецификация](https://tools.ietf.org/html/draft-uberti-behave-turn-rest-00)
- [Coturn примеры конфигурации](https://github.com/coturn/coturn/tree/master/examples)

