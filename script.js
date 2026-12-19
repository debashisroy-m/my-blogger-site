(() => {
  'use strict';

  // Firebase Realtime Database configuration (zero Render.com / Socket.io / npm required)
  const firebaseConfig = {
    apiKey: 'AIzaSyDB159WYIi32kkk1XxhyFFDbQGJx4Ozhh4',
    authDomain: 'dac-gathering.firebaseapp.com',
    databaseURL: 'https://dac-gathering-default-rtdb.firebaseio.com',
    projectId: 'dac-gathering',
    storageBucket: 'dac-gathering.firebasestorage.app',
    messagingSenderId: '23084977242',
    appId: '1:23084977242:web:a4f2cdb8f7c1b635079c63',
  };

  const MAX_MESSAGE_LENGTH = 500;
  const RATE_LIMIT_WINDOW_MS = 3000;
  const RATE_LIMIT_MAX_MESSAGES = 5;
  const RATE_LIMIT_MIN_GAP_MS = 250;
  const BAN_DURATION_MS = 24 * 60 * 60 * 1000;
  const REPORTS_REQUIRED_FOR_BAN = 3;
  const DEVICE_KEY_STORAGE = 'dac_gathering_anon_device';
  const BAN_EXPIRY_STORAGE = 'dac_gathering_ban_until';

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

  // Anonymous ephemeral state (never exposes IDs, names, or IPs in the UI)
  let db = null;
  let ServerValue = null;
  let firebaseConnected = false;
  let mySessionId = null;
  let myDeviceKey = getOrCreateAnonDeviceKey();
  let myPresenceRef = null;
  let onlineListRef = null;
  let queueRef = null;
  let invitesRef = null;
  let roomsRef = null;
  let reportsRef = null;
  let bansRef = null;

  let currentRoomId = null;
  let currentPartnerId = null;
  let lastPartnerId = null;
  let lastPartnerDeviceKey = null;
  let activeOnlineKeys = new Set();

  let chatStatus = 'idle'; // idle | searching | connected | disconnected
  let isSearchingLock = false;
  let canReport = false;
  let hasReportedCurrent = false;
  let seenMessageIds = new Set();
  let messageCount = 0;

  let typingTimer = null;
  let isTyping = false;
  let rateTimestamps = [];
  let lastSentAt = 0;

  let banTimer = null;
  let banExpiresAt = null;

  // Track active Firebase listeners so cleanup is instant and leak-free
  let roomListeners = [];
  let queueAddedListener = null;
  let inviteListener = null;
  let myBanListener = null;

  function getOrCreateAnonDeviceKey() {
    try {
      let key = localStorage.getItem(DEVICE_KEY_STORAGE);
      if (!key) {
        key =
          'd_' +
          Math.random().toString(36).slice(2, 12) +
          Date.now().toString(36);
        localStorage.setItem(DEVICE_KEY_STORAGE, key);
      }
      return key;
    } catch {
      return 'd_' + Math.random().toString(36).slice(2, 12);
    }
  }

  function getStoredBanExpiry() {
    try {
      const raw = Number(localStorage.getItem(BAN_EXPIRY_STORAGE));
      if (raw && raw > Date.now()) return raw;
      if (raw) localStorage.removeItem(BAN_EXPIRY_STORAGE);
    } catch {
      // Ignore storage errors
    }
    return null;
  }

  function saveStoredBanExpiry(expiresAt) {
    try {
      if (expiresAt && expiresAt > Date.now()) {
        localStorage.setItem(BAN_EXPIRY_STORAGE, String(expiresAt));
      } else {
        localStorage.removeItem(BAN_EXPIRY_STORAGE);
      }
    } catch {
      // Ignore storage errors
    }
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

  function sanitizePlainText(input) {
    if (typeof input !== 'string') return '';
    const cleaned = input
      .replace(/\r\n/g, '\n')
      .replace(/\r/g, '\n')
      // eslint-disable-next-line no-control-regex
      .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
    if (!cleaned) return '';
    return cleaned.length > MAX_MESSAGE_LENGTH
      ? cleaned.slice(0, MAX_MESSAGE_LENGTH)
      : cleaned;
  }

  function scrollToBottom() {
    chatFeedScroll.scrollTop = chatFeedScroll.scrollHeight;
  }

  function renderStats(online, active) {
    landingOnlineCount.textContent = String(online);
    landingActiveCount.textContent = String(active);
    chatOnlineCount.textContent = String(online);
    chatActiveCount.textContent = String(active);
    mobileActiveReadout.textContent = `${active} active in chat`;
  }

  function updateConnectionIndicators(isOnline) {
    firebaseConnected = isOnline;
    landingConnectionLabel.textContent = isOnline ? 'Live' : 'Connecting…';

    landingLiveDot.classList.toggle('offline', !isOnline);
    chatLiveDot.classList.toggle('offline', !isOnline);
    landingPulseRing.classList.toggle('hidden', !isOnline);
    chatPulseRing.classList.toggle('hidden', !isOnline);

    nextBtn.disabled = !isOnline;
    resumeBtn.disabled = !isOnline;
    if (agreeCheckbox.checked) {
      startChatBtn.disabled = false;
    }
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

  function setPresenceInChat(inChat) {
    if (myPresenceRef) {
      myPresenceRef.update({inChat: Boolean(inChat)}).catch(() => {});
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

  function appendNotice(text, kind = 'info') {
    const line = document.createElement('div');
    line.className = `notice-line ${kind}`;
    line.textContent = text;
    chatFeed.appendChild(line);
    scrollToBottom();
  }

  function appendMessage(id, senderKey, text, timestamp) {
    if (!id || typeof text !== 'string' || seenMessageIds.has(id)) return;
    seenMessageIds.add(id);
    messageCount += 1;

    const isYou = senderKey === mySessionId;
    const row = document.createElement('div');
    row.className = `msg-row ${isYou ? 'you' : 'stranger'}`;

    const meta = document.createElement('div');
    meta.className = 'msg-meta';

    const senderEl = document.createElement('span');
    senderEl.className = 'msg-sender';
    senderEl.textContent = isYou ? 'You' : 'Stranger';

    const timeEl = document.createElement('span');
    timeEl.className = 'msg-time';
    timeEl.textContent = formatTime(timestamp || Date.now());

    meta.appendChild(senderEl);
    meta.appendChild(timeEl);

    // Safe textContent rendering prevents XSS completely.
    const bubble = document.createElement('div');
    bubble.className = 'msg-bubble';
    bubble.textContent = text;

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
      if (currentRoomId && mySessionId && roomsRef) {
        roomsRef
          .child(currentRoomId)
          .child('typing')
          .child(mySessionId)
          .set(false)
          .catch(() => {});
      }
    }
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

  function detachRoomListeners() {
    for (const item of roomListeners) {
      item.ref.off(item.event, item.cb);
    }
    roomListeners = [];
  }

  function detachQueueAndInviteListeners() {
    if (queueAddedListener && queueRef) {
      queueRef.off('child_added', queueAddedListener);
      queueAddedListener = null;
    }
    if (inviteListener && invitesRef && mySessionId) {
      invitesRef.child(mySessionId).off('value', inviteListener);
      inviteListener = null;
    }
  }

  function removeFromQueue() {
    if (queueRef && mySessionId) {
      queueRef.child(mySessionId).remove().catch(() => {});
    }
  }

  function leaveCurrentRoom(markClosed) {
    stopTypingSignal();
    detachRoomListeners();

    const roomId = currentRoomId;
    if (!roomId || !roomsRef) {
      currentRoomId = null;
      currentPartnerId = null;
      return;
    }

    const roomRef = roomsRef.child(roomId);
    if (mySessionId) {
      roomRef.child('typing').child(mySessionId).remove().catch(() => {});
      roomRef.child('participants').child(mySessionId).remove().catch(() => {});
      try {
        roomRef.child('typing').child(mySessionId).onDisconnect().cancel();
        roomRef.child('participants').child(mySessionId).onDisconnect().cancel();
        roomRef.child('status').onDisconnect().cancel();
      } catch {
        // Ignore cancel errors
      }
    }

    if (markClosed) {
      // Wipe messages immediately so chats remain strictly ephemeral.
      roomRef.child('messages').remove().catch(() => {});
      roomRef.child('status').set('closed').catch(() => {});
      setTimeout(() => {
        roomRef.remove().catch(() => {});
      }, 2500);
    }

    if (currentPartnerId) {
      lastPartnerId = currentPartnerId;
    }
    currentRoomId = null;
    currentPartnerId = null;
    setPresenceInChat(false);
  }

  function handlePartnerLeft() {
    if (chatStatus !== 'connected') return;
    typingIndicator.classList.add('hidden');
    leaveCurrentRoom(false);
    setStatus('disconnected');
    appendNotice('Stranger disconnected.', 'danger');
  }

  function enterRoom(roomId, partnerId, partnerDeviceKey) {
    if (!roomsRef || !mySessionId) return;

    isSearchingLock = false;
    detachQueueAndInviteListeners();
    removeFromQueue();
    if (invitesRef) {
      invitesRef.child(mySessionId).remove().catch(() => {});
    }

    currentRoomId = roomId;
    currentPartnerId = partnerId || null;
    lastPartnerId = partnerId || lastPartnerId;
    lastPartnerDeviceKey = partnerDeviceKey || null;

    clearConversation();
    canReport = true;
    hasReportedCurrent = false;
    setStatus('connected');
    appendNotice('You are connected to a stranger! Say hello.', 'success');

    const roomRef = roomsRef.child(roomId);
    const myPartRef = roomRef.child('participants').child(mySessionId);
    const myTypingRef = roomRef.child('typing').child(mySessionId);
    const statusRef = roomRef.child('status');

    // Register auto-cleanup if this user abruptly closes the tab / loses internet.
    myPartRef.onDisconnect().remove().catch(() => {});
    myTypingRef.onDisconnect().remove().catch(() => {});
    statusRef.onDisconnect().set('closed').catch(() => {});

    myPartRef.set(myDeviceKey).catch(() => {});

    // Listen to room messages
    const messagesRef = roomRef.child('messages');
    const onMessageAdded = (snap) => {
      const val = snap.val();
      if (!val || typeof val.text !== 'string') return;
      appendMessage(snap.key, val.sender, val.text, val.ts);
    };
    messagesRef.on('child_added', onMessageAdded);
    roomListeners.push({ref: messagesRef, event: 'child_added', cb: onMessageAdded});

    // Listen to stranger typing indicator
    const typingRef = roomRef.child('typing');
    const onTypingChange = (snap) => {
      if (chatStatus !== 'connected') {
        typingIndicator.classList.add('hidden');
        return;
      }
      let strangerTyping = false;
      snap.forEach((child) => {
        if (child.key !== mySessionId && child.val() === true) {
          strangerTyping = true;
        }
      });
      typingIndicator.classList.toggle('hidden', !strangerTyping);
      if (strangerTyping) scrollToBottom();
    };
    typingRef.on('value', onTypingChange);
    roomListeners.push({ref: typingRef, event: 'value', cb: onTypingChange});

    // Listen to room status close
    const onStatusChange = (snap) => {
      if (snap.val() === 'closed' && currentRoomId === roomId) {
        roomRef.child('messages').remove().catch(() => {});
        handlePartnerLeft();
      }
    };
    statusRef.on('value', onStatusChange);
    roomListeners.push({ref: statusRef, event: 'value', cb: onStatusChange});

    // Also track participants so if partner's device drops unexpectedly we disconnect cleanly
    let sawPartner = false;
    const participantsRef = roomRef.child('participants');
    const onParticipantsChange = (snap) => {
      if (currentRoomId !== roomId) return;
      let otherExists = false;
      snap.forEach((child) => {
        if (child.key !== mySessionId) {
          otherExists = true;
          currentPartnerId = child.key;
          lastPartnerId = child.key;
          if (typeof child.val() === 'string') {
            lastPartnerDeviceKey = child.val();
          }
        }
      });
      if (otherExists) {
        sawPartner = true;
      } else if (sawPartner && chatStatus === 'connected') {
        handlePartnerLeft();
      }
    };
    participantsRef.on('value', onParticipantsChange);
    roomListeners.push({ref: participantsRef, event: 'value', cb: onParticipantsChange});
  }

  async function tryClaimCandidate(candidateId) {
    if (!queueRef || !roomsRef || !invitesRef || !mySessionId) return false;
    if (candidateId === mySessionId || currentRoomId) return false;

    const candidateQueueRef = queueRef.child(candidateId);
    let claimedData = null;

    try {
      const result = await candidateQueueRef.transaction((currentData) => {
        if (!currentData) return; // Already matched by someone else
        claimedData = currentData;
        return null; // Atomically pop from queue
      });
      if (!result.committed || !claimedData) return false;
    } catch {
      return false;
    }

    // Create private ephemeral room & invite candidate
    const newRoomRef = roomsRef.push();
    const roomId = newRoomRef.key;
    const partnerDeviceKey =
      claimedData && typeof claimedData.deviceKey === 'string'
        ? claimedData.deviceKey
        : null;

    try {
      await newRoomRef.set({
        status: 'open',
        createdAt: ServerValue.TIMESTAMP,
        participants: {
          [mySessionId]: myDeviceKey,
          [candidateId]: partnerDeviceKey || true,
        },
      });
      await invitesRef.child(candidateId).set({
        roomId,
        partnerId: mySessionId,
        partnerDeviceKey: myDeviceKey,
        ts: ServerValue.TIMESTAMP,
      });
      invitesRef.child(candidateId).onDisconnect().remove().catch(() => {});
      enterRoom(roomId, candidateId, partnerDeviceKey);
      return true;
    } catch {
      return false;
    }
  }

  async function findPartnerAndMatch() {
    if (!firebaseConnected || !queueRef || !mySessionId || isSearchingLock) return;
    if (banExpiresAt && banExpiresAt > Date.now()) {
      showBanScreen(banExpiresAt);
      return;
    }

    isSearchingLock = true;

    try {
      const snap = await queueRef.once('value');
      const candidates = [];
      snap.forEach((child) => {
        const key = child.key;
        if (!key || key === mySessionId) return;
        const val = child.val() || {};
        // Skip stale queue entries whose session is no longer in presence/online
        if (activeOnlineKeys.size > 0 && !activeOnlineKeys.has(key)) {
          queueRef.child(key).remove().catch(() => {});
          return;
        }
        candidates.push({
          id: key,
          ts: Number(val.ts) || 0,
        });
      });

      // Oldest waiting student first; prefer someone other than the partner we just skipped
      candidates.sort((a, b) => a.ts - b.ts);
      const preferred = candidates.filter((c) => c.id !== lastPartnerId);
      const ordered = preferred.length > 0 ? preferred.concat(candidates.filter((c) => c.id === lastPartnerId)) : candidates;

      for (const candidate of ordered) {
        if (chatStatus !== 'searching' || currentRoomId) {
          isSearchingLock = false;
          return;
        }
        const matched = await tryClaimCandidate(candidate.id);
        if (matched) return;
      }

      // No partner waiting yet — enqueue self and wait for an invite or new arrival
      if (chatStatus !== 'searching' || currentRoomId) {
        isSearchingLock = false;
        return;
      }

      const myQueueRef = queueRef.child(mySessionId);
      myQueueRef.onDisconnect().remove().catch(() => {});
      await myQueueRef.set({
        ts: ServerValue.TIMESTAMP,
        deviceKey: myDeviceKey,
      });

      // Listen for incoming match invite
      const myInviteRef = invitesRef.child(mySessionId);
      myInviteRef.onDisconnect().remove().catch(() => {});
      inviteListener = (inviteSnap) => {
        const invite = inviteSnap.val();
        if (invite && invite.roomId && !currentRoomId && chatStatus === 'searching') {
          enterRoom(invite.roomId, invite.partnerId, invite.partnerDeviceKey);
        }
      };
      myInviteRef.on('value', inviteListener);

      // Deterministic tie-breaker if another student enters the queue simultaneously
      queueAddedListener = (newSnap) => {
        const otherId = newSnap.key;
        if (!otherId || otherId === mySessionId) return;
        if (chatStatus !== 'searching' || currentRoomId) return;
        if (mySessionId > otherId) {
          tryClaimCandidate(otherId);
        }
      };
      queueRef.on('child_added', queueAddedListener);
    } catch {
      appendNotice('Connection issue while searching. Please press Next.', 'warning');
    } finally {
      isSearchingLock = false;
    }
  }

  function startSearching() {
    if (banExpiresAt && banExpiresAt > Date.now()) {
      showBanScreen(banExpiresAt);
      return;
    }
    detachQueueAndInviteListeners();
    removeFromQueue();
    leaveCurrentRoom(true);
    clearConversation();
    canReport = false;
    lastPartnerDeviceKey = null;
    setStatus('searching');

    if (firebaseConnected) {
      findPartnerAndMatch();
    } else {
      appendNotice('Connecting to Firebase Realtime Database…', 'info');
    }
  }

  function stopChat() {
    isSearchingLock = false;
    detachQueueAndInviteListeners();
    removeFromQueue();
    leaveCurrentRoom(true);
    setStatus('idle');
  }

  function showBanScreen(expiresAt) {
    banExpiresAt = expiresAt;
    saveStoredBanExpiry(expiresAt);
    detachQueueAndInviteListeners();
    removeFromQueue();
    leaveCurrentRoom(true);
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
        saveStoredBanExpiry(null);
        banView.classList.add('hidden');
        landingView.classList.remove('hidden');
      }
    };
    tick();
    banTimer = setInterval(tick, 1000);
  }

  async function reportCurrentPartner() {
    const targetKey = lastPartnerDeviceKey || currentPartnerId || lastPartnerId;
    if (!reportsRef || !bansRef || !targetKey || hasReportedCurrent) return;

    hasReportedCurrent = true;
    updateReportButton();

    try {
      const targetReportsRef = reportsRef.child(targetKey);
      await targetReportsRef.child(myDeviceKey).set(true);
      const snap = await targetReportsRef.once('value');
      const uniqueCount = snap.numChildren();

      if (uniqueCount >= REPORTS_REQUIRED_FOR_BAN) {
        const expiresAt = Date.now() + BAN_DURATION_MS;
        await bansRef.child(targetKey).set(expiresAt);
        targetReportsRef.remove().catch(() => {});
        canReport = false;
        updateReportButton();
        appendNotice(
          'Report submitted. This user reached 3 reports and has been banned for 24 hours.',
          'success',
        );
        if (currentRoomId) {
          leaveCurrentRoom(true);
          setStatus('disconnected');
        }
      } else {
        appendNotice(
          'Report submitted anonymously. Thank you for helping keep the campus chat safe.',
          'success',
        );
      }
    } catch {
      appendNotice('Report submitted anonymously.', 'info');
    }
  }

  function initFirebase() {
    if (typeof window.firebase === 'undefined' || !window.firebase.database) {
      updateConnectionIndicators(false);
      return;
    }

    try {
      if (!window.firebase.apps || window.firebase.apps.length === 0) {
        window.firebase.initializeApp(firebaseConfig);
      }
      db = window.firebase.database();
      ServerValue = window.firebase.database.ServerValue;

      onlineListRef = db.ref('presence/online');
      queueRef = db.ref('queue');
      invitesRef = db.ref('invites');
      roomsRef = db.ref('rooms');
      reportsRef = db.ref('reports');
      bansRef = db.ref('bans');

      const connectedRef = db.ref('.info/connected');

      // Listen for 24-hour ban targeting this anonymous device key
      const myBanRef = bansRef.child(myDeviceKey);
      myBanListener = (snap) => {
        const exp = Number(snap.val());
        if (exp && exp > Date.now()) {
          showBanScreen(exp);
        }
      };
      myBanRef.on('value', myBanListener);

      const handlePageExit = () => {
        stopTypingSignal();
        removeFromQueue();
        if (currentRoomId && roomsRef) {
          roomsRef.child(currentRoomId).child('status').set('closed').catch(() => {});
          roomsRef.child(currentRoomId).child('messages').remove().catch(() => {});
          if (mySessionId) {
            roomsRef.child(currentRoomId).child('participants').child(mySessionId).remove().catch(() => {});
          }
        }
        if (invitesRef && mySessionId) {
          invitesRef.child(mySessionId).remove().catch(() => {});
        }
        if (myPresenceRef) {
          myPresenceRef.remove().catch(() => {});
        }
      };

      connectedRef.on('value', (snap) => {
        const isOnline = snap.val() === true;
        updateConnectionIndicators(isOnline);

        if (!isOnline) return;

        if (!myPresenceRef) {
          myPresenceRef = onlineListRef.push();
          mySessionId = myPresenceRef.key;
        }

        // Register server-side auto-removal BEFORE writing presence data.
        myPresenceRef
          .onDisconnect()
          .remove()
          .then(() => {
            if (!myPresenceRef) return;
            return myPresenceRef.set({inChat: chatStatus === 'connected'});
          })
          .then(() => {
            // If user pressed Start while still connecting, kick off search now.
            if (chatStatus === 'searching' && !currentRoomId && !isSearchingLock) {
              findPartnerAndMatch();
            }
          })
          .catch(() => {});
      });

      // Live real-time Online Now & Active in Chat counters across all devices
      onlineListRef.on('value', (snap) => {
        const nextKeys = new Set();
        let activeInChat = 0;
        snap.forEach((child) => {
          if (child.key) nextKeys.add(child.key);
          const val = child.val();
          if (val && val.inChat === true) {
            activeInChat += 1;
          }
        });
        activeOnlineKeys = nextKeys;
        renderStats(snap.numChildren(), activeInChat);
      });

      window.addEventListener('pagehide', handlePageExit);
      window.addEventListener('beforeunload', handlePageExit);
    } catch {
      updateConnectionIndicators(false);
    }
  }

  // UI event handlers
  agreeCheckbox.addEventListener('change', () => {
    startChatBtn.disabled = !agreeCheckbox.checked;
  });

  startChatBtn.addEventListener('click', () => {
    if (!agreeCheckbox.checked) return;
    if (banExpiresAt && banExpiresAt > Date.now()) {
      showBanScreen(banExpiresAt);
      return;
    }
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
    reportCurrentPartner();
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

    if (chatStatus !== 'connected' || !currentRoomId || !mySessionId || !roomsRef) return;
    if (val.trim().length === 0) {
      stopTypingSignal();
      return;
    }

    if (!isTyping) {
      isTyping = true;
      roomsRef
        .child(currentRoomId)
        .child('typing')
        .child(mySessionId)
        .set(true)
        .catch(() => {});
    }
    if (typingTimer !== null) clearTimeout(typingTimer);
    typingTimer = setTimeout(() => {
      isTyping = false;
      if (currentRoomId && mySessionId && roomsRef) {
        roomsRef
          .child(currentRoomId)
          .child('typing')
          .child(mySessionId)
          .set(false)
          .catch(() => {});
      }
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
    if (chatStatus !== 'connected' || !currentRoomId || !mySessionId || !roomsRef) return;

    const now = Date.now();
    rateTimestamps = rateTimestamps.filter((ts) => now - ts < RATE_LIMIT_WINDOW_MS);
    if (now - lastSentAt < RATE_LIMIT_MIN_GAP_MS || rateTimestamps.length >= RATE_LIMIT_MAX_MESSAGES) {
      appendNotice('You are sending messages too fast. Please wait a moment.', 'warning');
      return;
    }

    const text = sanitizePlainText(messageInput.value);
    if (!text) return;

    lastSentAt = now;
    rateTimestamps.push(now);
    stopTypingSignal();

    messageInput.value = '';
    charCounter.classList.add('hidden');
    sendBtn.disabled = true;
    messageInput.focus();

    roomsRef
      .child(currentRoomId)
      .child('messages')
      .push({
        sender: mySessionId,
        text,
        ts: ServerValue.TIMESTAMP,
      })
      .catch(() => {
        appendNotice('Message failed to send. Please check your connection.', 'warning');
      });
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

  // Restore active 24-hour ban immediately if present
  const storedBan = getStoredBanExpiry();
  if (storedBan) {
    showBanScreen(storedBan);
  }

  // Boot Firebase Realtime Database (no Socket.io / Render.com required)
  initFirebase();
})();
/* =========================================
   DAC Gathering: Truth/Dare & Mutual Reveal
   ========================================= */
(function () {
  const todBtn = document.getElementById('tod-btn');
  const revealBtn = document.getElementById('reveal-btn');
  const revealModal = document.getElementById('reveal-modal');
  const closeRevealX = document.getElementById('close-reveal-x');
  const cancelRevealBtn = document.getElementById('cancel-reveal-btn');
  const submitRevealBtn = document.getElementById('submit-reveal-btn');
  const revealInput = document.getElementById('reveal-input');

  const todPrompts = [
    { type: 'Truth', text: 'ক্যাম্পাসের সবচেয়ে বড় ক্রাশ কে?' },
    { type: 'Truth', text: 'পরীক্ষার হলে নকল করতে গিয়ে কখনো ধরা পড়েছ?' },
    { type: 'Truth', text: 'শেষ কাকে মিথ্যা কথা বলেছ এবং কেন?' },
    { type: 'Truth', text: 'কলেজের সবচেয়ে বোরিং ক্লাস কোনটা মনে হয়?' },
    { type: 'Dare', text: 'তোমার প্রিয় একটি গানের ২ লাইন লিখে পাঠাও!' },
    { type: 'Dare', text: 'এখনই অপরপাশের মানুষটার জন্য একটা সুন্দর কমপ্লিমেন্ট দাও।' },
    { type: 'Would You Rather', text: 'সারা জীবন চা নাকি কফি — কোনটা বেছে নেবে?' },
    { type: 'Would You Rather', text: 'পরীক্ষায় ১ নম্বর কম পেয়ে পাস করা নাকি বন্ধুসহ ফেল করা?' }
  ];

  // ১. Truth / Dare বাটনে ক্লিক করলে মেসেজ পাঠানো
  if (todBtn) {
    todBtn.addEventListener('click', function () {
      const msgInput = document.getElementById('message-input');
      const msgForm = document.getElementById('message-form');
      if (!msgInput || !msgForm || msgInput.disabled) {
        alert('আগে একজন স্ট্রেঞ্জারের সাথে চ্যাটে কানেক্ট হও!');
        return;
      }
      const item = todPrompts[Math.floor(Math.random() * todPrompts.length)];
      msgInput.value = `🎲 [${item.type}] ${item.text}`;
      msgForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
  }

  // ২. Mutual Reveal মডাল ওপেন/ক্লোজ করা
  if (revealBtn) {
    revealBtn.addEventListener('click', function () {
      const msgInput = document.getElementById('message-input');
      if (!msgInput || msgInput.disabled) {
        alert('আগে একজন স্ট্রেঞ্জারের সাথে চ্যাটে কানেক্ট হও!');
        return;
      }
      if (revealModal) {
        revealModal.classList.remove('hidden');
        if (revealInput) revealInput.focus();
      } else {
        const info = prompt('তোমার নাম বা FB / Insta লিংক লেখো:');
        if (info && info.trim()) {
          msgInput.value = `🤝 [Identity Reveal] আমার পরিচয়: ${info.trim()}`;
          document.getElementById('message-form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
        }
      }
    });
  }

  const closeReveal = () => {
    if (revealModal) revealModal.classList.add('hidden');
  };
  if (closeRevealX) closeRevealX.addEventListener('click', closeReveal);
  if (cancelRevealBtn) cancelRevealBtn.addEventListener('click', closeReveal);

  // ৩. Confirm & Share বাটনে ক্লিক করলে
  if (submitRevealBtn) {
    submitRevealBtn.addEventListener('click', function () {
      const info = revealInput ? revealInput.value.trim() : '';
      if (!info) return;
      const msgInput = document.getElementById('message-input');
      const msgForm = document.getElementById('message-form');
      if (msgInput && msgForm && !msgInput.disabled) {
        msgInput.value = `🤝 [Identity Reveal] আমার পরিচয়: ${info}`;
        msgForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      }
      if (revealInput) revealInput.value = '';
      closeReveal();
    });
  }
})();
