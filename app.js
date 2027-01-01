import { createDmStore } from "./dms.js";
import { createGroupStore } from "./groups.js";
import { supabase } from "./supabaseClient.js";

const dmStore = createDmStore();
const groupStore = createGroupStore();

const BLOCKED_STORAGE_KEY = "retro_blocked_v1";
// Fix (keep it on one line):
const VAPID_PUBLIC_KEY = "BGL-JiGu6M_d8RKNwl7yeyPbCeGFk22R21qZcX9FdqOKC0RKn0s7sGgFW0CLgBHRYd3iGm2sSOKp_pRimdn3VPE";

const EMOJIS = ["😂", "🔥", "❤️", "🙌", "😭", "👀", "💯", "✨", "🫡", "🤝", "⚡", "🎯", "🥶", "💀", "🎉", "🫶", "💋", "😔", "💔"];

let signupAvatarDataUrl = "";
let pendingEmail = "";
let pendingUser = null;
let newGroupAvatarDataUrl = "";
let newGroupAvatarMime = "image/jpeg";
let selectedGroupCodes = new Set();

let globalPresenceChannel = null;
let onlineCodes = new Set();
let presenceChannel = null;
let typingTimeout = null;
let isTyping = false;
let peerTypingMap = new Map();

function loadJson(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function saveJson(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {}
}

function safeSetStorage(key, value) {
  try {
    localStorage.setItem(key, value);
  } catch {}
}

function urlBase64ToUint8Array(base64String) {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(base64);
  return Uint8Array.from([...raw].map((ch) => ch.charCodeAt(0)));
}

const state = {
  profile: {
    id: "",
    name: localStorage.getItem("retro_name") || "User",
    code: localStorage.getItem("retro_code") || "RTR-0000",
    avatar: localStorage.getItem("retro_avatar") || "",
    theme: localStorage.getItem("retro_theme") || "white",
  },
  blockedCodes: loadJson(BLOCKED_STORAGE_KEY, []),
  calls: [
    { name: "Shakur", type: "Voice · Incoming", time: "Today, 9:40 PM" },
    { name: "Susan", type: "Video · Outgoing", time: "Yesterday" },
  ],
  games: [
    { title: "Tic-Tac-Toe", desc: "Quick 1v1 board" },
    { title: "Word Duel", desc: "Guess faster to win" },
    { title: "Trivia", desc: "5-round sprint" },
    { title: "Rock Paper Scissors", desc: "Best of 3" },
  ],
  activeThread: null,
  pendingAttachment: null,
  recorder: null,
  recordChunks: [],
};

const $ = (id) => document.getElementById(id);

function syncViewportHeight() {
  const h = window.visualViewport ? window.visualViewport.height : window.innerHeight;
  document.documentElement.style.setProperty("--vvh", `${h}px`);
}

syncViewportHeight();
if (window.visualViewport) {
  window.visualViewport.addEventListener("resize", () => {
    syncViewportHeight();
    if ($("threadOverlay").classList.contains("open")) {
      $("threadMessages").scrollTop = $("threadMessages").scrollHeight;
    }
  });
}

function showToast(text) {
  const toast = $("toast");
  toast.textContent = text;
  toast.classList.add("show");
  setTimeout(() => toast.classList.remove("show"), 2400);
}

function formatTime(ts) {
  if (!ts) return "";
  return new Date(ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function escapeHtml(str = "") {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function generateChatCode() {
  const num = Math.floor(1000 + Math.random() * 9000);
  return `RTR-${num}`;
}

function isAtLeast16(dobStr) {
  if (!dobStr) return false;
  const parts = dobStr.split("-").map(Number);
  if (parts.length !== 3 || parts.some(Number.isNaN)) return false;
  const [y, m, d] = parts;
  const dob = new Date(y, m - 1, d);
  if (dob.getFullYear() !== y || dob.getMonth() !== m - 1 || dob.getDate() !== d) return false;

  const today = new Date();
  let age = today.getFullYear() - y;
  const monthDiff = today.getMonth() - (m - 1);
  if (monthDiff < 0 || (monthDiff === 0 && today.getDate() < d)) {
    age--;
  }
  return age >= 16;
}

function getRedirectUrl() {
  return `${window.location.origin}${window.location.pathname}`;
}

async function registerPushSubscription() {
  if (!("serviceWorker" in navigator)) {
    showToast("Push: no serviceWorker support");
    return;
  }
  if (!("PushManager" in window)) {
    showToast("Push: no PushManager support");
    return;
  }
  if (Notification.permission !== "granted") {
    showToast(`Push: permission is ${Notification.permission}`);
    return;
  }

  try {
    const reg = await navigator.serviceWorker.ready;
    let sub = await reg.pushManager.getSubscription();
    if (!sub) {
      sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC_KEY),
      });
    }
    const json = sub.toJSON();
    if (!json.endpoint || !json.keys?.p256dh || !json.keys?.auth) {
      showToast("Push: missing subscription keys");
      return;
    }

    const { error } = await supabase.from("push_subscriptions").upsert(
      {
        chat_code: state.profile.code.toUpperCase(),
        endpoint: json.endpoint,
        p256dh: json.keys.p256dh,
        auth: json.keys.auth,
      },
      { onConflict: "endpoint" }
    );
    if (error) {
      showToast(`Push DB error: ${error.message}`);
    } else {
      showToast("Push notifications active!");
    }
  } catch (err) {
    showToast(`Push catch: ${err?.message || err}`);
    console.error("Push subscribe error:", err);
  }
}

async function uploadAvatarToSupabase(userId, dataUrl) {
  if (!userId || !dataUrl) return "";
  try {
    const res = await fetch(dataUrl);
    const blob = await res.blob();
    const path = `avatars/${userId}.jpg`;
    const { error } = await supabase.storage
      .from("retro-media")
      .upload(path, blob, { upsert: true, contentType: blob.type || "image/jpeg" });
    if (error) {
      console.error("Avatar upload failed:", error.message);
      showToast(`Upload error: ${error.message}`);
      return "";
    }
    const { data } = supabase.storage.from("retro-media").getPublicUrl(path);
    return data?.publicUrl ? `${data.publicUrl}?t=${Date.now()}` : "";
  } catch (err) {
    console.error("Avatar upload exception:", err);
    return "";
  }
}

async function upsertProfileRow(user, overrides = {}) {
  if (!user?.id) return;
  const meta = user.user_metadata || {};
  const resolvedName = overrides.name || meta.name || user.email?.split("@")[0] || "User";
  const payload = {
    id: user.id,
    chat_code: (overrides.chat_code || meta.chat_code || state.profile.code || generateChatCode()).toUpperCase(),
    name: resolvedName,
    display_name: resolvedName,
    avatar_url:
      overrides.avatar_url !== undefined
        ? overrides.avatar_url
        : meta.avatar_url || state.profile.avatar || "",
    dob: meta.dob || null,
  };
  const { error } = await supabase.from("profiles").upsert(payload, { onConflict: "id" });
  if (error) {
    console.error("Profile upsert error:", error.message);
    showToast(`Profile save error: ${error.message}`);
  }
}

// ---------------- GLOBAL ONLINE PRESENCE & TYPING ----------------
function initGlobalPresence() {
  if (!state.profile.code || globalPresenceChannel) return;

  globalPresenceChannel = supabase.channel("retro-online", {
    config: { presence: { key: state.profile.code } },
  });

  const syncOnline = () => {
    const next = new Set();
    const states = globalPresenceChannel.presenceState();
    for (const code of Object.keys(states)) {
      if (code !== state.profile.code) next.add(code);
    }
    onlineCodes = next;
    renderDms();
    updateThreadOnlineDot();
  };

  globalPresenceChannel
    .on("presence", { event: "sync" }, syncOnline)
    .on("presence", { event: "join" }, syncOnline)
    .on("presence", { event: "leave" }, syncOnline)
    .subscribe(async (status) => {
      if (status === "SUBSCRIBED") {
        await globalPresenceChannel.track({
          code: state.profile.code,
          name: state.profile.name,
        });
      }
    });
}

function updateThreadOnlineDot() {
  const dot = $("threadOnlineDot");
  if (!dot) return;
  const active = state.activeThread;
  const show =
    active?.kind === "dm" &&
    !state.blockedCodes.includes(active.peerCode) &&
    onlineCodes.has(active.peerCode);
  dot.classList.toggle("show", Boolean(show));
}

function updateThreadStatusText() {
  const active = state.activeThread;
  if (!active) return;

  if (active.kind === "dm") {
    if (state.blockedCodes.includes(active.peerCode)) {
      $("threadStatus").textContent = "Blocked";
      return;
    }
    if (peerTypingMap.get(active.peerCode)) {
      $("threadStatus").textContent = "typing...";
      return;
    }
    $("threadStatus").textContent = active.peerCode;
  } else {
    const group = groupStore.getGroup(active.id);
    const typers = [...peerTypingMap.entries()]
      .filter(([code, activeTyping]) => activeTyping && code !== state.profile.code)
      .map(([code]) => group?.members.find((m) => m.code === code)?.name || code);

    if (typers.length === 1) {
      $("threadStatus").textContent = `${typers[0]} typing...`;
    } else if (typers.length > 1) {
      $("threadStatus").textContent = `${typers.length} people typing...`;
    } else {
      $("threadStatus").textContent = `${group?.members.length || 0} members`;
    }
  }
}

function subscribeThreadPresence(kind, id) {
  unsubscribeThreadPresence();
  peerTypingMap.clear();
  if (!id || !state.profile.code) return;

  presenceChannel = supabase.channel(`presence-${kind}-${id}`, {
    config: { presence: { key: state.profile.code } },
  });

  const syncFromState = () => {
    const nextMap = new Map();
    const states = presenceChannel.presenceState();
    for (const [code, entries] of Object.entries(states)) {
      if (code === state.profile.code) continue;
      nextMap.set(code, entries.some((e) => e.typing));
    }
    peerTypingMap = nextMap;
    updateThreadStatusText();
  };

  presenceChannel
    .on("presence", { event: "sync" }, syncFromState)
    .on("presence", { event: "join" }, syncFromState)
    .on("presence", { event: "leave" }, syncFromState)
    .subscribe(async (status) => {
      if (status === "SUBSCRIBED") {
        await presenceChannel.track({
          code: state.profile.code,
          name: state.profile.name,
          typing: false,
        });
      }
    });
}

function unsubscribeThreadPresence() {
  clearTimeout(typingTimeout);
  isTyping = false;
  peerTypingMap.clear();
  if (presenceChannel) {
    supabase.removeChannel(presenceChannel);
    presenceChannel = null;
  }
}

async function setTypingState(typing) {
  if (!presenceChannel || isTyping === typing) return;
  isTyping = typing;
  try {
    await presenceChannel.track({
      code: state.profile.code,
      name: state.profile.name,
      typing,
    });
  } catch {}
}

function applyTheme(theme) {
  document.documentElement.setAttribute("data-theme", theme);
  state.profile.theme = theme;
  safeSetStorage("retro_theme", theme);
  document.querySelectorAll(".theme-chip").forEach((chip) => {
    chip.classList.toggle("active", chip.dataset.setTheme === theme);
  });
}

function setNameEditMode(editing) {
  $("nameDisplayRow").classList.toggle("hidden", editing);
  $("nameEditRow").classList.toggle("hidden", !editing);
  if (editing) {
    $("displayNameInput").value = state.profile.name;
    $("displayNameInput").focus();
  }
}

function renderAvatarEl(el, name, avatar) {
  if (avatar) {
    el.innerHTML = `<img src="${escapeHtml(avatar)}" alt="${escapeHtml(name)}" />`;
  } else {
    el.textContent = (name || "R").charAt(0).toUpperCase();
  }
}

function updateDockBadges() {
  const dmUnread = dmStore.getTotalUnread();
  const grpUnread = groupStore.getTotalUnread();
  const totalUnread = dmUnread + grpUnread;

  const chatBadge = $("dockChatsBadge");
  if (chatBadge) {
    chatBadge.textContent = dmUnread > 99 ? "99+" : String(dmUnread);
    chatBadge.classList.toggle("show", dmUnread > 0);
  }

  const grpBadge = $("dockGroupsBadge");
  if (grpBadge) {
    grpBadge.textContent = grpUnread > 99 ? "99+" : String(grpUnread);
    grpBadge.classList.toggle("show", grpUnread > 0);
  }

  if ("setAppBadge" in navigator) {
    if (totalUnread > 0) {
      navigator.setAppBadge(totalUnread).catch(() => {});
    } else {
      navigator.clearAppBadge().catch(() => {});
    }
  }
}

function renderProfile() {
  $("profileNameText").textContent = state.profile.name;
  $("displayNameInput").value = state.profile.name;
  $("permanentCode").textContent = state.profile.code;
  const img = $("profileAvatarPreview");
  const fallback = $("profileAvatarFallback");
  if (state.profile.avatar) {
    img.src = state.profile.avatar;
    img.classList.add("show");
    fallback.style.display = "none";
  } else {
    img.classList.remove("show");
    fallback.style.display = "grid";
    fallback.textContent = state.profile.name.charAt(0).toUpperCase() || "R";
  }
}

function renderDms() {
  const threads = dmStore.listThreads();
  if (threads.length === 0) {
    $("dmList").innerHTML = `<p class="page-sub">No DMs yet. Tap the search icon to add someone by Chat Code.</p>`;
    updateDockBadges();
    return;
  }

  $("dmList").innerHTML = threads
    .map((dm) => {
      const blocked = state.blockedCodes.includes(dm.peerCode);
      const isOnline = !blocked && onlineCodes.has(dm.peerCode);
      const sub = blocked ? "Blocked" : dm.lastMessage || "Say hi...";
      const avatarHtml = dm.avatar
        ? `<img src="${escapeHtml(dm.avatar)}" alt="${escapeHtml(dm.name)}" />`
        : escapeHtml(dm.name.charAt(0).toUpperCase());
      return `
      <div class="card-row" data-open-dm="${escapeHtml(dm.id)}">
        <div class="avatar-wrap">
          <div class="avatar-circle">${avatarHtml}</div>
          <span class="online-dot ${isOnline ? "show" : ""}"></span>
        </div>
        <div class="row-meta">
          <div class="row-title">${escapeHtml(dm.name)}</div>
          <div class="row-sub">${escapeHtml(sub)}</div>
        </div>
        <div class="row-end">
          <div class="row-right">${formatTime(dm.updatedAt)}</div>
          ${dm.unreadCount > 0 ? `<span class="unread-badge">${dm.unreadCount > 99 ? "99+" : dm.unreadCount}</span>` : ""}
        </div>
      </div>`;
    })
    .join("");

  document.querySelectorAll("[data-open-dm]").forEach((el) => {
    el.addEventListener("click", () => {
      const thread = dmStore.listThreads().find((t) => t.id === el.dataset.openDm);
      if (thread) openDmThread(thread);
    });
  });

  updateDockBadges();
}

function renderGroups() {
  const groups = groupStore.listGroups();
  if (groups.length === 0) {
    $("groupList").innerHTML = `<p class="page-sub">No groups yet. Tap + New Group to create one.</p>`;
    updateDockBadges();
    return;
  }

  $("groupList").innerHTML = groups
    .map((g) => {
      const preview = g.lastMessage || "No messages yet";
      const avatarHtml = g.avatar
        ? `<img src="${escapeHtml(g.avatar)}" alt="${escapeHtml(g.name)}" />`
        : escapeHtml(g.name.charAt(0).toUpperCase());
      return `
      <div class="card-row" data-open-group="${escapeHtml(g.id)}">
        <div class="avatar-circle">${avatarHtml}</div>
        <div class="row-meta">
          <div class="row-title">${escapeHtml(g.name)}</div>
          <div class="row-sub">${escapeHtml(preview)}</div>
        </div>
        <div class="row-end">
          <div class="row-right">${g.members.length}</div>
          ${g.unreadCount > 0 ? `<span class="unread-badge">${g.unreadCount > 99 ? "99+" : g.unreadCount}</span>` : ""}
        </div>
      </div>`;
    })
    .join("");

  document.querySelectorAll("[data-open-group]").forEach((el) => {
    el.addEventListener("click", () => {
      const group = groupStore.getGroup(el.dataset.openGroup);
      if (group) openGroupThread(group);
    });
  });

  updateDockBadges();
}

function renderLists() {
  renderDms();
  renderGroups();

  $("callList").innerHTML = state.calls
    .map(
      (c) => `
      <div class="card-row">
        <div class="avatar-circle">${escapeHtml(c.name.charAt(0))}</div>
        <div class="row-meta">
          <div class="row-title">${escapeHtml(c.name)}</div>
          <div class="row-sub">${escapeHtml(c.type)}</div>
        </div>
        <div class="row-right">${escapeHtml(c.time)}</div>
      </div>`
    )
    .join("");

  $("gameGrid").innerHTML = state.games
    .map(
      (game) => `
      <div class="game-card" data-game-title="${escapeHtml(game.title)}">
        <h4>${escapeHtml(game.title)}</h4>
        <p>${escapeHtml(game.desc)}</p>
      </div>`
    )
    .join("");

  document.querySelectorAll("[data-game-title]").forEach((card) => {
    card.addEventListener("click", () => showToast(`${card.dataset.gameTitle} coming next`));
  });
}

async function openDmThread(thread) {
  groupStore.unsubscribeGroup();
  state.activeThread = { kind: "dm", id: thread.id, peerCode: thread.peerCode };
  renderAvatarEl($("threadAvatar"), thread.name, thread.avatar || "");
  $("threadName").textContent = thread.name;
  const blocked = state.blockedCodes.includes(thread.peerCode);
  $("threadStatus").textContent = blocked ? "Blocked" : thread.peerCode;
  $("threadOverlay").classList.add("open");
  updateThreadOnlineDot();
  subscribeThreadPresence("dm", thread.id);

  renderMessages();
  await dmStore.loadMessages(thread.id);
  renderMessages();
  renderDms();

  dmStore.subscribeThread(thread.id, () => {
    renderMessages();
    renderDms();
  });
}

async function openGroupThread(group) {
  dmStore.unsubscribeThread();
  state.activeThread = { kind: "group", id: group.id };
  renderAvatarEl($("threadAvatar"), group.name, group.avatar);
  $("threadName").textContent = group.name;
  $("threadStatus").textContent = `${group.members.length} members`;
  $("threadOverlay").classList.add("open");
  updateThreadOnlineDot();
  subscribeThreadPresence("group", group.id);

  renderMessages();
  await groupStore.loadMessages(group.id);
  renderMessages();
  renderGroups();

  groupStore.subscribeGroup(group.id, () => {
    renderMessages();
    renderGroups();
  });
}

function renderAttachmentHtml(att) {
  if (!att) return "";
  const url = att.url || att.dataUrl || "";
  if (!url) return "";
  if (att.kind === "audio") {
    return `<audio class="msg-audio" controls src="${escapeHtml(url)}"></audio>`;
  }
  if (att.kind === "image") {
    return `<img class="msg-img" src="${escapeHtml(url)}" alt="${escapeHtml(att.name || "image")}" />`;
  }
  return `<a class="msg-file" href="${escapeHtml(url)}" target="_blank" rel="noopener" download="${escapeHtml(att.name || "file")}">${escapeHtml(att.name || "Attachment")}</a>`;
}

function renderMessages() {
  const active = state.activeThread;
  if (!active) return;

  const msgs = active.kind === "dm" ? dmStore.getMessages(active.id) : groupStore.getMessages(active.id);

  $("threadMessages").innerHTML = msgs
    .map((m) => {
      const side = m.senderCode === state.profile.code ? "me" : "them";
      const senderLabel =
        active.kind === "group" && side === "them"
          ? `<div class="msg-sender">${escapeHtml(m.senderName || m.senderCode)}</div>`
          : "";
      const textHtml = m.text ? `<div>${escapeHtml(m.text)}</div>` : "";
      const attHtml = renderAttachmentHtml(m.attachment);
      let receiptHtml = "";
      if (side === "me") {
        if (active.kind === "dm") {
          receiptHtml = `<div class="msg-meta">${m.readAt ? "Read" : "Sent"}</div>`;
        } else {
          const othersRead = (m.readBy || []).filter((c) => c !== state.profile.code).length;
          receiptHtml = `<div class="msg-meta">${othersRead > 0 ? `Read · ${othersRead}` : "Sent"}</div>`;
        }
      }
      return `<div class="msg ${side}">${senderLabel}${textHtml}${attHtml}${receiptHtml}</div>`;
    })
    .join("");
  $("threadMessages").scrollTop = $("threadMessages").scrollHeight;
}

$("closeThreadBtn").addEventListener("click", () => {
  dmStore.unsubscribeThread();
  groupStore.unsubscribeGroup();
  unsubscribeThreadPresence();
  state.activeThread = null;
  state.pendingAttachment = null;
  $("attachmentPreview").classList.add("hidden");
  $("emojiPopover").classList.add("hidden");
  $("threadOverlay").classList.remove("open");
  updateThreadOnlineDot();
});

// Typing indicator input listener
$("messageInput").addEventListener("input", () => {
  if (!state.activeThread) return;
  setTypingState(true);
  clearTimeout(typingTimeout);
  typingTimeout = setTimeout(() => setTypingState(false), 1600);
});

// Emoji picker
$("emojiPopover").innerHTML = EMOJIS.map((em) => `<button type="button" class="emoji-btn" data-em="${em}">${em}</button>`).join("");
$("emojiBtn").addEventListener("click", () => $("emojiPopover").classList.toggle("hidden"));
$("emojiPopover").querySelectorAll(".emoji-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    $("messageInput").value += btn.dataset.em;
    $("messageInput").focus();
  });
});

