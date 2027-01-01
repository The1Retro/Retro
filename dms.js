const DM_STORAGE_KEY = "retro_dms_v1";
const MSG_STORAGE_KEY = "retro_messages_v1";

function readJson(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function writeJson(key, value) {
  localStorage.setItem(key, JSON.stringify(value));
}

export function createDmStore(transport = null) {
  let threads = readJson(DM_STORAGE_KEY, []);
  let messagesByThread = readJson(MSG_STORAGE_KEY, {});
  let activeUnsub = null;

  function persist() {
    writeJson(DM_STORAGE_KEY, threads);
    writeJson(MSG_STORAGE_KEY, messagesByThread);
  }

  function listThreads() {
    return [...threads].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  }

  function getMessages(threadId) {
    return messagesByThread[threadId] || [];
  }

  function openOrCreateDm({ code, name, online = false }) {
    const normalizedCode = code.trim().toUpperCase();
    const threadId = `dm_${normalizedCode}`;
    let thread = threads.find((t) => t.id === threadId);

    if (!thread) {
      thread = {
        id: threadId,
        peerCode: normalizedCode,
        name,
        online,
        lastMessage: "",
        updatedAt: Date.now(),
      };
      threads.unshift(thread);
      if (!messagesByThread[threadId]) messagesByThread[threadId] = [];
      persist();
    }
    return thread;
  }

  function clearThread(threadId) {
    if (!threadId) return;
    messagesByThread[threadId] = [];
    const thread = threads.find((t) => t.id === threadId);
    if (thread) {
      thread.lastMessage = "";
      thread.updatedAt = Date.now();
    }
    persist();
  }

  async function sendMessage(threadId, senderCode, text, attachment = null) {
    const clean = (text || "").trim();
    if ((!clean && !attachment) || !threadId) return null;

    const msg = {
      id: `msg_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      threadId,
      senderCode,
      text: clean,
      attachment,
      createdAt: Date.now(),
    };

    if (!messagesByThread[threadId]) messagesByThread[threadId] = [];
    messagesByThread[threadId].push(msg);

    const thread = threads.find((t) => t.id === threadId);
    if (thread) {
      thread.lastMessage = clean || (attachment?.name || "Media");
      thread.updatedAt = msg.createdAt;
    }
    persist();

    // Hook for Supabase Realtime later
    if (transport?.sendMessage) {
      await transport.sendMessage(msg);
    }
    return msg;
  }

  function subscribeThread(threadId, onMessage) {
    if (activeUnsub) activeUnsub();
    activeUnsub = transport?.subscribeThread
      ? transport.subscribeThread(threadId, (incoming) => {
          const list = messagesByThread[threadId] || [];
          if (list.some((m) => m.id === incoming.id)) return;
          list.push(incoming);
          messagesByThread[threadId] = list;
          const thread = threads.find((t) => t.id === threadId);
          if (thread) {
            thread.lastMessage = incoming.text;
            thread.updatedAt = incoming.createdAt || Date.now();
          }
          persist();
          onMessage(incoming);
        })
      : null;
  }

  function unsubscribeThread() {
    if (activeUnsub) {
      activeUnsub();
      activeUnsub = null;
    }
  }

  return {
    listThreads,
    getMessages,
    openOrCreateDm,
    clearThread,
    sendMessage,
    subscribeThread,
    unsubscribeThread,
  };
}
