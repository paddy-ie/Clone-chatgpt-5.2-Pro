const fs = require("fs");
const path = require("path");
const express = require("express");
const dotenv = require("dotenv");

dotenv.config();

const app = express();
const port = Number(process.env.PORT) || 3000;
const model = process.env.OPENAI_MODEL || "gpt-5.2-pro";
const MAX_MESSAGE_HISTORY = 20;
const MAX_ATTACHMENTS_PER_MESSAGE = 6;
const MAX_ATTACHMENT_BYTES = 8 * 1024 * 1024;
const MAX_TOTAL_ATTACHMENTS_BYTES = 20 * 1024 * 1024;
const MAX_TEXT_ATTACHMENT_CHARS = 120000;
const MAX_MEMORY_ITEMS = 80;
const MAX_MEMORY_TEXT_CHARS = 280;
const MAX_MEMORY_SYSTEM_ITEMS = 25;
const MEMORY_DIRECTORY = path.join(__dirname, "data");
const MEMORY_FILE_PATH = path.join(MEMORY_DIRECTORY, "memory.json");
const TEXT_MIME_HINTS = ["json", "xml", "yaml", "csv", "javascript", "typescript"];
const TEXT_EXTENSIONS = new Set([
  "txt",
  "md",
  "csv",
  "tsv",
  "json",
  "xml",
  "yaml",
  "yml",
  "js",
  "jsx",
  "ts",
  "tsx",
  "py",
  "rb",
  "go",
  "rs",
  "java",
  "c",
  "cpp",
  "h",
  "hpp",
  "cs",
  "php",
  "swift",
  "kt",
  "kts",
  "sh",
  "ps1",
  "sql",
  "html",
  "css",
  "scss",
  "toml",
  "ini",
  "env",
  "log"
]);
let memoryItems = loadMemoryItems();

if (!process.env.OPENAI_API_KEY) {
  // Start server for UI visibility, but report configuration issue in API responses.
  console.warn("OPENAI_API_KEY is not set. API calls will fail until it is configured.");
}

app.use(express.json({ limit: "35mb" }));
app.use(express.static(path.join(__dirname, "public")));
app.use((error, _req, res, next) => {
  if (error?.type === "entity.too.large") {
    return res.status(413).json({
      error: "Request body is too large. Reduce file/image size and try again."
    });
  }
  if (error instanceof SyntaxError && "body" in error) {
    return res.status(400).json({ error: "Invalid JSON request body." });
  }
  return next(error);
});

class ClientInputError extends Error {
  constructor(message) {
    super(message);
    this.name = "ClientInputError";
    this.status = 400;
  }
}

function createId() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function ensureMemoryDirectory() {
  fs.mkdirSync(MEMORY_DIRECTORY, { recursive: true });
}

function normalizeMemoryText(rawText) {
  const text = typeof rawText === "string" ? rawText.trim() : "";
  if (!text) {
    throw new ClientInputError("Memory text cannot be empty.");
  }
  return text.slice(0, MAX_MEMORY_TEXT_CHARS);
}

function normalizeMemoryItem(rawItem) {
  if (!rawItem || typeof rawItem !== "object") {
    return null;
  }

  const id =
    typeof rawItem.id === "string" && rawItem.id.trim() ? rawItem.id.trim() : createId();
  const text = typeof rawItem.text === "string" ? rawItem.text.trim() : "";
  if (!text) {
    return null;
  }

  const createdAt =
    typeof rawItem.createdAt === "string" && rawItem.createdAt.trim()
      ? rawItem.createdAt.trim()
      : new Date().toISOString();

  return {
    id,
    text: text.slice(0, MAX_MEMORY_TEXT_CHARS),
    createdAt
  };
}

function loadMemoryItems() {
  try {
    if (!fs.existsSync(MEMORY_FILE_PATH)) {
      return [];
    }

    const file = fs.readFileSync(MEMORY_FILE_PATH, "utf8");
    if (!file.trim()) {
      return [];
    }

    const parsed = JSON.parse(file);
    const rawItems = Array.isArray(parsed) ? parsed : parsed?.items;
    if (!Array.isArray(rawItems)) {
      return [];
    }

    return rawItems.map(normalizeMemoryItem).filter(Boolean).slice(0, MAX_MEMORY_ITEMS);
  } catch (error) {
    console.warn("Failed to load memory store from disk:", error?.message || error);
    return [];
  }
}

function persistMemoryItems(nextMemoryItems) {
  ensureMemoryDirectory();
  fs.writeFileSync(
    MEMORY_FILE_PATH,
    JSON.stringify({ items: nextMemoryItems }, null, 2),
    "utf8"
  );
}

function buildMemorySystemMessage(items) {
  if (!Array.isArray(items) || items.length === 0) {
    return null;
  }

  const lines = items
    .slice(0, MAX_MEMORY_SYSTEM_ITEMS)
    .map((item, index) => `${index + 1}. ${item.text}`);

  return {
    role: "system",
    content: [
      "Persistent memory about the user (may not apply to every request):",
      ...lines,
      "Use these only when relevant and avoid forcing them into unrelated answers."
    ].join("\n")
  };
}

