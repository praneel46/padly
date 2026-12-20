import express from 'express';
import http from 'http';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import cors from 'cors';
import multer from 'multer';
import { WebSocketServer, WebSocket } from 'ws';
import archiver from 'archiver';
import { db, normalizeCode } from './db.js';

const app = express();
const server = http.createServer(app);
const PORT = process.env.PORT || 3001;

const UPLOADS_DIR = path.resolve(process.cwd(), 'uploads');
if (!fs.existsSync(UPLOADS_DIR)) {
  fs.mkdirSync(UPLOADS_DIR, { recursive: true });
}

// Maximum size to keep an inline base64 backup inside DB (for resilience if disk file is lost)
const MAX_INLINE_BACKUP_BYTES = 6 * 1024 * 1024; // 6MB

// Multer storage configuration
const storage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    cb(null, UPLOADS_DIR);
  },
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname);
    const uniqueSuffix = `${Date.now()}_${Math.random().toString(36).substring(2, 8)}`;
    cb(null, `file_${uniqueSuffix}${ext}`);
  }
});

const upload = multer({
  storage,
  limits: { fileSize: 50 * 1024 * 1024 } // 50MB
});

// Configure CORS for local & production (Vercel / Render)
// NOTE: Browsers forbid `Access-Control-Allow-Origin: *` combined with `credentials: true`.
// Reflecting the request Origin avoids that fatal error even when CORS_ORIGIN="*" is set in Render!
const rawCorsOrigin = (process.env.CORS_ORIGIN || '').trim();
const allowedOriginsList = rawCorsOrigin
  .split(',')
  .map(s => s.trim())
  .filter(Boolean);
const allowAllOrigins =
  !rawCorsOrigin || rawCorsOrigin === '*' || allowedOriginsList.includes('*');

const corsOptions: cors.CorsOptions = {
  origin: (origin, callback) => {
    // Always allow non-browser requests (curl, health checks) or wildcard configs by reflecting origin
    if (!origin || allowAllOrigins || allowedOriginsList.includes(origin)) {
      return callback(null, true);
    }
    return callback(null, false);
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With', 'X-Client-Id'],
  optionsSuccessStatus: 204,
};

app.use(cors(corsOptions));
app.options('*', cors(corsOptions));
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ extended: true, limit: '50mb' }));

// Health check endpoint for external pingers (UptimeRobot, etc.) without data side-effects
app.get('/health', (_req, res) => {
  res.status(200).json({ status: 'ok', uptime: process.uptime(), timestamp: Date.now() });
});

// Serve uploads from disk, with fallback to base64 stored in DB if disk file was lost
app.get('/uploads/:filename', (req, res) => {
  const safeName = path.basename(req.params.filename);
  const filePath = path.join(UPLOADS_DIR, safeName);
  if (fs.existsSync(filePath)) {
    return res.sendFile(filePath);
  }
  const record = db.getFileByStoredName(safeName);
  if (record && record.data_base64) {
    try {
      const buf = Buffer.from(record.data_base64, 'base64');
      try {
        fs.writeFileSync(filePath, buf);
      } catch {}
      res.setHeader('Content-Type', record.mime_type || 'application/octet-stream');
      return res.send(buf);
    } catch (err) {
      console.error('Error serving fallback file:', err);
    }
  }
  return res.status(404).json({ error: 'File not found on server' });
});
app.use('/uploads', express.static(UPLOADS_DIR));

// WebSocket Rooms
interface ClientMeta {
  ws: WebSocket;
  code: string;
  clientId: string;
  clientColor: string;
  isAlive: boolean;
}

const rooms = new Map<string, Set<ClientMeta>>();

const wss = new WebSocketServer({ server, path: '/ws' });

function getUniquePresenceCount(code: string): number {
  const room = rooms.get(code);
  if (!room) return 0;
  const uniqueClients = new Set<string>();
  for (const meta of room) {
    if (meta.ws.readyState === WebSocket.OPEN && meta.clientId) {
      uniqueClients.add(meta.clientId);
    }
  }
  return uniqueClients.size;
}

