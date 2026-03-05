const chatForm = document.getElementById("chat-form");
const promptInput = document.getElementById("prompt");
const sendButton = document.getElementById("send-btn");
const messagesEl = document.getElementById("messages");
const newChatButton = document.getElementById("new-chat-btn");
const modelPill = document.getElementById("model-pill");
const attachButton = document.getElementById("attach-btn");
const fileInput = document.getElementById("file-input");
const selectedAttachmentsEl = document.getElementById("selected-attachments");
const memoryForm = document.getElementById("memory-form");
const memoryInput = document.getElementById("memory-input");
const memorySaveButton = document.getElementById("memory-save-btn");
const memoryListEl = document.getElementById("memory-list");

const MAX_ATTACHMENTS_PER_MESSAGE = 6;
const MAX_ATTACHMENT_BYTES = 8 * 1024 * 1024;
const MAX_MESSAGES_PER_REQUEST = 12;
const MAX_CONTENT_CHARS_PER_MESSAGE = 12000;
const REQUEST_TIMEOUT_MS = 120000;

let messages = [];
let pending = false;
let draftAttachments = [];
let memoryItems = [];
let memoryPending = false;

function createId() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function cloneAttachments(attachments) {
  return Array.isArray(attachments)
    ? attachments.map((attachment) => ({
        id: attachment.id || createId(),
        name: String(attachment.name || "file"),
        mimeType: String(attachment.mimeType || "application/octet-stream"),
        kind: attachment.kind === "image" ? "image" : "file",
        size: Number(attachment.size) || 0,
        dataUrl: String(attachment.dataUrl || "")
      }))
    : [];
}

function addMessage(role, content, attachments = []) {
  const message = {
    role,
    content: String(content || ""),
    attachments: cloneAttachments(attachments)
  };
  messages.push(message);
  renderMessage(message);
  scrollToBottom();
}

function renderMessage(message) {
  const el = document.createElement("article");
  el.className = `message ${message.role}`;

  if (message.content) {
    const textEl = document.createElement("p");
    textEl.className = "message-text";
    textEl.textContent = message.content;
    el.appendChild(textEl);
  }

  if (Array.isArray(message.attachments) && message.attachments.length > 0) {
    const listEl = document.createElement("div");
    listEl.className = "message-attachments";

    for (const attachment of message.attachments) {
      const chipEl = document.createElement("div");
      chipEl.className = "message-attachment";

      if (attachment.kind === "image" && attachment.dataUrl) {
        const imgEl = document.createElement("img");
        imgEl.className = "message-attachment-thumb";
        imgEl.src = attachment.dataUrl;
        imgEl.alt = attachment.name;
        chipEl.appendChild(imgEl);
      }

      const nameEl = document.createElement("span");
      nameEl.textContent =
        attachment.kind === "image" ? `Image: ${attachment.name}` : `File: ${attachment.name}`;
      chipEl.appendChild(nameEl);

      listEl.appendChild(chipEl);
    }

    el.appendChild(listEl);
  }

  messagesEl.appendChild(el);
}

function scrollToBottom() {
  messagesEl.scrollTop = messagesEl.scrollHeight;
}

function resetComposer() {
  promptInput.value = "";
  fileInput.value = "";
  draftAttachments = [];
  renderSelectedAttachments();
  autoSizeTextarea();
  promptInput.focus();
}

function autoSizeTextarea() {
  promptInput.style.height = "auto";
  promptInput.style.height = `${Math.min(promptInput.scrollHeight, 200)}px`;
}

function setPending(value) {
  pending = value;
  sendButton.disabled = value;
  promptInput.disabled = value;
  attachButton.disabled = value;
  fileInput.disabled = value;
  sendButton.textContent = value ? "Sending..." : "Send";
}

function setMemoryPending(value) {
  memoryPending = value;
  memoryInput.disabled = value;
  memorySaveButton.disabled = value;
  memorySaveButton.textContent = value ? "Saving..." : "Save";
}

function resetChat() {
  messages = [];
  messagesEl.innerHTML = "";
  resetComposer();
}

function showErrorMessage(message) {
  renderMessage({
    role: "error",
    content: String(message || "Unexpected error."),
    attachments: []
  });
  scrollToBottom();
}

