// Basic WebRTC + Socket.IO signaling for 1:1 calls

const statusText = document.getElementById('status-text');
const roomLabel = document.getElementById('room-label'); // May not exist in simplified UI
const roomInput = document.getElementById('room-id');
const audioOnlyCheckbox = document.getElementById('audio-only');
const joinBtn = document.getElementById('join-btn');
const leaveBtn = document.getElementById('leave-btn');
const copyLinkBtn = document.getElementById('copy-link');
const toggleMicBtn = document.getElementById('toggle-mic');
const toggleCameraBtn = document.getElementById('toggle-camera');

const localVideo = document.getElementById('local-video');
const remoteVideo = document.getElementById('remote-video');
const localPlaceholder = document.getElementById('local-placeholder');
const remotePlaceholder = document.getElementById('remote-placeholder');
const iceDescEl = document.getElementById('ice-desc'); // May not exist in simplified UI

let socket;
let currentRoomId = null;
let localStream = null;
let peerConnection = null;
let isCaller = false;
let iceServers = null; // Will be loaded dynamically
let currentPeerId = null; // Track current peer for ICE restart

// Dynamic ICE servers loading with retry logic
async function getIceServers(retryCount = 0) {
  if (iceServers) {
    return iceServers; // Cache for the session
  }

  const maxRetries = 3;
  const retryDelay = 1000; // 1 second

  try {
    // Create abort controller for timeout (fallback for browsers without AbortSignal.timeout)
    let abortController;
    let timeoutId;
    if (typeof AbortSignal !== 'undefined' && AbortSignal.timeout) {
      abortController = { signal: AbortSignal.timeout(10000) };
    } else {
      abortController = new AbortController();
      timeoutId = setTimeout(() => abortController.abort(), 10000);
    }

    const response = await fetch('/api/turn-credentials', {
      method: 'GET',
      headers: {
        'Content-Type': 'application/json'
      },
      signal: abortController.signal
    });
    
    if (timeoutId) clearTimeout(timeoutId);
    
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}: ${response.statusText}`);
    }
    
    const data = await response.json();
    if (!data.iceServers || !Array.isArray(data.iceServers)) {
      throw new Error('Invalid ICE servers response');
    }
    
    iceServers = data.iceServers;
    console.log('Loaded ICE servers:', iceServers);
    return iceServers;
  } catch (err) {
    console.warn(`Failed to load TURN credentials (attempt ${retryCount + 1}/${maxRetries}):`, err);
    
    // Retry logic
    if (retryCount < maxRetries && err.name !== 'AbortError') {
      await new Promise(resolve => setTimeout(resolve, retryDelay * (retryCount + 1)));
      return getIceServers(retryCount + 1);
    }
    
    // Fallback to public STUN servers after all retries failed
    console.warn('Using STUN fallback after all retries failed');
    const fallbackServers = [
      { urls: 'stun:stun.l.google.com:19302' },
      { urls: 'stun:stun1.l.google.com:19302' }
    ];
    iceServers = fallbackServers;
    return fallbackServers;
  }
}

function updateStatus(text) {
  statusText.textContent = text;
}

function setRoomLabel(roomId) {
  if (roomLabel) {
    roomLabel.textContent = roomId ? `room: ${roomId}` : '';
  }
}

function getRoomIdFromURL() {
  const url = new URL(window.location.href);
  return url.searchParams.get('room') || '';
}

function setRoomIdInURL(roomId) {
  const url = new URL(window.location.href);
  if (roomId) {
    url.searchParams.set('room', roomId);
  } else {
    url.searchParams.delete('room');
  }
  window.history.replaceState({}, '', url.toString());
}

function genRandomRoomId() {
  const base = Math.random().toString(36).slice(2, 8);
  return `room-${base}`;
}

function enableCallControls(enabled) {
  leaveBtn.disabled = !enabled;
  toggleMicBtn.disabled = !enabled;
  toggleCameraBtn.disabled = !enabled;
}

function showVideoPlaceholders() {
  if (localPlaceholder) localPlaceholder.style.display = localStream ? 'none' : 'block';
  if (remotePlaceholder) remotePlaceholder.style.display = remoteVideo.srcObject ? 'none' : 'block';
}

function setupSocketIfNeeded() {
  if (socket && socket.connected) return;
  
  // Configure Socket.IO with auto-reconnect
  socket = io({
    reconnection: true,
    reconnectionDelay: 1000,
    reconnectionDelayMax: 5000,
    reconnectionAttempts: Infinity,
    timeout: 20000,
    transports: ['websocket', 'polling'] // Fallback to polling if websocket fails
  });

  socket.on('connect', () => {
    console.log('Socket connected:', socket.id);
    updateStatus('Connected to server');
    
    // Restore room state after reconnection
    if (currentRoomId) {
      console.log('Rejoining room after reconnect:', currentRoomId);
      socket.emit('join', currentRoomId);
      
      // If we had a peer connection, we may need to restart it
      if (peerConnection && currentPeerId) {
        const state = peerConnection.iceConnectionState;
        if (state === 'failed' || state === 'disconnected' || state === 'closed') {
          console.log('Peer connection in bad state, restarting...');
          handleIceRestart().catch((err) => {
            console.error('Failed to restart after reconnect:', err);
          });
        }
      }
    }
  });

  socket.on('disconnect', (reason) => {
    console.log('Socket disconnected:', reason);
    if (reason === 'io server disconnect') {
      // Server disconnected, need to manually reconnect
      socket.connect();
    } else {
      updateStatus('Reconnecting...');
    }
  });

  socket.on('reconnect', (attemptNumber) => {
    console.log('Socket reconnected after', attemptNumber, 'attempts');
    updateStatus('Reconnected');
  });

  socket.on('reconnect_attempt', (attemptNumber) => {
    console.log('Reconnection attempt', attemptNumber);
    updateStatus(`Reconnecting... (attempt ${attemptNumber})`);
  });

  socket.on('reconnect_error', (error) => {
    console.error('Reconnection error:', error);
  });

  socket.on('reconnect_failed', () => {
    console.error('Reconnection failed');
    updateStatus('Connection lost. Please refresh the page.');
  });

  socket.on('room-info', async ({ peers }) => {
    console.log('Room info, peers:', peers);
    // If there is already someone in the room, start negotiation as caller
    if (peers && peers.length > 0 && !peerConnection) {
      isCaller = true;
      currentPeerId = peers[0];
      await ensurePeerConnection();
      await makeOffer(peers[0]);
    }
  });

  socket.on('peer-joined', ({ socketId }) => {
    console.log('Peer joined room:', socketId);
    // For simplicity we only support 1:1, so nothing to do here
  });

  socket.on('peer-left', ({ socketId }) => {
    console.log('Peer left room:', socketId);
    if (remoteVideo.srcObject) {
      remoteVideo.srcObject = null;
      showVideoPlaceholders();
    }
    updateStatus('Remote participant left. Waiting for someone to join.');
  });

  socket.on('signal', async ({ from, data }) => {
    if (!peerConnection) {
      await ensurePeerConnection();
    }

    // Track peer ID for ICE restart
    if (!currentPeerId) {
      currentPeerId = from;
    }

    if (data.type === 'offer') {
      console.log('Received offer from', from);
      currentPeerId = from;
      
      // Check if this is an ICE restart (offer with iceRestart flag)
      const isIceRestart = data.sdp && data.sdp.includes('ice-ufrag') && 
                          peerConnection.remoteDescription !== null;
      
      try {
        await peerConnection.setRemoteDescription(new RTCSessionDescription(data));
        const answer = await peerConnection.createAnswer();
        await peerConnection.setLocalDescription(answer);
        sendSignal({ targetId: from, data: peerConnection.localDescription });
        
        if (isIceRestart) {
          updateStatus('Reconnecting...');
        }
      } catch (err) {
        console.error('Error handling offer:', err);
        // If setting remote description fails, try ICE restart
        if (err.name === 'InvalidStateError' || err.name === 'OperationError') {
          console.log('Attempting ICE restart due to offer error');
          await handleIceRestart();
        }
      }
    } else if (data.type === 'answer') {
      console.log('Received answer from', from);
      currentPeerId = from;
      
      try {
        await peerConnection.setRemoteDescription(new RTCSessionDescription(data));
      } catch (err) {
        console.error('Error handling answer:', err);
        if (err.name === 'InvalidStateError' || err.name === 'OperationError') {
          console.log('Attempting ICE restart due to answer error');
          await handleIceRestart();
        }
      }
    } else if (data.candidate) {
      try {
        await peerConnection.addIceCandidate(new RTCIceCandidate(data.candidate));
      } catch (err) {
        // Ignore errors for duplicate or stale candidates
        if (err.name !== 'OperationError' && err.name !== 'InvalidStateError') {
          console.error('Error adding received ICE candidate', err);
        }
      }
    }
  });
}

function sendSignal({ targetId, data }) {
  if (!socket || !currentRoomId) return;
  socket.emit('signal', { roomId: currentRoomId, targetId, data });
}

async function ensureLocalStream() {
  if (localStream) return localStream;
  const audioOnly = audioOnlyCheckbox.checked;
  try {
    // Enhanced audio constraints for aggressive echo cancellation
    // Enable all processing features to prevent echo while maintaining voice quality
    const audioConstraints = {
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
      // Chrome/Edge specific enhanced echo cancellation
      googEchoCancellation: true,
      googAutoGainControl: true,
      googNoiseSuppression: true,
      googHighpassFilter: true,
      googTypingNoiseDetection: true,
      googNoiseReduction: true,
      // Acoustic echo cancellation mode (more aggressive)
      googEchoCancellation2: true,
      googDAEchoCancellation: true,  // Double-talk aware echo cancellation
      // Mobile-specific optimizations
      channelCount: 1,
      sampleRate: 48000,
      latency: 0.01,
      sampleSize: 16,
      // Additional echo reduction
      suppressLocalAudioPlayback: true  // Prevents local audio from being captured
    };

    // Ensure local video is always muted to prevent feedback
    if (localVideo) {
      localVideo.muted = true;
    }

    // Mobile-optimized video constraints
    const isMobile = /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent);
    const videoConstraints = audioOnly
      ? false
      : isMobile
      ? {
          // Lower resolution for mobile to save bandwidth and improve performance
          width: { ideal: 640, max: 1280 },
          height: { ideal: 480, max: 720 },
          frameRate: { ideal: 24, max: 30 },
          facingMode: 'user' // Front camera on mobile
        }
      : {
          width: { ideal: 1280, max: 1920 },
          height: { ideal: 720, max: 1080 },
          frameRate: { ideal: 30, max: 60 }
        };

    try {
      localStream = await navigator.mediaDevices.getUserMedia({
        audio: audioConstraints,
        video: videoConstraints
      });
    } catch (err) {
      // Fallback: try with simpler constraints if enhanced ones fail
      console.warn('Enhanced audio constraints failed, trying fallback:', err);
      const fallbackAudioConstraints = {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
        channelCount: 1,
        sampleRate: 48000
      };
      localStream = await navigator.mediaDevices.getUserMedia({
        audio: fallbackAudioConstraints,
        video: videoConstraints
      });
    }

    // Verify and enforce echo cancellation on audio tracks
    const audioTracks = localStream.getAudioTracks();
    audioTracks.forEach((track) => {
      const settings = track.getSettings();
      console.log('Audio track settings:', {
        echoCancellation: settings.echoCancellation,
        noiseSuppression: settings.noiseSuppression,
        autoGainControl: settings.autoGainControl,
        sampleRate: settings.sampleRate,
        channelCount: settings.channelCount
      });
      
      // Aggressively enforce echo cancellation constraints
      const enforcedConstraints = {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
        googEchoCancellation: true,
        googDAEchoCancellation: true
      };
      
      track.applyConstraints(enforcedConstraints).catch((err) => {
        console.warn('Could not apply all audio constraints, trying basic set:', err);
        // Fallback to basic echo cancellation
        track.applyConstraints({
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true
        }).catch((fallbackErr) => {
          console.warn('Could not apply basic audio constraints:', fallbackErr);
        });
      });
    });

    localVideo.srcObject = localStream;
    // Ensure local video stays muted to prevent echo
    localVideo.muted = true;
    showVideoPlaceholders();
    enableCallControls(true);
    updateStatus(audioOnly ? 'Joined with audio only.' : 'Camera + mic active.');
    return localStream;
  } catch (err) {
    console.error('Error accessing media devices', err);
    updateStatus('Cannot access camera/mic. Check permissions.');
    throw err;
  }
}

async function ensurePeerConnection() {
  if (peerConnection) return peerConnection;

  // Load ICE servers dynamically
  const servers = await getIceServers();
  peerConnection = new RTCPeerConnection({ iceServers: servers });

  // Setup all event handlers
  setupPeerConnectionHandlers();

  const stream = await ensureLocalStream();
  for (const track of stream.getTracks()) {
    peerConnection.addTrack(track, stream);
  }

  // Tune media send parameters for better perceived quality
  try {
    const senders = peerConnection.getSenders();
    senders.forEach((sender) => {
      if (!sender.track) return;
      const params = sender.getParameters();
      if (!params.encodings || !params.encodings.length) {
        params.encodings = [{}];
      }
      const encoding = params.encodings[0];

      if (sender.track.kind === 'video') {
        // Target up to ~1.2 Mbps video; browser will adapt down if needed
        encoding.maxBitrate = 1_200_000; // in bits per second
      } else if (sender.track.kind === 'audio') {
        // Slightly higher audio bitrate for more stable voice
        encoding.maxBitrate = 128_000;
      }

      sender.setParameters(params).catch((err) => {
        console.warn('Failed to apply RTP sender parameters', err);
      });
    });
  } catch (err) {
    console.warn('Error tuning sender parameters', err);
  }

  return peerConnection;
}

async function makeOffer(targetId) {
  if (!peerConnection) await ensurePeerConnection();
  currentPeerId = targetId; // Track peer for ICE restart
  const offer = await peerConnection.createOffer();
  await peerConnection.setLocalDescription(offer);
  sendSignal({ targetId, data: offer });
  updateStatus('Calling remote peer...');
}

// ICE Restart handler for network changes with retry logic
async function handleIceRestart(retryCount = 0) {
  const maxRetries = 3;
  
  if (!peerConnection || !currentRoomId || !currentPeerId) {
    console.log('Cannot restart ICE: missing connection or peer info');
    if (retryCount < maxRetries && currentRoomId) {
      // Try to re-establish connection
      console.log('Attempting to re-establish connection...');
      await new Promise(resolve => setTimeout(resolve, 1000 * (retryCount + 1)));
      return handleIceRestart(retryCount + 1);
    }
    return;
  }

  console.log(`Starting ICE restart... (attempt ${retryCount + 1})`);
  updateStatus('Reconnecting due to network change...');

  try {
    // Save current stream
    const savedStream = localStream;
    
    // Close old connection
    peerConnection.close();
    peerConnection = null;

    // Reload ICE servers (in case TURN credentials expired)
    iceServers = null;
    const servers = await getIceServers();

    // Create new peer connection with fresh ICE servers
    peerConnection = new RTCPeerConnection({ iceServers: servers });

    // Re-attach event handlers
    setupPeerConnectionHandlers();

    // Re-add tracks from saved stream
    if (savedStream) {
      for (const track of savedStream.getTracks()) {
        peerConnection.addTrack(track, savedStream);
      }
    }

    // Re-apply media parameters
    try {
      const senders = peerConnection.getSenders();
      senders.forEach((sender) => {
        if (!sender.track) return;
        const params = sender.getParameters();
        if (!params.encodings || !params.encodings.length) {
          params.encodings = [{}];
        }
        const encoding = params.encodings[0];

        if (sender.track.kind === 'video') {
          encoding.maxBitrate = 1_200_000;
        } else if (sender.track.kind === 'audio') {
          encoding.maxBitrate = 128_000;
        }

        sender.setParameters(params).catch((err) => {
          console.warn('Failed to apply RTP sender parameters after restart', err);
        });
      });
    } catch (err) {
      console.warn('Error tuning sender parameters after restart', err);
    }

    // Create new offer/answer
    if (isCaller) {
      // We're the caller, create new offer
      const offer = await peerConnection.createOffer({ iceRestart: true });
      await peerConnection.setLocalDescription(offer);
      sendSignal({ targetId: currentPeerId, data: offer });
      updateStatus('Reconnecting...');
    } else {
      // We're the callee, wait for new offer
      updateStatus('Waiting for reconnection...');
    }
  } catch (err) {
    console.error(`Error during ICE restart (attempt ${retryCount + 1}):`, err);
    
    // Retry if we haven't exceeded max retries
    if (retryCount < maxRetries) {
      console.log(`Retrying ICE restart in ${(retryCount + 1) * 2} seconds...`);
      updateStatus(`Reconnection attempt ${retryCount + 2}...`);
      await new Promise(resolve => setTimeout(resolve, 2000 * (retryCount + 1)));
      return handleIceRestart(retryCount + 1);
    }
    
    updateStatus('Reconnection failed. Please try rejoining.');
    throw err;
  }
}

// Setup peer connection event handlers (extracted for reuse)
function setupPeerConnectionHandlers() {
  if (!peerConnection) return;

  peerConnection.onicecandidate = (event) => {
    if (event.candidate && socket && currentRoomId) {
      const candidate = event.candidate;
      socket.emit('signal', {
        roomId: currentRoomId,
        targetId: currentPeerId || null,
        data: { candidate }
      });
    }
  };

  peerConnection.oniceconnectionstatechange = () => {
    const state = peerConnection.iceConnectionState;
    console.log('ICE connection state:', state);
    
    if (state === 'failed' || state === 'disconnected') {
      console.warn('ICE connection failed or disconnected, attempting restart...');
      handleIceRestart().catch((err) => {
        console.error('ICE restart failed:', err);
        updateStatus('Connection lost. Trying to reconnect...');
      });
    } else if (state === 'connected' || state === 'completed') {
      updateStatus('Connected');
    } else if (state === 'checking') {
      updateStatus('Connecting...');
    }
  };

  peerConnection.onconnectionstatechange = () => {
    const state = peerConnection.connectionState;
    console.log('Connection state:', state);
    
    if (state === 'failed') {
      console.warn('Connection failed, attempting ICE restart...');
      handleIceRestart().catch((err) => {
        console.error('ICE restart failed:', err);
        updateStatus('Connection failed. Please try rejoining.');
      });
    } else if (state === 'connected') {
      updateStatus('Connected');
    } else if (state === 'connecting') {
      updateStatus('Connecting...');
    }
  };

  let iceGatheringTimeout = null;
  peerConnection.onicegatheringstatechange = () => {
    const state = peerConnection.iceGatheringState;
    console.log('ICE gathering state:', state);
    
    if (state === 'gathering') {
      iceGatheringTimeout = setTimeout(() => {
        if (peerConnection && peerConnection.iceGatheringState === 'gathering') {
          console.warn('ICE gathering timeout, forcing completion');
          updateStatus('Connection taking longer than expected...');
        }
      }, 30000);
    } else if (state === 'complete') {
      if (iceGatheringTimeout) {
        clearTimeout(iceGatheringTimeout);
        iceGatheringTimeout = null;
      }
    }
  };

  peerConnection.ontrack = (event) => {
    console.log('Got remote track');
    const remoteStream = event.streams[0];
    remoteVideo.srcObject = remoteStream;
    
    remoteVideo.muted = false;
    if (localVideo) {
      localVideo.muted = true;
    }
    
    if (remoteVideo.setSinkId && 'setSinkId' in remoteVideo) {
      remoteVideo.setSinkId('').catch((err) => {
        console.log('Could not set audio sink:', err);
      });
    }
    
    remoteVideo.volume = 1.0;
    showVideoPlaceholders();
  };
}

async function joinRoom() {
  try {
    console.log('joinRoom called');
    let roomId = roomInput.value.trim();
    if (!roomId) {
      roomId = genRandomRoomId();
      roomInput.value = roomId;
    }
    console.log('Room ID:', roomId);

    setupSocketIfNeeded();
    console.log('Socket setup complete');
    
    await ensureLocalStream();
    console.log('Local stream obtained');

    currentRoomId = roomId;
    setRoomLabel(roomId);
    setRoomIdInURL(roomId);
    
    // Save room ID to sessionStorage for reconnection
    sessionStorage.setItem('currentRoomId', roomId);

    updateStatus('Joining room…');
    socket.emit('join', roomId);
    console.log('Emitted join event for room:', roomId);

    joinBtn.disabled = true;
    leaveBtn.disabled = false;
  } catch (err) {
    console.error('Error in joinRoom:', err);
    updateStatus('Failed to join room: ' + err.message);
    throw err;
  }
}

function leaveRoom() {
  if (socket && currentRoomId) {
    socket.emit('leave', currentRoomId);
  }

  if (peerConnection) {
    peerConnection.close();
    peerConnection = null;
  }

  if (localStream) {
    localStream.getTracks().forEach((t) => t.stop());
    localStream = null;
  }

  localVideo.srcObject = null;
  remoteVideo.srcObject = null;
  currentRoomId = null;
  currentPeerId = null;
  isCaller = false;
  
  // Clear sessionStorage
  sessionStorage.removeItem('currentRoomId');

  enableCallControls(false);
  joinBtn.disabled = false;
  setRoomLabel('');
  setRoomIdInURL('');
  showVideoPlaceholders();
  updateStatus('Left call. You can start a new room.');
}

function toggleMic() {
  if (!localStream) return;
  const audioTracks = localStream.getAudioTracks();
  if (!audioTracks.length) return;
  const enabled = !audioTracks[0].enabled;
  audioTracks.forEach((t) => {
    t.enabled = enabled;
  });
  toggleMicBtn.textContent = enabled ? 'Mute' : 'Unmute';
}

function toggleCamera() {
  if (!localStream) return;
  const videoTracks = localStream.getVideoTracks();
  if (!videoTracks.length) return;
  const enabled = !videoTracks[0].enabled;
  videoTracks.forEach((t) => {
    t.enabled = enabled;
  });
  toggleCameraBtn.textContent = enabled ? 'Stop video' : 'Start video';
}

async function copyRoomLink() {
  let roomId = roomInput.value.trim();
  if (!roomId) {
    roomId = genRandomRoomId();
    roomInput.value = roomId;
  }
  const url = new URL(window.location.href);
  url.searchParams.set('room', roomId);
  try {
    await navigator.clipboard.writeText(url.toString());
    updateStatus('Room link copied. Send it to the other participant.');
  } catch (err) {
    console.error('Failed to copy link', err);
    updateStatus('Cannot copy to clipboard. Copy URL from address bar.');
  }
}

joinBtn.addEventListener('click', () => {
  console.log('Join button clicked');
  joinRoom().catch((err) => {
    console.error('Error joining room:', err);
    updateStatus('Error joining room. Check console for details.');
  });
});

leaveBtn.addEventListener('click', () => {
  leaveRoom();
});

toggleMicBtn.addEventListener('click', () => {
  toggleMic();
});

toggleCameraBtn.addEventListener('click', () => {
  toggleCamera();
});

copyLinkBtn.addEventListener('click', () => {
  copyRoomLink();
});

// Network change detection and handling
function setupNetworkChangeHandlers() {
  // Online/offline events
  window.addEventListener('online', () => {
    console.log('Network online');
    updateStatus('Network reconnected');
    
    // If we have an active call, proactively restart ICE
    if (peerConnection && currentRoomId && currentPeerId) {
      const state = peerConnection.iceConnectionState;
      if (state === 'disconnected' || state === 'failed' || state === 'closed') {
        console.log('Proactive ICE restart after network reconnection');
        handleIceRestart().catch((err) => {
          console.error('Proactive ICE restart failed:', err);
        });
      }
    }
  });

  window.addEventListener('offline', () => {
    console.log('Network offline');
    updateStatus('Network disconnected');
  });

  // Network Information API (if available)
  if ('connection' in navigator || 'mozConnection' in navigator || 'webkitConnection' in navigator) {
    const connection = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
    
    if (connection) {
      connection.addEventListener('change', () => {
        console.log('Network type changed:', {
          effectiveType: connection.effectiveType,
          downlink: connection.downlink,
          rtt: connection.rtt
        });
        
        // If network quality degraded significantly, consider ICE restart
        if (peerConnection && currentRoomId && currentPeerId) {
          const state = peerConnection.iceConnectionState;
          // Only restart if connection is already having issues
          if (state === 'disconnected' || state === 'failed') {
            console.log('Network change detected, restarting ICE');
            handleIceRestart().catch((err) => {
              console.error('ICE restart after network change failed:', err);
            });
          }
        }
      });
    }
  }

  // Visibility change (tab focus) - can indicate network state change
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && peerConnection && currentRoomId) {
      // Tab became visible, check connection state
      const state = peerConnection.iceConnectionState;
      if (state === 'disconnected' || state === 'failed') {
        console.log('Tab visible, checking connection state');
        handleIceRestart().catch((err) => {
          console.error('ICE restart after visibility change failed:', err);
        });
      }
    }
  });
}

// Initialize from URL room if present
window.addEventListener('load', () => {
  // Verify critical elements exist
  if (!joinBtn) {
    console.error('Join button not found!');
    return;
  }
  if (!roomInput) {
    console.error('Room input not found!');
    return;
  }
  if (!statusText) {
    console.error('Status text element not found!');
    return;
  }
  
  console.log('Page loaded, initializing...');
  
  // Setup network change handlers
  setupNetworkChangeHandlers();
  
  // Try to restore room from sessionStorage
  const savedRoomId = sessionStorage.getItem('currentRoomId');
  const roomFromURL = getRoomIdFromURL();
  
  if (roomFromURL) {
    roomInput.value = roomFromURL;
    updateStatus('Ready. Click "Join" to enter the room from URL.');
    setRoomLabel(roomFromURL);
  } else if (savedRoomId) {
    roomInput.value = savedRoomId;
    updateStatus('Previous room found. Click "Join" to reconnect.');
    setRoomLabel(savedRoomId);
  } else {
    updateStatus('Idle. Choose a room to start.');
  }
  showVideoPlaceholders();
});