function broadcastToRoom(code: string, message: any, excludeWs?: WebSocket) {
  const room = rooms.get(code);
  if (!room) return;
  const payload = JSON.stringify(message);
  for (const client of room) {
    if (client.ws !== excludeWs && client.ws.readyState === WebSocket.OPEN) {
      try {
        client.ws.send(payload);
      } catch (err) {
        console.error('WS send error:', err);
      }
    }
  }
}

function sendToClientInRoom(code: string, targetClientId: string, message: any): boolean {
  const room = rooms.get(code);
  if (!room) return false;
  const payload = JSON.stringify(message);
  let sent = false;
  for (const client of room) {
    if (client.clientId === targetClientId && client.ws.readyState === WebSocket.OPEN) {
      try {
        client.ws.send(payload);
        sent = true;
      } catch (err) {
        console.error('WS direct send error:', err);
      }
    }
  }
  return sent;
}

function broadcastPresence(code: string) {
  const count = getUniquePresenceCount(code);
  broadcastToRoom(code, {
    type: 'presence',
    count,
    viewers: count
  });
}

// Heartbeat interval to terminate dead/stale connections so presence stays accurate
const heartbeatInterval = setInterval(() => {
  for (const [code, room] of rooms.entries()) {
    let changed = false;
    for (const meta of Array.from(room)) {
      if (!meta.isAlive || meta.ws.readyState !== WebSocket.OPEN) {
        room.delete(meta);
        try { meta.ws.terminate(); } catch {}
        changed = true;
        continue;
      }
      meta.isAlive = false;
      try { meta.ws.ping(); } catch {}
    }
    if (room.size === 0) {
      rooms.delete(code);
    } else if (changed) {
      broadcastPresence(code);
    }
  }
}, 25000);

wss.on('close', () => {
  clearInterval(heartbeatInterval);
});

const USER_COLORS = [
  '#B600A8', '#7621B0', '#BE4C00', '#00A8B6', '#10B981', '#F59E0B', '#3B82F6', '#EC4899'
];

function hashPassword(password: string, salt = ''): string {
  return crypto.createHash('sha256').update(`${salt}:${password}`).digest('hex');
}