// File attachment
$("attachBtn").addEventListener("click", () => $("fileAttachInput").click());
$("fileAttachInput").addEventListener("change", (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    const isImage = file.type.startsWith("image/");
    state.pendingAttachment = {
      kind: isImage ? "image" : "file",
      name: file.name,
      dataUrl: reader.result,
      mimeType: file.type,
    };
    $("attachmentPreview").innerHTML = `
      <span>Attached: <strong>${escapeHtml(file.name)}</strong></span>
      <button type="button" class="pill-btn" id="clearAttBtn">Remove</button>`;
    $("attachmentPreview").classList.remove("hidden");
    $("clearAttBtn").addEventListener("click", () => {
      state.pendingAttachment = null;
      $("attachmentPreview").classList.add("hidden");
      $("fileAttachInput").value = "";
    });
  };
  reader.readAsDataURL(file);
});

// Voice note recording
$("voiceBtn").addEventListener("click", async () => {
  if (state.recorder && state.recorder.state === "recording") {
    state.recorder.stop();
    return;
  }
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
    showToast("Voice recording unavailable here");
    return;
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    state.recordChunks = [];
    const rec = new MediaRecorder(stream);
    state.recorder = rec;
    rec.ondataavailable = (ev) => {
      if (ev.data.size > 0) state.recordChunks.push(ev.data);
    };
    rec.onstop = () => {
      stream.getTracks().forEach((t) => t.stop());
      $("voiceBtn").classList.remove("recording");
      $("recIndicator").classList.add("hidden");
      const blob = new Blob(state.recordChunks, { type: "audio/webm" });
      const reader = new FileReader();
      reader.onload = () => {
        state.pendingAttachment = { kind: "audio", name: "Voice note", dataUrl: reader.result, mimeType: "audio/webm" };
        $("attachmentPreview").innerHTML = `
          <span>Voice note ready</span>
          <button type="button" class="pill-btn" id="clearAttBtn">Remove</button>`;
        $("attachmentPreview").classList.remove("hidden");
        $("clearAttBtn").addEventListener("click", () => {
          state.pendingAttachment = null;
          $("attachmentPreview").classList.add("hidden");
        });
      };
      reader.readAsDataURL(blob);
    };
    rec.start();
    $("voiceBtn").classList.add("recording");
    $("recIndicator").classList.remove("hidden");
  } catch {
    showToast("Mic permission denied");
  }
});

