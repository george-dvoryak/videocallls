require('dotenv').config();

const path = require('path');
const express = require('express');
const http = require('http');
const cors = require('cors');
const { Server } = require('socket.io');

const PORT = process.env.PORT || 3000;

const app = express();
app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// Explicit root route to serve index.html (more robust across hosts)
app.get('/', (_req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// TURN credentials endpoint
app.get('/api/turn-credentials', (_req, res) => {
  try {
    const iceServers = [];

    // Add STUN servers (public fallback)
    const stunServers = [
      { urls: 'stun:stun.l.google.com:19302' },
      { urls: 'stun:stun1.l.google.com:19302' }
    ];
    iceServers.push(...stunServers);

    // Add TURN servers if configured
    const turnUrl = process.env.TURN_SERVER_URL;
    const turnUsername = process.env.TURN_USERNAME;
    const turnCredential = process.env.TURN_CREDENTIAL;
    const turnSecret = process.env.TURN_SECRET;

    if (turnUrl && turnUsername && turnCredential) {
      // Use static credentials if provided
      iceServers.push({
        urls: turnUrl,
        username: turnUsername,
        credential: turnCredential
      });
    } else if (turnUrl && turnSecret) {
      // Generate time-limited credentials using TURN REST API (coturn)
      // Format per draft-uberti-behave-turn-rest-00:
      // username: timestamp:username (Unix timestamp in seconds)
      // password: HMAC-SHA1(username, secret)
      const timestamp = Math.floor(Date.now() / 1000) + 3600; // 1 hour TTL
      const username = `${timestamp}:turnuser`;
      const crypto = require('crypto');
      const hmac = crypto.createHmac('sha1', turnSecret);
      hmac.update(username);
      const credential = hmac.digest('base64');

      // Support multiple TURN servers (comma-separated) for better connectivity
      const turnUrls = turnUrl.includes(',')
        ? turnUrl.split(',').map(url => url.trim())
        : [turnUrl];
      
      turnUrls.forEach(url => {
        // Ensure URL has proper format
        let formattedUrl = url;
        if (!formattedUrl.startsWith('turn:') && !formattedUrl.startsWith('turns:')) {
          formattedUrl = `turn:${formattedUrl}`;
        }
        
        iceServers.push({
          urls: formattedUrl,
          username: username,
          credential: credential
        });
      });
    }

    // Support multiple TURN servers (fallback)
    const additionalTurnUrl = process.env.TURN_SERVER_URL_2;
    const additionalTurnUsername = process.env.TURN_USERNAME_2;
    const additionalTurnCredential = process.env.TURN_CREDENTIAL_2;
    if (additionalTurnUrl && additionalTurnUsername && additionalTurnCredential) {
      iceServers.push({
        urls: additionalTurnUrl,
        username: additionalTurnUsername,
        credential: additionalTurnCredential
      });
    }

    res.json({ iceServers });
  } catch (err) {
    console.error('Error generating TURN credentials:', err);
    // Fallback to STUN only
    res.json({
      iceServers: [
        { urls: 'stun:stun.l.google.com:19302' },
        { urls: 'stun:stun1.l.google.com:19302' }
      ]
    });
  }
});

const server = http.createServer(app);

const io = new Server(server, {
  cors: {
    origin: '*',
    methods: ['GET', 'POST']
  }
});

// Basic in-memory room tracking (for MVP only)
const rooms = new Map(); // roomId -> Set<socket.id>

io.on('connection', (socket) => {
  console.log('Client connected:', socket.id);

  socket.on('join', (roomId) => {
    if (!roomId) return;

    socket.join(roomId);

    let room = rooms.get(roomId);
    if (!room) {
      room = new Set();
      rooms.set(roomId, room);
    }

    room.add(socket.id);
    console.log(`Socket ${socket.id} joined room ${roomId}`);

    // Notify existing peers about the new participant
    socket.to(roomId).emit('peer-joined', { socketId: socket.id });

    // Send back current peers in the room to the new participant
    const existingPeers = Array.from(room).filter((id) => id !== socket.id);
    socket.emit('room-info', { peers: existingPeers });
  });

  // WebRTC signaling messages
  socket.on('signal', ({ roomId, targetId, data }) => {
    if (!roomId || !data) return;

    // If a specific peer is targeted (offer/answer), send directly
    if (targetId) {
      io.to(targetId).emit('signal', {
        from: socket.id,
        data
      });
      return;
    }

    // Otherwise broadcast to the rest of the room (used for ICE candidates)
    socket.to(roomId).emit('signal', {
      from: socket.id,
      data
    });
  });

  socket.on('leave', (roomId) => {
    if (!roomId) return;
    if (!rooms.has(roomId)) return;

    const room = rooms.get(roomId);
    room.delete(socket.id);
    socket.leave(roomId);

    if (room.size === 0) {
      rooms.delete(roomId);
    } else {
      socket.to(roomId).emit('peer-left', { socketId: socket.id });
    }
  });

  socket.on('disconnecting', () => {
    const roomsForSocket = socket.rooms;
    for (const roomId of roomsForSocket) {
      if (roomId === socket.id) continue;

      const room = rooms.get(roomId);
      if (room) {
        room.delete(socket.id);
        if (room.size === 0) {
          rooms.delete(roomId);
        } else {
          socket.to(roomId).emit('peer-left', { socketId: socket.id });
        }
      }
    }
  });

  socket.on('disconnect', () => {
    console.log('Client disconnected:', socket.id);
  });
});

server.listen(PORT, () => {
  console.log(`Signaling server listening on http://localhost:${PORT}`);
});