wss.on('connection', (ws) => {
  let currentMeta: ClientMeta | null = null;

  ws.on('pong', () => {
    if (currentMeta) {
      currentMeta.isAlive = true;
    }
  });

  ws.on('message', (data) => {
    try {
      const msg = JSON.parse(data.toString());

      if (msg.type === 'ping') {
        if (currentMeta) currentMeta.isAlive = true;
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'pong', timestamp: Date.now() }));
        }
        return;
      }

      if (msg.type === 'join') {
        const code = normalizeCode(msg.code || 'home');
        const clientId = msg.clientId || Math.random().toString(36).substring(2, 9);
        const color = USER_COLORS[Math.floor(Math.random() * USER_COLORS.length)];

        // Clean up from previous room if any
        if (currentMeta) {
          const oldRoom = rooms.get(currentMeta.code);
          if (oldRoom) {
            oldRoom.delete(currentMeta);
            if (oldRoom.size === 0) {
              rooms.delete(currentMeta.code);
            } else {
              broadcastPresence(currentMeta.code);
            }
          }
        }

        if (!rooms.has(code)) {
          rooms.set(code, new Set());
        }
        const roomSet = rooms.get(code)!;
        // Purge any stale duplicate connection from the exact same clientId
        for (const existing of Array.from(roomSet)) {
          if (existing.clientId === clientId && existing.ws !== ws) {
            try { existing.ws.close(); } catch {}
            roomSet.delete(existing);
          }
        }
        currentMeta = { ws, code, clientId, clientColor: color, isAlive: true };
        roomSet.add(currentMeta);

        const presenceCount = getUniquePresenceCount(code);

        // Send welcome
        ws.send(JSON.stringify({
          type: 'joined',
          code,
          clientId,
          color,
          presence: presenceCount
        }));

        // Send chat history
        const chatHistory = db.getChatMessages(code);
        ws.send(JSON.stringify({
          type: 'chat_history',
          messages: chatHistory
        }));

        broadcastPresence(code);
      } else if (msg.type === 'chat_message') {
        if (currentMeta && typeof msg.text === 'string' && msg.text.trim()) {
          const savedMsg = db.addChatMessage(currentMeta.code, {
            sender_id: currentMeta.clientId,
            sender_name: msg.senderName || 'Peer',
            color: currentMeta.clientColor,
            text: msg.text.trim()
          });
          broadcastToRoom(currentMeta.code, {
            type: 'chat_message',
            message: savedMsg
          });
        }
      } else if (msg.type === 'user_typing') {
        if (currentMeta) {
          broadcastToRoom(currentMeta.code, {
            type: 'user_typing',
            senderId: currentMeta.clientId,
            senderName: msg.senderName || 'Peer'
          }, ws);
        }
      } else if (msg.type === 'call_signal') {
        if (currentMeta) {
          const signalPayload = {
            type: 'call_signal',
            signalType: msg.signalType,
            from: currentMeta.clientId,
            fromColor: currentMeta.clientColor,
            fromName: msg.fromName || 'Peer',
            callMode: msg.callMode || 'video',
            targetId: msg.targetId,
            data: msg.data
          };

          if (msg.targetId) {
            const delivered = sendToClientInRoom(currentMeta.code, msg.targetId, signalPayload);
            if (!delivered) {
              broadcastToRoom(currentMeta.code, signalPayload, ws);
            }
          } else {
            broadcastToRoom(currentMeta.code, signalPayload, ws);
          }
        }
      } else if (msg.type === 'caption_message') {
        if (currentMeta) {
          broadcastToRoom(currentMeta.code, {
            type: 'caption_message',
            fromName: msg.fromName || 'Peer',
            text: msg.text,
            timestamp: Date.now()
          }, ws);
        }
      } else if (msg.type === 'page_update' || msg.type === 'content_change') {
        if (currentMeta) {
          const updatePayload = {
            type: 'page_update',
            code: currentMeta.code,
            content: msg.content,
            mode: msg.mode,
            title: msg.title,
            encryption_salt: msg.encryption_salt,
            is_encrypted: msg.is_encrypted,
            clientId: currentMeta.clientId,
            senderId: currentMeta.clientId,
            updatedAt: Date.now()
          };
          broadcastToRoom(currentMeta.code, updatePayload, ws);
        }
      } else if (msg.type === 'cursor') {
        if (currentMeta) {
          broadcastToRoom(currentMeta.code, {
            type: 'cursor',
            senderId: currentMeta.clientId,
            color: currentMeta.clientColor,
            cursor: msg.cursor
          }, ws);
        }
      } else if (msg.type === 'file_uploaded') {
        if (currentMeta) {
          broadcastToRoom(currentMeta.code, {
            type: 'file_uploaded',
            senderId: currentMeta.clientId
          }, ws);
        }
      } else if (msg.type === 'file_deleted') {
        if (currentMeta) {
          broadcastToRoom(currentMeta.code, {
            type: 'file_deleted',
            fileId: msg.fileId,
            senderId: currentMeta.clientId
          }, ws);
        }
      }
    } catch (e) {
      console.error('Malformed WS message', e);
    }
  });

  ws.on('close', () => {
    if (currentMeta) {
      const leavingClientId = currentMeta.clientId;
      const roomCode = currentMeta.code;
      const room = rooms.get(roomCode);
      if (room) {
        room.delete(currentMeta);
        if (room.size === 0) {
          rooms.delete(roomCode);
        } else {
          // Only notify meet_leave if this clientId has no remaining open sockets in this room
          const stillHere = Array.from(room).some(
            m => m.clientId === leavingClientId && m.ws.readyState === WebSocket.OPEN
          );
          if (!stillHere) {
            broadcastToRoom(roomCode, {
              type: 'call_signal',
              signalType: 'meet_leave',
              from: leavingClientId
            });
          }
          broadcastPresence(roomCode);
        }
      }
    }
  });
});

// REST API ROUTES

// Health check
app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok', name: 'Padly', timestamp: Date.now() });
});

// Generate random 4-digit nearby code
app.get('/api/nearby-code', (_req, res) => {
  let code = '';
  for (let attempt = 0; attempt < 20; attempt++) {
    const num = Math.floor(1000 + Math.random() * 9000).toString();
    if (!db.getPage(num)) {
      code = num;
      break;
    }
  }
  if (!code) code = Math.floor(1000 + Math.random() * 9000).toString();
  res.json({ code });
});

// Recent pads list
app.get('/api/recent-pads', (_req, res) => {
  const pads = db.getRecentPads(8);
  res.json(pads);
});