// Send message
$("messageForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const active = state.activeThread;
  if (!active) return;

  if (active.kind === "dm" && state.blockedCodes.includes(active.peerCode)) {
    showToast("Unblock user to send messages");
    return;
  }

  const text = $("messageInput").value.trim();
  const attachment = state.pendingAttachment;
  if (!text && !attachment) return;

  clearTimeout(typingTimeout);
  setTypingState(false);

  if (active.kind === "dm") {
    const payloadText = text || (attachment.kind === "audio" ? "Voice note" : attachment.name);
    await dmStore.sendMessage(active.id, state.profile.code, payloadText, attachment);
    renderDms();
  } else {
    const payloadText = text || (attachment.kind === "audio" ? "Voice note" : attachment.name);
    await groupStore.sendMessage(active.id, payloadText, attachment);
    renderGroups();
  }

  $("messageInput").value = "";
  state.pendingAttachment = null;
  $("fileAttachInput").value = "";
  $("attachmentPreview").classList.add("hidden");
  $("emojiPopover").classList.add("hidden");
  renderMessages();
});

// Full-Screen DM / Group Info Sheet
$("openThreadInfoBtn").addEventListener("click", () => {
  const active = state.activeThread;
  if (!active) return;

  if (active.kind === "dm") {
    const dm = dmStore.listThreads().find((t) => t.id === active.id);
    if (!dm) return;
    const isBlocked = state.blockedCodes.includes(dm.peerCode);
    $("infoPageTitle").textContent = "Contact Info";
    const avatarHtml = dm.avatar
      ? `<img src="${escapeHtml(dm.avatar)}" alt="${escapeHtml(dm.name)}" class="profile-avatar show" />`
      : `<div class="profile-avatar-fallback">${escapeHtml(dm.name.charAt(0).toUpperCase())}</div>`;

    $("threadInfoBody").innerHTML = `
      <div class="profile-avatar-wrap">
        ${avatarHtml}
        <h3>${escapeHtml(dm.name)}</h3>
        <span class="code-text">${escapeHtml(dm.peerCode)}</span>
      </div>
      <div class="info-actions">
        <button class="pill-btn full-w" id="clearDmBtn" type="button">Clear chat</button>
        <button class="danger-btn" id="toggleBlockBtn" type="button">${isBlocked ? "Unblock user" : "Block user"}</button>
      </div>`;

    $("clearDmBtn").addEventListener("click", () => {
      dmStore.clearThread(dm.id);
      renderMessages();
      renderDms();
      showToast("Chat cleared");
    });

    $("toggleBlockBtn").addEventListener("click", () => {
      if (state.blockedCodes.includes(dm.peerCode)) {
        state.blockedCodes = state.blockedCodes.filter((c) => c !== dm.peerCode);
        showToast("User unblocked");
      } else {
        state.blockedCodes.push(dm.peerCode);
        showToast("User blocked");
      }
      saveJson(BLOCKED_STORAGE_KEY, state.blockedCodes);
      updateThreadStatusText();
      updateThreadOnlineDot();
      renderDms();
      $("openThreadInfoBtn").click();
    });
  } else {
    renderGroupInfoPage(active.id);
  }

  $("threadInfoPage").classList.add("open");
});

