const express = require('express');
const http = require('http');
const socketIo = require('socket.io');
const cors = require('cors');
const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const { v4: uuidv4 } = require('uuid');
require('dotenv').config();

const app = express();
const server = http.createServer(app);
const io = socketIo(server, {
  cors: {
    origin: "http://localhost:3000",
    methods: ["GET", "POST"]
  }
});

app.use(cors());
app.use(express.json());

// MongoDB Connection
mongoose.connect(process.env.MONGODB_URI || 'mongodb://localhost:27017/zomm', {
  useNewUrlParser: true,
  useUnifiedTopology: true,
});

// User Schema
const userSchema = new mongoose.Schema({
  username: { type: String, required: true, unique: true },
  email: { type: String, required: true, unique: true },
  password: { type: String, required: true },
});

const User = mongoose.model('User', userSchema);

// Room Schema
const roomSchema = new mongoose.Schema({
  roomId: { type: String, required: true, unique: true },
  hostId: { type: String, required: true },
  participants: [{ userId: String, username: String, socketId: String }],
  isLocked: { type: Boolean, default: false },
  createdAt: { type: Date, default: Date.now },
});

const Room = mongoose.model('Room', roomSchema);

// Auth Routes
app.post('/api/register', async (req, res) => {
  try {
    const { username, email, password } = req.body;
    const hashedPassword = await bcrypt.hash(password, 10);
    const user = new User({ username, email, password: hashedPassword });
    await user.save();
    const token = jwt.sign({ userId: user._id }, process.env.JWT_SECRET || 'secret');
    res.json({ token, user: { id: user._id, username, email } });
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

app.post('/api/login', async (req, res) => {
  try {
    const { email, password } = req.body;
    const user = await User.findOne({ email });
    if (!user || !await bcrypt.compare(password, user.password)) {
      return res.status(401).json({ error: 'Invalid credentials' });
    }
    const token = jwt.sign({ userId: user._id }, process.env.JWT_SECRET || 'secret');
    res.json({ token, user: { id: user._id, username: user.username, email } });
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

// Room Routes
app.post('/api/create-room', async (req, res) => {
  try {
    const roomId = uuidv4();
    const { hostId } = req.body;
    const room = new Room({ roomId, hostId, participants: [] });
    await room.save();
    res.json({ roomId });
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

// Socket.io Connection
const rooms = new Map();

io.on('connection', (socket) => {
  console.log('User connected:', socket.id);

  socket.on('join-room', async ({ roomId, userId, username }) => {
    socket.join(roomId);
    
    if (!rooms.has(roomId)) {
      rooms.set(roomId, { participants: [], host: null, isLocked: false });
    }
    
    const room = rooms.get(roomId);
    const participant = { userId, username, socketId: socket.id };
    
    if (room.participants.length === 0) {
      room.host = userId;
    }
    
    room.participants.push(participant);
    
    socket.to(roomId).emit('user-joined', participant);
    socket.emit('room-users', room.participants);
    
    console.log(`${username} joined room ${roomId}`);
  });

  socket.on('offer', ({ offer, to, from }) => {
    socket.to(to).emit('offer', { offer, from });
  });

  socket.on('answer', ({ answer, to, from }) => {
    socket.to(to).emit('answer', { answer, from });
  });

  socket.on('ice-candidate', ({ candidate, to, from }) => {
    socket.to(to).emit('ice-candidate', { candidate, from });
  });

  socket.on('chat-message', ({ roomId, message, username }) => {
    io.to(roomId).emit('chat-message', { message, username, timestamp: new Date() });
  });

  socket.on('toggle-audio', ({ roomId, userId, isAudioOn }) => {
    socket.to(roomId).emit('user-audio-toggle', { userId, isAudioOn });
  });

  socket.on('toggle-video', ({ roomId, userId, isVideoOn }) => {
    socket.to(roomId).emit('user-video-toggle', { userId, isVideoOn });
  });

  socket.on('screen-share', ({ roomId, userId, isSharing }) => {
    socket.to(roomId).emit('user-screen-share', { userId, isSharing });
  });

  socket.on('reaction', ({ roomId, reaction, username }) => {
    io.to(roomId).emit('reaction', { reaction, username });
  });

  socket.on('remove-user', ({ roomId, targetUserId, hostId }) => {
    const room = rooms.get(roomId);
    if (room && room.host === hostId) {
      const targetSocket = room.participants.find(p => p.userId === targetUserId);
      if (targetSocket) {
        io.to(targetSocket.socketId).emit('removed-from-room');
        socket.to(targetSocket.socketId).emit('disconnect');
      }
    }
  });

  socket.on('lock-room', ({ roomId, hostId, isLocked }) => {
    const room = rooms.get(roomId);
    if (room && room.host === hostId) {
      room.isLocked = isLocked;
      socket.to(roomId).emit('room-locked', { isLocked });
    }
  });

  socket.on('disconnect', () => {
    console.log('User disconnected:', socket.id);
    
    rooms.forEach((room, roomId) => {
      const participantIndex = room.participants.findIndex(p => p.socketId === socket.id);
      if (participantIndex !== -1) {
        const participant = room.participants[participantIndex];
        room.participants.splice(participantIndex, 1);
        socket.to(roomId).emit('user-left', participant);
        
        if (room.participants.length === 0) {
          rooms.delete(roomId);
        } else if (room.host === participant.userId && room.participants.length > 0) {
          room.host = room.participants[0].userId;
          io.to(roomId).emit('new-host', room.participants[0]);
        }
      }
    });
  });
});

const PORT = process.env.PORT || 5000;
server.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});