// Specific sub-routes MUST precede the catch-all /api/pages/*

// Get files for page
app.get('/api/pages/*/files', (req, res) => {
  const rawCode = req.params[0] || 'home';
  const files = db.getFiles(rawCode);
  res.json(files);
});

// Delete single file (nested route used by frontend)
app.delete('/api/pages/*/files/:fileId', (req, res) => {
  const rawCode = req.params[0] || 'home';
  const fileId = req.params.fileId;
  const deleted = db.deleteFile(fileId);
  if (deleted) {
    broadcastToRoom(normalizeCode(rawCode), {
      type: 'file_deleted',
      fileId
    });
    res.json({ success: true });
  } else {
    res.status(404).json({ error: 'File not found' });
  }
});

// Get chats for page
app.get('/api/pages/*/chats', (req, res) => {
  const rawCode = req.params[0] || 'home';
  const chats = db.getChatMessages(rawCode);
  res.json(chats);
});

// Get version history
app.get('/api/pages/*/versions', (req, res) => {
  const rawCode = req.params[0] || 'home';
  const versions = db.getVersions(rawCode);
  res.json(versions);
});

// Lock page with client-side encrypted content
app.post('/api/pages/*/lock', (req, res) => {
  const rawCode = req.params[0] || 'home';
  const { password, encryption_salt, content } = req.body || {};
  if (!password || !encryption_salt) {
    return res.status(400).json({ error: 'Password and encryption_salt are required' });
  }
  const saved = db.savePage(rawCode, {
    is_encrypted: true,
    encryption_salt,
    password_hash: hashPassword(password, encryption_salt),
    content: content !== undefined ? content : ''
  });
  broadcastToRoom(normalizeCode(rawCode), {
    type: 'page_update',
    code: normalizeCode(rawCode),
    content: saved.content,
    is_encrypted: true,
    encryption_salt: saved.encryption_salt,
    updatedAt: saved.updated_at
  });
  res.json({ success: true, page: saved });
});

// Unlock page and remove encryption
app.post('/api/pages/*/unlock', (req, res) => {
  const rawCode = req.params[0] || 'home';
  const { password, content } = req.body || {};
  const page = db.getPage(rawCode);
  if (!page) {
    return res.status(404).json({ error: 'Page not found' });
  }
  const expectedHash = hashPassword(password || '', page.encryption_salt || '');
  if (page.password_hash && page.password_hash !== expectedHash) {
    return res.status(401).json({ success: false, error: 'Incorrect password' });
  }
  const saved = db.savePage(rawCode, {
    is_encrypted: false,
    encryption_salt: undefined,
    password_hash: undefined,
    ...(content !== undefined ? { content } : {})
  });
  res.json({ success: true, page: saved });
});

// Download all files as ZIP
app.get('/api/pages/*/zip', (req, res) => {
  const rawCode = req.params[0] || 'home';
  const files = db.getFiles(rawCode);

  if (files.length === 0) {
    return res.status(404).json({ error: 'No files to download for this pad' });
  }

  res.attachment(`padly_${normalizeCode(rawCode).replace(/\//g, '_')}_files.zip`);
  const archive = archiver('zip', { zlib: { level: 9 } });

  archive.on('error', (err) => {
    res.status(500).send({ error: err.message });
  });

  archive.pipe(res);

  for (const file of files) {
    const filePath = path.join(UPLOADS_DIR, file.stored_name);
    if (fs.existsSync(filePath)) {
      archive.file(filePath, { name: file.filename });
    } else {
      const fullRecord = db.getFileByStoredName(file.stored_name);
      if (fullRecord?.data_base64) {
        archive.append(Buffer.from(fullRecord.data_base64, 'base64'), { name: file.filename });
      }
    }
  }

  archive.finalize();
});

// Get page details
app.get('/api/pages/*', (req, res) => {
  const rawCode = req.params[0] || 'home';
  const page = db.getPage(rawCode);

  if (!page) {
    return res.status(200).json({
      exists: false,
      code: normalizeCode(rawCode),
      content: '',
      title: normalizeCode(rawCode).split('/').pop() || 'Untitled'
    });
  }

  // Record view count
  const recorded = db.recordPageView(rawCode);
  if (!recorded) {
    return res.status(410).json({
      error: 'This pad burned after reading and has been erased.',
      burned: true
    });
  }

  res.json({
    exists: true,
    ...recorded
  });
});