function renderGroupInfoPage(groupId) {
  const group = groupStore.getGroup(groupId);
  if (!group) return;
  const isAdmin = group.adminCode === state.profile.code;

  $("infoPageTitle").textContent = "Group Info";
  const avatarHtml = group.avatar
    ? `<img src="${escapeHtml(group.avatar)}" alt="${escapeHtml(group.name)}" class="profile-avatar show" />`
    : `<div class="profile-avatar-fallback">${escapeHtml(group.name.charAt(0).toUpperCase())}</div>`;

  const membersHtml = group.members
    .map((m) => {
      const isMe = m.code === state.profile.code;
      const isMemberAdmin = m.code === group.adminCode;
      const removeBtn =
        isAdmin && !isMe
          ? `<button class="pill-btn" data-remove-member="${escapeHtml(m.code)}" type="button">Remove</button>`
          : "";
      return `
        <div class="member-row">
          <div class="member-meta">
            <div class="avatar-circle sm">${escapeHtml(m.name.charAt(0).toUpperCase())}</div>
            <div>
              <div class="row-title">${escapeHtml(m.name)}</div>
              <div class="row-sub">${escapeHtml(m.code)}</div>
            </div>
          </div>
          <div style="display:flex;align-items:center;gap:6px;">
            ${isMemberAdmin ? `<span class="member-badge">Admin</span>` : ""}
            ${removeBtn}
          </div>
        </div>`;
    })
    .join("");

  const addableDms = dmStore
    .listThreads()
    .filter(
      (t) =>
        t.peerCode &&
        t.peerCode !== state.profile.code &&
        !group.members.some((m) => m.code === t.peerCode)
    );

  const addFromDmHtml = isAdmin
    ? `
      <div class="field-group">
        <label>Add from Active Chats</label>
        ${
          addableDms.length === 0
            ? `<p class="page-sub">No active chats available to be added</p>`
            : addableDms
                .map((dm) => {
                  const av = dm.avatar
                    ? `<img src="${escapeHtml(dm.avatar)}" alt="${escapeHtml(dm.name)}" />`
                    : escapeHtml((dm.name || "R").charAt(0).toUpperCase());
                  return `
                    <div class="member-row">
                      <div class="member-meta">
                        <div class="avatar-circle sm">${av}</div>
                        <div>
                          <div class="row-title">${escapeHtml(dm.name)}</div>
                          <div class="row-sub">${escapeHtml(dm.peerCode)}</div>
                        </div>
                      </div>
                      <button class="pill-btn" data-add-dm-member="${escapeHtml(dm.peerCode)}" type="button">Add</button>
                    </div>`;
                })
                .join("")
        }
      </div>`
    : "";

  const adminControlsHtml = isAdmin
    ? `
      <div class="field-group">
        <label>Group Name</label>
        <div class="inline-field">
          <input type="text" id="editGroupNameInput" value="${escapeHtml(group.name)}" />
          <button class="primary-btn" id="saveGroupNameBtn" type="button">Save</button>
        </div>
      </div>
      ${addFromDmHtml}
      <div class="info-actions">
        <button class="danger-btn" id="deleteGroupBtn" type="button">Delete group</button>
      </div>`
    : "";

  $("threadInfoBody").innerHTML = `
    <div class="profile-avatar-wrap">
      ${avatarHtml}
      ${isAdmin ? `<label for="groupAvatarInput" class="pill-btn">Change Group DP</label><input type="file" id="groupAvatarInput" accept="image/*" hidden />` : ""}
    </div>
    ${adminControlsHtml}
    <div class="field-group">
      <label>Members (${group.members.length})</label>
      ${membersHtml}
    </div>`;

  if (isAdmin) {
    $("groupAvatarInput").addEventListener("change", (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = async () => {
        const publicUrl = await groupStore.updateGroupAvatar(group.id, reader.result, file.type);
        if (!publicUrl) {
          showToast("Failed to update group DP");
          return;
        }
        renderAvatarEl($("threadAvatar"), group.name, publicUrl);
        renderGroups();
        renderGroupInfoPage(group.id);
        showToast("Group DP updated");
      };
      reader.readAsDataURL(file);
    });

    $("saveGroupNameBtn").addEventListener("click", async () => {
      const nextName = $("editGroupNameInput").value.trim();
      if (!nextName) return;
      const ok = await groupStore.updateGroupName(group.id, nextName);
      if (!ok) {
        showToast("Could not rename group");
        return;
      }
      $("threadName").textContent = nextName;
      renderGroups();
      showToast("Group renamed");
    });

    document.querySelectorAll("[data-add-dm-member]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const code = btn.dataset.addDmMember;
        const res = await groupStore.addMember(group.id, code);
        if (!res.ok) {
          showToast(res.reason || "Could not add member");
          return;
        }
        $("threadStatus").textContent = `${group.members.length} members`;
        renderGroups();
        renderGroupInfoPage(group.id);
        showToast("Member added");
      });
    });

    document.querySelectorAll("[data-remove-member]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const code = btn.dataset.removeMember;
        const ok = await groupStore.removeMember(group.id, code);
        if (!ok) {
          showToast("Could not remove member");
          return;
        }
        $("threadStatus").textContent = `${group.members.length} members`;
        renderGroups();
        renderGroupInfoPage(group.id);
        showToast("Member removed");
      });
    });

    $("deleteGroupBtn").addEventListener("click", async () => {
      const ok = await groupStore.deleteGroup(group.id);
      if (!ok) {
        showToast("Could not delete group");
        return;
      }
      groupStore.unsubscribeGroup();
      unsubscribeThreadPresence();
      $("threadInfoPage").classList.remove("open");
      $("threadOverlay").classList.remove("open");
      state.activeThread = null;
      renderGroups();
      showToast("Group deleted");
    });
  }
}

