import assert from "node:assert/strict";
import { once } from "node:events";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";

const root = path.dirname(fileURLToPath(import.meta.url));
let server;
let baseUrl;
let dataDirectory;

before(async () => {
  dataDirectory = await mkdtemp(path.join(tmpdir(), "elsewhere-test-"));
  server = spawn(process.execPath, [path.join(root, "server.mjs")], {
    cwd: root,
    env: {
      ...process.env,
      PORT: "0",
      DATA_DIR: dataDirectory,
      CONTACT_WEBHOOK_URL: "",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  await new Promise((resolve, reject) => {
    let output = "";
    const timeout = setTimeout(() => reject(new Error("Server did not start in time.")), 5000);
    server.stdout.on("data", (chunk) => {
      output += chunk.toString();
      const match = output.match(/http:\/\/localhost:(\d+)/);
      if (match) {
        clearTimeout(timeout);
        baseUrl = `http://127.0.0.1:${match[1]}`;
        resolve();
      }
    });
    server.once("error", (error) => {
      clearTimeout(timeout);
      reject(error);
    });
    server.once("exit", (code) => {
      clearTimeout(timeout);
      reject(new Error(`Server exited before starting (${code}).`));
    });
  });
});

after(async () => {
  if (server && server.exitCode === null) {
    const exited = once(server, "exit");
    server.kill("SIGTERM");
    await exited;
  }
  if (dataDirectory) await rm(dataDirectory, { recursive: true, force: true });
});

test("serves the site and persists validated reviews and private callback requests", async () => {
  const homepage = await fetch(baseUrl);
  assert.equal(homepage.status, 200);
  assert.match(await homepage.text(), /Elsewhere — Find your next little escape/);

  const reviewResponse = await fetch(`${baseUrl}/api/reviews`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "Test traveler", rating: 5, text: "A useful trip finder." }),
  });
  assert.equal(reviewResponse.status, 201);
  const { review } = await reviewResponse.json();
  assert.equal(review.name, "Test traveler");
  assert.equal(review.rating, 5);

  const reviewsResponse = await fetch(`${baseUrl}/api/reviews`);
  assert.deepEqual((await reviewsResponse.json()).reviews.map((item) => item.id), [review.id]);

  const invalidReview = await fetch(`${baseUrl}/api/reviews`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "Test traveler", rating: 6, text: "Invalid rating." }),
  });
  assert.equal(invalidReview.status, 400);

  const contactResponse = await fetch(`${baseUrl}/api/contact`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      name: "Test traveler",
      contact: "traveler@example.com",
      topic: "Payment or booking",
      message: "Please call me.",
    }),
  });
  assert.equal(contactResponse.status, 201);
  const contact = await contactResponse.json();
  assert.equal(contact.notificationSent, false);
  const savedContacts = JSON.parse(await readFile(path.join(dataDirectory, "contacts.json"), "utf8"));
  assert.equal(savedContacts[0].id, contact.reference);

  const privateContacts = await fetch(`${baseUrl}/api/contacts`);
  assert.equal(privateContacts.status, 404);
});
