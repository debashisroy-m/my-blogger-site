(() => {
  'use strict';

  const MAX_MESSAGE_LENGTH = 500;

  // Views
  const landingView = document.getElementById('landing-view');
  const chatView = document.getElementById('chat-view');
  const banView = document.getElementById('ban-view');

  // Landing controls
  const landingConnectionLabel = document.getElementById('landing-connection-label');
  const landingPulseRing = document.getElementById('landing-pulse-ring');
  const landingLiveDot = document.getElementById('landing-live-dot');
  const landingOnlineCount = document.getElementById('landing-online-count');
  const landingActiveCount = document.getElementById('landing-active-count');
  const agreeCheckbox = document.getElementById('agree-checkbox');
  const startChatBtn = document.getElementById('start-chat-btn');

  // Chat header & status
  const chatPulseRing = document.getElementById('chat-pulse-ring');
  const chatLiveDot = document.getElementById('chat-live-dot');
  const chatOnlineCount = document.getElementById('chat-online-count');
  const chatActiveCount = document.getElementById('chat-active-count');
  const statusBar = document.getElementById('status-bar');
  const statusText = document.getElementById('status-text');
  const mobileActiveReadout = document.getElementById('mobile-active-readout');

  // Chat feed elements
  const chatFeedScroll = document.getElementById('chat-feed-scroll');
  const chatFeed = document.getElementById('chat-feed');
  const emptyState = document.getElementById('empty-state');
  const emptySpinner = document.getElementById('empty-spinner');
  const emptyTitle = document.getElementById('empty-title');
  const emptyDesc = document.getElementById('empty-desc');
  const emptyStartBtn = document.getElementById('empty-start-btn');
  const typingIndicator = document.getElementById('typing-indicator');
  const disconnectCallout = document.getElementById('disconnect-callout');
  const findNewBtn = document.getElementById('find-new-btn');

  // Dock controls
  const reportConfirm = document.getElementById('report-confirm');
  const cancelReportBtn = document.getElementById('cancel-report-btn');
  const confirmReportBtn = document.getElementById('confirm-report-btn');
  const nextBtn = document.getElementById('next-btn');
  const stopBtn = document.getElementById('stop-btn');
  const resumeBtn = document.getElementById('resume-btn');
  const reportBtn = document.getElementById('report-btn');
  const messageForm = document.getElementById('message-form');
  const messageInput = document.getElementById('message-input');
  const charCounter = document.getElementById('char-counter');
  const sendBtn = document.getElementById('send-btn');

  // Ban screen
  const banCountdown = document.getElementById('ban-countdown');

  // Rules modal
  const openRulesBtn = document.getElementById('open-rules-btn');
  const rulesModal = document.getElementById('rules-modal');
  const closeRulesX = document.getElementById('close-rules-x');
  const closeRulesBtn = document.getElementById('close-rules-btn');

  // Firebase Realtime Database config (CDN compat — works on Blogger + GitHub without npm)
  const firebaseConfig = {
    apiKey: 'AIzaSyDB159WYIi32kkk1XxhyFFDbQGJx4Ozhh4',
    authDomain: 'dac-gathering.firebaseapp.com',
    databaseURL: 'https://dac-gathering-default-rtdb.firebaseio.com',
    projectId: 'dac-gathering',
    storageBucket: 'dac-gathering.firebasestorage.app',
    messagingSenderId: '23084977242',
    appId: '1:23084977242:web:a4f2cdb8f7c1b635079c63',
  };

  // Optional: set your deployed Render.com backend URL when hosting on Blogger/GitHub Pages
  const BACKEND_URL = '';

  // Local UI state
  let connectedToServer = false;
  let firebaseConnected = false;
  let myPresenceRef = null;
  let chatStatus = 'idle'; // idle | searching | connected | disconnected
  let canReport = false;
  let hasReportedCurrent = false;
  let seenMessageIds = new Set();
  let messageCount = 0;
  let typingTimer = null;
  let isTyping = false;
  let banTimer = null;
  let banExpiresAt = null;
  let socket = null;

  function renderStats(online, active) {
    landingOnlineCount.textContent = String(online);
    landingActiveCount.textContent = String(active);
    chatOnlineCount.textContent = String(online);
    chatActiveCount.textContent = String(active);
    mobileActiveReadout.textContent = `${active} active in chat`;
  }

  function setPresenceInChat(inChat) {
    if (myPresenceRef) {
      myPresenceRef.update({inChat: Boolean(inChat)}).catch(() => {});
    }
  }

  function initFirebasePresence() {
    if (typeof window.firebase === 'undefined' || !window.firebase.database) {
      return;
    }
    try {
      if (!window.firebase.apps || window.firebase.apps.length === 0) {
        window.firebase.initializeApp(firebaseConfig);
      }
      const db = window.firebase.database();
      const onlineListRef = db.ref('presence/online');
      const connectedRef = db.ref('.info/connected');

      const removeOwnPresence = () => {
        if (myPresenceRef) {
          myPresenceRef.remove().catch(() => {});
        }
      };

      connectedRef.on('value', (snap) => {
        const isOnline = snap.val() === true;
        firebaseConnected = isOnline;
        updateConnectionIndicators(isOnline || connectedToServer);

        if (!isOnline) return;

        if (!myPresenceRef) {
          myPresenceRef = onlineListRef.push();
        }

        // Register server-side auto-removal BEFORE writing presence data.
        myPresenceRef
          .onDisconnect()
          .remove()
          .then(() => {
            if (!myPresenceRef) return;
            return myPresenceRef.set({inChat: chatStatus === 'connected'});
          })
          .catch(() => {});
      });

      onlineListRef.on('value', (snap) => {
        const totalOnline = snap.numChildren();
        let activeInChat = 0;
        snap.forEach((child) => {
          const val = child.val();
          if (val && val.inChat === true) {
            activeInChat += 1;
          }
        });
        renderStats(totalOnline, activeInChat);
      });

      window.addEventListener('pagehide', removeOwnPresence);
      window.addEventListener('beforeunload', removeOwnPresence);
    } catch {
      firebaseConnected = false;
    }
  }

  // Safely connect Socket.io backend only when available (same-origin or BACKEND_URL).
  if (typeof window.io === 'function') {
    socket = BACKEND_URL
      ? window.io(BACKEND_URL, {
          transports: ['websocket', 'polling'],
          reconnection: true,
          reconnectionAttempts: Infinity,
          reconnectionDelay: 1000,
        })
      : window.io({
          transports: ['websocket', 'polling'],
          reconnection: true,
          reconnectionAttempts: Infinity,
          reconnectionDelay: 1000,
        });
  }

  function formatTime(ts) {
    return new Date(ts).toLocaleTimeString([], {hour: '2-digit', minute: '2-digit'});
  }

  function formatRemaining(ms) {
    const totalSeconds = Math.max(0, Math.ceil(ms / 1000));
    const h = String(Math.floor(totalSeconds / 3600)).padStart(2, '0');
    const m = String(Math.floor((totalSeconds % 3600) / 60)).padStart(2, '0');
    const s = String(totalSeconds % 60).padStart(2, '0');
    return `${h}:${m}:${s}`;
  }

  function scrollToBottom() {
    chatFeedScroll.scrollTop = chatFeedScroll.scrollHeight;
  }

  function updateConnectionIndicators(isOnline) {
    landingConnectionLabel.textContent = isOnline ? 'Live' : 'Connecting…';

    landingLiveDot.classList.toggle('offline', !isOnline);
    chatLiveDot.classList.toggle('offline', !isOnline);
    landingPulseRing.classList.toggle('hidden', !isOnline);
    chatPulseRing.classList.toggle('hidden', !isOnline);

    nextBtn.disabled = !connectedToServer;
    resumeBtn.disabled = !connectedToServer;
  }

  function updateReportButton() {
    if (hasReportedCurrent) {
      reportBtn.textContent = 'Reported';
      reportBtn.disabled = true;
    } else {
      reportBtn.textContent = 'Report';
      reportBtn.disabled = !canReport;
    }
  }

  function updateEmptyState() {
    if (messageCount > 0 || chatStatus === 'connected' || chatStatus === 'disconnected') {
      emptyState.classList.add('hidden');
      return;
    }
    emptyState.classList.remove('hidden');
    if (chatStatus === 'searching') {
      emptySpinner.classList.remove('hidden');
      emptyTitle.textContent = 'Searching for a stranger...';
      emptyDesc.textContent =
        'Hang tight — you will be paired anonymously as soon as another student joins.';
      emptyStartBtn.classList.add('hidden');
    } else {
      emptySpinner.classList.add('hidden');
      emptyTitle.textContent = 'Ready when you are';
      emptyDesc.textContent =
        'No names, no history, no accounts. Start a fresh 1-on-1 anonymous chat anytime.';
      emptyStartBtn.classList.remove('hidden');
    }
  }

  function setStatus(nextStatus) {
    chatStatus = nextStatus;
    statusBar.className = `status-bar ${nextStatus}`;

    if (nextStatus === 'searching') {
      statusText.textContent = 'Searching for a stranger...';
      stopBtn.classList.remove('hidden');
      resumeBtn.classList.add('hidden');
      disconnectCallout.classList.add('hidden');
      messageInput.disabled = true;
      messageInput.placeholder = 'Waiting for a stranger to join...';
      sendBtn.disabled = true;
      reportConfirm.classList.add('hidden');
    } else if (nextStatus === 'connected') {
      statusText.textContent = 'Connected to a stranger!';
      stopBtn.classList.remove('hidden');
      resumeBtn.classList.add('hidden');
      disconnectCallout.classList.add('hidden');
      messageInput.disabled = false;
      messageInput.placeholder = 'Type a message...';
      sendBtn.disabled = messageInput.value.trim().length === 0;
      messageInput.focus();
    } else if (nextStatus === 'disconnected') {
      statusText.textContent = 'Stranger disconnected.';
      stopBtn.classList.add('hidden');
      resumeBtn.classList.remove('hidden');
      disconnectCallout.classList.remove('hidden');
      messageInput.disabled = true;
      messageInput.placeholder = 'Press Next or Start to chat...';
      sendBtn.disabled = true;
    } else {
      statusText.textContent = 'Stopped. Press Start Chat to meet another student.';
      stopBtn.classList.add('hidden');
      resumeBtn.classList.remove('hidden');
      disconnectCallout.classList.add('hidden');
      messageInput.disabled = true;
      messageInput.placeholder = 'Press Next or Start to chat...';
      sendBtn.disabled = true;
      reportConfirm.classList.add('hidden');
    }

    setPresenceInChat(nextStatus === 'connected');
    updateEmptyState();
    updateReportButton();
  }

  function clearConversation() {
    chatFeed.innerHTML = '';
    seenMessageIds.clear();
    messageCount = 0;
    typingIndicator.classList.add('hidden');
    hasReportedCurrent = false;
    reportConfirm.classList.add('hidden');
    stopTypingSignal();
    messageInput.value = '';
    charCounter.classList.add('hidden');
    updateReportButton();
    updateEmptyState();
  }

  function appendNotice(text, kind = 'info') {
    const line = document.createElement('div');
    line.className = `notice-line ${kind}`;
    line.textContent = text;
    chatFeed.appendChild(line);
    scrollToBottom();
  }

  function appendMessage(msg) {
    if (!msg || typeof msg.text !== 'string' || !msg.id) return;
    if (seenMessageIds.has(msg.id)) return;
    seenMessageIds.add(msg.id);
    messageCount += 1;

    const isYou = msg.sender === 'you';
    const row = document.createElement('div');
    row.className = `msg-row ${isYou ? 'you' : 'stranger'}`;

    const meta = document.createElement('div');
    meta.className = 'msg-meta';

    const senderEl = document.createElement('span');
    senderEl.className = 'msg-sender';
    senderEl.textContent = isYou ? 'You' : 'Stranger';

    const timeEl = document.createElement('span');
    timeEl.className = 'msg-time';
    timeEl.textContent = formatTime(msg.timestamp || Date.now());

    meta.appendChild(senderEl);
    meta.appendChild(timeEl);

    // Safe textContent prevents XSS completely.
    const bubble = document.createElement('div');
    bubble.className = 'msg-bubble';
    bubble.textContent = msg.text;

    row.appendChild(meta);
    row.appendChild(bubble);
    chatFeed.appendChild(row);

    if (!isYou) {
      typingIndicator.classList.add('hidden');
    }

    updateEmptyState();
    scrollToBottom();
  }

  function stopTypingSignal() {
    if (typingTimer !== null) {
      clearTimeout(typingTimer);
      typingTimer = null;
    }
    if (isTyping) {
      isTyping = false;
      if (socket) socket.emit('typing', false);
    }
  }

  function showBanScreen(expiresAt) {
    banExpiresAt = expiresAt;
    clearConversation();
    landingView.classList.add('hidden');
    chatView.classList.add('hidden');
    rulesModal.classList.add('hidden');
    banView.classList.remove('hidden');

    if (banTimer !== null) clearInterval(banTimer);
    const tick = () => {
      const remaining = banExpiresAt - Date.now();
      banCountdown.textContent = formatRemaining(remaining);
      if (remaining <= 0) {
        clearInterval(banTimer);
        banTimer = null;
        banExpiresAt = null;
        banView.classList.add('hidden');
        landingView.classList.remove('hidden');
        if (socket) socket.emit('request_stats');
      }
    };
    tick();
    banTimer = setInterval(tick, 1000);
  }

  function startSearching() {
    clearConversation();
    canReport = false;
    setStatus('searching');
    if (socket) socket.emit('start_search');
  }

  function stopChat() {
    stopTypingSignal();
    setStatus('idle');
    if (socket) socket.emit('stop_chat');
  }

  // UI event handlers
  agreeCheckbox.addEventListener('change', () => {
    startChatBtn.disabled = !agreeCheckbox.checked;
  });

  startChatBtn.addEventListener('click', () => {
    if (!agreeCheckbox.checked) return;
    landingView.classList.add('hidden');
    chatView.classList.remove('hidden');
    startSearching();
  });

  nextBtn.addEventListener('click', startSearching);
  findNewBtn.addEventListener('click', startSearching);
  resumeBtn.addEventListener('click', startSearching);
  emptyStartBtn.addEventListener('click', startSearching);
  stopBtn.addEventListener('click', stopChat);

  reportBtn.addEventListener('click', () => {
    if (!canReport || hasReportedCurrent) return;
    reportConfirm.classList.toggle('hidden');
  });

  cancelReportBtn.addEventListener('click', () => {
    reportConfirm.classList.add('hidden');
  });

  confirmReportBtn.addEventListener('click', () => {
    reportConfirm.classList.add('hidden');
    if (socket) socket.emit('report_partner');
  });

  messageInput.addEventListener('input', () => {
    const val = messageInput.value;
    sendBtn.disabled = chatStatus !== 'connected' || val.trim().length === 0;

    if (val.length > 420) {
      charCounter.textContent = `${val.length}/${MAX_MESSAGE_LENGTH}`;
      charCounter.classList.remove('hidden');
    } else {
      charCounter.classList.add('hidden');
    }

    if (chatStatus !== 'connected') return;
    if (val.trim().length === 0) {
      stopTypingSignal();
      return;
    }

    if (!isTyping) {
      isTyping = true;
      if (socket) socket.emit('typing', true);
    }
    if (typingTimer !== null) clearTimeout(typingTimer);
    typingTimer = setTimeout(() => {
      isTyping = false;
      if (socket) socket.emit('typing', false);
      typingTimer = null;
    }, 1400);
  });

  messageInput.addEventListener('blur', stopTypingSignal);

  messageInput.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      if (!reportConfirm.classList.contains('hidden')) {
        reportConfirm.classList.add('hidden');
      } else if (chatStatus === 'connected' || chatStatus === 'searching') {
        stopChat();
      }
    }
  });

  messageForm.addEventListener('submit', (event) => {
    event.preventDefault();
    if (chatStatus !== 'connected' || !socket) return;
    const text = messageInput.value.trim();
    if (!text) return;
    stopTypingSignal();
    socket.emit('send_message', text);
    messageInput.value = '';
    charCounter.classList.add('hidden');
    sendBtn.disabled = true;
    messageInput.focus();
  });

  // Rules modal handlers
  const openModal = () => rulesModal.classList.remove('hidden');
  const closeModal = () => rulesModal.classList.add('hidden');

  openRulesBtn.addEventListener('click', openModal);
  closeRulesX.addEventListener('click', closeModal);
  closeRulesBtn.addEventListener('click', closeModal);
  rulesModal.addEventListener('click', (event) => {
    if (event.target === rulesModal) closeModal();
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !rulesModal.classList.contains('hidden')) {
      closeModal();
    }
  });

  // Start Firebase Realtime Database presence counter immediately
  initFirebasePresence();

  // Socket.io events (active when backend is connected)
  if (socket) {
    socket.on('connect', () => {
      connectedToServer = true;
      updateConnectionIndicators(true);
      socket.emit('request_stats');
    });

    socket.on('disconnect', () => {
      connectedToServer = false;
      updateConnectionIndicators(firebaseConnected);
      typingIndicator.classList.add('hidden');
    });

    socket.on('stats', (payload) => {
      if (!payload || firebaseConnected) return;
      const online = Number(payload.online) || 0;
      const active = Number(payload.activeInChat) || 0;
      renderStats(online, active);
    });

    socket.on('waiting', () => {
      clearConversation();
      canReport = false;
      setStatus('searching');
    });

    socket.on('matched', () => {
      clearConversation();
      canReport = true;
      setStatus('connected');
      appendNotice('You are connected to a stranger! Say hello.', 'success');
    });

    socket.on('stopped', () => {
      typingIndicator.classList.add('hidden');
      setStatus('idle');
    });

    socket.on('partner_disconnected', () => {
      typingIndicator.classList.add('hidden');
      setStatus('disconnected');
      appendNotice('Stranger disconnected.', 'danger');
    });

    socket.on('partner_typing', (flag) => {
      const show = Boolean(flag) && chatStatus === 'connected';
      typingIndicator.classList.toggle('hidden', !show);
      if (show) scrollToBottom();
    });

    socket.on('message', appendMessage);

    socket.on('rate_limited', (payload) => {
      appendNotice(
        (payload && payload.message) ||
          'You are sending messages too fast. Please wait a moment.',
        'warning',
      );
    });

    socket.on('error_notice', (payload) => {
      if (payload && payload.message) {
        appendNotice(payload.message, 'warning');
      }
    });

    socket.on('report_result', (payload) => {
      if (!payload) return;
      if (payload.status === 'recorded' || payload.status === 'already_reported') {
        hasReportedCurrent = true;
        appendNotice(payload.message, payload.status === 'recorded' ? 'success' : 'info');
      } else if (payload.status === 'banned_partner') {
        hasReportedCurrent = true;
        canReport = false;
        appendNotice(payload.message, 'success');
      } else {
        appendNotice(payload.message, 'warning');
      }
      updateReportButton();
    });

    socket.on('banned', (payload) => {
      const expiresAt =
        payload && typeof payload.expiresAt === 'number'
          ? payload.expiresAt
          : Date.now() + 24 * 60 * 60 * 1000;
      showBanScreen(expiresAt);
    });
  }
})();