$("closeThreadInfoBtn").addEventListener("click", () => {
  $("threadInfoPage").classList.remove("open");
});

// ---------------- FULL-PAGE CREATE GROUP ----------------
function resetNewGroupPage() {
  newGroupAvatarDataUrl = "";
  newGroupAvatarMime = "image/jpeg";
  selectedGroupCodes = new Set();
  $("newGroupNameInput").value = "";
  $("newGroupAvatarInput").value = "";
  $("newGroupAvatarPreview").classList.remove("show");
  $("newGroupAvatarPreview").removeAttribute("src");
  $("newGroupAvatarFallback").style.display = "grid";
  $("newGroupAvatarFallback").textContent = "+";
  renderNewGroupDmPicker();
}

function renderNewGroupDmPicker() {
  const dmThreads = dmStore.listThreads().filter((t) => t.peerCode && t.peerCode !== state.profile.code);
  if (dmThreads.length === 0) {
    $("newGroupDmPicker").innerHTML = `<p class="page-sub">No active chats available to be added</p>`;
    return;
  }

  $("newGroupDmPicker").innerHTML = dmThreads
    .map((dm) => {
      const added = selectedGroupCodes.has(dm.peerCode);
      const avatarHtml = dm.avatar
        ? `<img src="${escapeHtml(dm.avatar)}" alt="${escapeHtml(dm.name)}" />`
        : escapeHtml((dm.name || "R").charAt(0).toUpperCase());
      return `
        <div class="member-row">
          <div class="member-meta">
            <div class="avatar-circle sm">${avatarHtml}</div>
            <div>
              <div class="row-title">${escapeHtml(dm.name)}</div>
              <div class="row-sub">${escapeHtml(dm.peerCode)}</div>
            </div>
          </div>
          <button type="button" class="pill-btn ${added ? "added" : ""}" data-pick-code="${escapeHtml(dm.peerCode)}">
            ${added ? "Added" : "Add"}
          </button>
        </div>`;
    })
    .join("");

  $("newGroupDmPicker").querySelectorAll("[data-pick-code]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const code = btn.dataset.pickCode;
      if (selectedGroupCodes.has(code)) selectedGroupCodes.delete(code);
      else selectedGroupCodes.add(code);
      renderNewGroupDmPicker();
    });
  });
}