function estimateBase64Bytes(base64) {
  const normalized = String(base64 || "").replace(/\s/g, "");
  if (!normalized) {
    return 0;
  }

  const padding = normalized.endsWith("==") ? 2 : normalized.endsWith("=") ? 1 : 0;
  return Math.floor((normalized.length * 3) / 4) - padding;
}

function normalizeAttachment(rawAttachment, index) {
  if (!rawAttachment || typeof rawAttachment !== "object") {
    throw new ClientInputError(`Attachment #${index + 1} is invalid.`);
  }

  const rawName =
    typeof rawAttachment.name === "string" && rawAttachment.name.trim()
      ? rawAttachment.name.trim()
      : `attachment-${index + 1}`;
  const name = rawName.slice(0, 120);

  const mimeType =
    typeof rawAttachment.mimeType === "string" && rawAttachment.mimeType.trim()
      ? rawAttachment.mimeType.trim().slice(0, 120)
      : "application/octet-stream";

  const dataUrl =
    typeof rawAttachment.dataUrl === "string" ? rawAttachment.dataUrl.trim() : "";
  if (!/^data:[^,]+;base64,[a-z0-9+/=\s]+$/i.test(dataUrl)) {
    throw new ClientInputError(
      `Attachment "${name}" must be provided as a base64 data URL.`
    );
  }

  const encoded = dataUrl.slice(dataUrl.indexOf(",") + 1).replace(/\s/g, "");
  const sizeBytes = estimateBase64Bytes(encoded);
  if (sizeBytes <= 0) {
    throw new ClientInputError(`Attachment "${name}" is empty or unreadable.`);
  }
  if (sizeBytes > MAX_ATTACHMENT_BYTES) {
    throw new ClientInputError(
      `Attachment "${name}" is too large. Max size is ${Math.floor(
        MAX_ATTACHMENT_BYTES / (1024 * 1024)
      )}MB.`
    );
  }

  const kind =
    rawAttachment.kind === "image" || mimeType.startsWith("image/") ? "image" : "file";

  return {
    name,
    mimeType,
    kind,
    dataUrl,
    sizeBytes
  };
}

function normalizeAttachments(rawAttachments) {
  if (!Array.isArray(rawAttachments) || rawAttachments.length === 0) {
    return [];
  }

  if (rawAttachments.length > MAX_ATTACHMENTS_PER_MESSAGE) {
    throw new ClientInputError(
      `You can attach up to ${MAX_ATTACHMENTS_PER_MESSAGE} files per message.`
    );
  }

  const attachments = rawAttachments.map(normalizeAttachment);
  const totalBytes = attachments.reduce((sum, attachment) => sum + attachment.sizeBytes, 0);
  if (totalBytes > MAX_TOTAL_ATTACHMENTS_BYTES) {
    throw new ClientInputError("Total attachment size is too large for one message.");
  }

  return attachments;
}

function decodeDataUrlToUtf8(dataUrl) {
  const encoded = String(dataUrl || "").slice(String(dataUrl || "").indexOf(",") + 1);
  return Buffer.from(encoded, "base64").toString("utf8");
}

function getExtension(filename) {
  const dotIndex = String(filename || "").lastIndexOf(".");
  if (dotIndex < 0) {
    return "";
  }
  return filename.slice(dotIndex + 1).toLowerCase();
}

function isPdfAttachment(attachment) {
  return (
    attachment.mimeType.toLowerCase() === "application/pdf" ||
    getExtension(attachment.name) === "pdf"
  );
}

function isTextAttachment(attachment) {
  const mimeType = attachment.mimeType.toLowerCase();
  if (mimeType.startsWith("text/")) {
    return true;
  }
  if (TEXT_MIME_HINTS.some((hint) => mimeType.includes(hint))) {
    return true;
  }
  return TEXT_EXTENSIONS.has(getExtension(attachment.name));
}

function normalizeMessages(messages) {
  if (!Array.isArray(messages)) {
    return [];
  }

  const normalized = [];

  for (const rawMessage of messages) {
    if (!rawMessage || typeof rawMessage !== "object") {
      continue;
    }

    const role = ["system", "user", "assistant"].includes(rawMessage.role)
      ? rawMessage.role
      : "user";
    const text =
      typeof rawMessage.content === "string" ? rawMessage.content.trim() : "";

    if (role === "user") {
      const attachments = normalizeAttachments(rawMessage.attachments);
      if (attachments.length > 0) {
        const content = [];
        if (text) {
          content.push({
            type: "input_text",
            text
          });
        }

        for (const attachment of attachments) {
          if (attachment.kind === "image") {
            content.push({
              type: "input_image",
              image_url: attachment.dataUrl
            });
          } else if (isPdfAttachment(attachment)) {
            content.push({
              type: "input_file",
              filename: attachment.name,
              file_data: attachment.dataUrl
            });
          } else if (isTextAttachment(attachment)) {
            const decodedText = decodeDataUrlToUtf8(attachment.dataUrl).slice(
              0,
              MAX_TEXT_ATTACHMENT_CHARS
            );
            content.push({
              type: "input_text",
              text: `Attached file "${attachment.name}":\n${decodedText}`
            });
          } else {
            throw new ClientInputError(
              `Unsupported file "${attachment.name}". Upload images, PDFs, or plain-text files.`
            );
          }
        }

        if (content.length > 0) {
          normalized.push({
            role: "user",
            content
          });
        }
        continue;
      }
    }

    if (text) {
      normalized.push({
        role,
        content: text
      });
    }
  }

  return normalized.slice(-MAX_MESSAGE_HISTORY);
}