function renderMemoryList() {
  memoryListEl.innerHTML = "";

  if (!Array.isArray(memoryItems) || memoryItems.length === 0) {
    const emptyEl = document.createElement("p");
    emptyEl.className = "memory-empty";
    emptyEl.textContent = "No saved memory.";
    memoryListEl.appendChild(emptyEl);
    return;
  }

  for (const item of memoryItems) {
    const row = document.createElement("div");
    row.className = "memory-item";

    const text = document.createElement("p");
    text.className = "memory-item-text";
    text.textContent = item.text;
    row.appendChild(text);

    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "memory-delete-btn";
    remove.dataset.id = item.id;
    remove.title = "Remove memory";
    remove.textContent = "x";
    row.appendChild(remove);

    memoryListEl.appendChild(row);
  }
}

async function loadMemory() {
  try {
    const response = await fetch("/api/memory");
    const data = await response.json();
    if (!response.ok) {
      throw new Error(data?.error || "Failed to load memory.");
    }
    memoryItems = Array.isArray(data?.items) ? data.items : [];
    renderMemoryList();
  } catch (error) {
    memoryItems = [];
    renderMemoryList();
    showErrorMessage(error?.message || "Could not load memory.");
  }
}

async function saveMemory(text) {
  setMemoryPending(true);
  try {
    const response = await fetch("/api/memory", {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ text })
    });
    const data = await response.json();
    if (!response.ok) {
      throw new Error(data?.error || "Failed to save memory.");
    }
    memoryItems = Array.isArray(data?.items) ? data.items : [];
    renderMemoryList();
    memoryInput.value = "";
    memoryInput.focus();
  } catch (error) {
    showErrorMessage(error?.message || "Could not save memory.");
  } finally {
    setMemoryPending(false);
  }
}

async function deleteMemory(id) {
  if (!id) {
    return;
  }

  try {
    const response = await fetch(`/api/memory/${encodeURIComponent(id)}`, {
      method: "DELETE"
    });
    const data = await response.json();
    if (!response.ok) {
      throw new Error(data?.error || "Failed to delete memory.");
    }
    memoryItems = Array.isArray(data?.items) ? data.items : [];
    renderMemoryList();
  } catch (error) {
    showErrorMessage(error?.message || "Could not delete memory.");
  }
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return "0 B";
  }
  const units = ["B", "KB", "MB", "GB"];
  const exp = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const value = bytes / Math.pow(1024, exp);
  return `${value.toFixed(value >= 10 || exp === 0 ? 0 : 1)} ${units[exp]}`;
}

function renderSelectedAttachments() {
  selectedAttachmentsEl.innerHTML = "";

  if (draftAttachments.length === 0) {
    return;
  }

  for (const attachment of draftAttachments) {
    const chipEl = document.createElement("button");
    chipEl.type = "button";
    chipEl.className = "selected-attachment";
    chipEl.dataset.id = attachment.id;
    chipEl.title = "Remove attachment";

    const labelEl = document.createElement("span");
    labelEl.textContent = `${attachment.kind === "image" ? "Image" : "File"}: ${
      attachment.name
    } (${formatBytes(attachment.size)})`;
    chipEl.appendChild(labelEl);

    const removeEl = document.createElement("span");
    removeEl.className = "selected-attachment-remove";
    removeEl.textContent = "x";
    chipEl.appendChild(removeEl);

    selectedAttachmentsEl.appendChild(chipEl);
  }
}

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error(`Could not read ${file.name}.`));
    reader.readAsDataURL(file);
  });
}

async function toAttachment(file) {
  if (!file || typeof file !== "object") {
    throw new Error("Invalid file selected.");
  }

  if (file.size > MAX_ATTACHMENT_BYTES) {
    throw new Error(
      `"${file.name}" is too large (${formatBytes(file.size)}). Max size is ${formatBytes(
        MAX_ATTACHMENT_BYTES
      )}.`
    );
  }

  const dataUrl = await readFileAsDataUrl(file);
  const mimeType =
    typeof file.type === "string" && file.type.trim()
      ? file.type.trim()
      : "application/octet-stream";

  return {
    id: createId(),
    name: file.name || "file",
    mimeType,
    kind: mimeType.startsWith("image/") ? "image" : "file",
    size: file.size || 0,
    dataUrl
  };
}