$("newGroupBtn").addEventListener("click", () => {
  resetNewGroupPage();
  $("newGroupPage").classList.add("open");
});

$("closeNewGroupBtn").addEventListener("click", () => {
  $("newGroupPage").classList.remove("open");
});

$("newGroupAvatarInput").addEventListener("change", (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    newGroupAvatarDataUrl = reader.result;
    newGroupAvatarMime = file.type || "image/jpeg";
    $("newGroupAvatarPreview").src = newGroupAvatarDataUrl;
    $("newGroupAvatarPreview").classList.add("show");
    $("newGroupAvatarFallback").style.display = "none";
  };
  reader.readAsDataURL(file);
});

$("createGroupSubmitBtn").addEventListener("click", async () => {
  const name = $("newGroupNameInput").value.trim();
  if (!name) {
    showToast("Enter a group name");
    return;
  }

  const btn = $("createGroupSubmitBtn");
  btn.disabled = true;
  const created = await groupStore.createGroup({
    name,
    avatarDataUrl: newGroupAvatarDataUrl,
    avatarMimeType: newGroupAvatarMime,
    extraCodes: [...selectedGroupCodes],
  });
  btn.disabled = false;

  if (!created) {
    showToast("Could not create group");
    return;
  }

  $("newGroupPage").classList.remove("open");
  renderGroups();
  showToast("Group created");
});

// Dock navigation
document.querySelectorAll(".dock-item").forEach((btn) => {
  btn.addEventListener("click", () => {
    const tab = btn.dataset.tab;
    document.querySelectorAll(".dock-item").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    document.querySelectorAll(".view").forEach((v) => v.classList.remove("active"));
    $(`view-${tab}`).classList.add("active");
  });
});

// Profile page
$("openProfileBtn").addEventListener("click", () => {
  setNameEditMode(false);
  renderProfile();
  $("profilePage").classList.add("open");
});

$("closeProfileBtn").addEventListener("click", () => {
  setNameEditMode(false);
  $("profilePage").classList.remove("open");
});

// Search modal
$("openSearchBtn").addEventListener("click", () => $("searchModal").classList.add("open"));

document.querySelectorAll("[data-close]").forEach((btn) => {
  btn.addEventListener("click", () => $(btn.dataset.close).classList.remove("open"));
});

document.querySelectorAll(".modal-backdrop").forEach((backdrop) => {
  backdrop.addEventListener("click", (e) => {
    if (e.target === backdrop) backdrop.classList.remove("open");
  });
});

// REAL Supabase Chat Code Search
$("lookupCodeBtn").addEventListener("click", async () => {
  const code = $("chatCodeInput").value.trim().toUpperCase();
  const result = $("searchResult");
  if (!code) {
    result.innerHTML = `<p class="modal-sub">Enter a Chat Code first.</p>`;
    return;
  }
  if (code === state.profile.code) {
    result.innerHTML = `<p class="modal-sub">That's your own Chat Code.</p>`;
    return;
  }

  result.innerHTML = `<p class="modal-sub">Searching...</p>`;
  const { data: user, error } = await supabase
    .from("profiles")
    .select("id, chat_code, name, avatar_url")
    .eq("chat_code", code)
    .maybeSingle();

  if (error) {
    result.innerHTML = `<p class="modal-sub">Search error: ${escapeHtml(error.message)}</p>`;
    return;
  }
  if (!user) {
    result.innerHTML = `<p class="modal-sub">No user found for <strong>${escapeHtml(code)}</strong>.</p>`;
    return;
  }

  const avatarHtml = user.avatar_url
    ? `<img src="${escapeHtml(user.avatar_url)}" alt="${escapeHtml(user.name)}" />`
    : escapeHtml((user.name || "R").charAt(0).toUpperCase());

  result.innerHTML = `
    <div class="card-row">
      <div class="avatar-circle">${avatarHtml}</div>
      <div class="row-meta">
        <div class="row-title">${escapeHtml(user.name)}</div>
        <div class="row-sub">${escapeHtml(user.chat_code)}</div>
      </div>
      <button class="primary-btn" id="startDmFromCode" type="button">Message</button>
    </div>`;

  $("startDmFromCode").addEventListener("click", async () => {
    const thread = dmStore.openOrCreateDm({
      code: user.chat_code,
      name: user.name,
      avatar: user.avatar_url || "",
      online: false,
    });
    $("searchModal").classList.remove("open");
    renderDms();
    await openDmThread(thread);
  });
});