function extractOutputText(response) {
  if (typeof response?.output_text === "string" && response.output_text.trim()) {
    return response.output_text.trim();
  }

  if (Array.isArray(response?.output)) {
    const chunks = [];
    for (const item of response.output) {
      if (!Array.isArray(item?.content)) {
        continue;
      }
      for (const content of item.content) {
        if (content?.type === "output_text" && typeof content.text === "string") {
          chunks.push(content.text);
        }
      }
    }
    return chunks.join("").trim();
  }

  return "";
}

async function callOpenAI(messages) {
  const httpResponse = await fetch("https://api.openai.com/v1/responses", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${process.env.OPENAI_API_KEY}`
    },
    body: JSON.stringify({
      model,
      input: messages
    })
  });

  let payload = {};
  try {
    payload = await httpResponse.json();
  } catch (_error) {
    payload = {};
  }

  if (!httpResponse.ok) {
    const apiError =
      payload?.error?.message ||
      `OpenAI API request failed with status ${httpResponse.status}.`;
    const error = new Error(apiError);
    error.status = httpResponse.status;
    throw error;
  }

  return payload;
}

app.get("/api/health", (_req, res) => {
  res.json({
    ok: true,
    model,
    memoryCount: memoryItems.length
  });
});

app.get("/api/memory", (_req, res) => {
  res.json({
    items: memoryItems
  });
});

app.post("/api/memory", (req, res) => {
  let text = "";
  try {
    text = normalizeMemoryText(req.body?.text);
  } catch (error) {
    const message =
      error instanceof ClientInputError ? error.message : "Invalid memory payload.";
    return res.status(400).json({ error: message });
  }

  const item = {
    id: createId(),
    text,
    createdAt: new Date().toISOString()
  };

  const previousMemoryItems = memoryItems;
  memoryItems = [item, ...memoryItems].slice(0, MAX_MEMORY_ITEMS);

  try {
    persistMemoryItems(memoryItems);
  } catch (error) {
    memoryItems = previousMemoryItems;
    return res.status(500).json({
      error: "Could not persist memory to disk."
    });
  }

  return res.status(201).json({
    item,
    items: memoryItems
  });
});

app.delete("/api/memory/:id", (req, res) => {
  const id = typeof req.params?.id === "string" ? req.params.id.trim() : "";
  if (!id) {
    return res.status(400).json({
      error: "Memory id is required."
    });
  }

  const nextMemoryItems = memoryItems.filter((item) => item.id !== id);
  if (nextMemoryItems.length === memoryItems.length) {
    return res.status(404).json({
      error: "Memory not found."
    });
  }

  const previousMemoryItems = memoryItems;
  memoryItems = nextMemoryItems;

  try {
    persistMemoryItems(memoryItems);
  } catch (error) {
    memoryItems = previousMemoryItems;
    return res.status(500).json({
      error: "Could not persist memory to disk."
    });
  }

  return res.json({
    items: memoryItems
  });
});

app.delete("/api/memory", (_req, res) => {
  const previousMemoryItems = memoryItems;
  memoryItems = [];

  try {
    persistMemoryItems(memoryItems);
  } catch (error) {
    memoryItems = previousMemoryItems;
    return res.status(500).json({
      error: "Could not persist memory to disk."
    });
  }

  return res.json({
    items: memoryItems
  });
});

app.post("/api/chat", async (req, res) => {
  if (!process.env.OPENAI_API_KEY) {
    return res.status(500).json({
      error: "Missing OPENAI_API_KEY. Add it to your .env file."
    });
  }

  let messages = [];
  try {
    messages = normalizeMessages(req.body?.messages);
  } catch (error) {
    if (error instanceof ClientInputError) {
      return res.status(error.status).json({
        error: error.message
      });
    }
    throw error;
  }

  if (messages.length === 0) {
    return res.status(400).json({
      error: "No valid message content was provided."
    });
  }

  try {
    const memorySystemMessage = buildMemorySystemMessage(memoryItems);
    const input = memorySystemMessage ? [memorySystemMessage, ...messages] : messages;
    const response = await callOpenAI(input);

    const reply = extractOutputText(response);
    if (!reply) {
      return res.status(502).json({
        error: "The model returned an empty response."
      });
    }

    return res.json({
      reply,
      model
    });
  } catch (error) {
    const status = Number(error?.status) || 500;
    const message =
      error?.error?.message ||
      error?.message ||
      "Unexpected API error while calling OpenAI.";

    return res.status(status).json({
      error: message
    });
  }
});

app.get("*", (_req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

app.listen(port, () => {
  console.log(`Chat clone running on http://localhost:${port}`);
});
