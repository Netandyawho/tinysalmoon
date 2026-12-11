import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.dirname(fileURLToPath(import.meta.url));
const dataDirectory = path.resolve(process.env.DATA_DIR || path.join(root, "data"));
const port = Number(process.env.PORT || 3000);
const maxBodyBytes = 16 * 1024;
const rateLimitWindowMs = 15 * 60 * 1000;
const rateLimitMax = 5;
const rateLimits = new Map();
const webhookUrl = process.env.CONTACT_WEBHOOK_URL;
let writes = Promise.resolve();

if (webhookUrl) {
  const parsedWebhookUrl = new URL(webhookUrl);
  const isLoopback =
    parsedWebhookUrl.hostname === "localhost" ||
    parsedWebhookUrl.hostname === "127.0.0.1" ||
    parsedWebhookUrl.hostname === "[::1]";
  if (parsedWebhookUrl.protocol !== "https:" && !(isLoopback && parsedWebhookUrl.protocol === "http:")) {
    throw new Error("CONTACT_WEBHOOK_URL must use HTTPS, except for a local development webhook.");
  }
}

function json(response, status, payload) {
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  });
  response.end(JSON.stringify(payload));
}

async function readJsonBody(request) {
  let size = 0;
  const chunks = [];
  for await (const chunk of request) {
    size += chunk.length;
    if (size > maxBodyBytes) {
      throw Object.assign(new Error("Request is too large."), { status: 413 });
    }
    chunks.push(chunk);
  }

  let body;
  try {
    body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw Object.assign(new Error("Please send valid form data."), { status: 400 });
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw Object.assign(new Error("Please send form data as a JSON object."), { status: 400 });
  }
  return body;
}

function text(value, field, maxLength, required = true) {
  if (typeof value !== "string") {
    if (!required && (value === undefined || value === null || value === "")) return "";
    throw Object.assign(new Error(`Please enter a valid ${field}.`), { status: 400 });
  }

  const cleaned = value.trim();
  if ((required && !cleaned) || cleaned.length > maxLength) {
    throw Object.assign(new Error(`Please enter a ${field} under ${maxLength} characters.`), { status: 400 });
  }
  return cleaned;
}

async function loadRecords(type) {
  await writes;
  try {
    const contents = await readFile(path.join(dataDirectory, `${type}.json`), "utf8");
    const records = JSON.parse(contents);
    if (!Array.isArray(records)) throw new Error(`The ${type} data file must contain a list.`);
    return records;
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
}

function addRecord(type, record) {
  const write = writes.then(async () => {
    let records = [];
    try {
      records = JSON.parse(await readFile(path.join(dataDirectory, `${type}.json`), "utf8"));
      if (!Array.isArray(records)) throw new Error(`The ${type} data file must contain a list.`);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }

    records.unshift(record);
    const filePath = path.join(dataDirectory, `${type}.json`);
    const temporaryPath = `${filePath}.${process.pid}.tmp`;
    await writeFile(temporaryPath, `${JSON.stringify(records, null, 2)}\n`, { mode: 0o600 });
    await rename(temporaryPath, filePath);
  });
  writes = write.catch(() => {});
  return write;
}

function enforceRateLimit(request, route) {
  const now = Date.now();
  for (const [key, limit] of rateLimits) {
    if (limit.expiresAt <= now) rateLimits.delete(key);
  }
  const key = `${request.socket.remoteAddress || "unknown"}:${route}`;
  const limit = rateLimits.get(key);
  if (limit && limit.count >= rateLimitMax) {
    throw Object.assign(new Error("Too many submissions. Please try again later."), { status: 429 });
  }
  rateLimits.set(key, {
    count: (limit?.count || 0) + 1,
    expiresAt: limit?.expiresAt || now + rateLimitWindowMs,
  });
}

async function notifySupport(record) {
  if (!webhookUrl) return false;
  try {
    const result = await fetch(webhookUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ event: "callback_request", ...record }),
      signal: AbortSignal.timeout(8000),
    });
    if (!result.ok) {
      console.error(`Support webhook returned HTTP ${result.status}.`);
      return false;
    }
    return true;
  } catch (error) {
    console.error(`Support webhook delivery failed: ${error.message}`);
    return false;
  }
}

async function handleApi(request, response, pathname) {
  if (request.method === "GET" && pathname === "/api/health") {
    return json(response, 200, { ok: true });
  }

  if (request.method === "GET" && pathname === "/api/reviews") {
    const reviews = await loadRecords("reviews");
    return json(response, 200, { reviews: reviews.slice(0, 100) });
  }

  if (request.method === "POST" && pathname === "/api/reviews") {
    enforceRateLimit(request, "reviews");
    const body = await readJsonBody(request);
    const rating = Number(body.rating);
    if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
      throw Object.assign(new Error("Choose a rating from 1 to 5."), { status: 400 });
    }
    const review = {
      id: randomUUID(),
      name: text(body.name, "name", 60),
      rating,
      text: text(body.text, "review", 1000),
      createdAt: new Date().toISOString(),
    };
    await addRecord("reviews", review);
    return json(response, 201, { review });
  }

  if (request.method === "POST" && pathname === "/api/contact") {
    enforceRateLimit(request, "contact");
    const body = await readJsonBody(request);
    const topic = text(body.topic, "topic", 60);
    const allowedTopics = new Set([
      "Flight or boarding time",
      "Payment or booking",
      "Choosing a destination",
      "Something else",
    ]);
    if (!allowedTopics.has(topic)) {
      throw Object.assign(new Error("Choose one of the listed help topics."), { status: 400 });
    }
    const contact = {
      id: randomUUID(),
      name: text(body.name, "name", 60),
      contact: text(body.contact, "email or phone", 120),
      topic,
      message: text(body.message, "message", 1000, false),
      createdAt: new Date().toISOString(),
    };
    await addRecord("contacts", contact);
    const notificationSent = await notifySupport(contact);
    return json(response, 201, { reference: contact.id, notificationSent });
  }

  return json(response, 404, { error: "Not found." });
}

const server = createServer(async (request, response) => {
  try {
    const pathname = new URL(request.url, "http://localhost").pathname;
    if (pathname.startsWith("/api/")) {
      return await handleApi(request, response, pathname);
    }
    if (request.method !== "GET" && request.method !== "HEAD") {
      return json(response, 405, { error: "Method not allowed." });
    }
    if (pathname !== "/" && pathname !== "/index.html" && pathname !== "/traveling.html") {
      return json(response, 404, { error: "Not found." });
    }

    const page = await readFile(path.join(root, "traveling.html"));
    response.writeHead(200, {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-cache",
      "x-content-type-options": "nosniff",
      "referrer-policy": "strict-origin-when-cross-origin",
    });
    response.end(request.method === "HEAD" ? undefined : page);
  } catch (error) {
    if (error.status) return json(response, error.status, { error: error.message });
    console.error(error);
    return json(response, 500, { error: "Something went wrong. Please try again." });
  }
});

await mkdir(dataDirectory, { recursive: true, mode: 0o700 });
server.listen(port, "0.0.0.0", () => {
  console.log(`Elsewhere is running on http://localhost:${server.address().port}`);
  if (!webhookUrl) {
    console.warn("CONTACT_WEBHOOK_URL is not set; callback requests will be saved but not forwarded.");
  }
});