// Guarded name editing
$("startNameEditBtn").addEventListener("click", () => setNameEditMode(true));
$("cancelNameEditBtn").addEventListener("click", () => setNameEditMode(false));

$("saveNameBtn").addEventListener("click", async () => {
  const newName = $("displayNameInput").value.trim();
  if (!newName) return;
  state.profile.name = newName;
  safeSetStorage("retro_name", newName);
  groupStore.setUser({ id: state.profile.id, code: state.profile.code, name: newName });
  if (pendingUser) {
    await supabase.auth.updateUser({ data: { name: newName } });
    await upsertProfileRow(pendingUser, { name: newName });
  }
  renderProfile();
  setNameEditMode(false);
  showToast("Name updated");
});

$("copyCodeBtn").addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(state.profile.code);
  } catch {}
  showToast("Chat code copied");
});

$("avatarUpload").addEventListener("change", (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = async () => {
    const dataUrl = reader.result;
    state.profile.avatar = dataUrl;
    safeSetStorage("retro_avatar", dataUrl);
    if (pendingUser?.email) {
      safeSetStorage(`retro_avatar_${pendingUser.email.toLowerCase()}`, dataUrl);
    }
    renderProfile();

    if (pendingUser?.id) {
      const publicUrl = await uploadAvatarToSupabase(pendingUser.id, dataUrl);
      if (publicUrl) {
        state.profile.avatar = publicUrl;
        safeSetStorage("retro_avatar", publicUrl);
        safeSetStorage(`retro_avatar_${(pendingUser.email || "").toLowerCase()}`, publicUrl);
        await supabase.auth.updateUser({ data: { avatar_url: publicUrl } });
        await upsertProfileRow(pendingUser, { avatar_url: publicUrl });
        renderProfile();
      }
    }
    showToast("Photo updated");
  };
  reader.readAsDataURL(file);
});

document.querySelectorAll(".theme-chip").forEach((chip) => {
  chip.addEventListener("click", () => applyTheme(chip.dataset.setTheme));
});

// ---------------- PASSWORD EYE TOGGLES ----------------
document.querySelectorAll("[data-toggle-pw]").forEach((btn) => {
  btn.addEventListener("click", () => {
    const input = $(btn.dataset.togglePw);
    if (!input) return;
    const isHidden = input.type === "password";
    input.type = isHidden ? "text" : "password";
    btn.querySelector(".eye-open")?.classList.toggle("hidden", isHidden);
    btn.querySelector(".eye-closed")?.classList.toggle("hidden", !isHidden);
    btn.setAttribute("aria-label", isHidden ? "Hide password" : "Show password");
  });
});

// ---------------- SUPABASE AUTH GATE ----------------
function showAuthView(view) {
  const isTabView = view === "login" || view === "signup";
  $("authTabs").classList.toggle("hidden", !isTabView);
  $("loginForm").classList.toggle("hidden", view !== "login");
  $("signupForm").classList.toggle("hidden", view !== "signup");
  $("verifySignupForm").classList.toggle("hidden", view !== "verify");
  $("forgotForm").classList.toggle("hidden", view !== "forgot");
  $("resetPasswordForm").classList.toggle("hidden", view !== "reset");
  $("codeRevealView").classList.toggle("hidden", view !== "reveal");

  if (isTabView) {
    document.querySelectorAll(".auth-tab").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.authTab === view);
    });
    $("authSub").textContent = "Sign up or log in to enter.";
  } else if (view === "verify") {
    $("authSub").textContent = "Verify your email";
  } else if (view === "forgot") {
    $("authSub").textContent = "Reset your account password.";
  } else if (view === "reset") {
    $("authSub").textContent = "Choose a new password.";
  } else if (view === "reveal") {
    $("authSub").textContent = "Email verified!";
  }
}

async function syncProfileFromUser(user) {
  const meta = user.user_metadata || {};
  const email = (user.email || "").toLowerCase();

  const { data: dbProfile } = await supabase
    .from("profiles")
    .select("name, chat_code, avatar_url")
    .eq("id", user.id)
    .maybeSingle();

  const name = dbProfile?.name || meta.name || email.split("@")[0] || "User";
  const code = dbProfile?.chat_code || meta.chat_code || generateChatCode();

  let avatar =
    dbProfile?.avatar_url ||
    meta.avatar_url ||
    localStorage.getItem(`retro_avatar_${email}`) ||
    signupAvatarDataUrl ||
    "";

  if (avatar && avatar.startsWith("data:") && !dbProfile?.avatar_url) {
    const publicUrl = await uploadAvatarToSupabase(user.id, avatar);
    if (publicUrl) {
      avatar = publicUrl;
      await supabase.auth.updateUser({ data: { avatar_url: publicUrl } });
    }
  }

  state.profile.id = user.id;
  state.profile.name = name;
  state.profile.code = code;
  state.profile.avatar = avatar;

  safeSetStorage("retro_name", name);
  safeSetStorage("retro_code", code);
  if (avatar) {
    safeSetStorage("retro_avatar", avatar);
    safeSetStorage(`retro_avatar_${email}`, avatar);
  }

  dmStore.setMyCode(code);
  groupStore.setUser({ id: user.id, code, name });
  await upsertProfileRow(user, { name, chat_code: code, avatar_url: avatar });
}

async function enterApp(user) {
  pendingUser = user;
  await syncProfileFromUser(user);
  applyTheme(state.profile.theme);
  renderProfile();
  await Promise.all([dmStore.syncThreadsFromSupabase(), groupStore.syncGroups()]);
  renderLists();
  initGlobalPresence();
  if ("Notification" in window) {
    if (Notification.permission === "default") {
      try {
        await Notification.requestPermission();
      } catch {}
    }
    await registerPushSubscription();
  }
  $("authGate").classList.remove("open");
}

async function showRevealScreen(user) {
  pendingUser = user;
  await syncProfileFromUser(user);

  $("revealWelcome").textContent = `Congratulations, ${state.profile.name}! Your account is created.`;
  $("revealCodeText").textContent = state.profile.code;

  if (state.profile.avatar) {
    $("revealAvatarPreview").src = state.profile.avatar;
    $("revealAvatarPreview").classList.add("show");
    $("revealAvatarFallback").style.display = "none";
  } else {
    $("revealAvatarPreview").classList.remove("show");
    $("revealAvatarFallback").style.display = "grid";
    $("revealAvatarFallback").textContent = state.profile.name.charAt(0).toUpperCase();
  }
  $("authGate").classList.add("open");
  showAuthView("reveal");
}