async function addSelectedFiles(fileList) {
  const files = Array.from(fileList || []);
  if (files.length === 0) {
    return;
  }

  const remainingSlots = MAX_ATTACHMENTS_PER_MESSAGE - draftAttachments.length;
  if (remainingSlots <= 0) {
    showErrorMessage(`You can attach up to ${MAX_ATTACHMENTS_PER_MESSAGE} files per message.`);
    return;
  }

  let accepted = files.slice(0, remainingSlots);
  if (accepted.length < files.length) {
    showErrorMessage(`Only the first ${remainingSlots} file(s) were added.`);
  }

  for (const file of accepted) {
    try {
      const attachment = await toAttachment(file);
      draftAttachments.push(attachment);
    } catch (error) {
      showErrorMessage(error?.message || `Failed to add file "${file.name}".`);
    }
  }

  renderSelectedAttachments();
}

async function sendMessage(content, attachments) {
  setPending(true);
  addMessage("user", content, attachments);

  const typingMarker = document.createElement("article");
  typingMarker.className = "message assistant";
  typingMarker.innerHTML = "<p class=\"message-text\">Thinking...</p>";
  messagesEl.appendChild(typingMarker);
  scrollToBottom();

  try {
    const payloadMessages = messages
      .slice(-MAX_MESSAGES_PER_REQUEST)
      .map((message, index, arr) => {
        const isLatestMessage = index === arr.length - 1;
        const trimmedContent = String(message.content || "").slice(0, MAX_CONTENT_CHARS_PER_MESSAGE);
        const base = {
          role: message.role,
          content: trimmedContent
        };

        if (message.role !== "user" || !Array.isArray(message.attachments)) {
          return base;
        }

        // Only send raw attachment data for the most recent user message.
        // Older binary payloads can make requests too large and unstable.
        if (!isLatestMessage) {
          return base;
        }

        return {
          ...base,
          attachments: cloneAttachments(message.attachments)
        };
      });

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    const response = await fetch("/api/chat", {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ messages: payloadMessages }),
      signal: controller.signal
    });
    clearTimeout(timeoutId);

    const data = await response.json();
    typingMarker.remove();

    if (!response.ok) {
      const errorMessage = data?.error || "Unknown API error.";
      showErrorMessage(errorMessage);
      return;
    }

    if (data?.model) {
      modelPill.textContent = `Model: ${data.model}`;
    }

    addMessage("assistant", data.reply || "[No response text]", []);
  } catch (error) {
    typingMarker.remove();
    if (error?.name === "AbortError") {
      showErrorMessage("Request timed out. Try a shorter prompt or fewer large messages.");
    } else {
      showErrorMessage(error?.message || "Network error while calling the backend.");
    }
  } finally {
    setPending(false);
    resetComposer();
  }
}

chatForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (pending) {
    return;
  }

  const content = promptInput.value.trim();
  if (!content && draftAttachments.length === 0) {
    return;
  }

  await sendMessage(content, cloneAttachments(draftAttachments));
});

promptInput.addEventListener("keydown", async (event) => {
  if (event.key === "Enter" && !event.shiftKey) {
    event.preventDefault();
    chatForm.requestSubmit();
  }
});

promptInput.addEventListener("input", autoSizeTextarea);
newChatButton.addEventListener("click", resetChat);
attachButton.addEventListener("click", () => {
  if (pending) {
    return;
  }
  fileInput.click();
});
fileInput.addEventListener("change", async () => {
  if (pending) {
    return;
  }
  await addSelectedFiles(fileInput.files);
  fileInput.value = "";
});
selectedAttachmentsEl.addEventListener("click", (event) => {
  const target = event.target;
  if (!(target instanceof HTMLElement)) {
    return;
  }

  const chip = target.closest(".selected-attachment");
  if (!chip) {
    return;
  }

  const id = chip.dataset.id;
  draftAttachments = draftAttachments.filter((attachment) => attachment.id !== id);
  renderSelectedAttachments();
});
memoryForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (memoryPending) {
    return;
  }

  const text = memoryInput.value.trim();
  if (!text) {
    return;
  }

  await saveMemory(text);
});
memoryListEl.addEventListener("click", async (event) => {
  const target = event.target;
  if (!(target instanceof HTMLElement)) {
    return;
  }

  const button = target.closest(".memory-delete-btn");
  if (!button) {
    return;
  }

  await deleteMemory(button.dataset.id);
});

resetChat();
renderMemoryList();
loadMemory();
autoSizeTextarea();
