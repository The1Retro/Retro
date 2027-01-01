import { supabase } from "./supabaseClient.js";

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
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {}
}

function makeRoomId(codeA, codeB) {
  return [codeA.toUpperCase(), codeB.toUpperCase()].sort().join("__");
}

async function uploadDmAttachment(roomId, attachment) {
  if (!attachment?.dataUrl) return null;
  try {
    const res = await fetch(attachment.dataUrl);
    const blob = await res.blob();
    const safeName = (attachment.name || "file").replace(/[^a-zA-Z0-9._-]/g, "_");
    const path = `dm/${roomId}/${Date.now()}_${safeName}`;
    const { error } = await supabase.storage
      .from("retro-media")
      .upload(path, blob, { contentType: attachment.mimeType || blob.type || "application/octet-stream" });
    if (error) return null;
    const { data } = supabase.storage.from("retro-media").getPublicUrl(path);
    return {
      kind: attachment.kind,
      name: attachment.name,
      url: data?.publicUrl || "",
    };
  } catch {
    return null;
  }
}

export function createDmStore() {
  let myCode = "";
  let threads = readJson(DM_STORAGE_KEY, []);
  let messagesByThread = readJson(MSG_STORAGE_KEY, {});
  let activeChannel = null;

  function persist() {
    writeJson(DM_STORAGE_KEY, threads);
    writeJson(MSG_STORAGE_KEY, messagesByThread);
  }

  function setMyCode(code) {
    myCode = (code || "").toUpperCase();
  }

  function listThreads() {
    return [...threads].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  }

  function getMessages(threadId) {
    return messagesByThread[threadId] || [];
  }

  function getTotalUnread() {
    return threads.reduce((sum, t) => sum + (t.unreadCount || 0), 0);
  }

  function openOrCreateDm({ code, name, avatar = "", online = false }) {
    const normalizedCode = code.trim().toUpperCase();
    const threadId = `dm_${normalizedCode}`;
    let thread = threads.find((t) => t.id === threadId);

    if (!thread) {
      thread = {
        id: threadId,
        peerCode: normalizedCode,
        name,
        avatar,
        online,
        lastMessage: "",
        unreadCount: 0,
        updatedAt: Date.now(),
      };
      threads.unshift(thread);
      if (!messagesByThread[threadId]) messagesByThread[threadId] = [];
      persist();
    } else if (avatar && !thread.avatar) {
      thread.avatar = avatar;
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
      thread.unreadCount = 0;
      thread.updatedAt = Date.now();
    }
    persist();
  }

  async function syncThreadsFromSupabase() {
    if (!myCode) return;
    const { data, error } = await supabase
      .from("dm_messages")
      .select("*")
      .or(`sender_code.eq.${myCode},recipient_code.eq.${myCode}`)
      .order("created_at", { ascending: false })
      .limit(100);

    if (error || !data) {
      if (error) console.error("DM sync error:", error.message);
      return;
    }

    const peerCodes = new Set();
    const unreadMap = new Map();

    data.forEach((row) => {
      const peer = row.sender_code === myCode ? row.recipient_code : row.sender_code;
      if (!peer) return;
      peerCodes.add(peer);

      if (row.recipient_code === myCode && !row.read_at) {
        unreadMap.set(row.sender_code, (unreadMap.get(row.sender_code) || 0) + 1);
      }

      const threadId = `dm_${peer}`;
      let t = threads.find((x) => x.id === threadId);
      const ts = new Date(row.created_at).getTime();
      if (!t) {
        t = {
          id: threadId,
          peerCode: peer,
          name: peer,
          avatar: "",
          online: false,
          lastMessage: row.text || "",
          unreadCount: 0,
          updatedAt: ts,
        };
        threads.push(t);
      } else if (ts > (t.updatedAt || 0)) {
        t.lastMessage = row.text || "";
        t.updatedAt = ts;
      }
    });

    threads.forEach((t) => {
      t.unreadCount = unreadMap.get(t.peerCode) || 0;
    });

    if (peerCodes.size > 0) {
      const { data: profiles } = await supabase
        .from("profiles")
        .select("chat_code, name, avatar_url")
        .in("chat_code", [...peerCodes]);
      (profiles || []).forEach((p) => {
        const t = threads.find((x) => x.peerCode === p.chat_code);
        if (t) {
          t.name = p.name || t.name;
          t.avatar = p.avatar_url || t.avatar;
        }
      });
    }
    persist();
  }

  async function loadMessages(threadId) {
    const thread = threads.find((t) => t.id === threadId);
    if (!thread || !myCode) return;
    const roomId = makeRoomId(myCode, thread.peerCode);

    const { data, error } = await supabase
      .from("dm_messages")
      .select("*")
      .eq("room_id", roomId)
      .order("created_at", { ascending: true });

    if (error || !data) {
      if (error) console.error("DM load error:", error.message);
      return;
    }

    messagesByThread[threadId] = data.map((row) => ({
      id: row.id,
      threadId,
      senderCode: row.sender_code,
      text: row.text || "",
      attachment: row.attachment || null,
      readAt: row.read_at || null,
      createdAt: new Date(row.created_at).getTime(),
    }));
    const last = messagesByThread[threadId][messagesByThread[threadId].length - 1];
    if (last) {
      thread.lastMessage = last.text || last.attachment?.name || "Media";
      thread.updatedAt = last.createdAt;
    }
    persist();
    await markRead(threadId);
  }

  async function markRead(threadId) {
    const thread = threads.find((t) => t.id === threadId);
    if (!thread || !myCode) return;
    const roomId = makeRoomId(myCode, thread.peerCode);
    const nowIso = new Date().toISOString();

    thread.unreadCount = 0;
    persist();

    await supabase
      .from("dm_messages")
      .update({ read_at: nowIso })
      .eq("room_id", roomId)
      .eq("recipient_code", myCode)
      .is("read_at", null);
  }

  async function sendMessage(threadId, senderCode, text, attachment = null) {
    const clean = (text || "").trim();
    const thread = threads.find((t) => t.id === threadId);
    if ((!clean && !attachment) || !thread) return null;

    const roomId = makeRoomId(senderCode, thread.peerCode);
    let storedAttachment = null;
    if (attachment) {
      storedAttachment = await uploadDmAttachment(roomId, attachment);
    }

    const msg = {
      id: `msg_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      threadId,
      senderCode,
      text: clean,
      attachment: storedAttachment || attachment,
      readAt: null,
      createdAt: Date.now(),
    };

    if (!messagesByThread[threadId]) messagesByThread[threadId] = [];
    messagesByThread[threadId].push(msg);
    thread.lastMessage = clean || attachment?.name || "Media";
    thread.updatedAt = msg.createdAt;
    persist();

    const { data: inserted, error } = await supabase
      .from("dm_messages")
      .insert({
        room_id: roomId,
        sender_code: senderCode.toUpperCase(),
        recipient_code: thread.peerCode.toUpperCase(),
        text: clean,
        attachment: storedAttachment,
      })
      .select()
      .single();

    if (error) {
      console.error("DM insert error:", error.message);
      alert(`Send failed: ${error.message}`);
    } else if (inserted) {
      msg.id = inserted.id;
      persist();
    }

    supabase.functions
      .invoke("send-push", {
        body: {
          recipient_code: thread.peerCode.toUpperCase(),
          title: "New message on RETRO",
          body: clean || attachment?.name || "Sent a media file",
          url: "./",
        },
      })
      .catch(() => {});

    return msg;
  }

  function subscribeThread(threadId, onMessage) {
    unsubscribeThread();
    const thread = threads.find((t) => t.id === threadId);
    if (!thread || !myCode) return;
    const roomId = makeRoomId(myCode, thread.peerCode);

    activeChannel = supabase
      .channel(`dm-${roomId}`)
      .on(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: "dm_messages", filter: `room_id=eq.${roomId}` },
        async (payload) => {
          const row = payload.new;
          if (!row || row.sender_code === myCode) return;
          const incoming = {
            id: row.id,
            threadId,
            senderCode: row.sender_code,
            text: row.text || "",
            attachment: row.attachment || null,
            readAt: row.read_at || null,
            createdAt: new Date(row.created_at).getTime(),
          };
          const list = messagesByThread[threadId] || [];
          if (list.some((m) => m.id === incoming.id)) return;
          list.push(incoming);
          messagesByThread[threadId] = list;
          thread.lastMessage = incoming.text || incoming.attachment?.name || "Media";
          thread.updatedAt = incoming.createdAt;
          persist();
          await markRead(threadId);
          onMessage(incoming);
        }
      )
      .on(
        "postgres_changes",
        { event: "UPDATE", schema: "public", table: "dm_messages", filter: `room_id=eq.${roomId}` },
        (payload) => {
          const row = payload.new;
          if (!row) return;
          const list = messagesByThread[threadId] || [];
          const match = list.find((m) => m.id === row.id);
          if (match) {
            match.readAt = row.read_at || match.readAt;
            persist();
            onMessage(match);
          }
        }
      )
      .subscribe();
  }

  function unsubscribeThread() {
    if (activeChannel) {
      supabase.removeChannel(activeChannel);
      activeChannel = null;
    }
  }

  return {
    setMyCode,
    listThreads,
    getMessages,
    getTotalUnread,
    openOrCreateDm,
    clearThread,
    syncThreadsFromSupabase,
    loadMessages,
    markRead,
    sendMessage,
    subscribeThread,
    unsubscribeThread,
  };
}