async function initAuthGate() {
  const maxDob = new Date();
  maxDob.setFullYear(maxDob.getFullYear() - 16);
  const maxDobStr = `${maxDob.getFullYear()}-${String(maxDob.getMonth() + 1).padStart(2, "0")}-${String(maxDob.getDate()).padStart(2, "0")}`;
  $("signupDob").max = maxDobStr;

  $("signupDob").addEventListener("change", () => {
    const val = $("signupDob").value;
    const valid = !val || isAtLeast16(val);
    $("dobError").classList.toggle("hidden", valid);
    if (val && !valid) showToast("You must be at least 16 years old");
  });

  document.querySelectorAll(".auth-tab").forEach((btn) => {
    btn.addEventListener("click", () => showAuthView(btn.dataset.authTab));
  });

  $("openForgotBtn").addEventListener("click", () => showAuthView("forgot"));
  $("backToLoginBtn").addEventListener("click", () => showAuthView("login"));
  $("backFromVerifyBtn").addEventListener("click", () => showAuthView("login"));

  $("signupAvatarInput").addEventListener("change", (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      signupAvatarDataUrl = reader.result;
      $("signupAvatarPreview").src = signupAvatarDataUrl;
      $("signupAvatarPreview").classList.add("show");
      $("signupAvatarFallback").style.display = "none";
    };
    reader.readAsDataURL(file);
  });

  $("signupForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const name = $("signupName").value.trim();
    const email = $("signupEmail").value.trim().toLowerCase();
    const dob = $("signupDob").value;
    const password = $("signupPassword").value;

    if (!isAtLeast16(dob)) {
      $("dobError").classList.remove("hidden");
      showToast("You must be 16 or older to join RETRO");
      $("signupDob").focus();
      return;
    }
    $("dobError").classList.add("hidden");
    if (!name || !email || password.length < 6) return;

    const btn = $("signupSubmitBtn");
    btn.disabled = true;
    const chatCode = generateChatCode();

    const { data, error } = await supabase.auth.signUp({
      email,
      password,
      options: {
        emailRedirectTo: getRedirectUrl(),
        data: { name, dob, chat_code: chatCode },
      },
    });
    btn.disabled = false;

    if (error) {
      showToast(error.message);
      return;
    }

    if (signupAvatarDataUrl) {
      safeSetStorage(`retro_avatar_${email}`, signupAvatarDataUrl);
    }

    pendingEmail = email;
    if (data.session?.user) {
      await showRevealScreen(data.session.user);
    } else {
      safeSetStorage("retro_pending_welcome", "1");
      $("verifySignupText").textContent =
        `We sent a confirmation link to ${email}. Tap it to verify your account and get your permanent Chat Code.`;
      showAuthView("verify");
      showToast("Confirmation link sent to your email");
    }
  });

  $("resendSignupCodeBtn").addEventListener("click", async () => {
    if (!pendingEmail) return;
    const { error } = await supabase.auth.resend({
      type: "signup",
      email: pendingEmail,
      options: { emailRedirectTo: getRedirectUrl() },
    });
    showToast(error ? error.message : "Confirmation link resent");
  });

  $("revealCopyBtn").addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText($("revealCodeText").textContent);
    } catch {}
    showToast("Chat code copied");
  });

  $("enterRetroBtn").addEventListener("click", () => {
    localStorage.removeItem("retro_pending_welcome");
    if (pendingUser) enterApp(pendingUser);
  });

  $("loginForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const email = $("loginEmail").value.trim().toLowerCase();
    const password = $("loginPassword").value;

    const btn = $("loginSubmitBtn");
    btn.disabled = true;
    const { data, error } = await supabase.auth.signInWithPassword({ email, password });
    btn.disabled = false;

    if (error) {
      showToast(error.message);
      return;
    }
    await enterApp(data.user);
  });

  $("forgotForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const email = $("forgotEmail").value.trim().toLowerCase();
    if (!email || !email.includes("@")) {
      showToast("Enter a valid email first");
      return;
    }
    const btn = $("sendResetCodeBtn");
    btn.disabled = true;
    const { error } = await supabase.auth.resetPasswordForEmail(email, {
      redirectTo: getRedirectUrl(),
    });
    btn.disabled = false;

    if (error) {
      showToast(error.message);
      return;
    }
    showToast("Password reset link sent to your email");
    showAuthView("login");
  });

  $("resetPasswordForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const newPassword = $("forgotNewPassword").value;
    if (newPassword.length < 6) {
      showToast("Password must be at least 6 characters");
      return;
    }
    const btn = $("forgotSubmitBtn");
    btn.disabled = true;
    const { error } = await supabase.auth.updateUser({ password: newPassword });
    btn.disabled = false;

    if (error) {
      showToast(error.message);
      return;
    }
    $("resetPasswordForm").reset();
    showToast("Password updated");
    const { data } = await supabase.auth.getSession();
    if (data.session?.user) await enterApp(data.session.user);
    else showAuthView("login");
  });

  $("logoutBtn")?.addEventListener("click", async () => {
    await supabase.auth.signOut();
    ["retro_name", "retro_code", "retro_avatar", "retro_dms_v1", "retro_messages_v1"].forEach((k) =>
      localStorage.removeItem(k)
    );
    dmStore.unsubscribeThread();
    groupStore.unsubscribeGroup();
    unsubscribeThreadPresence();
    if (globalPresenceChannel) {
      supabase.removeChannel(globalPresenceChannel);
      globalPresenceChannel = null;
    }
    onlineCodes.clear();
    pendingUser = null;
    state.profile.id = "";
    state.profile.name = "User";
    state.profile.code = "RTR-0000";
    state.profile.avatar = "";
    $("profilePage").classList.remove("open");
    $("threadOverlay").classList.remove("open");
    $("authGate").classList.add("open");
    showAuthView("login");
    showToast("Logged out");
  });

  supabase.auth.onAuthStateChange((event, session) => {
    if (event === "PASSWORD_RECOVERY") {
      $("authGate").classList.add("open");
      showAuthView("reset");
      return;
    }
    if (event === "SIGNED_IN" && session?.user) {
      const wantsWelcome =
        localStorage.getItem("retro_pending_welcome") === "1" ||
        window.location.hash.includes("type=signup");
      if (wantsWelcome) showRevealScreen(session.user);
      else enterApp(session.user);
    }
  });

  applyTheme(state.profile.theme);
  const { data } = await supabase.auth.getSession();
  if (data.session?.user) {
    const wantsWelcome =
      localStorage.getItem("retro_pending_welcome") === "1" ||
      window.location.hash.includes("type=signup");
    if (wantsWelcome) await showRevealScreen(data.session.user);
    else await enterApp(data.session.user);
  } else {
    $("authGate").classList.add("open");
    showAuthView("login");
  }
}

initAuthGate();

if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("./sw.js").catch((err) => console.warn("SW error:", err));
  });
}
