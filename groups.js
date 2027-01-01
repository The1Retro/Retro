import { supabase } from "./supabaseClient.js";

const GROUPS_STORAGE_KEY = "retro_groups_v1";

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

async function uploadGroupFile(folder, filename, dataUrl, mimeType = "") {
  if (!dataUrl) return "";
  try {
    const res = await fetch(dataUrl);
    const blob = await res.blob();
    const safeName = (filename || "file").replace(/[^a-zA-Z0-9._-]/g, "_");
    const path = `${folder}/${Date.now()}_${safeName}`;
    const { error } = await supabase.storage
      .from("retro-media")
      .upload(path, blob, { upsert: true, contentType: mimeType || blob.type || "application/octet-stream" });
    if (error) return "";
    const { data } = supabase.storage.from("retro-media").getPublicUrl(path);
    return data?.publicUrl ? `${data.publicUrl}?t=${Date.now()}` : "";
  } catch {
    return "";
  }
}

export function createGroupStore() {
  let myCode = "";
  let myName = "";
  let myUserId = "";
  let groups = readJson(GROUPS_STORAGE_KEY, []);
  let activeChannel = null;

  function persist() {
    writeJson(GROUPS_STORAGE_KEY, groups);
  }

  function setUser({ id, code, name }) {
    myUserId = id || "";
    myCode = (code || "").toUpperCase();
    myName = name || "User";
  }

  function listGroups() {
    return [...groups].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  }

  function getGroup(groupId) {
    return groups.find((g) => g.id === groupId) || null;
  }

  function getMessages(groupId) {
    const g = getGroup(groupId);
    return g ? g.messages || [] : [];
  }

  function getTotalUnread() {
    return groups.reduce((sum, g) => sum + (g.unreadCount || 0), 0);
  }

  async function syncGroups() {
    if (!myCode) return listGroups();

    const { data: memberships, error: memErr } = await supabase
      .from("group_members")
      .select("group_id")
      .eq("member_code", myCode);

    if (memErr || !memberships) return listGroups();

    const groupIds = memberships.map((m) => m.group_id);
    if (groupIds.length === 0) {
      groups = [];
      persist();
      return [];
    }

    const { data: groupRows, error: grpErr } = await supabase
      .from("groups")
      .select("*")
      .in("id", groupIds)
      .order("created_at", { ascending: false });

    if (grpErr || !groupRows) return listGroups();

    const { data: allMembers } = await supabase
      .from("group_members")
      .select("group_id, member_code, member_name, role")
      .in("group_id", groupIds);

    const { data: recentMsgs } = await supabase
      .from("group_messages")
      .select("*")
      .in("group_id", groupIds)
      .order("created_at", { ascending: false })
      .limit(100);

    const existingMap = new Map(groups.map((g) => [g.id, g]));

    groups = groupRows.map((row) => {
      const prev = existingMap.get(row.id);
      const members = (allMembers || [])
        .filter((m) => m.group_id === row.id)
        .map((m) => ({
          code: m.member_code,
          name: m.member_name,
          role: m.role,
        }));

      const groupMsgs = (recentMsgs || []).filter((m) => m.group_id === row.id);
      const lastMsg = groupMsgs[0];
      const unreadCount = groupMsgs.filter(
        (m) =>
          m.sender_code !== myCode &&
          !(Array.isArray(m.read_by) && m.read_by.includes(myCode))
      ).length;

      const lastPreview = lastMsg
        ? lastMsg.text || (lastMsg.attachment?.name || "Media")
        : prev?.lastMessage || "";
      const updatedAt = lastMsg
        ? new Date(lastMsg.created_at).getTime()
        : prev?.updatedAt || new Date(row.created_at).getTime();

      return {
        id: row.id,
        name: row.name,
        avatar: row.avatar_url || "",
        adminCode: row.admin_code,
        createdBy: row.created_by,
        members,
        messages: prev?.messages || [],
        lastMessage: lastPreview,
        unreadCount,
        updatedAt,
      };
    });

    persist();
    return listGroups();
  }

  async function createGroup({ name, avatarDataUrl = "", avatarMimeType = "image/jpeg", extraCodes = [] }) {
    if (!myUserId || !myCode || !name) return null;

    const { data: created, error: grpErr } = await supabase
      .from("groups")
      .insert({
        name: name.trim(),
        avatar_url: "",
        admin_code: myCode,
        created_by: myUserId,
      })
      .select()
      .single();

    if (grpErr || !created) return null;

    let avatarUrl = "";
    if (avatarDataUrl) {
      avatarUrl = await uploadGroupFile(`groups/${created.id}`, "avatar.jpg", avatarDataUrl, avatarMimeType);
      if (avatarUrl) {
        await supabase.from("groups").update({ avatar_url: avatarUrl }).eq("id", created.id);
      }
    }

    const uniqueCodes = [...new Set(extraCodes.map((c) => c.trim().toUpperCase()).filter((c) => c && c !== myCode))];
    let extraProfiles = [];
    if (uniqueCodes.length > 0) {
      const { data: found } = await supabase
        .from("profiles")
        .select("chat_code, name")
        .in("chat_code", uniqueCodes);
      extraProfiles = found || [];
    }

    const memberRows = [
      { group_id: created.id, member_code: myCode, member_name: myName, role: "admin" },
      ...uniqueCodes.map((code) => {
        const match = extraProfiles.find((p) => p.chat_code.toUpperCase() === code);
        return {
          group_id: created.id,
          member_code: code,
          member_name: match?.name || code,
          role: "member",
        };
      }),
    ];

    await supabase.from("group_members").insert(memberRows);

    const newGroup = {
      id: created.id,
      name: created.name,
      avatar: avatarUrl,
      adminCode: myCode,
      createdBy: myUserId,
      members: memberRows.map((m) => ({ code: m.member_code, name: m.member_name, role: m.role })),
      messages: [],
      lastMessage: "",
      unreadCount: 0,
      updatedAt: Date.now(),
    };
    groups.unshift(newGroup);
    persist();
    return newGroup;
  }

  async function loadMessages(groupId) {
    const group = getGroup(groupId);
    if (!group) return;

    const { data, error } = await supabase
      .from("group_messages")
      .select("*")
      .eq("group_id", groupId)
      .order("created_at", { ascending: true });

    if (error || !data) return;

    group.messages = data.map((row) => ({
      id: row.id,
      groupId: row.group_id,
      senderCode: row.sender_code,
      senderName: row.sender_name,
      text: row.text || "",
      attachment: row.attachment || null,
      readBy: Array.isArray(row.read_by) ? row.read_by : [],
      createdAt: new Date(row.created_at).getTime(),
    }));

    const last = group.messages[group.messages.length - 1];
    if (last) {
      group.lastMessage = last.text || last.attachment?.name || "Media";
      group.updatedAt = last.createdAt;
    }
    persist();
    await markRead(groupId);
  }

  async function markRead(groupId) {
    const group = getGroup(groupId);
    if (!group || !myCode) return;

    group.unreadCount = 0;

    const unread = (group.messages || []).filter(
      (m) => m.senderCode !== myCode && !(m.readBy || []).includes(myCode) && !String(m.id).startsWith("gmsg_")
    );
    if (unread.length === 0) {
      persist();
      return;
    }

    for (const m of unread) {
      const nextReadBy = [...new Set([...(m.readBy || []), myCode])];
      m.readBy = nextReadBy;
      await supabase.from("group_messages").update({ read_by: nextReadBy }).eq("id", m.id);
    }
    persist();
  }

  async function sendMessage(groupId, text, attachment = null) {
    const group = getGroup(groupId);
    const clean = (text || "").trim();
    if (!group || (!clean && !attachment)) return null;

    let storedAttachment = null;
    if (attachment?.dataUrl) {
      const publicUrl = await uploadGroupFile(
        `groups/${groupId}`,
        attachment.name || "file",
        attachment.dataUrl,
        attachment.mimeType || ""
      );
      if (publicUrl) {
        storedAttachment = {
          kind: attachment.kind,
          name: attachment.name,
          url: publicUrl,
        };
      }
    }

    const tempMsg = {
      id: `gmsg_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      groupId,
      senderCode: myCode,
      senderName: myName,
      text: clean,
      attachment: storedAttachment || attachment,
      readBy: [myCode],
      createdAt: Date.now(),
    };

    if (!group.messages) group.messages = [];
    group.messages.push(tempMsg);
    group.lastMessage = clean || attachment?.name || "Media";
    group.updatedAt = tempMsg.createdAt;
    persist();

    const { data: inserted } = await supabase
      .from("group_messages")
      .insert({
        group_id: groupId,
        sender_code: myCode,
        sender_name: myName,
        text: clean,
        attachment: storedAttachment,
        read_by: [myCode],
      })
      .select()
      .single();

    if (inserted) {
      tempMsg.id = inserted.id;
      persist();
    }

    // Trigger closed-app push notifications for all other group members
    const recipients = (group.members || []).filter((m) => m.code !== myCode);
    for (const member of recipients) {
      supabase.functions
        .invoke("send-push", {
          body: {
            recipient_code: member.code.toUpperCase(),
            title: group.name,
            body: `${myName}: ${clean || attachment?.name || "Sent a media file"}`,
            url: "./",
          },
        })
        .catch(() => {});
    }

    return tempMsg;
  }

  function subscribeGroup(groupId, onMessage) {
    unsubscribeGroup();
    if (!groupId) return;

    activeChannel = supabase
      .channel(`group-${groupId}`)
      .on(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: "group_messages", filter: `group_id=eq.${groupId}` },
        async (payload) => {
          const row = payload.new;
          if (!row || row.sender_code === myCode) return;
          const group = getGroup(groupId);
          if (!group) return;
          if (!group.messages) group.messages = [];
          if (group.messages.some((m) => m.id === row.id)) return;

          const incoming = {
            id: row.id,
            groupId: row.group_id,
            senderCode: row.sender_code,
            senderName: row.sender_name,
            text: row.text || "",
            attachment: row.attachment || null,
            readBy: Array.isArray(row.read_by) ? row.read_by : [],
            createdAt: new Date(row.created_at).getTime(),
          };
          group.messages.push(incoming);
          group.lastMessage = incoming.text || incoming.attachment?.name || "Media";
          group.updatedAt = incoming.createdAt;
          persist();
          await markRead(groupId);
          onMessage(incoming);
        }
      )
      .on(
        "postgres_changes",
        { event: "UPDATE", schema: "public", table: "group_messages", filter: `group_id=eq.${groupId}` },
        (payload) => {
          const row = payload.new;
          if (!row) return;
          const group = getGroup(groupId);
          const match = group?.messages?.find((m) => m.id === row.id);
          if (match) {
            match.readBy = Array.isArray(row.read_by) ? row.read_by : match.readBy;
            persist();
            onMessage(match);
          }
        }
      )
      .subscribe();
  }

  function unsubscribeGroup() {
    if (activeChannel) {
      supabase.removeChannel(activeChannel);
      activeChannel = null;
    }
  }

  async function updateGroupName(groupId, newName) {
    const clean = (newName || "").trim();
    const group = getGroup(groupId);
    if (!group || !clean) return false;

    const { error } = await supabase.from("groups").update({ name: clean }).eq("id", groupId);
    if (error) return false;
    group.name = clean;
    persist();
    return true;
  }

  async function updateGroupAvatar(groupId, dataUrl, mimeType = "image/jpeg") {
    const group = getGroup(groupId);
    if (!group || !dataUrl) return "";

    const publicUrl = await uploadGroupFile(`groups/${groupId}`, "avatar.jpg", dataUrl, mimeType);
    if (!publicUrl) return "";

    const { error } = await supabase.from("groups").update({ avatar_url: publicUrl }).eq("id", groupId);
    if (error) return "";
    group.avatar = publicUrl;
    persist();
    return publicUrl;
  }

  async function addMember(groupId, code) {
    const group = getGroup(groupId);
    const normalized = (code || "").trim().toUpperCase();
    if (!group || !normalized) return { ok: false, reason: "Invalid code" };
    if (group.members.some((m) => m.code === normalized)) return { ok: false, reason: "Already in group" };

    const { data: found } = await supabase
      .from("profiles")
      .select("chat_code, name")
      .eq("chat_code", normalized)
      .maybeSingle();

    const memberName = found?.name || normalized;
    const { error } = await supabase.from("group_members").insert({
      group_id: groupId,
      member_code: normalized,
      member_name: memberName,
      role: "member",
    });
    if (error) return { ok: false, reason: error.message };

    group.members.push({ code: normalized, name: memberName, role: "member" });
    persist();
    return { ok: true, member: { code: normalized, name: memberName } };
  }

  async function removeMember(groupId, code) {
    const group = getGroup(groupId);
    const normalized = (code || "").trim().toUpperCase();
    if (!group || !normalized) return false;

    const { error } = await supabase
      .from("group_members")
      .delete()
      .eq("group_id", groupId)
      .eq("member_code", normalized);
    if (error) return false;

    group.members = group.members.filter((m) => m.code !== normalized);
    persist();
    return true;
  }

  async function deleteGroup(groupId) {
    const { error } = await supabase.from("groups").delete().eq("id", groupId);
    if (error) return false;
    groups = groups.filter((g) => g.id !== groupId);
    persist();
    return true;
  }

  return {
    setUser,
    listGroups,
    getGroup,
    getMessages,
    getTotalUnread,
    syncGroups,
    createGroup,
    loadMessages,
    markRead,
    sendMessage,
    subscribeGroup,
    unsubscribeGroup,
    updateGroupName,
    updateGroupAvatar,
    addMember,
    removeMember,
    deleteGroup,
  };
}
