// A local page for checking the answers to real order emails.
//   npm run emails:review -- <folder>      (or set ORDER_EMAILS_DIR)
// Nothing leaves this computer: it listens on 127.0.0.1 only and emails can't load remote images.
import { createServer } from "node:http";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { decodeBase64Url, parseMessage } from "../src/lib/server/orders/gmailMessage.ts";
import {
  loadCases,
  readJson,
  resultPath,
  writeJson
} from "../src/lib/server/orders/corpus/files.ts";

const root = process.argv[2] ?? process.env.ORDER_EMAILS_DIR;
if (!root || !existsSync(`${root}/emails`)) {
  console.error("Give the folder that holds emails/ and answers/.");
  process.exit(1);
}
const port = Number(process.env.PORT ?? 5499);
const vendors = loadCases(root);
const cases = [...vendors.values()].flat();
const near = (path) => fileURLToPath(new URL(path, import.meta.url));

const htmlOf = (part) => {
  if (part.mimeType === "text/html" && !part.filename) {
    return new TextDecoder().decode(decodeBase64Url(part.body.data));
  }
  return (part.parts ?? []).map(htmlOf).join("");
};
const fileOf = (part, name) =>
  part.filename === name
    ? decodeBase64Url(part.body.data)
    : (part.parts ?? []).map((p) => fileOf(p, name)).find(Boolean);

const list = () =>
  [...vendors].map(([vendor, emails]) => ({
    vendor,
    result: readJson(resultPath(root, vendor)),
    emails: emails.map((c) => {
      const answer = readJson(c.answerPath);
      return {
        id: cases.indexOf(c),
        name: c.name,
        checked: answer?.checked ?? false,
        doubts: answer?.doubts ?? ["No answer yet"]
      };
    })
  }));

const text = (v) => typeof v === "string" && v.length <= 2000;
const texts = (o, keys) => keys.every((k) => text(o?.[k]));
const validOrder = (o) =>
  ["order", "shipping"].includes(o?.kind) &&
  texts(o, ["vendor", "order_number", "order_date", "shipping", "tax", "discount", "total"]) &&
  text(o.po_number ?? "") &&
  typeof o.delivered === "boolean" &&
  Array.isArray(o.items) &&
  o.items.every((i) =>
    texts(i, ["name", "sku", "quantity", "unit_price", "line_total", "unclear"])
  ) &&
  Array.isArray(o.parcels) &&
  o.parcels.every((p) => texts(p, ["carrier", "tracking_number"]));

const readBody = async (request) => {
  let body = "";
  for await (const chunk of request) {
    body += chunk;
    if (body.length > 1_000_000) throw new Error("Too large");
  }
  return JSON.parse(body);
};

const server = createServer(async (request, response) => {
  const send = (status, type, body) => {
    response.writeHead(status, {
      "Content-Type": type,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff"
    });
    response.end(body);
  };
  const json = (value, status = 200) => send(status, "application/json", JSON.stringify(value));
  try {
    // Another website open in the browser must not be able to read or change anything here.
    const hosts = [`127.0.0.1:${port}`, `localhost:${port}`];
    if (!hosts.includes(request.headers.host)) return json({ error: "Wrong host" }, 403);
    const url = new URL(request.url, `http://${request.headers.host}`);
    const found = cases[Number(url.searchParams.get("id") ?? -1)];

    if (request.method === "POST") {
      const own = hosts.map((h) => `http://${h}`).includes(request.headers.origin);
      if (!own || request.headers["content-type"] !== "application/json") {
        return json({ error: "Not allowed" }, 403);
      }
      const body = await readBody(request);
      if (url.pathname === "/answer" && found) {
        if (!Array.isArray(body.orders) || !body.orders.every(validOrder)) {
          return json({ error: "The answer is incomplete" }, 400);
        }
        const before = readJson(found.answerPath);
        const path = resultPath(root, found.vendor);
        const result = readJson(path);
        if (result && JSON.stringify(before?.orders) !== JSON.stringify(body.orders)) {
          writeJson(path, { ...result, checked: false, stale: true });
        }
        writeJson(found.answerPath, {
          checked: body.checked === true,
          doubts: before?.doubts ?? [],
          attachments: before?.attachments ?? {},
          orders: body.orders
        });
        return json({ ok: true });
      }
      const vendor = url.searchParams.get("vendor");
      if (url.pathname === "/result" && vendors.has(vendor)) {
        const path = resultPath(root, vendor);
        const result = readJson(path);
        if (!result) return json({ error: "No result yet" }, 404);
        writeJson(path, { ...result, checked: body.checked === true });
        return json({ ok: true });
      }
      return json({ error: "Not found" }, 404);
    }

    if (url.pathname === "/") {
      return send(200, "text/html; charset=utf-8", readFileSync(near("review-order-emails.html")));
    }
    if (url.pathname === "/bootstrap.css") {
      return send(
        200,
        "text/css",
        readFileSync(near("../node_modules/bootstrap/dist/css/bootstrap.min.css"))
      );
    }
    if (url.pathname === "/list") return json(list());
    if (url.pathname === "/email" && found) {
      const email = parseMessage(found.message);
      return json({
        from: email.from,
        subject: email.subject,
        date: email.receivedAt,
        text: email.bodyText,
        html: htmlOf(found.message.payload),
        files: email.attachments.map((a) => a.filename),
        answer: readJson(found.answerPath)
      });
    }
    if (url.pathname === "/file" && found) {
      const bytes = fileOf(found.message.payload, url.searchParams.get("name"));
      const isPdf = bytes && Buffer.from(bytes.slice(0, 5)).toString() === "%PDF-";
      if (isPdf) return send(200, "application/pdf", Buffer.from(bytes));
    }
    return json({ error: "Not found" }, 404);
  } catch (e) {
    return json({ error: e instanceof Error ? e.message : "Something went wrong" }, 500);
  }
});
server.listen(port, "127.0.0.1", () =>
  console.log(`Check the answers at http://localhost:${port}`)
);