// Save page content
app.put('/api/pages/*', (req, res) => {
  const rawCode = req.params[0] || 'home';
  const payload = req.body || {};
  const { clientId, ...pageFields } = payload;

  const saved = db.savePage(rawCode, pageFields);
  const normCode = normalizeCode(rawCode);

  // Broadcast live update to any other peers viewing this page
  if (pageFields.content !== undefined) {
    broadcastToRoom(normCode, {
      type: 'page_update',
      code: normCode,
      content: saved.content,
      mode: saved.mode,
      title: saved.title,
      is_encrypted: saved.is_encrypted,
      encryption_salt: saved.encryption_salt,
      clientId: clientId || '',
      senderId: clientId || '',
      updatedAt: saved.updated_at
    });
  }

  res.json({ success: true, page: saved });
});

// Delete page
app.delete('/api/pages/*', (req, res) => {
  const rawCode = req.params[0];
  db.deletePage(rawCode);
  res.json({ success: true });
});

// File upload
app.post('/api/pages/*/files', upload.array('files', 10), (req, res) => {
  const rawCode = req.params[0] || 'home';
  const uploadedFiles = req.files as Express.Multer.File[];

  if (!uploadedFiles || uploadedFiles.length === 0) {
    return res.status(400).json({ error: 'No files uploaded' });
  }

  const addedRecords = [];
  for (const file of uploadedFiles) {
    let dataBase64: string | undefined;
    try {
      if (file.size <= MAX_INLINE_BACKUP_BYTES && fs.existsSync(file.path)) {
        dataBase64 = fs.readFileSync(file.path).toString('base64');
      }
    } catch (err) {
      console.warn('Could not create inline backup for file:', file.originalname, err);
    }

    const record = db.addFile(rawCode, {
      filename: file.originalname,
      stored_name: file.filename,
      mime_type: file.mimetype || 'application/octet-stream',
      size: file.size,
      url: `/uploads/${file.filename}`,
      data_base64: dataBase64
    });

    const { data_base64: _omit, ...publicRecord } = record;
    addedRecords.push(publicRecord);
  }

  // Broadcast to peers (include senderId so uploader doesn't get a duplicate toast)
  const uploaderId = (req.headers['x-client-id'] as string) || (req.body && req.body.clientId) || '';
  broadcastToRoom(normalizeCode(rawCode), {
    type: 'file_uploaded',
    files: addedRecords,
    senderId: uploaderId
  });

  res.json({ success: true, files: addedRecords });
});

// Delete single file (legacy flat route)
app.delete('/api/files/:id', (req, res) => {
  const fileId = req.params.id;
  const pageCode = db.getFileCode(fileId);
  const deleted = db.deleteFile(fileId);
  if (deleted) {
    if (pageCode) {
      broadcastToRoom(normalizeCode(pageCode), {
        type: 'file_deleted',
        fileId
      });
    }
    res.json({ success: true });
  } else {
    res.status(404).json({ error: 'File not found' });
  }
});

// Restore version
app.post('/api/pages/*/restore', (req, res) => {
  const rawCode = req.params[0] || 'home';
  const { versionId } = req.body;
  if (!versionId) return res.status(400).json({ error: 'versionId required' });

  const restored = db.restoreVersion(rawCode, versionId);
  if (!restored) return res.status(404).json({ error: 'Version not found' });

  const normCode = normalizeCode(rawCode);
  // Broadcast restoration to all clients in the room
  broadcastToRoom(normCode, {
    type: 'page_update',
    code: normCode,
    content: restored.content,
    mode: restored.mode,
    title: restored.title,
    restored: true,
    updatedAt: restored.updated_at
  });

  res.json({ success: true, page: restored });
});

// In production, serve Vite dist if present
const distCandidates = [
  path.resolve(process.cwd(), 'dist'),
  path.resolve(process.cwd(), '../frontend/dist'),
  path.resolve(process.cwd(), 'frontend/dist')
];

for (const distPath of distCandidates) {
  if (fs.existsSync(distPath)) {
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
    break;
  }
}

server.listen(PORT, () => {
  console.log(`🚀 Padly server running on http://localhost:${PORT}`);
});
