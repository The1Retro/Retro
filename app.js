const state = {
  profile: {
    name: localStorage.getItem("retro_name") || "Mustapha",
    code: localStorage.getItem("retro_code") || "RTR-7392",
    avatar: localStorage.getItem("retro_avatar") || "",
    theme: localStorage.getItem("retro_theme") || "white",
  },
  // Placeholder sample items for UI layout testing
  dms: [
    { id: "dm1", name: "Shakur", last: "Drop the code later", time: "2m", online: true },
    { id: "dm2", name: "Susan", last: "That glass dock looks clean", time: "18m", online: true },
    { id: "dm3", name: "Mayowa", last: "You on tonight?", time: "1h", online: false },
  ],
  groups: [
    { id: "g1", name: "Campus Squad", members: 6, last: "Who's pulling up?" },
    { id: "g2", name: "Late Night Games", members: 4, last: "Rematch in Tic-Tac-Toe" },
  ],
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
  codeDirectory: {
    "RTR-4821": { name: "Mercy", online: true },
    "RTR-9053": { name: "Daniel", online: false },
  },
  messagesByThread: {
    dm1: [{ from: "them", text: "Yo, send me your RETRO code" }, { from: "me", text: "RTR-7392" }],
    dm2: [{ from: "them", text: "That glass dock looks clean" }],
    g1: [{ from: "them", text: "Who's pulling up?" }],
  },
  activeThreadId: null,
};

if (!localStorage.getItem("retro_code")) {
  localStorage.setItem("retro_code", state.profile.code);
}

const $ = (id) => document.getElementById(id);

function showToast(text) {
  const toast = $("toast");
  toast.textContent = text;
  toast.classList.add("show");
  setTimeout(() => toast.classList.remove("show"), 1800);
}

function applyTheme(theme) {
  document.documentElement.setAttribute("data-theme", theme);
  state.profile.theme = theme;
  localStorage.setItem("retro_theme", theme);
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

function renderProfile() {
  $("profileNameText").textContent = state.profile.name;
  $("displayNameInput").value = state.profile.name;
  $("permanentCode").textContent = state.profile.code;
  const img = $("profileAvatarPreview");
  const fallback = $("profileAvatarFallback");
  if (state.profile.avatar) {
    img.src = state.profile.avatar;
    img.style.display = "block";
    fallback.style.display = "none";
  } else {
    img.style.display = "none";
    fallback.style.display = "grid";
    fallback.textContent = state.profile.name.charAt(0).toUpperCase() || "R";
  }
}

function renderLists() {
  $("dmList").innerHTML = state.dms
    .map(
      (dm) => `
      <div class="card-row" data-open-thread="${dm.id}" data-thread-name="${dm.name}" data-thread-status="${dm.online ? "Online" : "Offline"}">
        <div class="avatar-circle">${dm.name.charAt(0)}</div>
        <div class="row-meta">
          <div class="row-title">${dm.name}</div>
          <div class="row-sub">${dm.last}</div>
        </div>
        <div class="row-right">${dm.time}</div>
      </div>`
    )
    .join("");

  $("groupList").innerHTML = state.groups
    .map(
      (g) => `
      <div class="card-row" data-open-thread="${g.id}" data-thread-name="${g.name}" data-thread-status="${g.members} members">
        <div class="avatar-circle">${g.name.charAt(0)}</div>
        <div class="row-meta">
          <div class="row-title">${g.name}</div>
          <div class="row-sub">${g.last}</div>
        </div>
        <div class="row-right">${g.members}</div>
      </div>`
    )
    .join("");

  $("callList").innerHTML = state.calls
    .map(
      (c) => `
      <div class="card-row">
        <div class="avatar-circle">${c.name.charAt(0)}</div>
        <div class="row-meta">
          <div class="row-title">${c.name}</div>
          <div class="row-sub">${c.type}</div>
        </div>
        <div class="row-right">${c.time}</div>
      </div>`
    )
    .join("");

  $("gameGrid").innerHTML = state.games
    .map(
      (game) => `
      <div class="game-card" onclick="showToast('${game.title} coming next')">
        <h4>${game.title}</h4>
        <p>${game.desc}</p>
      </div>`
    )
    .join("");

  document.querySelectorAll("[data-open-thread]").forEach((el) => {
    el.addEventListener("click", () => {
      openThread(el.dataset.openThread, el.dataset.threadName, el.dataset.threadStatus);
    });
  });
}

function openThread(id, name, status) {
  state.activeThreadId = id;
  $("threadName").textContent = name;
  $("threadStatus").textContent = status;
  renderMessages();
  $("threadOverlay").classList.add("open");
}

function renderMessages() {
  const msgs = state.messagesByThread[state.activeThreadId] || [];
  $("threadMessages").innerHTML = msgs
    .map((m) => `<div class="msg ${m.from}">${m.text}</div>`)
    .join("");
  $("threadMessages").scrollTop = $("threadMessages").scrollHeight;
}

$("closeThreadBtn").addEventListener("click", () => {
  $("threadOverlay").classList.remove("open");
});

$("messageForm").addEventListener("submit", (e) => {
  e.preventDefault();
  const input = $("messageInput");
  const text = input.value.trim();
  if (!text || !state.activeThreadId) return;
  if (!state.messagesByThread[state.activeThreadId]) {
    state.messagesByThread[state.activeThreadId] = [];
  }
  state.messagesByThread[state.activeThreadId].push({ from: "me", text });
  input.value = "";
  renderMessages();
});

// Dock navigation across dedicated pages
document.querySelectorAll(".dock-item").forEach((btn) => {
  btn.addEventListener("click", () => {
    const tab = btn.dataset.tab;
    document.querySelectorAll(".dock-item").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    document.querySelectorAll(".view").forEach((v) => v.classList.remove("active"));
    $(`view-${tab}`).classList.add("active");
  });
});

// Full-screen Profile page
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

$("lookupCodeBtn").addEventListener("click", () => {
  const code = $("chatCodeInput").value.trim().toUpperCase();
  const result = $("searchResult");
  const user = state.codeDirectory[code];
  if (!user) {
    result.innerHTML = `<p class="modal-sub">No user found for <strong>${code || "that code"}</strong>.</p>`;
    return;
  }
  result.innerHTML = `
    <div class="card-row">
      <div class="avatar-circle">${user.name.charAt(0)}</div>
      <div class="row-meta">
        <div class="row-title">${user.name}</div>
        <div class="row-sub">${code}</div>
      </div>
      <button class="primary-btn" id="startDmFromCode">Message</button>
    </div>`;
  $("startDmFromCode").addEventListener("click", () => {
    $("searchModal").classList.remove("open");
    openThread(`code-${code}`, user.name, user.online ? "Online" : "Offline");
  });
});

// Guarded name editing
$("startNameEditBtn").addEventListener("click", () => setNameEditMode(true));
$("cancelNameEditBtn").addEventListener("click", () => setNameEditMode(false));

$("saveNameBtn").addEventListener("click", () => {
  const newName = $("displayNameInput").value.trim();
  if (!newName) return;
  state.profile.name = newName;
  localStorage.setItem("retro_name", newName);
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
  reader.onload = () => {
    state.profile.avatar = reader.result;
    localStorage.setItem("retro_avatar", reader.result);
    renderProfile();
    showToast("Photo updated");
  };
  reader.readAsDataURL(file);
});

document.querySelectorAll(".theme-chip").forEach((chip) => {
  chip.addEventListener("click", () => applyTheme(chip.dataset.setTheme));
});

applyTheme(state.profile.theme);
renderProfile();
renderLists();
